// What a thread runs on: its harness, model and effort, a chip on its box's row (ThreadView in SideThread.tsx). The
// chip names the model and effort the next answer runs on; a press opens the same sheet as the chats' readouts
// (ChatRuns.tsx, PickerSheet): Default (Settings › Quick questions), or a harness › its model › its effort. A thread not started
// yet keeps the pick on its draft; a started one saves it (POST /api/threads/:id/picks), and its next answer runs
// there, with what was said so far. Only the harnesses a chat can run on (Claude Code, Codex) that are installed and
// logged in on Box Yard's computer are offered.
import { useId, useMemo, useState, type Ref } from "react"
import { Asterisk, ChevronRight, MousePointer2, SquareTerminal, Undo2, type LucideIcon } from "lucide-react"
import { PickerSheet, Marked } from "./PickerSheet"
import { ComposerMenuItem, useCloseMore, useToolFold, useToolLabel } from "./ComposerMenu"
import { Loading } from "./Loading"
import { cx } from "./ui"
import { useCodexModels, useCursorModels, useHarnessTargets, useModelCatalog, useModels } from "../lib/queries"
import { useThreadDefaults, type ThreadChat } from "../lib/threads"
import { harnessModelTargets } from "../../../shared/harnessPicks"
import { filterRunTargets, type RunTarget } from "../../../shared/runTargets"
import { searchRunTargets, searchWords } from "../../../shared/runTargetSearch"
import { AGENT_CLI_SHORT, CODEX_MODELS, isManagerCli, type AgentCli, type ManagerCli } from "../../../shared/agentCli"
import { EFFORT_LABEL, claudeIdLabel, findModel } from "../../../shared/models"
import { inMenu, labelFrom, onRow } from "../lib/composerRow"
import { useManagers } from "../lib/plugins"
import { THIS_COMPUTER } from "../../../shared/machines"
import type { HarnessDefaults } from "../../../shared/harnessDefaults"
import type { Effort, ThreadPicks, ThreadRuns } from "../../../shared/types"

/** Each harness's glyph, as the composer's pickers draw it (RunTargetMenu.tsx). */
export const HARNESS_ICON: Record<AgentCli, LucideIcon> = { claude: Asterisk, codex: SquareTerminal, cursor: MousePointer2, opencode: SquareTerminal }
const ICON = HARNESS_ICON
const NO_DEFAULTS: HarnessDefaults = {
  claude: { model: "", effort: null },
  codex: { model: "", effort: null },
  cursor: { model: "", effort: null },
  opencode: { model: "", effort: null },
}
/** The sheet's first row: no picks, so Settings › Quick questions (over the chat's own harness) decide. */
const DEFAULT_TOKEN = "default"

/** How wide the chip is on the row, in its 44px slots: its icon alone, or with "Haiku 4.5 · Low". */
export const PICKER_SLOTS = { slots: 1, labelled: 128 / 44 }

const CHIP =
  "relative inline-flex h-8 max-w-44 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs whitespace-nowrap text-zinc-400 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-yard-500/40 focus-visible:outline-none pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:px-2.5"

/** A model's short name: "Haiku 4.5", "GPT-5.5", or the id itself (Cursor's and OpenCode's ids are their names). */
export function useModelName() {
  const claude = useModels()
  return (cli: AgentCli, id: string | null) => {
    if (!id) return "Default"
    if (cli === "codex") return CODEX_MODELS.find((m) => m.id === id)?.label ?? id
    if (cli !== "claude") return id
    return findModel(claude, id)?.label ?? claudeIdLabel(id) ?? id
  }
}

/** A harness, model and effort, as a thread's, a chat's or a task's next turn runs. */
export type RunsOn = { harness: AgentCli; model: string | null; effort: string }
/** Picks of any harness: a thread's and a chat's are Claude Code or Codex, a task's any of them. */
export type AnyPicks = { harness?: AgentCli | null; model?: string | null; effort?: Effort | null }

/** What the chip says: the model and effort the next answer runs on. */
export function runsWords(runs: RunsOn, name: (cli: AgentCli, id: string | null) => string) {
  const effort = EFFORT_LABEL[runs.effort as Effort]
  return [name(runs.harness, runs.model), effort].filter(Boolean).join(" · ")
}

/** What it runs on, picked or not: the thread's own (`runs`, the server's word), else what the picks and defaults say. */
function effective(picks: ThreadPicks, defaults: ThreadRuns | undefined, runs: ThreadRuns | undefined): ThreadRuns | null {
  if (runs) return runs
  if (!defaults) return null
  const harness = picks.harness ?? defaults.harness
  const same = harness === defaults.harness
  return { harness, model: picks.model ?? (same ? defaults.model : null), effort: picks.effort ?? (same ? defaults.effort : "") }
}

/**
 * The chip on the thread's box (`tool`: its place in the row's tools); a press opens the sheet (`onOpen`, PickerPanel,
 * which the thread shows). `runs`: what the started thread's next answer runs on (SideThread.runs).
 */
export function ThreadPicker({ chat, tool, picks, runs, onOpen, buttonRef }: { chat: ThreadChat; tool: number; picks: ThreadPicks; runs?: ThreadRuns; onOpen: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  const defaults = useThreadDefaults(chat).data
  const name = useModelName()
  const now = effective(picks, defaults, runs)
  const words = now ? runsWords(now, name) : "Default"
  const cli = now?.harness ?? "claude"
  const Icon = ICON[cli]
  const fold = useToolFold(tool)
  const label = useToolLabel(tool)
  const picked = isPicked(picks)
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="thread-picker"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={`Harness, model and effort: ${AGENT_CLI_SHORT[cli]}, ${words}`}
      title={`Runs on ${AGENT_CLI_SHORT[cli]}${now ? `, ${words}` : ""}${picked ? "" : " (Settings › Quick questions)"}. Change it`}
      className={cx(CHIP, onRow(fold), picked && "text-yard-200")}
    >
      <Icon className={cx("h-3.5 w-3.5 shrink-0", picked ? "text-yard-400" : "text-zinc-500")} aria-hidden />
      <span className={cx("min-w-0 truncate", labelFrom(label))}>{words}</span>
    </button>
  )
}

export const isPicked = (picks: AnyPicks) => Boolean(picks.harness || picks.model || picks.effort)

/** What the sheet shows as now: the thread's picks over the chat's defaults. */
export function useThreadRuns(chat: ThreadChat, picks: ThreadPicks, runs?: ThreadRuns) {
  return effective(picks, useThreadDefaults(chat).data, runs)
}

/** The chip's line in the box's More menu, while the row is too narrow for it. */
export function ThreadPickerLine({ chat, tool, picks, runs, onOpen }: { chat: ThreadChat; tool: number; picks: ThreadPicks; runs?: ThreadRuns; onOpen: () => void }) {
  const close = useCloseMore()
  const defaults = useThreadDefaults(chat).data
  const name = useModelName()
  const now = effective(picks, defaults, runs)
  return (
    <ComposerMenuItem
      data-testid="more-thread-picker"
      className={inMenu(useToolFold(tool))}
      icon={ICON[now?.harness ?? "claude"]}
      label="Harness, model and effort"
      detail={now ? `${AGENT_CLI_SHORT[now.harness]} · ${runsWords(now, name)}` : undefined}
      onClick={() => {
        close()
        onOpen()
      }}
    />
  )
}

/** What else the sheet can be for than a thread's picks (a chat's own, a task's): ChatRuns.tsx. */
export interface PickerOptions {
  /** The harnesses it lists, already filtered to the ones the owner added (lib/plugins.ts). Default: a chat's (useManagers). */
  clis?: readonly AgentCli[]
  /** Its breadcrumb's first word: "Thread runs on". */
  heading?: string
  /** What its Default row follows: "Settings › Quick questions". */
  defaultDetail?: string
  /** Where the harnesses' availability is checked: Box Yard's own computer by default. */
  where?: { projectId: string | null; runsOn: string | null }
  /** Settings' saved model and effort per harness, said under each harness's Default model row; none by default. */
  defaults?: HarnessDefaults
  /** Why a row can't be picked now (a task mid-turn can't move to another harness), or null. */
  blocked?: (t: RunTarget) => string | null
}

/**
 * The sheet: Default, then each harness, its models, and a model's efforts. Search finds any level at once ("opus
 * high"). A pick closes it. A thread's by default; `options` make it a chat's or a task's (ChatRuns.tsx).
 */
export function PickerPanel({ picks, now, onPick, onClose, returnFocus, options: o = {} }: { chat?: ThreadChat; picks: AnyPicks; now: RunsOn | null; onPick: (picks: AnyPicks) => void; onClose: () => void; returnFocus: () => HTMLElement | null; options?: PickerOptions }) {
  const id = useId()
  const [level, setLevel] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  // A list the caller builds each render (useHarnesses): the same harnesses keep the same rows.
  // A thread's: Claude Code and Codex, as far as the owner added them (Settings › Plugins).
  const managers = useManagers(isManagerCli(picks.harness) ? picks.harness : null)
  const clisKey = (o.clis ?? managers).join()
  const clis = useMemo(() => clisKey.split(",") as AgentCli[], [clisKey])
  // Threads run on Box Yard's own computer, as the chats do.
  const harnesses = useHarnessTargets(o.where?.projectId ?? null, o.where ? o.where.runsOn : THIS_COMPUTER, true, "focus")
  const claude = useModelCatalog()
  const codex = useCodexModels()
  const cursor = useCursorModels(clis.includes("cursor"))
  const name = useModelName()
  const saved = o.defaults
  const blocked = o.blocked
  const all = useMemo(() => {
    const available = harnesses.data?.filter((h) => clis.includes(h.value as AgentCli))
    if (!available) return null
    return harnessModelTargets(available, { defaults: saved ?? NO_DEFAULTS, claude: claude.data?.models, codex: codex.data?.models, cursor: cursor.data?.models ?? [] }).map((t) => {
      const row = t.under
        ? { ...t, detail: t.effort ? null : t.hint ?? null, defaultLabel: t.defaultLabel && "Default effort" }
        : { ...t, detail: saved ? t.detail : null, defaultLabel: "Default model" }
      const why = blocked?.(row) ?? null
      return why ? { ...row, disabled: why } : row
    })
  }, [harnesses.data, clis, saved, blocked, claude.data?.models, codex.data?.models, cursor.data?.models])
  const parent = level ? all?.find((t) => t.token === level) : undefined
  const words = useMemo(() => searchWords(query), [query])
  const options = useMemo<RunTarget[]>(() => {
    if (!all) return []
    if (words.length) return searchRunTargets(all, query, parent)
    const rows = filterRunTargets(all, level ?? "")
    if (level) return rows
    const base: RunTarget = { token: DEFAULT_TOKEN, value: DEFAULT_TOKEN, kind: "harness", label: "Default", detail: o.defaultDetail ?? "Settings › Quick questions", disabled: null }
    return [base, ...rows]
  }, [all, words.length, query, parent, level, o.defaultDetail])
  const opens = (t: RunTarget) => t.token !== level && t.token !== DEFAULT_TOKEN && Boolean(all?.some((x) => x.under === t.token))
  const isOn = (t: RunTarget) =>
    t.token === DEFAULT_TOKEN
      ? !picks.harness && !picks.model && !picks.effort
      : t.value === picks.harness && (t.model ?? null) === (picks.model ?? null) && (t.effort ?? null) === (picks.effort ?? null)
  const go = (to: string | null) => {
    setLevel(to)
    setQuery("")
    setActive(0)
  }
  const pick = (t: RunTarget) => {
    if (t.token === DEFAULT_TOKEN) return onPick({ harness: null, model: null, effort: null })
    if (opens(t) && !words.length) return go(t.token)
    onPick({ harness: t.value as AgentCli, model: t.model ?? null, effort: t.effort ?? null })
  }
  const trail = [o.heading ?? "Thread runs on", ...(parent ? [parent.under ? (parent.menuLabel ?? parent.label) : parent.label] : [])]
  const up = parent ? () => go(parent.under ?? null) : undefined
  return (
    <PickerSheet
      testId="thread-picker-menu"
      kind="agent"
      trail={trail}
      onClose={onClose}
      back={up}
      returnFocus={returnFocus}
      query={query}
      onQuery={(q) => {
        setQuery(q)
        setActive(0)
      }}
      placeholder={parent?.under ? "Search efforts" : parent ? `Search ${parent.label} models` : "Search, e.g. haiku low"}
      searchLabel="Search harnesses, models and efforts"
      listId={id}
      options={options}
      active={Math.min(active, Math.max(0, options.length - 1))}
      setActive={setActive}
      keyOf={(t) => t.token}
      disabled={(t) => t.disabled}
      groupOf={(t) => (words.length || !level ? undefined : t.group)}
      onPick={pick}
      enterWord={(t) => (opens(t) && !words.length ? "open" : undefined)}
      rowProps={(t) => ({ "data-token": t.token })}
      row={(t, on) => <PickRow t={t} on={on} picked={isOn(t)} opens={opens(t) && !words.length} words={words} own={t.token === level} />}
      status={harnesses.isError ? <p role="alert" className="px-4 py-3 text-sm text-amber-300">Couldn't check which harnesses are logged in.</p> : !all ? <Loading kind="rows" label="Checking the harnesses" className="px-3 py-3" /> : undefined}
      empty={<>No matches for “{query.trim()}”.</>}
      note={now ? <span>Now: {AGENT_CLI_SHORT[now.harness]} · {runsWords(now, name)}</span> : undefined}
    />
  )
}

function PickRow({ t, on, picked, opens, words, own }: { t: RunTarget; on: boolean; picked: boolean; opens: boolean; words: string[]; own: boolean }) {
  const Icon = t.token === DEFAULT_TOKEN ? Undo2 : (ICON[t.value as AgentCli] ?? Asterisk)
  const title = own ? (t.defaultLabel ?? t.label) : words.length ? t.label : (t.menuLabel ?? t.label)
  const second = t.disabled ?? t.detail
  return (
    <>
      <Icon className={cx("h-4 w-4 shrink-0", on || picked ? "text-yard-400" : "text-zinc-500")} aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx("min-w-0 truncate", picked && "text-yard-200")}>
          <Marked text={title} words={words} />
          {picked && <span className="sr-only"> (picked)</span>}
        </span>
        {second && <span className={cx("min-w-0 truncate text-xs", t.disabled ? "text-amber-300/80" : "text-zinc-500")}>{second}</span>}
      </span>
      {opens && <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" aria-label="More options" />}
    </>
  )
}
