/** Shared workspace, agent, and service harness for the PatentTeamsService coverage specs. */
import { Context } from '@deepseek-ai/cordis'
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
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

/**
 * Backfill a member's child session id, as a member started in an earlier
 * process or by an earlier lazy start already has. Member-perspective tests
 * resolve their fake agent through this id.
 * @param h - the harness whose state directory holds the team.
 * @param teamId - the team id (default `alpha`).
 * @param name - the member name to fill.
 * @param id - the child session id to record.
 */
export async function backfillMemberId(
  h: { workspace: string; stateDir: string },
  teamId: string,
  name: string,
  id: string,
): Promise<void> {
  const { readTeam, writeTeam } = await import('../../src/state.ts')
  const team = (await readTeam(join(h.workspace, h.stateDir), teamId))!
  const member = team.members.find(candidate => candidate.name === name)
  if (member === undefined) throw new Error(`no member named ${name}`)
  member.id = id
  await writeTeam(join(h.workspace, h.stateDir), team)
}

export function fakeAgent(id: string, cwd: string): Agent {
  const session = createDetachedSessionSync(SessionId(id), [], {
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
  /** Absolute state root override; the default is a workspace-relative `.patent-teams`. */
  stateDir?: string
  maxMembers?: number
  memberModel?: string
  memberMaxDepth?: number
  qualityGate?: boolean
  passThreshold?: number
  mailboxDeliveryLeaseMs?: number
  maxTaskOutputChars?: number
  approveCreation?: boolean
  approveClosure?: boolean
  staleTaskWarningMs?: number
  gateRejectionWarningThreshold?: number
  autoReconcileOnMount?: boolean
  lazyMemberStart?: boolean
  roleModelRoutes?: Record<string, { provider?: string; model?: string; reasoningEffort?: string }>
} = {}): Promise<Harness> {
  const ctx = new Context()
  const stateDir = options.stateDir ?? '.patent-teams'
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
      continuable: true,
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
  await ctx.use(PatentTeamsService, {
    stateDir,
    memberProvider: 'spawn',
    maxMembers: options.maxMembers ?? 8,
    ...options.memberModel === undefined ? {} : { memberModel: options.memberModel },
    ...options.memberMaxDepth === undefined ? {} : { memberMaxDepth: options.memberMaxDepth },
    qualityGate: options.qualityGate ?? false,
    passThreshold: options.passThreshold ?? 0.7,
    mailboxDeliveryLeaseMs: options.mailboxDeliveryLeaseMs ?? 60_000,
    ...options.maxTaskOutputChars === undefined ? {} : { maxTaskOutputChars: options.maxTaskOutputChars },
    ...options.approveCreation === undefined ? {} : { approveCreation: options.approveCreation },
    ...options.approveClosure === undefined ? {} : { approveClosure: options.approveClosure },
    staleTaskWarningMs: options.staleTaskWarningMs ?? 120_000,
    gateRejectionWarningThreshold: options.gateRejectionWarningThreshold ?? 3,
    autoReconcileOnMount: options.autoReconcileOnMount ?? false,
    lazyMemberStart: options.lazyMemberStart ?? true,
    roleModelRoutes: options.roleModelRoutes ?? {},
  })
  return { ctx, workspace, stateDir, agents, sendMessage }
}
