// @vitest-environment happy-dom
// A chat's running cost on its composer's row (SessionCost.tsx): the task's, a Captain's or the Coordinator's spend so
// far as quiet text before Send's group, with a tooltip saying what it is. It's the Cost breakdown sheet's own total
// (one query for both, so they never disagree), it refetches as runs are recorded, a press opens the sheet, and it
// counts as fixed row width (lib/composerRow.ts), so the tools fold into More rather than crowd it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, createElement, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Composer } from "../web/src/components/Composer.js"
import { TaskComposer } from "../web/src/components/CaptainForward.js"
import { costSlots, sessionCostView } from "../web/src/components/SessionCost.js"
import { spendUrl, type SpendScope } from "../web/src/components/SpendBreakdown.js"
import { foldPlan } from "../web/src/lib/composerRow.js"
import { keys } from "../web/src/lib/queries.js"
import { resetDrafts } from "../web/src/lib/composerDraft.js"
import { buildSpend, type SpendRow, type SpendTask } from "../server/spendBreakdown.js"
import type { SpendBreakdown } from "../shared/spendBreakdown.js"
import type { Project, SettingsInfo, Task } from "../shared/types.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.UTC(2026, 10, 2, 9)

function row(r: Partial<SpendRow>): SpendRow {
  return {
    id: `use_${Math.random().toString(36).slice(2)}`,
    source: "task",
    runKind: "turn",
    projectId: "prj_demo01",
    taskId: "task_abc123",
    sessionId: "ses_1",
    model: "claude-opus-5-5",
    loginId: null,
    startedAt: T0,
    costUsd: 1,
    reportedUsd: 1,
    prevReportedUsd: null,
    costEstimated: false,
    inputTokens: 1_000,
    cacheCreationInputTokens: 2_000,
    cacheReadInputTokens: 30_000,
    outputTokens: 400,
    harness: "claude",
    turnId: null,
    durationMs: 90_000,
    ...r,
  }
}

const TASKS: SpendTask[] = [
  { id: "task_abc123", title: "Login form", agentCli: "claude" },
  { id: "task_sub001", title: "Example subtask", agentCli: "claude" },
]
const spend = (rows: SpendRow[], scope: SpendBreakdown["scope"] = "task") =>
  buildSpend({ scope, tasks: scope === "task" ? TASKS : undefined, sessionRates: new Map(), rows })

const PROJECT = { id: "prj_demo01", name: "demo", color: "lime", createdAt: 1 } as Project
const task = (patch: Partial<Task> = {}) =>
  ({ id: "task_abc123", projectId: PROJECT.id, title: "Login form", status: "idle", pendingCount: 0, parentTaskId: null, claudeCostUsd: 1.2, claudeTokens: 33_400, ...patch }) as Task

let root: Root
let host: HTMLElement
let qc: QueryClient
let requests: string[]
let answers: Record<string, SpendBreakdown>

beforeEach(() => {
  resetDrafts()
  requests = []
  answers = {}
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(url)
    const answer = answers[url]
    // Anything else the box asks for (settings, pull requests) never answers.
    if (!answer) return new Promise(() => {})
    return new Response(JSON.stringify(answer))
  })
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  qc.setQueryData(keys.projects, [PROJECT])
  qc.setQueryData(keys.agentSettings, { settings: { ownerName: "Ada" } } as unknown as SettingsInfo)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)))
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const readout = () => byTestId("session-cost")
const usage = () => requests.filter((u) => u.endsWith("/usage"))

function taskBox(t: Task) {
  const panel = createRef<HTMLElement>()
  act(() =>
    root.render(
      createElement(QueryClientProvider, { client: qc }, createElement("section", { ref: panel }, createElement(TaskComposer, { task: t, project: PROJECT, panelRef: panel, onSubmit: async () => {} }))),
    ),
  )
}

function chatBox(cost: SpendScope | null) {
  const panel = createRef<HTMLElement>()
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement("section", { ref: panel }, createElement(Composer, { onSubmit: () => {}, placeholder: "Ask the Coordinator…", panelRef: panel, historyKey: "coordinator", files: false, cost })),
      ),
    ),
  )
}

describe("sessionCostView", () => {
  const scope: SpendScope = { kind: "task", id: "task_abc123", title: "Login form" }

  it("is the breakdown's own total, with a tooltip that says what it is and what the subtasks add", () => {
    const data = spend([row({ costUsd: 1.2, reportedUsd: 1.2 }), row({ costUsd: 0.35, reportedUsd: 0.35, costEstimated: true }), row({ taskId: "task_sub001", costUsd: 2, reportedUsd: 2 })])
    const view = sessionCostView(scope, data)!
    expect(view.text).toBe("$1.55")
    expect(view.title).toBe("Session cost so far: $1.55, ≈$0.35 of it estimated from tokens, $3.55 with its subtasks. Opens the cost breakdown")
    expect(view.slots).toBe(1)
  })

  it("says $0.00 before any run, and marks runs with no cost rather than counting them as $0", () => {
    expect(sessionCostView(scope, spend([]))!.text).toBe("$0.00")
    const some = sessionCostView(scope, spend([row({ costUsd: 0.5, reportedUsd: 0.5 }), row({ harness: "codex", costUsd: 0, reportedUsd: 0 })]))!
    expect(some.text).toBe("$0.50+")
    expect(some.title).toContain("plus 1 run with no cost reported")
  })

  it("shows the tokens when no run reported a cost (Codex, Cursor), never $0.00", () => {
    const view = sessionCostView({ kind: "captain", projectId: "prj_demo01", name: "demo" }, spend([row({ source: "captain", taskId: null, harness: "codex", costUsd: 0, reportedUsd: 0 })], "captain"))!
    expect(view.text).toBe("33k tok")
    expect(view.title).toBe("Captain's cost so far: unknown, its agent CLI reported 33,400 tokens but no cost. Opens the cost breakdown")
  })

  it("shows a task's own spend until its breakdown loads; a Captain or the Coordinator shows nothing yet", () => {
    expect(sessionCostView({ ...scope, costUsd: 0.42 }, undefined)!.text).toBe("$0.42")
    expect(sessionCostView(scope, undefined)).toBeNull()
    expect(sessionCostView({ kind: "coordinator" }, undefined)).toBeNull()
  })

  it("is as wide as its text: one 44px button up to $9.99, wider from there", () => {
    expect(costSlots("$1.24")).toBe(1)
    expect(costSlots("$12.34")).toBe(1.25)
    expect(costSlots("$123.45")).toBe(1.5)
    expect(costSlots("$1,234.56")).toBe(1.75)
  })
})

describe("the running cost on the composer's row", () => {
  it("a task's box shows its own spend at once, then the breakdown's total, as quiet tabular text with a tooltip", async () => {
    const t = task()
    answers[spendUrl({ kind: "task", id: t.id, title: t.title })] = spend([row({ costUsd: 1.2, reportedUsd: 1.2 }), row({ costUsd: 0.04, reportedUsd: 1.24, prevReportedUsd: 1.2 })])
    taskBox(t)
    expect(readout()!.textContent).toBe("$1.20")
    await settle()
    expect(readout()!.textContent).toBe("$1.24")
    expect(readout()!.title).toBe("Session cost so far: $1.24. Opens the cost breakdown")
    expect(readout()!.tagName).toBe("BUTTON")
    expect(readout()!.getAttribute("aria-haspopup")).toBe("dialog")
    expect(readout()!.className).toContain("tabular-nums")
    expect(readout()!.className).toContain("text-zinc-500")
    // 44px to a finger (and below 32rem); no motion.
    expect(readout()!.className).toMatch(/(^| )h-11( |$)/)
    expect(readout()!.className).toContain("min-w-11")
    expect(readout()!.className).not.toMatch(/transition|animate/)
    // It leads Send's group, edge to edge with it (no gap: lib/composerRow.ts counts only its width), Send last.
    const group = readout()!.parentElement!
    expect(group.className).not.toMatch(/gap-/)
    expect(group.lastElementChild!.lastElementChild!.getAttribute("type")).toBe("submit")
    expect(usage()).toEqual(["/api/tasks/task_abc123/usage"])
  })

  it("opens the Cost breakdown sheet on the same numbers, without asking again", async () => {
    const t = task()
    answers[spendUrl({ kind: "task", id: t.id, title: t.title })] = spend([row({ costUsd: 1.2, reportedUsd: 1.2 })])
    taskBox(t)
    await settle()
    await act(async () => void readout()!.click())
    await settle()
    const sheet = document.querySelector('[role="dialog"]')!
    expect(sheet.querySelector("h2")!.textContent).toBe("Cost breakdown")
    expect(sheet.querySelector('[data-testid="spend-total"]')!.textContent).toBe(readout()!.textContent)
    expect(usage()).toEqual(["/api/tasks/task_abc123/usage"])
  })

  it("refetches when a run is recorded (the task's spend changes), keeping the last figure meanwhile", async () => {
    const t = task()
    const url = spendUrl({ kind: "task", id: t.id, title: t.title })
    answers[url] = spend([row({ costUsd: 1.2, reportedUsd: 1.2 })])
    taskBox(t)
    await settle()
    answers[url] = spend([row({ costUsd: 1.2, reportedUsd: 1.2 }), row({ costUsd: 0.8, reportedUsd: 2, prevReportedUsd: 1.2 })])
    taskBox(task({ claudeCostUsd: 2, claudeTokens: 66_800 }))
    expect(readout()!.textContent).toBe("$1.20")
    await settle()
    expect(readout()!.textContent).toBe("$2.00")
    expect(usage()).toEqual([url, url])
  })

  it("the Coordinator's box asks for the Coordinator's breakdown and holds a button's space until it comes", async () => {
    answers["/api/orchestrator/usage"] = spend([row({ source: "orchestrator", taskId: null, projectId: null, costUsd: 3.5, reportedUsd: 3.5 })], "coordinator")
    chatBox({ kind: "coordinator", version: "1:false" })
    expect(readout()).toBeNull()
    expect(byTestId("session-cost-pending")!.className).toContain("w-11")
    await settle()
    expect(byTestId("session-cost-pending")).toBeNull()
    expect(readout()!.textContent).toBe("$3.50")
    expect(readout()!.title).toBe("Coordinator's cost so far: $3.50. Opens the cost breakdown")
    expect(usage()).toEqual(["/api/orchestrator/usage"])
    await act(async () => void readout()!.click())
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("The Coordinator")
  })

  it("a Captain's box asks for its project's Captain's breakdown", async () => {
    const scope: SpendScope = { kind: "captain", projectId: "prj_demo01", name: "demo", version: "5:false" }
    answers[spendUrl(scope)] = spend([row({ source: "captain", taskId: null, costUsd: 0.9, reportedUsd: 0.9 })], "captain")
    chatBox(scope)
    await settle()
    expect(readout()!.textContent).toBe("$0.90")
    expect(readout()!.title).toBe("Captain's cost so far: $0.90. Opens the cost breakdown")
    expect(usage()).toEqual(["/api/projects/prj_demo01/captain/usage"])
  })

  it("a box without a cost (a side thread) has no readout and asks for nothing", async () => {
    chatBox(null)
    await settle()
    expect(readout()).toBeNull()
    expect(byTestId("session-cost-pending")).toBeNull()
    expect(usage()).toEqual([])
  })

  it("counts as fixed width on the row, so the tools fold into More before it would crowd Send", () => {
    // A working task's row (Mic, Stop, Send never fold; Side question and Captain chips, Send to and Attach do).
    const parts = { fixed: 3, picks: 0, expand: 0, tools: [{ slots: 1, labelled: 2.5 }, { slots: 1, labelled: 2.5 }], sendTo: 1, attach: 1 }
    const without = foldPlan(parts, { stop: true })
    const withCost = foldPlan({ ...parts, fixed: parts.fixed + 1 }, { stop: true })
    // The chips and Attach each need one more button's width to stay on the row.
    expect(withCost.tools! - without.tools!).toBe(2.75)
    expect(withCost.attach! - without.attach!).toBe(2.75)
    // A 320px phone's box (17.875rem) still fits Mic, Stop, Send, the cost, More and Attach; the chips go in More.
    expect(withCost.attach!).toBeLessThanOrEqual(17.875)
    expect(withCost.tools!).toBeGreaterThan(17.875)
  })
})
