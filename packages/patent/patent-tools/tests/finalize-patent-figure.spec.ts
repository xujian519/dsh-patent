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
import { evaluateFigureEvidence } from '@deepseek-ai/dsh-patent-filing'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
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

type ToolResult = { isError?: boolean; value?: unknown; content: { type: string; text?: string }[] }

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

async function ctxWith(options: {
  root: string
  finalizeApproval?: ApprovalFace | undefined
  reviewApproval?: ApprovalFace | undefined
}): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createDraftPatentFigureTool({
    cwd: options.root,
    workRoot: options.root,
    exportFigure: stubExport(),
    targetOffice: 'cnipa',
  }))
  const finalizeDeps: FinalizePatentFigureDeps = {
    cwd: options.root,
    workRoot: options.root,
    targetOffice: 'cnipa',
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
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name,
    arguments: args,
    agent,
  })
  return result
}

async function createDraft(ctx: Context, root: string, id = 'draft'): Promise<void> {
  const result = await runTool(ctx, 'draft_patent_figure', {
    case_id: 'case-1',
    figure_number: 1,
    type_id: 'mechanical.section',
    figure_input: SECTION_INPUT,
  }, id)
  if (result.isError === true) throw new Error(text(result))
  expect(root).toBeTruthy()
}

describe('finalize_patent_figure', () => {
  it('freezes the draft revision, writes the draft evidence bundle, and stores the finalized state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const ctx = await ctxWith({ root })
    try {
      await createDraft(ctx, root)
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
      const acceptanceFile = parseFigureAcceptanceJson(readFileSync(join(root, value.acceptance_path), 'utf8'))
      const record = acceptanceFile.figures[0]
      if (record === undefined) throw new Error('missing acceptance record')
      expect(record.version).toBe(2)
      if (record.version !== 2) throw new Error('draft 验收记录必须是 version 2')
      expect(record.evidenceGrade).toBe('draft')
      expect(record.artifactRef).toBe(value.artifact_ref)
      expect(record.checks.renderCheck.status).toBe('passed')
      expect(record.checks.deliveryReview?.status).toBe('passed')
      expect(record.checks.compliance?.status).toBe('passed')
      expect(record.manualReview.status).toBe('pending')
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
      expect(text(missing)).toContain('没有草稿')

      await createDraft(ctx, root)
      const stale = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 2,
      }, 'm2')
      expect(stale.isError).toBe(true)
      expect(text(stale)).toContain('修订号已变化')

      const draftSvg = join(root, 'case-1', 'figure-drafts', 'fig-1.svg')
      const original = readFileSync(draftSvg, 'utf8')
      writeFileSync(draftSvg, `${original}\n<!-- tampered -->`)
      const tampered = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm3')
      expect(tampered.isError).toBe(true)
      expect(text(tampered)).toContain('已被改动')
      writeFileSync(draftSvg, original)

      const ok = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm4')
      if (ok.isError === true) throw new Error(text(ok))
      const again = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'm5')
      expect(again.isError).toBe(true)
      expect(text(again)).toContain('已定稿')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('gates finalization with error findings on the host approval, then reopens into a new revision', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const denied = approvalOf('rejected')
    const ctx = await ctxWith({ root, finalizeApproval: denied.face })
    try {
      await createDraft(ctx, root)
      // 直接改写草稿状态注入 error 级发现：模拟渲染复核阻断项。
      const draftFile = join(root, 'case-1', 'figure-drafts', 'fig-1.json')
      const raw = JSON.parse(readFileSync(draftFile, 'utf8')) as { findings: { check: string; severity: string; message: string }[] }
      raw.findings.push({ check: 'text-overlap', severity: 'error', message: '标号 1 被轮廓线贯穿' })
      writeFileSync(draftFile, `${JSON.stringify(raw)}\n`)

      const refused = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'g1')
      expect(refused.isError).toBe(true)
      expect(text(refused)).toContain('error 级为 0')
      expect(denied.reasons.some(reason => reason.includes('text-overlap'))).toBe(true)

      const allowed = approvalOf('allowed-once')
      const ctx2 = await ctxWith({ root, finalizeApproval: allowed.face })
      const ok = await runTool(ctx2, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1,
      }, 'g2')
      if (ok.isError === true) throw new Error(text(ok))
      const value = ok.value as FinalizeValue
      expect(value.approved_with_errors).toBe(true)
      expect(value.error_findings).toBe(1)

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

  it('enters the formal figure evidence gate and filing preflight after the delivery approval', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-'))
    const reviewApproval = approvalOf('allowed-once')
    const ctx = await ctxWith({ root, reviewApproval: reviewApproval.face })
    try {
      await createDraft(ctx, root)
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
