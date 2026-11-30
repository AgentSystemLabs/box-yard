// An app-server that speaks only model discovery, never talks to a network and enforces the handshake.
import { createInterface } from "node:readline"
import assert from "node:assert/strict"

assert.deepEqual(process.argv.slice(2), ["app-server", "--listen", "stdio://"])
let stage = 0
const reply = (id, result) => console.log(JSON.stringify({ id, result }))
const row = (model, extra = {}) => ({
  id: `row:${model}`,
  model,
  displayName: `Model ${model}`,
  supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "max" }, { reasoningEffort: "max" }],
  defaultReasoningEffort: "medium",
  ...extra,
})

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (stage === 0) {
    assert.equal(m.method, "initialize")
    reply(m.id, { userAgent: "catalog-test" })
  } else if (stage === 1) {
    assert.equal(m.method, "initialized")
    assert.equal(m.id, undefined)
  } else {
    assert.equal(m.method, "model/list")
    assert.equal(m.params.includeHidden, false)
    if (stage === 2) {
      assert.equal(m.params.cursor, undefined)
      reply(m.id, { data: [row("gpt-6.2-sol", { isDefault: true }), row("hidden", { hidden: true })], nextCursor: "next" })
    } else {
      assert.equal(m.params.cursor, "next")
      reply(m.id, { data: [row("gpt-6.2-astra"), row("gpt-6.2-sol"), row("not a model")], nextCursor: null })
    }
  }
  stage++
}
