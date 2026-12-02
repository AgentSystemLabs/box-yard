# Codex model catalog

Box Yard asks the Codex CLI installed on its server for picker-visible models and their reasoning options over the [app-server `model/list` method](https://learn.chatgpt.com/docs/app-server#list-models-modellist). It uses the CLI's default provider and login and doesn't start a conversation or a turn. The CLI may itself use a bundled or cached catalog. A task on a different runner or account can have different availability.

The web app and task routing share this list. Box Yard caches a successful discovery for an hour. If discovery fails it uses its built-in snapshot (below) and retries on demand after a minute. Hidden models are not offered. A saved model that isn't listed is kept, and a saved effort that isn't supported remains visible with a warning. Neither is silently rewritten.

## Latest

Every Codex picker (Settings, New task and the composer's `!codex` list) offers **Latest** first, above whichever list it shows, live or the snapshot. `latest` is a Box Yard setting, not a CLI ID. Saving it stores the string `latest`, in Settings or on the task, and `codexModel` resolves it to `gpt-6.2-sol` when a turn launches. That target is a constant, not a catalog lookup: GPT-6.2 Sol was priority 1 and the CLI's default in the codex-cli 0.171.0 cache, so a CLI older than 0.171 may not have it. **Codex CLI default** is different: it sends no model, so the installed CLI picks. A saved concrete ID, including `gpt-6.1-sol`, stays pinned, and GPT-6.2 Astra stays an explicit pick.

## Box agent defaults and routing

**Settings › Tasks and sub-tasks › Codex default model** and **Codex default effort** are editable even when the default harness is not Codex. Box Yard's built-in defaults are still `gpt-6.1-sol` and `xhigh`. Selecting **Codex CLI default** leaves the model to Codex, while Box Yard still sends the configured effort. The picker shows Codex's recommended effort separately when the CLI supplies one. Claude's settings are independent.

In a Coordinator or Captain chat, “use Codex” and “use Sol” without a version or an effort mean to choose the Codex harness and leave its model and effort unpinned. The normal routing precedence applies. An explicit “latest Sol” request resolves the task's `sol` shorthand at launch to the newest versioned Sol ID in the catalog Box Yard has. A concrete model ID stays pinned. An exact effort, a project routing override, and the **Let the Coordinator decide** mode continue to work as before.

## Verified on 2026-11-29

`codex-cli 0.167.1` returned these entries from `model/list` with `includeHidden: false`. It marked GPT-6.2 Sol as the recommended default model.

| CLI model ID | Supported efforts | Recommended effort |
| --- | --- | --- |
| `gpt-6.2-sol` | low, medium, high, xhigh, max, ultra | low |
| `gpt-6.2-astra` | low, medium, high, xhigh, max, ultra | low |
| `gpt-6.1-terra` | low, medium, high, xhigh, max, ultra | low |
| `gpt-6.1-sol` | low, medium, high, xhigh, max, ultra | low |
| `gpt-6-astra` | low, medium, high, xhigh, max, ultra | medium |
| `gpt-6-sol` | low, medium, high, xhigh, max, ultra | medium |
| `gpt-6-luna` | low, medium, high, xhigh, max | medium |
| `gpt-5.6-sol` | low, medium, high, xhigh, max, ultra | low |
| `gpt-5.6-terra` | low, medium, high, xhigh, max, ultra | medium |
| `gpt-5.6-luna` | low, medium, high, xhigh, max | medium |

These are Codex CLI values, not a guarantee of OpenAI API availability. Ultra is a Codex mode, not a public API reasoning effort.

## Built-in snapshot

When discovery fails, Box Yard offers the same IDs, efforts and order as the table above, without recommended efforts. They were read on 2026-11-23 from a `~/.codex/models_cache.json` that reports `client_version: 0.171.0` and `fetched_at` 2026-11-23T17:39:42Z. Only model metadata was read. Hidden entries `gpt-reserve` and `codex-auto-review` are excluded.
