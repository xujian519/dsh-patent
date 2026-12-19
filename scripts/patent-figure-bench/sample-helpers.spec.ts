import { describe, expect, it } from 'vitest'
import { runCommand } from './sample-helpers.ts'

describe('benchmark command helper', () => {
  it('captures output and reports timeouts without leaving the child running', async () => {
    const ok = await runCommand([process.execPath, '-e', 'console.log("hello"); console.error("warn")'])
    expect(ok).toEqual({ status: 0, stdout: 'hello\n', stderr: 'warn\n' })

    const started = Date.now()
    const timedOut = await runCommand(
      [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      undefined,
      50,
    )
    expect(timedOut.status).toBeNull()
    expect(timedOut.error).toContain('timed out after 50 ms')
    expect(Date.now() - started).toBeLessThan(5_000)
  }, 10_000)
})
