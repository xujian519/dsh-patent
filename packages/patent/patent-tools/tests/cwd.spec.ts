/**
 * Path base resolution for patent tools: an explicit directory wins, then the
 * session working directory, then the process directory.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { callCwd, toolCwdResolver } from '../src/tool/internal/cwd.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

/** A tool execution carrying only what the resolver reads. */
function execution(agent?: unknown) {
  return (agent === undefined ? { signal } : { agent, signal }) as never
}

describe('callCwd', () => {
  it('prefers an explicit directory without calling the resolver', async () => {
    let called = 0
    const cwd = await callCwd({
      cwd: '/explicit',
      resolveCwd: async () => {
        called += 1
        return '/session'
      },
    }, execution())
    expect(cwd).toBe('/explicit')
    expect(called).toBe(0)
  })

  it('calls the resolver when no explicit directory is set', async () => {
    expect(await callCwd({ resolveCwd: async () => '/session' }, execution())).toBe('/session')
  })

  it('falls back to the process directory for a library call', async () => {
    expect(await callCwd({}, execution())).toBe(process.cwd())
  })
})

describe('toolCwdResolver', () => {
  it('uses the process directory for a call without an agent', async () => {
    expect(await toolCwdResolver(trackContext(new Context()))(execution())).toBe(process.cwd())
  })

  it('reads the working-directory service when the deployment provides it', async () => {
    const ctx = trackContext(new Context())
    ctx.provide('workingDirectory', {
      ensure: async () => '/service',
    } as never)
    expect(await toolCwdResolver(ctx)(execution({ session: { header: { cwd: '/header' } } })))
      .toBe('/service')
  })

  it('falls back to the session header and then the process directory', async () => {
    const ctx = trackContext(new Context())
    expect(await toolCwdResolver(ctx)(execution({ session: { header: { cwd: '/header' } } })))
      .toBe('/header')
    expect(await toolCwdResolver(ctx)(execution({ session: { header: {} } })))
      .toBe(process.cwd())
  })
})
