import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ApprovalReceiptVerifier,
  CaseId,
} from '@deepseek-ai/dsh-patent-core'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { instance } from '@viz-js/viz'
import { buildPdirFigureChecks } from '../src/figure/pdir-checks.ts'
import { GraphvizLayoutRenderError } from '../src/figure/solver/contracts.ts'
import {
  buildPdirFigureArtifact,
  pdirSolverReadiness,
  preparePdirFigure,
  readFigureInputJson,
  resolveFigureInputType,
  specificationSourceRef,
  terminalFindingMessages,
} from '../src/figure/pdir/artifact-build.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { readCurrentFigurePointer } from '../src/figure/pdir/source-store.ts'

/** 生成侧正式制品：证据供给、语义审批、Solver 出图与内容寻址写入。 */

const CASE_ID = 'case-build-1' as CaseId
const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const viz = await instance()

const SECTION_INPUT: Record<string, JsonValue> = {
  figure_type: 'circuit',
  numerals: { r1: '10', c1: '12' },
  circuit: {
    components: [
      { id: 'r1', kind: 'resistor', label: '10', col: 0, row: 0 },
      { id: 'c1', kind: 'capacitor', label: '12', col: 1, row: 0 },
    ],
    connections: [],
  },
}

const SPECIFICATION = [
  '## 技术领域',
  '',
  '本发明属于机械领域。',
  '',
  '## 背景技术',
  '',
  '现有装置结构复杂。',
  '',
  '## 发明内容',
  '',
  '本发明提供一种装置。',
  '',
  '## 附图说明',
  '',
  '图1是剖视图。',
  '',
  '## 具体实施方式',
  '',
  '电阻10与电容12分别设置。',
].join('\n')

const FLOW_SPEC = [
  '## 技术领域',
  '',
  '本发明属于软件领域。',
  '',
  '## 背景技术',
  '',
  '现有流程复杂。',
  '',
  '## 发明内容',
  '',
  '本发明提供一种方法。',
  '',
  '## 附图说明',
  '',
  '图1是流程图。',
  '',
  '## 具体实施方式',
  '',
  '开始1与结束2传输数据。',
].join('\n')

/** 总是批准当前请求的宿主校验替身。 */
const approvals: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved' as const,
  }),
}

const tempDirs: string[] = []

/** A fresh temp directory removed after each case, even when the case throws. */
function makeTempDir(prefix = 'dsh-pdir-build-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('PDIR artifact build', () => {
  it('reports solver readiness before a semantic receipt is requested', () => {
    expect(pdirSolverReadiness('electrical.circuit', false)).toEqual({ ready: true })
    expect(pdirSolverReadiness('software.flow', true)).toEqual({ ready: true })
    expect(pdirSolverReadiness('software.flow', false)).toMatchObject({ ready: false })
    expect(pdirSolverReadiness('software.flow', false).reason).toContain('Graphviz')
    expect(pdirSolverReadiness('mechanical.structure', false)).toMatchObject({ ready: false })
    expect(pdirSolverReadiness('mechanical.structure', false).reason).toContain('没有 PDIR 求解器')
  })

  it('compiles, attaches specification evidence, solves and writes a v2 artifact', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const sourceRef = specificationSourceRef(SPECIFICATION)
      const prepared = preparePdirFigure({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: SECTION_INPUT,
        typeId: 'electrical.circuit',
        specification: { text: SPECIFICATION, sourceRef },
      })
      expect(prepared.missing).toEqual([])
      expect(prepared.pdir.document.components).toHaveLength(2)
      expect(prepared.pdir.document.components.every(component => component.evidence.length > 0)).toBe(true)
      expect(prepared.pdir.figures[0]?.views.every(view => view.evidence.length > 0)).toBe(true)

      const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: SECTION_INPUT,
        typeId: 'electrical.circuit',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style,
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        specification: { text: SPECIFICATION, sourceRef },
      })
      expect(built.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(built.renderCheck.findings).toEqual(expect.any(Array))
      expect(built.artifact.chain.checkedSvgSha256).toBe(built.svgSha256)
      expect(built.artifact.pdir.document.semanticConfirmation?.approvalReceiptRef).toBe(RECEIPT_REF)
      expect(built.artifact.geometryContent?.ref).toMatch(/^figure-sources\/[0-9a-f]{64}\.geometry\.json$/)
      expect(built.artifact.engine.version).toBe('2')
      const writtenGeometry = JSON.parse(readFileSync(built.geometryPath, 'utf8')) as {
        version: number
        elements: readonly { fill?: string; lineStyle?: string; visibility?: string }[]
      }
      expect(writtenGeometry.version).toBe(2)
      expect(writtenGeometry.elements.every(element =>
        element.fill !== undefined && element.lineStyle !== undefined && element.visibility === 'visible')).toBe(true)
      expect(built.artifact.supportingEvidence.map(source => source.mediaType).sort())
        .toEqual(['application/json', 'image/svg+xml'])
      const stored = await getArtifact(caseDir, built.artifactRef)
      expect(JSON.parse(stored.text)).toEqual(built.artifact)

      const checks = await buildPdirFigureChecks({
        caseDir,
        artifact: built.artifact,
        svgText: built.svgText,
        approvals,
        renderOptions: { minFontMm: 0.1 },
      })
      expect(checks.renderCheck.status).toBe('passed')
      expect(checks.annotationCheck.status).toBe('not_applicable')
      expect(checks.analysisComparison.status).toBe('passed')
      expect(checks.reproducibilityCheck.status).toBe('passed')
      expect(checks.evidenceCheck.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('changes style and artifact digests when the resolved style changes', async () => {
    const caseDir = makeTempDir()
    const fixed = {
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: SECTION_INPUT,
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    }
    const baseStyle = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    const changedStyle = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'electrical.circuit',
      caseLayer: { file: 'case.yml', value: { fonts: { bodyMm: 3.6 } } },
    })
    const first = await buildPdirFigureArtifact({ ...fixed, style: baseStyle })
    const second = await buildPdirFigureArtifact({ ...fixed, style: changedStyle })
    expect(second.artifact.styleRef.digest).not.toBe(first.artifact.styleRef.digest)
    expect(second.artifact.digests.artifactDigest).not.toBe(first.artifact.digests.artifactDigest)
    expect(second.artifactRef).not.toBe(first.artifactRef)
    expect(second.svgText).not.toBe(first.svgText)
  })

  it('keeps prior figure sources readable after rebuilding the same figure', async () => {
    const caseDir = makeTempDir()
    const sourceRef = specificationSourceRef(SPECIFICATION)
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    const build = (figureInput: Record<string, JsonValue>) => buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput,
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef },
    })
    const first = await build(SECTION_INPUT)
    const firstSources = [
      ...first.artifact.supportingEvidence,
      ...(first.artifact.geometryContent === undefined ? [] : [first.artifact.geometryContent]),
    ]
    const expectedHashes = firstSources.map(source => source.sha256)
    const readHashes = () => firstSources.map(source => sha256Hex(readFileSync(join(caseDir, source.ref), 'utf8')))
    expect(firstSources).toHaveLength(3)
    expect(readHashes()).toEqual(expectedHashes)

    const second = await build({ ...SECTION_INPUT, view_name: '修订视图' })
    expect(second.artifactRef).not.toBe(first.artifactRef)
    expect(readHashes()).toEqual(expectedHashes)
  })

  it('is idempotent for an unchanged input retry and keeps one current pointer', async () => {
    const caseDir = makeTempDir()
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    const build = () => buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: SECTION_INPUT,
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    })
    const first = await build()
    const retry = await build()
    expect(retry.artifactRef).toBe(first.artifactRef)
    expect(retry.inputPath).toBe(first.inputPath)
    expect(retry.geometryPath).toBe(first.geometryPath)
    const pointer = JSON.parse(readFileSync(retry.currentPointerPath, 'utf8')) as {
      artifactRef: string
      artifactDigest: string
      sources: { input: { ref: string; sha256: string } }
    }
    expect(pointer.artifactRef).toBe(first.artifactRef)
    expect(pointer.artifactDigest).toBe(first.artifact.digests.artifactDigest)
    expect(pointer.sources.input.ref).toMatch(/^figure-sources\/[0-9a-f]{64}\.input\.json$/)
    const read = await readCurrentFigurePointer(caseDir, 1)
    expect(read?.artifactRef).toBe(first.artifactRef)
    expect(read?.sources.svg.sha256).toBe(first.svgSha256)
  })

  it('rejects the later concurrent build with a different content and preserves the winner', async () => {
    const caseDir = makeTempDir()
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    const build = (viewName: string, filename: string) => buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: { ...SECTION_INPUT, view_name: viewName },
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename,
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    })
    const outcomes = await Promise.allSettled([
      build('并发修订甲', 'fig1'),
      build('并发修订乙', 'fig1'),
    ])
    const fulfilled = outcomes.filter((entry): entry is PromiseFulfilledResult<Awaited<ReturnType<typeof build>>> =>
      entry.status === 'fulfilled')
    const rejected = outcomes.filter((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({ code: 'file_conflict' })
    const winner = fulfilled[0]!.value
    const pointer = JSON.parse(readFileSync(winner.currentPointerPath, 'utf8')) as { artifactRef: string }
    expect(pointer.artifactRef).toBe(winner.artifactRef)
    expect(readFileSync(winner.svgPath, 'utf8')).toBe(winner.svgText)
    for (const source of [...winner.artifact.supportingEvidence, winner.artifact.geometryContent!]) {
      expect(sha256Hex(readFileSync(join(caseDir, source.ref), 'utf8'))).toBe(source.sha256)
    }
  })

  it('does not publish a current pointer when artifact storage fails after sources are written', async () => {
    const caseDir = makeTempDir()
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    const base = {
      caseId: CASE_ID,
      figureNumber: 1,
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    }
    const first = await buildPdirFigureArtifact({ ...base, figureInput: SECTION_INPUT })
    await expect(buildPdirFigureArtifact({
      ...base,
      figureInput: { ...SECTION_INPUT, view_name: '写入中断' },
      store: {
        putArtifact: () => Promise.reject(new Error('storage offline')),
        putContentAddressed: () => Promise.reject(new Error('storage offline')),
        getArtifact: () => Promise.reject(new Error('storage offline')),
        listArtifacts: () => Promise.reject(new Error('storage offline')),
      },
    })).rejects.toThrow('storage offline')
    const pointer = JSON.parse(readFileSync(first.currentPointerPath, 'utf8')) as { artifactRef: string }
    expect(pointer.artifactRef).toBe(first.artifactRef)
    expect(readFileSync(first.svgPath, 'utf8')).toBe(first.svgText)
    expect(readdirSync(join(caseDir, '04-撰写')).filter(name => name.endsWith('.tmp'))).toEqual([])
    for (const source of [...first.artifact.supportingEvidence, first.artifact.geometryContent!]) {
      expect(sha256Hex(readFileSync(join(caseDir, source.ref), 'utf8'))).toBe(source.sha256)
    }
  })

  it('rejects a stale semantic receipt after technical content changes', async () => {
    const caseDir = makeTempDir()
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    let approvedSemanticDigest: string | undefined
    const boundApprovals: ApprovalReceiptVerifier = {
      verify: (request) => {
        if (request.expected.scope === 'figure-semantic') {
          if (approvedSemanticDigest !== undefined && request.expected.semanticDigest !== approvedSemanticDigest) {
            return Promise.reject(new Error('semantic receipt does not cover changed figure'))
          }
          approvedSemanticDigest = request.expected.semanticDigest
        }
        return Promise.resolve({
          receiptRef: request.receiptRef,
          issuer: 'host',
          decision: 'approved' as const,
        })
      },
    }
    const build = (figureInput: Record<string, JsonValue>) => buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput,
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals: boundApprovals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    })
    await build(SECTION_INPUT)
    await expect(build({ ...SECTION_INPUT, view_name: '技术内容变化' }))
      .rejects.toThrow(/semantic receipt does not cover changed figure/u)
  })

  it('solves and renders a Graphviz type through the injected layout renderer', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: {
          figure_type: 'flowchart',
          numerals: { a: '1', b: '2' },
          steps: [
            { id: 'a', label: '开始', next: ['b'] },
            { id: 'b', label: '结束', next: [] },
          ],
        },
        typeId: 'software.flow',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' }),
        fontName: 'Helvetica',
        fontPt: 5,
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        renderLayout: (dot, engine) => Promise.resolve(viz.renderString(dot, { format: 'json', engine })),
        specification: { text: FLOW_SPEC, sourceRef: specificationSourceRef(FLOW_SPEC) },
      })
      expect(built.artifact.engine.renderer).toBe('graphviz')
      expect(built.artifact.engine.flavor).toBe('wasm')
      expect(built.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('builds a panel input with figN<suffix> ids and file stems', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        panelSuffix: 'A',
        figureInput: { ...SECTION_INPUT, panel_suffix: 'A' },
        typeId: 'electrical.circuit',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1A',
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
        fontName: 'Helvetica',
        fontPt: 5,
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
      })
      expect(String(built.figureId)).toBe('fig-1A')
      expect(built.svgPath).toMatch(/fig1A\.pdir\.svg$/u)
      expect(built.inputPath).toMatch(/figure-sources\/[0-9a-f]{64}\.input\.json$/u)
      expect(built.geometryPath).toMatch(/figure-sources\/[0-9a-f]{64}\.geometry\.json$/u)
      expect(built.currentPointerPath).toMatch(/figure-sources\/current\/fig1A\.json$/u)
      const input = JSON.parse(readFileSync(built.inputPath, 'utf8')) as Record<string, unknown>
      expect(input.panel_suffix).toBe('A')
      expect(input.figure_number).toBe(1)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a panel suffix that starts with a digit', () => {
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      panelSuffix: '1A',
      figureInput: { figure_type: 'flowchart', steps: [] },
      typeId: 'software.flow',
    })).toThrow(/必须以字母开头/u)
  })

  it('gives an explicit view name its own geometry so the annotation check passes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: { ...SECTION_INPUT, view_name: '电路原理图' },
        typeId: 'electrical.circuit',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
      })
      expect(built.svgText).toContain('data-dsh-role="view-name"')
      expect(built.svgText).toContain('电路原理图')
      const checks = await buildPdirFigureChecks({
        caseDir,
        artifact: built.artifact,
        svgText: built.svgText,
        approvals,
        renderOptions: { minFontMm: 0.1 },
      })
      // 视图名标注在 PDIR-G 里有自己的文字图元，标注检查不能再判「无图元」。
      expect(checks.annotationCheck.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('delivers an appearance design artifact that keeps the view fragments', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [
              { name: '主视图', body: '<rect x="0" y="0" width="10" height="10"/>', width_mm: 10, height_mm: 10 },
              { name: '后视图', body: '<rect x="0" y="0" width="8" height="6"/>', width_mm: 8, height_mm: 6 },
            ],
          },
        },
        typeId: 'appearance.view',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'appearance.view' }),
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
      })
      // 视图片段原样进入成品 SVG，而不是只剩落版外框。
      expect(built.svgText).toContain('<rect x="0" y="0" width="10" height="10"/>')
      expect(built.artifact.geometryContent?.ref).toMatch(/^figure-sources\/[0-9a-f]{64}\.geometry\.json$/)
      const checks = await buildPdirFigureChecks({
        caseDir,
        artifact: built.artifact,
        svgText: built.svgText,
        approvals,
        renderOptions: { minFontMm: 0.1 },
      })
      expect(checks.renderCheck.status).toBe('passed')
      expect(checks.reproducibilityCheck.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('carries a section terminal failure into the build warnings', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const specificationText = ['## 具体实施方式', '', '壳体1与底座2固定连接。'].join('\n')
      const built = await buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: {
          figure_type: 'cross_section',
          numerals: { 'section_part_fig-1_0': '1', 'section_part_fig-1_1': '2' },
          sections: {
            parts: [
              { label: '壳体', outline: [[0, 0], [40, 0], [40, 10], [0, 10]], hatch: 'none' },
              { label: '底座', outline: [[25, 0], [35, 0], [35, 10], [25, 10]], hatch: 'none' },
            ],
            labels: [
              { text: '1', at: [10, 5], from: [5, 5] },
              { text: '2', at: [38, 5], from: [24.9, 5] },
            ],
          },
        },
        typeId: 'mechanical.section',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' }),
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        specification: { text: specificationText, sourceRef: specificationSourceRef(specificationText) },
      })
      // 求解器的端子失败不是静默丢弃：它作为交付警告出现在构建结果里。
      expect(built.warnings).toEqual([
        '端子检查失败：标号 2：圆点压到其它零件的轮廓：请换一个锚点或缩小圆点',
      ])
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports missing evidence in prepare and refuses a formal build without it', () => {
    const prepared = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: SECTION_INPUT,
      typeId: 'electrical.circuit',
    })
    expect(prepared.missing.length).toBeGreaterThan(0)
    expect(prepared.missing.some(item => item.kind === 'component')).toBe(true)
  })

  it('rejects a missing figure type, a compile failure and missing evidence on build', async () => {
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: { steps: [] },
      typeId: 'software.flow',
    })).toThrow(/figure_type/u)
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: { figure_type: 'circuit', circuit: {} },
      typeId: 'electrical.circuit',
    })).toThrow(/PDIR 编译失败/u)
    await expect(buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: SECTION_INPUT,
      typeId: 'electrical.circuit',
      caseDir: makeTempDir(),
      outputDir: makeTempDir(),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
    })).rejects.toThrow(/说明书证据/u)
    const many = {
      figure_type: 'circuit',
      circuit: {
        components: Array.from({ length: 10 }, (_, index) => ({
          id: `r${String(index)}`,
          kind: 'resistor',
          label: String(index + 1),
          col: index,
          row: 0,
        })),
        connections: [],
      },
    }
    await expect(buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: many,
      typeId: 'electrical.circuit',
      caseDir: makeTempDir(),
      outputDir: makeTempDir(),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
    })).rejects.toThrow(/…/u)
  })

  it('lists relation and annotation gaps when no specification is supplied', () => {
    const prepared = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: {
        figure_type: 'flowchart',
        view_name: '流程',
        numerals: { a: '1', b: '2' },
        steps: [
          { id: 'a', label: '开始', next: ['b'] },
          { id: 'b', label: '结束', next: [] },
        ],
      },
      typeId: 'software.flow',
    })
    expect(prepared.missing.some(item => item.kind === 'relation')).toBe(true)
    expect(prepared.missing.some(item => item.kind === 'annotation')).toBe(true)
  })

  it('rejects an unregistered library type id', () => {
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: SECTION_INPUT,
      typeId: 'mechanical.unknown',
    })).toThrow(/没有登记/u)
  })

  it('accepts a registered alias for the library type id', () => {
    const prepared = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: {
        figure_type: 'flowchart',
        numerals: { a: '1', b: '2' },
        steps: [
          { id: 'a', label: '开始', next: ['b'] },
          { id: 'b', label: '结束', next: [] },
        ],
      },
      typeId: 'flowchart',
    })
    expect(prepared.typeId).toBe('software.flow')
  })

  it('confines the specification source and the delivery filename to their roots', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const common = {
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: SECTION_INPUT,
        typeId: 'electrical.circuit',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [],
        receiptRef: RECEIPT_REF,
        approvals,
      }
      await expect(buildPdirFigureArtifact({
        ...common,
        filename: 'fig1',
        specification: { text: SPECIFICATION, sourceRef: '../escape.md' },
      })).rejects.toThrow(/说明书来源/u)
      await expect(buildPdirFigureArtifact({
        ...common,
        filename: '../escape',
        specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
      })).rejects.toThrow(/交付文件名/u)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('refuses an unsupported solver and an unwired Graphviz layout renderer', async () => {
    const rawDot = {
      figure_type: 'raw_dot',
      dot: 'digraph { a -> b }',
    }
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'dot.raw' })
    await expect(buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: rawDot,
      typeId: 'dot.raw',
      caseDir: makeTempDir(),
      outputDir: makeTempDir('dsh-pdir-build-out-'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
    })).rejects.toThrow(/没有 PDIR 求解器/u)
    const graphviz = {
      figure_type: 'flowchart',
      numerals: { a: '1', b: '2' },
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '结束', next: [] },
      ],
    }
    await expect(buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: graphviz,
      typeId: 'software.flow',
      caseDir: makeTempDir(),
      outputDir: makeTempDir('dsh-pdir-build-out-'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: FLOW_SPEC, sourceRef: specificationSourceRef(FLOW_SPEC) },
    })).rejects.toThrow(/json 布局渲染器/u)
    await expect(buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: graphviz,
      typeId: 'software.flow',
      caseDir: makeTempDir(),
      outputDir: makeTempDir('dsh-pdir-build-out-'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
      renderLayout: () => Promise.reject(new Error('layout boom')),
      specification: { text: FLOW_SPEC, sourceRef: specificationSourceRef(FLOW_SPEC) },
    })).rejects.toMatchObject({ code: 'tool_execution_failed', details: { solverCode: 'render-failed' } })
  })

  it('maps a missing layout renderer to setup_required and abort to tool_aborted', async () => {
    const graphviz = {
      figure_type: 'flowchart',
      numerals: { a: '1', b: '2' },
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '结束', next: [] },
      ],
    }
    const build = (renderLayout: (dot: string, engine: string) => Promise<string>) => buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: graphviz,
      typeId: 'software.flow',
      caseDir: makeTempDir(),
      outputDir: makeTempDir('dsh-pdir-build-out-'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [],
      receiptRef: RECEIPT_REF,
      approvals,
      renderLayout,
      specification: { text: FLOW_SPEC, sourceRef: specificationSourceRef(FLOW_SPEC) },
    })
    await expect(build(() => Promise.reject(new GraphvizLayoutRenderError('not-installed', 'no engine'))))
      .rejects.toMatchObject({ code: 'setup_required', details: { solverCode: 'renderer-not-installed' } })
    await expect(build(() => Promise.reject(new GraphvizLayoutRenderError('aborted', 'cancelled'))))
      .rejects.toMatchObject({ code: 'tool_aborted', details: { solverCode: 'aborted' } })
    // 布局解析成功但节点不属于本图：求解类别是 layout-invalid，映射为 invalid_tool_input。
    await expect(build(() => Promise.resolve(JSON.stringify({
      bb: '0,0,100,100',
      objects: [{ name: 'zzz', pos: '10,10' }],
      edges: [],
    })))).rejects.toMatchObject({ code: 'invalid_tool_input', details: { solverCode: 'layout-invalid' } })
  })

  it('validates figure input files and resolves registered figure types', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pdir-input-'))
    try {
      await expect(readFigureInputJson(join(dir, 'missing.json'))).rejects.toThrow(/不可读/u)
      const invalid = join(dir, 'invalid.json')
      writeFileSync(invalid, '{')
      await expect(readFigureInputJson(invalid)).rejects.toThrow(/不是合法 JSON/u)
      const array = join(dir, 'array.json')
      writeFileSync(array, '[]')
      await expect(readFigureInputJson(array)).rejects.toThrow(/必须是 JSON 对象/u)
      const valid = join(dir, 'valid.json')
      writeFileSync(valid, '{"figure_type":"cross_section"}')
      await expect(readFigureInputJson(valid)).resolves.toEqual({ figure_type: 'cross_section' })
      await expect(readFigureInputJson(valid, sha256Hex('{"figure_type":"cross_section"}'))).resolves.toEqual({ figure_type: 'cross_section' })
      await expect(readFigureInputJson(valid, 'a'.repeat(64))).rejects.toMatchObject({
        code: 'invalid_tool_input',
      })
      await expect(readFigureInputJson(valid, 'a'.repeat(64))).rejects.toThrow(/生成后被修改/)
      expect(() => resolveFigureInputType({})).toThrow(/缺少 figure_type/u)
      expect(() => resolveFigureInputType({ figure_type: 'unregistered.type' })).toThrow(/没有 PDIR 编译插件/u)
      expect(resolveFigureInputType({ figure_type: 'mechanical.assembly' })).toBe('mechanical.assembly')
      expect(resolveFigureInputType({ figure_type: 'cross_section' })).toBe('mechanical.section')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a semantic receipt that the host does not approve', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-pdir-build-'))
    try {
      const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
      await expect(buildPdirFigureArtifact({
        caseId: CASE_ID,
        figureNumber: 1,
        figureInput: SECTION_INPUT,
        typeId: 'electrical.circuit',
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: 'fig1',
        style,
        fontName: 'Helvetica',
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals: {
          verify: () => Promise.reject(new Error('approval rejected by host')),
        },
        specification: { text: SPECIFICATION, sourceRef: specificationSourceRef(SPECIFICATION) },
      })).rejects.toThrow(/rejected|拒绝/u)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})

describe('terminalFindingMessages', () => {
  it('formats each terminal finding as a delivery warning', () => {
    expect(terminalFindingMessages([
      { code: 'terminal-over-outline', message: '引线端点压到轮廓' },
    ])).toEqual(['端子检查失败：引线端点压到轮廓'])
  })
})
