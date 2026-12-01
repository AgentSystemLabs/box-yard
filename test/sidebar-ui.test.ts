// @vitest-environment happy-dom
// The sidebar: the Coordinator and each project's row as top-level chats (the row is its Captain; only the
// chevron folds), tasks opening in the side panel, one selected row, "Waiting on you", pins, the top row's 🔍 (the
// palette), the rail beside an open panel, and the drawer on a phone.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { App } from "../web/src/App.js"
import { warmLazyParts } from "../web/src/components/LazyPart.js"
import { DEFAULT_SETTINGS } from "../server/settings.js"
import { keys } from "../web/src/lib/queries.js"
import { PINS_KEY, readPins, setChatProjectFilter } from "../web/src/lib/projectBar.js"
import { DOUBLE_TAP_MS, WAITING_FOLD, closeSidebarDrawer, setSidebarCollapsed, toggleSidebarFold, unfoldSidebarGroup } from "../web/src/lib/sidebar.js"
import { currentToasts, dismiss } from "../web/src/lib/toast.js"
import { undoClose } from "../web/src/lib/inbox.js"
import { resetClosedTasks } from "../web/src/lib/closedTasks.js"
import { chatRef, resetColumns, setPinned } from "../web/src/lib/columns.js"
import type { Project, Task, TaskStatus } from "../shared/types"
import { APP_HOME } from "../web/src/lib/navigation.js"
import { sidebarGroup } from "./sidebarTree.js"
import { CUE_DOT } from "../web/src/components/TaskIcon.js"

/** Drawn in the asks amber (the asks cue dot's colour). */
const ASKS_AMBER = CUE_DOT.asks.split(" ").map((c) => `.${CSS.escape(c)}`).join("")

// Settings, project settings and schedules are lazy chunks: load them up front, as the app does once it settles, so
// they open in the same render.
beforeAll(() => warmLazyParts())

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const now = Date.now()
const project = (id: string, name: string) => ({ id, name, repo: null, description: "", notes: [], envKeys: [], baseBranch: "main", runner: "box", identityId: "idn_default", gpuMachine: { gpuTypes: null, cloud: null, minRamGb: null, minVcpus: null }, docker: { image: null, dockerfile: null }, createdAt: now, color: null }) as unknown as Project
const task = (id: string, projectId: string, title: string, status: TaskStatus, extra: Partial<Task> = {}) =>
  ({ id, projectId, title, status, prompt: "", prUrl: null, prState: null, prMergedAt: null, previews: [], waitFor: [], question: null, error: null, scheduleId: null, outcome: null, createdAt: now - 60_000, updatedAt: now - 60_000, ...extra }) as unknown as Task

const YARD = project("prj_yard01", "box-yard")
const SITE = project("prj_site01", "marketing-site")
const QUIET = project("prj_quiet1", "photo-tools")
const ASK = task("task_ask001", YARD.id, "Check SSH into the bench", "needs_input")
const RUN = task("task_run001", YARD.id, "Three-pane layout", "working")
const PR = task("task_pr0001", SITE.id, "Refresh the portfolio", "pr_ready", { prUrl: "https://github.com/o/site/pull/19" })
const OLD = task("task_old001", QUIET.id, "Fix attachment previews", "done")

class FakeEventSource {
  onmessage: unknown = null
  onerror: unknown = null
  onopen: unknown = null
  addEventListener() {}
  removeEventListener() {}
  close() {}
}

let root: Root
let host: HTMLElement

const viewport = (width: number, height = 900) => (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height })

function render(path = APP_HOME, tasks: Task[] = [ASK, RUN, PR, OLD]) {
  history.replaceState(null, "", path)
  sessionStorage.setItem("box-yard:landed", "1")
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  qc.setQueryData(keys.me, { authed: true, authRequired: false })
  qc.setQueryData(keys.agentSettings, { settings: DEFAULT_SETTINGS, sources: {}, defaults: DEFAULT_SETTINGS })
  qc.setQueryData(keys.health, { ok: true, provider: "mock", mock: true, bus: "file", claude: { available: true, version: "x" }, problems: [], pool: {}, orchestratorBusy: false, scheduler: "local" })
  qc.setQueryData(keys.chat, [])
  qc.setQueryData(keys.chatBusy, false)
  qc.setQueryData(keys.tasks, tasks)
  qc.setQueryData(keys.projects, [YARD, SITE, QUIET])
  qc.setQueryData(keys.captain(YARD.id), { projectId: YARD.id, busy: true, usage: { tokens: null, window: null, updatedAt: null } })
  for (const k of [keys.artifacts, keys.schedules, keys.boxes, keys.notifications]) qc.setQueryData(k, [])
  act(() => root.render(createElement(QueryClientProvider, { client: qc }, createElement(App))))
  return qc
}

const nav = () => document.querySelector<HTMLElement>("nav[aria-label='Projects and tasks']")
const inline = () => document.querySelector<HTMLElement>("[data-testid=sidebar]")
const button = (within: ParentNode, name: string | RegExp) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof name === "string" ? b.textContent?.includes(name) || b.getAttribute("aria-label") === name : name.test(b.textContent ?? "")))!
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })))
const current = () => nav()!.querySelector("[aria-current=page]")?.textContent
// The chat on screen: the centre keeps the chats left last beside it, hidden (lib/keptChats.ts).
const title = () => [...document.querySelectorAll("[data-testid=chat-title]")].find((t) => t.checkVisibility())!.textContent
const section = (name: string) => sidebarGroup(nav()!, name)

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  viewport(1440)
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})))
  vi.stubGlobal("EventSource", FakeEventSource)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
  for (const t of currentToasts()) dismiss(t.id)
  act(() => {
    setChatProjectFilter(null)
    resetColumns()
    setSidebarCollapsed(false)
    closeSidebarDrawer()
    // The folds live in memory as well as in localStorage.
    for (const key of [YARD.id, SITE.id, QUIET.id, WAITING_FOLD]) unfoldSidebarGroup(key)
  })
  viewport(1024, 768)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** What a screen reader hears from an element: its text, each icon's name (role="img") in its place, nothing aria-hidden. */
const heard = (el: Node): string => {
  if (el.nodeType === Node.TEXT_NODE) return el.textContent ?? ""
  const e = el as Element
  if (e.getAttribute("aria-hidden") === "true") return ""
  if (e.getAttribute("role") === "img") return ` ${e.getAttribute("aria-label")} `
  return [...e.childNodes].map(heard).join("")
}
const spoken = (el: Element) => heard(el).replace(/\s+/g, " ").trim()

describe("the sidebar", () => {
  const selected = () => [...nav()!.querySelectorAll("[aria-current]")].map((el) => [el.getAttribute("aria-current"), spoken(el)])
  const projectRow = (name: string) => button(section(name)!, new RegExp(`^${name}, Captain`))
  const chevron = (name: string) => section(name)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!

  it("lists the Coordinator, what's waiting on Cody, and each busy project's row and live tasks; quiet ones fold away", () => {
    render()
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(current()).toBe("Coordinator")
    // There's no Inbox mode to switch into: what waits on Cody is a section above the projects.
    expect(button(nav()!, "Inbox")).toBeUndefined()
    const waiting = section("Waiting on you")!
    expect(waiting.textContent).toContain("Check SSH into the bench")
    expect(waiting.textContent).toContain("Refresh the portfolio")
    expect(waiting.textContent).not.toContain("Three-pane layout")
    // Asking and PR ready: the count goes amber for the question.
    expect(waiting.querySelector(ASKS_AMBER)!.textContent).toBe("2")
    const yard = section("box-yard")!
    expect([...yard.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? spoken(b))).toEqual([
      // The fold, the row that is the Captain, settings, the pin, then its tasks: asking first. No Captain row of its
      // own among the tasks. Screen readers hear each status (the task's icon names it, after its title; no state word
      // follows it), that the Captain is working, and how many of its tasks run (the blue count).
      "Hide box-yard tasks",
      "Working… box-yard, Captain, 1 task running",
      "box-yard project settings",
      "Pin box-yard",
      "Check SSH into the bench Needs you",
      "Three-pane layout Working",
    ])
    // Each task leads with its own icon and a still corner dot; only the working glyph pulses.
    const icons = [...yard.querySelectorAll<HTMLElement>('[data-testid="task-status-icon"]')]
    expect(icons.map((i) => [i.dataset.status, i.getAttribute("aria-label")])).toEqual([["needs_input", "Needs you"], ["working", "Working"]])
    expect(icons[0]!.querySelector("svg")!.getAttribute("class")!).not.toContain("animate-pulse")
    expect(icons[0]!.querySelector("[data-cue]")!.getAttribute("data-cue")).toBe("asks")
    expect(icons[1]!.querySelector("svg")!.getAttribute("class")!).toContain("motion-safe:animate-pulse")
    expect(section("box-yard")!.querySelector(".task-title-working")).toBeNull()
    expect(section("marketing-site")!.textContent).toContain("#19")
    expect(section("photo-tools")).toBeNull()
    const more = section("More projects")!
    click(button(more, "More projects"))
    expect(more.textContent).toContain("photo-tools")
  })

  it("a project's name makes its Captain the centre chat; the Coordinator row goes back", () => {
    render()
    click(projectRow("marketing-site"))
    expect(title()).toBe("marketing-site Captain")
    expect(current()).toBe("marketing-site, Captain")
    expect(readPins()).toEqual({ [SITE.id]: "pinned" })
    expect(document.querySelector<HTMLTextAreaElement>("textarea")!.placeholder).toBe("Message the marketing-site Captain…")
    click(button(nav()!, "Coordinator"))
    expect(title()).toContain("Coordinator")
    expect(current()).toBe("Coordinator")
  })

  it("only the chevron folds a project: it never opens the Captain, and a folded project counts its tasks", () => {
    render()
    const fold = chevron("box-yard")
    expect(fold.getAttribute("aria-controls")).toBe(`sidebar-tasks-${YARD.id}`)
    click(fold)
    expect(fold.getAttribute("aria-expanded")).toBe("false")
    expect(fold.getAttribute("aria-label")).toBe("Show box-yard tasks")
    expect(title()).toContain("Coordinator")
    expect(current()).toBe("Coordinator")
    expect(section("box-yard")!.textContent).not.toContain("Three-pane layout")
    // Folded, the row says how many tasks it holds, with an amber dot because one asks.
    // The blue running count stays, after it.
    expect(projectRow("box-yard").textContent).toBe("box-yard, Captain2 tasks, 1 asking you1, 1 task running")
    expect(projectRow("box-yard").querySelector(ASKS_AMBER)).not.toBeNull()
    expect(JSON.parse(localStorage.getItem("box-yard:sidebar-folds")!)).toEqual({ [YARD.id]: true })
    click(fold)
    expect(section("box-yard")!.textContent).toContain("Three-pane layout")
  })

  it("exactly one row looks selected: an open task takes it; a pinned chat beside it gets only a mark, a hidden one none", () => {
    render()
    click(projectRow("box-yard"))
    expect(selected()).toEqual([["page", "Working… box-yard, Captain, 1 task running"]])
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(new URLSearchParams(location.search).get("session")).toBe(RUN.id)
    expect(selected()).toEqual([["page", "Three-pane layout Working"]])
    // The Captain hid as the task opened: no mark.
    expect(projectRow("box-yard").textContent).not.toContain("open behind the panel")
    // Pinned, it stays beside the task: not filled, it says it's open behind the panel.
    click(projectRow("box-yard"))
    act(() => setPinned(chatRef(YARD.id), true))
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(selected()).toEqual([["page", "Three-pane layout Working"]])
    expect(projectRow("box-yard").getAttribute("aria-current")).toBeNull()
    expect(projectRow("box-yard").textContent).toContain("open behind the panel")
    expect(projectRow("box-yard").closest(".bg-zinc-800")).toBeNull()
  })

  it("a task in Waiting on you and under its project: only the copy clicked is selected; folding it moves the mark", () => {
    render()
    click(button(section("Waiting on you")!, "Check SSH into the bench"))
    expect(new URLSearchParams(location.search).get("session")).toBe(ASK.id)
    // The copy in Waiting on you ends its name with its project.
    expect(selected()).toEqual([["page", "Check SSH into the bench Needs you , box-yard"]])
    expect(section("Waiting on you")!.querySelector("[aria-current=page]")).not.toBeNull()
    // Fold the section: the task's row under box-yard is the one on screen, so it takes the mark.
    click(button(section("Waiting on you")!, /^Waiting on you/))
    expect(section("box-yard")!.querySelector("[aria-current=page]")!.textContent).toMatch(/^Check SSH/)
    // Fold box-yard too: no row of it is on screen, so the folded group it was clicked in keeps a faint bar.
    click(chevron("box-yard"))
    expect(selected()).toEqual([])
    expect(button(section("Waiting on you")!, /^Waiting on you/).className).toContain("color-mix")
  })

  it.each(["pr_ready", "idle"] as const)("opens a %s row's PR number separately from the task", (status) => {
    const prUrl = "https://github.com/acme/site/pull/739"
    render(APP_HOME, [{ ...PR, status, prUrl, prState: "open" }])
    const row = button(section("marketing-site")!, PR.title).parentElement!
    const link = row.querySelector<HTMLAnchorElement>(`a[href="${prUrl}"]`)!
    expect(link.textContent).toBe("#739")
    expect(link.closest("button")).toBeNull()
    expect(link.tabIndex).toBe(0)
    expect(link.target).toBe("_blank")
    expect(link.rel).toBe("noopener noreferrer")
    expect(link.getAttribute("aria-label")).toContain("PR #739 on GitHub")
    expect(link.title).toContain(prUrl)
    expect(link.querySelector("[data-external-mark]")).not.toBeNull()
    for (const init of [{}, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })
      act(() => void link.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(new URLSearchParams(location.search).get("session")).toBeNull()
    }
    act(() => link.focus())
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    act(() => void link.dispatchEvent(enter))
    expect(document.activeElement).toBe(link)
    expect(enter.defaultPrevented).toBe(false)
    expect(new URLSearchParams(location.search).get("session")).toBeNull()
    // The title still opens the task; Mark done keeps its own button.
    expect(row.querySelector('[data-testid="sidebar-mark-done"]')).not.toBeNull()
    click(button(row, PR.title))
    expect(new URLSearchParams(location.search).get("session")).toBe(PR.id)
  })

  it("shows the PR a task reviews inline, after its own: an eye and its number in its state's colour, apart from the task's PR", () => {
    const reviewed = "https://github.com/acme/site/pull/7"
    const review = task("task_rev001", SITE.id, "Review PR #7 (Pick Latest) and leave a verdict comment", "idle", { reviewPrUrl: reviewed, reviewPrState: "merged" })
    const both = { ...PR, status: "working" as const, reviewPrUrl: reviewed, reviewPrState: "open" as const }
    render(APP_HOME, [review, both])
    const row = button(section("marketing-site")!, review.title).parentElement!
    const link = row.querySelector<HTMLAnchorElement>('[data-testid="review-pr"]')!
    expect(link.getAttribute("href")).toBe(reviewed)
    expect(link.closest("button")).toBeNull()
    expect(link.target).toBe("_blank")
    expect(link.textContent).toBe("#7")
    expect(link.querySelector("svg.lucide-eye")).not.toBeNull()
    expect(link.querySelector("[data-external-mark]")).not.toBeNull()
    expect(link.dataset.reviewPrState).toBe("merged")
    expect(link.className).toContain("text-merged-fg")
    expect(link.getAttribute("aria-label")).toBe("Reviewing PR #7, merged, on GitHub (opens in a new tab)")
    expect(link.className).toContain("pointer-coarse:min-h-11")
    // It isn't the task's PR: no PR link of its own, and the row's ✓ and title stay.
    expect(row.querySelector("a[data-pr-state]")).toBeNull()
    expect(row.querySelector('[data-testid="sidebar-mark-done"]')).not.toBeNull()
    // Where a zoomed phone's drawer leaves one target, Mark done keeps it; the row's name says the review.
    expect(link.className).toContain("pointer-coarse:@max-[15rem]/side:hidden")
    expect(button(row, review.title).textContent).toContain(", reviewing PR #7")
    // A link click opens GitHub, never the task.
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    act(() => void link.dispatchEvent(click))
    expect(click.defaultPrevented).toBe(false)
    expect(new URLSearchParams(location.search).get("session")).toBeNull()

    // With a PR of its own too: both, its own first; in the narrowest sidebar the reviewed one yields to it.
    const two = button(section("marketing-site")!, PR.title).parentElement!
    const links = [...two.querySelectorAll<HTMLAnchorElement>("a")]
    expect(links.map((a) => a.getAttribute("href"))).toEqual([PR.prUrl, reviewed])
    expect(links[0]!.dataset.prState).toBe("open")
    expect(links[0]!.querySelector("svg.lucide-eye")).toBeNull()
    expect(links[1]!.className).toContain("@max-[13rem]/side:hidden")
    // Under 20rem it folds to its eye: no number, no ↗.
    expect(links[1]!.className).toContain("@max-[20rem]/side:[&>[data-pr-number]]:hidden")
  })

  it("a task with sub-tasks (a tree row) shows the PR it reviews too", () => {
    const reviewed = "https://github.com/acme/site/pull/7"
    const parent = task("task_revtr1", SITE.id, "Review the picker PR", "working", { reviewPrUrl: reviewed, reviewPrState: "open" })
    const kid = task("task_revkd1", SITE.id, "Run its tests", "working", { parentTaskId: parent.id, rootTaskId: parent.id })
    render(APP_HOME, [parent, kid])
    const link = section("marketing-site")!.querySelector<HTMLAnchorElement>(`a[href="${reviewed}"]`)!
    expect(link.dataset.testid).toBe("review-pr")
    expect(link.textContent).toBe("#7")
    expect(link.closest("button")).toBeNull()
    expect(link.closest('[role="treeitem"]')!.textContent).toContain(parent.title)
  })

  it("keeps a working title and its PR inline without a visible status word", () => {
    render(APP_HOME, [{ ...PR, status: "working" }])
    const row = button(section("marketing-site")!, PR.title).parentElement!
    expect(row.textContent).not.toContain("working")
    expect(row.querySelector("[data-task-row-title]")!.textContent).toBe(PR.title)
    expect(row.querySelector(".task-title-working")).toBeNull()
    expect(row.querySelector<HTMLElement>('[data-testid="task-status-icon"] svg')!.getAttribute("class")!).toContain("motion-safe:animate-pulse")
    expect(row.querySelector('[aria-label="Working"]')).not.toBeNull()
    expect(row.querySelector("a[data-pr-state]")!.getAttribute("href")).toBe(PR.prUrl)
  })

  it("colors failed titles while retaining named status icons and no last-run or level labels", () => {
    const failed = { ...RUN, status: "failed" as const, title: "Example failed task" }
    const idle = { ...PR, status: "idle" as const, prUrl: null }
    render(APP_HOME, [failed, idle])
    const open = button(section("box-yard")!, failed.title)
    expect(open.querySelector(".task-title-failed")!.textContent).toBe(failed.title)
    expect(open.querySelector('[aria-label="Failed"]')).not.toBeNull()
    expect(open.title).toContain("Failed")
    expect(open.textContent).toBe(failed.title)
    const resting = button(section("marketing-site")!, idle.title)
    expect(resting.textContent).toBe(idle.title)
    for (const item of [open, resting]) {
      expect(item.querySelector(".row-start-2")).toBeNull()
      expect(item.textContent).not.toMatch(/Level|\b\d+[mh]\b/)
    }
  })

  it("pins keep a quiet project; unpinning moves it to More projects", () => {
    render()
    click(button(section("More projects")!, "More projects"))
    click(button(section("More projects")!, "Pin photo-tools"))
    expect(readPins()).toEqual({ [QUIET.id]: "pinned" })
    expect(section("photo-tools")).not.toBeNull()
    const unpin = button(section("photo-tools")!, "Unpin photo-tools")
    expect(unpin.getAttribute("aria-pressed")).toBe("true")
    click(unpin)
    expect(JSON.parse(localStorage.getItem(PINS_KEY)!)).toEqual({ [QUIET.id]: "unpinned" })
    expect(section("photo-tools")).toBeNull()
  })

  it("search is the palette: the top row's 🔍 opens it, beside the fold, and the list has no search box", () => {
    render()
    expect(nav()!.querySelector("input")).toBeNull()
    const top = nav()!.firstElementChild!
    expect([...top.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Search and commands", "Fold the sidebar"])
    const search = button(top, "Search and commands")
    expect(search.title).toMatch(/^Search and commands \((⌘K|Ctrl\+K) or \/\)$/)
    click(search)
    expect(document.activeElement).toBe(document.querySelector('input[aria-label="Search Box Yard"]'))
    click(document.querySelector('[role="dialog"] button[aria-label="Close"]')!)
    expect(document.activeElement).toBe(search)
  })

  it("folds to a rail beside an open panel under 1280px, never over the chat; its expand opens the drawer", () => {
    viewport(1100)
    render()
    expect(inline()!.dataset.rail).toBeUndefined()
    click(button(section("box-yard")!, "Check SSH into the bench"))
    expect(inline()!.dataset.rail).toBe("true")
    // The rail lists no tasks, so nothing on it is selected; the Coordinator hid as the task opened, so it has no mark.
    expect(inline()!.querySelector("[aria-current]")).toBeNull()
    expect(inline()!.querySelector("button[aria-label='Coordinator']")).not.toBeNull()
    click(button(inline()!, "Show the sidebar"))
    expect(document.querySelector("[role=dialog][aria-label='Projects and tasks']")).not.toBeNull()
    act(() => closeSidebarDrawer())
    // Its swatches pick a Captain, which takes the whole width: the task closes (even beside its own Captain), and with
    // no panel needing the room the column comes back.
    click(inline()!.querySelector<HTMLButtonElement>("button[aria-label^='box-yard Captain']")!)
    expect(title()).toBe("box-yard Captain")
    expect(new URLSearchParams(location.search).get("session")).toBeNull()
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(current()).toBe("box-yard, Captain1, 1 task running")
  })

  it("the folded rail's Waiting on you shows its count and widens the sidebar on that section, unfolded and scrolled into view", () => {
    render()
    click(button(section("Waiting on you")!, /^Waiting on you/))
    click(button(nav()!, "Fold the sidebar"))
    expect(inline()!.dataset.rail).toBe("true")
    const waiting = inline()!.querySelector<HTMLButtonElement>("button[aria-label='Waiting on you, 2 tasks']")!
    // The count is on it as text, and its tooltip says what it counts.
    expect(waiting.textContent).toBe("2")
    expect(waiting.title).toBe("Waiting on you, 2 tasks")
    // The list shows 100–800px, and the section sits below that.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const own = (this as HTMLElement).dataset?.sidebarGroup === WAITING_FOLD ? [900, 1000] : this.classList.contains("overflow-y-auto") ? [100, 800] : [0, 0]
      return { top: own[0], bottom: own[1], y: own[0], height: own[1] - own[0], left: 0, right: 0, x: 0, width: 0, toJSON() {} } as DOMRect
    })
    click(waiting)
    // The column comes back, the same toggle as "Show the sidebar" (remembered), with no drawer over the chat.
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(localStorage.getItem("box-yard:sidebar-collapsed")).toBe("false")
    expect(document.querySelector("[role=dialog]")).toBeNull()
    const head = section("Waiting on you")!.querySelector("button")!
    expect(head.getAttribute("aria-expanded")).toBe("true")
    const list = () => nav()!.querySelector<HTMLElement>(".overflow-y-auto")!
    // Scrolled just enough to show the whole section.
    expect(list().scrollTop).toBe(200)
    // A click leaves the focus where it was: no ring on the section after a mouse press.
    expect(document.activeElement).not.toBe(head)
    // Only that click scrolls there: folding and showing the sidebar again leaves the list alone.
    click(button(nav()!, "Fold the sidebar"))
    click(button(inline()!, "Show the sidebar"))
    list().scrollTop = 0
    click(button(nav()!, "Fold the sidebar"))
    click(button(inline()!, "Show the sidebar"))
    expect(list().scrollTop).toBe(0)
  })

  it("pressed from the keyboard, the rail's Waiting on you hands its focus to the section, since the button goes with the rail", () => {
    render()
    click(button(nav()!, "Fold the sidebar"))
    const waiting = inline()!.querySelector<HTMLButtonElement>("button[aria-label='Waiting on you, 2 tasks']")!
    act(() => waiting.focus())
    click(waiting)
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(document.activeElement).toBe(section("Waiting on you")!.querySelector("[role=treeitem]"))
  })

  it("beside an open panel, the rail's Waiting on you opens the drawer on that section; from the keyboard, the section takes the focus", () => {
    viewport(1100)
    render()
    click(button(section("Waiting on you")!, /^Waiting on you/))
    click(button(section("box-yard")!, "Check SSH into the bench"))
    expect(inline()!.dataset.rail).toBe("true")
    const waiting = inline()!.querySelector<HTMLButtonElement>("button[aria-label='Waiting on you, 2 tasks']")!
    act(() => waiting.focus())
    click(waiting)
    const drawer = document.querySelector<HTMLElement>("[role=dialog][aria-label='Projects and tasks']")!
    const head = sidebarGroup(drawer, "Waiting on you")!.querySelector<HTMLElement>("[role=treeitem]")!
    expect(head.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(head)
    // The task stays open beside it, and the rail stays a rail.
    expect(new URLSearchParams(location.search).get("session")).toBe(ASK.id)
    expect(inline()!.dataset.rail).toBe("true")
  })

  it("with nothing waiting, the rail has no Waiting on you: there'd be no section to open", () => {
    render(APP_HOME, [RUN, OLD])
    expect(section("Waiting on you")).toBeNull()
    click(button(nav()!, "Fold the sidebar"))
    expect(inline()!.querySelector("button[aria-label^='Waiting on you']")).toBeNull()
    expect(inline()!.querySelector("button[aria-label='Coordinator']")).not.toBeNull()
  })

  it("Cody's fold sticks across reloads", () => {
    render()
    click(button(nav()!, "Fold the sidebar"))
    expect(inline()!.dataset.rail).toBe("true")
    expect(localStorage.getItem("box-yard:sidebar-collapsed")).toBe("true")
    click(button(inline()!, "Show the sidebar"))
    expect(inline()!.dataset.rail).toBeUndefined()
  })

  it("on a phone it's a drawer from the header's menu button, which a pick closes and a fold doesn't", () => {
    viewport(400, 800)
    render()
    expect(inline()).toBeNull()
    const menu = document.querySelector<HTMLButtonElement>("[data-testid=chat-panel] header button[aria-label^='Projects and tasks']")!
    expect(menu.getAttribute("aria-label")).toBe("Projects and tasks, 2 waiting on you")
    click(menu)
    const drawer = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Projects and tasks']")
    click(chevron("marketing-site"))
    expect(drawer()).not.toBeNull()
    click(button(drawer()!, "Three-pane layout"))
    expect(drawer()).toBeNull()
    expect(new URLSearchParams(location.search).get("session")).toBe(RUN.id)
  })
})

describe("a pick in the sidebar puts the caret in that chat's box", () => {
  const projectRow = (name: string) => button(section(name)!, new RegExp(`^${name}, Captain`))
  // The box focuses once the frame after it mounts is painted (lib/chatSwitch.ts useComposerFocus).
  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))))
  const centreBox = () => [...document.querySelectorAll<HTMLTextAreaElement>("[data-testid=chat-footer] textarea")].find((t) => t.checkVisibility())!
  const panel = (t: Task) => document.querySelector<HTMLElement>(`[role=dialog][aria-label='${t.title}']`)
  const panelBox = (t: Task) => panel(t)?.querySelector("textarea")
  const modClick = (el: Element, init: MouseEventInit) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })))

  it("a task's own box in the side panel, while its history still loads; the Coordinator's or a Captain's in the centre", async () => {
    render()
    click(button(section("box-yard")!, "Three-pane layout"))
    await frame()
    // Not the Coordinator's box behind it. fetch never answers here, so the transcript is still loading.
    expect(panelBox(RUN)).toBeTruthy()
    expect(document.activeElement).toBe(panelBox(RUN))
    // Another task, from Waiting on you: the panel swaps to it, and its box takes the caret.
    click(button(section("Waiting on you")!, "Check SSH into the bench"))
    await frame()
    expect(document.activeElement).toBe(panelBox(ASK))
    // The task's Captain takes the whole width, closing the task: the centre's box this time.
    click(projectRow("box-yard"))
    await frame()
    expect(title()).toBe("box-yard Captain")
    expect(panel(ASK)).toBeNull()
    expect(document.activeElement).toBe(centreBox())
    expect(centreBox().placeholder).toBe("Queue another message for the Captain…")
    // The Coordinator, picked with a task open beside the Captain: the task closes, and the caret is in its box.
    click(button(section("box-yard")!, "Three-pane layout"))
    await frame()
    expect(document.activeElement).toBe(panelBox(RUN))
    click(button(nav()!, "Coordinator"))
    await frame()
    expect(panel(RUN)).toBeNull()
    expect(document.activeElement).toBe(centreBox())
    expect(centreBox().placeholder).toBe("Ask the Coordinator…")
  })

  it("once the chat's first frame is painted, not in that frame: focusing restyles and lays out the page", async () => {
    render()
    click(projectRow("marketing-site"))
    // A frame's callbacks run before it's painted: the caret isn't in the box yet. Read in the frame itself, since an
    // async act() resolves a macrotask later, when the focus may have landed.
    let inFrame: Element | null = null
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r(void (inFrame = document.activeElement)))))
    expect(title()).toBe("marketing-site Captain")
    expect(inFrame).not.toBe(centreBox())
    await frame()
    expect(document.activeElement).toBe(centreBox())
  })

  it("a mouse press on the row leaves the focus where it is until then: the row taking it blurred the box on screen", async () => {
    render()
    click(projectRow("box-yard"))
    await frame()
    // Whether the press kept the browser from moving the focus to the row (happy-dom doesn't move it either way).
    const press = (el: Element, init: MouseEventInit = {}) => {
      const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...init })
      act(() => void el.dispatchEvent(e))
      return e.defaultPrevented
    }
    // A Captain, the Coordinator, a task: the box still has the caret until the picked chat's box takes it.
    expect(press(projectRow("marketing-site"))).toBe(true)
    expect(press(button(nav()!, "Coordinator"))).toBe(true)
    expect(press(button(section("box-yard")!, "Three-pane layout"))).toBe(true)
    expect(document.activeElement).toBe(centreBox())
    // A press whose pick focuses no box moves it as ever: with a modifier, or another button.
    expect(press(projectRow("marketing-site"), { ctrlKey: true })).toBe(false)
    expect(press(projectRow("marketing-site"), { button: 2 })).toBe(false)
    // Nor on a touch screen.
    const media = window.matchMedia.bind(window)
    vi.stubGlobal("matchMedia", (q: string) => (/coarse/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : media(q)))
    expect(press(projectRow("marketing-site"))).toBe(false)
  })

  it("not on a ⌘/Ctrl-click", async () => {
    render()
    modClick(projectRow("marketing-site"), { ctrlKey: true })
    await frame()
    expect(title()).toBe("marketing-site Captain")
    expect(document.activeElement).not.toBe(centreBox())
    modClick(button(section("marketing-site")!, "Refresh the portfolio"), { metaKey: true })
    await frame()
    expect(panelBox(PR)).toBeTruthy()
    expect(document.activeElement).not.toBe(panelBox(PR))
  })

  it("not once Cody presses somewhere else, say to select text in the transcript, before the box takes it", async () => {
    render()
    click(button(section("box-yard")!, "Three-pane layout"))
    act(() => void panel(RUN)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })))
    await frame()
    expect(document.activeElement).not.toBe(panelBox(RUN))
  })

  it("not on a touch screen, where the keyboard would cover what was just opened", async () => {
    const media = window.matchMedia.bind(window)
    vi.stubGlobal("matchMedia", (q: string) => (/coarse/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : media(q)))
    render()
    click(projectRow("marketing-site"))
    await frame()
    expect(title()).toBe("marketing-site Captain")
    expect(document.activeElement).not.toBe(centreBox())
    click(button(section("marketing-site")!, "Refresh the portfolio"))
    await frame()
    expect(panelBox(PR)).toBeTruthy()
    expect(document.activeElement).not.toBe(panelBox(PR))
  })
})

describe("the Coordinator or a Captain picked in the sidebar takes the whole width: the task beside it closes", () => {
  const projectRow = (name: string) => button(section(name)!, new RegExp(`^${name}, Captain`))
  const shown = () => new URLSearchParams(location.search).get("session")
  const panel = (t: Task) => document.querySelector<HTMLElement>(`[role=dialog][aria-label='${t.title}']`)
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)))

  it("its own project's Captain, already in the centre: the task closes, and Back opens it again", async () => {
    render()
    click(projectRow("box-yard"))
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(shown()).toBe(RUN.id)
    expect(title()).toBe("box-yard Captain")
    click(projectRow("box-yard"))
    expect(shown()).toBeNull()
    expect(panel(RUN)).toBeNull()
    expect(document.querySelector("[data-testid=side-thread]")).toBeNull()
    expect(title()).toBe("box-yard Captain")
    expect(current()).toBe("box-yard, Captain1, 1 task running")
    // A step in history of its own: Back brings the task back beside its Captain, and Forward closes it again.
    act(() => history.back())
    await settle()
    expect(shown()).toBe(RUN.id)
    expect(panel(RUN)).not.toBeNull()
    expect(title()).toBe("box-yard Captain")
    act(() => history.forward())
    await settle()
    expect(shown()).toBeNull()
    expect(panel(RUN)).toBeNull()
  })

  it("another project's Captain, and the Coordinator; a task row still opens or switches the task", () => {
    render()
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(title()).toContain("Coordinator")
    click(projectRow("marketing-site"))
    expect(shown()).toBeNull()
    expect(title()).toBe("marketing-site Captain")
    // Task rows open just the task, and switch it; the chat they hid stays as it was.
    click(button(section("marketing-site")!, "Refresh the portfolio"))
    expect(shown()).toBe(PR.id)
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(shown()).toBe(RUN.id)
    expect(new URLSearchParams(location.search).get("stack")).toBeNull()
    expect(document.querySelector<HTMLElement>("[data-testid=columns]")!.dataset.chat).toBe("closed")
    expect(title()).toBe("marketing-site Captain")
    click(button(nav()!, "Coordinator"))
    expect(shown()).toBeNull()
    expect(panel(RUN)).toBeNull()
    expect(title()).toContain("Coordinator")
    expect(current()).toBe("Coordinator")
  })

  it("a Captain under More projects too, the task's own", () => {
    // A finished task of a quiet project, opened from a link (or the palette).
    render(`${APP_HOME}?session=${OLD.id}`)
    expect(shown()).toBe(OLD.id)
    click(button(section("More projects")!, "More projects"))
    click(button(section("More projects")!, /^photo-tools/))
    expect(shown()).toBeNull()
    expect(title()).toBe("photo-tools Captain")
  })

  it("from the drawer, where the sidebar isn't a column: the drawer and the task both close", () => {
    // Too narrow for the sidebar beside the chat, wide enough for the task beside it rather than over it.
    viewport(700)
    render()
    const menu = () => document.querySelector<HTMLButtonElement>("[data-testid=chat-panel] header button[aria-label^='Projects and tasks']")!
    const drawer = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Projects and tasks']")
    click(menu())
    click(button(drawer()!, "Three-pane layout"))
    expect(drawer()).toBeNull()
    expect(shown()).toBe(RUN.id)
    click(menu())
    click(button(drawer()!, /^box-yard, Captain/))
    expect(drawer()).toBeNull()
    expect(shown()).toBeNull()
    expect(title()).toBe("box-yard Captain")
  })
})

describe("the logo at the top left goes to the Coordinator", () => {
  const projectRow = (name: string) => button(section(name)!, new RegExp(`^${name}, Captain`))
  const logo = (within: ParentNode = nav()!) => within.querySelector<HTMLAnchorElement>("a[aria-label='Box Yard: go to Coordinator']")!
  const shown = () => new URLSearchParams(location.search).get("session")
  const modClick = (el: Element, init: MouseEventInit) => {
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })
    act(() => void el.dispatchEvent(e))
    return e
  }

  it("is a link to the app's home that picks the Coordinator, as its row does: the task beside the chat closes", () => {
    render()
    click(projectRow("marketing-site"))
    click(button(section("box-yard")!, "Three-pane layout"))
    expect(title()).toBe("marketing-site Captain")
    expect(shown()).toBe(RUN.id)
    expect(logo().getAttribute("href")).toBe(APP_HOME)
    expect(logo().textContent).toContain("Box Yard")
    click(logo())
    expect(shown()).toBeNull()
    expect(title()).toContain("Coordinator")
    expect(current()).toBe("Coordinator")
  })

  it("on a phone the drawer has it too, and it closes the drawer", () => {
    viewport(400, 800)
    render()
    const menu = () => document.querySelector<HTMLButtonElement>("[data-testid=chat-panel] header button[aria-label^='Projects and tasks']")!
    const drawer = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Projects and tasks']")
    click(menu())
    click(button(drawer()!, /^marketing-site, Captain/))
    expect(drawer()).toBeNull()
    expect(title()).toBe("marketing-site Captain")
    click(menu())
    click(logo(drawer()!))
    expect(drawer()).toBeNull()
    expect(title()).toContain("Coordinator")
  })

  it("a ⌘/Ctrl, Shift or middle click is left to the browser (a new tab), and the chat here stays", () => {
    render()
    click(projectRow("marketing-site"))
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) expect(modClick(logo(), init).defaultPrevented).toBe(false)
    expect(title()).toBe("marketing-site Captain")
  })
})

describe("the Coordinator row's settings button", () => {
  const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((d) => d.querySelector("h2")?.textContent === "Settings")
  const settingsParam = () => new URLSearchParams(location.search).get("settings")
  const coordinatorRow = () => button(nav()!, "Coordinator").closest<HTMLElement>("[role=treeitem]")!

  it.each([400, 1440])("opens Settings › Coordinator over the chat, with its env vars, at %ipx", (width) => {
    viewport(width)
    const qc = render()
    act(() => void qc.setQueryData(keys.coordinatorEnv, { keys: ["CLAUDE_CODE_OAUTH_TOKEN"], claudeLogin: "CLAUDE_CODE_OAUTH_TOKEN" }))
    if (width < 1000) click(document.querySelector("button[aria-label^='Projects and tasks']")!)
    const gear = button(coordinatorRow(), "Coordinator settings")
    expect(coordinatorRow().lastElementChild).toBe(gear)
    // Drawn as a project row's: the same icon and tool button, 44px to a finger, in the row beside its name.
    const projectGear = button(section("box-yard")!, "box-yard project settings")
    // Its ink is a step brighter on the selected row's fill, as a selected project's is.
    const shape = (b: HTMLElement) => b.className.replace(/ text-zinc-[35]00| pointer-coarse:@max-\[15rem\]\/side:hidden/g, "")
    expect(shape(gear)).toBe(shape(projectGear))
    expect(gear.className).toContain("text-zinc-300")
    expect(gear.className).toContain("pointer-coarse:h-11 pointer-coarse:w-11")
    expect(gear.querySelector("svg")!.outerHTML).toBe(projectGear.querySelector("svg")!.outerHTML)
    expect(gear.title).toBe("Coordinator settings")
    gear.focus()
    click(gear)
    const settings = dialog()!
    expect(settingsParam()).toBe("orchestrator")
    expect(settings.querySelector("[data-section=orchestrator]")!.getAttribute("aria-selected")).toBe("true")
    expect(settings.querySelector("[data-testid=coordinator-env] [data-env-key=CLAUDE_CODE_OAUTH_TOKEN]")).not.toBeNull()
    // The chat underneath never changed: it's the Coordinator's, and its row is still the selected one.
    expect(title()).toContain("Coordinator")
    click(button(settings, "Close"))
    expect(settingsParam()).toBeNull()
    expect(document.activeElement).toBe(gear)
  })

  it("keeps the row's name a button of its own: a click there picks the Coordinator, never Settings", () => {
    render(`${APP_HOME}?project=${YARD.id}`)
    click(button(nav()!, "Coordinator"))
    expect(title()).toContain("Coordinator")
    expect(settingsParam()).toBeNull()
    // The selected fill is on the row, under its name and its gear alike.
    expect(coordinatorRow().getAttribute("aria-current")).toBe("page")
  })
})

describe("Project settings from the sidebar and the Captain's ⋯", () => {
  const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
  const dialog = (heading: string) => dialogs().find((d) => d.querySelector("h2")?.textContent === heading)
  const esc = () => act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
  const settingsParam = () => new URLSearchParams(location.search).get("projectSettings")
  const openDrawer = () => click(document.querySelector("button[aria-label^='Projects and tasks']")!)

  it.each([400, 1440])("a project row's settings button opens them over the chat at %ipx", (width) => {
    viewport(width)
    render()
    if (width < 1000) openDrawer()
    const gear = button(section("box-yard")!, "box-yard project settings")
    gear.focus()
    click(gear)
    const settings = dialog("box-yard settings")!
    expect(settings.querySelector("[data-testid=project-identity-section]")!.textContent).toContain("Identity / Claude login")
    expect(settingsParam()).toBe(YARD.id)
    click(button(settings, "Close"))
    expect(settingsParam()).toBeNull()
    expect(dialog("box-yard settings")).toBeUndefined()
    // The chat underneath never changed; on a phone the drawer is still there, with focus back on the button.
    expect(title()).toContain("Coordinator")
    expect(document.activeElement).toBe(gear)
  })

  it("More projects rows have one too", () => {
    render()
    click(button(section("More projects")!, "More projects"))
    click(button(section("More projects")!, "photo-tools project settings"))
    expect(dialog("photo-tools settings")).toBeDefined()
    expect(settingsParam()).toBe(QUIET.id)
  })

  it.each([400, 1440])("the centre Captain's ⋯ opens (not clipped by its header) and reaches Project settings at %ipx", (width) => {
    viewport(width)
    render(`${APP_HOME}?project=${YARD.id}`)
    const chat = document.querySelector<HTMLElement>("[data-testid=captain-chat][data-centre]")!
    const trigger = button(chat, "box-yard Captain menu")
    trigger.focus()
    click(trigger)
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    const actions = dialog("box-yard Captain")!
    // A sheet on the body, outside the header whose overflow clipped the old popover.
    expect(chat.contains(actions)).toBe(false)
    click(button(actions, "Project settings"))
    expect(dialog("box-yard Captain")).toBeUndefined()
    expect(dialog("box-yard settings")).toBeDefined()
    expect(settingsParam()).toBe(YARD.id)
    esc()
    expect(settingsParam()).toBeNull()
    expect(document.querySelector("[data-testid=captain-chat][data-centre]")).toBe(chat)
    expect(document.activeElement).toBe(trigger)
  })

  it.each([[400, "project"], [1440, "captain"]])("the Captain's ⋯ has its cost breakdown, which its header no longer shows, at %ipx (?%s=)", (width, param) => {
    viewport(width)
    render(`${APP_HOME}?${param}=${YARD.id}`)
    // No $ beside ⋯: the spend isn't worth a header button of its own.
    expect(document.querySelector("[data-testid=spend-button]")).toBeNull()
    expect(document.querySelector("button[aria-label='Cost breakdown']")).toBeNull()
    const trigger = button(document, "box-yard Captain menu")
    trigger.focus()
    click(trigger)
    const row = button(dialog("box-yard Captain")!, "Cost breakdown")
    expect(row.getAttribute("aria-haspopup")).toBe("dialog")
    // Asked for only once it opens.
    const usage = `/api/projects/${YARD.id}/captain/usage`
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === usage)).toBe(false)
    click(row)
    expect(dialog("box-yard Captain")).toBeUndefined()
    const sheet = dialog("Cost breakdown")!
    expect(sheet.textContent).toContain("box-yard Captain")
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === usage)).toBe(true)
    // Esc closes it, with focus back on ⋯ (the row it was opened from is gone).
    esc()
    expect(dialog("Cost breakdown")).toBeUndefined()
    expect(document.activeElement).toBe(trigger)
  })

  it.each([400, 1440])("the Captain panel's ⋯ reaches Project settings, and Esc leaves settings first at %ipx", (width) => {
    viewport(width)
    render(`${APP_HOME}?captain=${YARD.id}`)
    const captain = document.querySelector<HTMLElement>("[data-testid=captain-chat]:not([data-centre])")!
    const trigger = button(document, "box-yard Captain menu") // In the panel's one header, above the chat.
    trigger.focus()
    click(trigger)
    click(button(dialog("box-yard Captain")!, "Project settings"))
    expect(dialog("box-yard settings")).toBeDefined()
    const params = new URLSearchParams(location.search)
    expect([params.get("captain"), params.get("projectSettings")]).toEqual([YARD.id, YARD.id])
    esc()
    expect(settingsParam()).toBeNull()
    expect(new URLSearchParams(location.search).get("captain")).toBe(YARD.id)
    expect(document.querySelector("[data-testid=captain-chat]:not([data-centre])")).toBe(captain)
    expect(document.activeElement).toBe(trigger)
  })
})

describe("a double click on a project's rail icon also expands the sidebar on its tasks", () => {
  afterEach(() => void vi.restoreAllMocks())
  const railIcon = (name: string) => inline()!.querySelector<HTMLButtonElement>(`button[aria-label^='${name} Captain']`)!
  const chevron = (name: string) => section(name)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!
  const drawer = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Projects and tasks']")
  /** A click (a tap, with pointerType "touch") at `at` ms: what makes it a double click is the time between two. */
  const clickAt = (el: Element, at: number, init: PointerEventInit = {}) => {
    const e = new PointerEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1, pointerType: "mouse", ...init })
    Object.defineProperty(e, "timeStamp", { value: at })
    act(() => void el.dispatchEvent(e))
  }
  const dblclick = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, detail: 2 })))
  /** Cody folded box-yard's tasks, then the sidebar to its rail. */
  const folded = () => {
    render()
    click(chevron("box-yard"))
    click(button(nav()!, "Fold the sidebar"))
    expect(inline()!.dataset.rail).toBe("true")
  }

  it("a single click opens the Captain and leaves the rail folded; the tooltip says what a double click does", () => {
    folded()
    expect(railIcon("box-yard").title).toBe("box-yard Captain, Working…, 1 task running, 1 asking you (double-click to expand)")
    clickAt(railIcon("box-yard"), 1000)
    expect(title()).toBe("box-yard Captain")
    expect(inline()!.dataset.rail).toBe("true")
    expect(localStorage.getItem("box-yard:sidebar-collapsed")).toBe("true")
  })

  it("a double click opens it, then expands the sidebar with that project's tasks unfolded and scrolled into view", () => {
    folded()
    // The list shows 100–800px, and box-yard's group sits below that.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const own = (this as HTMLElement).dataset?.sidebarGroup === YARD.id ? [900, 1000] : this.classList.contains("overflow-y-auto") ? [100, 800] : [0, 0]
      return { top: own[0], bottom: own[1], y: own[0], height: own[1] - own[0], left: 0, right: 0, x: 0, width: 0, toJSON() {} } as DOMRect
    })
    const icon = railIcon("box-yard")
    clickAt(icon, 1000)
    // The first click opened the Captain at once, without waiting to see if a second followed.
    expect(title()).toBe("box-yard Captain")
    clickAt(icon, 1150)
    expect(inline()!.dataset.rail).toBe("true")
    dblclick(icon)
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(localStorage.getItem("box-yard:sidebar-collapsed")).toBe("false")
    expect(title()).toBe("box-yard Captain")
    expect(current()).toBe("box-yard, Captain1, 1 task running")
    expect(chevron("box-yard").getAttribute("aria-expanded")).toBe("true")
    expect(section("box-yard")!.textContent).toContain("Three-pane layout")
    // Scrolled just enough to show the whole group.
    expect(nav()!.querySelector<HTMLElement>(".overflow-y-auto")!.scrollTop).toBe(200)
  })

  it("to a finger, two taps on one icon within 350ms are a double tap; the first tap still opens the Captain at once", () => {
    folded()
    const tap = (name: string, at: number) => clickAt(railIcon(name), at, { pointerType: "touch" })
    tap("box-yard", 1000)
    expect(title()).toBe("box-yard Captain")
    // Too far apart, or on two icons: single taps.
    tap("box-yard", 1000 + DOUBLE_TAP_MS + 50)
    tap("marketing-site", 1500)
    tap("box-yard", 1600)
    expect(inline()!.dataset.rail).toBe("true")
    expect(title()).toBe("box-yard Captain")
    tap("box-yard", 1600 + DOUBLE_TAP_MS)
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(chevron("box-yard").getAttribute("aria-expanded")).toBe("true")
  })

  it("beside a panel that keeps the rail, it opens the drawer on the project", () => {
    viewport(1100)
    act(() => toggleSidebarFold(YARD.id))
    render(`${APP_HOME}?captain=${SITE.id}`)
    expect(inline()!.dataset.rail).toBe("true")
    dblclick(railIcon("box-yard"))
    const fold = sidebarGroup(drawer()!, "box-yard")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!
    expect(fold.getAttribute("aria-expanded")).toBe("true")
  })

  it("when the first click takes the rail away (it closed the task that needed the room), the second only brings the project into view", () => {
    viewport(1100)
    render()
    click(chevron("box-yard"))
    click(button(section("marketing-site")!, "Refresh the portfolio"))
    expect(inline()!.dataset.rail).toBe("true")
    clickAt(railIcon("box-yard"), 1000)
    expect(inline()!.dataset.rail).toBeUndefined()
    expect(title()).toBe("box-yard Captain")
    // The second click lands on whatever row is there now, the Coordinator's say: it doesn't pick it.
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })
    Object.defineProperty(press, "timeStamp", { value: 1150 })
    act(() => void button(nav()!, "Coordinator").dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)
    clickAt(button(nav()!, "Coordinator"), 1200)
    expect(title()).toBe("box-yard Captain")
    expect(chevron("box-yard").getAttribute("aria-expanded")).toBe("true")
    // A click after that is a click.
    clickAt(button(nav()!, "Coordinator"), 2000)
    expect(title()).toContain("Coordinator")
  })
})

describe("a project's blue running count", () => {
  /** The count on a project's row in the list (its More projects row, unpinned), or on its rail tile. */
  const badge = (within: ParentNode | null | undefined) => within?.querySelector<HTMLElement>("[data-testid=project-running]") ?? null
  const figure = (b: HTMLElement | null) => b?.querySelector("[aria-hidden]")?.textContent
  const WORKING_BLUE = CUE_DOT.working.split(" ").map((c) => `.${CSS.escape(c)}`).join("")
  /** A task update as the stream applies it, and React Query's notify timer after it. */
  const live = (update: () => void) =>
    act(async () => {
      update()
      await new Promise((r) => setTimeout(r, 20))
    })

  it("counts the project's running tasks, sub-tasks at any depth, live from the tasks it already has; gone at 0", async () => {
    const qc = render()
    // box-yard: RUN works (ASK asks: not running); marketing-site has only a PR ready, so no badge.
    const yard = badge(section("box-yard"))!
    expect(figure(yard)).toBe("1")
    expect(yard.title).toBe("1 task running")
    expect(spoken(yard)).toBe(", 1 task running")
    // In the working dot's blue, and still: the working icon's pulse is the only motion.
    expect(yard.matches(WORKING_BLUE)).toBe(true)
    expect(yard.outerHTML).not.toContain("animate")
    // On the project's one line, after its name, which truncates first.
    expect(yard.parentElement!.matches("[data-open-captain]")).toBe(true)
    expect(yard.classList.contains("shrink-0")).toBe(true)
    expect(yard.parentElement!.querySelector(".truncate")!.textContent).toBe("box-yard")
    expect(badge(section("marketing-site"))).toBeNull()

    // A sub-task starts under RUN and a grandchild works under it: both count, as does a task starting elsewhere.
    const kid = task("task_kid001", YARD.id, "Split the layout", "starting", { parentTaskId: RUN.id })
    const grandkid = task("task_grand1", YARD.id, "Measure the panes", "working", { parentTaskId: kid.id })
    const queued = task("task_queue1", YARD.id, "Waiting for a slot", "queued")
    const site = task("task_site02", SITE.id, "Compress the images", "working")
    // React Query tells its observers on a timer, so wait for it.
    await live(() => qc.setQueryData(keys.tasks, [ASK, RUN, PR, OLD, kid, grandkid, queued, site]))
    expect(figure(badge(section("box-yard")))).toBe("3")
    expect(badge(section("box-yard"))!.title).toBe("3 tasks running")
    expect(figure(badge(section("marketing-site")))).toBe("1")

    // Folded, the row still says it, beside its task count.
    click(section("box-yard")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!)
    expect(section("box-yard")!.textContent).not.toContain("Split the layout")
    expect(figure(badge(section("box-yard")))).toBe("3")

    // Everything rests: no badge anywhere.
    const rest = (t: Task) => ({ ...t, status: t.status === "done" ? "done" : "idle" }) as Task
    await live(() => qc.setQueryData(keys.tasks, [ASK, RUN, PR, OLD, kid, grandkid, queued, site].map(rest)))
    expect(nav()!.querySelector("[data-testid=project-running]")).toBeNull()
  })

  it("past 9 it says 9+, and its tooltip the whole count", () => {
    const many = Array.from({ length: 12 }, (_, i) => task(`task_many${String(i).padStart(2, "0")}`, YARD.id, `Run ${i}`, i % 3 ? "working" : "starting"))
    render(APP_HOME, many)
    const yard = badge(section("box-yard"))!
    expect(figure(yard)).toBe("9+")
    expect(yard.title).toBe("12 tasks running")
    expect(spoken(yard)).toBe(", 12 tasks running")
  })

  it("an unpinned project says it on its More projects row", () => {
    render()
    // Busy, it shows unpinned; pinned and then unpinned, it moves to More projects however busy.
    click(button(section("box-yard")!, "Pin box-yard"))
    click(button(section("box-yard")!, "Unpin box-yard"))
    expect(section("box-yard")).toBeNull()
    click(button(section("More projects")!, "More projects"))
    const row = [...section("More projects")!.querySelectorAll<HTMLElement>("[data-open-captain]")].find((b) => b.dataset.openCaptain === YARD.id)!
    expect(figure(badge(row))).toBe("1")
    expect(badge(row)!.title).toBe("1 task running")
  })

  it("on the rail, in its tile's top right corner, and in its name; the asks dot moves to the left", () => {
    render()
    click(button(nav()!, "Fold the sidebar"))
    expect(inline()!.dataset.rail).toBe("true")
    const icon = inline()!.querySelector<HTMLButtonElement>("button[aria-label^='box-yard Captain']")!
    expect(icon.getAttribute("aria-label")).toBe("box-yard Captain, Working…, 1 task running, 1 asking you")
    const yard = badge(icon)!
    expect(figure(yard)).toBe("1")
    expect(yard.className).toContain("top-0 right-0")
    const cue = icon.querySelector<HTMLElement>("[data-testid=rail-project-cue]")!
    expect(cue.dataset.cue).toBe("asks")
    expect(cue.classList.contains("left-1")).toBe(true)
    // Nothing running: no count, and the dot keeps its corner.
    const site = inline()!.querySelector<HTMLButtonElement>("button[aria-label^='marketing-site Captain']")!
    expect(badge(site)).toBeNull()
  })
})

describe("Mark done from the sidebar: a ✓ on every row ready for review", () => {
  const IDLE = task("task_idle01", YARD.id, "Write the changelog", "idle", { lastActiveAt: now - 3 * 24 * 3_600_000 })
  const LOGO = task("task_logo01", SITE.id, "Design the logo", "idle")
  const kid = (n: number, status: TaskStatus = "idle") =>
    task(`task_logod${n}`, SITE.id, `Logo designer ${n}`, status, { parentTaskId: LOGO.id, rootTaskId: LOGO.id, createdAt: now - 50_000 + n })
  const checks = (within: ParentNode) => [...within.querySelectorAll<HTMLButtonElement>("[data-testid=sidebar-mark-done]")]
  const labels = (within: ParentNode) => checks(within).map((b) => b.getAttribute("aria-label"))
  const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")

  afterEach(() => {
    act(() => {
      for (const id of [IDLE.id, LOGO.id, PR.id]) undoClose(id)
    })
    resetClosedTasks()
  })

  it("idle and PR-ready rows end with a visible ✓ and a 44px touch target", () => {
    render(APP_HOME, [ASK, RUN, PR, IDLE, LOGO, kid(1), kid(2)])
    expect(labels(section("box-yard")!)).toEqual(["Mark Write the changelog done"])
    // A tree's row names what it closes with it.
    expect(labels(section("marketing-site")!)).toEqual([
      "Mark Refresh the portfolio done",
      "Mark Design the logo and its 2 sub-tasks done",
      "Mark Logo designer 1 done",
      "Mark Logo designer 2 done",
    ])
    expect(labels(section("Waiting on you")!)).toEqual(["Mark Refresh the portfolio done"])
    for (const b of checks(nav()!)) {
      expect(b.className).not.toContain("opacity-0")
      expect(b.className).not.toContain("pointer-coarse:hidden")
      expect(b.className).toContain("pointer-coarse:h-11 pointer-coarse:w-11")
      expect(b.className).toContain("h-8 w-8")
      expect(b.closest("[role=menu], [role=dialog]")).toBeNull()
    }
  })

  it("a ✓ marks the task done at once, with Undo, and sends nothing in the undo window", () => {
    render(APP_HOME, [ASK, RUN, IDLE])
    click(checks(section("box-yard")!)[0]!)
    expect(section("box-yard")!.textContent).not.toContain("Write the changelog")
    expect(currentToasts().map((t) => [t.title, t.body, t.action?.label])).toEqual([["Marked done", "Write the changelog", "Undo"]])
    expect(posts()).toEqual([])
    act(() => currentToasts()[0]!.action!.onClick())
    expect(section("box-yard")!.textContent).toContain("Write the changelog")
  })

  it.each([1440, 400].flatMap((width) => [false, true].flatMap((selected) => ["idle", "failed"].map((status) => ({ width, selected, status: status as "idle" | "failed" })))))(
    "the direct check works on $status at $width px on a selected=$selected row without navigating",
    async ({ width, selected, status }) => {
      viewport(width)
      render(`/?session=${selected ? IDLE.id : RUN.id}`, [RUN, { ...IDLE, status }])
      if (width === 400) click(document.querySelector('[data-testid="task-header"] button[aria-label^="Projects and tasks"]')!)
      const row = section("box-yard")!.querySelector(`[data-open-task="${IDLE.id}"]`)!.closest<HTMLElement>('[role="treeitem"]')!
      expect(row.getAttribute("aria-current") === "page").toBe(selected)
      const before = location.href
      click(checks(row)[0]!)
      expect(location.href).toBe(before)
      expect(currentToasts().find((t) => t.title === "Marked done")?.body).toBe(IDLE.title)
      expect(posts()).toEqual([])
      act(() => currentToasts().find((t) => t.title === "Marked done")!.action!.onClick())
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)) })
      expect(section("box-yard")!.textContent).toContain(IDLE.title)
      expect(location.href).toBe(before)
    },
  )

  it("failed rows open the task and have no delete controls, action menus or swipe capture", () => {
    const failed = { ...IDLE, status: "failed" as const }
    render(APP_HOME, [RUN, failed])
    const row = section("box-yard")!.querySelector(`[data-open-task="${failed.id}"]`)!.closest<HTMLElement>('[role="treeitem"]')!
    expect(row.querySelector('[data-delete-task], [data-sidebar-delete], [data-row-actions]')).toBeNull()
    // Its one action is Mark done, which Shift+Enter clicks; nothing deletes it.
    expect(row.getAttribute("aria-keyshortcuts")).toBe("Shift+Enter")
    expect(checks(row)).toHaveLength(1)
    const open = row.querySelector<HTMLButtonElement>('[data-open-task]')!
    const capture = vi.fn()
    row.setPointerCapture = capture
    for (const [type, x] of [["pointerdown", 100], ["pointermove", 180], ["pointerup", 180]] as const) {
      const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: 1, clientX: x, clientY: 100 })
      act(() => { open.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
    }
    expect(capture).not.toHaveBeenCalled()
    expect(row.querySelector('[data-sidebar-delete]')).toBeNull()
    expect(nav()!.textContent).not.toContain("Swipe rows")
    click(open)
    expect(new URLSearchParams(location.search).get("session")).toBe(failed.id)
    expect(document.querySelector('header [data-delete-task]')).not.toBeNull()
  })

  it("a tree's ✓ closes the whole tree, which leaves together; while a sub-task asks, the tree has none", () => {
    render(APP_HOME, [ASK, RUN, LOGO, kid(1), kid(2)])
    const site = () => section("marketing-site")
    click(checks(site()!)[0]!)
    // Its sub-tasks don't stay behind as rows of their own while the close is on its way.
    expect(site()?.textContent ?? "").not.toMatch(/Design the logo|Logo designer/)
    act(() => currentToasts()[0]!.action!.onClick())
    expect(site()!.textContent).toContain("Logo designer 2")

    act(() => root.unmount())
    root = createRoot(host)
    render(APP_HOME, [ASK, RUN, LOGO, kid(1), kid(2, "needs_input")])
    expect(labels(site()!)).toEqual(["Mark Logo designer 1 done"])
  })

  it("a tree with a sub-task running keeps its ✓, which asks before it stops it: Cancel leaves the tree as it was", async () => {
    render(APP_HOME, [ASK, RUN, LOGO, kid(1), kid(2, "working")])
    const site = () => section("marketing-site")
    expect(labels(site()!)).toEqual(["Mark Design the logo and its 2 sub-tasks done", "Mark Logo designer 1 done"])
    const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")

    click(checks(site()!)[0]!)
    expect(dialog()!.textContent).toContain("Stop its running sub-task?")
    expect(dialog()!.querySelector("[data-testid=confirm-tasks]")!.textContent).toBe("Logo designer 2")
    // Cancel has the focus: Enter, or a slip, keeps the work going.
    expect(document.activeElement?.textContent).toBe("Cancel")
    await act(async () => void button(dialog()!, "Cancel").click())
    expect(dialog()).toBeNull()
    expect(site()!.textContent).toContain("Design the logo")
    expect(currentToasts()).toEqual([])
    expect(posts()).toEqual([])

    click(checks(site()!)[0]!)
    await act(async () => void button(dialog()!, "Stop and mark done").click())
    expect(dialog()).toBeNull()
    expect(site()?.textContent ?? "").not.toMatch(/Design the logo|Logo designer/)
    expect(currentToasts().map((t) => [t.title, t.action?.label])).toEqual([["Marked done", "Undo"]])
    // Nothing is sent in the undo window: Undo still stops nothing.
    expect(posts()).toEqual([])
    act(() => currentToasts()[0]!.action!.onClick())
    expect(site()!.textContent).toContain("Logo designer 2")
  })
})
