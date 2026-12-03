import { describe, expect, it } from "vitest"
import { linesOfDiff, moduleNames, namedAfter, routePattern, routesTouched, selectRelated, type SelectInput } from "../scripts/test-related.js"

describe("linesOfDiff", () => {
  it("reads the new-side lines of each hunk, and the lines around a pure deletion", () => {
    const diff = [
      "diff --git a/server/app.ts b/server/app.ts",
      "@@ -10 +10 @@ import x",
      "@@ -20,0 +21,3 @@ const y",
      "@@ -40,2 +43,0 @@ api.get(",
    ].join("\n")
    expect(linesOfDiff(diff)).toEqual([10, 21, 22, 23, 43, 44])
  })
})

describe("routesTouched", () => {
  const app = [
    'import express from "express"', // 1
    'import { Store } from "./store.js"', // 2
    "export function createBoxYard() {", // 3
    "  const app = express()", // 4
    "  const api = express.Router()", // 5
    '  api.get("/orchestrator", (_req, res) => {', // 6
    "    res.json({ ok: true })", // 7
    "  })", // 8
    '  api.post("/tasks/:id/stop", async (req, res) => {', // 9
    "    res.json(await stop(req.params.id))", // 10
    "  })", // 11
    '  app.get("/healthz", (_req, res) => res.send("ok"))', // 12
    "  // The end.", // 13
    "  return app", // 14
    "}", // 15
  ].join("\n")

  it("names the routes whose registration the lines fall in, with the router's mount path", async () => {
    expect(await routesTouched(app, [7, 10])).toEqual({ routes: ["/api/orchestrator", "/api/tasks/:id/stop"], wiring: false })
    expect(await routesTouched(app, [12])).toEqual({ routes: ["/healthz"], wiring: false })
  })

  it("ignores import, blank and comment lines, and calls anything else wiring", async () => {
    expect(await routesTouched(app, [1, 2, 13])).toEqual({ routes: [], wiring: false })
    expect(await routesTouched(app, [4])).toEqual({ routes: [], wiring: true })
    expect(await routesTouched(app, [])).toEqual({ routes: [], wiring: false })
  })
})

describe("routePattern", () => {
  it("matches the path as tests spell it, with literal or interpolated parameters", () => {
    const stop = routePattern("/api/tasks/:id/stop")
    expect(stop.test('await post(`${url}/api/tasks/${task.id}/stop`)')).toBe(true)
    expect(stop.test('fetch(base + "/api/tasks/task_abc123/stop")')).toBe(true)
    expect(stop.test('"/api/tasks/task_abc123/stopped"')).toBe(false)
  })

  it("stops at the end of the path, so a prefix doesn't match longer routes", () => {
    const tasks = routePattern("/api/tasks")
    expect(tasks.test('post("/api/tasks", body)')).toBe(true)
    expect(tasks.test("get(`/api/tasks?status=open`)")).toBe(true)
    expect(tasks.test('get("/api/tasks/abc")')).toBe(false)
  })
})

describe("test names", () => {
  it("spells a module the way test files are named after it", () => {
    expect(moduleNames("server/sideThreads.ts")).toEqual(["side-threads", "side-thread"])
    expect(moduleNames("web/src/components/Composer.tsx")).toEqual(["composer"])
    expect(moduleNames("server/connectors/index.ts")).toEqual(["connectors", "connector"])
  })

  it("matches whole words of the test's name only", () => {
    expect(namedAfter("test/captain-wake.e2e.test.ts", "server/captains.ts")).toBe(true)
    expect(namedAfter("test/side-threads.test.ts", "server/sideThreads.ts")).toBe(true)
    expect(namedAfter("test/store.test.ts", "server/store.ts")).toBe(true)
    expect(namedAfter("test/restore-tasks.test.ts", "server/store.ts")).toBe(false)
  })
})

describe("selectRelated", () => {
  // A small project: two whole-app tests, a unit test, and app.ts wiring everything.
  const graph: Record<string, string[]> = {
    "/r/test/captain-wake.e2e.test.ts": ["/r/server/app.ts", "/r/test/helpers.ts"],
    "/r/test/chat.e2e.test.ts": ["/r/server/app.ts", "/r/test/helpers.ts"],
    "/r/test/settings.e2e.test.ts": ["/r/server/app.ts", "/r/server/settings.ts"],
    "/r/test/store.test.ts": ["/r/server/store.ts"],
    "/r/test/helpers.ts": [],
    "/r/server/app.ts": ["/r/server/captains.ts", "/r/server/store.ts", "/r/server/settings.ts"],
    "/r/server/captains.ts": ["/r/server/store.ts"],
    "/r/server/settings.ts": ["/r/server/errors.ts"],
    "/r/server/store.ts": ["/r/server/errors.ts"],
    "/r/server/errors.ts": [],
  }
  const texts: Record<string, string> = {
    "/r/test/chat.e2e.test.ts": 'await post("/api/chat", { text: "hi" })',
  }
  const input = (selected: string[], changed: string[], extra: Partial<SelectInput> = {}): SelectInput => ({
    selected,
    changed,
    imports: (file) => graph[file],
    roots: ["/r/server/app.ts"],
    read: (file) => texts[file] ?? "",
    ...extra,
  })
  const everyTest = Object.keys(graph).filter((file) => file.endsWith(".test.ts"))

  // `selected` is what Vitest's walk chose, so every test in it reaches some changed file.
  it("leaves out whole-app tests that reach a change only through app.ts", () => {
    const { run, skipped } = selectRelated(input(everyTest, ["/r/server/store.ts"]))
    expect(run).toEqual(["/r/test/store.test.ts"])
    expect(skipped.map((s) => s.file).sort()).toEqual(["/r/test/captain-wake.e2e.test.ts", "/r/test/chat.e2e.test.ts", "/r/test/settings.e2e.test.ts"])
  })

  it("keeps a whole-app test that also imports the changed module, or is named after it", () => {
    expect(selectRelated(input(everyTest, ["/r/server/errors.ts"])).run).toEqual(["/r/test/settings.e2e.test.ts", "/r/test/store.test.ts"])
    const appTests = everyTest.filter((file) => graph[file]!.includes("/r/server/app.ts"))
    const { run, reasons } = selectRelated(input(appTests, ["/r/server/captains.ts"]))
    expect(run).toEqual(["/r/test/captain-wake.e2e.test.ts"])
    expect(reasons.get("/r/test/captain-wake.e2e.test.ts")).toBe("named after captains.ts")
  })

  it("for app.ts itself, keeps the tests that call a changed route, or all of them for a wiring change", () => {
    const appTests = everyTest.filter((file) => graph[file]!.includes("/r/server/app.ts"))
    const routes = (routes: string[], wiring: boolean) => input(appTests, ["/r/server/app.ts"], { routeRoot: { file: "/r/server/app.ts", routes, wiring } })
    expect(selectRelated(routes(["/api/chat"], false)).run).toEqual(["/r/test/chat.e2e.test.ts"])
    expect(selectRelated(routes(["/api/orchestrator/usage"], false)).run).toEqual([])
    expect(selectRelated(routes([], true)).run).toEqual(appTests)
  })

  it("keeps changed tests and anything the walk can't account for", () => {
    const changed = ["/r/server/store.ts", "/r/test/chat.e2e.test.ts"]
    expect(selectRelated(input(everyTest, changed)).run).toEqual(["/r/test/chat.e2e.test.ts", "/r/test/store.test.ts"])
    const unwalked = input(["/r/test/captain-wake.e2e.test.ts"], ["/r/server/store.ts"], { imports: (file) => (file.includes("helpers") ? undefined : graph[file]) })
    expect(selectRelated(unwalked).run).toEqual(["/r/test/captain-wake.e2e.test.ts"])
    // e.g. its snapshot file changed: nothing it imports did.
    expect(selectRelated(input(["/r/test/chat.e2e.test.ts"], ["/r/test/__snapshots__/chat.e2e.test.ts.snap"])).run).toEqual(["/r/test/chat.e2e.test.ts"])
  })
})
