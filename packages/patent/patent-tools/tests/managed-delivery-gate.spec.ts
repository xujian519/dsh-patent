import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { type ToolCallId } from '@deepseek-ai/dsh-llm'
import PatentCase, { type Digest, type MatterId, type OperationId } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import { canonicalGateInputRef, textGateInputRef } from '@deepseek-ai/dsh-patent-case-tools'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import * as PatentRule from '@deepseek-ai/dsh-patent-rule'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { assertManagedFilingInputChecks } from '../src/managed-gate.ts'
import { createPatentRuleManagedGate } from '../src/managed-rule-gate.ts'
import { createRuleCheckTool } from '../src/tool/rule-check.ts'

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
        properties: {
          blocked: { type: 'boolean', required: true },
          findings: { type: 'array' },
          unrecognized: { type: 'array' },
        },
      },
      render: () => [{ type: 'text', text: 'checked' }],
    },
    execute: async (args) => {
      const text = typeof args.text === 'string' ? args.text : ''
      const blocked = text.includes('BLOCK')
      if (text.includes('EMPTY_LAW')) return { blocked, findings: [], unrecognized: [] }
      if (text.includes('UNRECOGNIZED_LAW')) return { blocked, findings: [], unrecognized: ['第22条'] }
      if (text.includes('UNVERIFIED_LAW')) {
        return { blocked, findings: [{ raw: '专利法第22条', decision: 'unverified' }], unrecognized: [] }
      }
      return {
        blocked,
        findings: blocked ? [] : [{ raw: '专利法第22条', decision: 'valid' }],
        unrecognized: [],
      }
    },
  })
}

function buildTool(checkInput?: () => Promise<void>) {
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
    execute: async () => {
      if (checkInput !== undefined) await checkInput()
      return { ok: true }
    },
  })
}

async function gateScope(ctx: Context, workspace: string) {
  const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
  return {
    restrictionGeneration: projection.restrictionGeneration,
    async readGateValidations() {
      const current = await ctx.patentCase.readCaseProjection(workspace, matterId)
      return current.records.flatMap(state =>
        state.status === 'valid' && state.record.kind === 'case.validation'
          ? [{ recordId: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body }]
          : [])
    },
  }
}

async function fixture(buildDraft?: SpecDraft) {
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
  ctx.tools.register(createRuleCheckTool())
  ctx.tools.register(booleanTool('law_verify'))
  ctx.tools.register(buildTool(
    buildDraft === undefined
      ? undefined
      : async () => assertManagedFilingInputChecks(await gateScope(ctx, workspace), buildDraft),
  ))
  ctx.patentCasePolicy.registerManagedToolDeclaration({
    name: 'rule_check',
    owner: 'test',
    category: 'pure-compute',
    caseAccess: 'none',
    baseRevisionMode: 'none',
  })
  ctx.patentCasePolicy.registerManagedToolDeclaration({
    name: 'law_verify',
    owner: 'test',
    category: 'pure-compute',
    caseAccess: 'none',
    baseRevisionMode: 'none',
  })
  ctx.patentCasePolicy.registerManagedToolDeclaration({
    name: 'build_patent_filing',
    owner: 'test',
    category: 'managed-write',
    caseAccess: 'write',
    resourceDomain: 'patent.filing.draft',
    baseRevisionMode: 'current-head',
    parseRequest: () => ({
      kind: 'managed-operation',
      action: 'filing.review',
      targetDomainType: 'patent.filing.draft',
    }),
  })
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
  const makeAgent = (id: string) => createTestAgent(ctx,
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

async function ruleValidations(ctx: Context, workspace: string) {
  const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
  return projection.records.flatMap(state =>
    state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    .filter(item => item.capability === 'patent.rule_check')
}

describe('managed delivery gate', () => {
  it('binds check results to managed validation records and bypasses the legacy session ledger', async () => {
    const { ctx, workspace, bound } = await fixture()
    expect(await call(ctx, 'rule_check', { text: 'draft text', scope: 'patent-drafting' }, bound, 'bound-rule'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { text: 'draft text', proposition: '创造性' }, bound, 'bound-law'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    expect(validations).toHaveLength(2)
    expect(validations.find(item => item.capability === 'patent.rule_check')).toMatchObject({
      outcome: 'passed',
      conditions: [],
      inputRefs: [
        textGateInputRef('text', 'draft text'),
        textGateInputRef('scope', 'patent-drafting'),
      ].sort(),
    })
    const law = validations.find(item => item.capability === 'patent.law_verify')
    expect(law).toMatchObject({ outcome: 'passed', conditions: [] })
    expect(law?.inputRefs).toContain(textGateInputRef('text', 'draft text'))
    expect(law?.inputRefs.some(ref => ref.startsWith('proposition:sha256:'))).toBe(true)

    const built = await call(ctx, 'build_patent_filing', {}, bound, 'bound-build')
    expect(built.isError, JSON.stringify(built)).toBe(false)
  })

  it('blocks a zero-citation draft at the full managed filing input gate', async () => {
    const draft: SpecDraft = {
      meta: {
        caseNumber: 'CN2026-0001',
        title: '一种装置',
        applicant: '示例申请人',
        inventor: '示例发明人',
        agent: '示例代理',
        date: '2026-12-22',
      },
      claims: ['一种装置，其特征在于，包括本体。'],
      abstract: ['摘要正文。'],
      figureFiles: [],
      sections: {
        technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域（EMPTY_LAW）。' }],
        background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
        summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
        drawingDescriptions: [],
        embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
      },
    }
    const { ctx, workspace, bound } = await fixture(draft)
    const text = filingTextsFromDraft(draft).text
    expect(text).toContain('EMPTY_LAW')
    expect(await call(ctx, 'rule_check', { text, scope: 'patent-drafting' }, bound, 'zero-rule'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { text }, bound, 'zero-law'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    expect(validations.find(item =>
      item.capability === 'patent.law_verify' && item.inputRefs.includes(textGateInputRef('text', text))))
      .toMatchObject({ outcome: 'not_assessed', conditions: ['no-verified-citations'] })

    const blocked = await call(ctx, 'build_patent_filing', {}, bound, 'zero-build')
    expect(blocked).toMatchObject({ isError: true, error: { info: { code: 'DEPENDENCY_STALE' } } })
    const detail = JSON.stringify(blocked)
    expect(detail).toContain('law_verify 记录已失效')
    expect(detail).toContain('outcome')
    expect(detail).toContain('conditions')
  })

  it('records zero-citation or unrecognized law_verify results as not assessed', async () => {
    const { ctx, workspace, bound } = await fixture()
    expect(await call(ctx, 'law_verify', { text: 'EMPTY_LAW' }, bound, 'bound-law-empty')).toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { text: 'UNRECOGNIZED_LAW' }, bound, 'bound-law-unrecognized'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    const empty = validations.find(item =>
      item.capability === 'patent.law_verify' && item.inputRefs.includes(textGateInputRef('text', 'EMPTY_LAW')))
    expect(empty).toMatchObject({
      outcome: 'not_assessed',
      conditions: ['no-verified-citations'],
    })
    const unrecognized = validations.find(item =>
      item.capability === 'patent.law_verify' && item.inputRefs.includes(textGateInputRef('text', 'UNRECOGNIZED_LAW')))
    expect(unrecognized).toMatchObject({
      outcome: 'not_assessed',
      conditions: ['no-verified-citations', 'unrecognized-citations'],
    })
    expect(await call(ctx, 'law_verify', { text: 'UNVERIFIED_LAW' }, bound, 'bound-law-unverified'))
      .toMatchObject({ isError: false })
    const after = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const afterValidations = after.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    const nonValid = afterValidations.find(item =>
      item.capability === 'patent.law_verify' && item.inputRefs.includes(textGateInputRef('text', 'UNVERIFIED_LAW')))
    expect(nonValid).toMatchObject({
      outcome: 'not_assessed',
      conditions: ['non-valid-citations'],
    })
  })

  it('records a default-scope rule_check as not assessed for the filing gate', async () => {
    const { ctx, workspace, bound } = await fixture()
    expect(await call(ctx, 'rule_check', { text: 'draft text' }, bound, 'bound-default-scope'))
      .toMatchObject({ isError: false, value: { scope: 'patent', blocked: false } })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    const rule = validations.find(item => item.capability === 'patent.rule_check')
    expect(rule).toMatchObject({ outcome: 'not_assessed', conditions: ['insufficient-scope'] })
    expect(rule?.inputRefs).toContain(textGateInputRef('scope', 'patent'))
    expect(rule?.inputRefs).not.toContain(textGateInputRef('scope', 'patent-drafting'))
  })

  it('marks rule_check results passed for every scope that covers the filing-drafting domains', async () => {
    const { ctx, workspace, bound } = await fixture()
    const scopes = [
      'patent-drafting',
      'patent-full',
      'patent-electrical',
      'patent-mechanical',
      'patent-software',
      'patent-chemical',
      'patent-medical',
      'patent-legal',
    ] as const
    for (const [index, scope] of scopes.entries()) {
      const callId = `scope-pass-${String(index)}`
      const result = await call(ctx, 'rule_check', { text: 'draft text', scope }, bound, callId)
      expect(result, scope).toMatchObject({ isError: false, value: { scope, blocked: false } })
      if (scope !== 'patent-drafting') {
        // Full-asset scopes evaluate the office-action response pack, so its dual-input
        // rules are listed as skipped; their domain is outside the drafting domains.
        expect(result, scope).toMatchObject({
          value: { dualInputSkipped: ['PR-OA-008', 'PR-OA-009'] },
        })
      }
      const rule = (await ruleValidations(ctx, workspace))
        .filter(item => item.inputRefs.includes(textGateInputRef('scope', scope)))
        .at(-1)
      expect(rule, scope).toMatchObject({ outcome: 'passed', conditions: [] })
      expect(rule?.inputRefs, scope).toEqual(expect.arrayContaining([
        textGateInputRef('text', 'draft text'),
        textGateInputRef('scope', 'patent-drafting'),
      ]))
    }
  })

  it('keeps a full-scope rule_check passed when the notice yields no rejection grounds', async () => {
    const { ctx, workspace, bound } = await fixture()
    const result = await call(ctx, 'rule_check', {
      text: 'draft text',
      scope: 'patent-full',
      notice: '驳回理由',
    }, bound, 'bound-full-bad-notice')
    expect(result).toMatchObject({ isError: false })
    expect(result).toMatchObject({
      value: { dualInputSkipped: ['PR-OA-008', 'PR-OA-009'], dualInputNoticeIssue: '通知书未识别到驳回理由' },
    })
    const rule = (await ruleValidations(ctx, workspace))
      .filter(item => item.inputRefs.includes(textGateInputRef('scope', 'patent-full')))
      .at(-1)
    expect(rule).toMatchObject({ outcome: 'passed', conditions: [] })
  })

  it('marks a full-scope rule_check with an assessed notice as passed', async () => {
    const { ctx, workspace, bound } = await fixture()
    const result = await call(ctx, 'rule_check', {
      text: 'draft text',
      scope: 'patent-full',
      notice: '权利要求1不具备创造性',
    }, bound, 'bound-full-notice')
    expect(result).toMatchObject({ isError: false })
    const value = (result as { value?: Record<string, unknown> }).value
    expect(value?.['dualInputSkipped']).toBeUndefined()
    const rule = (await ruleValidations(ctx, workspace))
      .filter(item => item.inputRefs.includes(textGateInputRef('scope', 'patent-full')))
      .at(-1)
    expect(rule).toMatchObject({ outcome: 'passed', conditions: [] })
    expect(rule?.inputRefs).toEqual(expect.arrayContaining([
      textGateInputRef('text', 'draft text'),
      textGateInputRef('scope', 'patent-full'),
      textGateInputRef('scope', 'patent-drafting'),
    ]))
  })

  it('stores blocked checks without letting them satisfy a delivery and keeps the legacy gate for unbound sessions', async () => {
    const { ctx, workspace, bound, legacy } = await fixture()
    expect(await call(ctx, 'rule_check', {
      text: '本案占位号为 CN20XX。',
      scope: 'patent-full',
    }, bound, 'bound-block')).toMatchObject({ isError: false, value: { blocked: true } })
    expect(await call(ctx, 'law_verify', { text: 'BLOCK' }, bound, 'bound-law-block'))
      .toMatchObject({ isError: false, value: { blocked: true } })
    expect(await call(ctx, 'law_verify', { references: ['专利法第22条'] }, bound, 'bound-law-refs'))
      .toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const validations = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    const blocked = validations.find(item => item.capability === 'patent.rule_check')
    expect(blocked).toMatchObject({ outcome: 'failed', conditions: ['blocked'] })
    const lawBlocked = validations.find(item =>
      item.capability === 'patent.law_verify' && item.inputRefs.includes(textGateInputRef('text', 'BLOCK')))
    expect(lawBlocked).toMatchObject({ outcome: 'failed', conditions: ['blocked'] })
    const refs = validations.find(item =>
      item.capability === 'patent.law_verify'
      && item.inputRefs.includes(canonicalGateInputRef('references', ['专利法第22条'])))
    expect(refs?.inputRefs).toContain(canonicalGateInputRef('references', ['专利法第22条']))

    const legacyDenied = await call(ctx, 'build_patent_filing', {}, legacy, 'legacy-build-denied')
    expect(legacyDenied).toMatchObject({ isError: true })
    expect(JSON.stringify(legacyDenied)).toContain('rule_check')
    expect(await call(ctx, 'rule_check', { text: 'draft text', scope: 'patent-drafting' }, legacy, 'legacy-rule'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'law_verify', { references: ['专利法第22条'] }, legacy, 'legacy-law'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, 'build_patent_filing', {}, legacy, 'legacy-build-ok'))
      .toMatchObject({ isError: false })
  })
})
