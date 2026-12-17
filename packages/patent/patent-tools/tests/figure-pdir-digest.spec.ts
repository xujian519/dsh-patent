import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  DrawingArtifactChain,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureId,
  PdirFigure,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { sanitizeId } from '../src/figure/dot-builder.ts'
import {
  buildDrawingArtifactV2,
  drawingArtifactRef,
  serializeDrawingArtifactV2,
} from '../src/figure/artifact.ts'
import { loadNumerals } from '../src/figure/numeral-store.ts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  compilePdir,
  figureSourceDigest,
  PDIR_FIGURE_PLUGINS,
  PdirCompileError,
} from '../src/figure/pdir/index.ts'
import type { PdirNumeralAssignment } from '../src/figure/pdir/index.ts'
import { inferFigureType } from '../src/tool/figure-input.ts'
import { loadCaseInput, loadManifest } from './figure-baseline-harness.ts'
import type { BaselineCase } from './figure-baseline-harness.ts'

/**
 * M1-8：同一输入重复编译与索引时间变化都不得改变案件、单图或制品摘要。
 *
 * 摘要只覆盖 PDIR 内容与已提交的标号分配；标号表与识图索引的 `updatedAt`／
 * `analyzedAt` 是存储元数据，不能进入摘要，否则每次索引写入都会让旧制品失效。
 */

const CASE_ID = 'case:pdir-digest' as CaseId
const APPLICATION_TYPE = 'invention' as const
const hex = (value: string): string => value.repeat(64)

const STYLE_REF: DrawingStyleRef = {
  id: 'cnipa',
  version: 1,
  digest: hex('c'),
  chain: [],
  overrides: [],
}

const ENGINE: DrawingArtifactEngine = {
  renderer: 'graphviz',
  version: '12.2.1',
  environment: { fontFiles: [], platform: 'darwin' },
}

const CHAIN: DrawingArtifactChain = {
  checkedSvgSha256: hex('1'),
  deliveredSvgSha256: hex('2'),
}

const manifest = loadManifest()

/** 读取 JSON 对象。 */
function recordOf(value: JsonValue): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected JSON object')
  }
  return value
}

/** 把 corpus 显式标号表转成 PDIR 分配请求。 */
function assignmentsOf(value: JsonValue | undefined): PdirNumeralAssignment[] {
  if (value === undefined) return []
  const record = recordOf(value)
  return Object.entries(record).map(([componentId, numeral]) => {
    if (typeof numeral !== 'string' && typeof numeral !== 'number') {
      throw new Error(`numerals["${componentId}"] 必须是字符串或数字`)
    }
    return { componentId: sanitizeId(componentId), numeral: String(numeral) }
  })
}

/** 家族种子转成 PDIR 分配请求。 */
function seedAssignments(testCase: BaselineCase): PdirNumeralAssignment[] {
  return (testCase.seededNumerals ?? []).map(seed => ({
    componentId: sanitizeId(seed.componentId),
    numeral: seed.numeral,
  }))
}

/** 解析图号；与工具缺省一致。 */
function figureNumberOf(input: Record<string, JsonValue>): number {
  const value = input.figure_number
  return typeof value === 'number' ? value : 1
}

/** 解析图型；结构工具没有 `figure_type`：多零件 model_paths 为装配图，其余为结构线稿。 */
function drawingTypeOf(testCase: BaselineCase, input: Record<string, JsonValue>): string {
  if (testCase.tool === 'generate_structure_figure') {
    return Array.isArray(input.model_paths) ? 'mechanical.assembly' : 'mechanical.structure'
  }
  return inferFigureType(input)
}

/** 编译单图输入。 */
function compileOne(
  figureId: string,
  figureNumber: number,
  typeId: string,
  input: JsonValue,
  numerals: readonly PdirNumeralAssignment[] = [],
): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: APPLICATION_TYPE,
    figures: [{ figureId: figureId as FigureId, figureNumber, typeId, input }],
    numerals,
  })
}

/** 按 corpus 用例编译；panels 逐面板独立编译，与往返用例口径一致。 */
function compileCase(testCase: BaselineCase, input: JsonValue): PdirSemantic[] {
  const record = recordOf(input)
  const figureNumber = figureNumberOf(record)
  if (record.panels === undefined) {
    return [compileOne(
      `figure:${testCase.id}`,
      figureNumber,
      drawingTypeOf(testCase, record),
      input,
      seedAssignments(testCase),
    )]
  }
  const rawPanels = record.panels
  if (!Array.isArray(rawPanels) || rawPanels.length === 0) throw new Error('panels 输入为空')
  const topNumerals = assignmentsOf(record.numerals)
  return rawPanels.map((entry) => {
    const panel = recordOf(entry)
    const suffix = panel.suffix
    if (typeof suffix !== 'string') throw new Error('面板缺少后缀')
    return compileOne(
      `figure:${testCase.id}:${suffix}`,
      figureNumber,
      drawingTypeOf(testCase, panel),
      panel,
      [...topNumerals, ...assignmentsOf(panel.numerals), ...seedAssignments(testCase)],
    )
  })
}

/** 案件级与逐图摘要。 */
function digestsOf(semantic: PdirSemantic): {
  readonly caseSemantic: string
  readonly caseSource: string
  readonly figures: readonly { readonly id: string; readonly digest: string }[]
} {
  return {
    caseSemantic: caseSemanticDigest(semantic),
    caseSource: caseSourceDigest(semantic),
    figures: semantic.figures.map(figure => ({ id: figure.id, digest: figureSourceDigest(semantic, figure) })),
  }
}

/** `digestsOf` 的摘要都必须是 64 位小写十六进制。 */
function expectDigestShape(semantic: PdirSemantic): void {
  const digests = digestsOf(semantic)
  expect(digests.caseSemantic).toMatch(/^[0-9a-f]{64}$/)
  expect(digests.caseSource).toMatch(/^[0-9a-f]{64}$/)
  expect(semantic.figures.length).toBeGreaterThan(0)
  for (const entry of digests.figures) expect(entry.digest).toMatch(/^[0-9a-f]{64}$/)
}

/** corpus 未覆盖的登记图型；输入取自各自图型用例的最小合法形态。 */
const INLINE_INPUTS: readonly { readonly typeId: string; readonly input: JsonValue }[] = [
  {
    typeId: 'software.state',
    input: {
      figure_type: 'state_diagram',
      states: [
        { id: 'idle', label: '', kind: 'initial' },
        { id: 'running', label: '运行' },
        { id: 'done', label: '完成', kind: 'final' },
      ],
      transitions: [
        { from: 'idle', to: 'running', label: '启动' },
        { from: 'running', to: 'done' },
      ],
    },
  },
  {
    typeId: 'software.sequence',
    input: {
      figure_type: 'sequence_diagram',
      sequence: {
        participants: [{ id: 'client', label: '客户端' }, { id: 'server', label: '服务端' }],
        messages: [
          { from: 'client', to: 'server', label: '请求', kind: 'sync', activate: true },
          { from: 'server', to: 'client', label: '响应', kind: 'return' },
        ],
      },
    },
  },
  {
    typeId: 'appearance.view',
    input: {
      figure_type: 'appearance_view',
      appearance_views: {
        views: [{
          name: '主视图',
          body: '<rect x="0" y="0" width="10" height="5"/>',
          width_mm: 10,
          height_mm: 5,
        }],
        caption_font_mm: 3.2,
        cell_mm: 60,
        caption_gap_mm: 3,
        padding_mm: 8,
      },
    },
  },
  {
    typeId: 'dot.raw',
    input: { figure_type: 'raw_dot', dot: 'digraph { a -> b }' },
  },
  {
    typeId: 'template.generic',
    input: { figure_type: 'template', template: 'simple_flowchart' },
  },
]

/** 编译 corpus 与内联输入，按图型保留一份案件级结果。 */
function compileAllTypes(): Map<string, PdirSemantic> {
  const byType = new Map<string, PdirSemantic>()
  for (const testCase of manifest.cases) {
    let semantics: PdirSemantic[]
    try {
      semantics = compileCase(testCase, loadCaseInput(testCase))
    } catch (error) {
      // 这两个非法输入由 PDIR 契约在编译期拒绝；其余用例必须可编译。
      if (!(error instanceof PdirCompileError)) throw error
      continue
    }
    for (const semantic of semantics) {
      for (const figure of semantic.figures) {
        if (!byType.has(figure.typeId)) byType.set(figure.typeId, semantic)
      }
    }
  }
  for (const entry of INLINE_INPUTS) {
    byType.set(entry.typeId, compileOne(`figure:inline:${entry.typeId}`, 1, entry.typeId, entry.input))
  }
  return byType
}

/** 单图的 v2 影子制品。 */
function artifactOf(semantic: PdirSemantic, figure: PdirFigure) {
  return buildDrawingArtifactV2({
    pdir: semantic,
    figureId: figure.id,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: CHAIN,
  })
}

/** 标号表索引文件；条目相同、时间戳不同。 */
function numeralIndexText(updatedAt: string, numeral: string): string {
  return `${JSON.stringify({
    version: 1,
    updatedAt,
    entries: [{
      scope: 'case-digest',
      numerals: [{ componentId: 'start', label: '开始', numeral }],
    }],
  }, null, 2)}\n`
}

describe('PDIR 摘要稳定性', () => {
  it('freezes the compiled case and per-type figure digests', () => {
    const byType = compileAllTypes()
    const semantic = byType.get('software.state')
    if (semantic === undefined) throw new Error('缺少 software.state 夹具')
    const digests = digestsOf(semantic)
    expect(digests.caseSemantic).toBe('1d105401db23f4330568dfd893f552d4c07c0a4c355e7baf36db72573bd207eb')
    expect(digests.caseSource).toBe('4e60a0deda7ee9d829904e581ebb31ee4b4a9ae1797281044a27ed0f698a9420')

    // 冻结每个已登记图型的第一张图摘要：canonical 序列化有意变化时，更新本表并
    // 在 PR 里说明原因；新增图型也要补一条，否则下面的 toEqual 会失败。
    const actual: Record<string, string> = {}
    for (const [typeId, entry] of byType) {
      // corpus 的结构与装配用例把模型路径展开成 checkout 的绝对路径，而 payload 保留原始
      // 字符串，摘要会随检出位置变化；下面用相对路径的等价输入单独冻结这两个图型。
      if (typeId === 'mechanical.structure' || typeId === 'mechanical.assembly') continue
      const figure = entry.figures.find(candidate => candidate.typeId === typeId)
      if (figure === undefined) continue
      const digest = digestsOf(entry).figures[entry.figures.indexOf(figure)]?.digest
      if (digest !== undefined) actual[typeId] = digest
    }
    const stableStructure = compilePdir({
      caseId: CASE_ID,
      applicationType: APPLICATION_TYPE,
      figures: [{
        figureId: 'figure:inline:mechanical.structure' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: { model_path: 'models/structure.step', views: ['front'], persist_index: false, reuse: false },
      }],
    })
    const stableStructureDigest = digestsOf(stableStructure).figures[0]?.digest
    if (stableStructureDigest === undefined) throw new Error('结构图缺少摘要')
    actual['mechanical.structure'] = stableStructureDigest
    const stableAssembly = compilePdir({
      caseId: CASE_ID,
      applicationType: APPLICATION_TYPE,
      figures: [{
        figureId: 'figure:inline:mechanical.assembly' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.assembly',
        input: {
          model_paths: ['models/part-a.step', 'models/part-b.step'],
          views: ['front'],
          callouts: [
            { numeral: '1', model: 0 },
            { numeral: '2', model: 1 },
          ],
          persist_index: false,
          reuse: false,
        },
      }],
    })
    const stableAssemblyDigest = digestsOf(stableAssembly).figures[0]?.digest
    if (stableAssemblyDigest === undefined) throw new Error('装配图缺少摘要')
    actual['mechanical.assembly'] = stableAssemblyDigest
    expect(actual).toEqual({
      'appearance.view': '62edcc9cc5053edead069bd67d4204af651246ebc70b070f8ab0f06ceed9e278',
      'dot.raw': '728b7e13892d39d4c1f39f92cfcb3fccd91ab56ab3d49d666f72ec3f3be18535',
      'electrical.circuit': '073fdaca9fffef2dcc0039dc9c90ff2cd740db20c1a99f16e6d3b95b7696e6f6',
      'mechanical.plot': '50419563544577e962d3cc2d3b5d1506d12b65d6d71120c7234213f2ef9db2a1',
      'mechanical.section': '75ddd6ba51b2ddf4f2b5d3624d70ff6a5ebc3f14393dfd80ae35a5112220befa',
      'mechanical.assembly': '3e6eb7c5c3e709f4fdae1cdb4e3d541479e88e6e90e201c6a60ea154ea4bfa59',
      'mechanical.structure': '668f4c46bdaf1aa18496b9dba939e939e1d44345b5b8b80197ffcf2d7762051d',
      'software.flow': '77bf1ccdda6f59c89320ffd6c2bba08c1b32fcb83a564fee079e5965744d1e49',
      'software.sequence': '99a78347a66273e349d7e9b5ceaf0d7c812b308908983c030db46ddb2fd3bbdf',
      'software.state': 'fc247b4d09fdfc82f473e3654ec5eb2db79bd9abe0bc2b34e098ecc20a58f0f7',
      'system.block': 'af8b982bba7341056bcf960c7a0c4fb1ef7bc44d5c149b7c0084f6a8c4107fa2',
      'system.hierarchy': '21e735e648633e72e906ac726021acb409862030c44677288fab4add04932256',
      'template.generic': '6edf8d02b0028d3d748a3edfc38c7dc519eec2c5ad532c0e96732012094a3453',
    })
  })

  it('重复编译同一 corpus 输入得到相同 PDIR 与摘要', () => {
    const rejected: string[] = []
    for (const testCase of manifest.cases) {
      const input = loadCaseInput(testCase)
      let first: PdirSemantic[]
      let second: PdirSemantic[]
      try {
        first = compileCase(testCase, input)
        second = compileCase(testCase, input)
      } catch (error) {
        if (!(error instanceof PdirCompileError)) throw error
        rejected.push(testCase.id)
        continue
      }
      expect(second.length).toBe(first.length)
      first.forEach((semantic, index) => {
        const repeated = second[index]
        if (repeated === undefined) throw new Error(`重复编译缺少第 ${index} 个结果`)
        expect(canonicalJson(repeated)).toBe(canonicalJson(semantic))
        expect(digestsOf(repeated)).toEqual(digestsOf(semantic))
        expectDigestShape(semantic)
      })
    }
    expect(rejected).toEqual(['vector-sequence-invalid', 'dot-raw-invalid'])
  })

  it('重复编译未进入 corpus 的图型也得到相同摘要', () => {
    for (const entry of INLINE_INPUTS) {
      const first = compileOne('figure:inline', 1, entry.typeId, entry.input)
      const second = compileOne('figure:inline', 1, entry.typeId, entry.input)
      expect(canonicalJson(second)).toBe(canonicalJson(first))
      expect(digestsOf(second)).toEqual(digestsOf(first))
      expectDigestShape(first)
    }
  })

  it('摘要用例覆盖已登记的全部图型', () => {
    const byType = compileAllTypes()
    expect([...byType.keys()].sort()).toEqual(PDIR_FIGURE_PLUGINS.map(plugin => plugin.typeId).sort())
  })

  it('同一 PDIR 重复构造 v2 影子制品得到相同 artifactDigest 与引用', () => {
    const byType = compileAllTypes()
    for (const semantic of byType.values()) {
      for (const figure of semantic.figures) {
        const first = artifactOf(semantic, figure)
        const second = artifactOf(semantic, figure)
        expect(drawingArtifactRef(second)).toBe(drawingArtifactRef(first))
        expect(second.digests.artifactDigest).toBe(first.digests.artifactDigest)
        expect(serializeDrawingArtifactV2(second).text).toBe(serializeDrawingArtifactV2(first).text)
      }
    }
  })

  it('标号表索引时间变化不影响案件与单图摘要', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-pdir-digest-'))
    try {
      const earlier = join(directory, 'numerals-earlier.json')
      const later = join(directory, 'numerals-later.json')
      writeFileSync(earlier, numeralIndexText('2026-12-05T00:00:00.000Z', '100'))
      writeFileSync(later, numeralIndexText('2026-12-06T12:34:56.789Z', '100'))
      expect(readFileSync(earlier, 'utf8')).not.toBe(readFileSync(later, 'utf8'))

      const flow = { figure_type: 'flowchart', steps: [{ id: 'start', label: '开始', next: [] }] }
      const assignmentsOfFile = async (path: string): Promise<PdirNumeralAssignment[]> =>
        (await loadNumerals(path, 'case-digest')).map(item => ({
          componentId: item.componentId,
          numeral: item.numeral,
        }))
      const earlierAssignments = await assignmentsOfFile(earlier)
      const laterAssignments = await assignmentsOfFile(later)
      expect(laterAssignments).toEqual(earlierAssignments)

      const earlierSemantic = compileOne('figure:flow', 1, 'software.flow', flow, earlierAssignments)
      const laterSemantic = compileOne('figure:flow', 1, 'software.flow', flow, laterAssignments)
      expect(canonicalJson(laterSemantic)).toBe(canonicalJson(earlierSemantic))
      expect(digestsOf(laterSemantic)).toEqual(digestsOf(earlierSemantic))
      const figure = earlierSemantic.figures[0]
      if (figure === undefined) throw new Error('expected one figure')
      expect(drawingArtifactRef(artifactOf(laterSemantic, figure)))
        .toBe(drawingArtifactRef(artifactOf(earlierSemantic, figure)))

      const renamed = join(directory, 'numerals-renamed.json')
      writeFileSync(renamed, numeralIndexText('2026-12-06T12:34:56.789Z', '110'))
      const renamedSemantic = compileOne(
        'figure:flow',
        1,
        'software.flow',
        flow,
        await assignmentsOfFile(renamed),
      )
      expect(caseSemanticDigest(renamedSemantic)).not.toBe(caseSemanticDigest(earlierSemantic))
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
