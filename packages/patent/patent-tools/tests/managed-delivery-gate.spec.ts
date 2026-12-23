import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { type ToolCallId } from '@deepseek-ai/dsh-llm'
import PatentCase, { type Digest, type MatterId, type OperationId } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import { canonicalGateInputRef, textGateInputRef } from '@deepseek-ai/dsh-patent-case-tools'
import * as PatentRule from '@deepseek-ai/dsh-patent-rule'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { createPatentRuleManagedGate } from '../src/managed-rule-gate.ts'

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-managed-gate-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const roots: string[] = []
const contexts: Context[] = []
let sequence = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function record(kind: string, body: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: '2026-12-22T00:00:00.000Z',
    producer: producerRecord,
    body,
  }
}

function booleanTool(name: string) {
  return defineTool({
    name,
    description: name,
    parameters: {
      text: { type: 'string' },
      references: { type: 'array', items: { type: 'string' } },
      proposition: { type: 'string' },
      notice: { type: 'string' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { blocked: { type: 'boolean', required: true } },
      },
      render: () => [{ type: 'text', text: 'checked' }],
    },
    execute: async args => ({ blocked: typeof args.text === 'string' && args.text.includes('BLOCK') }),
  })
}

function buildTool() {
  return defineTool({
    name: 'build_patent_filing',
    description: 'build filing stub',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean', required: true } },
      },
      render: () => [{ type: 'text', text: 'built' }],
    },
    execute: async () => ({ ok: true }),
  })
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-managed-gate-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-managed-gate-device-'))
  roots.push(workspace, deviceRoot)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  await ctx.plugin(PatentCasePolicy, { workspaces: [workspace] })
  await ctx.plugin(PatentRule, {
    rulesDir: '',
    deliveryGate: [{ tool: 'build_patent_filing', requires: ['rule_check', 'law_verify'] }],
  })
  ctx.provide('patentRuleManagedGate', createPatentRuleManagedGate(ctx))
  ctx.tools.register(booleanTool('rule_check'))
  ctx.tools.register(booleanTool('law_verify'))
  ctx.tools.register(buildTool())
  ctx.patentCasePolicy.registerManagedPureComputeTool('rule_check')
  ctx.patentCasePolicy.registerManagedPureComputeTool('law_verify')
  ctx.patentCasePolicy.registerManagedTool('build_patent_filing')
  const host = createCaseHostWriter(ctx.patentCase)
  sequence += 1
  const create = await ctx.patentCase.beginOperation({
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.create',
  })
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const makeAgent = (id: string) => ctx.agentLoop.create(
    brandString<SessionId>(id),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
  const bound = await makeAgent('managed-gate-agent')
  const legacy = await makeAgent('legacy-gate-agent')
  await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
  return { ctx, workspace, bound, legacy }
}

async function call(
  ctx: Context,
  name: string,
  args: Record<string, unknown>,
  agent: Agent,
  callId: string,
) {
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: brandString<ToolCallId>(callId),
      name,
      arguments: JSON.stringify(args),
    }],
    agent,
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error('probe returned no result')
  return result
}

describe('managed delivery gate', () => {
  it('binds check results to managed validation records and bypasses the legacy session ledger', async () => {
    const { ctx, workspace, bound } = await fixture()
    expect(await call(ctx, 'rule_check', { text: 'draft text', notice: '驳回理由' }, bound, 'bound-rule')).toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { text: 'draft text', proposition: '创造性' }, bound, 'bound-law'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    expect(validations).toHaveLength(2)
    expect(validations.find(item => item.capability === 'patent.rule_check')).toMatchObject({
      outcome: 'passed',
      conditions: [],
      inputRefs: [textGateInputRef('text', 'draft text'), textGateInputRef('notice', '驳回理由')].sort(),
    })
    const law = validations.find(item => item.capability === 'patent.law_verify')
    expect(law).toMatchObject({ outcome: 'passed', conditions: [] })
    expect(law?.inputRefs).toContain(textGateInputRef('text', 'draft text'))
    expect(law?.inputRefs.some(ref => ref.startsWith('proposition:sha256:'))).toBe(true)

    const built = await call(ctx, 'build_patent_filing', {}, bound, 'bound-build')
    expect(built.isError, JSON.stringify(built)).toBe(false)
  })

  it('stores blocked checks without letting them satisfy a delivery and keeps the legacy gate for unbound sessions', async () => {
    const { ctx, workspace, bound, legacy } = await fixture()
    expect(await call(ctx, 'rule_check', { text: 'BLOCK text' }, bound, 'bound-block'))
      .toMatchObject({ isError: false, value: { blocked: true } })
    expect(await call(ctx, 'law_verify', { references: ['专利法第22条'] }, bound, 'bound-law-refs'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    const blocked = validations.find(item => item.capability === 'patent.rule_check')
    expect(blocked).toMatchObject({ outcome: 'failed', conditions: ['blocked'] })
    const refs = validations.find(item => item.capability === 'patent.law_verify')
    expect(refs?.inputRefs).toContain(canonicalGateInputRef('references', ['专利法第22条']))

    const legacyDenied = await call(ctx, 'build_patent_filing', {}, legacy, 'legacy-build-denied')
    expect(legacyDenied).toMatchObject({ isError: true })
    expect(JSON.stringify(legacyDenied)).toContain('rule_check')
    expect(await call(ctx, 'rule_check', { text: 'draft text' }, legacy, 'legacy-rule'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { references: ['专利法第22条'] }, legacy, 'legacy-law'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'build_patent_filing', {}, legacy, 'legacy-build-ok'))
      .toMatchObject({ isError: false })
  })
})
