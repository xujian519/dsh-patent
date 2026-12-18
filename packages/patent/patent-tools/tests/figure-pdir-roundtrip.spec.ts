import { describe, expect, it } from 'vitest'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, FigureId, PdirGeometry } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { sanitizeId } from '../src/figure/dot-builder.ts'
import {
  LEGACY_RESTORED_FIELDS,
  PdirCompileError,
  compilePdir,
  projectPdirFigure,
  projectPdirInput,
  projectPdirNumerals,
} from '../src/figure/pdir/index.ts'
import type { PdirNumeralAssignment } from '../src/figure/pdir/index.ts'
import { inferFigureType } from '../src/tool/figure-input.ts'
import {
  currentEnvironment,
  loadCaseInput,
  loadManifest,
  loadRecordedEnvironment,
  replayCaseWithInput,
  skipReason,
} from './figure-baseline-harness.ts'
import type { BaselineCase } from './figure-baseline-harness.ts'

/**
 * M1-5：corpus 输入编译成 PDIR-S 后重建旧工具输入，再按原工具回放。
 *
 * 重建只从 PDIR 读取图型载荷、图号、视图名与显式标号；其余工具级字段按覆盖矩阵的
 * `restored:` 项从 corpus 输入取。两份输入都必须命中同一份录制的值、错误、诊断顺序
 * 与文件字节。
 */

const CASE_ID = 'case:pdir-roundtrip' as CaseId
const APPLICATION_TYPE = 'invention' as const
const manifest = loadManifest()
const recorded = loadRecordedEnvironment()

/** 把 corpus 输入收窄为 JSON 对象。 */
function recordOf(value: JsonValue): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected JSON object')
  }
  return value
}

/** 取出覆盖矩阵登记的还原字段。 */
function restoredFields(input: Record<string, JsonValue>): Record<string, JsonValue> {
  const restored: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(input)) {
    if (LEGACY_RESTORED_FIELDS.has(key)) restored[key] = value
  }
  return restored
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

/** 家族种子转成 PDIR 分配请求；种子覆盖的组件沿用原标号。 */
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

/** 把单图 corpus 输入编译并投影。 */
function projectSingle(testCase: BaselineCase, input: Record<string, JsonValue>): JsonValue {
  const semantic = compilePdir({
    caseId: CASE_ID,
    applicationType: APPLICATION_TYPE,
    figures: [{
      figureId: `figure:${testCase.id}` as FigureId,
      figureNumber: figureNumberOf(input),
      typeId: drawingTypeOf(testCase, input),
      input,
    }],
    numerals: seedAssignments(testCase),
  })
  const figure = semantic.figures[0]
  if (figure === undefined) throw new Error('PDIR 编译没有产出图节点')
  return projectPdirInput(figure, semantic.document, restoredFields(input))
}

/** 把 panels corpus 输入逐面板编译并投影；面板共享显示图号，不做案件级合并。 */
function projectPanels(testCase: BaselineCase, input: Record<string, JsonValue>): JsonValue {
  const rawPanels = input.panels
  if (!Array.isArray(rawPanels) || rawPanels.length === 0) throw new Error('panels 输入为空')
  const figureNumber = figureNumberOf(input)
  const panelNumerals = assignmentsOf(input.numerals)
  const panels = rawPanels.map((entry) => {
    const panel = recordOf(entry)
    const suffix = panel.suffix
    if (typeof suffix !== 'string') throw new Error('面板缺少后缀')
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: APPLICATION_TYPE,
      figures: [{
        figureId: `figure:${testCase.id}:${suffix}` as FigureId,
        figureNumber,
        typeId: drawingTypeOf(testCase, panel),
        input: panel,
      }],
      numerals: [
        ...panelNumerals,
        ...assignmentsOf(panel.numerals),
        ...seedAssignments(testCase),
      ],
    })
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error(`面板 ${suffix} 没有产出图节点`)
    const body = recordOf(projectPdirFigure(figure, semantic.document))
    const numerals = projectPdirNumerals(figure, semantic.document)
    return {
      suffix,
      ...body,
      ...(Object.keys(numerals).length === 0 ? {} : { numerals }),
    }
  })
  return {
    ...restoredFields(input),
    figure_number: figureNumber,
    panels,
  }
}

/** 编译整份 corpus 输入并重建旧工具输入。 */
function projectCase(testCase: BaselineCase, input: JsonValue): JsonValue {
  const record = recordOf(input)
  if (record.panels !== undefined) return projectPanels(testCase, record)
  return projectSingle(testCase, record)
}

/** 编译单张流程图，供投影行为用例复用。 */
function compileFlow(input: Record<string, JsonValue>, figureNumber = 1): {
  readonly figure: NonNullable<ReturnType<typeof compilePdir>['figures'][number]>
  readonly document: ReturnType<typeof compilePdir>['document']
} {
  const semantic = compilePdir({
    caseId: CASE_ID,
    applicationType: APPLICATION_TYPE,
    figures: [{
      figureId: 'figure:flow' as FigureId,
      figureNumber,
      typeId: 'software.flow',
      input,
    }],
  })
  const figure = semantic.figures[0]
  if (figure === undefined) throw new Error('PDIR 编译没有产出图节点')
  return { figure, document: semantic.document }
}

describe('PDIR-S 投影往返', () => {
  it('还原字段白名单不接受图型载荷字段', () => {
    expect(LEGACY_RESTORED_FIELDS.has('steps')).toBe(false)
    expect(LEGACY_RESTORED_FIELDS.has('sections')).toBe(false)
    expect(LEGACY_RESTORED_FIELDS.has('figure_number')).toBe(false)
    expect(LEGACY_RESTORED_FIELDS.has('view_name')).toBe(false)
    expect(LEGACY_RESTORED_FIELDS.has('persist_index')).toBe(true)
  })

  it('compiles every corpus input except the two PDIR-incompatible invalid inputs', () => {
    const rejected: { id: string; code: string; message: string }[] = []
    for (const testCase of manifest.cases) {
      try {
        projectCase(testCase, loadCaseInput(testCase))
      } catch (error) {
        if (!(error instanceof PdirCompileError)) throw error
        rejected.push({ id: testCase.id, code: error.code, message: error.message })
      }
    }
    expect(rejected.map(entry => entry.id)).toEqual(['vector-sequence-invalid', 'dot-raw-invalid'])
    for (const entry of rejected) expect(entry.code).toBe('invalid-input')
    expect(rejected[0]?.message).toContain('终点不是已声明的参与者：missing')
    expect(rejected[1]?.message).toContain('文件引用属性 image=')
  })

  it('projects figure fields from PDIR and rejects semantic restore fields', () => {
    const { figure, document } = compileFlow({
      figure_type: 'flowchart',
      figure_number: 7,
      view_name: '处理流程',
      numerals: { start: '100' },
      steps: [
        { id: 'start', label: '开始', next: ['done'] },
        { id: 'done', label: '结束', next: [] },
      ],
    }, 7)
    const projected = recordOf(projectPdirInput(figure, document, { persist_index: false }))
    expect(projected).toMatchObject({
      figure_type: 'flowchart',
      figure_number: 7,
      view_name: '处理流程',
      numerals: { start: '100' },
      persist_index: false,
    })
    expect(() => projectPdirInput(figure, document, { steps: [] })).toThrow(PdirCompileError)
    expect(() => projectPdirInput(figure, document, { figure_number: 1 })).toThrow(PdirCompileError)
    expect(() => projectPdirInput(figure, document, { view_name: '别的名字' })).toThrow(PdirCompileError)
  })

  it('rejects a figure that references an unregistered component', () => {
    const { figure, document } = compileFlow({
      figure_type: 'flowchart',
      steps: [{ id: 'start', label: '开始', next: [] }],
    })
    expect(() => projectPdirInput(figure, { ...document, components: [] })).toThrow(/未登记/)
  })

  it('omits view_name when the view-name annotation has no view name', () => {
    const { figure, document } = compileFlow({
      figure_type: 'flowchart',
      view_name: '处理流程',
      steps: [{ id: 'start', label: '开始', next: [] }],
    })
    const view = figure.views[0]
    if (view === undefined) throw new Error('expected primary view')
    const nameless = {
      ...figure,
      views: [{
        id: view.id,
        kind: view.kind,
        evidence: view.evidence,
        projection: view.projection,
      }],
    }
    expect(recordOf(projectPdirInput(nameless, document)).view_name).toBeUndefined()
  })

  it('omits view_name unless the explicit view-name annotation is present', () => {
    const implicit = compileFlow({
      figure_type: 'flowchart',
      steps: [
        { id: 'start', label: '开始', next: ['done'] },
        { id: 'done', label: '结束', next: [] },
      ],
    })
    expect(recordOf(projectPdirInput(implicit.figure, implicit.document)).view_name).toBeUndefined()
    expect(implicit.figure.views[0]?.name).toBe('流程图')

    const explicit = compileFlow({
      figure_type: 'flowchart',
      view_name: '处理流程',
      steps: [{ id: 'start', label: '开始', next: [] }],
    })
    expect(recordOf(projectPdirInput(explicit.figure, explicit.document)).view_name).toBe('处理流程')
  })

  it('PDIR-G presentation changes alter canonical geometry digests', () => {
    const base: PdirGeometry = {
      version: 2,
      figureId: 'figure:1' as FigureId,
      widthMm: 10,
      heightMm: 10,
      elements: [
        {
          id: 'line',
          owner: { kind: 'figure', id: 'figure:1' as FigureId },
          role: 'outline',
          shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 5, yMm: 5 } },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
          fill: 'none',
          lineStyle: 'solid',
          visibility: 'visible',
        },
        {
          id: 'label',
          owner: { kind: 'figure', id: 'figure:1' as FigureId },
          role: 'caption',
          shape: { kind: 'text', origin: { xMm: 5, yMm: 8 }, text: '图1' },
          appearance: { stylePointer: '/fonts/captionMm' },
          fill: 'solid',
          lineStyle: 'none',
          textAnchor: 'middle',
          textDirection: 'horizontal',
          visibility: 'visible',
        },
      ],
      anchors: [],
    }
    const variants: readonly PdirGeometry[] = [
      base,
      {
        ...base,
        elements: base.elements.map(element => element.id === 'line' ? { ...element, fill: 'solid' } : element),
      },
      {
        ...base,
        elements: base.elements.map(element => element.id === 'line' ? { ...element, lineStyle: 'dashed' } : element),
      },
      {
        ...base,
        elements: base.elements.map(element => element.id === 'label'
          ? { ...element, textAnchor: 'end', textDirection: 'vertical-up' }
          : element),
      },
      {
        ...base,
        elements: base.elements.map(element => element.id === 'label' ? { ...element, visibility: 'hidden' } : element),
      },
    ]
    const texts = variants.map(variant => canonicalJson(variant))
    expect(new Set(texts).size).toBe(variants.length)
    expect(new Set(variants.map(variant => sha256Hex(canonicalJson(variant)))).size).toBe(variants.length)
  })

  it('rebuilds shape and labels from mutated PDIR instead of the stored input', () => {
    const input = {
      figure_type: 'flowchart',
      steps: [
        { id: 'start', label: '开始', shape: 'ellipse', next: ['done'] },
        { id: 'done', label: '结束', next: [] },
      ],
    }
    const { figure, document } = compileFlow(input)
    const original = recordOf(projectPdirInput(figure, document))
    const payload = figure.payload
    if (!('flowchart' in payload)) throw new Error('expected flowchart payload')
    const mutatedDocument = {
      ...document,
      components: document.components.map(component =>
        component.id === 'done' ? { ...component, name: '完成' } : component),
    }
    const mutatedFigure = {
      ...figure,
      payload: {
        ...payload,
        flowchart: {
          steps: payload.flowchart.steps.map(step =>
            step.componentId === 'done' ? { ...step, shape: 'diamond' as const } : step),
        },
      },
    }
    const mutated = recordOf(projectPdirInput(mutatedFigure, mutatedDocument))
    expect(mutated).not.toEqual(original)
    expect(mutated.steps).toMatchObject([
      { id: 'start', shape: 'ellipse' },
      { id: 'done', label: '完成', shape: 'diamond' },
    ])
  })

  for (const testCase of manifest.cases) {
    it(`${testCase.entry}：${testCase.id}`, async (context) => {
      const skip = skipReason(testCase, recorded, currentEnvironment())
      if (skip !== undefined) {
        context.skip(skip)
        return
      }
      const input = loadCaseInput(testCase)
      let projected: JsonValue
      try {
        projected = projectCase(testCase, input)
      } catch (error) {
        if (!(error instanceof PdirCompileError)) throw error
        // PDIR 契约在编译期拒绝该非法输入；旧通路的错误码与诊断仍由 baseline 回放覆盖。
        context.skip(`PDIR 编译拒绝该非法输入（${error.code}）：${error.message}`)
        return
      }
      const result = await replayCaseWithInput(testCase, recorded, projected)
      expect(result.status, result.status === 'not_applicable' ? result.reason : '').toBe('passed')
    }, 120_000)
  }
})
