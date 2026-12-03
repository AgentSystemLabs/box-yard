import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/** Include committed, staged, unstaged and untracked changes, relative to the branch's merge base. */
export function changedFiles(base = "origin/main", cwd = process.cwd()): string[] {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const mergeBase = git("merge-base", "HEAD", base).trim()
  return [...new Set([
    ...git("diff", "--name-only", "--no-renames", "-z", mergeBase, "--").split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ].filter(Boolean))].sort()
}

/**
 * Composition roots: modules that import (nearly) the whole app to wire it together. A test that reaches a changed
 * file only through one of them is a whole-app fixture, and the import graph alone says nothing about whether it
 * exercises the change. server/app.ts builds the whole server for ~140 `createBoxYard` tests, so without this every
 * server change selected all of them. Paths are relative to the repo root.
 */
export const COMPOSITION_ROOTS = ["server/app.ts", "web/src/App.tsx"]

/** The root whose changed lines are matched to the HTTP routes they belong to. */
const ROUTE_ROOT = "server/app.ts"
/** Express routers in server/app.ts, with the path they are mounted at. */
const ROUTERS: Record<string, string> = { app: "", api: "/api" }
const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "all"])

/** New-side line numbers a diff against the merge base touches in `file` (a deletion touches the lines around it). */
export function changedLines(base: string, file: string, cwd = process.cwd()): number[] {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const mergeBase = git("merge-base", "HEAD", base).trim()
  return linesOfDiff(git("diff", "-U0", "--no-renames", mergeBase, "--", file))
}

export function linesOfDiff(diff: string): number[] {
  const lines = new Set<number>()
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    if (count === 0) {
      lines.add(start)
      lines.add(start + 1)
    }
    for (let i = 0; i < count; i++) lines.add(start + i)
  }
  return [...lines].sort((a, b) => a - b)
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }

/**
 * Which HTTP routes of server/app.ts the given lines fall in. `wiring` is true when a line changes anything else
 * (createBoxYard's set-up, a helper shared by routes), which may affect every route. Import, blank and comment lines
 * change nothing on their own (an imported module is a changed file of its own).
 */
export async function routesTouched(source: string, lines: number[]): Promise<{ routes: string[]; wiring: boolean }> {
  if (!lines.length) return { routes: [], wiring: false }
  const { parseSync } = await import("vite")
  const { program } = parseSync("app.ts", source, { lang: "ts" }) as unknown as { program: Node }
  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1)
  const lineOf = (offset: number) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid]! <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const spans: { from: number; to: number; route?: string }[] = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(visit)
    const n = node as Node
    if (n.type === "ImportDeclaration") spans.push({ from: lineOf(n.start), to: lineOf(n.end) })
    if (n.type === "CallExpression") {
      const callee = n.callee as Node & { object?: Node & { name?: string }; property?: Node & { name?: string } }
      const first = (n.arguments as (Node & { value?: unknown })[])[0]
      const router = callee.type === "MemberExpression" ? callee.object?.name : undefined
      if (router !== undefined && router in ROUTERS && ROUTE_METHODS.has(callee.property?.name ?? "") && first?.type === "Literal" && typeof first.value === "string") {
        spans.push({ from: lineOf(n.start), to: lineOf(n.end), route: ROUTERS[router] + first.value })
        return
      }
    }
    for (const [key, value] of Object.entries(n)) if (key !== "type" && value && typeof value === "object") visit(value)
  }
  visit(program)
  const routes = new Set<string>()
  let wiring = false
  for (const line of lines) {
    const span = spans.find((s) => s.from <= line && line <= s.to)
    if (span?.route) routes.add(span.route)
    else if (!span && line <= lineStarts.length && !inert(source.slice(lineStarts[line - 1], lineStarts[line] ?? source.length))) wiring = true
  }
  return { routes: [...routes].sort(), wiring }
}

/** A blank or comment-only line, which changes nothing a route does. */
const inert = (line: string) => /^(\/\/|\/\*|\*|$)/.test(line.trim())

/** Matches a route path as a test spells it, e.g. `/api/tasks/${task.id}/stop` for "/api/tasks/:id/stop". */
export function routePattern(route: string): RegExp {
  const param = "(?:\\$\\{[^}]*\\}|[^/\\s\"'`?]+)"
  const source = route
    .split("/")
    .map((part) => (part.startsWith(":") ? param : part === "*" ? ".*" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/")
  // Stop at the path's end so "/api/tasks" doesn't also select every "/api/tasks/:id/..." test.
  return new RegExp(`${source}(?=["'\`?#\\s]|$)`, "m")
}

/** "sideThreads.ts" → ["side-threads", "side-thread"]: how test files named after a module spell it. */
export function moduleNames(file: string): string[] {
  const base = path.basename(file).replace(/\.[^.]+$/, "")
  const stem = base === "index" ? path.basename(path.dirname(file)) : base
  const kebab = stem.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()
  return kebab.endsWith("s") && kebab.length > 3 ? [kebab, kebab.slice(0, -1)] : [kebab]
}

/** Whether a test file's name is about the module (test/captain-wake.e2e.test.ts is about server/captains.ts). */
export function namedAfter(testFile: string, changed: string): boolean {
  const name = `-${path.basename(testFile).replace(/(\.e2e)?\.test\.tsx?$/, "")}-`
  return moduleNames(changed).some((m) => name.includes(`-${m}-`))
}

export interface SelectInput {
  /** Test files Vitest's own `related` walk selected (absolute). */
  selected: string[]
  /** Changed files (absolute). */
  changed: string[]
  /** Local modules a module imports (absolute), or undefined when the walk never reached it. */
  imports: (file: string) => string[] | undefined
  /** Composition roots (absolute). */
  roots: string[]
  /** For the route root: the routes its changed lines touch, and whether it changed outside routes and imports. */
  routeRoot?: { file: string; routes: string[]; wiring: boolean }
  /** A test file's text, for route matching. */
  read: (file: string) => string
}

export interface Selection {
  run: string[]
  /** Whole-app tests left out, with the root they reach the change through. */
  skipped: { file: string; root: string }[]
  /** Why each whole-app test that stayed was kept. */
  reasons: Map<string, string>
}

/**
 * Narrows Vitest's related selection: a test that reaches every changed file only through a composition root runs
 * when it is named after a changed module, or (for server/app.ts itself) calls a route whose lines changed, or the
 * root changed outside its routes. Anything the walk can't account for stays selected.
 */
export function selectRelated(input: SelectInput): Selection {
  const changed = new Set(input.changed)
  const roots = new Set(input.roots)
  const run: string[] = []
  const skipped: Selection["skipped"] = []
  const reasons = new Map<string, string>()
  for (const test of input.selected) {
    if (changed.has(test) || roots.has(test) || !input.imports(test)) {
      run.push(test)
      continue
    }
    // Walk the test's imports without entering a root; note which roots it reaches.
    const seen = new Set([test])
    const stack = [test]
    const reachedRoots = new Set<string>()
    let direct = false
    let unknown = false
    while (stack.length && !direct) {
      const file = stack.pop()!
      const deps = input.imports(file)
      if (!deps) {
        unknown = true
        continue
      }
      for (const dep of deps) {
        if (seen.has(dep)) continue
        seen.add(dep)
        if (roots.has(dep)) reachedRoots.add(dep)
        else if (changed.has(dep)) direct = true
        else stack.push(dep)
      }
    }
    if (direct || unknown || !reachedRoots.size) {
      run.push(test)
      continue
    }
    // The changed modules it reaches through a root, for name matching.
    const behind: string[] = []
    const all = new Set([test])
    const queue = [test]
    while (queue.length) {
      for (const dep of input.imports(queue.pop()!) ?? []) {
        if (all.has(dep)) continue
        all.add(dep)
        if (changed.has(dep) && !roots.has(dep)) behind.push(dep)
        queue.push(dep)
      }
    }
    // Vitest chose it for something the import walk doesn't show (a snapshot file, an environment): keep it.
    if (!behind.length && ![...reachedRoots].some((root) => changed.has(root))) {
      run.push(test)
      continue
    }
    const named = behind.find((file) => namedAfter(test, file))
    const route = input.routeRoot && reachedRoots.has(input.routeRoot.file) && changed.has(input.routeRoot.file) ? input.routeRoot : undefined
    const calledRoute = route?.routes.find((r) => routePattern(r).test(input.read(test)))
    const changedRoot = [...reachedRoots].find((root) => changed.has(root) && root !== route?.file)
    const reason = named ? `named after ${path.basename(named)}`
      : calledRoute ? `calls ${calledRoute}`
      : route?.wiring ? `${path.basename(route.file)} changed outside its routes`
      : changedRoot ? `imports ${path.basename(changedRoot)}`
      : undefined
    if (reason) {
      run.push(test)
      reasons.set(test, reason)
    } else skipped.push({ file: test, root: [...reachedRoots][0]! })
  }
  return { run, skipped, reasons }
}

const USAGE = "Usage: npm run test:related -- [--base <git ref>] [--deep] [--list] [vitest options]"

export interface Related extends Selection {
  /** Test files in the project. */
  total: number
  /** What Vitest's walk alone selected. */
  vitest: number
  routeRoot?: { file: string; routes: string[]; wiring: boolean }
}

/**
 * Test files related to `files` (absolute). `appLines` gives the changed lines of server/app.ts when it is among
 * them (undefined: treat the whole file as changed).
 */
export async function findRelated(root: string, files: string[], opts: { deep?: boolean; appLines?: number[] } = {}): Promise<Related> {
  // Vitest's own static walk first (config, setup files and mocks all count), then narrow what passed through a root.
  const { createVitest } = await import("vitest/node")
  const vitest = await createVitest("test", { related: files, run: true, watch: false, passWithNoTests: true }, {}, {})
  try {
    const total = (await vitest.globTestSpecifications()).length
    const selected = [...new Set((await vitest.getRelevantTestSpecifications()).map((spec) => spec.moduleId))]
    if (opts.deep) return { run: selected, skipped: [], reasons: new Map(), total, vitest: selected.length }
    const graphs = vitest.projects.flatMap((project) => Object.values(project.vite.environments).map((env) => env.moduleGraph))
    const imports = (file: string): string[] | undefined => {
      let found = false
      const deps = new Set<string>()
      for (const graph of graphs) {
        for (const node of graph.getModulesByFile(file) ?? []) {
          if (!node.transformResult) continue
          found = true
          for (const dep of node.importedModules) if (dep.file && path.isAbsolute(dep.file) && !dep.file.includes("/node_modules/")) deps.add(dep.file)
        }
      }
      return found ? [...deps] : undefined
    }
    const routeFile = path.resolve(root, ROUTE_ROOT)
    let routeRoot: Related["routeRoot"]
    if (files.includes(routeFile) && fs.existsSync(routeFile)) {
      const source = fs.readFileSync(routeFile, "utf8")
      routeRoot = opts.appLines
        ? { file: routeFile, ...(await routesTouched(source, opts.appLines)) }
        : { file: routeFile, routes: [], wiring: true }
    }
    const roots = COMPOSITION_ROOTS.map((file) => path.resolve(root, file))
    const selection = selectRelated({ selected, changed: files, imports, roots, routeRoot, read: (file) => fs.readFileSync(file, "utf8") })
    return { ...selection, total, vitest: selected.length, routeRoot }
  } finally {
    await vitest.close()
  }
}

export async function runRelated(args = process.argv.slice(2)): Promise<number> {
  let base = "origin/main"
  let deep = false
  let list = false
  for (;;) {
    if (args[0] === "--base") {
      if (!args[1]) throw new Error(USAGE)
      base = args[1]
      args = args.slice(2)
    } else if (args[0] === "--deep") {
      deep = true
      args = args.slice(1)
    } else if (args[0] === "--list") {
      list = true
      args = args.slice(1)
    } else break
  }
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
  const files = changedFiles(base, root)
  if (!files.length) {
    console.log(`No changes since the merge base with ${base}; no related tests to run.`)
    return 0
  }
  console.log(`Finding tests related to ${files.length} changed files since the merge base with ${base}.`)
  const appLines = files.includes(ROUTE_ROOT) ? changedLines(base, ROUTE_ROOT, root) : undefined
  const related = await findRelated(root, files.map((file) => path.resolve(root, file)), { deep, appLines })

  const rel = (file: string) => path.relative(root, file)
  const { routeRoot } = related
  if (routeRoot) console.log(`${ROUTE_ROOT}: ${routeRoot.routes.length ? `routes ${routeRoot.routes.join(", ")}` : "no routes"} changed${routeRoot.wiring ? ", and code outside its routes" : ""}.`)
  const run = [...related.run].sort()
  console.log(`Selected ${run.length} of ${related.total} test files.`)
  for (const [file, reason] of [...related.reasons].sort()) console.log(`  + ${rel(file)} (whole-app fixture, ${reason})`)
  if (related.skipped.length) {
    const byRoot = new Map<string, number>()
    for (const { root: r } of related.skipped) byRoot.set(r, (byRoot.get(r) ?? 0) + 1)
    const counts = [...byRoot].map(([r, n]) => `${n} through ${rel(r)}`).join(", ")
    console.log(`Left out ${related.skipped.length} whole-app tests that reach the change only through a composition root (${counts}); --deep runs them too.`)
  }
  if (list) {
    for (const file of run) console.log(rel(file))
    return 0
  }
  if (!run.length) return 0
  // Invoke the installed CLI directly, with argv (including paths with spaces), never a shell or npx download.
  // Absolute paths, so a file filter can't also match a longer name.
  const vitestCli = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url))
  const result = spawnSync(process.execPath, [vitestCli, "run", ...run, "--passWithNoTests", ...args], { cwd: root, stdio: "inherit" })
  if (result.error) throw result.error
  return result.status ?? 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runRelated()
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  }
}
