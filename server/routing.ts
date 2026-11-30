import fs from "node:fs"
import path from "node:path"
import YAML from "yaml"
import { z } from "zod"
import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS, type Effort, type Project } from "../shared/types.js"
import type { SettingSource, Settings } from "../shared/types.js"
import { BUILTIN_MODELS } from "../shared/models.js"
import { withOwner } from "../shared/owner.js"
import { DEFAULT_CODEX_EFFORT, DEFAULT_CODEX_MODEL } from "../shared/agentCli.js"

export const ROUTING_FILENAMES = ["routing.yaml", "routing.yml"] as const

const model = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._:#\[\]/-]+$/, "Model names have no spaces")
const target = z
  .object({
    model: model.optional(),
    effort: z.enum(EFFORTS).optional(),
    reason: z.string().max(500).optional(),
  })
  .strict()

const rule = target
  .extend({
    name: z.string().min(1).max(120).optional(),
    id: z.string().min(1).max(120).optional(),
    when: z.union([z.string(), z.array(z.string())]).optional(),
    description: z.string().max(2000).optional(),
    project: z.string().max(200).optional(),
    projects: z.array(z.string().max(200)).optional(),
  })
  .passthrough()

export const routingConfigSchema = z
  .object({
    fallback: target.optional(),
    defaults: target.optional(),
    projects: z.record(z.string(), target).optional(),
    rules: z.array(rule).optional(),
  })
  .passthrough()

export type RoutingConfig = z.infer<typeof routingConfigSchema>

export interface RouteChoice {
  model: string | null
  effort: Effort | null
  rule: string | null
  reason: string | null
}

interface LoadedRouting {
  config: RoutingConfig | null
  yaml: string
  sources: string[]
  errors: string[]
}

const cleanYaml = (value: unknown) => YAML.stringify(value ?? {}).trim()

function parseRouting(text: string, source: string): { config: RoutingConfig | null; error?: string } {
  try {
    const parsed = YAML.parse(text) ?? {}
    const checked = routingConfigSchema.safeParse(parsed)
    if (!checked.success) return { config: null, error: `${source}: ${checked.error.issues.map((i) => `${i.path.join(".") || "root"} ${i.message}`).join("; ")}` }
    return { config: checked.data }
  } catch (err) {
    return { config: null, error: `${source}: ${(err as Error).message}` }
  }
}

/** Only keys either side has: an empty `defaults: {}` would make resolveDefaultRoute name the route "defaults". */
function mergeRouting(base: RoutingConfig | null, next: RoutingConfig): RoutingConfig {
  if (!base) return next
  const either = (key: keyof RoutingConfig) => base[key] !== undefined || next[key] !== undefined
  return {
    ...base,
    ...next,
    ...(either("fallback") ? { fallback: { ...base.fallback, ...next.fallback } } : {}),
    ...(either("defaults") ? { defaults: { ...base.defaults, ...next.defaults } } : {}),
    ...(either("projects") ? { projects: { ...base.projects, ...next.projects } } : {}),
    ...(either("rules") ? { rules: [...(base.rules ?? []), ...(next.rules ?? [])] } : {}),
  }
}

export function loadRouting(dataDir: string, settings: Pick<Settings, "agentRoutingConfig">): LoadedRouting {
  const errors: string[] = []
  const sources: string[] = []
  let config: RoutingConfig | null = null

  for (const name of ROUTING_FILENAMES) {
    const file = path.join(dataDir, name)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, "utf8")
    const parsed = parseRouting(text, file)
    if (parsed.config) {
      config = mergeRouting(config, parsed.config)
      sources.push(file)
    }
    if (parsed.error) errors.push(parsed.error)
    break
  }

  const settingsText = settings.agentRoutingConfig.trim()
  if (settingsText) {
    const parsed = parseRouting(settingsText, "Settings routing YAML")
    if (parsed.config) {
      config = mergeRouting(config, parsed.config)
      sources.push("Settings")
    }
    if (parsed.error) errors.push(parsed.error)
  }

  return { config, yaml: config ? cleanYaml(config) : "", sources, errors }
}

function projectTarget(config: RoutingConfig, project: Project): { name: string; target: z.infer<typeof target> } | null {
  const projects = config.projects ?? {}
  for (const key of [project.id, project.name, project.repo].filter(Boolean) as string[]) {
    const found = projects[key]
    if (found) return { name: `project:${key}`, target: found }
  }
  return null
}

/** Where a turn's model or effort came from, highest precedence first (see resolveAgentRoute). */
export const ROUTE_LAYERS = ["task", "project", "settings", "defaults", "fallback", "builtin"] as const
export type RouteLayer = (typeof ROUTE_LAYERS)[number]

export interface AgentRoute {
  model: string
  effort: Effort
  /** Rule and reason of the highest layer that chose the model or effort (null for Settings and the built-in default). */
  rule: string | null
  reason: string | null
  modelFrom: RouteLayer
  effortFrom: RouteLayer
}

const has = (t: z.infer<typeof target> | undefined): t is z.infer<typeof target> => Boolean(t && (t.model || t.effort))

/**
 * The model and effort a task's next turn runs on. Model and effort are picked separately; the first layer
 * that sets one wins:
 *
 * 1. task: an explicit choice on the task (create_task / send_to_task / set_task_model params, stored on the task row)
 * 2. project: the routing YAML's `projects.<id | name | repo>` entry
 * 3. settings: Settings › Tasks and sub-tasks Model/Effort when saved in the UI, or WORKER_MODEL (not when left at the
 *    built-in default; effort "Let the Coordinator decide" sets none)
 * 4. defaults, then 5. fallback: the routing YAML's global entries
 * 6. builtin: DEFAULT_MODEL at DEFAULT_EFFORT (claude-opus-5-5, high)
 *
 * Only layer 1 is stored on the task; the rest are read every turn, so a Settings or YAML change reaches existing
 * tasks from their next turn on.
 */
export function resolveAgentRoute(input: {
  task: { model: string | null; effort: Effort | null; routingRule?: string | null; routingReason?: string | null }
  config: RoutingConfig | null
  project: Project
  settings: Pick<Settings, "agentModel" | "agentEffort">
  sources: Partial<Record<"agentModel" | "agentEffort", SettingSource>>
  builtinEffort?: Effort
}): AgentRoute {
  const { task, config, project, settings, sources } = input
  const projectRoute = config ? projectTarget(config, project) : null
  const layers: { layer: RouteLayer; model?: string | null; effort?: Effort | null; rule: string | null; reason: string | null }[] = [
    { layer: "task", model: task.model, effort: task.effort, rule: task.routingRule ?? null, reason: task.routingReason ?? null },
    { layer: "project", ...projectRoute?.target, rule: projectRoute?.name ?? null, reason: projectRoute ? (projectRoute.target.reason ?? `Default route for ${project.name}.`) : null },
    {
      layer: "settings",
      model: sources.agentModel && sources.agentModel !== "default" ? settings.agentModel : null,
      effort: sources.agentEffort && sources.agentEffort !== "default" && settings.agentEffort !== "orchestrator" ? settings.agentEffort : null,
      rule: null,
      reason: null,
    },
    { layer: "defaults", ...(has(config?.defaults) ? config.defaults : {}), rule: "defaults", reason: config?.defaults?.reason ?? "Global routing default." },
    { layer: "fallback", ...(has(config?.fallback) ? config.fallback : {}), rule: "fallback", reason: config?.fallback?.reason ?? "Global routing fallback." },
    { layer: "builtin", model: DEFAULT_MODEL, effort: input.builtinEffort ?? DEFAULT_EFFORT, rule: null, reason: null },
  ]
  const m = layers.find((l) => l.model)!
  const e = layers.find((l) => l.effort)!
  const top = ROUTE_LAYERS.indexOf(m.layer) <= ROUTE_LAYERS.indexOf(e.layer) ? m : e
  // A rule or reason saved on the task (set_task_model can set just those) labels whichever layer chose the route.
  const explicit = task.routingRule || task.routingReason
  return {
    model: m.model!,
    effort: e.effort!,
    rule: explicit ? (task.routingRule ?? null) : top.rule,
    reason: explicit ? (task.routingReason ?? null) : top.reason,
    modelFrom: m.layer,
    effortFrom: e.layer,
  }
}

/**
 * Before #44, a new task stored the YAML's merged fallback → defaults → project route on its row as if it were
 * an explicit choice, which then beat Settings on every turn. True when a row still holds exactly that copy
 * (same rule name, model and effort as the current config gives), so it can be cleared and resolved per turn.
 */
export function isCopiedDefaultRoute(
  config: RoutingConfig | null,
  project: Project,
  row: { model: string | null; effort: Effort | null; routing_rule: string | null },
): boolean {
  if (!config || !row.routing_rule || !(row.model || row.effort)) return false
  const projectRoute = projectTarget(config, project)
  const chosen = { ...(config.fallback ?? {}), ...(config.defaults ?? {}), ...(projectRoute?.target ?? {}) }
  const rule = projectRoute?.name ?? (config.defaults ? "defaults" : config.fallback ? "fallback" : null)
  return row.routing_rule === rule && row.model === (chosen.model ?? null) && row.effort === (chosen.effort ?? null)
}

/**
 * The routing and harness rules a Coordinator or Captain follows when it passes model, effort or agent.
 * `compact` (a Captain's) says the same rules in fewer words: it leaves out the routing order and how Box Yard infers a
 * task's harness from its model (Box Yard applies both, and the tools' replies say what a task got), and the Cursor
 * launch checks unless `cursor` (the project or Settings runs Cursor).
 */
export function routingInstructions(
  dataDir: string,
  settings: Pick<Settings, "agentRoutingConfig"> & Partial<Pick<Settings, "ownerName" | "agentModel" | "agentEffort" | "agentCli" | "agentCodexModel" | "agentCodexEffort" | "agentCursorModel" | "agentOpencodeModel">>,
  opts: { compact?: boolean; cursor?: boolean } = {},
): string {
  const loaded = loadRouting(dataDir, settings)
  const owner = (text: string) => withOwner(text, settings.ownerName)
  const coordinatorEffort = settings.agentEffort === "orchestrator"
  const defaults = `${settings.agentCli ?? "claude"}${settings.agentCodexModel ? `, Codex model ${settings.agentCodexModel}` : ""}${settings.agentCursorModel ? `, Cursor model ${settings.agentCursorModel}` : ""}${settings.agentOpencodeModel ? `, OpenCode model ${settings.agentOpencodeModel}` : ""}`
  const latest = BUILTIN_MODELS.filter((m) => m.group === "latest").map((m) => m.id)
  const parts = opts.compact
    ? [
        owner(
          `Agent model/effort routing: Box Yard picks each turn's model and effort itself (the task's own pins first, then the routing config and Settings), so omit model and effort unless a \`rules\` entry below matches the work or Cody asks for a specific model or effort${coordinatorEffort ? " (and pass an effort, see below)" : ""}: anything you pass pins the task over Cody's Settings. When a rule matches, pass its model and/or effort with routing_rule and a short routing_reason. On send_to_task you may pass a new model or effort to escalate a task that failed, loops or outgrew a cheap route. Claude Code models: ${latest.join(", ")} or an alias (opus, sonnet, haiku, fable); Codex takes its own ids, OpenCode provider/model#variant, Cursor its exact catalog ids with the effort built in (e.g. claude-opus-5-5-high; never invent a suffix); pass no effort for Cursor or OpenCode.`,
        ),
      ]
    : [
        owner(`Agent model/effort routing:
- Box Yard picks every task turn's model and effort itself, in this order (first match wins, model and effort separately): the task's own model/effort (what you pass to create_task, create_tasks, send_to_task or set_task_model) > the routing config's \`projects\` entry for the task's project > Settings › Tasks and sub-tasks (or WORKER_MODEL) > the routing config's \`defaults\`, then \`fallback\` > the built-in ${DEFAULT_MODEL} at ${DEFAULT_EFFORT} effort. It re-reads all of them every turn.
- So omit model and effort on create_task and create_tasks unless a \`rules\` entry below matches the work or Cody asks for a specific model or effort${coordinatorEffort ? " (and pass an effort, see below)" : ""}. Never copy \`projects\`, \`defaults\` or \`fallback\` into create_task or create_tasks: anything you pass pins the task and overrides Cody's Settings.
- When a rule matches, pass its model and/or effort with routing_rule (the rule's name) and a short, concrete routing_reason so Cody can see why the task is on that route.
- When you call send_to_task for a follow-up, you may pass a new model/effort for the next turn. Use this to escalate a task that failed, is looping, or outgrew its original cheap route; a resumed Claude session may use a different --model.`),
      ]
  if (coordinatorEffort) parts.push(owner("Settings › Tasks and sub-tasks › Effort is \"Let the Coordinator decide\": pass an effort on create_task (low for one-command chores, high for real coding). Without one, the routing config or the built-in default applies."))
  parts.push(
    opts.compact
      ? owner(
          `Agent CLI: a task keeps its harness (Claude Code, Codex, Cursor or OpenCode). Pass agent "codex" only when Cody asks for Codex, GPT or OpenAI, "cursor" only for Cursor or Composer, and "opencode" only when asked or a provider/model id selects it, or when a routing rule says so. send_to_task never switches a harness: to continue a task on another one (after a usage limit, say), wait for its turn to end, then call continue_task with the SAME task and an explicit agent; never create a replacement task. Defaults (now ${defaults}) apply to new tasks only.`,
        )
      : `Agent CLI: a task runs on Claude Code, Codex, Cursor or OpenCode, and keeps its saved harness until explicitly changed with continue_task while idle/failed/PR ready. For usage or token limits, continue the SAME task with an explicit agent rather than creating a replacement; its workspace and branch stay with it. Changing project/Settings defaults affects new tasks only. It's the task's agent param on create_task/create_tasks, else what its model names (gpt-* and o* models are Codex's; auto, composer-* and other Cursor-only ids are Cursor's; provider/model IDs are OpenCode's), else its project's Agent (list_projects shows it), else Settings › Tasks and sub-tasks (now ${defaults}). A task's agent field (create_task's and create_tasks' replies, get_task, list_tasks) says which one it got. Pass agent "codex" only when ${owner("Cody")} asks for Codex, GPT or OpenAI, and "cursor" only when ${owner("Cody")} asks for Cursor or Composer, and "opencode" only when requested or selected by a provider/model ID, or a routing rule says so; continue_task rejects known incompatible model pins and clears old model/effort/routing pins when switching harness. Cursor's model ids carry their effort (e.g. claude-opus-5-5-high), so effort doesn't apply to it, and Cursor agents can't be steered mid-turn or compacted. OpenCode uses provider/model#variant, with no generic effort or Box Yard compaction threshold, and cannot be steered mid-turn. Omit effort for Cursor and OpenCode even when the Coordinator chooses efforts for other harnesses.`,
  )
  const codexEffort = settings.agentCodexEffort ?? DEFAULT_CODEX_EFFORT
  const codexModel = (settings.agentCodexModel ?? DEFAULT_CODEX_MODEL) || "CLI default"
  parts.push(
    `For a task request like "use Codex" or "use Sol" without a version or effort, pass agent "codex" and omit model${codexEffort === "orchestrator" ? " (choose the effort as Settings asks)" : ` and effort so normal routing uses Settings › Tasks and sub-tasks › Codex defaults (${codexModel}, ${codexEffort} effort)`}. ` +
      `Only for an explicit "latest Sol" request, pass model "sol": Box Yard resolves it from the Codex catalog. Preserve exact model IDs and explicit efforts; don't guess an ID.`,
  )
  if (!opts.compact || opts.cursor)
    parts.push(
      `Cursor verification: use exact catalog IDs; never invent effort/context suffixes or substitute a model for an exact request. Explicit task model pins pass unchanged on first and resumed turns even when the server's discovery cache lacks the ID; the runner CLI accepts or rejects them. get_task's model is the saved request, not launch proof. Verify a launch from only that task's model-specific turn.json fields and the runner.log "Cursor launch" / "Cursor model" JSON lines (requested --model versus CLI-reported init label/context). Separate cursor-agent models current/default markers, global cli-config.json and agent self-identification do not prove the running session's model. Do not dump full argv/env/config/logs or change global Cursor config. Route cross-project evidence requests through the Coordinator and the owning Captain.`,
    )
  if (settings.agentModel || settings.agentEffort) parts.push(`Settings › Tasks and sub-tasks now: model ${settings.agentModel ?? DEFAULT_MODEL}, effort ${coordinatorEffort ? "chosen by you" : (settings.agentEffort ?? DEFAULT_EFFORT)}.`)
  if (loaded.sources.length) parts.push(`Routing sources: ${loaded.sources.join(", ")}`)
  if (loaded.yaml) parts.push(`Current routing config:\n\`\`\`yaml\n${loaded.yaml}\n\`\`\``)
  else parts.push(owner("No routing.yaml or Settings routing YAML is configured, so there are no rules: omit model and effort unless Cody asks."))
  if (loaded.errors.length) parts.push(`${owner("Routing config warnings (ignore invalid sources and tell Cody if relevant):")}\n${loaded.errors.map((e) => `- ${e}`).join("\n")}`)
  return parts.join("\n\n")
}
