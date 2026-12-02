import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"
import { CODEX_MODEL_RETRY_MS, CODEX_MODEL_TTL_MS, CodexModels, probeCodexModels } from "../server/codexModels.js"
import { resolveHarnessPick } from "../server/runTargets.js"
import { CODEX_MODELS, codexModel, type CodexModel } from "../shared/agentCli.js"
import { harnessDefaults } from "../shared/harnessDefaults.js"

const command = `${process.execPath} ${fileURLToPath(new URL("./fixtures/codex-model-catalog.mjs", import.meta.url))}`
const live: CodexModel[] = [
  { id: "gpt-6.2-sol", label: "Model gpt-6.2-sol", efforts: ["medium", "max"], defaultEffort: "medium", isDefault: true },
  { id: "gpt-6.2-astra", label: "Model gpt-6.2-astra", efforts: ["medium", "max"], defaultEffort: "medium", isDefault: false },
]

describe("Codex model discovery", () => {
  it("asks the installed CLI over stdio, follows pagination, and keeps the exact usable model IDs and efforts", async () => {
    expect(await probeCodexModels(command)).toEqual(live)
  })

  it("falls back if the process does not respond", async () => {
    const bin = `${process.execPath} -e setInterval(()=>{},9999)`
    const catalog = new CodexModels({ bin, probe: (cmd) => probeCodexModels(cmd, 30) })
    await expect(catalog.get()).resolves.toMatchObject({ source: "fallback", models: CODEX_MODELS })
  })

  it("deduplicates concurrent probes, reuses results until expiry, and retries failures sooner", async () => {
    let now = 123
    const probe = vi.fn().mockResolvedValueOnce(live).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(live)
    const catalog = new CodexModels({ bin: "unused", probe, now: () => now })
    expect(catalog.peek().source).toBe("fallback")
    const answer = await Promise.all([catalog.get(), catalog.get()])
    expect(answer[0]).toEqual({ source: "cli", models: live, fetchedAt: 123 })
    expect(answer[1]).toBe(answer[0])
    now += CODEX_MODEL_TTL_MS - 1
    expect(await catalog.get()).toBe(answer[0])
    expect(probe).toHaveBeenCalledTimes(1)
    now++
    const fallback = await catalog.get()
    expect(fallback).toEqual({ source: "fallback", models: CODEX_MODELS, fetchedAt: null })
    now += CODEX_MODEL_RETRY_MS - 1
    expect(await catalog.get()).toBe(fallback)
    expect(probe).toHaveBeenCalledTimes(2)
    now++
    expect(await catalog.get()).toMatchObject({ source: "cli", models: live })
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it("makes explicit latest Sol requests follow numeric catalog versions, without changing exact IDs", () => {
    const models = [...live, { id: "gpt-6.10-sol", label: "Model", efforts: [] }]
    expect(codexModel("sol", "gpt-6.1-sol", models)).toBe("gpt-6.10-sol")
    expect(codexModel("gpt-6.1-sol", "gpt-6.2-astra", models)).toBe("gpt-6.1-sol")
    expect(codexModel("sol", "", live.slice(1))).toBeNull()
    // A stored latest is Box Yard's constant, not the newest Sol in the list.
    expect(codexModel("latest", "gpt-6.1-sol", models)).toBe("gpt-6.2-sol")
    expect(codexModel(null, "latest", live.slice(1))).toBe("gpt-6.2-sol")
  })

  it("validates sent harness picks against the live IDs and efforts, plus the saved model", async () => {
    const resolve = (token: string) => resolveHarnessPick({
      runnerProblem: async () => null,
      machines: () => ({ machines: [], settings: { localLabel: null, machines: [] } }),
      harnessModels: async () => ({ defaults: harnessDefaults({ agentCodexModel: "gpt-pinned", agentCodexEffort: "high" }), codex: live, cursor: [] }),
    }, token, null, null)
    await expect(resolve("codex")).resolves.toMatchObject({ value: "codex", token: "codex" })
    await expect(resolve("codex:gpt-6.2-astra:max")).resolves.toMatchObject({ model: "gpt-6.2-astra", effort: "max" })
    await expect(resolve("codex:gpt-pinned")).resolves.toMatchObject({ model: "gpt-pinned" })
    await expect(resolve("codex:latest:max")).resolves.toMatchObject({ model: "latest", effort: "max" })
    await expect(resolve("codex:gpt-6.2-astra:ultra")).rejects.toThrow("isn't a model and effort")
    await expect(resolve("codex:gpt-6-luna")).rejects.toThrow("isn't a model and effort")
  })
})
