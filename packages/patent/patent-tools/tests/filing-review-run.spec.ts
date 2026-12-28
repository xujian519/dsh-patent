import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  InterruptStageError,
  degraded,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  registerBuiltinAtoms,
  StageHandlerRegistry,
  validateFilingReviewReceipt,
  type PatentModelPort,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import { legalGapsAtom, LegalGapsHandler } from '../src/atoms/legal-gaps.ts'
import { specCheckAtom, SpecCheckHandler } from '../src/atoms/spec-check.ts'
import { figureConsistencyAtom } from '../src/atoms/figure-consistency.ts'

registerBuiltinAtoms()
globalAtomRegistry.register(specCheckAtom)
globalStageHandlerRegistry.register(new SpecCheckHandler())
globalAtomRegistry.register(legalGapsAtom)
globalStageHandlerRegistry.register(new LegalGapsHandler())
globalAtomRegistry.register(figureConsistencyAtom)
globalStageHandlerRegistry.register({
  name: 'figure-consistency',
  category: 'gate',
  async execute(input) {
    const drawings = input.state['has_drawings'] === true
    return {
      figure_consistency_report: drawings ? '附图标记一致性检查：通过。' : '附图标记一致性检查：不适用。',
      figure_consistency_passed: true,
      figure_consistency_findings: [],
      figure_consistency_scope: drawings ? 'case' : 'not_applicable',
      figure_consistency_status: drawings ? 'passed' : 'not_applicable',
      figure_consistency_coverage: { status: drawings ? 'complete' : 'not_applicable', figures: [], unassignedNumerals: [], limitations: [] },
    }
  },
})

const artifactControl = vi.hoisted(() => ({ mismatchRef: false }))

vi.mock('../src/tool/internal/workflow-helpers.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/internal/workflow-helpers.ts')>()
  return {
    ...actual,
    artifactStore: (...args: Parameters<typeof actual.artifactStore>) => {
      const store = actual.artifactStore(...args)
      if (!artifactControl.mismatchRef) return store
      return {
        ...store,
        putContentAddressed: async (...writeArgs: Parameters<typeof store.putContentAddressed>) => {
          const result = await store.putContentAddressed(...writeArgs)
          return writeArgs[1] === 'filing_review'
            ? { ...result, ref: `filing_review@${'0'.repeat(64)}` }
            : result
        },
      }
    },
  }
})

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-filing-review-tool-'))
  dirs.push(dir)
  return dir
}

function toolExec(
  withAgent = false,
  onAppend: (type: string, data: unknown) => void = () => {},
): Parameters<ToolDefinition['execute']>[1] {
  const agent = {
    id: 'sess-1',
    session: { id: 'sess-1', append: (type: string, data: unknown) => { onAppend(type, data) } },
  }
  const context = { signal: new AbortController().signal, callId: ToolCallId('call-1'), ...(withAgent ? { agent } : {}) }
  return context as never
}

function draft(withFigures = false): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN-Q5-0001',
      title: '一种检测装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理机构',
      date: '2026-12-16',
    },
    claims: ['一种检测装置，其特征在于，包括壳体。'],
    abstract: ['本发明公开一种检测装置，包括壳体。'],
    figureFiles: withFigures ? ['fig1.png'] : [],
    patentType: 'invention',
    ...(withFigures ? { abstractFigure: '1' } : {}),
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明要解决的技术问题是现有检测装置精度不足。本发明提供一种检测装置，包括壳体。本发明的有益效果是：检测精度提高。' }],
      drawingDescriptions: withFigures ? [{ kind: 'list', items: ['检测装置的结构示意图'] }] : [],
      embodiment: [{
        kind: 'paragraph',
        text: withFigures ? '实施例1：如图1所示，包括壳体1，检测精度提高。' : '实施例1：包括壳体，检测精度提高。',
      }],
    },
  }
}

function model(options: { readonly dispute?: boolean; readonly degradeEnablement?: boolean } = {}): PatentModelPort {
  return {
    stream: async function* (request) {
      const prompt = request.messages.map(message => message.content).join('\n')
      let text = '{}'
      if (prompt.includes('你是不利方的专利审查员')) {
        text = options.dispute === true
          ? JSON.stringify({
            disputes: [{ category: 'enablement', recommendation: 'add-embodiment', claimNumber: 1, anchor: '包括壳体' }],
            notes: '缺少实施方式',
          })
          : JSON.stringify({ disputes: [], notes: '通过' })
      } else if (prompt.includes('充分公开，能够实现')) {
        text = options.degradeEnablement === true
          ? '不是 JSON'
          : JSON.stringify({
            records: [{
              feature_id: 'C1F1',
              quote: '包括壳体',
              embodiment_id: '实施例1',
              parameter_or_effect: '检测精度提高',
              enabled: true,
            }],
            notes: '支持',
          })
      } else if (prompt.includes('概括范围得到说明书支持')) {
        text = JSON.stringify({
          records: [{
            claim_no: 1,
            generalization: '检测装置',
            quote: '包括壳体',
            parallel_lower_levels: ['包括壳体'],
            all_parallel_same_effect: true,
            defect: 'none',
            reason: '实施例1支持',
          }],
          notes: '支持',
        })
      }
      yield { type: 'delta', text }
      yield { type: 'done' }
    },
  }
}

async function runFiling(
  extra: Record<string, unknown> = {},
  options: {
    readonly dispute?: boolean
    readonly degradeEnablement?: boolean
    readonly cwd?: string
    readonly handlers?: StageHandlerRegistry
  } = {},
): Promise<{ value: PatentWorkflowRunOutput; events: Array<{ type: string; data: unknown }>; cwd: string }> {
  const cwd = options.cwd ?? await makeCwd()
  const events: Array<{ type: string; data: unknown }> = []
  const tool = createPatentWorkflowRunTool({
    model: model(options),
    search: async () => [],
    cwd,
    ...(options.handlers === undefined ? {} : { handlers: options.handlers }),
  })
  const value = await tool.execute({
    manifestId: 'patent_filing_review_v1',
    caseId: 'CN-Q5-0001',
    input: '',
    draft: draft(),
    ...extra,
  }, toolExec(true, (type, data) => { events.push({ type, data }) })) as PatentWorkflowRunOutput
  return { value, events, cwd }
}

describe('patent_filing_review_v1', () => {
  it('runs the fixed eight stages, persists a passing receipt, renders it and logs the event', async () => {
    const { value, events, cwd } = await runFiling({ figureEvidenceRefs: [`figure_acceptance@${'d'.repeat(64)}`] })
    expect(value.ok).toBe(true)
    expect(value.evaluated).toBe(true)
    expect(value.completed).toBe(true)
    expect(value.degradedSteps).toEqual([])
    expect(value.filingReview?.receipt).toMatchObject({
      manifestId: 'patent_filing_review_v1',
      caseId: 'CN-Q5-0001',
      evaluated: true,
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
      completed: true,
      failed: 0,
      unassessed: 0,
      readiness: 'checks-clear',
    })
    const receipt = value.filingReview!.receipt
    expect(receipt.verdicts.map(verdict => verdict.gate)).toEqual([
      'spec_check', 'figure_consistency', 'enablement_report', 'claim_breadth',
      'draft_review', 'revision_ledger', 'legal_gaps', 'draft_quality',
    ])
    expect(receipt.verdicts.every(verdict => verdict.status === 'passed')).toBe(true)
    expect(receipt.revisionLedger.status).toBe('cleared')
    expect(value.filingReview?.receiptRef).toBe(filingReviewReceiptRef(receipt))
    const caseDir = join(cwd, 'data', 'cases', 'CN-Q5-0001')
    const stored = await getArtifact(caseDir, value.filingReview!.receiptRef)
    expect(JSON.parse(stored.text)).toEqual(receipt)
    expect(renderWorkflowRun(value)).toContain('申请文件审核：')
    expect(renderWorkflowRun(value)).toContain('处置 checks-clear')
    const filingEvent = events.find(event => event.type === 'patent/filing-review')
    expect(filingEvent?.data).toMatchObject({
      manifestId: 'patent_filing_review_v1',
      receiptRef: value.filingReview?.receiptRef,
    })
    expect(events.some(event => event.type === 'patent/workflow-run')).toBe(true)
  })

  it('records a quality failure while completed stays true', async () => {
    const { value } = await runFiling({}, { dispute: true })
    expect(value.ok).toBe(true)
    expect(value.completed).toBe(true)
    expect(value.evaluated).toBe(true)
    const receipt = value.filingReview!.receipt
    expect(receipt.completed).toBe(true)
    expect(receipt.failed).toBeGreaterThan(0)
    expect(receipt.unassessed).toBe(0)
    expect(receipt.readiness).toBe('revision-required')
    expect(receipt.revisionLedger.status).toBe('uncleared')
    expect(receipt.verdicts.find(verdict => verdict.gate === 'draft_review')?.status).toBe('failed')
    expect(receipt.verdicts.find(verdict => verdict.gate === 'revision_ledger')?.status).toBe('failed')
  })

  it('records degraded stages as unassessed with completed=false', async () => {
    const { value } = await runFiling({}, { degradeEnablement: true })
    expect(value.ok).toBe(true)
    expect(value.completed).toBe(false)
    expect(value.degradedSteps).toContain('enablement_report')
    const receipt = value.filingReview!.receipt
    expect(receipt.completed).toBe(false)
    expect(receipt.degradedSteps).toContain('enablement_report')
    expect(receipt.verdicts.find(verdict => verdict.gate === 'enablement_report')?.status).toBe('unassessed')
    expect(receipt.unassessed).toBeGreaterThan(0)
    expect(receipt.readiness).toBe('undetermined')
  })

  it('marks a missing legal-gaps signal as unassessed', async () => {
    const handlers = new StageHandlerRegistry()
    for (const handler of globalStageHandlerRegistry.list()) handlers.register(handler)
    handlers.register({
      name: 'legal-gaps',
      category: 'gate',
      async execute() {
        return degraded('legal-gaps', '缺少必需输入')
      },
    })
    const { value } = await runFiling({}, { handlers })
    expect(value.ok).toBe(true)
    const receipt = value.filingReview!.receipt
    expect(receipt.verdicts.find(verdict => verdict.gate === 'legal_gaps')?.status).toBe('unassessed')
    expect(receipt.unassessed).toBeGreaterThan(0)
    expect(receipt.readiness).toBe('undetermined')
  })

  it('covers figure inputs and projection digest binding', async () => {
    const draftWithFigure = draft(true)
    const figureAnalysis = [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }]
    const numeralTable = [{ numeral: '1' }]
    const { value } = await runFiling({
      draft: draftWithFigure,
      figureAnalysis,
      numeralTable: JSON.stringify(numeralTable),
      figureEvidenceRefs: [` figure_acceptance@${'d'.repeat(64)} `],
    })
    expect(value.ok).toBe(true)
    const receipt = value.filingReview!.receipt
    const projection = filingDraftProjectionFromDraft(draftWithFigure, filingTextsFromDraft(draftWithFigure), {
      figureAnalysis,
      numeralTable,
      figureEvidenceRefs: [`figure_acceptance@${'d'.repeat(64)}`],
    })
    expect(receipt.draftDigest).toBe(filingDraftProjectionDigest(projection))
    const paddedProjection = filingDraftProjectionFromDraft(draftWithFigure, filingTextsFromDraft(draftWithFigure), {
      figureAnalysis,
      numeralTable,
      figureEvidenceRefs: [` figure_acceptance@${'d'.repeat(64)} `],
    })
    expect(receipt.draftDigest).toBe(filingDraftProjectionDigest(paddedProjection))
  })

  it('does not write a receipt or event for an interrupted run', async () => {
    const handlers = new StageHandlerRegistry()
    for (const handler of globalStageHandlerRegistry.list()) handlers.register(handler)
    handlers.register({
      name: 'spec-check',
      category: 'gate',
      async execute() {
        throw new InterruptStageError('spec_check', '等待人工确认', { outcome: 'paused' })
      },
    })
    const { value, events, cwd } = await runFiling({}, { handlers })
    expect(value.ok).toBe(true)
    expect(value.interruptNote).toBeDefined()
    expect(value.filingReview).toBeUndefined()
    expect(value.evaluated).toBeUndefined()
    expect(events.some(event => event.type === 'patent/filing-review')).toBe(false)
    expect(existsSync(join(cwd, 'data', 'cases', 'CN-Q5-0001', 'artifacts'))).toBe(false)
  })

  it('folds a degraded gate as unassessed even when its handler also wrote a verdict key', async () => {
    const handlers = new StageHandlerRegistry()
    for (const handler of globalStageHandlerRegistry.list()) handlers.register(handler)
    handlers.register({
      name: 'legal-gaps',
      category: 'gate',
      async execute() {
        return {
          ...degraded('legal-gaps', '部分输入缺失'),
          legal_gaps_passed: true,
          legal_gaps_report: '部分通过',
          legal_gaps_items: [],
          legal_gaps_unassessed: [],
        }
      },
    })
    const { value } = await runFiling({}, { handlers })
    expect(value.ok).toBe(true)
    expect(value.degradedSteps).toContain('legal_gaps')
    const receipt = value.filingReview!.receipt
    expect(validateFilingReviewReceipt(receipt)).toEqual(receipt)
    expect(receipt.verdicts.find(verdict => verdict.gate === 'legal_gaps')?.status).toBe('unassessed')
    console.log('VERDICTS', JSON.stringify(receipt.verdicts))
    expect(receipt.verdicts.find(verdict => verdict.gate === 'draft_quality')?.status).toBe('unassessed')
  })

  it('records an empty main output as degraded and keeps the receipt consistent', async () => {
    const handlers = new StageHandlerRegistry()
    for (const handler of globalStageHandlerRegistry.list()) handlers.register(handler)
    handlers.register({
      name: 'spec-check',
      category: 'gate',
      async execute() {
        return { spec_check_passed: true }
      },
    })
    handlers.register({
      name: 'legal-gaps',
      category: 'gate',
      async execute() {
        return {
          legal_gaps_report: '通过',
          legal_gaps_passed: true,
          legal_gaps_items: [],
          legal_gaps_unassessed: [],
        }
      },
    })
    const { value } = await runFiling({}, { handlers })
    expect(value.ok).toBe(true)
    expect(value.degradedSteps).toContain('spec_check')
    const receipt = value.filingReview!.receipt
    expect(validateFilingReviewReceipt(receipt)).toEqual(receipt)
    expect(receipt.verdicts.find(verdict => verdict.gate === 'spec_check')?.status).toBe('unassessed')
    expect(receipt.verdicts.find(verdict => verdict.gate === 'draft_quality')?.status).toBe('unassessed')
  })

  it('rejects a stored receipt whose reference differs from its content digest', async () => {
    artifactControl.mismatchRef = true
    try {
      const failure = await runFiling({}).then(() => undefined, (error: unknown) => error)
      expect(failure).toMatchObject({ code: 'tool_execution_failed' })
      expect(String(failure)).toContain('内容摘要')
    } finally {
      artifactControl.mismatchRef = false
    }
  })

  it('reports a receipt write failure instead of returning an unpersisted receipt', async () => {
    const cwd = await makeCwd()
    const caseDir = join(cwd, 'data', 'cases', 'CN-Q5-0001')
    await mkdir(caseDir, { recursive: true })
    await writeFile(join(caseDir, 'artifacts'), 'occupied')
    const failure = await runFiling({}, { cwd }).then(() => undefined, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'tool_execution_failed' })
    expect(String(failure)).toContain('申请文件审核 receipt')
  })

  it('rejects missing or conflicting filing inputs at the tool boundary', async () => {
    const cwd = await makeCwd()
    const tool = createPatentWorkflowRunTool({ model: model(), search: async () => [], cwd })
    const base = { manifestId: 'patent_filing_review_v1', input: '', draft: draft() }
    await expect(tool.execute(base, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ manifestId: 'patent_filing_review_v1', caseId: 'CN-Q5-0001', input: '' }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', title: '冲突标题' }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', resumePaused: true }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', approveStageIds: ['x'] }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', numeralTable: [{ numeral: '' }] }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', numeralTable: '[1]' }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', figureEvidenceRefs: [' '] }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', figureEvidenceRefs: ['figure_acceptance@short'] }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ ...base, caseId: 'CN-Q5-0001', figureEvidenceRefs: [`figure_acceptance@${'D'.repeat(64)}`] }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      manifestId: 'patent_novelty_v1', input: 'x', draft: draft(),
    }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      graph: 'novelty', input: 'x', draft: draft(),
    }, toolExec())).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })
})
