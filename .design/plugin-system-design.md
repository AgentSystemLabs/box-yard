# Design: one plugin system for harnesses and runners

*Box Yard design doc, Dec 4 2026. Status: proposal, no code changed. Repo: `AgentSystemLabs/box-yard` @ `9444f5f`.*

## Summary

**Problem.** Box Yard ships four harnesses (Claude Code, Codex, Cursor, OpenCode) and seven runners (this computer, Upstash, SSH machines, Docker, RunPod, Vast.ai, Daytona) as hard-coded built-ins. Cody uses five of the eleven. The other six (Cursor, OpenCode, Docker, RunPod, Vast.ai, Daytona) were tried briefly or never, but they add to every settings page, the onboarding wizard, every picker, every MCP tool description and about 1,000 special-case lines in `server/tasks.ts`. The repo is public, so other users may want them: deleting them isn't the answer.

**Recommendation.**

1. **One plugin system** with one registry, one `plugins` table, one encrypted secrets store, one install / enable / configure / test / uninstall flow, one schema-driven settings page and one onboarding step. It has two kinds now, **`harness`** and **`runner`**, and reserved seams for **`scheduler`** and **`connector`**.
2. **Core built-ins:** Claude Code, Codex, this computer, Upstash and SSH machines. They are expressed through the same interfaces but can't be removed.
3. **First-party plugins:** Cursor, OpenCode, Docker, RunPod, Vast.ai and Daytona. They stay **in this repo and npm package** (`plugins/<id>/`) and are **opt-in**: the user clicks "Add" in onboarding or Settings › Plugins, with nothing to download.
4. **Third-party plugins** come later (phase 4), from a local folder, npm or a git URL pinned to a commit. They are off by default and run only behind an owner-only toggle and a consent screen. The trust model is plain: a plugin runs as Box Yard and can see your keys and boxes.
5. **Harness plugins have two halves.** The server half covers models, pins, the turn's login, install and detection. The runner half is one ESM module shipped next to `box-runner.mjs`, and it plugs into the existing `runAgent` seam.
6. **Runner plugins are today's `BoxProvider`** plus a small *instances* interface for per-project boxes. Core keeps placement, slots, box history, cost, idle decisions and the **sub-task environment-lineage rule**. Plugins only declare their environment type and whether they allow sub-tasks.
7. **Existing installs keep working with no data rewrite.** Plugin ids and box-id prefixes equal today's identifiers. On upgrade, a plugin is auto-enabled when its key, settings or use is found.

**Size.** About 7,000 lines move into `plugins/`, about 2,500 lines of special cases leave core, and about 3,700 lines of generic registry, host API and form renderer are added. The work comes in five shippable phases, harness first.

**Cody decides** (§6.6):
- whether plugins are bundled or separate packages;
- whether third-party plugins are allowed at all;
- whether his own install starts clean on upgrade;
- the `runs_on` vocabulary;
- whether metering is unified;
- what uninstall does when boxes are still live;
- the phase order.

## Contents

1. [Inventory: today's interfaces and the leak list](#1-inventory-todays-interfaces-and-the-leak-list)
2. [The proposed plugin model](#2-the-proposed-plugin-model)
3. [The harness plugin interface](#3-the-harness-plugin-interface)
4. [The runner plugin interface](#4-the-runner-plugin-interface)
5. [Onboarding and Settings](#5-onboarding-and-settings)
6. [Migration plan](#6-migration-plan): what moves, carry-over, phases, diagrams, risks, open questions


## 1. Inventory: today's interfaces and the leak list

Line numbers are at `main` @ `9444f5f` (Dec 4). Counts are lines matching the name, case-insensitive, without tests (the repo commits none any more).

### 1.0 The seams that already exist

| Seam | Where | What it gives a plugin system |
| --- | --- | --- |
| **`BoxProvider`** | `server/providers/types.ts:36–118` | create / health / wake / exec / execStream / hold / writeFile / readFile / uploadFile / publicUrl / destroy, optional resize / snapshot / deleteSnapshot / snapshotDirs / listIds / liveIds / usage / `of()`. A good runner interface already, except that it carries one binary path per harness (`claudeBin`, `codexBin`, `cursorBin`, `opencodeBin`, `:41–47`). |
| **Box-id-prefix routing** | `LocalRunnerRouter.of()`, `server/providers/local.ts:274–345` | `this-computer` → local, `vastai-` → Vast, `daytona-` → Daytona, `runpod-` → RunPod, `docker-` → Docker, `ssh-` → machines, else the pool (`AutoProvider`: `local-` folders vs Upstash, `auto.ts:5`). A registry of prefixes can replace this switch, and the constructor's seven positional providers. |
| **Per-project instance runners** | `GpuPodProvider`, `GpuRunner`, `GpuRunnerSettings`, `DockerBoxProvider`, `DockerRunner`, `MachineRunner` in `server/tasks.ts:350–427` | RunPod, Vast.ai and Daytona already share one interface (`listPods`, `cached`, `nextPodPrice`, `capOf`, `settings`, `enabled`, `keepWarmUntil`, `metered`). Docker's is the same idea under other names. This is the "per-project" runner contract. |
| **Harness dispatch in the runner** | `runTurn()`, `runner/box-runner.mjs:250–361` | `runAgent = codex ? runCodex : cursor ? runCursor : opencode ? runOpenCode : runClaude` (`:302`). Every `runX` resolves the same attempt `{exitCode, startedAt, sessionId, result{result,is_error,duration_ms,usage,total_cost_usd,modelUsage,model}, usage{tokens,window}, errorText, timing, missingSession, steerSubmitted}`, and all emit the same event vocabulary (`assistant`, `tool`, `tool_error`, `usage`, `model`, `log`, `pr`, `turn_end`). |
| **Runner delivery** | `TaskManager.installRunner`, `server/tasks.ts:993–1005` | `box-runner.mjs` is written to `<root>/.boxyard/` on **every launch** via `writeFile` + `mv`. Shipping a harness module next to it costs one more `writeFile`. |
| **Event polling** | `EventReader`, `server/bus.ts:85–140`; `TaskManager.poll/pollTask`, `tasks.ts:7637–7653` | Provider-neutral: `exec(readEventsScript)` on `events.jsonl`, or Redis `XRANGE` when the worker pushes to Upstash Redis (`box-runner.mjs:105–137`). A runner plugin needs only `exec`/`readFile`/`writeFile`. |
| **Credential metadata** | `CREDENTIAL_INFO`, `shared/setup.ts:192–277`; generic `CredentialField`, `web/src/components/Setup.tsx:59–231`; `POST /api/setup/test/:key`, `server/app.ts:1703` | label / env / placeholder / help / link per key, with a generic field and Test. Nearly a manifest `credentials` block already. |
| **Connectors** | `server/connectors/*`, `docs/connectors.md`, `connector_secrets` (`server/db.ts:867`) | The closest precedent for install → configure → test → status, with secrets encrypted by `SecretBox` and never sent back. |
| **Harness checklist** | `docs/harness-integration.md` | 14 surfaces a new harness must touch. This design turns that checklist into an interface. |

### 1.1 Closed sets baked into types and the database

These are what make "add one" a cross-cutting change today. Each becomes a registry lookup.

| Closed set | Where | Values |
| --- | --- | --- |
| `AGENT_CLIS` / `MANAGER_CLIS` | `shared/agentCli.ts:7, 15` | claude, codex, cursor, opencode / claude, codex |
| `RUNNERS` | `shared/runner.ts:6` | box, local, gpu, docker, ssh (`gpu` is a category over three clouds) |
| `SETUP_RUNNERS`, `DEFAULT_PROVIDERS` | `shared/runner.ts:31, 37` | local, box, docker / + daytona, ssh |
| `GPU_PROVIDERS`, `GPU_BOX_PREFIXES` | `shared/gpu.ts:6, 20` | runpod, vast, daytona / `runpod-`, `vastai-`, `daytona-` |
| `ENVIRONMENT_TYPES` | `server/taskEnvironment.ts:9` | upstash, docker, local, ssh, runpod, vast, daytona |
| `CREDENTIAL_KEYS` | `shared/setup.ts:6` | 11 keys incl. `cursorApiKey`, `opencodeAuthJson`, `runpodApiKey`, `vastApiKey`, `daytonaApiKey` |
| `LOCAL_TOOL_KEYS` | `shared/setup.ts:113` | node, claude, codex, cursor, opencode, gh, chrome |
| `SettingsSection` / `SETTINGS_SECTIONS` | `web/src/lib/settingsNav.ts:4, 16–182` | runpod, vast, daytona, docker, machines… hard-coded |
| `SETTINGS_GROUPS` (Coordinator `get/update_settings`) | `server/settingsTools.ts:20` | settings, runpod, vast, daytona, docker, voice, runner, credentials, server |
| `COMPUTE_PROVIDERS`, `PAID_PROVIDERS` | `shared/usageLedger.ts:28–40` | per-provider ledger colours and "paid" flags |
| **SQL `CHECK`** | `server/db.ts:1278` `tasks.environment_type IN (…7…)`; `:972` `schedules.runs_on IN ('box','local','gpu','docker','ssh')`; `:1068, :1088` `login_limits/agent_logins.harness IN ('claude','codex')` | SQLite can't alter a CHECK: a new runner type needs a table rebuild (see risks). |
| SQL `LIKE` on prefixes | `server/store.ts:2124–2136` (`dockerBoxesInUse`, `gpuBoxesInUse`), `:3861–3890` (`podLives`: `runpod-%`, `vastai-%`) | prefix-coded queries |
| Prefix regex | `server/taskEnvironment.ts:65` `^(this-computer$|docker-|ssh-|runpod-|vastai-|daytona-)` | lineage fallback |

### 1.2 Harness leak list (outside `server/{claudeCli,codex,cursor,opencode}.ts`, `shared/agentCli.ts`, `shared/harness*.ts`, `shared/models.ts`)

**Runner (`runner/box-runner.mjs`, 3,460 lines).** Per harness: Claude ≈ 520 lines (`runClaude :677–820`, steer `:900`, translate `:980`, unknown-model watch `:822–861`, `TurnClock :1967–2114`), Codex ≈ 445 (`:1008–1444`), Cursor ≈ 372 (`:1446–1817`), OpenCode ≈ 147 (`:1819–1965`). Shared code with harness branches:

| Lines | Special case |
| --- | --- |
| `:291–302` | booleans `codex/cursor/opencode`, display name, `prepareCodexHome`, compact no-op for non-Claude, the `runAgent` ternary |
| `:311–318` | lost-session retry (OpenCode needs `missingSession`, Codex skips after a steer), `parkCodexAuth()` |
| `:344, :351, :354` | `costScope:"run"` for OpenCode, `model` label for Cursor, per-binary default error text |
| `:364–375` | connectors only when `task.agent === "claude"` |
| `:2324–2334` | `spawn_subtasks` schema: `enum:["claude","codex","cursor","opencode"]` and per-harness model/effort text |
| `:2546–2552` | `finish` refuses while Codex delivery is unsettled |

**Server: task lifecycle (`server/tasks.ts`, ~250 real harness lines).**

| Lines | Special case |
| --- | --- |
| `:96`, `:85–98` | imports `canSteer, cliForModel, codexModel, cursorModel, pinProblem…`, `OPENCODE_*`, per-harness credential vars and turn logins |
| `:865–866` | constructs `CursorModels`, `CodexModels` |
| `:1276–1285` `requireRunner` | per-harness "has a key" chain (codex / opencode / cursor / claude credentials) |
| `:1363–1365` `createTasks`; `:1754–1757` `checkOpenCodeRoute` | OpenCode model-format and effort refusals |
| `:1445–1446` `agentCliFor` | `cliForModel` with the Codex catalog |
| `:1851–1943` | `canSteer` gate; Codex mailbox/delivery (`codexDelivery`, `reconcileCodexDelivery`) |
| `:2246–2248` `compactTask` | three hard-coded refusals (Codex, OpenCode, Cursor) |
| `:2267–2293` `continueTask` | `pinProblem` with Cursor's catalog |
| `:4409–4427` `pickTurnLogin`, `loginOfTurn` | Cursor/OpenCode never rotate; `codex ? "codex" : "claude"` |
| `:4474–4520` | `codexCredentials`, `openCodeCredentials`, `cursorCredentials`, `turnLogin` |
| `:5091–5093` `dockerClaudeProblem` | per-harness Docker key messages (`DOCKER_NEEDS_CODEX_KEY`, `…_CURSOR_KEY`, `shared/docker.ts`) |
| `:5178–5192` `machineAgent` | per-harness found/login on SSH machines, OpenCode `1.19.5` regex |
| `:6485–6501` `launch` | `ensureClaudeCli` / `ensureCursor` / `ensureOpenCode` / `ensureCodex`, Sol alias, `codex-auth.json` |
| `:6767–6827` `agentSettings` | per-harness settings-key ternary, foreign-model fallback |
| `:6897–6939` | `ensureCodex` (npm), `ensureOpenCode` (npm `opencode-ai@1.19.5` → `~/.boxyard-tools`), `ensureCursor` (curl installer); all skip when `provider.name` is `local`/`ssh` |
| `:7028` `turnConnectors` | Claude only |
| `:7059–7116` `taskJson` | per-harness env / `unsetEnv`, `codexBin`/`cursorBin`/`opencodeBin`, Codex and OpenCode fields |
| `:7714, :7750, :7784, :7901` `apply` | `limits` harness, `session_reset` text, `codex_delivery`, `takeBackCodexAuth` |
| `:8012–8016` `finishTurn` | `logins.reportFailure(harness)` |
| `:8487–8522` `spawnSubtasks` | `subtaskPins` with Cursor catalog |
| `:9110–9161` `streamArchive` | Codex/Cursor archive excludes, Codex secret file names |
| `:9337–9349` `recordTaskClaudeUsage` | Cursor/OpenCode model label, OpenCode `costScope` |

**Server: everything else.**

| File | Lines | Special case |
| --- | --- | --- |
| `server/mcp.ts` | `:212–213`, `:491–498`, `:923–958`, `:1372–1553`, `:1655–1687`, `:1908`, `:2539–2541` | `z.enum(AGENT_CLIS)` with hard-coded description; effort dropped for Cursor/OpenCode; per-tool steer text; machine test output per CLI |
| `server/app.ts` | `:205–265`, `:670–683`, `:2137–2143` | `z.enum(AGENT_CLIS)`; `harnessModels` hard-codes claude/cursor/codex (**OpenCode has none**); `/codex/models`, `/cursor/models` |
| `server/settings.ts` | `:98–120`, `:235`, `:267–302`, `:480–525` | per-harness defaults and validators (`agentCursorModel`, `agentOpencodeModel`…) |
| `server/store.ts` | `:830`, `:957–989`, `:2575–2714`, `:3358–3365` | `taskAgentCli` (null → claude); Codex delivery claims; `costScope`/`harness` in usage |
| `server/setup.ts` | `:179–230`, `:349–367`, `:465–612` | `runnerProblem` per-CLI chain (OpenCode reuses a `cursorKey` variable); per-key tests |
| `server/turnCredentials.ts` | `:13–22`, `:125–211` | `CODEX_/CURSOR_CREDENTIAL_VARS`; `codexTurnLogin`, `cursorTurnLogin`, `openCodeTurnLogin` |
| `server/credentials.ts` | `:23–38`, `:146–180` | Codex/OpenCode auth validators; `codexAuth`, OpenCode secrets |
| `server/localCheck.ts` | `:67–100` | per-CLI tool and login probes |
| `server/machines/probe.ts`, `service.ts`, `provider.ts` | probe `:9–208`; provider `:154–195` (no `opencodeBin`), `:267` | shell probe per CLI and login; bins from the test |
| `server/providers/local.ts`, `auto.ts`, `types.ts` | `local.ts:22–35, 165–176, 344–351`; `auto.ts:37–44`; `types.ts:41–47` | fake-bin derivation, env vars stripped, bin getters per harness |
| `server/config.ts` | `:78–87`, `:187–194`, `:219–222` | `CURSOR_BIN`, `OPENCODE_BIN`, credential env |
| `server/routing.ts`, `server/prompts.ts` | `routing.ts:219–256`; `prompts.ts:116–118, 438–454` | per-harness routing and Coordinator prompt text, Cursor-only worker lines |
| `server/runTargets.ts`, `shared/runTargets.ts` | `server :90–140, 229`; `shared :228–237, 403–428, 695` | `HARNESS_MODELS`, `HARNESS_WORDS` regex, hard-coded `!claude, !codex, !cursor or !opencode` |
| `server/subtasks.ts`, `server/projectDefaults.ts`, `shared/taskContinuation.ts`, `shared/modelName.ts` | `subtasks.ts:60–105`; `projectDefaults.ts:26, 82`; `modelName.ts:39–47` | agent enum, `pinProblem`, `cliForModel`, per-harness labels |
| `server/archive.ts`, `server/boxSnapshot.ts` | `archive.ts:105`; `boxSnapshot.ts:30–51, 95` | thin session folders from `AGENT_CLIS`; `.codex`/OpenCode auth excluded |
| `server/spendBreakdown.ts`, `shared/spendBreakdown.ts` | `:54–57`; `:10` | harness from model; "Codex and Cursor don't report cost" |
| Managers: `orchestrator.ts`, `captains.ts`, `sideThreads.ts`, `chatAgent.ts` | ~150 lines | Claude/Codex manager code (stays core; `captains.ts:1690` has a Cursor-project prompt note) |

**Web UI.**

| File | Lines | Special case |
| --- | --- | --- |
| `SettingsDialog.tsx` | `:214`, `:765–883`, `:942–1003` | `AgentCliSelect`; per-harness model rows: `OpenCodeModelInput`, `CursorModelSelect`, Claude, Codex |
| `Setup.tsx` | `:52`, `:305–362`, `:556–572`, `:879`, `:920–955` | multiline auth fields; `CREDENTIAL_HARNESSES = ["claude","codex","cursor","opencode"]`; per-harness credential panels |
| `NewTask.tsx` | `:539–563`, `:617`, `:722–746` | per-harness default model, `hasSeparateEffort`, model/effort widgets |
| `ProjectView.tsx`, `NewProjectDialog.tsx`, `ContinueTask.tsx` | `ProjectView :1320–1344`; `NewProjectDialog :123–126`; `ContinueTask :42` | Agent select, per-harness login hints |
| `RunTargetMenu.tsx`, `ThreadPicker.tsx`, `ModelPicker.tsx` | `RunTargetMenu :28–29, 71–73, 236–243`; `ThreadPicker :24–30`; `ModelPicker :126–137` | icon map, model sources (claude, codex, cursor) |
| `lib/queries.ts` | `:122–123`, `:294`, `:780–799` | `canSteer` → `noSteer`; `useCursorModels`, `useCodexModels` |
| `lib/failure.ts`, `lib/machines.ts` | `failure :54–56`; `machines :127–153` | harness guessed from error text; per-tool rows |
| `QueuedMessages.tsx`, `TaskView.tsx`, `TaskHeader.tsx`, `MoreLogins.tsx`, `LoginLimits.tsx` | few each | "Accepted by Codex", Cursor models in header, claude/codex labels |

**Scripts and packaging.** `scripts/fake-cursor.mjs` (300), `fake-opencode.mjs` (106), `fake-codex*.mjs`; `scripts/evals/evalConfig.ts:28–42`; `Dockerfile:16` and `docker/Dockerfile:26` install Codex.

### 1.3 Runner/provider leak list (outside `server/providers/*` and the provider folders)

Hit counts (lines) per file and provider keyword:

| File | runpod | vast | daytona | docker | upstash | machine | ssh | gpu | snapshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `server/tasks.ts` | 39 | 24 | 39 | 187 | 22 | 213 | 99 | 353 | 174 |
| `server/app.ts` | 37 | 35 | 39 | 51 | 8 | 88 | 13 | 61 | 15 |
| `server/mcp.ts` | 21 | 13 | 19 | 22 | 6 | 149 | 43 | 71 | 28 |
| `server/store.ts` | 13 | 6 | 5 | 19 | 6 | 51 | 11 | 69 | 21 |
| `server/setup.ts` | 7 | 8 | 19 | 16 | 16 | 12 | 12 | – | – |
| `server/settingsTools.ts` | 16 | 13 | 13 | 13 | – | – | – | – | – |
| `server/prompts.ts` | 6 | 6 | 8 | 12 | – | 20 | 9 | 22 | 5 |
| `shared/runTargets.ts` | – | – | 13 | 6 | – | 28 | 21 | 43 | – |
| `shared/placement.ts` | 10 | – | – | 13 | 13 | 12 | 15 | 18 | – |
| `web/…/ProjectView.tsx` | 24 | 16 | 25 | 44 | 11 | – | – | – | – |
| `web/src/lib/queries.ts` | 18 | 14 | 12 | 16 | – | – | – | – | – |

Grouped by concern (the things a runner interface must absorb):

| Concern | Where | Special case |
| --- | --- | --- |
| **Construction & wiring** | `server/app.ts:398–408` (`makeProvider`), `:565–616` (five services), `:619–629` (`store.placeExtra` switch), `:630` (`LocalRunnerRouter` with 7 positional providers), `:655` (`TaskManager` gets `gpu, vast, daytona, docker, machines`), `:698–722` (`onPodEvent`, `onProgress`, Daytona `spendBlock`/`podSize`, `podGpuTypes`, `dockerService.onEvent`, `machines.onChange`) | every provider hand-wired |
| **Routing** | `providers/local.ts:274–345`, `auto.ts:5, 24, 63`; `tasks.ts:277–280` (`ownRunnerOf`/`boxRunner`); `shared/placement.ts:72–97` (`placeKindOf`, `PLACE_NAME.gpu = "RunPod"`, `gpuPlaceName`, `boxProviderName`, `podName`) | prefix checks |
| **Runs-on parsing & pickers** | `shared/machines.ts:173–225` (`resolveRunsOn`, `gpuFromRunsOn`: `box:<size>`, `daytona:<size>`, `gpu:<cloud>[:<gpu>]`, `ssh:`/`label:`); `shared/runTargets.ts:117–215` (hard-coded rows); `server/runTargets.ts:37–69` | per-provider syntax |
| **Readiness** | `server/setup.ts:180–240` (`runnerProblem`: a branch per runner and per GPU key) | per-provider checks |
| **Placement & slots** | `tasks.ts:4187–4270` (`place`: gpu/docker/ssh → `toOwnBox`, local → `toLocal`, else `pickBox`), `:4685–5230` (`ownSlot` → `gpuSlot`/`dockerSlot`/`machineSlot`, `*Target`/`*Assign`), `:2456–2462` (`slotsFor`: `agentsPerPod` / `agentsPerContainer` / `maxTasks`), `:3948–3953`, `:437–450` (wait text `onBox`) | three hand-written per-project placers |
| **Create / delete / stop** | `tasks.ts:2366–2375` (`previewUrl` skips wake for GPU), `:2584–2645` (`projectGpuSettings`, `projectDockerSettings`), `:2720–2900` (`destroyBox` refuses local/ssh; pod/container wording), `:5233–5400` (`machineEvent`, `dockerEvent`, `stopDockerContainer`, `sweepDocker`), `:5409–5457` (`gpuPodEvent`, `stopGpuPod`: RunPod keeps its volume, Vast/Daytona lose the disk), `:9549–9603` (stall handling per kind), `mcp.ts:3572–3620` (`delete_box` text per cloud) | per kind |
| **Idle cleanup** | `tasks.ts:5459–5527` (`sweepGpuPods`/`sweepGpuCloud` + heartbeat `exec("true")` for the pod watchdog), `:5366–5400` (`sweepDocker`); `server/janitor.ts:63, 463–468, 573–574` (`ownComputer = local || ssh`); `tasks.ts:7533` (`caffeinate` for local/ssh), `:9726` | per kind |
| **Snapshots** | `tasks.ts:3464–3478` (refusals for local, ssh, each GPU cloud, docker), `:3794–3835`; `shared/snapshots.ts:66–67`; `store.ts:1130` (`snapshot_provider ?? "upstash"`) | Upstash/local only |
| **Cost metering** | `tasks.ts:5531–5551` (`meterGpuPods`, Daytona only via `metered`), `:4997–5042` (`gpuCapBlock`), `:9227–9275` (`cloudStatus` fields `gpu`/`vast`/`daytona`); `server/usageLedger.ts:116–130, 203` (`computeProvider`, `boxProject`, `paid = upstash || daytona`); `store.ts:3861–3890` (`podLives`: RunPod/Vast rebuilt from box history), `:4682` (Daytona rates); `shared/usageLedger.ts:28–40, 97, 165`; `CloudMeter.tsx:226–241` | **three different metering models** |
| **Box history** | `TaskManager.recordBoxEvent` (`tasks.ts:9928`) called at `:1219, 3193, 3298, 3393, 3567, 3634, 3701, 3832, 5235 (ssh), 5286 (docker), 5416 (gpu), 6099, 6304, 6353, 9408, 9898`; `shared/boxHistory.ts:8–29` (Docker `started`/`stopped`) | provider events arrive through three callback shapes |
| **Lineage** | `server/taskEnvironment.ts` (all: `:9` types, `:12–16` `environmentRunner`/`subtaskProviderProblem`, `:28–36` `physical()` uses `provider.name` as the type, `:65` prefix regex, `:102–116` `forChild`/`runner`); `tasks.ts:876, 1181, 1314–1389, 3216, 3915, 4173–4185, 5579–5669, 6204, 6412, 6561, 7161–7189, 8441, 8489–8527`; `db.ts:1278–1281`; `box-runner.mjs:2303, 2318–2320` | closed type set |
| **Prompts** | `tasks.ts:5831–5852` (`boxPromptInfo`), `server/prompts.ts:41–60, 183–215` (`boxLines` per cloud) | per-cloud text |
| **Settings & routes** | `app.ts:921–943` (`save*Settings`, `legacyGpuDefault`), `:1712–1840` (`/runpod*`, `/vast*`, `/daytona*`, `/docker*`, `/machines*`); `server/settings.ts:568–569` (`upgradeGpuDefault`); `settingsTools.ts:6–47, 153–180`; `shared/types.ts:104–110` (Project `gpuMaxHourlyUsd`, `gpuMachine`, `gpuProvider`, `docker`), `:1003`, `:771–777` (hub events `runpod.build`, `docker.build`) | per-provider stores |
| **MCP** | `mcp.ts:202–207` (`runs_on` regex), `:754–831` (`update_project` GPU fields: `RUNPOD_GPU_GUIDE`, `VAST_GPU_GUIDE`, `DAYTONA_*`), `:2403–2472` (`pool_status` `gpuPools`/`dockerPools`), `:3478–3521` (resize/snapshot wording) | per-provider tool text |
| **Web** | `SettingsDialog.tsx:683–692` (category switch), `settingsNav.ts:47–118, 210`, `RunnerSettings.tsx:31–139`, `ProjectView.tsx:54–360, 472–530, 1010–1090, 1265–1383` (GPU and Docker project settings), `queries.ts:106–115, 661–733, 1700–1713`, `stream.ts:309–316`, `BoxActionDialog.tsx:9–147`, `PlacementChip.tsx`, `CloudMeter.tsx`, `GpuTypePicker.tsx`, `GpuDefault.tsx` | bespoke per provider |

**Upstash exceptions (stay core):** `server/backup.ts` (self-snapshot/hold via `@upstash/box`), `tasks.ts:7523–7560` (`holdOpen`), `:9992–9998` (`previewBoxAwake`, `keep_alive`), `:7016–7020` (`dropBoxGitCredential` runs `BOX_GIT_CREDENTIAL_SCRIPT` when `name === "upstash"`), `ownCgroup` CPU metering (`:5984, 6616, 9519`), `server/upload.ts:11, 61` (100 MB limit), `scripts/deploy-box.ts`, `make-worker-snapshot.ts`, `snapshot-check.ts`.

> **The project note is too optimistic.** "A new provider only touches `server/providers/*`" holds for *event polling*, not for adding a provider: today that also means editing `LocalRunnerRouter`, `app.ts` wiring and routes, `TaskManagerDeps` and the per-kind placers in `tasks.ts`, `shared/{runner,gpu,placement,runTargets,machines}.ts`, `taskEnvironment.ts` plus a `CHECK` rebuild, the usage ledger, `setup.runnerProblem`, `settingsTools`, `CREDENTIAL_KEYS` and the web settings sections. Worth correcting the note once this lands.

### 1.4 Inconsistencies found on the way (fix during the move)

- OpenCode has no model list in `harnessModels` (`app.ts:670–683`) or `HarnessPickSources`; `MachineProvider` has no `opencodeBin` (`machines/provider.ts:191–195`).
- `setup.runnerProblem` names the OpenCode check `cursorKey` (`setup.ts:189`).
- The OpenCode model regex exists twice (`shared/agentCli.ts:209` and `box-runner.mjs:1853`).
- `AutoProvider` doesn't forward `liveIds`, `resize`, `maxUploadBytes`, `ownCgroup` or `secretsDir` (`auto.ts`), so in Auto mode vanished-box reconcile has no `liveIds`.
- Three metering models: Upstash by probe, Daytona metered live per minute (counts toward the daily cloud limit), RunPod/Vast reconstructed from box history (don't count toward the limit).
- `PLACE_NAME.gpu = "RunPod"` (`shared/placement.ts:79`) is patched by `gpuPlaceName`.
- Global credentials (incl. cloud API keys) are **plaintext JSON** in kv `credentials` (`server/credentials.ts:12`), while identities, connectors and More logins use `SecretBox`. The plugin migration is a natural moment to encrypt them.

## 2. The proposed plugin model

### 2.1 One registry, typed kinds

A **plugin** is a named, versioned unit that adds one capability to Box Yard. Every plugin has exactly one `kind`:

| Kind | Adds | Today's examples | Status |
| --- | --- | --- | --- |
| `harness` | a coding-agent CLI tasks can run on | Claude Code, Codex, Cursor, OpenCode | designed here |
| `runner` | a place boxes come from (a box provider) | this computer, Upstash, SSH, Docker, RunPod, Vast.ai, Daytona | designed here |
| `scheduler` | what fires scheduled turns | `server/scheduler.ts` + QStash | **seam only** (see §2.9) |
| `connector` | an MCP server sessions get | Gmail, generic MCP | **seam only** (see §2.9) |

All kinds go through the same `PluginRegistry` (server), the same `plugins` table, the same install / enable / configure / test / uninstall flow, the same secrets store, the same schema-driven settings page, and the same onboarding step. A kind only adds its own *interface* (§3, §4) and its own *capabilities* block in the manifest.

**Built-in plugins.** Core features are expressed through the same interfaces but are compiled in and can't be uninstalled:

| Plugin | Kind | Why it stays core |
| --- | --- | --- |
| `claude` | harness | Cody's main harness; the only harness with streaming steer, `/compact`, connectors, the telemetry and CLI-version machinery (`MIN_CLI_FOR_MODEL`), and the default for every null `agent_cli` row. |
| `codex` | harness | Used daily; the only other **manager** harness (Coordinator / Captains run on Claude or Codex, `MANAGER_CLIS`). The Codex login rotation (`agentLogins`) and ChatGPT auth refresh-back are deeply woven into credentials. |
| `local` (this computer) | runner | Default runner of fresh installs (`SETUP_RUNNERS[0]`), the "One turn cap on this computer" scheduler, memory guard. |
| `upstash` | runner | The product's namesake; pool boxes, snapshots, resize-by-move, backups, `deploy-box.ts`. Its exceptions outside `providers/` (backup, holdOpen, preview URLs) stay core code. |
| `ssh` | runner | Cody uses it; it's the owner's own machines (never installs tools), with a 458-line bespoke machine manager UI. |

**First-party optional plugins** (move out of the default surface, installable from onboarding and Settings): harnesses `cursor`, `opencode`; runners `docker`, `runpod`, `vast`, `daytona`.

Built-in vs optional is decided by one rule: *a plugin is core if Box Yard can't start, or Cody's daily flow breaks, without it.* Everything else is optional. The two lists above follow from Cody's usage data (OpenCode 0 tasks, Cursor 32 tasks in one week, Docker 15 tasks in two days, RunPod 2, Daytona 1, Vast.ai 0).

### 2.2 Packaging

| Source | How it's referenced | Phase | Notes |
| --- | --- | --- | --- |
| **built-in** | compiled into Box Yard, `source: "builtin"` | 0 | claude, codex, local, upstash, ssh. Always present, can't be removed. |
| **bundled first-party** | ships inside the Box Yard npm package under `plugins/<id>/`, `source: "bundled"` | 1–3 | cursor, opencode, docker, runpod, vast, daytona. "Install" = enable + configure; no download, no network. Built and type-checked with the app, so the merge gate (`typecheck` + `build`) still covers them. |
| **local folder** | absolute path, `source: "path"` | 4 | For people writing their own. Loaded from the folder as is (dev loop: edit, click *Reload*). |
| **npm package** | `name@range`, `source: "npm"` | 4 | Installed into `<dataDir>/plugins/<id>/` with `npm install --ignore-scripts --omit=dev --no-audit --no-fund`. Integrity (`sha512` from the lockfile) is pinned in the `plugins` row. |
| **git URL** | `https://…/repo.git#<sha>`, `source: "git"` | 4 | Must pin a full commit SHA (a branch is refused). Built with `npm ci --ignore-scripts` then the plugin's declared `build` script only if the owner ticks "run build script". |

**Recommendation:** keep first-party plugins **bundled** (in this repo, in this package) rather than separately published. Reasons:

- It removes the features from the default UI and onboarding, which is what Cody actually wants, without making a user's RunPod setup depend on a second package, a second release train and a second version-compatibility matrix.
- These plugins have **zero extra npm dependencies** today (`package.json` dependencies are only `@upstash/box`, `better-sqlite3`, `express`, `ws`, `yaml`, `zod`, `@modelcontextprotocol/sdk`): RunPod, Vast.ai and Daytona are `fetch` clients and Docker is the `docker` CLI. So bundling costs ~8k lines of code in the tarball and nothing at runtime.
- Splitting them into their own npm packages later (phase 5) is just moving folders, once the API has been stable for a few releases.

Directory layout (bundled):

```
plugins/
  cursor/       boxyard-plugin.json  server.ts  runner.mjs  docs.md
  opencode/     boxyard-plugin.json  server.ts  runner.mjs  docs.md
  docker/       boxyard-plugin.json  server/…   image/Dockerfile  docs.md
  runpod/       boxyard-plugin.json  server/…   box/{bootstrap,init,start,watchdog}.sh  docs.md
  vast/         boxyard-plugin.json  server/…   box/{init,watchdog}.sh  docs.md
  daytona/      boxyard-plugin.json  server/…   box/init.sh  docs.md
packages/plugin-api/   the types + host helpers third parties import (@box-yard/plugin-api)
```

### 2.3 Trust and security

A harness plugin runs agents and receives model credentials; a runner plugin receives a cloud API key **and sees every byte written to its boxes**, including `task.json`, per-turn GitHub tokens, signing keys and Codex `auth.json`. There is no honest way to sandbox that in-process: Node's `vm` is not a security boundary, and a runner plugin by design must be able to `exec` and `writeFile` in boxes that hold secrets. So the model is **"a plugin is code you run as Box Yard"**, made explicit and auditable:

1. **Built-in and bundled plugins are trusted** (same code review and merge gate as the rest of the repo).
2. **Third-party plugins are off by default.** Settings › Plugins › *Allow plugins from outside Box Yard* is an owner-only toggle. No model, MCP tool, Captain or Coordinator can install, enable or configure a plugin (same rule as connectors: "No model can change one"). The REST endpoints are owner-session only; MCP gets read-only `list_plugins` at most.
3. **Consent screen before install** shows: source and pinned integrity/commit, the manifest's requested credentials, capabilities (e.g. "installs software in boxes", "opens public preview URLs"), network hosts it declares (informational), and a fixed warning: *"This plugin runs inside Box Yard with the same access Box Yard has: your keys, your boxes and your tasks' GitHub tokens. Install only code you'd run yourself."*
4. **No install scripts.** `--ignore-scripts` always; the plugin is plain JS (ESM) loaded with `import()`.
5. **No silent updates.** Third-party plugins never auto-update; an update is a new consent (shows the diff in requested credentials/capabilities). Bundled plugins update with Box Yard.
6. **Capability-scoped context, not ambient access.** A plugin gets a `PluginContext` (§2.6) instead of importing server modules: it can read only the secrets its manifest declares, write only its own settings namespace and data dir, and record box events only for its own environment type. This is *not* a security boundary (a malicious plugin can `import("node:fs")`), but it makes well-behaved plugins easy to audit and keeps them off internal APIs so the server can refactor freely.
7. **Secrets never reach the browser** and every plugin secret joins the redaction list (`server/redact.ts`), like connector secrets.
8. **Reserved for later:** `"isolation": "process"` in the manifest — a plugin host child process speaking JSON-RPC over stdio, given only its declared secrets. It narrows blast radius for *harness* plugins' server half and for status/pricing calls, but not for a runner plugin's `exec`/`writeFile` (it must see box traffic). Not worth building until there is a real third-party ecosystem.

### 2.4 Manifest

`boxyard-plugin.json` at the plugin root (or `package.json#boxyard` for npm packages). Validated with zod on load; an invalid manifest is a `state: "error"` row with the reason, never a crash.

```jsonc
{
  "apiVersion": 1,                     // plugin API major; server supports [current-1, current]
  "id": "runpod",                      // [a-z][a-z0-9-]{1,30}; unique; becomes the environment type / agent id
  "kind": "runner",
  "name": "RunPod GPU",
  "version": "1.0.0",
  "description": "A GPU pod per project, started when a task needs it and stopped when idle.",
  "homepage": "https://www.runpod.io",
  "engines": { "boxyard": ">=2.0.0" },
  "server": "./server.js",             // ESM, default export: the kind's factory
  "runner": null,                      // harness only: ESM module shipped to boxes (§3.3)
  "credentials": [
    { "key": "apiKey", "label": "RunPod API key", "env": "RUNPOD_API_KEY", "required": true,
      "placeholder": "rpa_…", "shape": "^rpa_[A-Za-z0-9]{20,}$",
      "help": "Lets projects run on RunPod GPU pods.",
      "link": { "href": "https://www.runpod.io/console/user/settings", "label": "Create one in RunPod's settings" },
      "legacyKey": "runpodApiKey" }    // first-party only: today's CREDENTIAL_KEYS entry it adopts
  ],
  "settings": { /* JSON Schema subset + ui hints, §2.7 */ },
  "legacyKv": "runpod",                // first-party only: today's kv entry it adopts
  "capabilities": { /* kind-specific, §3.1 / §4.1 */ },
  "docs": "./docs.md"
}
```

The existing `CREDENTIAL_INFO` record in `shared/setup.ts:192` is already 90% of the `credentials` block (label, env, placeholder, help, link), and `shared/credentialValidation.ts` / `shared/secretShapes.ts` already do shape checks: they move into manifests verbatim.

### 2.5 Lifecycle

```
            ┌──────────┐ install ┌────────────┐ enable ┌──────────────┐ configure+test ┌───────┐
 catalog ──►│ available├────────►│ installed  ├───────►│ needs setup  ├───────────────►│ ready │
            └──────────┘         └────────────┘        └──────────────┘                └───┬───┘
                                       ▲  disable (nothing new placed; live work waits)    │
                                       └───────────────────────────────────────────────────┘
                                 uninstall: only when no live box / non-done task uses it
```

| Step | What happens | Who |
| --- | --- | --- |
| **Install** | bundled: insert `plugins` row. npm/git/path: fetch into `<dataDir>/plugins/<id>/`, validate manifest, check `apiVersion` and `engines`, record integrity, consent screen. | owner |
| **Enable** | `import()` the server module, call `factory(ctx)`, register into the kind's registry (harness ids, runner box-id prefixes, environment types, credential keys, settings sections, MCP enums). Hot: no restart. | owner |
| **Configure** | schema-driven form; draft until Save (Cody's rule 6). Secrets go to `plugin_secrets`. | owner |
| **Test connection** | `plugin.test(ctx)` → `{ ok, message, ms, details? }` (same shape as today's `CredentialTest`, `shared/setup.ts:182`). Runner: list instances / check API key / `docker info`. Harness: `--version` on this computer + a credential format check (no paid model call, as OpenCode's Test does today). | owner |
| **Ready** | appears in pickers, onboarding runner cards, "Runs on", composer `@` tags, MCP `agent`/`runs_on` enums, system prompts. | — |
| **Disable** | removed from pickers and enums; **nothing new is placed**; existing tasks pinned to it wait with *"RunPod plugin is disabled: enable it in Settings › Plugins"* (same "an unavailable type waits without falling back" rule as `docs/subtask-environments.md`). Live boxes are **not** deleted; idle sweeps keep running so a disabled cloud doesn't keep billing. | owner |
| **Uninstall** | refused while any live box has its prefix or any non-done task has its `environment_type`/`agent_cli`; the dialog lists them with a "Delete these N pods first" action (recorded with `recordBoxEvent`, actor `owner`, reason `plugin uninstall`). Settings and secrets are kept unless "Also forget its keys and settings" is ticked. Done tasks keep rendering with a fallback label ("RunPod (not installed)"). | owner |
| **Update** | bundled: with Box Yard. Third party: explicit, re-consent, refused when `apiVersion` is out of range. | owner |

### 2.6 Where settings and secrets live

| Data | Where | Notes |
| --- | --- | --- |
| Install state | new table `plugins(id PK, kind, source, spec, version, api_version, integrity, enabled, state, error, installed_at, updated_at)` | append-only migration. |
| Non-secret settings | kv `plugin:<id>` (JSON, validated against the plugin's schema on read; unknown keys dropped) | first-party: a migration **copies** today's kv (`runpod`, `vast`, `daytona`, `docker`, `runpod_keep_warm`, …) into `plugin:<id>`; the old keys stay for one release so a downgrade still works. |
| Secrets | new table `plugin_secrets(plugin_id, key, ciphertext, fingerprint, updated_at)`, encrypted with `SecretBox` (`server/identity/secretBox.ts`, the same key as identities and `connector_secrets`) | The env var named in the manifest always wins, as `CredentialStore` does today. Status responses show set/unset, source (`env` / `saved`) and fingerprint only. |
| Plugin files | `<dataDir>/plugins/<id>/` (code for npm/git) and `<dataDir>/plugin-data/<id>/` (the plugin's own scratch: caches, SSH keys like `server/runpod/ssh.ts` makes) | per-plugin dir passed in `ctx.dataDir`. |
| Per-project overrides | `projects.plugin_settings` JSON `{ "<pluginId>": {…} }` | replaces RunPod/Daytona per-project fields (GPU type, size, $/hr cap) that today live on `projects` columns. Old columns keep working via the first-party plugin reading them as defaults. |

`PluginContext` (what every plugin's factory receives):

```ts
interface PluginContext {
  readonly id: string
  readonly mock: boolean                       // BOXYARD_MOCK: use folders, never call real APIs
  readonly dataDir: string                     // <dataDir>/plugin-data/<id>
  settings: { get(): Settings; set(patch): void; project(projectId): ProjectSettings }
  secrets: { get(key: DeclaredKey): string | null; status(key): SecretStatus }   // declared keys only
  kv: { get(k): string | null; set(k, v): void }                                    // namespaced plugin:<id>:*
  log(msg: string): void                       // "[box-yard] [runpod] …"
  notice(text: string): void                   // owner notice through TaskManager.notice (withOwner applied)
  recordBoxEvent(e: PluginBoxEvent): void      // §4.5; actor and reason required, own env type only
  fetch: typeof fetch                          // with timeouts; tests inject a fake
  hostExec?(cmd: string[], opts?): Promise<ExecResult>  // runners on this computer (docker CLI); declared via capability
  emit(event: PluginEvent): void               // SSE to the UI (e.g. docker.build progress)
}
```

### 2.7 Rendering settings without bespoke React

Today each optional provider has a hand-written panel: `RunPodSettings.tsx` 345 lines, `VastSettings.tsx` 286, `DaytonaSettings.tsx` 387, `DockerSettings.tsx` 281 (1,299 lines), plus `CursorModelSelect.tsx` 79 and `OpenCodeModelInput.tsx` 9. They are mostly the same four things: *a key*, *a few numbers and enums*, *a picker whose options come from the provider's API (GPU types with prices)*, and *a live list of the provider's machines with actions (Delete, Keep warm, Stop)*. So the plugin page is generated from four declarative parts:

1. **Credentials** → one `<SecretInput>` row per declared credential, with help/link/placeholder from the manifest and a Test button.
2. **Settings schema** → a JSON-Schema subset (`string`, `number`, `integer`, `boolean`, `enum`, `array<string|enum>`) plus `ui` hints:
   ```jsonc
   "settings": {
     "type": "object",
     "properties": {
       "idleMinutes":     { "type": "integer", "minimum": 1, "maximum": 240, "default": 15,
                            "title": "Stop a pod after", "ui": { "unit": "min idle" } },
       "maxHourlyUsd":    { "type": "number", "minimum": 0, "default": 2, "title": "Max $/hr per project", "ui": { "unit": "$/hr" } },
       "cloud":           { "type": "string", "enum": ["SECURE", "COMMUNITY"], "ui": { "widget": "segmented", "labels": { "SECURE": "Secure Cloud", "COMMUNITY": "Community Cloud" } } },
       "gpuTypes":        { "type": "array", "items": { "type": "string" }, "ui": { "widget": "multiselect", "options": "gpuTypes" } },
       "defaultForGpu":   { "type": "boolean", "title": "Default GPU cloud" }
     },
     "ui": { "groups": [ { "title": "Pods", "fields": ["idleMinutes", "maxHourlyUsd", "cloud"] }, { "title": "GPU types", "fields": ["gpuTypes"] } ] },
     "projectScoped": ["gpuTypes", "maxHourlyUsd"]      // also shown in a project's settings
   }
   ```
   `"options": "gpuTypes"` means the server calls `plugin.options("gpuTypes", ctx)` → `[{ value, label, detail?, group?, disabled? }]` (cached, with a refresh button): that's how the GPU type picker with live prices (`GpuTypePicker.tsx`) and Cursor's model list (`CursorModelSelect.tsx`) become generic.
3. **Status** → `plugin.status(ctx)` returns a small view model the UI draws with the existing `Panel` / `Row` / `META_CHIP` pieces:
   ```ts
   { sections: [{ title: "Pods", empty: "No pods running", rows: [
       { id: "runpod-prj_ab12", title: "acme/api · pod 1", meta: ["H100 80GB", "$2.69/hr", "running 14 min"], tone: "ok",
         actions: [{ id: "keepWarm", label: "Keep warm 1 h" }, { id: "delete", label: "Delete", danger: true, confirm: "Delete this pod and its volume?" }] } ] }] }
   ```
   Actions round-trip to `plugin.action(id, rowId, ctx)`; `danger` actions go through `confirmDialog`.
4. **Docs** → the plugin's `docs.md` rendered with the existing `Markdown` component under a "How it works" disclosure.

Forms follow the existing rules: `Panel`/`Row`/`SourceHint` from `SettingsBlocks.tsx`, `<Select>`, `<SecretInput>`, draft until Save, `<Loading kind="field">` for options. The renderer (~600 lines) replaces ~1,400 lines of bespoke panels.

**Escape hatch:** core plugins (Upstash, SSH machines, this computer, Claude, Codex) keep their bespoke React. Third-party plugins get schema + status + actions only: shipping arbitrary React into the browser would be a second trust boundary (the web app holds the owner session) and would couple plugins to the app's React/Tailwind versions.

### 2.8 Versioning and API stability

- **`@box-yard/plugin-api`** (in-repo package `packages/plugin-api`) holds the TypeScript interfaces of §3–§4, the manifest zod schema, and the runner-side host helper types. Its **major version = `apiVersion`**.
- The server supports `apiVersion` *N* and *N−1*. Adding optional members / capabilities is a minor change. Removing or changing a member bumps *N*, with an adapter for *N−1* kept for at least one minor Box Yard release.
- The **event vocabulary** a harness's runner module emits (`assistant`, `tool`, `tool_error`, `usage`, `model`, `log`, `limits`, `pr`, `session_reset`, `turn_end`, …: `server/bus.ts`) is the most important stable surface. New event types are additive; the server ignores unknown ones (logs them once).
- The box runner already has a protocol version (`RUNNER_VERSION = "3"`, `runner/box-runner.mjs:37`). A harness module declares the runner host version range it needs; the runner refuses to load an incompatible module with a clear `turn_end` error instead of crashing mid-turn.
- Bundled plugins move in lockstep with core, so their API use is checked by `npm run typecheck` on every PR.

### 2.9 Seams for later kinds (not designed here)

- **`scheduler`** — a parallel task is evaluating whether Schedules should become a plugin. The seam: `kind: "scheduler"`, interface `{ start(ctx, fire: (scheduleId) => void), stop(), upsert(schedule), remove(id) }` with today's `server/scheduler.ts` (in-process cron + QStash, `server/qstash.ts`) as the built-in. The registry, `plugins` table, settings page and onboarding step need nothing new; `schedules` rows would carry the scheduler plugin id.
- **`connector`** — a parallel task is evaluating generic MCP servers in place of the Gmail connector. The connectors system (`server/connectors/*`, `docs/connectors.md`) already has most of what a plugin kind needs (secrets in `connector_secrets` via `SecretBox`, scope, test, status). The seam: a `connector` plugin is a *preset* — a manifest with `kind: "connector"`, an MCP server definition (`http`/`sse`/`stdio`), its auth (`oauth`/`token`/`env`) and credential fields — that installs a connector row. `connectorPresets.ts` + `connectors/builtin.ts` (Gmail) become the first bundled connector plugins. No new runtime interface.

Both slot in by adding a `kind` to the manifest enum and a registry for it; nothing in §2.1–§2.8 is harness- or runner-specific.

## 3. The harness plugin interface

A harness plugin has **two halves**, because a turn runs in two places:

- a **server half** (Node, in the Box Yard process): models, routing, credentials, install, detection, capabilities, usage accounting;
- a **runner half** (one ESM file, shipped to the box next to `box-runner.mjs`): spawn the CLI, translate its stream into Box Yard events, return the attempt.

The runner already has exactly this seam: `runTurn()` picks `runAgent = codex ? runCodex : cursor ? runCursor : opencode ? runOpenCode : runClaude` (`runner/box-runner.mjs:302`), and every `runX` resolves the same *attempt* shape. The plugin system formalises that seam and replaces the nine `codex/cursor/opencode` branches in `runTurn` (`:291–354`) with capability reads.

### 3.1 Manifest capabilities

```jsonc
"capabilities": {
  "manager": false,                 // may run the Coordinator / Captains / side threads (MANAGER_CLIS). Only claude, codex.
  "steer": "none",                  // "stdin" (claude) | "rpc" (codex) | "none" (cursor, opencode)  → canSteer()
  "effort": "in-model-id",          // string[] of generic efforts (claude), plus "ultra" (codex) | "in-model-id" (cursor) | "variant" (opencode) | "none" → hasSeparateEffort(), pinProblem()
  "compaction": "auto",             // "command" (claude /compact) | "auto" (codex/cursor/opencode compact themselves) | "none" → compactTask() refusals
  "costScope": "none",              // "session" (claude total_cost_usd running total) | "run" (opencode) | "none" (codex, cursor) → recordTaskClaudeUsage
  "contextWindow": "from-label",    // "reported" | "from-label" | "unknown"
  "connectors": false,              // gets external MCP connectors (claude only today, box-runner.mjs:364)
  "resume": "own-id",               // "own-id" (Box Yard picks the UUID) | "cli-id" (codex thread, opencode ses_*) | "none"
  "loginRotation": false,           // multiple logins round robin (agentLogins: claude, codex only)
  "limits": false,                  // emits `limits` events (claude rate_limit_event, codex rate_limits)
  "installsOn": "managed",          // "managed": the server may install it in sandboxes, never on this computer or SSH machines
  "sessionDirs": ["cursor"],        // folders under the task dir that hold session state (thin archives, docs/harness-integration.md › Archives)
  "secretFiles": [],                // files in the task dir never archived or snapshotted (codex-auth.json, .codex/auth.json)
  "modelPattern": "^(auto$|composer|cursor-|gemini|grok|kimi|glm|deepseek|muse)"   // cliForModel() routing, lowest priority
}
```

Every capability above replaces a hard-coded harness check in the leak list (§1.1). For example, `compactTask` (`server/tasks.ts:2246–2248`) becomes *"if `compaction !== "command"`, refuse with the plugin's `compactRefusal` text"*, and `connectorServers()` (`box-runner.mjs:364`) becomes *"only when `capabilities.connectors`"*.

### 3.2 Server half

```ts
export interface HarnessPlugin {
  readonly manifest: HarnessManifest

  // ── Models ────────────────────────────────────────────────────────────────────────
  /** The catalog Settings, pickers and pin checks read. Cached by the host (cli | cache | fallback, fetchedAt, error). */
  models(ctx: PluginContext, opts?: { fresh?: boolean }): Promise<ModelCatalog>
  /** Does this name belong to this harness? Used by cliForModel() routing after the core harnesses decline. */
  ownsModel?(id: string, catalog: ModelCatalog): boolean
  /** The model a turn passes: chosen (task/route pin) or the settings default (codexModel / cursorModel today). */
  resolveModel(chosen: string | null, setting: string | null, catalog: ModelCatalog): string | null
  /** Why these pins can't run here, or null (pinProblem, subtaskPins, continue_task). */
  pinProblem(model: string | null, effort: string | null, catalog: ModelCatalog): string | null
  /** Text for the routing prompt and Coordinator docs (server/routing.ts:219–256, server/prompts.ts:438–454). */
  promptNotes?(): { routing?: string; worker?: string }

  // ── Credentials ──────────────────────────────────────────────────────────────────
  /**
   * The login for one turn: env vars to set, vars to unset, and files to put in the task dir (in memory where the
   * provider has a secretsDir). `from` null = no login, which makes requireRunner/runnerProblem refuse with `help`.
   */
  turnLogin(ctx: PluginContext, req: { projectEnv: Record<string, string>; local: boolean; machine?: MachineTest }):
    { from: "project" | "saved" | "host" | null; env: Record<string, string>; unsetEnv: string[]; files?: { name: string; content: string }[]; help: string }
  /** After the turn: read back anything the CLI refreshed (Codex auth.json). */
  afterTurn?(ctx: PluginContext, box: BoxHandle, taskDir: string): Promise<void>

  // ── Install & detection ──────────────────────────────────────────────────────────
  /** Make sure the CLI exists in a managed sandbox (ensureCursor / ensureOpenCode today). Never called for local/ssh runners. */
  ensureInstalled(ctx: PluginContext, box: BoxHandle): Promise<void>
  /** Shell snippet that prints `{found, version, login}` JSON: run on this computer (localCheck) and on SSH machines (machines/probe.ts). */
  probeScript(): string
  /** From that output: can it run here, and why not ("OpenCode must be exactly 1.19.5"). */
  probeProblem(probe: ToolProbe): string | null

  // ── Turn ─────────────────────────────────────────────────────────────────────────
  /** Extra task.json fields for its runner half (cursorArgs, opencodeHostLogin…). Never secrets: those go in turnLogin. */
  taskJson?(ctx: PluginContext, req: TurnRequest): Record<string, unknown>
  /** Error text → a classified failure (auth / rate limit / model / missing CLI) for web/src/lib/failure.ts and logins. */
  classifyFailure?(text: string): FailureKind | null

  // ── Usage ────────────────────────────────────────────────────────────────────────
  /** Normalise turn_end usage into the ledger row (costScope, model label, harness). Default: the host's generic mapping. */
  usageRow?(turnEnd: TurnEndEvent): Partial<UsageRow>

  test(ctx: PluginContext): Promise<TestResult>
}
```

Manager support (`chatAgent.ts`, `orchestrator.ts`, `captains.ts`, `sideThreads.ts`) is **not** part of the plugin interface. Only `claude` and `codex` can be managers, and that code (Codex app-server chat launch, warm Claude processes, recap compaction) stays in core. A harness plugin declares `"manager": false` and the manager pickers keep reading `MANAGER_CLIS`. Rationale: managers act through Box Yard's tools with no shell, and status-only projects (`docs/identities.md`) depend on that guarantee. A third-party harness can't be trusted to keep it, and `cursor-agent` can't switch its built-in tools off (`shared/agentCli.ts:12–14`).

### 3.3 Runner half (inside `box-runner.mjs`)

```js
// plugins/cursor/runner.mjs — loaded on the box with import(); plain ESM, no dependencies.
export const apiVersion = 1
export default {
  id: "cursor",
  /** One CLI run. Resolve (never reject) with the attempt; emit events through host as they happen. */
  async run(host, { turn, task, sessionId, resume, prompt, mcp, workDir }) {
    const child = host.spawn(bin, args, { cwd: workDir, env: host.env({ CURSOR_CONFIG_DIR: host.taskPath("cursor") }) })
    host.lines(child.stdout, (line) => { /* JSON → host.emit({ t: "assistant", text }) / tool / usage / model */ })
    const code = await host.exit(child)
    return { exitCode: code, startedAt, sessionId, result: { result, is_error, duration_ms, usage, model }, usage, errorText }
  },
  /** Error text meaning "the session isn't on this box": the runner retries once with a recap (box-runner.mjs:311). */
  missingSession: /no conversation found/i,
  /** Optional: steer while running (claude stdin, codex turn/steer). Absent = queued for the next turn. */
  steer: undefined,
}
```

`host` is the runner's **host API** (versioned with `RUNNER_VERSION`). It is exactly what `runCursor` and `runOpenCode` already use from the runner's own scope:

| Host member | Today in `box-runner.mjs` |
| --- | --- |
| `emit(event)` | `emit` (`:129`), the event file the server polls |
| `env(extra)` | `turnBaseEnv()` (`:396`) + `signingEnv` (`:539`) |
| `spawn(bin, args, opts)` | `spawn` + `activeChild =` + stop signals (`:160–172`), so Stop works for every harness |
| `lines(stream, fn)` | the NDJSON split each `runX` re-implements |
| `taskPath(rel)` / `workDir` | `taskDir`, `path.join(taskDir, "work")` |
| `mcp` | the Box Yard MCP server command (`process.execPath box-runner.mjs mcp <taskDir>`) and, when `capabilities.connectors`, connector servers |
| `instructions(turn)` | the system prompt, plus `cursorPrompt`-style hash tracking (`noteCursorBrief`) as a generic helper: "deliver the brief only when it changed" |
| `prUrl(command, output)` | `shellPrUrl` / `shellPrEvent` (`:960–974`) |
| `clip`, `redact`, `log` | existing helpers |
| `clock` | `TurnClock` (timing), optional |

**Delivery.** `TaskManager.installRunner` (`server/tasks.ts:993`) already writes `box-runner.mjs` to `<root>/.boxyard/` on every launch through `provider.writeFile` + `mv`. It also writes the turn's harness module as `<root>/.boxyard/harness/<id>-<sha256[0..12]>.mjs` (content-addressed, so tasks on one box with different plugin versions never collide), and `task.json` gets `harness: { id, module, apiVersion }`. Claude and Codex stay **inside** `box-runner.mjs` (core; zero extra upload), so for Cody's daily flow nothing changes on the wire.

**Remote runners.** Nothing is runner-specific here: Upstash, Docker, RunPod, Vast.ai, Daytona and SSH all receive files through `BoxProvider.writeFile`, run `node box-runner.mjs turn`, and are polled for events the same way. The only per-runner difference is install policy: `ensureInstalled` runs only where the runner plugin declares `capabilities.installsTools` (managed sandboxes). On this computer and SSH machines the owner installs the CLI; `probeScript` finds it, and placement waits on a machine whose probe says it's missing (`machineAgent`, `tasks.ts:5178–5192`, generalised).

**The rest of the runner** stays generic: `turn_end` assembly (`:331–358`) reads `costScope`, `model` and the error fallback from the attempt instead of `opencode ?`/`cursor ?` branches; `compact` turns for harnesses with `compaction !== "command"` end as no-ops (`:298–301`); the `spawn_subtasks` schema's `agent` enum (`:2324–2334`) comes from `task.json`'s list of installed harnesses instead of a hard-coded `["claude","codex","cursor","opencode"]`.

### 3.4 What each requirement maps to

| Requirement | Mechanism |
| --- | --- |
| Build the command line and env | runner half `run()` + `host.env()`; server half `turnLogin()` / `taskJson()` |
| Parse the stream into Box Yard events | runner half `run()` emits the common vocabulary (`assistant`, `tool`, `tool_error`, `usage`, `model`, `log`, `pr`); unknown events are ignored by `TaskManager.apply` |
| Report usage and cost | the attempt's `result.usage`, `result.total_cost_usd`, `usage{tokens,window}` + manifest `costScope` (fixes "never sum session running totals" generically: the host only sums when `costScope === "run"`) |
| List models | `models()` → one `ModelCatalog` type for Settings, `RunTargetMenu`, `harnessModelTargets`, `/api/harness/:id/models` (replaces `/api/codex/models`, `/api/cursor/models`, and fills the missing OpenCode list) |
| Resume sessions | `resume` capability + attempt `sessionId` + `missingSession` regex; the runner's existing recap retry |
| Compaction | `compaction` capability; Claude's `/compact` turn stays core |
| Logins | `turnLogin()` for single-credential harnesses; `loginRotation` (agentLogins) stays core for claude/codex. The `CHECK (harness IN ('claude','codex'))` on `agent_logins` / `login_limits` (`server/db.ts:1068, 1088`) stays as is |
| Limits | `limits` capability; the `limits` event carries `harness: <id>`; `LoginLimits` UI keeps rendering claude/codex readings and shows plugin readings generically (window label + percent) |

## 4. The runner plugin interface

### 4.1 Four placement models

The seven runners today fall into four shapes, and most of the per-provider code in `tasks.ts` is the same logic written once per shape-member. The manifest names the shape, and core owns the logic for each shape once:

| `placement` | Box ids | Who creates instances | Members today |
| --- | --- | --- | --- |
| `pool` | provider-chosen (`local-…`, Upstash names) | core: `pickBox` / `create()`, sized, `slotsPerBox` | upstash, local folders (mock) |
| `per-project` | `<prefix><projectId>[-n]` | core picks the id (`gpuBoxIdOn`, `dockerBoxId`); the plugin brings it up in `wake()` (`ensurePod`) | docker, runpod, vast, daytona |
| `per-machine` | `ssh-<machineId>` | the owner adds machines | ssh |
| `host` | `this-computer` | — | local |

Third-party runners will almost all be `per-project` (cloud sandboxes like the GPU clouds) or `pool`. That is why `per-project` is the shape to make fully generic: today `gpuSlot`/`dockerSlot`, `gpuTarget`/`dockerTarget`, `sweepGpuPods`/`sweepDocker`, `gpuPodEvent`/`dockerEvent`, `stopGpuPod`/`stopDockerContainer` (`tasks.ts:4685–5527`) are pairs of near-copies.

### 4.2 Manifest capabilities

```jsonc
"capabilities": {
  "placement": "per-project",
  "boxIdPrefix": "runpod-",          // unique; see §4.8 for the rule
  "environmentType": "runpod",       // defaults to the plugin id; the lineage key in tasks.environment_type
  "category": "gpu",                 // which "Runs on" group: "box" | "gpu" | "container" | "machine" | null (its own)
  "hardware": { "gpu": true, "cpu": false },   // Daytona: both
  "isolated": true,                  // false = the owner's own computer (local, ssh): never install, never snapshot, caffeinate, janitor spares /tmp
  "installsTools": true,             // the server may install harness CLIs here (ensureInstalled)
  "subtasks": "none",                // "same-type" (default) | "none" (RunPod, Vast.ai)  + "subtaskRefusal": "Subtasks are not supported on RunPod GPU boxes."
  "snapshots": false,                // provider.snapshot/deleteSnapshot
  "resize": "none",                  // "in-place" (provider.resize) | "move" (core moves work to a new box) | "none"
  "idle": "stop",                    // "stop" | "destroy" (Vast.ai: never stop) | "none"
  "keepsDisk": true,                 // a stopped instance keeps its workspace (RunPod volume yes; Vast.ai/Daytona no)
  "wakeForPreview": false,           // GPU boxes aren't woken for a preview (tasks.ts:2370)
  "previews": "public-url",          // "public-url" | "localhost" | "none"
  "metering": "hourly",              // "probe" (provider.usage(): Upstash) | "hourly" (instance $/hr per minute) | "none"
  "cloudLimit": true,                // counts toward Settings › Usage › Daily cloud limit
  "slotsSetting": "agentsPerPod",    // which setting caps tasks per instance
  "nouns": { "one": "pod", "many": "pods" },   // GPU_POD_NOUN, BoxActionDialog wording
  "ownCgroup": false, "secretsInMemory": true, "maxUploadBytes": null
}
```

### 4.3 Interface

```ts
export interface RunnerPlugin {
  readonly manifest: RunnerManifest

  /** Today's BoxProvider (server/providers/types.ts), minus the per-harness bins: toolBin(harnessId) replaces them. */
  readonly provider: BoxProvider & { toolBin?(harness: string): string | null }

  /** Why nothing can be placed here right now (no key, Docker stopped, no machine), or null. Replaces setup.runnerProblem's branch. */
  problem(ctx: PluginContext, req: { harness: string; projectId?: string }): Promise<string | null>
  /** Why this harness can't run here (Docker can't use this computer's `cursor-agent login`…), or null. */
  harnessProblem?(harness: string, login: { from: string | null }): string | null

  // ── per-project / per-machine instances (placement !== "pool") ────────────────────
  instances?: {
    /** This install's instances; cached for a few seconds unless fresh (listPods / docker list). */
    list(fresh?: boolean): Promise<Instance[]>
    /** As last listed, no API call (placeExtra, cost, chips). */
    cached(boxId: string): Instance | null
    /** Stop (or destroy, per capabilities.idle) an idle instance. */
    stop(boxId: string): Promise<void>
    /** Cheapest offer a new instance of the project would get under its cap, or null (nextPodPrice). */
    price?(projectId: string, pick: RunnerPick): Promise<{ label: string; usdPerHour: number } | null>
    /** The project's $/hr cap (capOf). */
    capOf?(projectId: string): number
    /** The owner asked to keep it warm until (keepWarmUntil). */
    keepWarmUntil?(boxId: string): number | null
  }
  /** Shown on a task's placement and header: "H100 80GB · pod abc123" (store.placeExtra, PlacementChip). */
  placeExtra?(boxId: string): Record<string, string> | null
  /** Lines for the agent's system prompt about where it runs (boxPromptInfo, prompts.ts boxLines). */
  promptInfo?(boxId: string, projectId: string): string[]
  /** Parse this runner's own `runs_on` suffix ("h100", "large"): `@runpod:h100`, `@daytona:large`. */
  parsePick?(suffix: string): RunnerPick | string  // string = error text

  // ── shared with every kind (§2.7) ──────────────────────────────────────────────────
  test(ctx: PluginContext): Promise<TestResult>
  options?(name: string, ctx: PluginContext): Promise<Option[]>
  status?(ctx: PluginContext): Promise<StatusModel>
  action?(id: string, rowId: string, ctx: PluginContext): Promise<void>
}

interface Instance { boxId: string; id: string; state: "starting" | "running" | "stopped" | "gone" | "error";
                     usdPerHour?: number; startedAt?: string | null; hardware?: { gpu?: string; vcpus?: number; memoryGb?: number; diskGb?: number } }
```

`Instance` is today's `GpuPod` (`tasks.ts:378–390`) with Docker's `DockerContainerState` folded in.

### 4.4 Who owns what

| Responsibility | Core (TaskManager) | Plugin |
| --- | --- | --- |
| Create a box | `pool`: calls `provider.create`; `per-project`: picks the id and calls `wake` | API calls, bootstrap scripts (`runpod/*.sh`, `vast/*.sh`, `daytona/init.sh`, `docker/Dockerfile` move into the plugin) |
| Delete / resize | decides, calls `destroy` / `resize`, falls back to "move" | API calls |
| Exec, files, upload | `putFile` splitting by `maxUploadBytes` (`server/upload.ts`) | `exec`, `execStream`, `hold`, `readFile`, `writeFile`, `uploadFile` |
| Events polling | `EventReader` via `exec`/`readFile`, or Redis; unchanged | nothing new |
| Preview URLs | when to wake (`wakeForPreview`), `previewWatch` | `publicUrl(boxId, port)` |
| Idle cleanup | the decision: no running turn, no keep-warm, idle ≥ the plugin's `idleMinutes` setting, plus the heartbeat (`exec("true")`) the pod watchdogs read | `instances.stop` (stop or destroy per `capabilities.idle`) |
| Box history | records every action core takes (create, delete, resize, snapshot, lost, cleanup) | records only what *it* observes on its own: `ctx.recordBoxEvent` (§4.5) |
| Cost | the ledger, caps (`gpuCapBlock`), Daily cloud limit, per-minute metering loop | `instances.cached().usdPerHour` or `provider.usage()` |
| Lineage | all of it (§4.6) | declares `environmentType`, `subtasks` |
| Credentials to the box | per-turn files in `secretsDir` | where `secretsDir` is |

### 4.5 Box history from plugins

`recordBoxEvent` must keep the box history log gap-free (AGENTS.md). Today three callback shapes feed it from providers: `machineEvent` (`tasks.ts:5235`), `dockerEvent` (`:5286`), `gpuPodEvent` (`:5416`). They collapse into one:

```ts
ctx.recordBoxEvent({ boxId: "runpod-prj_ab12", type: "started" | "stopped" | "lost" | "created" | "deleted" | "cost",
                     reason: "pod came up for task_x", detail?: { usdPerHour, gpu } })
```

The host checks that `boxId` carries the plugin's own prefix, sets `actor: "plugin:<id>"` unless the call happens inside a core action (then it inherits that actor and reason), and refuses an event without a reason. Core keeps recording around its own calls, so a plugin that records nothing still leaves no gaps for anything core did.

### 4.6 The environment-type lineage rule

Cody's rule ("the server enforces the original environment type for all descendants… agent requests can't override; RunPod and Vast.ai reject all new subtasks") stays **entirely in core**. Plugins only *declare*:

- `environmentType` (defaults to the plugin id): the value written once to `tasks.environment_type`.
- `subtasks: "none"` + `subtaskRefusal`: replaces `subtaskProviderProblem` (`taskEnvironment.ts:14–16`); the runner prompt line (`box-runner.mjs:2303`) comes from it.
- `category`: replaces `environmentRunner`/`environmentGpu` (`:12–13`).
- `boxIdPrefix`: replaces the hard-coded regex at `:65`.

`TaskEnvironment.physical(boxId)` keeps using the server's own routing (`providerOf(...).name`), now the plugin's `environmentType`, cross-checked against `boxes.provider`. A plugin can't opt out, can't change a persisted type, and can't route a descendant elsewhere: `pickBox` and the per-project placer filter by type before any plugin code runs. A lineage whose type's plugin is **disabled or uninstalled** waits (*"Its environment, RunPod, isn't enabled: enable the RunPod plugin in Settings › Plugins"*); it never falls back to another runner, which is today's "unavailable type waits" rule.

**Database:** the `CHECK (environment_type IN (…7 values…))` (`db.ts:1278`) and `schedules.runs_on` CHECK (`:972`) must accept plugin ids. SQLite can't alter a CHECK, so one append-only migration rebuilds `tasks` and `schedules` with `CHECK (environment_type GLOB '[a-z]*' AND length(environment_type) <= 32)` and re-creates the `tasks_environment_immutable` trigger and every index. The repo has done such rebuilds before (`schedules_new`, `claude_usage_new` in `db.ts:148, 368`). This is the riskiest single migration in the plan (see §6.5).

### 4.7 "Runs on" vocabulary

Today `runs_on`/`projects.runner` hold a category (`box | local | gpu | docker | ssh`) and GPU projects add `gpu_provider`. Proposal:

- `runs_on` holds a **runner id**: core `box` (Upstash), `local`, `ssh`; plugin ids `docker`, `runpod`, `vast`, `daytona`, or any third-party id.
- `gpu` stays as a **category alias**: "the default GPU cloud" (`Settings.gpuProvider`), and `@gpu:daytona:h100` keeps parsing as `@daytona:h100`. Nothing that saved `gpu` needs rewriting; `resolveRunsOn` (`shared/machines.ts:173–225`) resolves it at use, as today.
- Each runner's suffix syntax (`:<size>`, `:<gpu>`) is parsed by its `parsePick`.

Keeping today's ids as plugin ids (`docker`, `runpod`, `vast`, `daytona`) and today's prefixes (`docker-`, `runpod-`, `vastai-`, `daytona-`) is deliberate: **no row in `tasks`, `boxes`, `box_history`, `box_usage_intervals` or `projects` needs rewriting.**

### 4.8 Box-id prefixes

Prefixes must never look like an Upstash box name (adjective-animal, the reason Vast's is `vastai-`, `shared/gpu.ts:15–19`) or like `local-` / `this-computer`. First-party plugins keep theirs. Third-party plugins get `x-<pluginId>-` assigned by the registry (`x-` is no adjective), so a third party can't claim a prefix that routes someone else's boxes.

### 4.9 How today's runners map

| Runner | placement | category | subtasks | snapshots | resize | idle | metering | becomes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| this computer | host | — | same-type | no | none | none | none | core |
| Upstash | pool | box | same-type | yes | move | (Upstash pauses) | probe | core |
| SSH machines | per-machine | machine | same-type | no | none | none | none | core |
| Docker | per-project | container | same-type | no | none | stop | none | plugin |
| RunPod | per-project | gpu | **none** | no | none | stop (keeps volume) | hourly | plugin |
| Vast.ai | per-project | gpu | **none** | no | none | **destroy** | hourly | plugin |
| Daytona | per-project | gpu (+cpu) | same-type | no | none | stop | hourly | plugin |

## 5. Onboarding and Settings

### 5.1 Onboarding wizard (`SetupCard`, `web/src/components/Setup.tsx:703–801`)

Today: *Where agents run* (cards for `local`, `box`, `docker`) → *This computer* or *Upstash key* → *Claude* → *Codex* (only if the Coordinator runs on Codex) → *GitHub token* → *Your name*. Proposed, same length for the common path:

```
Set up Box Yard
 1  Where agents run          [ This computer ✓ ]  [ Upstash boxes ]  [ SSH machines ]
                              ▸ More places to run (plugins)
                                 ┌────────────────────────────────────────────────────────────┐
                                 │ Docker        Containers on this computer      [ Add ]      │
                                 │ RunPod        GPU pods, per project             [ Add ]      │
                                 │ Vast.ai       GPU marketplace                   [ Add ]      │
                                 │ Daytona       Cloud sandboxes, CPU or GPU       [ Add ]      │
                                 └────────────────────────────────────────────────────────────┘
 2  This computer / Upstash key   (as today, for the chosen core runner)
 2b RunPod                     ← appears only after [ Add ]: its credential fields, the
                                 settings it marks "onboarding": true, and [ Test ]
 3  Claude                     (as today)
 4  Other agents   (optional)  [ Codex ]  ▸ More agents (plugins): [ Cursor  Add ]  [ OpenCode  Add ]
                                 Codex stays a core card; Cursor/OpenCode appear once added
 5  GitHub token   (recommended)
 6  Your name      (optional)
```

- **Add** on a bundled plugin enables it instantly (no download) and inserts its step with its credential fields (`CredentialField`, generalised to a plugin credential), its `onboarding` settings, and a Test button calling `POST /api/plugins/:id/test`.
- Choosing a plugin as **the** default runner (`Make default`) works as picking `docker` does today (`PUT /api/setup/runner`).
- Readiness (`Setup.status()`, `server/setup.ts:243–301`) gains one generic rule: an *added* plugin step is done when its required credentials are set and its last test passed; it never blocks "ready" unless it's the default runner.
- *Skip for now* and the `SetupReminder` keep working as today.
- Third-party plugins don't appear in onboarding: it's a first-run screen, and installing outside code needs the explicit opt-in in Settings.

### 5.2 Settings

New section **Plugins** (group *Integrations*, next to Connectors), plus generated pages where each kind lives:

```
Settings › Plugins
  Installed
   ┌───────────────────────────────────────────────────────────────────────────────┐
   │ ▣ RunPod GPU        runner · bundled · 1.0.0         Ready ●       [ Open › ]  │
   │ ▣ Cursor            harness · bundled · 1.0.0        Needs setup ● [ Open › ]  │
   └───────────────────────────────────────────────────────────────────────────────┘
  Available from Box Yard
   │ Docker · Vast.ai · Daytona · OpenCode                                 [ Add ] │
  Plugins from outside Box Yard                  [ off ]  (owner toggle + warning)
   │ npm package / folder / git URL @ commit            [ Install… ] (consent dialog)
```

Each plugin's page (generated, §2.7):

```
RunPod GPU                                    bundled · 1.0.0 · [Enabled ⏻]  [Uninstall]
 Credentials     RunPod API key   ••••••••••• (saved)  [Replace] [Remove] [Test]
 Pods            Stop a pod after [15] min idle · Max $/hr per project [2.00] · Cloud (Secure|Community)
 GPU types       [H100 80GB $2.69/hr ×] [A100 80GB $1.64/hr ×]  [+]      ← options: "gpuTypes"
 Status          Pods: acme/api · pod 1 · H100 · $2.69/hr · running 14 min  [Keep warm 1 h] [Delete]
 How it works ▸  (docs.md)
                                                                  [ Cancel ]  [ Save ]
```

Where things appear:

| Surface | Today | With plugins |
| --- | --- | --- |
| Settings nav › Box providers | fixed `local, upstash, docker, daytona, machines, runpod, vast` (`settingsNav.ts:47–118`) | core `local, upstash, machines` + one generated page per **enabled** runner plugin; *GPU clouds* group from `hardware.gpu` |
| Settings › Tasks and sub-tasks › Agent | `AGENT_CLIS` | core + enabled harness plugins; the model row comes from the plugin's `models()` catalog through one generic `HarnessModelSelect` (replaces `CursorModelSelect`, `OpenCodeModelInput`) |
| Settings › Credentials | 11 keys incl. Cursor, OpenCode, RunPod, Vast, Daytona (`CREDENTIAL_HARNESSES`, `Setup.tsx:879`) | core keys only (Upstash, Claude, Codex, GitHub); a short "Plugin keys" list links to each plugin page |
| Project settings › Runs on, GPU/Docker blocks (`ProjectView.tsx:54–530, 1010–1383`) | bespoke per provider | the runner list from the registry; each plugin's `projectScoped` fields rendered by the same form |
| `@` run-target menu, composer tags (`shared/runTargets.ts:117–215`) | hard-coded rows | rows from enabled runners (+ `parsePick` suffixes) and enabled harnesses |
| MCP tool enums and text (`mcp.ts:202–213`, `box-runner.mjs:2324`) | hard-coded `AGENT_CLIS` and `runs_on` regex | built per request from enabled plugins; a disabled plugin is simply absent |
| Coordinator `get/update_settings` groups (`settingsTools.ts:20`) | runpod, vast, daytona, docker | one group per enabled plugin (`plugin:<id>`), validated by its schema; credentials stay read-only "set/not set"; install/enable never available to a model |
| Usage, CloudMeter, Boxes page | per-provider rows | per enabled runner with `metering !== "none"`, plus any with history in the period |

Settings stay drafts until Save (Cody's rule), secrets use `<SecretInput>`, dropdowns `<Select>`, loading `<Loading kind="field">`, and the Plugins section loads through `lazyPart` like the rest of Settings.

## 6. Migration plan

### 6.1 What becomes a plugin

| Today | Usage (Cody's audit) | Code that moves (lines) | Decision |
| --- | --- | --- | --- |
| Claude Code | daily | — | **core** built-in |
| Codex | daily | — | **core** built-in (manager harness, login rotation) |
| Cursor | 32 tasks, Nov 6–10 | `server/cursor.ts` 210, runner 372, `CursorModelSelect` 79, `fake-cursor.mjs` 300, docs 98 | **plugin** `cursor` (bundled) |
| OpenCode | 0 tasks | `server/opencode.ts` 40, runner 147, `OpenCodeModelInput` 9, `fake-opencode.mjs` 106, docs 77 | **plugin** `opencode` (bundled) |
| This computer | daily | — | **core** |
| Upstash | daily | — | **core** |
| SSH machines | used | — | **core** |
| Docker | 15 tasks, Nov 6–7 | server 1,314, `docker/` 51, `DockerSettings` 281, docs 111 | **plugin** `docker` (bundled) |
| RunPod | 2 tasks, Oct 25 | server 1,527, `runpod/` 130, `RunPodSettings` 345, smoke 108, docs 87 | **plugin** `runpod` (bundled) |
| Vast.ai | 0 tasks | server 1,133, `vast/` 49, `VastSettings` 286, docs 79 | **plugin** `vast` (bundled) |
| Daytona | 1 task, Nov 5 | server 1,319, `daytona/` 20, `DaytonaSettings` 387, docs 155 | **plugin** `daytona` (bundled) |
| shared GPU code | — | `shared/gpu.ts`, `gpuCatalog.ts`, `providers/sshBox.ts` 215; `GpuTypePicker`, `GpuDefault` 87 | a small `gpu-common` helper inside `plugins/` (RunPod and Vast both extend `SshBoxProvider`) |

### 6.2 How existing installs carry over

The plugin ids equal today's identifiers (`cursor`, `opencode` as `agent_cli`; `docker`, `runpod`, `vast`, `daytona` as `environment_type`, runner and GPU-provider values; same box-id prefixes). So **no task, box, history or usage row is rewritten.**

One append-only migration plus a first-boot step:

1. **Auto-enable** each first-party plugin on upgrade if *any* of these holds, else leave it "available" (not installed):
   - its credential is set (saved in kv `credentials` or via its env var: `CURSOR_API_KEY`, `OPENCODE_AUTH_CONTENT`, `RUNPOD_API_KEY`, `VAST_API_KEY`, `DAYTONA_API_KEY`), or for Docker a non-empty kv `docker` / a built image;
   - a project's `runner`/`gpu_provider`/`agent_cli`, Settings' `agentCli`/`gpuProvider`/`setup_runner_provider`, or a schedule names it;
   - a non-done task has it as `agent_cli` or `environment_type`;
   - a live box has its prefix.
   Fresh installs start with none of the six enabled.
2. **Settings:** copy kv `runpod`, `vast`, `daytona`, `docker`, `*_keep_warm` into `plugin:<id>` (copy, not move: a downgrade still finds the old keys for one release). Global `agentCursorModel` / `agentOpencodeModel` become the plugin's `defaultModel` setting; `settings` keeps the old fields for one release.
3. **Secrets:** copy `cursorApiKey`, `opencodeAuthJson`, `runpodApiKey`, `vastApiKey`, `daytonaApiKey` from the plaintext kv `credentials` into `plugin_secrets` (encrypted with `SecretBox`), then blank them in kv `credentials` once the plugin has read them back successfully. Env vars keep winning, unchanged.
4. **Project columns** (`gpu_types_json`, `gpu_max_hourly_usd`, `gpu_cloud`, `gpu_min_ram_gb`, `gpu_min_vcpus`, `docker_image`, `docker_dockerfile`, …): left in place and read by the first-party plugins as their project settings, so nothing moves; new third-party project settings go to `projects.plugin_settings` JSON.
5. **Done tasks** on a not-installed plugin still render: labels fall back to a static name table ("Cursor (not installed)"), and usage history keeps its provider column.

### 6.3 Phases

Each phase is shippable on its own, behind the merge gate (`npm run typecheck` + `npm run build`), verified in mock mode with the fake CLIs and folder providers, with temporary tests deleted before commit (AGENTS.md).

| Phase | What | Lines (rough) | Visible change |
| --- | --- | --- | --- |
| **0. Registry** | `server/plugins/{registry,manifest,context}.ts`, `shared/plugins.ts`, `plugins` + `plugin_secrets` tables; manifests for all 11 built-ins; replace enumerations of `AGENT_CLIS`, `GPU_PROVIDERS`, `ENVIRONMENT_TYPES`, `CREDENTIAL_KEYS`, `SETUP_RUNNERS` with registry reads | +900 / −150 | none |
| **1. Harness seam (pilot)** | runner host API + module loading in `box-runner.mjs`; `HarnessPlugin` server half; move Cursor and OpenCode into `plugins/cursor`, `plugins/opencode`; capability reads replace the ~40 harness branches in `tasks.ts`, `mcp.ts`, `setup.ts`, `turnCredentials.ts`, `runTargets`; `/api/harness/:id/models` | moves ~770 runner+server, +500 host/interface, −400 branches | Cursor/OpenCode still on for everyone (all enabled) |
| **2. Runner seam** | `RunnerPlugin` wrapping `BoxProvider` + the per-project interfaces; registry-driven `LocalRunnerRouter.of`; one generic per-project placer/sweeper/event path replacing the GPU and Docker pairs in `tasks.ts:4685–5551`; generic `TaskEnvironment`; the `CHECK` rebuild migration; ledger by registry; move Docker, RunPod, Vast.ai, Daytona into `plugins/` | moves ~5,500, −900 to −1,300 in `tasks.ts`/`app.ts`/`store.ts`/`mcp.ts`, +700 generic | none |
| **3. UI** | schema form renderer, status/actions, Plugins section, generated provider pages and project blocks, onboarding *Add* flow, generic `HarnessModelSelect`; delete the four provider panels, the GPU/Docker blocks in `ProjectView`, `CursorModelSelect`, `OpenCodeModelInput` | +900 / −2,000 | the new Settings › Plugins and onboarding |
| **4. Opt-in** | ship the carry-over migration (§6.2); hide not-installed plugins everywhere; third-party loading (folder, npm, git) behind the owner toggle; `@box-yard/plugin-api` types package; docs `docs/plugins.md` + a sample plugin | +700 / −100 | the six become "Add" items; fresh installs show only core |
| **5. Optional** | publish first-party plugins as npm packages and drop them from the main tarball | 0 net | smaller install |

Net: about **−2,500 lines of special-case code** in core and ~7,000 lines relocated into `plugins/`, for ~3,700 new lines of registry, interfaces, host API and generic UI. `server/tasks.ts` should shrink by roughly 1,000–1,500 lines.

**Order rationale.** Harness first: it's small (two plugins, ~770 lines), its seam (`runAgent`) is already clean, and it proves the registry, manifest, secrets, settings page and onboarding step on low-risk code Cody doesn't use. Runner second: higher payoff but it touches placement and lineage, which Cody guards closely.

### 6.4 Diagrams

```mermaid
flowchart LR
  subgraph Sources
    B[built-in<br/>claude · codex · local · upstash · ssh]
    P[bundled plugins/<br/>cursor · opencode · docker · runpod · vast · daytona]
    T[third party<br/>folder · npm · git@sha]
  end
  B --> R
  P -- Add --> R
  T -- owner opt-in + consent --> R
  R[(PluginRegistry<br/>plugins table)]
  R --> H[Harness registry<br/>models · pinProblem · turnLogin · ensureInstalled]
  R --> N[Runner registry<br/>prefix router · environment types · placement shapes]
  R -. later .-> S[scheduler]
  R -. later .-> C[connector presets]
  R --> UI[Settings › Plugins<br/>schema forms · status · actions]
  R --> OB[Onboarding: Add · credentials · Test]
  R --> SEC[(plugin_secrets<br/>SecretBox)]
  subgraph Core[TaskManager core]
    PL[placement · slots · lineage · box history · cost ledger · idle decisions]
  end
  H --> PL
  N --> PL
  PL -- writeFile box-runner.mjs + harness module (content-hashed) + task.json --> BOX
  subgraph BOX[Box: upstash · docker · pod · ssh · this computer]
    BR[box-runner.mjs<br/>host API] --> HM[harness module<br/>run → events]
    HM --> EV[(events.jsonl / Redis)]
  end
  EV -- polled via exec/readFile --> PL
```

```mermaid
sequenceDiagram
  participant O as Owner (Settings/onboarding)
  participant S as Server registry
  participant P as Plugin
  O->>S: Add "runpod"
  S->>S: validate manifest, apiVersion, (consent for third party)
  S->>P: factory(ctx) → RunnerPlugin
  S-->>O: page: credentials + schema + status
  O->>S: Save key + settings (draft → Save)
  S->>S: plugin_secrets (SecretBox), kv plugin:runpod
  O->>S: Test
  S->>P: test(ctx)
  P-->>S: {ok, message, ms}
  S-->>O: Ready → appears in Runs on, @ menu, MCP enums
```

### 6.5 Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| **Placement/lineage regressions** in the `tasks.ts` refactor | 10k-line file; ~350 GPU, ~190 Docker, ~210 machine lines; Cody's lineage rule is strict and server-enforced | phase 2 first wraps the existing code behind the interface with no behaviour change, then merges the GPU/Docker pairs; verify each runner in mock mode (folder providers simulate every type), including sub-task refusal on RunPod/Vast and "waits, never falls back" |
| **`CHECK` rebuild of `tasks`** | big table, trigger + indexes must be re-created exactly; migrations are append-only | one migration, modelled on `schedules_new`/`claude_usage_new`; test it on a copy of a real `box-yard.sqlite`; keep it in its own PR |
| **Money leaks** | disabling/uninstalling a GPU plugin while pods run | disable never stops idle sweeps; uninstall is refused while live boxes exist (or deletes them, recorded in box history) |
| **Trust** | third-party code in-process sees every key and box | off by default, owner-only, consent screen, `--ignore-scripts`, integrity pins, no auto-update; process isolation reserved in the manifest |
| **No committed tests** | a cross-cutting refactor without a suite | per-phase throwaway tests (`npx vitest run`, deleted before commit), the fake CLIs, mock-mode runs, typecheck as the main guard; keep phases small |
| **Frozen API too early** | the internals still move fast | bundled plugins only until phase 4; third-party API marked `apiVersion: 1` *experimental* for a few releases |
| **Runner/host version skew** | a harness module built for host API 2 on a box with an old runner | the server writes `box-runner.mjs` every launch, so runner and module always come from the same server; the module declares its host range anyway |
| **Generated UI loses polish** | RunPod image build progress, volumes list, Docker build log | `status` + `actions` + `ctx.emit` (SSE progress) cover them; core providers keep bespoke React |
| **Dynamic MCP schemas** | the Coordinator's tool list changes when a plugin is enabled | enums are built per request already; one notice when the set changes |

### 6.6 Open questions for Cody

1. **Bundled or separate packages?** Recommendation: first-party plugins stay **in this repo and package**, opt-in ("Add"), with no download. Separate npm packages later, if ever.
2. **Third-party plugins at all, and in-process?** Recommendation: yes, but phase 4, owner-only opt-in, in-process with an explicit trust warning. The alternative is bundled-only until someone asks.
3. **Your own install on upgrade:** the auto-enable rule (§6.2) would enable Docker/Cursor on your install if their keys or settings are still saved. Do you want a clean start (all six disabled, keys kept) instead?
4. **Codex stays core?** Recommendation: yes (daily use, manager harness, login rotation).
5. **Runs-on vocabulary:** move to per-runner ids (`runpod`, `daytona`…) with `gpu` kept as an alias (recommended), or keep the `gpu` category + `gpu_provider` forever?
6. **One metering model:** count RunPod and Vast.ai pods toward the Daily cloud limit like Daytona (live $/hr metering), or keep today's split?
7. **Uninstall with live boxes:** refuse until they're gone (recommended), or offer "delete them and uninstall"?
8. **Harness plugins as managers:** keep the Coordinator/Captains on Claude or Codex only (recommended)?
9. **Phase order:** harness seam first as the pilot (recommended), or runner first because it removes more code?
