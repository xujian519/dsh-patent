// SubprocessEgoSpawnRunner over the real LocalSubprocessRuntime: a spawned Node
// child proves stdio forwarding, working directory, tail-kept output truncation,
// deadline and caller cancellation, and launch failure against the production provider.
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { SubprocessEgoSpawnRunner } from '@deepseek-ai/dsh-patent-data'

const NODE = process.execPath
const contexts: Context[] = []
const workdirs: string[] = []

async function createRunner(options?: { graceMs?: number; maxOutputBytes?: number }): Promise<SubprocessEgoSpawnRunner> {
  const ctx = new Context()
  await ctx.plugin(LocalSubprocessRuntime)
  contexts.push(ctx)
  return new SubprocessEgoSpawnRunner(ctx.subprocess, options)
}

async function makeWorkdir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  workdirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(workdirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('SubprocessEgoSpawnRunner with LocalSubprocessRuntime', () => {
  it('collects stdout, stderr, and the exit code from a real child', async () => {
    const runner = await createRunner()
    const result = await runner.spawn({
      argv: [NODE, '-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
    })

    expect(result.exitCode).toBe(3)
    expect(result.stdout).toBe('out')
    expect(result.stderr).toBe('err')
    expect(result.timedOut).toBe(false)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('forwards stdinData to the child and collects its reply', async () => {
    const runner = await createRunner()
    const script = [
      'let text = ""',
      'process.stdin.setEncoding("utf8")',
      'process.stdin.on("data", chunk => { text += chunk })',
      'process.stdin.on("end", () => { process.stdout.write(text.toUpperCase()) })',
    ].join('; ')
    const result = await runner.spawn({
      argv: [NODE, '-e', script],
      stdinData: 'hello runner',
      cwd: process.cwd(),
      timeoutMs: 10_000,
    })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('HELLO RUNNER')
    expect(result.timedOut).toBe(false)
  })

  it('runs the child in the requested working directory', async () => {
    const runner = await createRunner()
    const dir = await makeWorkdir('dsh-patent-runner-cwd-')
    const result = await runner.spawn({
      argv: [NODE, '-e', 'process.stdout.write(process.cwd())'],
      cwd: dir,
      timeoutMs: 10_000,
    })

    expect(result.exitCode).toBe(0)
    expect(await realpath(result.stdout)).toBe(await realpath(dir))
  })

  it('keeps only the tail of both streams when output exceeds maxOutputBytes', async () => {
    const runner = await createRunner({ maxOutputBytes: 64 })
    const script = [
      'process.stdout.write("OUT-HEAD-" + "x".repeat(300) + "-OUT-TAIL")',
      'process.stderr.write("ERR-HEAD-" + "y".repeat(300) + "-ERR-TAIL")',
    ].join('; ')
    const result = await runner.spawn({
      argv: [NODE, '-e', script],
      cwd: process.cwd(),
      timeoutMs: 10_000,
    })

    expect(result.exitCode).toBe(0)
    expect(Buffer.byteLength(result.stdout, 'utf8')).toBe(64)
    expect(result.stdout.endsWith('-OUT-TAIL')).toBe(true)
    expect(result.stdout.includes('OUT-HEAD-')).toBe(false)
    expect(Buffer.byteLength(result.stderr, 'utf8')).toBe(64)
    expect(result.stderr.endsWith('-ERR-TAIL')).toBe(true)
    expect(result.stderr.includes('ERR-HEAD-')).toBe(false)
  })

  it('kills a child after the internal deadline and reports timedOut', async () => {
    const runner = await createRunner({ graceMs: 500 })
    const result = await runner.spawn({
      argv: [NODE, '-e', 'setInterval(() => {}, 1000)'],
      cwd: process.cwd(),
      timeoutMs: 500,
    })

    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBeNull()
  })

  it('aborts a child when the caller signal fires without reporting a timeout', async () => {
    const runner = await createRunner({ graceMs: 500 })
    const caller = new AbortController()
    const timer = setTimeout(() => { caller.abort() }, 200)
    try {
      const result = await runner.spawn({
        argv: [NODE, '-e', 'setInterval(() => {}, 1000)'],
        cwd: process.cwd(),
        timeoutMs: 60_000,
        signal: caller.signal,
      })

      expect(result.timedOut).toBe(false)
      expect(result.exitCode).toBeNull()
    } finally {
      clearTimeout(timer)
    }
  })

  it('rejects when the executable cannot be started', async () => {
    const runner = await createRunner()
    const dir = await makeWorkdir('dsh-patent-runner-missing-')
    const missing = join(dir, process.platform === 'win32' ? 'missing.exe' : 'missing-command')

    await expect(runner.spawn({
      argv: [missing],
      cwd: dir,
      timeoutMs: 5_000,
    })).rejects.toBeInstanceOf(Error)
  })
})
