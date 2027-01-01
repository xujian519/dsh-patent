import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { CaseId, ComponentId, DrawingArtifact, FigureId } from '@deepseek-ai/dsh-patent-core'
import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import {
  createScopedApprovalReceiptVerifier,
  getArtifact,
  putContentAddressed,
  readApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildFigureAcceptanceFile, parseFigureAcceptanceJson } from '../src/figure/acceptance.ts'
import { buildLegacyDrawingArtifact } from '../src/figure/artifact.ts'
import { figurePlanDigest } from '../src/figure/plan.ts'
import type { FigurePlanDraft } from '../src/figure/plan.ts'
import { createRecordFigureReviewTool } from '../src/tool/record-figure-review.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'
import { createMemoryFigurePort, seedManagedPdirArtifact } from './managed-scope-fixture.ts'

afterEach(disposeTrackedContexts)

/** 审批签发工具：宿主审批、部署签发方、验收回填与拒绝路径。 */

const signal = new AbortController().signal
const hex = (char: string) => char.repeat(64)
const agent = { id: SessionId('agent-1') } as NonNullable<ToolExecutionInput['agent']>

/** 工具执行结果里的可见文本。 */
function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/** 只挂本次工具的运行时。 */
async function ctxWith(rawOptions: Parameters<typeof createRecordFigureReviewTool>[0] = {}): Promise<Context> {
  const base = { allowCasePath: true, ...rawOptions }
  const options = rawOptions.issuer === undefined || rawOptions.approvalKey !== undefined
    ? base
    : { ...base, approvalKey: TEST_KEY }
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createRecordFigureReviewTool(options))
  return ctx
}

/** 固定返回一个审批结论的提供方。 */
function approvalOf(outcome: ApprovalOutcome) {
  return {
    policyOf: () => 'ask' as const,
    request: async () => outcome,
  }
}

/** 构造并写出一个单图验收文件。 */
function acceptanceFixture(caseDir: string): { path: string; artifactDigest: string } {
  const artifact = buildLegacyDrawingArtifact({
    caseId: caseDir as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: { ref: 'input.json', sha256: hex('1'), mediaType: 'application/json' },
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    figureSourceDigest: hex('1'),
    configDigest: hex('e'),
    ruleVersion: '1',
    checkedSvgSha256: hex('2'),
    deliveredSvgSha256: hex('2'),
  })
  const file = buildFigureAcceptanceFile({
    artifact,
    renderReport: {
      textCount: 0,
      labelGaps: [],
      strokeWidthMm: [],
      orientationDeg: [],
      findings: [],
    },
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
  })
  const path = join(caseDir, 'figure-acceptance.json')
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`)
  return { path, artifactDigest: artifact.digests.artifactDigest }
}

/** 测试用部署签名密钥；ctxWith 默认注入，读取方需用同一把。 */
const TEST_KEY = 'test-deployment-key'

/** 找到案件中唯一的审批信封引用。 */
function storedReceiptRef(caseDir: string): string {
  const file = readdirSync(join(caseDir, 'artifacts')).find(name => name.startsWith('figure_review@'))
  if (file === undefined) throw new Error('expected a stored figure_review artifact')
  return file.replace(/\.json$/u, '')
}

/** 一份可审批的规划；caseId 与工具入参保持一致。 */
function planFixture(caseDir: string): FigurePlanDraft {
  return {
    version: 1,
    caseId: caseDir as CaseId,
    applicationType: 'invention',
    items: [{
      figureNumber: 1,
      typeId: 'mechanical.section',
      purpose: '表示壳体与端盖的装配关系',
      components: ['housing' as ComponentId],
      views: [{ kind: 'section', name: 'A-A' }],
      rationale: '权利要求 1 的密封结构需要剖面表达',
    }],
    excluded: [{ typeId: 'appearance.view', reason: '本案请求保护结构，不保护外观' }],
  }
}

describe('record_figure_review', () => {
  it('signs a plan receipt after the host approval and stores it by content', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const reasons: string[] = []
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async (request) => {
          reasons.push(request.reason ?? '')
          return 'allowed-once'
        },
      }),
      now: () => new Date('2026-12-05T01:02:03.000Z'),
    })
    try {
      const plan = planFixture(caseDir)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf1'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan },
      })
      expect(result.isError).toBe(false)
      const ref = storedReceiptRef(caseDir)
      expect(text(result)).toContain(ref)
      expect(text(result)).toContain(figurePlanDigest(plan))
      const envelope = await readApprovalReceipt(caseDir, ref, TEST_KEY)
      expect(envelope.receipt).toMatchObject({
        scope: 'figure-plan',
        planDigest: figurePlanDigest(plan),
        issuer: 'dsh-host',
        decision: 'approved',
        reviewedAt: '2026-12-05T01:02:03.000Z',
      })
      expect(reasons[0]).toContain('图1 mechanical.section：表示壳体与端盖的装配关系')
      expect(reasons[0]).toContain('排除 appearance.view：本案请求保护结构，不保护外观')
      expect(reasons[0]).toContain('规划审批只确认图号、图型与表达目的')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('shows planned content and source in the approval question', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const reasons: string[] = []
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async (request) => {
          reasons.push(request.reason ?? '')
          return 'allowed-once'
        },
      }),
    })
    try {
      const base = planFixture(caseDir)
      const plan = {
        ...base,
        items: base.items.map(item => ({ ...item, content: 'structure' as const, source: 'vector' as const })),
      }
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf-plan-details'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan },
      })
      expect(result.isError).toBe(false)
      expect(reasons[0]).toContain('图1 mechanical.section（内容 structure，来源 vector）：')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('signs a plan that excludes nothing', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const plan = { ...planFixture(caseDir), excluded: [] }
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf14'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan },
      })
      expect(result.isError).toBe(false)
      expect(text(result)).toContain(figurePlanDigest(plan))
      const envelope = await readApprovalReceipt(caseDir, storedReceiptRef(caseDir), TEST_KEY)
      expect(envelope.receipt).toMatchObject({ scope: 'figure-plan', planDigest: figurePlanDigest(plan) })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('does not sign when the host rejects the review', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('rejected') })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf2'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan: planFixture(caseDir) },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('未放行')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('fails loud without a deployment issuer or approval service', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    try {
      const noIssuer = await ctxWith({ cwd: caseDir, approval: () => approvalOf('allowed-once') })
      const missing = await executeToolFixture(noIssuer, {
        signal,
        callId: ToolCallId('rf3'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('Config.figureApprovalIssuer')

      const noService = await ctxWith({ cwd: caseDir, issuer: 'dsh-host' })
      const unavailable = await executeToolFixture(noService, {
        signal,
        callId: ToolCallId('rf4'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(unavailable.isError).toBe(true)
      expect(text(unavailable)).toContain('未挂载审批服务')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('refuses to issue an unsigned receipt without a deployment signing key', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = trackContext(new Context())
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.tools.register(createRecordFigureReviewTool({
      cwd: caseDir,
      allowCasePath: true,
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
    }))
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf-key'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('Config.figureApprovalKey')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects blank approval signer settings and blank reviewers before signing (F-PAT-165)', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-blank-'))
    try {
      const blankIssuer = await ctxWith({ cwd: caseDir, issuer: ' \t', approvalKey: 'key', approval: () => approvalOf('allowed-once') })
      const issuerResult = await executeToolFixture(blankIssuer, {
        signal,
        callId: ToolCallId('rf-blank-issuer'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(issuerResult.isError).toBe(true)
      expect(text(issuerResult)).toContain('Config.figureApprovalIssuer')

      for (const blankKey of [' ', '\t', '\n']) {
        const blankKeyCtx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approvalKey: blankKey, approval: () => approvalOf('allowed-once') })
        const keyResult = await executeToolFixture(blankKeyCtx, {
          signal,
          callId: ToolCallId('rf-blank-key'),
          name: 'record_figure_review',
          agent,
          arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
        })
        expect(keyResult.isError).toBe(true)
        expect(text(keyResult)).toContain('Config.figureApprovalKey')
      }

      const blankReviewer = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
      const reviewerResult = await executeToolFixture(blankReviewer, {
        signal,
        callId: ToolCallId('rf-blank-reviewer'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a'), reviewer: '   ' },
      })
      expect(reviewerResult.isError).toBe(true)
      expect(text(reviewerResult)).toContain('reviewer')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects digests that belong to another scope and short digests', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const foreign = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf5'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a'), plan_digest: hex('b') },
      })
      expect(foreign.isError).toBe(true)
      expect(text(foreign)).toContain('不接受 plan_digest')

      const short = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf6'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: 'abc' },
      })
      expect(short.isError).toBe(true)
      expect(text(short)).toContain('64 位')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('requires a plan instead of a model-supplied digest for plan approval', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const legacy = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf8'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan_digest: hex('a') },
      })
      expect(legacy.isError).toBe(true)
      expect(text(legacy)).toContain('不接受 plan_digest')

      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf9'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan' },
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('必须提供 plan')

      const foreign = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf10'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a'), plan: planFixture(caseDir) },
      })
      expect(foreign.isError).toBe(true)
      expect(text(foreign)).toContain('不接受 plan')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects an invalid plan or one bound to another case before asking for approval', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    let asked = 0
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async () => {
          asked += 1
          return 'allowed-once'
        },
      }),
    })
    try {
      const item = planFixture(caseDir).items[0]
      const blankPurpose = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf11'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-plan',
          plan: { ...planFixture(caseDir), items: [{ ...item, purpose: ' ' }] },
        },
      })
      expect(blankPurpose.isError).toBe(true)
      expect(text(blankPurpose)).toContain('FigurePlan 不合法')
      expect(text(blankPurpose)).toContain('purpose 必须是非空文本')

      const wrongCase = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf12'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: 'case-other',
          scope: 'figure-plan',
          plan: planFixture(caseDir),
        },
      })
      expect(wrongCase.isError).toBe(true)
      expect(text(wrongCase)).toContain('不一致')
      expect(asked).toBe(0)
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('does not write a plan receipt into a single figure acceptance record', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      acceptanceFixture(caseDir)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf13'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-plan',
          plan: planFixture(caseDir),
          acceptance_out: 'figure-acceptance.json',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('规划审批不接受 acceptance_out')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('fails loud without a calling agent', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf15'),
        name: 'record_figure_review',
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('必须在有调用 agent 的回合内执行')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('treats a failed approval request as a refusal', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async () => {
          throw new Error('approval channel down')
        },
      }),
    })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf16'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('无法取得结论')
      expect(text(result)).toContain('approval channel down')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports cancelled, never-policy and unavailable refusals', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const args = { case_id: caseDir, scope: 'figure-semantic' as const, semantic_digest: hex('a') }
    try {
      const cancelled = await ctxWith({
        cwd: caseDir,
        issuer: 'dsh-host',
        approval: () => approvalOf('cancelled'),
      })
      const cancelledResult = await executeToolFixture(cancelled, {
        signal,
        callId: ToolCallId('rf17'),
        name: 'record_figure_review',
        agent,
        arguments: args,
      })
      expect(text(cancelledResult)).toContain('审批被取消')

      const never = await ctxWith({
        cwd: caseDir,
        issuer: 'dsh-host',
        approval: () => ({
          policyOf: () => 'never' as const,
          request: async () => 'rejected' as const,
        }),
      })
      const neverResult = await executeToolFixture(never, {
        signal,
        callId: ToolCallId('rf18'),
        name: 'record_figure_review',
        agent,
        arguments: args,
      })
      expect(text(neverResult)).toContain('审批提示不会弹出')

      const unavailable = await ctxWith({
        cwd: caseDir,
        issuer: 'dsh-host',
        approval: () => approvalOf('unavailable'),
      })
      const unavailableResult = await executeToolFixture(unavailable, {
        signal,
        callId: ToolCallId('rf19'),
        name: 'record_figure_review',
        agent,
        arguments: args,
      })
      expect(text(unavailableResult)).toContain('审批未放行')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a foreign digest and a missing required digest', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const foreign = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf20'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-semantic',
          semantic_digest: hex('a'),
          artifact_digest: hex('b'),
        },
      })
      expect(text(foreign)).toContain('不接受 artifact_digest')

      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf21'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic' },
      })
      expect(text(missing)).toContain('必须提供 semantic_digest')

      const nonDelivery = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf28'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-semantic',
          semantic_digest: hex('a'),
          acceptance_out: 'figure-acceptance.json',
        },
      })
      expect(text(nonDelivery)).toContain('只有 figure-delivery receipt')
      expect(readdirSync(caseDir)).not.toContain('artifacts')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('signs a delivery receipt without writing an acceptance file', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf29'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: hex('a'),
          semantic_digest: hex('b'),
          delivered_svg_sha256: hex('c'),
        },
      })
      expect(result.isError).toBe(false)
      expect(text(result)).not.toContain('验收文件')
      const envelope = await readApprovalReceipt(caseDir, storedReceiptRef(caseDir), TEST_KEY)
      expect(envelope.receipt).toMatchObject({
        scope: 'figure-delivery',
        artifactDigest: hex('a'),
        semanticDigest: hex('b'),
        deliveredSvgSha256: hex('c'),
      })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('signs a filing-formal receipt bound to the draft digest', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const reasons: string[] = []
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async (request) => {
          reasons.push(request.reason ?? '')
          return 'allowed-once'
        },
      }),
    })
    try {
      const digest = `sha256:${hex('f')}`
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf33'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'filing-formal', draft_digest: digest },
      })
      expect(result.isError).toBe(false)
      expect(reasons[0]).toContain('deliveryProfile=formal')
      expect(reasons[0]).toContain(`draftDigest=${digest}`)
      expect(text(result)).toContain(`草案摘要：${digest}`)
      expect(text(result)).toContain('申请文件正式提交签认')
      const envelope = await readApprovalReceipt(caseDir, storedReceiptRef(caseDir), TEST_KEY)
      expect(envelope.receipt).toMatchObject({
        scope: 'filing-formal',
        deliveryProfile: 'formal',
        draftDigest: digest,
      })

      const malformed = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf34'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'filing-formal', draft_digest: hex('f') },
      })
      expect(text(malformed)).toContain('sha256:')

      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf35'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'filing-formal' },
      })
      expect(text(missing)).toContain('必须提供 draft_digest')

      const foreign = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf36'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'filing-formal', draft_digest: digest, semantic_digest: hex('a') },
      })
      expect(text(foreign)).toContain('不接受 semantic_digest')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('signs receipts with the deployment key and rejects unsigned envelopes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approvalKey: 'deployment-secret',
      approval: () => approvalOf('allowed-once'),
    })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf30'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(result.isError).toBe(false)
      const ref = storedReceiptRef(caseDir)
      const signed = await readApprovalReceipt(caseDir, ref, 'deployment-secret')
      expect(signed.receipt.signature).toMatch(/^[0-9a-f]{64}$/)
      await expect(readApprovalReceipt(caseDir, ref, 'other-secret')).rejects.toThrow(/签名/)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('refreshes an acceptance record by content-addressed ref and returns the new ref', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const seeded = acceptanceFixture(caseDir)
      const file = parseFigureAcceptanceJson(readFileSync(seeded.path, 'utf8'))
      const stored = await putContentAddressed(caseDir, 'figure_acceptance', canonicalJson(file))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf31'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: seeded.artifactDigest,
          semantic_digest: hex('b'),
          delivered_svg_sha256: hex('c'),
          acceptance_ref: stored.ref,
        },
      })
      expect(result.isError).toBe(false)
      const acceptance = (result as {
        value: { acceptance: { ref: string; path?: string; approvalReceiptRef: string } }
      }).value.acceptance
      expect(acceptance.ref).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)
      expect(acceptance.ref).not.toBe(stored.ref)
      expect(acceptance.path).toBeUndefined()
      const updated = parseFigureAcceptanceJson((await getArtifact(caseDir, acceptance.ref)).text)
      expect(updated.figures[0]?.manualReview).toMatchObject({
        status: 'approved',
        approvalReceiptRef: acceptance.approvalReceiptRef,
      })
      const both = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf32'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: seeded.artifactDigest,
          semantic_digest: hex('b'),
          delivered_svg_sha256: hex('c'),
          acceptance_out: seeded.path,
          acceptance_ref: stored.ref,
        },
      })
      expect(text(both)).toContain('只能给出一个')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('signs semantic and evidence receipts with the bound digests', async () => {
    const semanticDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const evidenceDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const waiverDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const reasons: string[] = []
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async (request) => {
          reasons.push(request.reason ?? '')
          return 'allowed-once'
        },
      }),
    })
    try {
      const semantic = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf22'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: semanticDir, scope: 'figure-semantic', semantic_digest: hex('a') },
      })
      expect(semantic.isError).toBe(false)
      // 审批问题带完整摘要，用户核对的是被签发的那个值而不是可碰撞的前缀。
      expect(reasons[0]).toContain(`semantic=${hex('a')}`)
      const semanticReceipt = await readApprovalReceipt(semanticDir, storedReceiptRef(semanticDir), TEST_KEY)
      expect(semanticReceipt.receipt).toMatchObject({ scope: 'figure-semantic', semanticDigest: hex('a') })

      const evidence = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf23'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: evidenceDir, scope: 'evidence-confirmation', evidence_digest: hex('b') },
      })
      expect(evidence.isError).toBe(false)
      expect(reasons[1]).toContain(`evidence=${hex('b')}`)
      const evidenceReceipt = await readApprovalReceipt(evidenceDir, storedReceiptRef(evidenceDir), TEST_KEY)
      expect(evidenceReceipt.receipt).toMatchObject({ scope: 'evidence-confirmation', evidenceDigest: hex('b') })

      const waiverCtx = await ctxWith({
        issuer: 'dsh-host',
        waiverIssuer: 'waiver-authority',
        waiverApprovalKey: TEST_KEY,
        approval: () => ({
          policyOf: () => 'ask' as const,
          request: async (request) => {
            reasons.push(request.reason ?? '')
            return 'allowed-once'
          },
        }),
      })
      const waiver = await executeToolFixture(waiverCtx, {
        signal,
        callId: ToolCallId('rf23w'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: waiverDir, scope: 'cad-admission-waiver', waiver_digest: hex('9') },
      })
      expect(waiver.isError).toBe(false)
      expect(reasons[2]).toContain(`waiver=${hex('9')}`)
      const waiverReceipt = await readApprovalReceipt(waiverDir, storedReceiptRef(waiverDir), TEST_KEY)
      expect(waiverReceipt.receipt).toMatchObject({
        scope: 'cad-admission-waiver',
        waiverDigest: hex('9'),
        issuer: 'waiver-authority',
      })
    } finally {
      rmSync(semanticDir, { recursive: true, force: true })
      rmSync(evidenceDir, { recursive: true, force: true })
      rmSync(waiverDir, { recursive: true, force: true })
    }
  })

  it('defaults cwd to the process directory and records an explicit reviewer', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf24'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-semantic',
          semantic_digest: hex('a'),
          reviewer: '代理师',
        },
      })
      expect(result.isError).toBe(false)
      expect(text(result)).toContain('代理师')
      const envelope = await readApprovalReceipt(caseDir, storedReceiptRef(caseDir), TEST_KEY)
      expect(envelope.receipt.reviewer).toBe('代理师')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('writes the selected figure number and review note into the acceptance record', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      const seeded = acceptanceFixture(caseDir)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf25'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: seeded.artifactDigest,
          semantic_digest: hex('a'),
          delivered_svg_sha256: hex('2'),
          acceptance_out: 'figure-acceptance.json',
          figure_number: 1,
          note: '与草案一致',
        },
      })
      expect(result.isError).toBe(false)
      const after = parseFigureAcceptanceJson(readFileSync(seeded.path, 'utf8'))
      expect(after.figures[0]?.manualReview).toMatchObject({ status: 'approved', note: '与草案一致' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports an unreadable or invalid acceptance file', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    const args = {
      case_id: caseDir,
      scope: 'figure-delivery' as const,
      artifact_digest: hex('a'),
      semantic_digest: hex('b'),
      delivered_svg_sha256: hex('c'),
      acceptance_out: 'figure-acceptance.json',
    }
    try {
      const escaped = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf25'),
        name: 'record_figure_review',
        agent,
        arguments: { ...args, acceptance_out: '../escape.json' },
      })
      expect(text(escaped)).toContain('越出工作目录')

      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf26'),
        name: 'record_figure_review',
        agent,
        arguments: args,
      })
      expect(text(missing)).toContain('读取验收文件')

      writeFileSync(join(caseDir, 'figure-acceptance.json'), 'not json\n')
      const invalid = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf27'),
        name: 'record_figure_review',
        agent,
        arguments: args,
      })
      expect(text(invalid)).toContain('无法写入审批引用')

      const missingRef = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf28'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: hex('a'),
          semantic_digest: hex('b'),
          delivered_svg_sha256: hex('c'),
          acceptance_ref: `figure_acceptance@${hex('0')}`,
        },
      })
      expect(text(missingRef)).toContain('读取验收文件')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('writes the receipt ref into the acceptance record and refreshes its digests', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
    })
    try {
      const seeded = acceptanceFixture(caseDir)
      const before = parseFigureAcceptanceJson(readFileSync(seeded.path, 'utf8'))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf7'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: seeded.artifactDigest,
          semantic_digest: hex('a'),
          delivered_svg_sha256: hex('2'),
          acceptance_out: 'figure-acceptance.json',
        },
      })
      expect(result.isError).toBe(false)
      const ref = storedReceiptRef(caseDir)
      const after = parseFigureAcceptanceJson(readFileSync(seeded.path, 'utf8'))
      expect(after.figures[0]?.manualReview).toEqual({ status: 'approved', approvalReceiptRef: ref })
      expect(after.figures[0]?.recordDigest).not.toBe(before.figures[0]?.recordDigest)
      expect(after.case.figures[0]?.recordDigest).toBe(after.figures[0]?.recordDigest)
      expect(text(result)).toContain('验收文件')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a delivery receipt against an acceptance record with another artifactDigest', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-tool-'))
    const ctx = await ctxWith({ cwd: caseDir, issuer: 'dsh-host', approval: () => approvalOf('allowed-once') })
    try {
      acceptanceFixture(caseDir)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf8'),
        name: 'record_figure_review',
        agent,
        arguments: {
          case_id: caseDir,
          scope: 'figure-delivery',
          artifact_digest: hex('9'),
          semantic_digest: hex('a'),
          delivered_svg_sha256: hex('2'),
          acceptance_out: 'figure-acceptance.json',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('artifactDigest')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})

describe('record_figure_review managed scope', () => {
  const notAssessed = { status: 'not_assessed' as const, findings: [], assessmentIssues: [], summary: '未评估' }
  const checks = {
    renderCheck: notAssessed,
    annotationCheck: notAssessed,
    analysisComparison: notAssessed,
    reproducibilityCheck: notAssessed,
    evidenceCheck: { ...notAssessed, objects: [] },
  }

  function acceptanceFor(artifact: DrawingArtifact) {
    return buildFigureAcceptanceFile({
      artifact,
      checks,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
  }

  it('signs a plan approval into the managed port and records the exact digest candidate', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'figure.review', restrictionGeneration: 3 })
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
      resolveManagedScope: async () => scope,
      now: () => new Date('2026-12-20T08:00:00.000Z'),
    })
    const plan: FigurePlanDraft = {
      version: 1,
      caseId: brandString<CaseId>(String(scope.matterId)),
      applicationType: 'invention',
      items: [{
        figureNumber: 1,
        typeId: 'mechanical.section',
        purpose: '表示壳体装配关系',
        components: ['housing' as ComponentId],
        views: [{ kind: 'section', name: 'A-A' }],
        rationale: '权利要求需要剖面表达',
      }],
      excluded: [{ typeId: 'appearance.view', reason: '不保护外观' }],
    }
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('rf-managed-plan'),
      name: 'record_figure_review',
      agent,
      arguments: { case_id: String(scope.matterId), scope: 'figure-plan', plan },
    })
    expect(result.isError).toBe(false)
    const value = (result as { value: { receipt_ref: string; plan_digest?: string } }).value
    expect(value.plan_digest).toBe(figurePlanDigest(plan))
    await expect(port.artifacts.getArtifact(value.receipt_ref)).resolves.toBeDefined()
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([value.receipt_ref, value.plan_digest])
  })

  it('updates a managed acceptance ref and verifies the signed delivery receipt through the scope', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'figure.review' })
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"></svg>'
    const seeded = await seedManagedPdirArtifact(port, scope, svgText)
    const acceptance = acceptanceFor(seeded.artifact)
    const original = await scope.artifacts.putContentAddressed('figure_acceptance', canonicalJson(acceptance))
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
      resolveManagedScope: async () => scope,
      now: () => new Date('2026-12-20T08:00:00.000Z'),
    })
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('rf-managed-delivery'),
      name: 'record_figure_review',
      agent,
      arguments: {
        case_id: String(scope.matterId),
        scope: 'figure-delivery',
        artifact_digest: seeded.artifactDigest,
        semantic_digest: hex('a'),
        delivered_svg_sha256: seeded.svgSha256,
        acceptance_ref: original.ref,
        figure_number: 1,
        note: '交付已确认',
      },
    })
    expect(result.isError).toBe(false)
    const value = (result as {
      value: { receipt_ref: string; acceptance: { ref: string; approvalReceiptRef: string } }
    }).value
    expect(value.acceptance.approvalReceiptRef).toBe(value.receipt_ref)
    expect(value.acceptance.ref).not.toBe(original.ref)
    const updated = parseFigureAcceptanceJson((await port.artifacts.getArtifact(value.acceptance.ref)).text)
    expect(updated.figures[0]?.manualReview).toMatchObject({
      status: 'approved',
      approvalReceiptRef: value.receipt_ref,
    })
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([
      value.receipt_ref,
      seeded.artifactDigest,
      hex('a'),
      seeded.svgSha256,
      original.ref,
      value.acceptance.ref,
    ])
    const verifier = createScopedApprovalReceiptVerifier(port.artifacts, {
      trustedIssuers: ['dsh-host'],
      signatureKey: TEST_KEY,
    })
    await expect(verifier.verify({
      caseDir: '/unused',
      receiptRef: value.receipt_ref,
      caseId: brandString<CaseId>(String(scope.matterId)),
      expected: {
        scope: 'figure-delivery',
        artifactDigest: seeded.artifactDigest,
        semanticDigest: hex('a'),
        deliveredSvgSha256: seeded.svgSha256,
      },
    })).resolves.toMatchObject({ decision: 'approved', issuer: 'dsh-host' })
  })

  it.each([
    { scope: 'figure-semantic', field: 'semantic_digest', value: hex('b') },
    { scope: 'evidence-confirmation', field: 'evidence_digest', value: hex('c') },
    { scope: 'filing-formal', field: 'draft_digest', value: `sha256:${hex('d')}` },
  ] as const)('records a managed $scope receipt with its bound digest', async ({ scope: reviewScope, field, value: digest }) => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: `figure.${reviewScope}` })
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
      resolveManagedScope: async () => scope,
    })
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId(`rf-managed-${reviewScope}`),
      name: 'record_figure_review',
      agent,
      arguments: { case_id: String(scope.matterId), scope: reviewScope, [field]: digest },
    })
    expect(result.isError).toBe(false)
    const receiptRef = (result as { value: { receipt_ref: string } }).value.receipt_ref
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([receiptRef, digest])
  })

  it('rejects a mismatched matter or readable copy path before asking for approval', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor()
    let prompts = 0
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => ({
        policyOf: () => 'ask' as const,
        request: async () => {
          prompts += 1
          return 'allowed-once'
        },
      }),
      resolveManagedScope: async () => scope,
    })
    const mismatch = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('rf-managed-mismatch'),
      name: 'record_figure_review',
      agent,
      arguments: {
        case_id: 'matter_ffffffffffffffffffffffffffffffff',
        scope: 'figure-semantic',
        semantic_digest: hex('b'),
      },
    })
    expect(mismatch.isError).toBe(true)
    expect(text(mismatch)).toContain('不一致')
    const copy = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('rf-managed-copy'),
      name: 'record_figure_review',
      agent,
      arguments: {
        case_id: String(scope.matterId),
        scope: 'figure-delivery',
        artifact_digest: hex('1'),
        semantic_digest: hex('2'),
        delivered_svg_sha256: hex('3'),
        acceptance_out: 'copy.json',
      },
    })
    expect(copy.isError).toBe(true)
    expect(text(copy)).toContain('acceptance_ref')
    expect(prompts).toBe(0)
    expect(port.candidateCalls).toEqual([])
  })

  it('records a managed delivery receipt without updating an acceptance record', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'figure.delivery' })
    const ctx = await ctxWith({
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
      resolveManagedScope: async () => scope,
    })
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('rf-managed-delivery-only'),
      name: 'record_figure_review',
      agent,
      arguments: {
        case_id: String(scope.matterId),
        scope: 'figure-delivery',
        artifact_digest: hex('1'),
        semantic_digest: hex('2'),
        delivered_svg_sha256: hex('3'),
      },
    })
    expect(result.isError).toBe(false)
    const value = (result as { value: { receipt_ref: string; acceptance?: unknown } }).value
    expect(value.acceptance).toBeUndefined()
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([
      value.receipt_ref,
      hex('1'),
      hex('2'),
      hex('3'),
    ])
  })

  it('uses the legacy path when an installed scope resolver reports no managed binding', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-unbound-'))
    const ctx = await ctxWith({
      cwd: caseDir,
      issuer: 'dsh-host',
      approval: () => approvalOf('allowed-once'),
      resolveManagedScope: async () => undefined,
    })
    try {
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('rf-unbound-plan'),
        name: 'record_figure_review',
        agent,
        arguments: { case_id: caseDir, scope: 'figure-plan', plan: planFixture(caseDir) },
      })
      expect(result.isError).toBe(false)
      expect(storedReceiptRef(caseDir)).toMatch(/^figure_review@/u)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
