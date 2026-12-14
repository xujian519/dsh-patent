/** Shared process-level launcher for gate CLI specs. */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'vitest'

/**
 * Run one gate script as its own process.
 *
 * The gates keep process-wide state (loaded law indexes, caches), so a spec that
 * calls `main()` in-process cannot reproduce the shipped CLI's starting state.
 * @param script - absolute path of the gate entry.
 * @param root - optional `--root` for a temporary repository tree.
 * @returns the finished process, with stdout and stderr decoded.
 */
export function runGateProcess(script: string, root?: string) {
  return spawnSync(process.execPath, [
    '--import',
    'tsx/esm',
    script,
    ...(root === undefined ? [] : ['--root', root]),
  ], { encoding: 'utf8' })
}

/**
 * Exercise one gate CLI end to end: it passes on the packaged tree and exits
 * non-zero when its inputs are missing.
 * @param script - absolute path of the gate entry.
 * @param missing - temp-directory prefix and the stderr fragment the missing-input run must report.
 */
export function expectGateCli(script: string, missing: { rootPrefix: string; stderr: string }): void {
  const passed = runGateProcess(script)
  expect(passed.status, `${script}: packaged tree`).toBe(0)
  const root = mkdtempSync(join(tmpdir(), missing.rootPrefix))
  try {
    const failed = runGateProcess(script, root)
    expect(failed.status, `${script}: missing inputs`).not.toBe(0)
    expect(failed.stderr, `${script}: missing inputs`).toContain(missing.stderr)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
