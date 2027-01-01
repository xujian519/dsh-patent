import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { parseFigureAcceptanceJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { getArtifact, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { evaluateFigureEvidence } from '@deepseek-ai/dsh-patent-filing'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import type { DraftPatentFigureDeps } from '../src/tool/draft-patent-figure.ts'
import { createFinalizePatentFigureTool } from '../src/tool/finalize-patent-figure.ts'
import type { FinalizePatentFigureDeps } from '../src/tool/finalize-patent-figure.ts'
import { createRecordFigureReviewTool } from '../src/tool/record-figure-review.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { createFilingPreflightProvider } from '../src/figure/filing-preflight.ts'
import { readFigureDraftFile } from '../src/figure/draft-store.ts'
import type { ExportFigurePort } from '../src/figure/inkscape-renderer.ts'
import type { ApprovalFace } from '../src/tool/internal/approval-gate.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/** 定稿工具（draft 证据路线）：冻结页、draft 验收、准入与交付链路。 */

const signal = new AbortController().signal
const agent = { id: SessionId('agent-1') } as NonNullable<ToolExecutionInput['agent']>

const SECTION_INPUT = {
  sections: {
    parts: [
      { outline: [[0, 0], [40, 0], [40, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } },
    ],
    labels: [{ text: '1', at: [52, 10], from: [40, 10] }],
  },
}

const SECTION_INPUT_2 = {
  sections: {
    parts: [
      { outline: [[0, 0], [60, 0], [60, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } },
    ],
    labels: [{ text: '1', at: [72, 10], from: [60, 10] }],
  },
}

/** 横向页触发交付复核的 figure-orientation 阻断项，用于验证定稿准入重算。 */
const LANDSCAPE_PAGE = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="20" y="20" width="40" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '</svg>',
].join('')

type FinalizeValue = {
  revision: number
  status: string
  figure_number: number
  page_digest: string
  frozen_page_path: string
  acceptance_path: string
  acceptance_ref: string
  artifact_ref: string
  artifact_digest: string
  semantic_digest: string
  delivered_svg_sha256: string
  error_findings: number
  approved_with_errors: boolean
}

type ToolResult = {
  isError?: boolean
  value?: unknown
  content: { type: string; text?: string }[]
  error?: { info?: { name?: string; code?: string } }
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

function stubExport(): ExportFigurePort {
  return async (spec) => {
    writeFileSync(spec.outcomePath, 'PNG')
    return { ok: true }
  }
}

function approvalOf(outcome: Awaited<ReturnType<ApprovalFace['request']>>): { face: ApprovalFace; reasons: string[] } {
  const reasons: string[] = []
  return {
    reasons,
    face: {
      policyOf: () => 'ask' as const,
      request: async (request) => {
        reasons.push(request.reason ?? '')
        return outcome
      },
    },
  }
}

type CtxOptions = {
  root: string
  targetOffice?: 'cnipa' | 'pct' | 'uspto'
  omitFinalizeOffice?: boolean
  finalizeApproval?: ApprovalFace | undefined
  reviewApproval?: ApprovalFace | undefined
  draftDeps?: Partial<DraftPatentFigureDeps>
  finalizeDeps?: Partial<FinalizePatentFigureDeps>
}

async function ctxWith(options: CtxOptions): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  const targetOffice = options.targetOffice ?? 'cnipa'
  ctx.tools.register(createDraftPatentFigureTool({
    cwd: options.root,
    workRoot: options.root,
    exportFigure: stubExport(),
    targetOffice,
    ...options.draftDeps,
  }))
  const finalizeDeps: FinalizePatentFigureDeps = {
    cwd: options.root,
    workRoot: options.root,
    ...(options.omitFinalizeOffice === true ? {} : { targetOffice }),
    ...options.finalizeDeps,
    ...(options.finalizeApproval === undefined ? {} : { approval: () => options.finalizeApproval }),
  }
  ctx.tools.register(createFinalizePatentFigureTool(finalizeDeps))
  ctx.tools.register(createRecordFigureReviewTool({
    cwd: options.root,
    workRoot: options.root,
    issuer: 'host',
    approvalKey: 'test-key',
    ...(options.reviewApproval === undefined ? {} : { approval: () => options.reviewApproval }),
  }))
  return ctx
}

async function runTool(ctx: Context, name: string, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
  return executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name,
    arguments: args,
    agent,
  })
}

async function runToolWithoutAgent(ctx: Context, name: string, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
  return executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name,
    arguments: args,
  })
}

function editDraftFile(root: string, figureNumber: number, edit: (raw: Record<string, unknown>) => void): void {
  const draftFile = join(root, 'case-1', 'figure-drafts', `fig-${String(figureNumber)}.json`)
  const raw = JSON.parse(readFileSync(draftFile, 'utf8')) as Record<string, unknown>
  edit(raw)
  writeFileSync(draftFile, `${JSON.stringify(raw)}\n`)
}

async function createDraft(ctx: Context, args: Record<string, unknown> = {}, id = 'draft'): Promise<void> {
  const result = await runTool(ctx, 'draft_patent_figure', {
    case_id: 'case-1',
    figure_number: 1,
    type_id: 'mechanical.section',
    figure_input: SECTION_INPUT,
    ...args,
  }, id)
  if (result.isError === true) throw new Error(text(result))
}

function replaceDraftPage(root: string, figureNumber: number, svg: string): void {
  const draftDir = join(root, 'case-1', 'figure-drafts')
  writeFileSync(join(draftDir, `fig-${String(figureNumber)}.svg`), svg)
  const draftFile = join(draftDir, `fig-${String(figureNumber)}.json`)
  const raw = JSON.parse(readFileSync(draftFile, 'utf8')) as { svgDigest: string; findings: unknown[] }
  raw.svgDigest = sha256Hex(svg)
  raw.findings = []
  writeFileSync(draftFile, `${JSON.stringify(raw)}\n`)
}

function acceptanceRecordOf(root: string, value: FinalizeValue) {
  const file = parseFigureAcceptanceJson(readFileSync(join(root, value.acceptance_path), 'utf8'))
  const record = file.figures.find(entry => entry.version === 2)
  if (record === undefined || record.version !== 2) throw new Error('missing draft acceptance record')
  return { file, record }
}

describe('finalize_patent_figure', () => {
  it('freezes the draft revision, writes the draft evidence bundle, and stores the finalized state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      await createDraft(ctx)
      const res = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1',
        figure_number: 1,
        expected_revision: 1,
        patent_type: 'invention',
      }, 'fin1')
      if (res.isError === true) throw new Error(text(res))
      const value = res.value as FinalizeValue
      expect(value.revision).toBe(1)
      expect(value.status).toBe('finalized')
      expect(value.error_findings).toBe(0)
      expect(value.approved_with_errors).toBe(false)
      expect(value.acceptance_ref).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)
      expect(value.artifact_ref).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(value.delivered_svg_sha256).toBe(value.page_digest)
      const frozenPath = join(root, value.frozen_page_path)
      expect(sha256Hex(readFileSync(frozenPath, 'utf8'))).toBe(value.page_digest)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.evidenceGrade).toBe('draft')
      expect(record.artifactRef).toBe(value.artifact_ref)
      expect(record.checks.renderCheck.status).toBe('passed')
      expect(record.checks.deliveryReview?.status).toBe('passed')
      expect(record.checks.compliance?.status).toBe('passed')
      expect(record.manualReview.status).toBe('pending')
      expect(record.reviewCriteria?.render?.textClearanceMm).toBeTypeOf('number')
      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.status).toBe('finalized')
      expect(stored?.frozenRevisions).toEqual([{ revision: 1, pageDigest: value.page_digest }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects stale baselines, missing drafts, already-finalized drafts, and tampered draft pages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      const missing = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm1')
      expect(missing.isError).toBe(true)
      expect(missing.error?.info?.code).toBe('invalid_tool_input')
      expect(text(missing)).toContain('没有草稿')

      await createDraft(ctx)
      const stale = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 2,
      }, 'm2')
      expect(stale.isError).toBe(true)
      expect(stale.error?.info?.code).toBe('file_stale_version')
      expect(text(stale)).toContain('修订号已变化')

      const draftSvg = join(root, 'case-1', 'figure-drafts', 'fig-1.svg')
      const original = readFileSync(draftSvg, 'utf8')
      writeFileSync(draftSvg, `${original}\n<!-- tampered -->`)
      const tampered = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm3')
      expect(tampered.isError).toBe(true)
      expect(tampered.error?.info?.code).toBe('tool_execution_failed')
      expect(text(tampered)).toContain('已被改动')
      writeFileSync(draftSvg, original)

      const invalidParent = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1, parent_acceptance_ref: 'bad-ref',
      }, 'm3b')
      expect(invalidParent.isError).toBe(true)
      expect(invalidParent.error?.info?.code).toBe('invalid_tool_input')
      expect(text(invalidParent)).toContain('parent_acceptance_ref')

      const ok = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm4')
      if (ok.isError === true) throw new Error(text(ok))
      const again = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm5')
      expect(again.isError).toBe(true)
      expect(again.error?.info?.code).toBe('file_conflict')
      expect(text(again)).toContain('已定稿')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('recomputes checks before approval, rejects unapproved blocking findings, and reopens into a new revision', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const denied = approvalOf('rejected')
    const ctx = await ctxWith({ root, finalizeApproval: denied.face })
    try {
      await createDraft(ctx)
      // 写入横向页并把磁盘 findings 清空：准入必须按当前页面重算出的 deliveryReview 阻断项判断，而不是信任草稿 JSON。
      replaceDraftPage(root, 1, LANDSCAPE_PAGE)

      const refused = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'g1')
      expect(refused.isError).toBe(true)
      expect(refused.error?.info?.code).toBe('permission_denied')
      expect(text(refused)).toContain('error 级为 0')
      expect(denied.reasons.some(reason => reason.includes('figure-orientation'))).toBe(true)

      const allowed = approvalOf('allowed-once')
      const ctx2 = await ctxWith({ root, finalizeApproval: allowed.face })
      const ok = await runTool(ctx2, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'g2')
      if (ok.isError === true) throw new Error(text(ok))
      const value = ok.value as FinalizeValue
      expect(value.approved_with_errors).toBe(true)
      expect(value.error_findings).toBeGreaterThanOrEqual(1)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.checks.deliveryReview?.status).toBe('failed')

      // 定稿后修改：draft_patent_figure 重开新修订号，冻结页保持不变
      const reopened = await runTool(ctx2, 'draft_patent_figure', {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT_2,
        expected_revision: 1,
      }, 'g3')
      if (reopened.isError === true) throw new Error(text(reopened))
      expect((reopened.value as { revision: number; status: string }).revision).toBe(2)
      expect((reopened.value as { revision: number; status: string }).status).toBe('draft')
      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.frozenRevisions).toEqual([{ revision: 1, pageDigest: value.page_digest }])
      expect(sha256Hex(readFileSync(join(root, value.frozen_page_path), 'utf8'))).toBe(value.page_digest)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps approval cancellation and unavailable outcomes to stable tool error codes', async () => {
    for (const [outcome, code] of [['cancelled', 'permission_cancelled'], ['unavailable', 'setup_required']] as const) {
      const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
      const approval = approvalOf(outcome)
      const ctx = await ctxWith({ root, finalizeApproval: approval.face })
      try {
        await createDraft(ctx)
        replaceDraftPage(root, 1, LANDSCAPE_PAGE)
        const res = await runTool(ctx, 'finalize_patent_figure', {
          case_id: 'case-1', figure_number: 1, expected_revision: 1,
        }, `outcome-${outcome}`)
        expect(res.isError).toBe(true)
        expect(res.error?.info?.code).toBe(code)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })

  it('replays the draft render criteria in acceptance and admission', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const approval = approvalOf('allowed-once')
    const ctx = await ctxWith({
      root,
      finalizeApproval: approval.face,
      draftDeps: {
        minFontMm: 999,
        leaderLabelGapMm: 1.5,
        leaderLabelGapToleranceMm: 0.1,
        minStrokeWidthThresholdMm: 0.5,
      },
    })
    try {
      await createDraft(ctx)
      const res = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'criteria')
      if (res.isError === true) throw new Error(text(res))
      const value = res.value as FinalizeValue
      expect(value.approved_with_errors).toBe(true)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.reviewCriteria?.render).toMatchObject({
        minFontMm: 999,
        labelGapMm: 1.5,
        labelGapToleranceMm: 0.1,
      })
      expect(record.checks.renderCheck.status).toBe('failed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('merges a second figure into a parent acceptance file and reports figure count overrides', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      await createDraft(ctx)
      const first = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'p1')
      if (first.isError === true) throw new Error(text(first))
      const firstValue = first.value as FinalizeValue

      await createDraft(ctx, { figure_number: 2 }, 'p2-draft')
      const second = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1',
        figure_number: 2,
        expected_revision: 1,
        parent_acceptance_ref: firstValue.acceptance_ref,
      }, 'p2')
      if (second.isError === true) throw new Error(text(second))
      const secondValue = second.value as FinalizeValue
      const { file } = acceptanceRecordOf(root, secondValue)
      expect(file.figures).toHaveLength(2)
      expect(file.case.figures).toHaveLength(2)

      // PCT 单图案草稿不编号；定稿传 figure_count=2 时合规显式报告缺图号提示。
      const root2 = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
      const ctx2 = await ctxWith({ root: root2, targetOffice: 'pct' })
      try {
        await createDraft(ctx2)
        const res = await runTool(ctx2, 'finalize_patent_figure', {
          case_id: 'case-1', figure_number: 1, expected_revision: 1, figure_count: 2,
        }, 'count')
        if (res.isError === true) throw new Error(text(res))
        const value = res.value as FinalizeValue
        const { record } = acceptanceRecordOf(root2, value)
        expect(record.checks.compliance?.findings.map(finding => finding.check)).toContain('caption-missing')
      } finally {
        rmSync(root2, { recursive: true, force: true })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records a not-measured-only renderCheck as not_assessed and still passes the draft evidence gate', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const reviewApproval = approvalOf('allowed-once')
    const ctx = await ctxWith({ root, reviewApproval: reviewApproval.face })
    try {
      await createDraft(ctx)
      const rects: string[] = []
      for (let row = 0; row < 10; row += 1) {
        for (let col = 0; col < 21; col += 1) {
          rects.push(`<rect x="${String(5 + col * 9)}" y="${String(5 + row * 9)}" width="4" height="4" fill="none" stroke="#000000" stroke-width="0.35"/>`)
        }
      }
      const manyOutlines = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297">',
        ...rects,
        '</svg>',
      ].join('')
      replaceDraftPage(root, 1, manyOutlines)

      const finalized = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'nm1')
      if (finalized.isError === true) throw new Error(text(finalized))
      const value = finalized.value as FinalizeValue
      expect(value.approved_with_errors).toBe(false)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.checks.renderCheck.status).toBe('not_assessed')
      expect(record.checks.renderCheck.assessmentIssues.map(issue => issue.code)).toContain('not-measured')

      const review = await runTool(ctx, 'record_figure_review', {
        case_id: 'case-1',
        scope: 'figure-delivery',
        artifact_digest: value.artifact_digest,
        semantic_digest: value.semantic_digest,
        delivered_svg_sha256: value.delivered_svg_sha256,
        acceptance_ref: value.acceptance_ref,
      }, 'nm2')
      if (review.isError === true) throw new Error(text(review))
      const acceptedRef = (review.value as { acceptance?: { ref?: string } }).acceptance?.ref as string
      const providers = createFigureCapabilityProviders({ trustedIssuers: ['host'], signatureKey: 'test-key' })
      const evidence = await evaluateFigureEvidence({
        caseDir: join(root, 'case-1'),
        acceptanceRef: acceptedRef,
        figureNumber: 1,
        sourcePaths: [join(root, value.frozen_page_path)],
        gate: 'error',
        providers,
        signal,
      })
      expect(evidence.summary).toMatchObject({ evidenceGrade: 'draft', status: 'passed', consistent: true, issues: [] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('replays recorded page metrics into compliance char-height findings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({
      root,
      draftDeps: { figureFontMm: 5, minCharHeightThresholdMm: 999 },
      finalizeDeps: { minCharHeightThresholdMm: 999 },
    })
    try {
      await createDraft(ctx)
      const res = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'ch1')
      if (res.isError === true) throw new Error(text(res))
      const value = res.value as FinalizeValue
      expect(value.approved_with_errors).toBe(false)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.checks.compliance?.findings.map(finding => finding.check)).toContain('char-height')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('marks char height not_assessed when a threshold applies but no height was recorded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({
      root,
      draftDeps: { minCharHeightThresholdMm: 999 },
      finalizeDeps: { minCharHeightThresholdMm: 999 },
    })
    try {
      await createDraft(ctx)
      const res = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'ch2')
      if (res.isError === true) throw new Error(text(res))
      const value = res.value as FinalizeValue
      expect(value.approved_with_errors).toBe(false)
      const { record } = acceptanceRecordOf(root, value)
      expect(record.checks.compliance?.status).toBe('not_assessed')
      expect(record.checks.compliance?.assessmentIssues.map(issue => issue.check)).toContain('char-height')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('accepts figure_count on draft creation and validates it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root, targetOffice: 'pct' })
    try {
      const invalid = await runTool(ctx, 'draft_patent_figure', {
        case_id: 'case-1',
        figure_number: 2,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
        figure_count: 1,
      }, 'fc0')
      expect(invalid.isError).toBe(true)
      expect(invalid.error?.info?.code).toBe('invalid_tool_input')

      const created = await runTool(ctx, 'draft_patent_figure', {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
        figure_count: 2,
      }, 'fc1')
      if (created.isError === true) throw new Error(text(created))
      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.renderContext?.figureCount).toBe(2)
      expect(stored?.renderContext?.hasCaption).toBe(true)
      const finalized = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'fc2')
      if (finalized.isError === true) throw new Error(text(finalized))
      const { record } = acceptanceRecordOf(root, finalized.value as FinalizeValue)
      expect(record.checks.compliance?.findings.map(finding => finding.check)).not.toContain('caption-missing')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects unapproved blocking findings when no approval service or agent is available', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      await createDraft(ctx)
      replaceDraftPage(root, 1, LANDSCAPE_PAGE)
      const noService = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'na1')
      expect(noService.isError).toBe(true)
      expect(noService.error?.info?.code).toBe('permission_denied')
      expect(text(noService)).toContain('如需带发现定稿')

      const approval = approvalOf('allowed-once')
      const ctx2 = await ctxWith({ root, finalizeApproval: approval.face })
      const noAgent = await runToolWithoutAgent(ctx2, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'na2')
      expect(noAgent.isError).toBe(true)
      expect(noAgent.error?.info?.code).toBe('permission_required')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps approval request failures to denial or cancellation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const failing: ApprovalFace = {
      policyOf: () => 'ask',
      request: async () => { throw new Error('approval transport failed') },
    }
    const ctx = await ctxWith({ root, finalizeApproval: failing })
    try {
      await createDraft(ctx)
      replaceDraftPage(root, 1, LANDSCAPE_PAGE)
      const denied = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'af1')
      expect(denied.isError).toBe(true)
      expect(denied.error?.info?.code).toBe('permission_denied')
      expect(text(denied)).toContain('approval transport failed')

      const aborting: ApprovalFace = {
        policyOf: () => 'ask',
        request: async () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          throw error
        },
      }
      const ctx2 = await ctxWith({ root, finalizeApproval: aborting })
      const aborted = await runTool(ctx2, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'af2')
      expect(aborted.isError).toBe(true)
      expect(aborted.error?.info?.code).not.toBe('permission_denied')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects mismatched case ids, unreadable draft pages, invalid figure counts, and corrupt draft files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      const invalidNumber = await runTool(ctx, 'draft_patent_figure', {
        case_id: 'case-1', figure_number: 0, type_id: 'mechanical.section', figure_input: SECTION_INPUT,
      }, 'v0')
      expect(invalidNumber.isError).toBe(true)
      expect(invalidNumber.error?.info?.code).toBe('invalid_tool_input')

      await createDraft(ctx)
      const invalidCount = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1, figure_count: 0,
      }, 'v1')
      expect(invalidCount.isError).toBe(true)
      expect(invalidCount.error?.info?.code).toBe('invalid_tool_input')

      editDraftFile(root, 1, (raw) => { raw['caseId'] = 'other-case' })
      const wrongCase = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'v2')
      expect(wrongCase.isError).toBe(true)
      expect(wrongCase.error?.info?.code).toBe('invalid_tool_input')
      expect(text(wrongCase)).toContain('不一致')

      editDraftFile(root, 1, (raw) => { raw['caseId'] = 'case-1' })
      rmSync(join(root, 'case-1', 'figure-drafts', 'fig-1.svg'))
      const missingSvg = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'v3')
      expect(missingSvg.isError).toBe(true)
      expect(missingSvg.error?.info?.code).toBe('tool_execution_failed')
      expect(text(missingSvg)).toContain('不可读')

      writeFileSync(join(root, 'case-1', 'figure-drafts', 'fig-1.json'), '{')
      const corrupt = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'v4')
      expect(corrupt.isError).toBe(true)
      expect(corrupt.error?.info?.code).toBe('tool_execution_failed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to current render criteria when a draft has no saved render context', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const withDeps = await ctxWith({
      root,
      finalizeDeps: {
        minFontMm: 2,
        leaderLabelGapMm: 1.5,
        leaderLabelGapToleranceMm: 0.1,
        minStrokeWidthThresholdMm: 0.5,
      },
    })
    try {
      await createDraft(withDeps)
      editDraftFile(root, 1, (raw) => { delete raw['renderContext'] })
      const res = await runTool(withDeps, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'fb1')
      if (res.isError === true) throw new Error(text(res))
      const value = res.value as FinalizeValue
      const { record } = acceptanceRecordOf(root, value)
      expect(record.reviewCriteria?.render).toMatchObject({
        minFontMm: 2,
        labelGapMm: 1.5,
        labelGapToleranceMm: 0.1,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }

    const root2 = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const bare = await ctxWith({ root: root2, omitFinalizeOffice: true })
    try {
      await createDraft(bare)
      editDraftFile(root2, 1, (raw) => {
        delete raw['renderContext']
        raw['typeId'] = 'mechanical.structure'
      })
      const res = await runTool(bare, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'fb2')
      if (res.isError === true) throw new Error(text(res))
      const { record } = acceptanceRecordOf(root2, res.value as FinalizeValue)
      expect(typeof record.reviewCriteria?.render?.textClearanceMm).toBe('number')
    } finally {
      rmSync(root2, { recursive: true, force: true })
    }
  })

  it('maps cross-case parents to invalid input, missing parents to execution failures, and publish races to stale versions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      await createDraft(ctx)
      const first = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'par1')
      if (first.isError === true) throw new Error(text(first))
      const ref = (first.value as FinalizeValue).acceptance_ref

      await createDraft(ctx, { case_id: 'case-2' }, 'case2-draft')
      const parentArtifact = await getArtifact(join(root, 'case-1'), ref)
      const copiedRef = (await putContentAddressed(join(root, 'case-2'), 'figure_acceptance', parentArtifact.text)).ref
      expect(copiedRef).toBe(ref)
      const parentRecord = parseFigureAcceptanceJson(parentArtifact.text).figures[0]
      if (parentRecord === undefined) throw new Error('missing parent record')
      const parentFigureArtifact = await getArtifact(join(root, 'case-1'), parentRecord.artifactRef)
      await putContentAddressed(join(root, 'case-2'), 'drawing_artifact', parentFigureArtifact.text)
      const crossCase = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-2', figure_number: 1, expected_revision: 1, parent_acceptance_ref: ref,
      }, 'par2')
      expect(crossCase.isError).toBe(true)
      expect(crossCase.error?.info?.code).toBe('invalid_tool_input')
      expect(text(crossCase)).toContain('定稿验收文件合并失败')

      const missingParent = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-2', figure_number: 1, expected_revision: 1,
        parent_acceptance_ref: `figure_acceptance@${'0'.repeat(64)}`,
      }, 'par3')
      expect(missingParent.isError).toBe(true)
      expect(missingParent.error?.info?.code).toBe('tool_execution_failed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }

    const raceRoot = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    let raceDone = false
    const racing: ApprovalFace = {
      policyOf: () => 'ask',
      request: async () => {
        if (!raceDone) {
          raceDone = true
          editDraftFile(raceRoot, 1, (raw) => { raw['revision'] = 2 })
        }
        return 'allowed-once'
      },
    }
    const raceCtx = await ctxWith({ root: raceRoot, finalizeApproval: racing })
    try {
      await createDraft(raceCtx)
      replaceDraftPage(raceRoot, 1, LANDSCAPE_PAGE)
      const raced = await runTool(raceCtx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'race')
      expect(raced.isError).toBe(true)
      expect(raced.error?.info?.code).toBe('file_stale_version')
    } finally {
      rmSync(raceRoot, { recursive: true, force: true })
    }
  })

  it('enters the formal figure evidence gate and filing preflight after the delivery approval', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const reviewApproval = approvalOf('allowed-once')
    const ctx = await ctxWith({ root, reviewApproval: reviewApproval.face })
    try {
      await createDraft(ctx)
      const finalized = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1, patent_type: 'invention',
      }, 'e1')
      if (finalized.isError === true) throw new Error(text(finalized))
      const value = finalized.value as FinalizeValue

      const review = await runTool(ctx, 'record_figure_review', {
        case_id: 'case-1',
        scope: 'figure-delivery',
        artifact_digest: value.artifact_digest,
        semantic_digest: value.semantic_digest,
        delivered_svg_sha256: value.delivered_svg_sha256,
        acceptance_ref: value.acceptance_ref,
      }, 'e2')
      if (review.isError === true) throw new Error(text(review))
      const acceptedRef = (review.value as { acceptance?: { ref?: string } }).acceptance?.ref
      expect(acceptedRef).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)

      const caseDir = join(root, 'case-1')
      const providers = createFigureCapabilityProviders({ trustedIssuers: ['host'], signatureKey: 'test-key' })
      const evidence = await evaluateFigureEvidence({
        caseDir,
        acceptanceRef: acceptedRef as string,
        figureNumber: 1,
        sourcePaths: [join(root, value.frozen_page_path)],
        gate: 'error',
        providers,
        signal,
      })
      expect(evidence.summary).toMatchObject({
        acceptanceRef: acceptedRef,
        figureNumber: 1,
        evidenceGrade: 'draft',
        status: 'passed',
        manualReview: 'approved',
        consistent: true,
        issues: [],
      })
      expect(evidence.binding?.sourceSha256).toBe(value.page_digest)

      const preflight = createFilingPreflightProvider()
      const inputs = await preflight.resolveFigureInputs({
        caseDir,
        figureCount: 1,
        bindings: [{ figureNumber: 1, artifactRef: value.artifact_ref, artifactDigest: value.artifact_digest }],
      })
      expect(inputs.missing).toEqual([])
      expect(inputs.figureAnalysis?.[0]).toMatchObject({
        figureNumber: 1,
        usable: true,
        figureType: 'mechanical.section',
        components: [{ refNumber: '1' }],
      })
      expect(inputs.numeralTable).toEqual([{ numeral: '1' }])
      expect(inputs.figureContents?.[0]).toMatchObject({ figureNumber: 1, applicationType: 'invention', source: 'line-art' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
