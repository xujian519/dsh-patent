import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId, FigureId, PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import type { TerminalRule } from '../src/figure/drawing-style.ts'
import { FigureSolverError } from '../src/figure/solver/contracts.ts'
import { materialThicknessMm, solveTerminal } from '../src/figure/solver/terminal.ts'
import type { TerminalMaterial, TerminalRequest } from '../src/figure/solver/terminal.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { SECTION_LAYOUT_PROVIDER } from '../src/figure/solver/providers/section.ts'
import { solveFigure } from '../src/figure/solver/solve.ts'
import { renderPdirGeometry } from '../src/figure/annotation/render.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'

/** M3-6：端子按材料区域选型，圆点/箭头与失败判据。 */

const RULE: TerminalRule = {
  default: 'dot',
  thinWall: 'arrow',
  blackened: 'arrow',
  thinWallMaxMm: 3,
}

const METRICS = { dotDiameterMm: 1, arrowLengthMm: 3, arrowWidthMm: 1 }

/** 20 × 10 毫米实心块。 */
function block(): TerminalMaterial {
  return {
    outline: [[0, 0], [20, 0], [20, 10], [0, 10]],
    blackened: false,
  }
}

/** 10 × 2 毫米薄壁。 */
function thinWall(): TerminalMaterial {
  return {
    outline: [[0, 0], [10, 0], [10, 2], [0, 2]],
    blackened: false,
  }
}

/** 构造请求；只覆盖本用例关心的字段。 */
function request(overrides: Partial<TerminalRequest>): TerminalRequest {
  return {
    rule: RULE,
    fallback: 'none',
    metrics: METRICS,
    anchor: { xMm: 10, yMm: 5 },
    material: block(),
    direction: { x: 0, y: -1 },
    labelRects: [],
    obstacles: [],
    ...overrides,
  }
}

describe('solveTerminal 选型', () => {
  it('材料内部默认画圆点', () => {
    const result = solveTerminal(request({}))
    expect(result.style).toBe('dot')
    expect(result.status).toBe('passed')
    expect(result.thicknessMm).toBe(10)
    expect(result.geometry).toEqual({
      kind: 'dot',
      center: { xMm: 10, yMm: 5 },
      radiusMm: 0.5,
    })
  })

  it('薄壁改用箭头', () => {
    const result = solveTerminal(request({ anchor: { xMm: 5, yMm: 1 }, material: thinWall() }))
    expect(result.style).toBe('arrow')
    expect(result.status).toBe('passed')
    expect(result.thicknessMm).toBe(2)
    expect(result.geometry).toMatchObject({
      kind: 'arrow',
      tip: { xMm: 5, yMm: 1 },
      baseLeft: { yMm: -2 },
    })
  })

  it('涂黑材料优先于薄壁规则', () => {
    const result = solveTerminal(request({
      anchor: { xMm: 5, yMm: 1 },
      material: { ...thinWall(), blackened: true },
      rule: { default: 'dot', thinWall: 'dot', blackened: 'arrow', thinWallMaxMm: 3 },
    }))
    expect(result.style).toBe('arrow')
  })

  it('没有图型规则时用体例兜底', () => {
    const result = solveTerminal({
      fallback: 'dot',
      metrics: METRICS,
      anchor: { xMm: 10, yMm: 5 },
      material: block(),
      direction: { x: 0, y: -1 },
      labelRects: [],
      obstacles: [],
    })
    expect(result.style).toBe('dot')
    expect(result.status).toBe('passed')
  })

  it('规则为 none 时不适用，也不产生几何', () => {
    const result = solveTerminal(request({ rule: { default: 'none' } }))
    expect(result.style).toBe('none')
    expect(result.status).toBe('not_applicable')
    expect(result.geometry).toEqual({ kind: 'none' })
    expect(result.findings).toEqual([])
  })

  it('边界点沿内法向取对侧厚度；顺时针轮廓也取到材料内侧', () => {
    const clockwise: TerminalMaterial = {
      outline: [[0, 0], [0, 10], [20, 10], [20, 0]],
      blackened: false,
    }
    expect(materialThicknessMm({ xMm: 0, yMm: 5 }, clockwise)).toBe(20)
    expect(materialThicknessMm({ xMm: 5, yMm: 0 }, thinWall())).toBe(2)
  })

  it('空轮廓与孔内不给厚度', () => {
    expect(materialThicknessMm({ xMm: 0, yMm: 0 }, { outline: [], blackened: false })).toBe(0)
    expect(materialThicknessMm(
      { xMm: 10, yMm: 10 },
      { outline: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [[[7, 7], [13, 7], [13, 13], [7, 13]]], blackened: false },
    )).toBe(0)
  })

  it('零长度边界边无法取内法向时厚度记 0', () => {
    expect(materialThicknessMm(
      { xMm: 0, yMm: 0 },
      { outline: [[0, 0], [0, 0], [10, 0], [10, 2], [0, 2]], blackened: false },
    )).toBe(0)
  })

  it('退化轮廓的两侧试探都不在材料内时厚度记 0', () => {
    expect(materialThicknessMm(
      { xMm: 5, yMm: 0 },
      { outline: [[0, 0], [10, 0], [10, 0], [0, 0]], blackened: false },
    )).toBe(0)
  })

  it('边界射线穿过孔时取最近的正交点', () => {
    expect(materialThicknessMm(
      { xMm: 0, yMm: 10 },
      {
        outline: [[0, 0], [20, 0], [20, 20], [0, 20]],
        holes: [[[7, 7], [13, 7], [13, 13], [7, 13]]],
        blackened: false,
      },
    )).toBe(7)
  })
})

describe('solveTerminal 失败判据', () => {
  it('圆点落在空腔或孔内失败', () => {
    const result = solveTerminal(request({
      anchor: { xMm: 10, yMm: 10 },
      material: {
        outline: [[0, 0], [20, 0], [20, 20], [0, 20]],
        holes: [[[7, 7], [13, 7], [13, 13], [7, 13]]],
        blackened: false,
      },
    }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-in-cavity'])
  })

  it('圆点落在材料之外失败', () => {
    const result = solveTerminal(request({ anchor: { xMm: 30, yMm: 5 } }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-outside-material'])
  })

  it('没有材料边界时圆点同样判为落在材料之外', () => {
    const result = solveTerminal(request({ anchor: { xMm: 0, yMm: 0 }, material: { outline: [], blackened: false } }))
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-outside-material'])
  })

  it('圆点压到其它零件轮廓失败', () => {
    const result = solveTerminal(request({
      obstacles: [{ x1: 9.6, y1: 0, x2: 9.6, y2: 10 }],
    }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-outline'])
  })

  it('圆点与标号文字重叠失败', () => {
    const result = solveTerminal(request({
      labelRects: [{ minX: 9.5, minY: 4.5, maxX: 10.5, maxY: 5.5 }],
    }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-label'])
  })

  it('箭头方向反了（箭尾仍在材料内）失败', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 10, yMm: 5 },
      direction: { x: 0, y: 1 },
    }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['arrow-reversed'])
  })

  it('箭头压到其它零件轮廓失败', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      obstacles: [{ x1: 4, y1: -1, x2: 6, y2: -1 }],
    }))
    expect(result.status).toBe('failed')
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-outline'])
  })

  it('完全落在箭头内部的线段端点也算压轮廓', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      obstacles: [{ x1: 4.9, y1: -1.5, x2: 5.1, y2: -1.5 }],
    }))
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-outline'])
  })

  it('箭头与标号文字重叠失败', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      labelRects: [{ minX: 4.5, minY: -3, maxX: 5.5, maxY: -1 }],
    }))
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-label'])
  })

  it('标号框只有角点落在箭头内也算重叠', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      labelRects: [{ minX: 4.95, minY: -0.55, maxX: 5.05, maxY: -0.45 }],
    }))
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-label'])
  })

  it('标号框包住整个箭头也算重叠', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      labelRects: [{ minX: 4, minY: -3, maxX: 6, maxY: 2 }],
    }))
    expect(result.findings.map(finding => finding.code)).toEqual(['terminal-over-label'])
  })

  it('远离的标号框不误报', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      anchor: { xMm: 5, yMm: 1 },
      material: thinWall(),
      direction: { x: 0, y: -1 },
      labelRects: [{ minX: 20, minY: 20, maxX: 21, maxY: 21 }],
    }))
    expect(result.status).toBe('passed')
    expect(result.findings).toEqual([])
  })

  it('反向箭头的三角形同样参与标号避让', () => {
    const result = solveTerminal(request({
      rule: { default: 'arrow' },
      direction: { x: 0, y: 1 },
      labelRects: [{ minX: 9.9, minY: 6, maxX: 10.1, maxY: 6.1 }],
    }))
    expect(result.findings.map(finding => finding.code)).toEqual(['arrow-reversed', 'terminal-over-label'])
  })
})

describe('solveTerminal 输入校验', () => {
  it('拒绝非正端子尺寸', () => {
    expect(() => solveTerminal(request({ metrics: { ...METRICS, dotDiameterMm: 0 } })))
      .toThrow(FigureSolverError)
    expect(() => solveTerminal(request({ metrics: { ...METRICS, arrowLengthMm: Number.NaN } })))
      .toThrow(/端子尺寸 arrowLengthMm/)
  })

  it('拒绝零向量与非有限方向', () => {
    expect(() => solveTerminal(request({ direction: { x: 0, y: 0 } }))).toThrow(/零向量/)
    expect(() => solveTerminal(request({ direction: { x: Number.POSITIVE_INFINITY, y: 0 } })))
      .toThrow(/方向必须是有限数/)
  })
})

describe('端子呈现属性', () => {
  it('剖视图的实心端子记录实心填充且不描边，渲染与旧通路一致', () => {
    const figureId = brandString<FigureId>('figure:terminal')
    const compiled = compilePdir({
      caseId: brandString<CaseId>('case:terminal'),
      applicationType: 'invention',
      figures: [{
        figureId,
        figureNumber: 1,
        typeId: 'mechanical.section',
        input: {
          figure_type: 'cross_section',
          sections: {
            parts: [{ label: '壳体', outline: [[0, 0], [20, 0], [20, 10], [0, 10]], hatch: 'none' }],
            labels: [{ text: '1', at: [10, -6], from: [10, 0] }],
          },
        },
      }],
    })
    const pdir: PdirSemantic = {
      ...compiled,
      document: {
        ...compiled.document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest: caseSemanticDigest(compiled),
          approvalReceiptRef: `figure_review@${'a'.repeat(64)}`,
        },
      },
    }
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const { geometry } = solveFigure(pdir, figureId, SECTION_LAYOUT_PROVIDER)
    const terminal = geometry.elements.find(element => element.role === 'symbol')
    expect(terminal).toMatchObject({ fill: 'solid', lineStyle: 'none', visibility: 'visible' })
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
    const svg = renderPdirGeometry(geometry, figure, style.style)
    expect(svg).toContain('fill="#000000" stroke="none" data-dsh-role="symbol"')
  })
})
