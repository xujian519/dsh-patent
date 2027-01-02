import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { readApprovalReceipt } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildInsightConfirmationPayload } from '@deepseek-ai/dsh-patent-core'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  createRecordInsightConfirmationTool,
  INSIGHT_CONFIRMATION_QUESTION_MAX_CHARS,
  type RecordInsightConfirmationDeps,
} from '../src/tool/record-insight-confirmation.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'
afterEach(disposeTrackedContexts)
/** 发明认知确认凭证工具：宿主审批、签发、拒绝路径与审批文案完整性。 */
const signal = new AbortController().signal
const TEST_KEY = 'test-insight-key'
const agent = { id: SessionId('agent-1') } as NonNullable<ToolExecutionInput['agent']>
const SOURCE = '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动，从而提高换热效率。'
const TRIPLES = [
  { id: 'T1', problem: '有限空间内换热效率不足', features: ['夹套内设置螺旋形通道'], effects: ['提高有限空间内的换热效率'] },
  { id: 'T2', problem: '清洗不便', insight: '可拆内芯便于清洗', parentId: 'T1', features: ['可拆内芯'], effects: ['便于清洗'] },
]
const CANDIDATES = [{
  candidate_id: 'C1',
  source_unit_id: 'T1',
  target: { kind: 'fill-insight', unit_id: 'T1' },
  insight: '以螺旋流道组织换热介质',
  problem: '有限空间内换热效率不足',
  features: ['夹套内设置螺旋形通道'],
  effects: ['提高有限空间内的换热效率'],
}]
function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}
async function ctxWith(raw: RecordInsightConfirmationDeps = {}): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createRecordInsightConfirmationTool({
    allowCasePath: true,
    issuer: 'dsh-host',
    approvalKey: TEST_KEY,
    ...raw,
  }))
  return ctx
}
function approvalOf(outcome: ApprovalOutcome): { policyOf: () => 'ask'; request: () => Promise<ApprovalOutcome> } {
  return { policyOf: () => 'ask' as const, request: async () => outcome }
}
function storedRef(caseDir: string): string {
  const file = readdirSync(join(caseDir, 'artifacts')).find(name => name.startsWith('insight_confirmation@'))
  if (file === undefined) throw new Error('expected a stored insight_confirmation artifact')
  return file.replace(/\.json$/u, '')
}
describe('record_insight_confirmation', () => {
  it('宿主放行后签发凭证、写入内容寻址存储并返回晋升快照', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    const reasons: string[] = []
    const ctx = await ctxWith({
      cwd: caseDir,
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async (request) => {
          reasons.push(request.reason ?? '')
          return 'allowed-once'
        },
      }),
      now: () => new Date('2027-01-02T01:02:03.000Z'),
    })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri1'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: TRIPLES, unit_ids: ['T2'], candidates: CANDIDATES },
      })
      expect(result.isError).toBe(false)
      const ref = storedRef(caseDir)
      expect(ref).toMatch(/^insight_confirmation@[0-9a-f]{64}$/)
      expect(text(result)).toContain(ref)
      expect(text(result)).toContain('晋升后 PFIE 快照')
      const envelope = await readApprovalReceipt(caseDir, ref, TEST_KEY, 'insight_confirmation')
      expect(envelope.receipt).toMatchObject({
        scope: 'insight-confirmation',
        decision: 'approved',
        issuer: 'dsh-host',
        reviewer: 'user',
        reviewedAt: '2027-01-02T01:02:03.000Z',
        confirmedUnits: [{ unitId: 'T2', insight: '可拆内芯便于清洗' }],
      })
      expect(reasons[0]).toContain('节点 T2')
      expect(reasons[0]).toContain('问题「清洗不便」')
      expect(reasons[0]).toContain(`为案件 ${caseDir}`)
      expect(reasons[0]).toContain('pfeDigest=')
      expect(reasons[0]).toContain('sourceDigest=')
      expect(reasons[0]).toContain('可拆内芯便于清洗')
      expect(reasons[0]).toContain('候选 C1')
      expect(reasons[0]).toContain('以螺旋流道组织换热介质')
      expect(reasons[0]).toContain('问题「有限空间内换热效率不足」')
      expect(reasons[0]).toContain('特征：夹套内设置螺旋形通道')
      expect(reasons[0]).toContain('效果：提高有限空间内的换热效率')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('仅采纳候选时可签发，原文按去掉首尾空白后的摘要绑定', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    const ctx = await ctxWith({
      cwd: caseDir,
      approval: () => approvalOf('allowed-once'),
    })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri1b'),
        name: 'record_insight_confirmation',
        agent,
        arguments: {
          case_id: caseDir,
          text: `  ${SOURCE}\n`,
          pfe_triples: TRIPLES,
          unit_ids: [],
          candidates: [CANDIDATES[0]],
        },
      })
      expect(result.isError).toBe(false)
      expect(text(result)).toContain('晋升后 PFIE 快照')
      const envelope = await readApprovalReceipt(caseDir, storedRef(caseDir), TEST_KEY, 'insight_confirmation')
      const expected = buildInsightConfirmationPayload({ triples: TRIPLES, sourceText: SOURCE, unitIds: ['T2'] })
      if (!expected.ok) throw new Error(expected.reason)
      expect(envelope.receipt).toMatchObject({
        scope: 'insight-confirmation',
        sourceDigest: expected.value.sourceDigest,
        confirmedUnits: [],
      })
      if (envelope.receipt.scope === 'insight-confirmation') {
        expect(envelope.receipt.acceptedCandidates.map(candidate => candidate.candidateId)).toEqual(['C1'])
      }
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('审批拒绝时失败且不写凭证', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, approval: () => approvalOf('rejected') })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri2'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: TRIPLES, unit_ids: ['T2'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('未放行')
      expect(existsSync(join(caseDir, 'artifacts'))).toBe(false)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('缺少签发方、签名密钥或审批服务时失败', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    const noIssuer = await ctxWith({ cwd: caseDir, issuer: '', approval: () => approvalOf('allowed-once') })
    try {
      const missing = await executeToolFixture(noIssuer, {
        signal,
        callId: ToolCallId('ri3'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: TRIPLES, unit_ids: ['T2'] },
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('Config.pfieInsightConfirmationIssuer')
      const noKey = await ctxWith({ cwd: caseDir, approvalKey: '', approval: () => approvalOf('allowed-once') })
      const missingKey = await executeToolFixture(noKey, {
        signal,
        callId: ToolCallId('ri3b'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: TRIPLES, unit_ids: ['T2'] },
      })
      expect(missingKey.isError).toBe(true)
      expect(text(missingKey)).toContain('Config.pfieInsightConfirmationKey')
      const noService = await ctxWith({ cwd: caseDir })
      const unavailable = await executeToolFixture(noService, {
        signal,
        callId: ToolCallId('ri4'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: TRIPLES, unit_ids: ['T2'] },
      })
      expect(unavailable.isError).toBe(true)
      expect(text(unavailable)).toContain('未挂载审批服务')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('清单超出问题长度上限时在提问前失败且不截断', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    let asked = 0
    const ctx = await ctxWith({
      cwd: caseDir,
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async () => {
          asked += 1
          return 'allowed-once'
        },
      }),
    })
    try {
      const longInsight = '长'.repeat(INSIGHT_CONFIRMATION_QUESTION_MAX_CHARS + 1)
      const triples = [{ id: 'T1', problem: '问题', insight: longInsight, features: ['f'], effects: ['e'] }]
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri5'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: triples, unit_ids: ['T1'] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('待确认清单过长')
      expect(asked).toBe(0)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('非法候选与非法 PFIE 输入在审批前被拒绝', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-insight-tool-'))
    let asked = 0
    const ctx = await ctxWith({
      cwd: caseDir,
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async () => {
          asked += 1
          return 'allowed-once'
        },
      }),
    })
    try {
      const badCandidate = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri6'),
        name: 'record_insight_confirmation',
        agent,
        arguments: {
          case_id: caseDir,
          text: SOURCE,
          pfe_triples: TRIPLES,
          unit_ids: [],
          candidates: [{ ...CANDIDATES[0], target: { kind: 'fill-insight', unit_id: 'T2' } }],
        },
      })
      expect(badCandidate.isError).toBe(true)
      expect(text(badCandidate)).toContain('已有发明认知')
      const duplicateFill = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri6b'),
        name: 'record_insight_confirmation',
        agent,
        arguments: {
          case_id: caseDir,
          text: SOURCE,
          pfe_triples: TRIPLES,
          unit_ids: [],
          candidates: [CANDIDATES[0], { ...CANDIDATES[0], candidate_id: 'C2', insight: '另一种说法' }],
        },
      })
      expect(duplicateFill.isError).toBe(true)
      expect(text(duplicateFill)).toContain('重复指向 fill-insight 目标')
      const missingProblem = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri6c'),
        name: 'record_insight_confirmation',
        agent,
        arguments: {
          case_id: caseDir,
          text: SOURCE,
          pfe_triples: TRIPLES,
          unit_ids: [],
          candidates: [{ candidate_id: 'C3', source_unit_id: 'T1', target: { kind: 'new-unit' }, insight: '新节点认知' }],
        },
      })
      expect(missingProblem.isError).toBe(true)
      expect(text(missingProblem)).toContain('缺少非空 problem')
      const badTriples = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('ri7'),
        name: 'record_insight_confirmation',
        agent,
        arguments: { case_id: caseDir, text: SOURCE, pfe_triples: [{ id: 'T1' }], unit_ids: ['T1'] },
      })
      expect(badTriples.isError).toBe(true)
      expect(asked).toBe(0)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
