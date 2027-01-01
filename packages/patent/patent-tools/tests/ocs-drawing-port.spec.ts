import { describe, expect, it } from 'vitest'
import {
  OCS_LAYER_PREFIX,
  OCS_LAYER_ROLES,
  OCS_PINNED_VERSION,
  OcsDrawingError,
  inspectOcsDrawingSvg,
  lowerOcsDrawing,
  ocsDrawingLayerNames,
  ocsLayerName,
} from '../src/figure/ocs-drawing-port.ts'
import type { OcsDrawingEntity } from '../src/figure/ocs-drawing-port.ts'

/** 草稿绘制端口纯函数：图层角色、图元下降、SVG 角色校验与版本钉住。 */

const GOLDEN_ENTITIES: OcsDrawingEntity[] = [
  { type: 'line', role: 'leader', from: [10, 10], to: [30, 10] },
  { type: 'polyline', role: 'ink', points: [[0, 0], [60, 0], [60, 30], [0, 30]], closed: true },
  { type: 'circle', role: 'ink', center: [40, 15], radius: 5 },
  { type: 'arc', role: 'annotation', center: [40, 15], radius: 8, startAngleDeg: 0, endAngleDeg: 90 },
  { type: 'text', role: 'numeral', text: '1', at: [62, 28], heightMm: 3.5, rotationDeg: 0 },
  { type: 'line', role: 'centerline', from: [-5, 15], to: [65, 15] },
  { type: 'hatch', role: 'hatch', boundary: [[0, 0], [20, 0], [20, 10], [0, 10]], pattern: 'ANSI31', patternScale: 0.5, patternAngleDeg: 45 },
]

const LAYERED_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>',
  '<g data-layer="DSH-INK"><path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/></g>',
  '<g data-layer="DSH-LEADER"><path d="M 20 80 L 60 80" fill="none" stroke="#000000" stroke-width="0.25"/></g>',
  '<g data-layer="DSH-ANNOTATION"><path d="M 100 100 L 140 140" fill="none" stroke="#000000" stroke-width="0.25"/></g>',
  '<g data-layer="DSH-NUMERAL"><path d="M 150 90 L 152 90 L 151 92 Z" fill="#000000"/></g>',
  '<g data-layer="DSH-CENTERLINE"><path d="M 20 170 L 60 170" fill="none" stroke="#000000" stroke-width="0.25"/></g>',
  '<g data-layer="DSH-HATCH"><path d="M 200 40 L 220 60" fill="none" stroke="#000000" stroke-width="0.25"/></g>',
  '</svg>',
].join('')

function errorCode(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    if (error instanceof OcsDrawingError) return error.code
    throw error
  }
  return undefined
}

describe('ocs drawing port layer convention', () => {
  it('maps every role to a DSH- layer and pins the Open CAD Studio version', () => {
    expect(OCS_LAYER_PREFIX).toBe('DSH-')
    expect(OCS_PINNED_VERSION).toBe('2026.53')
    expect(OCS_LAYER_ROLES.map(ocsLayerName)).toEqual([
      'DSH-INK',
      'DSH-LEADER',
      'DSH-NUMERAL',
      'DSH-CENTERLINE',
      'DSH-HATCH',
      'DSH-ANNOTATION',
      'DSH-CAPTION',
    ])
  })
})

describe('lowerOcsDrawing', () => {
  it('lowers every entity kind into the wire entity definitions with its role layer', () => {
    expect(lowerOcsDrawing(GOLDEN_ENTITIES)).toEqual([
      { type: 'Line', start: [10, 10, 0], end: [30, 10, 0], layer: 'DSH-LEADER' },
      { type: 'LwPolyline', vertices: [[0, 0], [60, 0], [60, 30], [0, 30]], closed: true, layer: 'DSH-INK' },
      { type: 'Circle', center: [40, 15, 0], radius: 5, layer: 'DSH-INK' },
      { type: 'Arc', center: [40, 15, 0], radius: 8, start_angle_deg: 0, end_angle_deg: 90, layer: 'DSH-ANNOTATION' },
      { type: 'Text', value: '1', position: [62, 28, 0], height: 3.5, rotation_deg: 0, layer: 'DSH-NUMERAL' },
      { type: 'Line', start: [-5, 15, 0], end: [65, 15, 0], layer: 'DSH-CENTERLINE' },
      { type: 'Hatch', boundary: [[0, 0], [20, 0], [20, 10], [0, 10]], pattern: 'ANSI31', pattern_scale: 0.5, pattern_angle_deg: 45, layer: 'DSH-HATCH' },
    ])
  })

  it('accepts a solid hatch and omits the optional fields when absent', () => {
    const lowered = lowerOcsDrawing([
      { type: 'hatch', role: 'hatch', boundary: [[0, 0], [10, 0], [10, 10]], solid: true },
      { type: 'text', role: 'numeral', text: '2', at: [1, 1] },
    ])
    expect(lowered).toEqual([
      { type: 'Hatch', boundary: [[0, 0], [10, 0], [10, 10]], solid: true, layer: 'DSH-HATCH' },
      { type: 'Text', value: '2', position: [1, 1, 0], layer: 'DSH-NUMERAL' },
    ])
  })

  it('rejects malformed entities with invalid-drawing', () => {
    expect(errorCode(() => lowerOcsDrawing([]))).toBe('invalid-drawing')
    expect(lowerOcsDrawing([{ type: 'line', role: 'ink', from: [0, 0], to: [1, 1] }])).toEqual([{ type: 'Line', start: [0, 0, 0], end: [1, 1, 0], layer: 'DSH-INK' }])
    expect(errorCode(() => lowerOcsDrawing([{ type: 'line', role: 'background' as never, from: [0, 0], to: [1, 1] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'line', role: 'ink', from: [0, Number.NaN] as never, to: [1, 1] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'circle', role: 'ink', center: [0, 0], radius: 0 }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'polyline', role: 'ink', points: [[0, 0]] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'text', role: 'numeral', text: ' ', at: [0, 0] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'hatch', role: 'hatch', boundary: [[0, 0], [1, 0]] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'spline', role: 'ink' } as never]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'line', role: 'ink', from: 5 as never, to: [1, 1] }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'polyline', role: 'ink', points: [[0, 0], [1, 1]], closed: 'yes' as never }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'hatch', role: 'hatch', boundary: [[0, 0], [1, 0], [1, 1]], solid: 'yes' as never }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'text', role: 'numeral', text: '1', at: [0, 0], heightMm: -1 }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([null as never]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'circle', role: 'ink', center: [0, 0], radius: Number.NaN }]))).toBe('invalid-drawing')
    expect(errorCode(() => lowerOcsDrawing([{ type: 'hatch', role: 'hatch', boundary: [[0, 0], [1, 0], [1, 1]], pattern: ' ' }]))).toBe('invalid-drawing')
  })
})

describe('ocsDrawingLayerNames', () => {
  it('lists the used layers once in first-seen order', () => {
    expect(ocsDrawingLayerNames(GOLDEN_ENTITIES)).toEqual([
      'DSH-LEADER',
      'DSH-INK',
      'DSH-ANNOTATION',
      'DSH-NUMERAL',
      'DSH-CENTERLINE',
      'DSH-HATCH',
    ])
  })
})

describe('inspectOcsDrawingSvg', () => {
  it('accepts a layered outlined monochrome SVG with positive margins', () => {
    const inspection = inspectOcsDrawingSvg(LAYERED_SVG, ocsDrawingLayerNames(GOLDEN_ENTITIES))
    expect(inspection.ok).toBe(true)
    expect(inspection.checks.every(check => check.ok)).toBe(true)
    expect(inspection.checks.map(check => check.name)).toContain('svg-role-layers')
  })

  it('fails when a required role layer is missing from the plotted SVG', () => {
    const inspection = inspectOcsDrawingSvg(LAYERED_SVG, ['DSH-INK', 'DSH-MISSING'])
    expect(inspection.ok).toBe(false)
    const check = inspection.checks.find(entry => entry.name === 'svg-role-layers')
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('DSH-MISSING')
  })

  it('fails when the SVG still carries text elements', () => {
    const withText = LAYERED_SVG.replace('</svg>', '<text x="100" y="100">1</text></svg>')
    const inspection = inspectOcsDrawingSvg(withText, ['DSH-INK'])
    expect(inspection.ok).toBe(false)
    expect(inspection.checks.find(entry => entry.name === 'svg-text-outlined')?.ok).toBe(false)
  })
})
