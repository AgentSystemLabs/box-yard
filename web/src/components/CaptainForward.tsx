// The task page's composer, which can send a message to the project's Captain instead of the task's agent
// (lib/captainForward.ts), and the two thread lines that follow: "→ Captain" and the Captain's reply.
import type { ChatRunsScope } from "./ChatRuns"
import { memo, useCallback, useMemo, useRef, useState, type ComponentProps, type RefObject } from "react"
import { flushSync } from "react-dom"
import { ListPlus, MessageCircleQuestion, X } from "lucide-react"
import { COMPOSER_FOOTER, Composer, type ComposerHandle } from "./Composer"
import { ComposerMenuItem, useCloseMore, useToolFold, useToolLabel } from "./ComposerMenu"
import { TaskComposerIcon } from "./ChatIcons"
import { CaptainIcon, captainIconFor } from "./CaptainIcon"
import { WORKING_PULSE, projectColorStyle } from "./TaskIcon"
import { useProjectColor } from "../lib/taskTiles"
import { captainHref } from "./ChatSwitcher"
import { MESSAGE_BLOCK, MessageActions } from "./MessageActions"
import { AttachmentList } from "./Attachments"
import { AppLink, LineIcon, Markdown, TAP_AREA, TimeAgo, cx } from "./ui"
import { useForwardToCaptain, useStopTask } from "../lib/queries"
import type { SpendScope } from "./SpendBreakdown"
import { looksLikeTaskManagement, suggestsCaptain } from "../lib/captainForward"
import { useComposerFocus } from "../lib/chatSwitch"
import { inMenu, labelFrom, onRow } from "../lib/composerRow"
import type { Attachment, Project, Task, TaskMessage } from "../../../shared/types"

/**
 * How many of the row's 44px buttons a chip takes with its label, at text-xs to a finger: "Thread" 76px, "Captain"
 * 81.6px, "To Captain" 99px, each rounded up. Without its label a chip is one 44px slot.
 */
const LABELLED = { thread: 76 / 44, captain: 82 / 44, toCaptain: 100 / 44 }

const CHIP =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs whitespace-nowrap focus-visible:ring-2 focus-visible:ring-yard-500/40 focus-visible:outline-none pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:px-2.5"

/**
 * The line under the text that says where the next message goes instead of the agent (the Captain), with its way back
 * at the end (NoteClose). A finger's line is 44px tall, the close button's tap area.
 */
const NOTE = "flex min-w-0 items-center gap-1 pb-1 pl-1.5 text-xs text-yard-300/80 pointer-coarse:min-h-11 pointer-coarse:pb-0"

const queuedLabel = (n: number) => (n === 1 ? "1 queued message" : `${n} queued messages`)

/** The task's threads (TaskSession.tsx): the box's Thread starts one beside the task, answered by the Captain. */
export interface TaskThreadsTarget {
  /** Open a new thread about the task, its box focused. */
  start: () => void
  /** A thread shows beside the task. */
  open: boolean
  /** A thread that isn't showing has an answer on its way, or one not read yet: a dot on the button. */
  busy: boolean
  unread: boolean
}

/**
 * The task page's box. Whatever the task's status, a "Captain" chip sends the next message to the project's Captain
 * (with the task's queue) instead of the agent; after that send it goes back to the task. While the task is busy or has
 * queued messages, a draft that reads like task management gets a one-tap "Send to Captain"; nothing is ever rerouted
 * on its own. With `threads`, a "Thread" chip opens a new thread about the task beside it (the Captain answers it,
 * read-only), and the box goes on messaging the agent.
 * While the agent's turn runs, Stop before Send ends it, as the header's Stop does.
 */
export const TaskComposer = memo(function TaskComposer({
  task,
  project,
  panelRef,
  onSubmit,
  onForwarded,
  threads,
  className,
}: {
  task: Task
  project: Project | undefined
  panelRef: RefObject<HTMLElement | null>
  threads?: TaskThreadsTarget
  /** The footer's column (`chat-column overflow-hidden`, as the Captain's DockComposer). */
  className?: string
  /** To the task's agent (queued while it's busy). */
  onSubmit: (text: string, attachments: Attachment[]) => Promise<unknown>
  /** After a send to the Captain: scroll the thread to its line. */
  onForwarded?: () => void
}) {
  const [toCaptain, setToCaptain] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const handle = useRef<ComposerHandle>(null)
  // A question card's Answer (NoticeNow.tsx) opens the task and asks for its box.
  const box = useRef<HTMLTextAreaElement>(null)
  useComposerFocus(task.id, box)
  const forward = useForwardToCaptain(task.id)
  const captain = `${project?.name ?? "project"} Captain`
  const color = useProjectColor(task.projectId)
  const suggest = suggestsCaptain(task, task.pendingCount)
  const running = task.status === "working" || task.status === "starting"
  const { mutate: stopTask } = useStopTask()
  const stop = useMemo(() => (running ? { label: "Stop the agent's turn", onStop: () => stopTask(task.id) } : null), [running, stopTask, task.id])
  // The task's running cost on the row (SessionCost.tsx), the same query as ⓘ's Cost breakdown: its version is what the
  // task's spend says, which moves as each run is recorded.
  const cost = useMemo<SpendScope>(
    () => ({ kind: "task", id: task.id, title: task.title, version: `${task.claudeCostUsd}:${task.claudeTokens}`, costUsd: task.claudeCostUsd }),
    [task.id, task.title, task.claudeCostUsd, task.claudeTokens],
  )
  // What its agent runs on next, before the cost (ChatRuns.tsx): a press changes it for this task.
  const runs = useMemo<ChatRunsScope>(() => ({ kind: "task", task }), [task])
  const queues = running && !toCaptain
  // The chips give way when the row is too narrow for them (lib/composerRow.ts), one at a time and in the row's order
  // from its end: Captain loses its label, then folds into the box's More menu; then Thread does the same.
  const chips = [...(threads ? [{ slots: 1, labelled: LABELLED.thread }] : []), { slots: 1, labelled: toCaptain ? LABELLED.toCaptain : LABELLED.captain }]
  const captainAt = threads ? 1 : 0
  const toggleCaptain = useCallback(() => { handle.current?.clearSendTo(); setToCaptain((on) => !on) }, [])
  // A chip on the row: the text takes the caret inside the press, which on a phone brings the keyboard up or keeps it.
  const pressCaptain = useCallback(() => {
    box.current?.focus()
    toggleCaptain()
  }, [toggleCaptain])
  // Thread: the new thread's box takes the caret in the press's own commit (its view focuses as it mounts), so a
  // phone's keyboard comes up with it.
  const startThread = threads?.start
  const pressThread = useCallback(() => {
    if (startThread) flushSync(startThread)
  }, [startThread])
  const answer = threads && (threads.busy || threads.unread) ? (threads.busy ? "An answer is on its way in a thread" : "A new answer in a thread") : null

  const submit = useCallback(
    (text: string, attachments: Attachment[]) => {
      setDismissed(false)
      if (!toCaptain) return onSubmit(text, attachments)
      const sending = forward.mutateAsync({ content: text, attachments })
      onForwarded?.()
      // Back to the task for the next message; a failed send keeps the Captain picked (the text is back in the box).
      sending.then(() => setToCaptain(false), () => {})
      return sending
    },
    [toCaptain, onSubmit, forward.mutateAsync, onForwarded],
  )

  const sendToCaptain = useCallback(() => {
    box.current?.focus()
    flushSync(() => setToCaptain(true))
    handle.current?.submit()
  }, [])

  const hint = useCallback(
    (draft: string) => {
      if (toCaptain)
        return (
          <div data-testid="captain-forward-note" className={NOTE}>
            <span className="flex min-w-0 flex-1 items-start gap-1.5" style={projectColorStyle(color)}>
              {/* The hat in the project's colour, as the box's own beside the text. */}
              <LineIcon icon={captainIconFor(task.projectId)} className={cx("h-3 w-3", color ? "text-(--pc)" : "text-yard-400")} />
              <span className="min-w-0 wrap-anywhere">
                To the {captain}, not the agent{task.pendingCount ? `, with this task's ${queuedLabel(task.pendingCount)}` : ""}. Its reply shows here.
              </span>
            </span>
            <NoteClose onClose={toggleCaptain} box={box} />
          </div>
        )
      if (!suggest || dismissed || !looksLikeTaskManagement(draft)) return null
      return (
        <div role="status" data-testid="captain-suggest" className="mx-1 mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-yard-500/30 bg-yard-500/10 py-1 pr-1 pl-2 text-[11px] text-yard-200">
          <span className="min-w-0 flex-1 basis-40">
            Sounds like task management. The {captain} can act on it now; the agent only reads it {running ? "after this turn" : "when it starts"}.
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={sendToCaptain} className={cx(CHIP, "bg-yard-500/20 font-medium text-yard-100 hover:bg-yard-500/30")}>
              <CaptainIcon projectId={task.projectId} className="h-3.5 w-3.5" />
              Send to Captain
            </button>
            <button type="button" onClick={() => { box.current?.focus(); setDismissed(true) }} aria-label="Keep it for the task" title="Keep it for the task" className={cx(CHIP, "px-1.5 text-yard-300/70 hover:text-yard-100")}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        </div>
      )
    },
    [toCaptain, suggest, dismissed, captain, color, task.projectId, task.pendingCount, running, sendToCaptain, toggleCaptain],
  )

  return (
    <Composer
      onDestinationPick={() => setToCaptain(false)}
      handleRef={handle}
      textareaRef={box}
      className={cx(COMPOSER_FOOTER, "mt-3 @container/composer", className)}
      onSubmit={submit}
      panelRef={panelRef}
      historyKey={`task:${task.id}`}
      draftKey={`task:${task.id}`}
      githubProject={task.projectId}
      hint={hint}
      stop={stop}
      cost={cost}
      runs={runs}
      // While the agent works, a message to it waits for the turn's end.
      sendLabel={queues ? "Queue message" : undefined}
      sendIcon={queues ? ListPlus : undefined}
      icon={<TaskComposerIcon task={task} captain={toCaptain ? captain : null} />}
      tools={
        <>
          {threads && (
            <RowChip
              tool={0}
              data-testid="task-thread-start"
              onClick={pressThread}
              title={`Ask the ${captain} about this task in a thread beside it. Read-only: the agent isn't interrupted`}
              className={cx(CHIP, "relative text-zinc-500 hover:text-zinc-200")}
            >
              <MessageCircleQuestion className="h-3.5 w-3.5 text-yard-400" aria-hidden />
              <ChipLabel tool={0}>Thread</ChipLabel>
              {answer && (
                <span
                  data-testid="task-thread-dot"
                  role="img"
                  aria-label={answer}
                  className={cx("absolute top-1 right-1 h-1.5 w-1.5 rounded-full pointer-coarse:top-2.5 pointer-coarse:right-1.5", threads.busy ? cx(WORKING_PULSE, "bg-sky-400") : "bg-yard-400")}
                />
              )}
            </RowChip>
          )}
          <RowChip
              tool={captainAt}
              data-testid="captain-target"
              aria-pressed={toCaptain}
              onClick={pressCaptain}
              title={
                toCaptain
                  ? "Sending to the Captain: tap to send to the task's agent instead"
                  : `Send this to the ${captain} instead of the agent: it can split, reprioritise or start tasks${task.pendingCount ? " and edit this task's queue" : ""}${running ? ", now rather than after this turn" : ""}`
              }
              className={cx(CHIP, toCaptain ? "bg-yard-500/15 text-yard-200 ring-1 ring-yard-500/40" : "text-zinc-500 hover:text-zinc-200")}
            >
              <CaptainIcon projectId={task.projectId} style={projectColorStyle(color)} className={cx("h-3.5 w-3.5", color ? "text-(--pc)" : "text-zinc-300")} />
              <ChipLabel tool={captainAt}>{toCaptain ? "To Captain" : "Captain"}</ChipLabel>
            </RowChip>
        </>
      }
      toolsMenu={
        chips.length ? (
          <>
            {threads && (
              <ChipLine
                tool={0}
                data-testid="more-task-thread"
                icon={MessageCircleQuestion}
                label="Thread"
                detail={answer ?? `Ask the ${captain} beside the task`}
                onToggle={pressThread}
                box={null}
              />
            )}
            <ChipLine
                tool={captainAt}
                data-testid="more-captain-target"
                icon={captainIconFor(task.projectId)}
                label={toCaptain ? "To Captain" : "Captain"}
                detail={toCaptain ? `On: sending to the ${captain}` : `Send to the ${captain}`}
                aria-pressed={toCaptain}
                onToggle={toggleCaptain}
                box={box}
              />
          </>
        ) : undefined
      }
      toolSlots={chips}
      toolsDot={answer ? { label: answer, className: threads?.busy ? "bg-sky-400" : "bg-yard-400" } : null}
      placeholder={
        toCaptain
          ? `Message the ${captain}…`
          : task.status === "needs_input"
            ? "Answer the agent…"
            : running
              ? "Queue a message…"
              : "Send feedback or a follow-up…"
      }
      label={toCaptain ? "Message the Captain" : "Message this task"}
    />
  )
})

/**
 * The way out of a NOTE's mode, back to messaging the agent: at 320px the chip that turned it on is in the More menu.
 * Focus returns to the draft when leaving the mode.
 */
function NoteClose({ onClose, box }: { onClose: () => void; box: RefObject<HTMLTextAreaElement | null> }) {
  return (
    <button
      type="button"
      data-testid="note-close"
      aria-label="Back to the agent"
      title="Back to the agent"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        box.current?.focus()
        onClose()
      }}
      className={cx(TAP_AREA, "grid h-6 w-6 shrink-0 place-items-center rounded-md text-yard-300/70 hover:bg-zinc-800 hover:text-yard-100 focus-visible:ring-2 focus-visible:ring-yard-500/40 focus-visible:outline-none pointer-coarse:w-11")}
    >
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  )
}

/** A chip on the box's row (`tool`: which one, in the row's order), gone below the width where its ChipLine takes over. */
function RowChip({ tool, className, ...button }: ComponentProps<"button"> & { tool: number }) {
  return <button type="button" {...button} className={cx(className, onRow(useToolFold(tool)))} />
}

/** A RowChip's text, gone (but for a screen reader) below the width where the row has no room for it. */
function ChipLabel({ tool, children }: { tool: number; children: string }) {
  return <span className={labelFrom(useToolLabel(tool))}>{children}</span>
}

/** A chip's line in the box's More menu, where it goes when the row is too narrow: it toggles, then closes the menu. */
function ChipLine({ tool, onToggle, box, ...line }: Omit<ComponentProps<typeof ComposerMenuItem>, "onClick"> & { tool: number; onToggle: () => void; box: RefObject<HTMLTextAreaElement | null> | null }) {
  const close = useCloseMore()
  const fold = useToolFold(tool)
  return (
    <ComposerMenuItem
      {...line}
      className={inMenu(fold)}
      onClick={() => {
        close()
        onToggle()
        // The text is where the next message goes (a keyboard user's focus was in the menu); `box` null: the press
        // focuses a box of its own (Thread).
        box?.current?.focus()
      }}
    />
  )
}

/**
 * "You → box-yard Captain": Cody's message sent from this chat to the Captain (TaskManager.forwardToCaptain), "You" as
 * in the Captain's own chat. The task's queued messages are named only when some went with it.
 */
export const ToCaptainLine = memo(function ToCaptainLine({ m }: { m: TaskMessage }) {
  const name = typeof m.meta?.captainName === "string" ? `${m.meta.captainName} Captain` : "Captain"
  const queued = typeof m.meta?.queued === "number" ? m.meta.queued : 0
  const pid = typeof m.meta?.captainProjectId === "string" ? m.meta.captainProjectId : null
  return (
    <div data-testid="to-captain" className={cx(MESSAGE_BLOCK, "rounded-lg border-l-2 border-dashed border-yard-500/70 bg-yard-500/5 px-3 py-2")}>
      {/* The time keeps the first line's end, whatever wraps before it. */}
      <div className="mb-0.5 flex min-w-0 items-baseline gap-x-1 text-[11px] font-semibold text-yard-400">
        <span className="min-w-0 wrap-anywhere">
          You → {pid ? <AppLink href={captainHref(pid)} className="hover:underline">{name}</AppLink> : name}
          {queued > 0 && <span className="font-normal text-zinc-500"> · with {queuedLabel(queued)}</span>}
        </span>
        <span className="ml-auto shrink-0 pl-2 text-[10px] font-normal whitespace-nowrap text-zinc-600">
          <TimeAgo ts={m.createdAt} />
        </span>
      </div>
      {m.content && <div className="text-sm whitespace-pre-wrap wrap-anywhere text-zinc-200">{m.content}</div>}
      <AttachmentList files={m.meta?.attachments as Attachment[] | undefined} />
      {!m.meta?.pending && <MessageActions text={m.content} />}
    </div>
  )
})

/** The Captain's reply to a message sent from this chat (TaskManager.captainAnsweredForwards). */
export const CaptainAnswerLine = memo(function CaptainAnswerLine({ m }: { m: TaskMessage }) {
  const name = typeof m.meta?.captainName === "string" ? `${m.meta.captainName} Captain` : "Captain"
  const pid = typeof m.meta?.captainProjectId === "string" ? m.meta.captainProjectId : null
  // The Captain's icon in its project's colour, as everywhere a Captain shows.
  const color = useProjectColor(pid)
  return (
    <div data-testid="captain-answer" style={projectColorStyle(color)} className={cx(MESSAGE_BLOCK, "flex min-w-0 items-start gap-2 rounded-lg bg-yard-500/5 px-3 py-2 text-sm leading-relaxed")}>
      <LineIcon icon={captainIconFor(pid)} className={cx("h-4 w-4", color ? "text-(--pc)" : "text-zinc-300")} />
      <div className="min-w-0 flex-1 text-zinc-200 [&>.prose-chat>:first-child]:mt-0!">
        {/* The time ends the first line, as in ToCaptainLine. */}
        <div className="mb-0.5 flex min-w-0 items-baseline gap-x-1 text-[11px] leading-5 font-semibold text-yard-400">
          <span className="min-w-0 wrap-anywhere">
            {pid ? <AppLink href={captainHref(pid)} className="hover:underline">{name}</AppLink> : name}
            <span className="font-normal text-zinc-500"> · replied</span>
          </span>
          <span className="ml-auto shrink-0 pl-2 text-[10px] font-normal whitespace-nowrap text-zinc-600">
            <TimeAgo ts={m.createdAt} />
          </span>
        </div>
        <Markdown>{m.content}</Markdown>
      </div>
      <MessageActions text={m.content} />
    </div>
  )
})
