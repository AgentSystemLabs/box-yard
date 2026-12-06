// What a chat runs on, on its composer's row: its harness, model and effort ("Claude · Opus 5.5 · High"), always there,
// before the running cost. A press opens the same sheet a thread's chip does (ThreadPicker.tsx's PickerPanel), and a
// pick there is for that chat only:
// - the Coordinator's and a Captain's chat keep their own picks over Settings › Coordinator (server/chatRuns.ts);
//   Default goes back to Settings'. Their next turn runs there.
// - a task (or sub-task) pins its model and effort for its next turns on the harness it has; Default clears the pins,
//   so the project's or Settings' choice and routing apply again. Another harness continues the task there (its
//   Continue with another agent: same task, a new CLI session with a recap), only between turns.
// The words shorten as the box narrows (lib/composerRow.ts `runs`): the harness goes first, then the effort, then the
// model, down to the harness's icon; its title and name always say all of it.
import { useCallback, useMemo, useRef, useState } from "react"
import { AGENT_CLI_LABEL, AGENT_CLI_SHORT, type AgentCli } from "../../../shared/agentCli"
import { EFFORT_LABEL } from "../../../shared/models"
import { modelName } from "../../../shared/modelName"
import { harnessDefaults } from "../../../shared/harnessDefaults"
import type { RunTarget } from "../../../shared/runTargets"
import type { Effort, Task, ThreadPicks } from "../../../shared/types"
import { useAgentSettings, useCaptainState, useChatPicks, useContinueTask, useCursorModels, useModels, useOrchestratorState, useTaskPins } from "../lib/queries"
import { useHarnesses, useManagers } from "../lib/plugins"
import { confirmDialog } from "../lib/confirm"
import { inMenu, onRow } from "../lib/composerRow"
import { HARNESS_ICON, PickerPanel, isPicked, type AnyPicks, type PickerOptions, type RunsOn } from "./ThreadPicker"
import { cx } from "./ui"

/** Whose readout: the Coordinator's chat, a project's Captain's, or a task's. */
export type ChatRunsScope = { kind: "coordinator" } | { kind: "captain"; projectId: string } | { kind: "task"; task: Task }

export interface ChatRunsView {
  harness: AgentCli
  /** Its words, shortest first: "Opus 5.5", "Opus 5.5 · High", "Claude · Opus 5.5 · High". One to three: a form that
   *  says no more than the one before (Cursor has no effort; Codex's default model is named by the harness) is left out. */
  forms: string[]
  /** What each form adds to the one before (its icon first), in the row's 44px buttons (lib/composerRow.ts `runs`). */
  slots: number[]
  /** Its tooltip and name: all of it, and where it comes from. */
  title: string
  /** The chat (or task) has a pick of its own, rather than its Default. */
  picked: boolean
}

/** A task rests between turns: only then can it move to another harness (TaskManager.continueTask). */
const RESTING: readonly string[] = ["idle", "failed", "pr_ready"]

/**
 * About how wide 12px Inter draws `text`, in px: narrow letters, wide ones and the rest. A little generous, so a form
 * that's said to fit does (the box's Chromium rounds glyph advances differently from a Mac's).
 */
function textPx(text: string): number {
  let px = 0
  for (const c of text) px += /[ilI.,:;'|!·\s1tfrj()]/.test(c) ? 3.6 : /[mwMWOGQDHN@%]/.test(c) ? 9.6 : /[A-Z0-9]/.test(c) ? 7.8 : 6.6
  return px
}

/** The button's padding, icon and gap around its words. */
const CHROME_PX = 8 + 14 + 4 + 8
const toSlots = (px: number) => Math.ceil(px / 44 / 0.25) * 0.25

function view(now: RunsOn, picked: boolean, from: string, name: (cli: AgentCli, id: string | null) => string): ChatRunsView {
  const model = name(now.harness, now.model)
  const effort = EFFORT_LABEL[now.effort as Effort] ?? ""
  // No model of its own (Codex's default): the harness names it, once.
  const short = now.model ? model : AGENT_CLI_SHORT[now.harness]
  const mid = [short, effort].filter(Boolean).join(" · ")
  const full = now.model ? [AGENT_CLI_SHORT[now.harness], mid].join(" · ") : mid
  const forms = [...new Set([short, mid, full])]
  const widths = forms.map((t) => Math.max(1, toSlots(CHROME_PX + textPx(t))))
  // Each longer form takes a little room more, even where two round alike: a step of none would never fold.
  const slots = widths.map((w, i) => (i === 0 ? Math.max(0, w - 1) : Math.max(0.25, w - widths[i - 1]!)))
  const all = [AGENT_CLI_LABEL[now.harness], model, effort && `${effort} effort`].filter(Boolean).join(" · ")
  return { harness: now.harness, forms, slots, title: `Runs on ${all} (${from}). Change it`, picked }
}

/** A model's name for the readout: "Opus 5.5", "GPT-5.6 Sol", "its default model" when the harness picks its own. */
function useNamer() {
  const claude = useModels()
  const cursor = useCursorModels(false).data?.models
  return useCallback((cli: AgentCli, id: string | null) => (id ? modelName(id, cli, { claude, cursor }) : "its default model"), [claude, cursor])
}

/** What a task runs on next: its pins, else what its latest turn ran (or its first will ask for). */
function taskNow(task: Task): RunsOn {
  const turn = task.turnModel
  return { harness: task.agentCli, model: task.model ?? turn?.model ?? null, effort: task.effort ?? turn?.effort ?? "" }
}

function taskFrom(task: Task): string {
  if (task.model || task.effort) return task.routingRule ? `routed: ${task.routingRule}` : "picked for this task"
  return "Default: the project's or Settings' choice"
}

/** The readout's words for a scope, or null until what it runs on has loaded. */
export function useChatRunsView(scope: ChatRunsScope | null): ChatRunsView | null {
  const coordinator = useOrchestratorState({ enabled: scope?.kind === "coordinator" }).data?.runs
  const captain = useCaptainState(scope?.kind === "captain" ? scope.projectId : "", { enabled: scope?.kind === "captain" }).data?.runs
  const name = useNamer()
  const task = scope?.kind === "task" ? scope.task : null
  const taskKey = task ? `${task.agentCli}|${task.model}|${task.effort}|${task.turnModel?.model}|${task.turnModel?.effort}|${task.routingRule}` : ""
  return useMemo(() => {
    if (!scope) return null
    if (task) return view(taskNow(task), Boolean(task.model || task.effort), taskFrom(task), name)
    const runs = scope.kind === "coordinator" ? coordinator : captain
    if (!runs) return null
    const picked = isPicked(runs.picks)
    return view(runs.runs, picked, picked ? "picked for this chat" : `Default: Settings › ${scope.kind === "coordinator" ? "Coordinator" : "Captains"}`, name)
    // The task's other fields change all the time; only these say what it runs on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope?.kind, taskKey, coordinator, captain, name])
}

const BUTTON =
  "inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs whitespace-nowrap hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-yard-500/60 focus-visible:outline-none " +
  "pointer-fine:@min-[32rem]/composer:mr-1 pointer-fine:@min-[32rem]/composer:h-8 pointer-fine:@min-[32rem]/composer:min-w-8 pointer-fine:@min-[32rem]/composer:px-1.5"

/**
 * The readout on the composer's row. `widths`: from which box width each form shows (lib/composerRow.ts's plan).
 * Until it has loaded it holds one button's space, so the row doesn't shift when it comes.
 */
export function ChatRunsButton({ scope, view, widths }: { scope: ChatRunsScope; view: ChatRunsView | null; widths: readonly number[] }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (!view) return <span aria-hidden data-testid="chat-runs-pending" className="h-11 w-11 shrink-0 pointer-fine:@min-[32rem]/composer:h-8 pointer-fine:@min-[32rem]/composer:w-8" />
  const Icon = HARNESS_ICON[view.harness]
  const at = (i: number) => widths[i] ?? null
  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="chat-runs"
        title={view.title}
        aria-label={view.title.replace(/\. Change it$/, ". Change harness, model or effort")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={cx(BUTTON, view.picked ? "text-yard-200" : "text-zinc-400")}
      >
        <Icon className={cx("h-3.5 w-3.5 shrink-0", view.picked ? "text-yard-400" : "text-zinc-500")} aria-hidden />
        {/* One form at a time, by the box's width; a narrow box shows the icon alone. */}
        {view.forms.map((form, i) => (
          <span key={i} aria-hidden className={cx(onRow(at(i)), i + 1 < view.forms.length && inMenu(at(i + 1)))}>
            {form}
          </span>
        ))}
      </button>
      {open && <ChatRunsSheet scope={scope} onClose={() => setOpen(false)} returnFocus={() => button.current} />}
    </>
  )
}

function ChatRunsSheet({ scope, onClose, returnFocus }: { scope: ChatRunsScope; onClose: () => void; returnFocus: () => HTMLElement | null }) {
  return scope.kind === "task" ? (
    <TaskRunsSheet task={scope.task} onClose={onClose} returnFocus={returnFocus} />
  ) : (
    <ManagerRunsSheet projectId={scope.kind === "captain" ? scope.projectId : null} onClose={onClose} returnFocus={returnFocus} />
  )
}

/** The Coordinator's (`projectId` null) or a Captain's: Default is Settings › Coordinator's. */
function ManagerRunsSheet({ projectId, onClose, returnFocus }: { projectId: string | null; onClose: () => void; returnFocus: () => HTMLElement | null }) {
  const coordinator = useOrchestratorState({ enabled: projectId === null }).data?.runs
  const captain = useCaptainState(projectId ?? "", { enabled: projectId !== null }).data?.runs
  const runs = projectId === null ? coordinator : captain
  const save = useChatPicks(projectId)
  const name = useNamer()
  const clis = useManagers(runs?.picks.harness)
  const who = projectId === null ? "Coordinator" : "Captain"
  const defaults = runs?.defaults
  const options = useMemo<PickerOptions>(
    () => ({
      clis,
      heading: `${who} runs on`,
      defaultDetail: `Settings › ${projectId === null ? "Coordinator" : "Captains"}${defaults ? `: ${AGENT_CLI_SHORT[defaults.harness]} · ${name(defaults.harness, defaults.model)}${defaults.effort ? ` · ${EFFORT_LABEL[defaults.effort as Effort] ?? defaults.effort}` : ""}` : ""}`,
    }),
    [clis, who, projectId, defaults, name],
  )
  return (
    <PickerPanel
      picks={runs?.picks ?? {}}
      now={runs?.runs ?? null}
      options={options}
      onClose={onClose}
      returnFocus={returnFocus}
      onPick={(p) => {
        onClose()
        save.mutate({ harness: p.harness ?? null, model: p.model ?? null, effort: p.effort ?? null } as ThreadPicks)
      }}
    />
  )
}

/**
 * A task's: its own harness's models and efforts pin its next turns; Default clears them. Another harness continues
 * the task there after a confirm, only while it rests between turns.
 */
function TaskRunsSheet({ task, onClose, returnFocus }: { task: Task; onClose: () => void; returnFocus: () => HTMLElement | null }) {
  const pins = useTaskPins()
  const continuation = useContinueTask()
  const clis = useHarnesses(task.agentCli)
  const settings = useAgentSettings().data?.settings
  const saved = useMemo(() => harnessDefaults(settings), [settings])
  const resting = RESTING.includes(task.status)
  const blocked = useCallback(
    (t: RunTarget) => (t.value === task.agentCli || resting ? null : task.status === "done" ? "Reopen the task to continue it on another harness" : "Another harness only between turns: wait for this one to end"),
    [task.agentCli, task.status, resting],
  )
  const options = useMemo<PickerOptions>(
    () => ({ clis, heading: "Task runs on", defaultDetail: `The project's or Settings' choice, on ${AGENT_CLI_SHORT[task.agentCli]}`, where: { projectId: task.projectId, runsOn: task.runsOn }, defaults: saved, blocked }),
    [clis, task.agentCli, task.projectId, task.runsOn, saved, blocked],
  )
  const picks: AnyPicks = task.model || task.effort ? { harness: task.agentCli, model: task.model, effort: task.effort } : {}
  const pick = async (p: AnyPicks) => {
    onClose()
    const harness = p.harness ?? task.agentCli
    if (harness === task.agentCli) return pins.mutate({ taskId: task.id, model: p.model ?? null, effort: p.effort ?? null })
    const ok = await confirmDialog({
      title: `Continue on ${AGENT_CLI_LABEL[harness]}?`,
      body: `It keeps this task's branch, workspace, runner and conversation, and starts a turn now in a new ${AGENT_CLI_LABEL[harness]} session with a recap of the task. Its model and effort pins on ${AGENT_CLI_LABEL[task.agentCli]} are cleared.`,
      confirmLabel: "Continue task",
    })
    if (ok) continuation.mutate({ taskId: task.id, agent: harness, ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) })
  }
  return <PickerPanel picks={picks} now={taskNow(task)} options={options} onClose={onClose} returnFocus={returnFocus} onPick={(p) => void pick(p)} />
}
