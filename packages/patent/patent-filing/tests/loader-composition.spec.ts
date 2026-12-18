// Proves the plugin is a real, Loader-composed config: booting a cordis.yml
// registers both filing tools, and a dispatch through the tool runtime reaches
// the packaged engine assets and comes back as model-facing prose.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Context as CordisContext } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  buildFilingReviewReceipt,
  draftTextsDigest,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  FigureAcceptanceFile,
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureId,
  LegacyDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PatentFiling from '@deepseek-ai/dsh-patent-filing'
import * as PatentTools from '@deepseek-ai/dsh-patent-tools'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'

/**
 * Import mapped source modules without claiming support for Node's HMR internals:
 * only `import` is used, and every other member fails loudly if the Loader reaches it.
 * @param importModule - resolves one specifier to its already-imported module.
 * @returns a typed Node 24 loader holding that module map.
 */
function sourceModuleLoader(importModule: (specifier: string) => Promise<unknown>): ModuleLoaderV2 {
  return {
    version: 'v2',
    import: importModule,
    loadCache: new Map(),
    register(): never { throw new Error('unexpected module hook registration') },
    getOrCreateModuleJob(): never { throw new Error('unexpected module job creation') },
    resolveSync(): never { throw new Error('unexpected synchronous module resolution') },
    load(): never { throw new Error('unexpected module load') },
  }
}

/** What the packaged build.py prints for a successful build. */
const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 3,
  upstream_numbering_seen: 0,
  template_style: {
    section_count: 5,
    eastAsia: '宋体',
    ascii: 'Times New Roman',
    cs: 'Times New Roman',
    size_pt: 12,
    line_spacing: 1.5,
    first_line_indent: 0,
    sizes_pt: [12],
    line_spacings: [1.5],
  },
})

/** What the packaged verify.py prints for a document that passes every assertion. */
const VERIFY_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要', '摘要附图', '权利要求书', '说明书', '说明书附图'],
    paragraphs: 3,
    claims: 1,
    numbering: '1..3',
    tables: 0,
    figures: 2,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

/** One check report with a fixed status. */
function checkReport(status: FigureCheckReport['status'], summary: string): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary }
}

/** Minimal five-check set the fixture provider returns. */
function figureChecks(consistent: boolean): FigureChecks {
  return {
    renderCheck: consistent
      ? checkReport('passed', '未发现图面缺陷。')
      : {
        status: 'failed',
        findings: [{ check: 'fixture-mismatch', severity: 'blocking', message: '测试替身：重算不一致' }],
        assessmentIssues: [],
        summary: '复核发现不一致。',
      },
    annotationCheck: checkReport('passed', '测试替身：标注检查通过。'),
    analysisComparison: checkReport('passed', '测试替身：分析比对通过。'),
    reproducibilityCheck: checkReport('passed', '测试替身：可复现性通过。'),
    evidenceCheck: { ...checkReport('passed', '测试替身：证据检查通过。'), objects: [] },
  }
}

/** The digest form repeated 64 times. */
const hex = (value: string): string => value.repeat(64)

/** 测试附图的内容与摘要；成文读回按同一份字节核对内嵌媒体。 */
const FIGURE_BYTES = 'png'
const FIGURE_SHA256 = createHash('sha256').update(FIGURE_BYTES).digest('hex')

/**
 * Build a Loader module that publishes the three capability providers.
 *
 * The fixture keeps the consumer honest: `patent-filing` must call the published
 * services rather than inspect acceptance JSON itself. `consistent` selects the
 * verification outcome so one boot can replace another provider.
 * @param consistent - whether the verification provider reports matching checks.
 * @returns a Cordis plugin module with `name` and `apply`.
 */
function capabilityModule(consistent: boolean): { name: string; apply(ctx: CordisContext): void } {
  const artifact: LegacyDrawingArtifact = {
    version: 1,
    caseId: 'case-1' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: { ref: 'figure-input.json', sha256: hex('a'), mediaType: 'application/json' },
    supportingEvidence: [],
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: {
      renderer: 'svg-emitter',
      version: '1',
      environment: { fontFiles: [], platform: 'darwin' },
    },
    digests: {
      legacySemanticDigest: hex('d'),
      figureSourceDigest: hex('e'),
      configDigest: hex('f'),
      environmentDigest: hex('0'),
      artifactDigest: hex('1'),
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: hex('2'), deliveredSvgSha256: hex('2'), rasterSha256: FIGURE_SHA256 },
  }
  const checks = figureChecks(consistent)
  const record: FigureAcceptanceRecord = {
    version: 1,
    scope: 'figure',
    recordDigest: hex('3'),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef: `drawing_artifact@${hex('4')}`,
    artifactDigest: artifact.digests.artifactDigest,
    checks,
    manualReview: { status: 'approved', approvalReceiptRef: `figure_review@${hex('5')}` },
  }
  const acceptance: FigureAcceptanceFile = {
    version: 1,
    recordDigest: hex('6'),
    generatedBy: { tool: 'fixture', version: '1' },
    figures: [record],
    case: {
      version: 1,
      scope: 'case',
      caseId: artifact.caseId,
      figures: [{
        figureNumber: 1,
        artifactDigest: artifact.digests.artifactDigest,
        recordDigest: record.recordDigest,
      }],
      checks: {
        setConsistency: checkReport('not_assessed', '测试替身不核对图集。'),
        claimReferenceCheck: checkReport('not_assessed', '测试替身不核对权项引用。'),
        claimRelationCheck: checkReport('not_assessed', '测试替身不核对权项关系。'),
      },
      summary: '测试替身的验收文件。',
    },
  }
  const providers: FigureCapabilityProviders = {
    artifacts: {
      read(request) {
        return Promise.resolve({
          acceptanceRef: request.acceptanceRef,
          acceptance,
          record,
          artifactRef: record.artifactRef,
          artifact,
        })
      },
    },
    verification: {
      verify() {
        return Promise.resolve({
          checks,
          consistent,
          issues: consistent
            ? []
            : [{ code: 'content-mismatch' as const, check: 'renderCheck', message: '测试替身：重算不一致' }],
        })
      },
    },
    approvals: {
      verify() {
        return Promise.resolve({
          receiptRef: `figure_review@${hex('5')}`,
          issuer: 'fixture',
          decision: 'approved' as const,
        })
      },
    },
    filingPreflight: {
      resolveFigureInputs: async () => ({ figureAnalysis: [], numeralTable: [], missing: [] }),
      auditDraft: (request) => {
        const texts = PatentFiling.filingTextsFromDraft(request.draft)
        return {
          violations: [],
          notAssessed: [],
          formalBlockingPassed: true,
          draftDigest: draftTextsDigest({
            text: texts.text,
            claims: texts.claims,
            abstract: texts.abstract,
            title: request.draft.meta.title,
          }),
        }
      },
    },
    filingReview: {
      verify: async (request) => {
        const receipt = buildFilingReviewReceipt({
          caseId: request.caseId,
          draftDigest: request.draftDigest,
          projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
          completed: true,
          degradedSteps: [],
          state: {
            profile: 'filing',
            spec_check_passed: true,
            figure_consistency_status: 'not_applicable',
            figure_consistency_findings: [],
            enablement_passed: true,
            claim_breadth_passed: true,
            draft_review_passed: true,
            revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
            legal_gaps_passed: true,
            draft_quality_matrix: {
              verdicts: [],
              passed: 7,
              failed: 0,
              unassessed: 0,
              assessed: 7,
              score: 100,
              passedAll: true,
              readiness: 'checks-clear',
            },
          },
        })
        return { receiptRef: request.receiptRef, receipt }
      },
    },
  }
  return {
    name: 'figure-capability-fixture',
    apply(ctx: CordisContext): void {
      ctx.provide('patentFigureCapabilities', providers)
    },
  }
}

let root: string | undefined
let context: Context | undefined
let outDir: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  for (const dir of [root, outDir]) {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
  root = undefined
  outDir = undefined
})

/** Boot options for the Loader composition: provider mode and evidence gate. */
type BootOptions = {
  /** `none` mounts no provider row, so the consumer must report a missing capability. */
  readonly capabilities?: 'consistent' | 'inconsistent' | 'none'
  readonly evidenceGate?: 'off' | 'warning' | 'error'
  /** Mount the real patent-tools row with preset-like capability config instead of the fixture provider. */
  readonly tools?: boolean
}

/** Boot a cordis.yml carrying the plugin and a stub interpreter, and return the context. */
async function boot(options: BootOptions = {}): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-loader-'))
  outDir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-out-'))
  const interpreter = join(root, 'python3')
  const figure = join(outDir, 'fig1.png')
  await writeFile(interpreter, '#!/bin/sh\nexit 0\n')
  await writeFile(figure, 'png')
  const configPath = join(root, 'cordis.yml')
  const rows = [
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-registry-native'",
  ]
  if (options.capabilities !== undefined && options.capabilities !== 'none') {
    rows.push("- name: 'figure-capability-fixture'")
  }
  if (options.tools === true) {
    rows.push(
      "- name: '@deepseek-ai/dsh-patent-tools'",
      '  config:',
      '    workflowStageBudget: 32',
      '    provideFigureCapabilities: true',
      '    figureApprovalIssuer: dsh-patent',
      `    workbenchCaseRoot: ${root}`,
      `    figureIndexFile: ${join(root, 'figure-index.json')}`,
      `    figureNumeralsFile: ${join(root, 'figure-numerals.json')}`,
      `    chemistryIndexFile: ${join(root, 'chemistry-index.json')}`,
      `    noteDir: ${join(root, 'notes')}`,
      '',
    )
  }
  rows.push(
    "- name: '@deepseek-ai/dsh-patent-filing'",
    '  config:',
    `    pythonPath: ${interpreter}`,
    `    outputRoot: ${outDir}`,
    `    workbenchCaseRoot: ${root}`,
    `    figureEvidenceGate: ${options.evidenceGate ?? 'off'}`,
    '',
  )
  await writeFile(configPath, rows.join('\n'))

  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  context = ctx
  ctx.provide('subprocess', fakeSubprocess((spec: SubprocessSpawnSpec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('verify.py')) {
      const profile = argv[argv.indexOf('--delivery-profile') + 1] ?? 'review'
      const policyDigest = argv[argv.indexOf('--content-policy-sha256') + 1] ?? `sha256:${'0'.repeat(64)}`
      const report = JSON.parse(VERIFY_REPORT) as { info: Record<string, unknown> }
      report.info['content_hygiene'] = {
        delivery_profile: profile,
        policy_digest: policyDigest,
        internalTraces: [],
        bodyPlaceholders: [],
        bibliographicPlaceholders: [],
        effectSourceHints: [],
      }
      return stdoutHandle(JSON.stringify(report))
    }
    // 成文成功后立刻验收：验收读的是 build.py 按 --out 写出的文件。
    const out = argv[argv.indexOf('--out') + 1]
    const contentPath = argv[argv.indexOf('--content') + 1]
    if (out !== undefined && contentPath !== undefined) {
      // 读回核对按 DOCX 媒体字节比对：替身必须写出携带同一份附图的真实 ZIP。
      const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
      const entries: Record<string, Uint8Array> = { '[Content_Types].xml': strToU8('<Types/>') }
      content.figures.forEach((figure, index) => {
        entries[`word/media/image${String(index + 1)}.png`] = new Uint8Array(readFileSync(figure))
      })
      writeFileSync(out, zipSync(entries))
    } else if (out !== undefined) {
      writeFileSync(out, 'docx')
    }
    return stdoutHandle(BUILD_REPORT)
  }).spawner)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-patent-filing', PatentFiling],
    ['@deepseek-ai/dsh-patent-tools', PatentTools],
  ])
  if (options.capabilities !== undefined && options.capabilities !== 'none') {
    modules.set('figure-capability-fixture', capabilityModule(options.capabilities === 'consistent'))
  }
  ctx.loader.internal = sourceModuleLoader(async (specifier: string) => {
    if (!modules.has(specifier)) throw new Error('unexpected Loader import: ' + specifier)
    return modules.get(specifier)
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

describe('patent-filing real Loader composition through cordis.yml', () => {
  it('boots and registers both filing tools', async () => {
    const ctx = await boot()
    const names = ctx.tools.getAll().map(schema => schema.name)
    expect(names).toContain('build_patent_filing')
    expect(names).toContain('verify_patent_filing')
  }, 30_000)

  it('builds through the tool runtime and answers with model-facing prose', async () => {
    const ctx = await boot()
    const figure = join(outDir ?? '', 'fig1.png')
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('patent-filing-build'),
      name: 'build_patent_filing',
      arguments: {
        draft: {
          meta: { caseNumber: 'CN2026-0001', title: '一种装置', applicant: '示例申请人', inventor: '示例发明人', agent: '示例代理', date: '2026-10-09' },
          claims: ['一种装置，其特征在于，包括本体。'],
          abstract: ['摘要正文。'],
          figureFiles: [figure],
          sections: {
            technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
            background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
            summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
            drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
            embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
          },
        },
        outputName: '案卷_申请文件',
      },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const value = result.value as { docxPath: string; numberingTotal: number }
    expect(value.docxPath).toBe(join(outDir ?? '', '案卷_申请文件（待确认稿，非提交件）.docx'))
    expect(value.numberingTotal).toBe(3)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain(`成品：${join(outDir ?? '', '案卷_申请文件（待确认稿，非提交件）.docx')}`)
    expect(text).toContain('段落编号：3 条')
    // 成文后自动验收：结论随成品一起回到模型面前，不依赖模型再调一次 verify。
    expect(text).toContain('验收：✅ 断言全部通过（分节 5 · 权项 1 · 附图 2）')
  }, 30_000)

  it('delivers a formal filing through the real Loader with review and signoff providers', async () => {
    const ctx = await boot({ capabilities: 'consistent' })
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('patent-filing-formal-build'),
      name: 'build_patent_filing',
      arguments: {
        draft: {
          meta: {
            caseNumber: 'CN2026-0003',
            title: '一种装置',
            applicant: '待补录',
            inventor: '示例发明人',
            agent: '____',
            date: '2026-12-16',
          },
          claims: ['一种装置，其特征在于，包括本体。'],
          abstract: ['本发明公开一种装置，包括本体。'],
          figureFiles: [],
          sections: {
            technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
            background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
            summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
            drawingDescriptions: [],
            embodiment: [{ kind: 'paragraph', text: '下面结合实施例说明。' }],
          },
        },
        outputName: '正式申请',
        deliveryProfile: 'formal',
        caseId: 'case-1',
        filing_review_ref: `filing_review@${hex('8')}`,
        signing_receipt_ref: `figure_review@${hex('5')}`,
      },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const value = result.value as { deliveryProfile: string; docxPath: string; signingReceiptRef: string }
    expect(value.deliveryProfile).toBe('formal')
    expect(value.docxPath).toMatch(/\.formal-[0-9a-f]{64}\.docx$/u)
    expect(value.signingReceiptRef).toBe(`figure_review@${hex('5')}`)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('交付档：formal（正式提交件）')
    expect(text).toContain('待补录著录项：applicant=待补录、agent=____')
  }, 30_000)
})

/** Minimal valid draft for the capability-composition cases. */
function evidenceDraft(figure: string) {
  return {
    meta: { caseNumber: 'CN2026-0002', title: '一种装置', applicant: '示例申请人', inventor: '示例发明人', agent: '示例代理', date: '2026-12-05' },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [figure],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

describe('patent-filing figure capability composition', () => {
  /** Build one draft with an acceptance ref through the real Loader. */
  async function buildWithEvidence(options: BootOptions) {
    const ctx = await boot(options)
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('patent-filing-evidence'),
      name: 'build_patent_filing',
      arguments: {
        draft: evidenceDraft(join(outDir ?? '', 'fig1.png')),
        outputName: '证据成文',
        caseId: 'case-1',
        acceptance_ref: `figure_acceptance@${hex('7')}`,
        figure_number: 1,
      },
    })
    return { result, ctx }
  }

  it('consumes the published providers and reports the recomputed evidence', async () => {
    const { result } = await buildWithEvidence({ capabilities: 'consistent', evidenceGate: 'warning' })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const value = result.value as {
      figureEvidence: {
        status: string
        consistent: boolean
        manualReview: string
        artifactRef: string
      }
    }
    expect(value.figureEvidence.status).toBe('passed')
    expect(value.figureEvidence.consistent).toBe(true)
    expect(value.figureEvidence.manualReview).toBe('approved')
    expect(value.figureEvidence.artifactRef).toBe(`drawing_artifact@${hex('4')}`)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain(`附图证据：figure_acceptance@${hex('7')} → 图 1`)
    expect(text).toContain('复核：一致 · 证据等级 pdir · 检查状态 passed')
  }, 30_000)

  it('changes the build result when the verification provider is replaced', async () => {
    const { result } = await buildWithEvidence({ capabilities: 'inconsistent', evidenceGate: 'warning' })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const value = result.value as { figureEvidence: { status: string; consistent: boolean } }
    expect(value.figureEvidence.status).toBe('failed')
    expect(value.figureEvidence.consistent).toBe(false)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('复核：不一致 · 检查状态 failed')
  }, 30_000)

  it('reports setup_required in the error gate when no provider is composed', async () => {
    const { result } = await buildWithEvidence({ capabilities: 'none', evidenceGate: 'error' })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected failure')
    expect(result.error?.info).toMatchObject({ code: 'setup_required' })
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('patentFigureCapabilities')
  }, 30_000)
})

describe('capability preflight through the real Loader composition', () => {
  /** Shape of the capability output checked by the tool runtime. */
  type CapabilityOutput = {
    action: string
    capabilities: {
      figureless: boolean
      solvable: { available: boolean }
      formallyBuildable: {
        available: boolean
        blockers: { id: string }[]
      }
      finalDeliverable: {
        available: boolean
        blockers: { id: string; remedy: string }[]
      }
    }
  }

  it('reports preset-like configuration gaps before acting without requiring CAD for a figureless case', async () => {
    const ctx = await boot({ tools: true })
    const signal = new AbortController().signal
    const figureless = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('pdir-capabilities-figureless'),
      name: 'build_pdir_figure_artifact',
      arguments: { action: 'capabilities', case_id: 'case-1' },
    })
    expect(figureless.isError).toBe(false)
    if (figureless.isError) throw new Error('expected success')
    const figurelessValue = figureless.value as CapabilityOutput
    expect(figurelessValue.action).toBe('capabilities')
    expect(figurelessValue.capabilities).toMatchObject({
      figureless: true,
      solvable: { available: true },
      formallyBuildable: { available: true },
      finalDeliverable: { available: false },
    })
    expect(figurelessValue.capabilities.finalDeliverable.blockers.map(blocker => blocker.id).sort()).toEqual([
      'approval-service',
      'signing-config',
    ])
    const figurelessText = figureless.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(figurelessText).toContain('能力预检（无图案件）')
    expect(figurelessText).not.toContain('CAD')

    const flowPath = join(root ?? '', 'flow.input.json')
    await writeFile(flowPath, JSON.stringify({
      figure_number: 1,
      figure_type: 'flowchart',
      numerals: { a: '1', b: '2' },
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '结束', next: [] },
      ],
    }), 'utf8')
    const flow = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('pdir-capabilities-flow'),
      name: 'build_pdir_figure_artifact',
      arguments: { action: 'capabilities', case_id: 'case-1', figure_input: flowPath },
    })
    expect(flow.isError).toBe(false)
    if (flow.isError) throw new Error('expected success')
    const flowValue = flow.value as CapabilityOutput
    expect(flowValue.capabilities).toMatchObject({
      figureless: false,
      solvable: { available: true },
      formallyBuildable: { available: false },
      finalDeliverable: { available: false },
    })
    expect(flowValue.capabilities.formallyBuildable.blockers.map(blocker => blocker.id).sort()).toEqual([
      'approval-service',
      'font-files',
      'signing-config',
    ])
    const flowText = flow.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(flowText).toContain('能力预检（图型 software.flow）')
    expect(flowText).toContain('Config.figureFontFiles')
    expect(flowText).not.toContain('graphviz-layout')
  }, 30_000)
})

describe('patent-filing verification through the tool runtime', () => {
  it('answers with the assertion report as model-facing prose', async () => {
    const ctx = await boot()
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('patent-filing-verify'),
      name: 'verify_patent_filing',
      // 引擎是替身，验收只检查文件存在；用本场景已写入的桩文件。验收工具按会话工作目录限定 docx。
      arguments: { docx: join(outDir ?? '', 'fig1.png') },
      agent: { session: { header: { cwd: outDir ?? '' } } } as never,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const value = result.value as { passed: boolean; errors: string[]; info: { sections: number } }
    expect(value.passed).toBe(true)
    expect(value.info.sections).toBe(5)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('✅ 断言全部通过')
    expect(text).toContain('分节 5（说明书摘要 / 摘要附图 / 权利要求书 / 说明书 / 说明书附图）')
  }, 30_000)
})
