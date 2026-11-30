import { CODEX_LATEST_MODEL, CODEX_MODELS, codexPickerModels, isClaudeModel } from "../../../shared/agentCli"
import { EFFORT_LABEL } from "../../../shared/models"
import { useCodexModels } from "../lib/queries"
import { Select } from "./ui"

const CODEX_LATEST_LABEL = CODEX_MODELS.find((m) => m.id === CODEX_LATEST_MODEL)?.label ?? CODEX_LATEST_MODEL

/** The server's installed Codex catalog with Latest in front, retaining the saved choice even if it isn't listed. */
export function CodexModelSelect({ id, value, onChange, testId, defaultLabel }: { id: string; value: string; onChange: (v: string) => void; testId: string; defaultLabel?: string }) {
  const catalog = useCodexModels()
  const models = codexPickerModels(catalog.data?.models ?? CODEX_MODELS)
  const cliDefault = models.find((m) => m.isDefault)
  const picked = value ? models.find((m) => m.id === value) : cliDefault
  const unlisted = value !== "" && !picked
  const describedBy = [unlisted ? `${id}-warning` : null, defaultLabel ? null : `${id}-help`].filter(Boolean).join(" ") || undefined
  return <div className="min-w-0 space-y-1.5">
    <Select id={id} className="w-full" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} aria-describedby={describedBy}>
      <option value="">{defaultLabel ?? (cliDefault ? `Codex CLI default (${cliDefault.label})` : "Codex CLI default")}</option>
      {unlisted && <option value={value}>{value} (saved, unverified)</option>}
      {models.map((m) => <option key={m.id} value={m.id}>{m.label} · {m.id}</option>)}
    </Select>
    {!defaultLabel && picked?.defaultEffort && <p className="text-xs text-zinc-400">Codex recommends {EFFORT_LABEL[picked.defaultEffort]} effort for this model.</p>}
    {!defaultLabel && (catalog.data?.source === "fallback" || catalog.isError) && <p className="text-xs text-zinc-400">Couldn’t read the installed Codex catalog. Showing the built-in list.</p>}
    {unlisted && <p id={`${id}-warning`} role="status" className="text-xs leading-relaxed text-amber-300">
      {isClaudeModel(value) ? "This saved Claude model cannot run on Codex. Select a Codex model to replace it." : "This saved model is outside the verified Codex catalog. It is kept until you choose a replacement; check availability with your Codex account."}
    </p>}
    {!defaultLabel && <p id={`${id}-help`} className="text-xs text-zinc-500">
      Latest always launches {CODEX_LATEST_LABEL} (from the Codex CLI 0.171 catalog), so an older CLI may not have it. Codex CLI default uses whatever model your installed CLI picks.
    </p>}
  </div>
}
