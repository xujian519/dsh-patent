import { describe, expect, it } from 'vitest'
import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { MockAdapter, textResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function send(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  return agent.whenIdle()
}

describe('Agent LLM request admission', () => {
  it('blocks an Agent request before the provider adapter receives it', async () => {
    const adapter = new MockAdapter([textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await createTestAgent(ctx, brandString<SessionId>('admission-agent'), {
      provider: 'mock',
      model: 'mock',
    })
    let observedSession: string | undefined
    let recoveryCalls = 0
    ctx.on('llm/request-admission', async (request) => {
      observedSession = request.sessionId
      return {
        failure: { code: 'REQUEST_BLOCKED', message: 'blocked by admission test' },
      }
    })
    ctx.on('agent/request-finish', async ({ reason }, next) => {
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
      recoveryCalls += 1
      return { kind: 'retry' as const }
    })

    await send(agent, 'do not leave this process')

    expect(observedSession).toBe(agent.session.id)
    expect(adapter.requests).toHaveLength(0)
    expect(recoveryCalls).toBe(0)
    const events = agent.session.snapshotEvents()
    expect(events.some(event => event.type === 'assistant/message')).toBe(false)
    expect(events.findLast(event => event.type === 'turn/end')).toMatchObject({
      type: 'turn/end',
      data: {
        reason: {
          kind: 'error',
          error: { code: 'REQUEST_BLOCKED', message: 'blocked by admission test' },
        },
      },
    })
  })

  it('rechecks every Agent retry before each provider attempt', async () => {
    const serverFailure: StreamChunk[] = [{
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry me' } },
    }]
    const adapter = new MockAdapter([serverFailure, textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await createTestAgent(ctx, brandString<SessionId>('admission-retry'), {
      provider: 'mock',
      model: 'mock',
    })
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
      return admissionCalls === 1
        ? undefined
        : {
          failure: { code: 'REQUEST_BLOCKED', message: 'policy changed before retry' },
        }
    })
    ctx.on('agent/request-finish', async ({ reason }, next) => {
      const failure = reason.kind === 'error' || reason.kind === 'aborted' ? reason.failure : undefined
      return failure?.code === 'SERVER' ? { kind: 'retry' as const } : next()
    })

    await send(agent, 'retry after policy change')

    expect(admissionCalls).toBe(2)
    expect(adapter.requests).toHaveLength(1)
  })
})
