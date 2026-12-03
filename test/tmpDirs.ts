// Temp folders and stray processes a test file made, cleaned up by test/setup.ts after the file's tests.
// Keep this module free of server/shared imports: vitest walks setup files' imports for `related`, and a setup file
// that reached app code made every change to it (shared/types.ts, server/config.ts...) select the whole suite.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, type ChildProcess } from "node:child_process"

/** Every folder tmpDir made in this test file; test/setup.ts removes them once the file's tests are done. */
const made: string[] = []

export function tmpDir(prefix = "box-yard-test-") {
  // macOS spells its temp root through /var (and /tmp through /private/tmp), while git and pwd -P
  // return the physical path. Use one spelling in fixtures, alternates and script assertions.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  made.push(dir)
  return dir
}

/**
 * Remove the folders this file's tmpDir() calls made, and only those: $TMPDIR is shared with other test runs (and,
 * on a box, other agents), so nothing is ever removed by pattern. A turn still winding down may write into one
 * meanwhile, hence the retries; a folder that still won't go is left for the next run of the OS's own cleanup.
 */
export function removeTmpDirs() {
  for (const dir of made.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // Left behind; never worth failing a test run for.
    }
  }
}

/** Processes liveIn() started; stopLive() ends them. */
const live: ChildProcess[] = []

/**
 * A long-running process working in `dir` (its cwd), like a dev server an agent left up after its turn. Resolves once
 * it runs; stopLive() (or the test file's end) kills it.
 */
export async function liveIn(dir: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] })
  live.push(child)
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve())
    child.once("error", reject)
  })
  return child
}

export function stopLive() {
  for (const child of live.splice(0)) child.kill("SIGKILL")
}
