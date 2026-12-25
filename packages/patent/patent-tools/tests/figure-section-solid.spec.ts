import { describe, expect, it } from 'vitest'
import type { CaseId, FigureId, PdirGeometry } from '@deepseek-ai/dsh-patent-core'
import { validateArgs } from '@deepseek-ai/dsh-tools'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { MECHANICAL_SECTION_PLUGIN } from '../src/figure/pdir/electrical-mechanical.ts'
import { renderPdirGeometry } from '../src/figure/annotation/render.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { SECTION_LAYOUT_PROVIDER } from '../src/figure/solver/providers/section.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import { buildVectorFigure } from '../src/figure/vector-figure-build.ts'
import { SECTION_INPUT_SCHEMA } from '../src/tool/figure-tool-schemas.ts'

const CASE_ID = 'case-section-solid' as CaseId
const FIGURE_ID = 'fig-1' as FigureId

function hatchInput(
  hatch: 'solid' | 'object' | 'none',
): 'solid' | 'none' | { angle_deg: number; spacing_mm: number; direction: 'forward' } {
  if (hatch === 'solid' || hatch === 'none') return hatch
  return { angle_deg: 45, spacing_mm: 3, direction: 'forward' }
}

function sectionPdir(hatch: 'solid' | 'object' | 'none') {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: FIGURE_ID,
      figureNumber: 1,
      typeId: 'mechanical.section',
      input: {
        figure_type: 'mechanical.section',
        sections: {
          parts: [{
            outline: [[0, 0], [20, 0], [20, 20], [0, 20]],
            holes: [[[6, 6], [14, 6], [14, 14], [6, 14]]],
            hatch: hatchInput(hatch),
          }],
          labels: [],
          centerlines: [],
          cutting_marks: [],
          break_lines: [],
        },
      },
    }],
  })
}

type Point2 = readonly [number, number]

function pathRings(d: string): Point2[][] {
  const tokens = d.match(/[MLZ]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/gu) ?? []
  const rings: [number, number][][] = []
  let ring: [number, number][] = []
  let index = 0
  let command = ''
  while (index < tokens.length) {
    const token = tokens[index] as string
    if (/^[A-Za-z]$/u.test(token)) {
      command = token
      index += 1
      if (command === 'Z') {
        rings.push(ring)
        ring = []
      }
      continue
    }
    if (command === 'M' || command === 'L') {
      ring.push([Number(tokens[index]), Number(tokens[index + 1])])
      index += 2
    } else {
      index += 1
    }
  }
  return rings
}

function evenOddContains(d: string, point: Point2): boolean {
  const rings = pathRings(d)
  let inside = false
  for (const current of rings) {
    let hit = false
    for (let left = 0, right = current.length - 1; left < current.length; right = left, left += 1) {
      const a = current[left] as [number, number]
      const b = current[right] as [number, number]
      if ((a[1] > point[1]) !== (b[1] > point[1])
        && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
        hit = !hit
      }
    }
    if (hit) inside = !inside
  }
  return inside
}

describe('solid section hatch', () => {
  it('accepts solid through the public section schema and vector renderer', () => {
    const sections = {
      parts: [{
        outline: [[0, 0], [20, 0], [20, 20], [0, 20]],
        hatch: 'solid' as const,
      }],
    }
    expect(validateArgs({ sections: SECTION_INPUT_SCHEMA }, { sections })).toEqual([])
    const build = buildVectorFigure('cross_section', { sections })
    expect(build.spec.body).toContain('fill="#000000" stroke="none" fill-rule="evenodd"')
  })

  it('round-trips solid hatch and keeps legacy hatch variants unchanged', () => {
    const solid = sectionPdir('solid')
    const figure = solid.figures[0]!
    if (!('cross_section' in figure.payload)) throw new Error('section payload missing')
    expect(figure.payload.cross_section.parts[0]?.hatch).toBe('solid')
    const projected = MECHANICAL_SECTION_PLUGIN.projectLegacy(figure, solid.document) as {
      sections: { parts: { hatch: unknown }[] }
    }
    expect(projected.sections.parts[0]?.hatch).toBe('solid')
    const legacy = sectionPdir('object')
    expect(MECHANICAL_SECTION_PLUGIN.projectLegacy(legacy.figures[0]!, legacy.document)).toBeDefined()
    const none = sectionPdir('none')
    const noneFigure = none.figures[0]!
    if (!('cross_section' in noneFigure.payload)) throw new Error('section payload missing')
    expect(noneFigure.payload.cross_section.parts[0]?.hatch).toBe('none')
  })

  it('renders solid fill with even-odd hole protection and keeps the hole open', () => {
    const pdir = sectionPdir('solid')
    const figure = pdir.figures[0]!
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
    const layout = SECTION_LAYOUT_PROVIDER.layout({ figure, document: pdir.document, style })
    const geometry: PdirGeometry = {
      version: 2,
      figureId: figure.id,
      widthMm: layout.widthMm,
      heightMm: layout.heightMm,
      elements: layout.elements,
      anchors: layout.anchors ?? [],
    }
    const solid = geometry.elements.find(element => element.role === 'hatch' && element.fill === 'solid')
    expect(solid?.shape.kind).toBe('path')
    expect(solid?.fillRule).toBe('evenodd')
    if (solid?.shape.kind !== 'path') return
    const rings = pathRings(solid.shape.d)
    expect(rings).toHaveLength(2)
    const outer = rings[0]!
    const hole = rings[1]!
    const holeCenter: Point2 = [
      hole.reduce((sum, point) => sum + point[0], 0) / hole.length,
      hole.reduce((sum, point) => sum + point[1], 0) / hole.length,
    ]
    const outerLeft = Math.min(...outer.map(point => point[0]))
    const holeLeft = Math.min(...hole.map(point => point[0]))
    const materialPoint: Point2 = [(outerLeft + holeLeft) / 2, holeCenter[1]]
    expect(evenOddContains(solid.shape.d, holeCenter)).toBe(false)
    expect(evenOddContains(solid.shape.d, materialPoint)).toBe(true)
    const svg = renderPdirGeometry(geometry, figure, style.style)
    expect(svg).toContain('fill="#000000"')
    expect(svg).toContain('fill-rule="evenodd"')
  }, 15_000)

  it('reports text covered by a black solid fill, but not text inside a hole', () => {
    const fixed = checkFigureRendering(`
      <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
        <path d="M 10 10 L 90 10 L 90 90 L 10 90 Z M 30 30 L 70 30 L 70 70 L 30 70 Z" fill="#000000" fill-rule="evenodd" stroke="none"/>
        <text x="50" y="50" font-size="4" fill="#000000" stroke="none">1</text>
        <text x="20" y="20" font-size="4" fill="#000000" stroke="none">2</text>
      </svg>
    `)
    expect(fixed.findings.some(finding => finding.check === 'text-clearance' && finding.message.includes('涂黑'))).toBe(true)
    const clean = checkFigureRendering(`
      <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
        <path d="M 10 10 L 90 10 L 90 90 L 10 90 Z M 30 30 L 70 30 L 70 70 L 30 70 Z" fill="#000000" fill-rule="evenodd" stroke="none"/>
        <text x="50" y="50" font-size="4" fill="#000000" stroke="none">1</text>
      </svg>
    `)
    expect(clean.findings.some(finding => finding.message.includes('涂黑'))).toBe(false)
  })
})
