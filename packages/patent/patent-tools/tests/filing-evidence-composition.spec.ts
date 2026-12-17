/**
 * 真实组合的成文证据用例：`patent-tools` 的能力提供方、`patent-workflow` 的只读
 * 两级引用读取器与 `patent-filing` 的成文门禁在同一进程内装配。
 *
 * 夹具不使用替身提供方：artifact 与验收文件由本包的真实构造器写出，读取器按
 * 内容寻址重算，成文门禁消费重算结果。这样取消读取器里的显式引用绑定校验时，
 * 本文件的成文用例会失败。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  approvalCaseId,
  buildFilingReviewReceipt,
  canonicalJson,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  recordDigest,
  sha256Hex,
  validateSpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  FigureAcceptanceFileV2,
  FilingReviewReceipt,
  FigureAcceptanceRecordV2,
  FigureId,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { putApprovalReceipt, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildFiling,
  filingTextsFromDraft,
  defaultSpecPath,
  defaultTemplatePath,
  verifyFiling,
  type BuildEngineOptions,
} from '@deepseek-ai/dsh-patent-filing'
import SubprocessRuntime from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessHandle,
  SubprocessOutputReader,
  SubprocessSpawnSpec,
  SubprocessTerminalEnvironment,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { buildLegacyDrawingArtifact, serializeLegacyArtifact } from '../src/figure/artifact.ts'
import { buildFigureAcceptanceFile, buildFigureFormChecks, applyApprovalReceipt, writeFigureAcceptanceFile } from '../src/figure/acceptance.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { checkFigureDelivery } from '../src/figure/delivery-review.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'

/** 成文引擎的替身报告；字段与真实引擎输出一致。 */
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

/** 验收脚本的替身报告；字段与真实脚本输出一致。 */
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
    figures: 1,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

/** 入文位图的字节；读回 DOCX 时按同一份字节核对媒体。 */
const RASTER_BYTES = 'png'

/** 一组合法 SVG；渲染检查与交付复核把它当最终图面。 */
function svgText(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="60mm" viewBox="0 0 30 60">
  <rect x="5" y="5" width="20" height="30" fill="none" stroke="#000" stroke-width="0.35"/>
  <text x="10" y="15" font-size="5">1</text>
</svg>`
}

/** 64 位摘要占位。 */
const hex = (value: string): string => value.repeat(64)

/** 一段子进程输出。 */
function stdoutHandle(stdout: string): SubprocessHandle {
  const reader = (text: string): SubprocessOutputReader => ({
    readFrom: (from: number) => ({ text: text.slice(from), nextOffset: text.length, lossy: false }),
  })
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: { stdout: reader(stdout), stderr: reader('') },
    done: Promise.resolve({ exitCode: 0, signal: null }),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

/** 按脚本名模拟栅格化、成文与验收三个引擎入口。 */
class EngineStub extends SubprocessRuntime {
  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const argv = spec.argv
    const script = argv[1] ?? ''
    if (script.endsWith('render_figures.py')) {
      const source = argv[argv.indexOf('--svg-file') + 1]
      const outDir = argv[argv.indexOf('--out-dir') + 1]
      if (source === undefined || outDir === undefined) {
        throw new Error('render_figures 缺少 --svg-file 或 --out-dir')
      }
      mkdirSync(outDir, { recursive: true })
      const raster = join(outDir, `${basename(source).replace(/\.svg$/i, '')}.png`)
      writeFileSync(raster, RASTER_BYTES)
      return stdoutHandle(JSON.stringify({ figures: [raster] }))
    }
    if (script.endsWith('build.py')) {
      const contentPath = argv[argv.indexOf('--content') + 1]
      const out = argv[argv.indexOf('--out') + 1]
      if (contentPath === undefined || out === undefined) {
        throw new Error('build.py 缺少 --content 或 --out')
      }
      const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
      const entries: Record<string, Uint8Array> = { '[Content_Types].xml': strToU8('<Types/>') }
      content.figures.forEach((figure, index) => {
        entries[`word/media/image${String(index + 1)}.png`] = new Uint8Array(readFileSync(figure))
      })
      writeFileSync(out, zipSync(entries))
      return stdoutHandle(BUILD_REPORT)
    }
    if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
    throw new Error(`意外的子进程：${argv.join(' ')}`)
  }

  override resolveExecutable(): Promise<string> {
    return Promise.resolve('/usr/bin/python3')
  }

  override terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }

  override spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return Promise.reject(new Error('本用例不分配终端'))
  }
}

/** 真实读写的案卷夹具。 */
type SeededCase = {
  readonly caseDir: string
  readonly svgPath: string
  readonly artifactRef: string
  readonly artifactText: string
  readonly acceptanceRef: string
  readonly acceptance: FigureAcceptanceFileV2
}

/**
 * 用本包真实的 artifact／验收构造器与存储写入一个案卷。
 * @param caseDir - 案卷根目录。
 * @returns 引用与文件。
 */
async function seedCase(caseDir: string): Promise<SeededCase> {
  const svg = svgText()
  const svgPath = join(caseDir, 'fig1.svg')
  writeFileSync(svgPath, svg)
  const inputText = JSON.stringify({ svg, numerals: [] })
  writeFileSync(join(caseDir, 'figure-input.json'), inputText)
  const artifact = buildLegacyDrawingArtifact({
    caseId: caseDir as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: {
      ref: 'figure-input.json',
      sha256: sha256Hex(inputText),
      mediaType: 'application/json',
    },
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: {
      renderer: 'svg-emitter',
      version: '1',
      environment: { fontFiles: [], platform: 'darwin' },
    },
    figureSourceDigest: sha256Hex(svg),
    configDigest: hex('e'),
    ruleVersion: '1',
    checkedSvgSha256: sha256Hex(svg),
    deliveredSvgSha256: sha256Hex(svg),
  })
  const serialized = serializeLegacyArtifact(artifact)
  const storedArtifact = await putContentAddressed(caseDir, 'drawing_artifact', serialized.text)
  const acceptance = buildFigureAcceptanceFile({
    artifact,
    renderReport: checkFigureRendering(svg),
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
    formChecks: buildFigureFormChecks(checkFigureDelivery(svg), true),
  })
  const acceptancePath = join(caseDir, 'figure-acceptance.json')
  await writeFigureAcceptanceFile(acceptancePath, acceptance)
  const storedAcceptance = await putContentAddressed(
    caseDir,
    'figure_acceptance',
    readFileSync(acceptancePath, 'utf8'),
  )
  return {
    caseDir,
    svgPath,
    artifactRef: storedArtifact.ref,
    artifactText: serialized.text,
    acceptanceRef: storedAcceptance.ref,
    acceptance,
  }
}

/**
 * 改写验收记录并重算两级摘要，模拟手写或被替换的验收文件。
 * @param file - 原验收文件。
 * @param patch - 对唯一图记录的修改。
 * @returns 摘要自洽的新验收文件。
 */
function rewriteRecord(
  file: FigureAcceptanceFileV2,
  patch: Partial<FigureAcceptanceRecordV2>,
): FigureAcceptanceFileV2 {
  const original = file.figures[0]
  if (original === undefined) throw new Error('夹具必须含一条记录')
  const recordBase = { ...original, ...patch }
  const record: FigureAcceptanceRecordV2 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const figures = [record]
  const nextCase = {
    ...file.case,
    figures: file.case.figures.map(entry => ({ ...entry, recordDigest: record.recordDigest })),
  }
  const fileBase = { version: file.version, generatedBy: file.generatedBy, figures, case: nextCase }
  return { ...fileBase, recordDigest: recordDigest(fileBase) }
}

/**
 * 构造一次只走真实能力提供方的成文请求。
 * @param seeded - 夹具。
 * @param stub - 引擎替身。
 * @param acceptanceRef - 验收引用，缺省用夹具写出的那一条。
 * @param extra - 成文预检的草案与门禁档位。
 * @returns 成文结果。
 */
async function build(
  seeded: SeededCase,
  stub: EngineStub,
  acceptanceRef = seeded.acceptanceRef,
  extra: {
    readonly draft?: SpecDraft
    readonly filingPreflightGate?: 'warning' | 'error'
    readonly filingReviewRef?: string
  } = {},
) {
  const options: BuildEngineOptions = {
    subprocess: stub,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    figureScale: 3,
    timeoutMs: 10_000,
    workRoot: dirname(seeded.caseDir),
    figureCapabilities: () => createFigureCapabilityProviders({ trustedIssuers: ['host'] }),
    figureEvidenceGate: 'warning',
    ...(extra.filingPreflightGate === undefined ? {} : { filingPreflightGate: extra.filingPreflightGate }),
  }
  return buildFiling({
    content: {
      abstract: ['摘要正文。'],
      claims: ['一种装置，其特征在于，包括本体。'],
      specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
      figures: [seeded.svgPath],
    },
    ...(extra.draft === undefined ? {} : { draft: extra.draft }),
    ...(extra.filingReviewRef === undefined ? {} : { filingReviewRef: extra.filingReviewRef }),
    outputName: '证据成文',
    caseId: basename(seeded.caseDir),
    acceptanceRef,
    figureNumber: 1,
  }, options, process.cwd(), new AbortController().signal)
}

/** 与夹具附图配套的受控草案；`bad` 时图号留空格触发阻断规则。 */
function filingDraft(svgPath: string, bad = false): SpecDraft {
  return validateSpecDraft({
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种检测装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-16',
    },
    claims: ['一种检测装置，其特征在于，包括本体。'],
    abstract: ['本发明公开一种检测装置，包括本体。'],
    figureFiles: [svgPath],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种检测装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['检测装置示意图'] }],
      embodiment: [{
        kind: 'paragraph',
        text: bad ? '如图 1 所示，本体与盖体连接。' : '实施例1：如图1所示，本体与盖体连接。',
      }],
    },
  })
}

/** 为成文草案构建一份通过态提交前审核 receipt。 */
function filingReviewReceipt(caseId: string, draft: SpecDraft, acceptanceRef: string): FilingReviewReceipt {
  const projection = filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), {
    numeralTable: [],
    figureEvidenceRefs: [acceptanceRef],
  })
  return buildFilingReviewReceipt({
    caseId,
    draftDigest: filingDraftProjectionDigest(projection),
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed: true,
    degradedSteps: [],
    state: {
      profile: 'filing',
      spec_check_passed: true,
      figure_consistency_status: 'passed',
      enablement_passed: true,
      claim_breadth_passed: true,
      draft_review_passed: true,
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
      legal_gaps_passed: true,
      draft_quality_matrix: { passedAll: true, failed: 0, unassessed: 0 },
    },
  })
}

/** 临时案卷在用例结束后清理。 */
const roots: string[] = []
const contexts: Context[] = []

function makeCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-evidence-'))
  roots.push(dir)
  return dir
}

/** 每个引擎替身挂在自己的 Cordis 上下文上，结束后一并释放。 */
function makeEngine(): EngineStub {
  const ctx = new Context()
  contexts.push(ctx)
  return new EngineStub(ctx)
}

afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('成文证据的真实组合', () => {
  it('成文预检经真实提供方解析同案 artifact 输入：strict 拒绝缺图面分析的 legacy 制品，review 放行合法稿', async () => {
    const seeded = await seedCase(makeCase())
    const output = join(seeded.caseDir, '04-撰写', '证据成文.docx')
    await expect(build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft: filingDraft(seeded.svgPath, true),
      filingPreflightGate: 'error',
    })).rejects.toMatchObject({ code: 'filing_preflight_rejected' })
    expect(existsSync(output)).toBe(false)

    const missingAnalysis = await buildFiling({
      content: {
        abstract: ['摘要正文。'],
        claims: ['一种装置，其特征在于，包括本体。'],
        specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
        figures: [seeded.svgPath],
      },
      draft: filingDraft(seeded.svgPath),
      outputName: '严格预检',
      caseId: basename(seeded.caseDir),
      acceptanceRef: seeded.acceptanceRef,
      figureNumber: 1,
    }, {
      subprocess: makeEngine(),
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureScale: 3,
      timeoutMs: 10_000,
      workRoot: dirname(seeded.caseDir),
      figureCapabilities: () => createFigureCapabilityProviders({ trustedIssuers: ['host'] }),
      figureEvidenceGate: 'warning',
      filingPreflightGate: 'error',
    }, process.cwd(), new AbortController().signal).then(() => undefined, (error: unknown) => error)
    expect(missingAnalysis).toMatchObject({ code: 'filing_preflight_rejected' })
    expect(String(missingAnalysis)).toContain('legacy v1 制品')

    const result = await build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft: filingDraft(seeded.svgPath),
      filingPreflightGate: 'warning',
    })
    expect(result.filingPreflight?.formalBlockingPassed).toBe(false)
    expect(result.filingPreflight?.blockingViolations).toEqual([])
    expect(result.filingPreflight?.blockingNotAssessed).toEqual([
      expect.objectContaining({ id: 'figure-analysis' }),
    ])
    expect(result.filingPreflight?.draftDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('真实读取器与重算提供方把验收文件接入成文结果', async () => {
    const seeded = await seedCase(makeCase())
    const result = await build(seeded, makeEngine())
    expect(result.figureEvidence).toMatchObject({
      acceptanceRef: seeded.acceptanceRef,
      artifactRef: seeded.artifactRef,
      evidenceGrade: 'basic',
      consistent: true,
      manualReview: 'pending',
      status: 'passed',
    })
    expect(result.warnings.some(warning => warning.includes('验收记录不可读'))).toBe(false)
  })

  it('artifact 正文不是 canonical JSON 时，真实读取器按完整摘要拒绝并阻止证据进入成文', async () => {
    const seeded = await seedCase(makeCase())
    const pretty = JSON.stringify(JSON.parse(seeded.artifactText), null, 2)
    const stored = await putContentAddressed(seeded.caseDir, 'drawing_artifact', pretty)
    const acceptance = rewriteRecord(seeded.acceptance, { artifactRef: stored.ref })
    const acceptancePath = join(seeded.caseDir, 'figure-acceptance-pretty.json')
    await writeFigureAcceptanceFile(acceptancePath, acceptance)
    const acceptanceRef = (await putContentAddressed(
      seeded.caseDir,
      'figure_acceptance',
      readFileSync(acceptancePath, 'utf8'),
    )).ref

    const result = await build(seeded, makeEngine(), acceptanceRef)
    expect(result.figureEvidence).toBeUndefined()
    const warning = result.warnings.find(entry => entry.includes('验收记录不可读'))
    expect(warning).toContain('完整摘要')
  })

  it('验收记录声明的 artifactDigest 与工件不符时，真实读取器拒绝并阻止证据进入成文', async () => {
    const seeded = await seedCase(makeCase())
    const acceptance = rewriteRecord(seeded.acceptance, { artifactDigest: hex('0') })
    const acceptancePath = join(seeded.caseDir, 'figure-acceptance-digest.json')
    await writeFigureAcceptanceFile(acceptancePath, acceptance)
    const acceptanceRef = (await putContentAddressed(
      seeded.caseDir,
      'figure_acceptance',
      readFileSync(acceptancePath, 'utf8'),
    )).ref

    const result = await build(seeded, makeEngine(), acceptanceRef)
    expect(result.figureEvidence).toBeUndefined()
    expect(result.warnings.some(entry => entry.includes('artifactDigest'))).toBe(true)
  })

  it('真实案卷同构 SVG 的 basic 路径在 error 门禁下成文并公开证据等级', async () => {
    const caseDir = makeCase()
    const caseId = basename(caseDir)
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="60mm" viewBox="0 0 30 60">
  <rect x="5" y="5" width="20" height="30" fill="none" stroke="#000" stroke-width="0.35"/>
  <text x="10" y="15" font-size="5">1</text>
</svg>`
    const svgPath = join(caseDir, 'fig1.svg')
    writeFileSync(svgPath, svg)
    const inputText = JSON.stringify({ svg, numerals: [] })
    writeFileSync(join(caseDir, 'figure-input.json'), inputText)
    const artifact = buildLegacyDrawingArtifact({
      caseId: approvalCaseId(caseId),
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      inputContent: {
        ref: 'figure-input.json',
        sha256: sha256Hex(inputText),
        mediaType: 'application/json',
      },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
      styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
      engine: {
        renderer: 'svg-emitter',
        version: '1',
        environment: { fontFiles: [], platform: 'darwin' },
      },
      figureSourceDigest: sha256Hex(svg),
      configDigest: hex('e'),
      ruleVersion: '1',
      checkedSvgSha256: sha256Hex(svg),
      deliveredSvgSha256: sha256Hex(svg),
    })
    await putContentAddressed(caseDir, 'drawing_artifact', serializeLegacyArtifact(artifact).text)
    const formChecks = buildFigureFormChecks(checkFigureDelivery(svg), true)
    const draftAcceptance = buildFigureAcceptanceFile({
      artifact,
      renderReport: checkFigureRendering(svg),
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
      formChecks,
    })
    const receipt = await putApprovalReceipt(caseDir, {
      version: 1,
      caseId: approvalCaseId(caseId),
      scope: 'figure-delivery',
      decision: 'approved',
      reviewer: 'tester',
      reviewedAt: '2026-12-16T00:00:00.000Z',
      issuer: 'host',
      artifactDigest: artifact.digests.artifactDigest,
      semanticDigest: artifact.digests.legacySemanticDigest,
      deliveredSvgSha256: artifact.chain.deliveredSvgSha256,
    })
    const acceptance = applyApprovalReceipt({
      file: draftAcceptance,
      approvalReceiptRef: receipt.receiptRef,
    })
    expect(acceptance.version).toBe(2)
    if (acceptance.version !== 2) throw new Error('expected version 2 acceptance file')
    expect(acceptance.figures[0]?.evidenceGrade).toBe('basic')
    const acceptanceRef = (await putContentAddressed(
      caseDir,
      'figure_acceptance',
      canonicalJson(acceptance),
    )).ref
    const options: BuildEngineOptions = {
      subprocess: makeEngine(),
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureScale: 3,
      timeoutMs: 10_000,
      workRoot: dirname(caseDir),
      figureCapabilities: () => createFigureCapabilityProviders({ trustedIssuers: ['host'] }),
      figureEvidenceGate: 'error',
    }
    const signal = new AbortController().signal
    const result = await buildFiling({
      content: {
        abstract: ['摘要正文。'],
        claims: ['一种装置，其特征在于，包括本体。'],
        specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
        figures: [svgPath],
      },
      outputName: '基础证据成文',
      caseId,
      acceptanceRef,
      figureNumber: 1,
    }, options, process.cwd(), signal)
    expect(result.figureEvidenceSummaries).toEqual([
      expect.objectContaining({
        acceptanceRef,
        evidenceGrade: 'basic',
        status: 'passed',
        consistent: true,
        manualReview: 'approved',
        issues: [],
      }),
    ])
    expect(result.figureEvidence?.evidenceGrade).toBe('basic')
    expect(result.figureDeliveryRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    const verified = await verifyFiling({
      docxPath: result.docxPath,
      acceptanceRef,
      caseId,
      figureNumber: 1,
      ...(result.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: result.figureDeliveryRef }),
    }, options, signal, process.cwd())
    expect(verified.figureDelivery).toMatchObject({
      status: 'verified',
      evidenceGrade: 'basic',
    })
  })

  it('按内容寻址引用重读提交前审核 receipt 并拒绝旧稿、跨案与伪造 receipt', async () => {
    const seeded = await seedCase(makeCase())
    const caseId = basename(seeded.caseDir)
    const draft = filingDraft(seeded.svgPath)
    const receipt = filingReviewReceipt(caseId, draft, seeded.acceptanceRef)
    const ref = filingReviewReceiptRef(receipt)
    await putContentAddressed(seeded.caseDir, 'filing_review', canonicalJson(receipt))
    const accepted = await build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft,
      filingReviewRef: ref,
    })
    expect(accepted.filingReview).toEqual({ receiptRef: ref, receipt })

    const changedDraft: SpecDraft = { ...draft, meta: { ...draft.meta, title: '一种检测装置改进' } }
    await expect(build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft: changedDraft,
      filingReviewRef: ref,
    })).rejects.toMatchObject({ code: 'digest-mismatch' })

    const otherReceipt = filingReviewReceipt('OTHER-CASE', draft, seeded.acceptanceRef)
    const otherRef = filingReviewReceiptRef(otherReceipt)
    await putContentAddressed(seeded.caseDir, 'filing_review', canonicalJson(otherReceipt))
    await expect(build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft,
      filingReviewRef: otherRef,
    })).rejects.toMatchObject({ code: 'case-mismatch' })

    const forged = { ...receipt, failed: 1 }
    const forgedRef = filingReviewReceiptRef(forged)
    await putContentAddressed(seeded.caseDir, 'filing_review', canonicalJson(forged))
    await expect(build(seeded, makeEngine(), seeded.acceptanceRef, {
      draft,
      filingReviewRef: forgedRef,
    })).rejects.toMatchObject({ code: 'invalid-input' })
  })

})
