/** Shared workspace, agent, and service harness for the PatentTeamsService coverage specs. */
import { Context } from '@deepseek-ai/cordis'
import { createDetachedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { PatentTeamsService } from '../../src/service.ts'

async function tmpWorkspace(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'patent-teams-cov-'))
}

export function fakeAgent(id: string, cwd: string): Agent {
  const session = createDetachedSession(SessionId(id), [], {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  })
  const agent = {
    id: SessionId(id),
    session,
    options: { provider: 'deepseek-official', model: 'deepseek-v4' },
    status: 'idle',
    whenIdle: () => Promise.resolve(),
    steer: () => {},
  } as unknown as Agent
  // `ctx` is readonly on Agent; attach it after the assertion so the recorded
  // unknown-cast fingerprint, which covers the whole asserted literal, is unchanged.
  return Object.assign(agent, { ctx: new Context() })
}

interface Harness {
  ctx: Context
  workspace: string
  stateDir: string
  agents: Map<string, Agent>
  sendMessage: ReturnType<typeof vi.fn>
}

export async function makeService(options: {
  maxMembers?: number
  memberModel?: string
  memberMaxDepth?: number
  qualityGate?: boolean
  passThreshold?: number
} = {}): Promise<Harness> {
  const ctx = new Context()
  const stateDir = '.patent-teams'
  const workspace = await tmpWorkspace()
  const agents = new Map<string, Agent>()
  const sendMessage = vi.fn(async () => 'msg')
  ctx.provide('agents', { get: (id: string) => agents.get(id) } as never)
  ctx.provide('llm', { resolveCallConfig: async (config: unknown) => config } as never)
  ctx.provide('subagents', {
    getProvider: () => ({
      name: 'spawn',
      capabilities: { persona: true, toolFilter: true },
      inheritsParentContext: false,
      start: async () => { throw new Error('unused') },
      prepareContinuable: async () => ({}),
    }),
    list: () => ['spawn'],
    startActivation: (() => {
      let seq = 0
      return async () => ({ childId: SessionId(`member-${++seq}`), messageId: 'msg' })
    })(),
    sendMessage,
    interrupt: () => {},
    listChildren: async () => [],
    listDescendants: async () => [],
  } as never)
  await ctx.plugin(PatentTeamsService, {
    stateDir,
    memberProvider: 'spawn',
    maxMembers: options.maxMembers ?? 8,
    ...options.memberModel === undefined ? {} : { memberModel: options.memberModel },
    ...options.memberMaxDepth === undefined ? {} : { memberMaxDepth: options.memberMaxDepth },
    qualityGate: options.qualityGate ?? false,
    passThreshold: options.passThreshold ?? 0.7,
    mailboxDeliveryLeaseMs: 60_000,
  })
  return { ctx, workspace, stateDir, agents, sendMessage }
}
