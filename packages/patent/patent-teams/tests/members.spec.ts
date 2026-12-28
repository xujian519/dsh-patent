// Member lifecycle: LLM route resolution, persona/welcome text, the member
// selection bridge (fresh + cold-resume), spawning admission, message
// delivery/interrupt, the retired-member guard, and activity snapshots.
// ctx.subagents / ctx.llm / ctx.agents are stubbed with minimal fakes; the
// durable team files live under real temp directories.
import { Context } from '@deepseek-ai/cordis'
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { roleContract } from '@deepseek-ai/dsh-patent-workflow'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent'
import {
  deliverToMember,
  installRetiredMemberGuard,
  interruptMember,
  MEMBER_DENIED_TOOLS,
  memberActivity,
  memberPersona,
  memberWelcome,
  resolveMemberLlmSelection,
  spawnMember,
} from '../src/members.ts'
import type {
  MemberRuntimeConfig,
} from '../src/members.ts'
import { recordRetiredMemberIds } from '../src/state.ts'
import type { TeamMember, TeamState } from '../src/types.ts'

const tmpRoots: string[] = []

async function tmpWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'patent-teams-members-'))
  tmpRoots.push(dir)
  return dir
}

function fakeSession(id: string, cwd: string): Session {
  return createDetachedSessionSync(SessionId(id), [], {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  })
}

function makeCaptain(id = 'captain-1', cwd?: string): Agent {
  const workspace = cwd ?? '/tmp'
  const session = fakeSession(id, workspace)
  const captain = {
    id: SessionId(id),
    session,
    options: { provider: 'spawn', model: 'deepseek-v4' },
    status: 'idle',
    whenIdle: () => Promise.resolve(),
    steer: () => {},
  } as unknown as Agent
  // `ctx` is readonly on Agent; attach it after the assertion so the recorded
  // unknown-cast fingerprint, which covers the whole asserted literal, is unchanged.
  return Object.assign(captain, { ctx: new Context() })
}

function makeTeam(overrides: Partial<TeamState> = {}): TeamState {
  return {
    name: 'Alpha',
    id: 'team1',
    captainSessionId: 'captain-1',
    createdAt: 1,
    members: [],
    tasks: [],
    taskSeq: 0,
    ...overrides,
  }
}

const validMember: TeamMember = {
  id: 'm1',
  name: 'alice',
  role: 'researcher',
  provider: 'spawn',
  model: 'deepseek-v4',
  reasoningEffort: 'high',
  joinedAt: 1,
  status: 'idle',
}

function makeSubagentsStub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    getProvider: () => undefined,
    list: () => [],
    startActivation: async () => ({ childId: SessionId('child-1'), messageId: 'msg-1' }),
    sendMessage: async () => 'message-1',
    interrupt: () => {},
    listChildren: async () => [],
    listDescendants: async () => [],
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('resolveMemberLlmSelection', () => {
  it('inherits the captain route when nothing is requested', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    const selection = await resolveMemberLlmSelection(ctx, captain, {})
    expect(selection).toEqual({ provider: 'spawn', model: 'deepseek-v4' })
    expect(resolveCallConfig).toHaveBeenCalledWith(
      { provider: 'spawn', model: 'deepseek-v4' },
      undefined,
    )
  })

  it('inherits the reasoning effort from the session header on the same route', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    captain.session.append('request/header', {
      header: { config: { provider: 'spawn', model: 'deepseek-v4', reasoningEffort: ReasoningEffortId('high') } },
      reason: 'initial',
    })
    const selection = await resolveMemberLlmSelection(ctx, captain, {})
    expect(selection).toEqual({ provider: 'spawn', model: 'deepseek-v4', reasoningEffort: 'high' })
    expect(resolveCallConfig).toHaveBeenCalledWith(
      { provider: 'spawn', model: 'deepseek-v4', reasoningEffort: ReasoningEffortId('high') },
      undefined,
    )
  })

  it('honors an explicit route and drops the inherited effort on a changed route', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    captain.session.append('request/header', {
      header: { config: { provider: 'spawn', model: 'deepseek-v4', reasoningEffort: ReasoningEffortId('high') } },
      reason: 'initial',
    })
    const selection = await resolveMemberLlmSelection(ctx, captain, { provider: 'other', model: 'model-x' })
    expect(selection).toEqual({ provider: 'other', model: 'model-x' })
    expect(resolveCallConfig).toHaveBeenCalledWith({ provider: 'other', model: 'model-x' }, undefined)
  })

  it('applies an explicit reasoning effort and the "default" sentinel', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')

    const explicit = await resolveMemberLlmSelection(ctx, captain, { reasoningEffort: 'low' })
    expect(explicit).toEqual({ provider: 'spawn', model: 'deepseek-v4', reasoningEffort: 'low' })

    const forcedDefault = await resolveMemberLlmSelection(ctx, captain, { reasoningEffort: 'default' })
    expect(forcedDefault).toEqual({ provider: 'spawn', model: 'deepseek-v4' })
  })

  it('uses the configured defaultModel when the captain has no model', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    delete captain.options.model
    const selection = await resolveMemberLlmSelection(ctx, captain, { defaultModel: 'fallback-model' })
    expect(selection).toEqual({ provider: 'spawn', model: 'fallback-model' })
  })

  it('fails loud when the llm service is not mounted', async () => {
    const ctx = new Context()
    const captain = makeCaptain('captain-1', '/tmp')
    await expect(resolveMemberLlmSelection(ctx, captain, {}))
      .rejects.toThrow('patent-teams: llm service is not available')
  })

  it('fails when no provider or model can be resolved', async () => {
    const ctx = new Context()
    ctx.provide('llm', { resolveCallConfig: async (config: unknown) => config } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    delete captain.options.provider
    delete captain.options.model
    await expect(resolveMemberLlmSelection(ctx, captain, {}))
      .rejects.toThrow('cannot resolve the member LLM route from the current captain session')
  })

  it('rejects blank route fields', async () => {
    const ctx = new Context()
    ctx.provide('llm', { resolveCallConfig: async (config: unknown) => config } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    await expect(resolveMemberLlmSelection(ctx, captain, { provider: '  ' }))
      .rejects.toThrow('member LLM provider must not be empty')
    await expect(resolveMemberLlmSelection(ctx, captain, { model: '' }))
      .rejects.toThrow('member model must not be empty')
    await expect(resolveMemberLlmSelection(ctx, captain, { defaultModel: '' }))
      .rejects.toThrow('configured memberModel must not be empty')
    await expect(resolveMemberLlmSelection(ctx, captain, { reasoningEffort: ' ' }))
      .rejects.toThrow('member reasoning effort must not be empty')
  })

  it('rejects a provider without an explicit model', async () => {
    const ctx = new Context()
    ctx.provide('llm', { resolveCallConfig: async (config: unknown) => config } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    await expect(resolveMemberLlmSelection(ctx, captain, { provider: 'other' }))
      .rejects.toThrow('an explicit member LLM provider requires an explicit member model')
  })

  it('forwards the caller cancellation signal', async () => {
    const ctx = new Context()
    const resolveCallConfig = vi.fn(async (config: unknown) => config)
    ctx.provide('llm', { resolveCallConfig } as never)
    const captain = makeCaptain('captain-1', '/tmp')
    const signal = new AbortController().signal
    await resolveMemberLlmSelection(ctx, captain, {}, signal)
    expect(resolveCallConfig).toHaveBeenCalledWith(
      { provider: 'spawn', model: 'deepseek-v4' },
      signal,
    )
  })
})

describe('memberPersona and memberWelcome', () => {
  it('renders the persona with the member role and team context', () => {
    const team = makeTeam({ id: 'team1', members: [validMember] })
    const persona = memberPersona(team, validMember, '.patent-teams')
    expect(persona).toContain('You are alice')
    expect(persona).toContain('with the role: researcher')
    expect(persona).toContain('the multi-agent team "Alpha"')
    expect(persona).toContain('Team id: team1')
    expect(persona).toContain('.patent-teams/team1/')
    expect(persona).toContain('patent_teams_claim_task')
    expect(persona).toContain('do not create or delete teams')
  })

  it('omits the role sentence when the member has none', () => {
    const { role: _omittedRole, ...noRoleMember } = validMember
    const persona = memberPersona(makeTeam(), noRoleMember, 'state')
    expect(persona).toContain('You are alice')
    expect(persona).not.toContain('with the role:')
  })

  it('carries the domain discipline the shadowed deployment persona would have supplied', () => {
    const persona = memberPersona(makeTeam({ id: 'team1', members: [validMember] }), validMember, '.patent-teams')
    expect(persona).toContain('检索先于结论')
    expect(persona).toContain('source_path')
    expect(persona).toContain('mcp__cnlaw__*')
    expect(persona).toContain('patent_deadlines')
    expect(persona).toContain('本分析由 AI 辅助生成，不构成正式法律意见')
  })

  it('names the reporting channel and forbids the others', () => {
    const persona = memberPersona(makeTeam({ id: 'team1', members: [validMember] }), validMember, '.patent-teams')
    expect(persona).toContain('Report to the captain only with patent_teams_send_message')
    expect(persona).toContain('Do not send team messages with any other tool')
  })

  it('turns a blocker into a report and a submission into a self-check', () => {
    const persona = memberPersona(makeTeam({ id: 'team1', members: [validMember] }), validMember, '.patent-teams')
    expect(persona).toContain('Blocked means report, not retry')
    expect(persona).toContain('Do not repeat a failing call')
    expect(persona).toContain('call compress (when granted)')
    expect(persona).toContain('Self-check before you submit')
    expect(persona).toContain('patent_worker_validate')
  })

  it('folds a non-HITL role contract into the persona', () => {
    const team = makeTeam({ id: 'team1', members: [validMember] })
    const persona = memberPersona(team, validMember, '.patent-teams', roleContract('researcher'))
    expect(persona).toContain('Role contract:')
    expect(persona).toContain('检索员 (researcher)')
    expect(persona).toContain('Stance: [neutral]')
    expect(persona).toContain('Required deliverables: 检索式、对比文件、公开日、命名族清单、正交维度')
    expect(persona).toContain('Tools: patent_search、patent_metadata、patent_legal_status、web_search、web_fetch、patent_analysis_report、patent_eval')
    expect(persona).toContain('Forbidden:')
    expect(persona).toContain('HITL: deliverables can be completed directly')
  })

  it('separates the role tools from the full granted surface when it was trimmed', () => {
    const persona = memberPersona(
      makeTeam({ id: 'team1', members: [validMember] }),
      validMember,
      '.patent-teams',
      roleContract('researcher'),
      ['read', 'bash', 'mcp__cnlaw__search', 'patent_search'],
    )
    // The contract block names only what the role adds; shared and MCP tools are listed once.
    expect(persona).toContain('Tools: patent_search')
    expect(persona).toContain('Granted tools: read、bash、mcp__cnlaw__search、patent_search')
    expect(persona).not.toContain('web_fetch')
    // The coordination channel is granted, so the persona still requires it…
    expect(persona).toContain('patent_teams_claim_task')
    // …but no validator was granted, so the self-check rule is not stated.
    expect(persona).not.toContain('Self-check before you submit')
    expect(persona).not.toContain('patent_worker_validate')
  })

  it('names only the validators a trimmed member received', () => {
    const persona = memberPersona(
      makeTeam({ id: 'team1', members: [validMember] }),
      validMember,
      '.patent-teams',
      roleContract('researcher'),
      ['read', 'rule_check', 'patent_teams_claim_task'],
    )
    expect(persona).toContain('run the validators your role contract names (rule_check and any task-specific check)')
    expect(persona).not.toContain('patent_worker_validate')
    expect(persona).not.toContain('validate_specification')
  })

  it('omits the role tools line when the role adds nothing beyond the baseline', () => {
    const persona = memberPersona(
      makeTeam({ id: 'team1', members: [validMember] }),
      validMember,
      '.patent-teams',
      roleContract('researcher'),
      ['read', 'bash'],
    )
    expect(persona).not.toContain('- Tools: ')
    expect(persona).toContain('Granted tools: read、bash')
  })

  it('marks an HITL role contract as needing confirmation', () => {
    const drafter = { ...validMember, role: 'drafter' }
    const persona = memberPersona(makeTeam(), drafter, 'state', roleContract('drafter'))
    expect(persona).toContain('HITL: deliverables need human confirmation before the final output')
    expect(persona).toContain('Required deliverables: 技术问题、技术特征、技术效果、意见陈述、修改对照')
    expect(persona).toContain('Tools: read、web_fetch、write、patent_eval')
  })

  it('renders the welcome message with the team name and task count', () => {
    const team = makeTeam({ tasks: [{ id: 't1', subject: 's', status: 'pending', dependencies: [], createdAt: 1, updatedAt: 1 }] })
    const welcome = memberWelcome(team)
    expect(welcome).toContain('the team "Alpha"')
    expect(welcome).toContain('1 task(s)')
  })
})

describe('spawnMember', () => {
  function provider(overrides: Partial<SubagentProvider> = {}): SubagentProvider {
    return {
      name: 'spawn',
      capabilities: { persona: true, toolFilter: true },
      inheritsParentContext: false,
      start: async () => { throw new Error('unused') },
      continuable: true,
      ...overrides,
    } as SubagentProvider
  }

  const config: MemberRuntimeConfig = { provider: 'spawn' }

  it('spawns a continuable child and fills the member id', async () => {
    const ctx = new Context()
    const started: unknown[] = []
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider(),
      list: () => ['spawn'],
      startActivation: async (spec: unknown) => {
        started.push(spec)
        return { childId: SessionId('child-1'), messageId: 'msg-1' }
      },
    }) as never)
    const captain = makeCaptain('captain-1')
    const team = makeTeam()
    const member: TeamMember = { ...validMember, id: '' }
    await spawnMember(ctx, config, { provider: 'p', model: 'm', reasoningEffort: 'high' }, captain, team, member, '.patent-teams', new AbortController().signal)
    expect(member.id).toBe('child-1')
    const spec = started[0] as {
      label: string
      prompt: unknown[]
      parent: Agent
      persona: string
      toolFilter: { deny: string[] }
      agentOptions: {
        provider: string
        model: string
        reasoningEffort?: string
      }
      maxDepth?: number
    }
    expect(spec.label).toBe('patent-teams:team1:alice')
    expect(spec.parent).toBe(captain)
    expect(spec.persona).toContain('You are alice')
    expect(spec.toolFilter.deny).toContain('patent_teams_create')
    expect(spec.toolFilter.deny).toContain('patent_teams_delete')
    expect(spec.toolFilter.deny).toContain('send_message')
    expect(spec.agentOptions).toEqual({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    expect(spec.prompt).toHaveLength(1)
    expect(spec.maxDepth).toBeUndefined()
  })

  it('grants a role-scoped member only its role tools and the shared baseline', async () => {
    const ctx = new Context()
    let captured: { toolFilter: { allow?: string[]; deny: string[] }; persona: string } | undefined
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider(),
      startActivation: async (spec: never) => {
        captured = spec
        return { childId: SessionId('child-1'), messageId: 'msg-1' }
      },
    }) as never)
    const captain = makeCaptain('captain-1')
    captain.ctx.provide('tools', {
      restrictableNames: () => new Set([
        'read',
        'bash',
        'patent_search',
        'patent_metadata',
        'mcp__cnlaw__search',
        ...MEMBER_DENIED_TOOLS,
      ]),
    } as never)
    const member: TeamMember = { ...validMember, id: '' }
    await spawnMember(ctx, config, { provider: 'p', model: 'm' }, captain, makeTeam(), member, 'state', new AbortController().signal)

    expect(captured?.toolFilter.allow).toEqual([
      'read',
      'bash',
      'mcp__cnlaw__search',
      'patent_search',
      'patent_metadata',
      'patent_teams_claim_task',
      'patent_teams_update_task',
      'patent_teams_send_message',
      'patent_teams_status',
    ])
    // The deny list still applies on top of the allow list.
    expect(captured?.toolFilter.deny).toContain('patent_teams_create')
  })

  it('keeps every denied name even when the captain scope does not list it yet', async () => {
    const ctx = new Context()
    const filters: { allow?: string[]; deny: string[] }[] = []
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider(),
      startActivation: async (spec: { toolFilter: { allow?: string[]; deny: string[] } }) => {
        filters.push(spec.toolFilter)
        return { childId: SessionId('child-1'), messageId: 'msg-1' }
      },
    }) as never)
    const captain = makeCaptain('captain-1')
    captain.ctx.provide('tools', {
      restrictableNames: () => new Set(['read', 'bash', 'mcp__cnlaw__search', 'patent_teams_create']),
    } as never)
    const member: TeamMember = { ...validMember, id: '' }
    await spawnMember(ctx, config, { provider: 'p', model: 'm' }, captain, makeTeam(), member, 'state', new AbortController().signal)

    expect(member.id).toBe('child-1')
    expect(filters).toHaveLength(1)
    expect(filters[0]?.deny).toEqual([...MEMBER_DENIED_TOOLS])
    expect(filters[0]?.allow).toContain('read')
  })

  it('rethrows a start failure', async () => {
    const ctx = new Context()
    let calls = 0
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider(),
      startActivation: async () => {
        calls += 1
        throw new Error('provider exploded')
      },
    }) as never)
    const captain = makeCaptain('captain-1')
    captain.ctx.provide('tools', {
      restrictableNames: () => new Set(['read', 'bash', 'mcp__cnlaw__search']),
    } as never)
    const member: TeamMember = { ...validMember, id: '' }

    await expect(spawnMember(
      ctx, config, { provider: 'p', model: 'm' }, captain, makeTeam(), member, 'state', new AbortController().signal,
    )).rejects.toThrow('provider exploded')
    expect(calls).toBe(1)
  })

  it('passes the configured maxDepth through', async () => {
    const ctx = new Context()
    let captured: { maxDepth?: number } | undefined
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider(),
      startActivation: async (spec: never) => {
        captured = spec
        return { childId: SessionId('child-1'), messageId: 'msg-1' }
      },
    }) as never)
    const member: TeamMember = { ...validMember, id: '' }
    await spawnMember(ctx, { provider: 'spawn', maxDepth: 2 }, { provider: 'p', model: 'm' }, makeCaptain('captain-1'), makeTeam(), member, 'state', new AbortController().signal)
    expect(captured!.maxDepth).toBe(2)
  })

  it('fails loud when the provider is not registered', async () => {
    const ctx = new Context()
    ctx.provide('subagents', makeSubagentsStub({ getProvider: () => undefined, list: () => [] }) as never)
    const member: TeamMember = { ...validMember, id: '' }
    await expect(spawnMember(ctx, config, { provider: 'p', model: 'm' }, makeCaptain('captain-1'), makeTeam(), member, 'state', new AbortController().signal))
      .rejects.toThrow(/no subagent provider "spawn" is registered/)
  })

  it('fails loud when the provider lacks continuable support', async () => {
    const ctx = new Context()
    const p = provider()
    Reflect.deleteProperty(p, 'continuable')
    ctx.provide('subagents', makeSubagentsStub({ getProvider: () => p }) as never)
    const member: TeamMember = { ...validMember, id: '' }
    await expect(spawnMember(ctx, config, { provider: 'p', model: 'm' }, makeCaptain('captain-1'), makeTeam(), member, 'state', new AbortController().signal))
      .rejects.toThrow(/does not support continuable members/)
  })

  it('fails loud when the provider cannot apply a persona', async () => {
    const ctx = new Context()
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider({
        capabilities: { persona: false, toolFilter: true, agentPreset: false, depthLimit: false, agentOptions: false },
      }),
    }) as never)
    const member: TeamMember = { ...validMember, id: '' }
    await expect(spawnMember(ctx, config, { provider: 'p', model: 'm' }, makeCaptain('captain-1'), makeTeam(), member, 'state', new AbortController().signal))
      .rejects.toThrow(/cannot apply a member persona/)
  })

  it('fails loud when the provider cannot restrict captain-only tools', async () => {
    const ctx = new Context()
    ctx.provide('subagents', makeSubagentsStub({
      getProvider: () => provider({
        capabilities: { persona: true, toolFilter: false, agentPreset: false, depthLimit: false, agentOptions: true },
      }),
    }) as never)
    const member: TeamMember = { ...validMember, id: '' }
    await expect(spawnMember(ctx, config, { provider: 'p', model: 'm' }, makeCaptain('captain-1'), makeTeam(), member, 'state', new AbortController().signal))
      .rejects.toThrow(/cannot restrict captain-only tools/)
  })
})

describe('deliverToMember and interruptMember', () => {
  it('delivers a message and reports success', async () => {
    const ctx = new Context()
    const sendMessage = vi.fn(async () => 'message-id')
    ctx.provide('subagents', { sendMessage } as never)
    const captain = makeCaptain('captain-1')
    const signal = new AbortController().signal
    const accepted = await deliverToMember(ctx, captain, 'child-1', 'work', signal)
    expect(accepted).toBe(true)
    expect(sendMessage).toHaveBeenCalledWith(
      captain,
      SessionId('child-1'),
      [{ type: 'text', text: 'work' }],
      { signal },
    )
  })

  it('reports false and warns when the send fails', async () => {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.provide('subagents', {
      sendMessage: async () => { throw new Error('member gone') },
    } as never)
    const accepted = await deliverToMember(ctx, makeCaptain('captain-1'), 'child-1', 'work', new AbortController().signal)
    expect(accepted).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('send to member child-1 failed'))
  })

  it('interrupts a member and swallows failures with a warning', () => {
    const ctx = new Context()
    const interrupt = vi.fn()
    ctx.provide('subagents', { interrupt } as never)
    const captain = makeCaptain('captain-1')
    interruptMember(ctx, captain, 'child-1')
    expect(interrupt).toHaveBeenCalledWith(SessionId('child-1'), { kind: 'ancestor', agent: captain })

    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    interrupt.mockImplementation(() => { throw new Error('no authority') })
    interruptMember(ctx, captain, 'child-2')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('interrupt of member child-2 failed'))
  })
})

describe('installRetiredMemberGuard', () => {
  interface GuardRuntime {
    listDescendants: (rootId: SessionId, signal?: AbortSignal) => Promise<Array<{ id: string }>>
    sendMessage: (sender: Agent, targetId: SessionId, content: unknown, options?: unknown) => Promise<unknown>
  }

  async function setupGuard(parent?: Agent, configuredStateDir = '.patent-teams-guard'): Promise<{
    ctx: Context
    stateDir: string
    runtime: GuardRuntime
  }> {
    const ctx = new Context()
    const stateDir = configuredStateDir
    const runtime = {
      listDescendants: vi.fn(async () => [
        { kind: 'child', id: 'retired-1', activity: 'inactive', mode: 'continuable', label: 'x', hasChildren: false, parentId: SessionId('root'), depth: 1 },
        { kind: 'child', id: 'live-1', activity: 'inactive', mode: 'continuable', label: 'y', hasChildren: false, parentId: SessionId('root'), depth: 1 },
      ]),
      sendMessage: vi.fn(async (_p: Agent, _id: SessionId, _c: unknown, _o: unknown) => 'msg'),
    }
    ctx.provide('subagents', runtime)
    ctx.provide('agents', {
      get: (id: string) => {
        if (parent === undefined) return undefined
        return id === parent.id ? parent : undefined
      },
    })
    installRetiredMemberGuard(ctx, stateDir)
    return { ctx, stateDir, runtime }
  }

  it('filters retired ids from the descendants listing that backs list_agents', async () => {
    const workspace = await tmpWorkspace()
    const captain = makeCaptain('captain-1', workspace)
    await recordRetiredMemberIds(join(workspace, '.patent-teams-guard'), ['retired-1'])
    const { runtime } = await setupGuard(captain)

    const descendants = await runtime.listDescendants(SessionId('captain-1'))
    expect(descendants.map(entry => entry.id)).toEqual(['live-1'])
  })

  it('rejects sends to retired members with a NOT_RESUMABLE error', async () => {
    const workspace = await tmpWorkspace()
    const captain = makeCaptain('captain-1', workspace)
    await recordRetiredMemberIds(join(workspace, '.patent-teams-guard'), ['retired-1'])
    const { runtime } = await setupGuard(captain)

    await expect(runtime.sendMessage(captain, SessionId('retired-1'), [{ type: 'text', text: 'x' }], {}))
      .rejects.toThrow(SubagentError)
    await expect(runtime.sendMessage(captain, SessionId('retired-1'), [{ type: 'text', text: 'x' }], {}))
      .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })

    await expect(runtime.sendMessage(captain, SessionId('live-1'), [{ type: 'text', text: 'x' }], {})).resolves.toBe('msg')
  })

  it('resolves an absolute stateDir for both retired filtering and send rejection', async () => {
    const workspace = await tmpWorkspace()
    const absoluteStateDir = await tmpWorkspace()
    const captain = makeCaptain('captain-1', workspace)
    await recordRetiredMemberIds(absoluteStateDir, ['retired-1'])
    const { runtime } = await setupGuard(captain, absoluteStateDir)

    const descendants = await runtime.listDescendants(SessionId('captain-1'))
    expect(descendants.map(entry => entry.id)).toEqual(['live-1'])
    await expect(runtime.sendMessage(captain, SessionId('retired-1'), [{ type: 'text', text: 'x' }], {}))
      .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
    await expect(runtime.sendMessage(captain, SessionId('live-1'), [{ type: 'text', text: 'x' }], {}))
      .resolves.toBe('msg')
  })

  it('does not filter when the root is offline (no retired index to read)', async () => {
    const { runtime } = await setupGuard(undefined)
    const descendants = await runtime.listDescendants(SessionId('captain-1'))
    expect(descendants.map(entry => entry.id)).toEqual(['retired-1', 'live-1'])
  })

  it('reads the retired index from the process cwd when the root has none', async () => {
    // A live root without a cwd in its session header: the guard falls back
    // to process.cwd(), where no retired index exists, so nothing is filtered
    // and a send still delegates.
    const parent = makeCaptain('parent-1')
    const cwdless = {
      ...parent,
      session: createDetachedSessionSync(parent.id, [], {
        version: SESSION_FORMAT_VERSION,
        id: parent.id,
        createdAt: Date.now(),
        isSeeded: false,
      }),
    }
    const { runtime } = await setupGuard(cwdless)
    const descendants = await runtime.listDescendants(cwdless.id)
    expect(descendants.map(entry => entry.id)).toEqual(['retired-1', 'live-1'])
    await expect(runtime.sendMessage(cwdless, SessionId('anything'), [], {})).resolves.toBe('msg')
  })

  it('restores the original implementations when the owning fiber disposes', async () => {
    const ctx = new Context()
    const stateDir = '.patent-teams-guard'
    const runtime: {
      listDescendants: unknown
      sendMessage: unknown
    } = {
      listDescendants: vi.fn(async () => []),
      sendMessage: vi.fn(async (_p: Agent, _id: SessionId, _c: unknown, _o: unknown) => 'msg'),
    }
    const originalDescendants = runtime.listDescendants
    const originalSend = runtime.sendMessage
    // The guard installs its wrappers through ctx.effect, so the originals are
    // restored when that fiber unloads.
    const fiber = ctx.plugin((scope: Context) => {
      scope.provide('subagents', runtime as never)
      scope.provide('agents', { get: () => undefined } as never)
      installRetiredMemberGuard(scope, stateDir)
    })
    await fiber
    expect(runtime.listDescendants).not.toBe(originalDescendants)
    expect(runtime.sendMessage).not.toBe(originalSend)
    await fiber.dispose()
    expect(runtime.listDescendants).toBe(originalDescendants)
    expect(runtime.sendMessage).toBe(originalSend)
  })

  it('leaves foreign replacements alone when the owning fiber disposes', async () => {
    const ctx = new Context()
    const stateDir = '.patent-teams-guard'
    const runtime: {
      listDescendants: unknown
      sendMessage: unknown
    } = {
      listDescendants: vi.fn(async () => []),
      sendMessage: vi.fn(async (_p: Agent, _id: SessionId, _c: unknown, _o: unknown) => 'msg'),
    }
    const replacement = vi.fn(async () => [])
    const fiber = ctx.plugin((scope: Context) => {
      scope.provide('subagents', runtime as never)
      scope.provide('agents', { get: () => undefined } as never)
      installRetiredMemberGuard(scope, stateDir)
    })
    await fiber
    // Another party replaces the guarded implementation before the fiber
    // unloads; the guard must not clobber the foreign replacement.
    runtime.listDescendants = replacement
    runtime.sendMessage = replacement
    await fiber.dispose()
    expect(runtime.listDescendants).toBe(replacement)
    expect(runtime.sendMessage).toBe(replacement)
  })
})

describe('memberActivity', () => {
  it('maps live direct children to their driver activity and skips deeper descendants', async () => {
    const ctx = new Context()
    ctx.provide('subagents', {
      listDescendants: async () => [
        { kind: 'child', id: 'c1', activity: 'inactive', mode: 'continuable', label: 'x', hasChildren: false, parentId: SessionId('captain-1'), depth: 1 },
        { kind: 'child', id: 'c2', activity: 'inactive', mode: 'continuable', label: 'y', hasChildren: false, parentId: SessionId('captain-1'), depth: 1 },
        { kind: 'child', id: 'c3', activity: 'inactive', mode: 'one-shot', hasChildren: false, parentId: SessionId('captain-1'), depth: 1 },
        // A member's own child stays out of the captain's member activity map.
        { kind: 'child', id: 'grandchild', activity: 'inactive', mode: 'one-shot', hasChildren: false, parentId: SessionId('c1'), depth: 2 },
      ],
    } as never)
    ctx.provide('agents', {
      get: (id: string) => (id === 'c1' ? { status: 'running' } : id === 'c2' ? { status: 'idle' } : undefined),
    } as never)
    const activity = await memberActivity(ctx, 'captain-1')
    expect([...activity.entries()]).toEqual([
      ['c1', 'running'],
      ['c2', 'idle'],
      ['c3', 'ready'],
    ])
  })

  it('marks children without a live agent as ready', async () => {
    const ctx = new Context()
    ctx.provide('subagents', {
      listDescendants: async () => [
        { kind: 'child', id: 'c1', activity: 'inactive', mode: 'continuable', label: 'x', hasChildren: false, parentId: SessionId('captain-1'), depth: 1 },
      ],
    } as never)
    ctx.provide('agents', { get: () => undefined } as never)
    const activity = await memberActivity(ctx, 'captain-1')
    expect([...activity.entries()]).toEqual([['c1', 'ready']])
  })
})
