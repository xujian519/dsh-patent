import { describe, expect, it } from 'vitest'
import type { PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import {
  assertGeometryMatchesPdir,
  parsePdirGeometryJson,
  PdirGeometryError,
} from '../src/figure/pdir/geometry.ts'

const FIGURE = 'fig-1'

function valid(): Record<string, unknown> {
  return {
    figureId: FIGURE,
    widthMm: 100,
    heightMm: 80,
    elements: [],
    anchors: [],
  }
}

function parse(value: unknown): ReturnType<typeof parsePdirGeometryJson> {
  return parsePdirGeometryJson(JSON.stringify(value))
}

function expectShape(mutator: (value: Record<string, unknown>) => void, pattern: RegExp): void {
  const value = valid()
  mutator(value)
  expect(() => parse(value)).toThrow(pattern)
}

function textElement(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'e1',
    owner: { kind: 'annotation', id: 'a1' },
    role: 'numeral',
    shape: { kind: 'text', origin: { xMm: 1, yMm: 2 }, text: '1' },
    appearance: { stylePointer: '#/text' },
    ...overrides,
  }
}

const TEXT_PRESENTATION = {
  fill: 'solid',
  lineStyle: 'none',
  textAnchor: 'middle',
  textDirection: 'vertical-up',
  visibility: 'visible',
}

const LINE_PRESENTATION = {
  fill: 'none',
  lineStyle: 'solid',
  visibility: 'visible',
}

function anchor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a1',
    viewId: 'v1',
    componentId: 'c1',
    point: { xMm: 1, yMm: 1 },
    visibility: 'visible',
    source: 'auto',
    ...overrides,
  }
}

function pdir(): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: 'case-1' as never,
      applicationType: 'invention',
      components: [{ id: 'c1' as never, name: '壳体', numeral: '1', kind: 'structure', evidence: [] }],
      relations: [{ id: 'r1' as never, source: 'c1' as never, target: 'c1' as never, kind: 'connects', direction: 'undirected', evidence: [] }],
      sources: [],
    },
    figures: [{
      id: FIGURE as never,
      number: 1,
      typeId: 'dot.raw',
      views: [
        { id: 'v1' as never, kind: 'primary', projection: 'first-angle', evidence: [] },
        { id: 'v2' as never, kind: 'detail', projection: 'first-angle', evidence: [] },
      ],
      components: ['c1' as never],
      relations: ['r1' as never],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [
        { id: 'a1' as never, groupId: 'g1' as never, kind: 'numeral', target: { kind: 'component', viewId: 'v1' as never, componentId: 'c1' as never }, text: '1', evidence: [] },
        { id: 'a2' as never, groupId: 'g2' as never, kind: 'text', target: { kind: 'figure', figureId: FIGURE as never }, text: 'A', evidence: [] },
        { id: 'a3' as never, groupId: 'g3' as never, kind: 'text', target: { kind: 'view', viewId: 'v1' as never }, text: 'B', evidence: [] },
        { id: 'a4' as never, groupId: 'g4' as never, kind: 'text', target: { kind: 'relation', viewId: 'v1' as never, relationId: 'r1' as never }, text: 'C', evidence: [] },
      ],
      constraints: [],
      issues: [],
    }],
  }
}

describe('PDIR-G shape validation', () => {
  it('accepts every supported shape and anchor', () => {
    const value = valid()
    value['elements'] = [
      textElement(),
      { id: 'e2', owner: { kind: 'figure', id: FIGURE }, role: 'outline', shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } }, appearance: { stylePointer: '#/l' } },
      { id: 'e3', owner: { kind: 'figure', id: FIGURE }, role: 'outline', hatchGroup: 0, shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 1, yMm: 0 }, { xMm: 1, yMm: 1 }], closed: true }, appearance: { stylePointer: '#/p' } },
      { id: 'e4', owner: { kind: 'figure', id: FIGURE }, role: 'symbol', shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 2 }, appearance: { stylePointer: '#/c' } },
      { id: 'e5', owner: { kind: 'figure', id: FIGURE }, role: 'decoration', shape: { kind: 'path', d: 'M 0 0 L 1 1' }, appearance: { stylePointer: '#/d' } },
      { id: 'e6', owner: { kind: 'figure', id: FIGURE }, role: 'decoration', shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' }, appearance: { stylePointer: '#/d' } },
    ]
    value['anchors'] = [anchor(), anchor({ id: 'a2', viewId: 'v2' })]
    const parsed = parse(value)
    expect(parsed.elements).toHaveLength(6)
    expect(parsed.elements[2]?.hatchGroup).toBe(0)
    expect(parsed.anchors).toHaveLength(2)
  })

  it('rejects malformed top-level fields', () => {
    expect(() => parsePdirGeometryJson('{')).toThrow(/JSON/)
    expect(() => parsePdirGeometryJson('[]')).toThrow(/JSON 对象/)
    expectShape((value) => { delete value['figureId'] }, /figureId/)
    expectShape((value) => { value['widthMm'] = 0 }, /widthMm/)
    expectShape((value) => { value['heightMm'] = '80' }, /heightMm/)
    expectShape((value) => { value['elements'] = {} }, /elements/)
    expectShape((value) => { value['anchors'] = {} }, /anchors/)
  })

  it('rejects invalid elements', () => {
    expectShape((value) => { value['elements'] = [1] }, /elements\[0\]/)
    expectShape((value) => { value['elements'] = [textElement({ id: '' })] }, /id/)
    expectShape((value) => { value['elements'] = [textElement({ owner: 1 })] }, /owner/)
    expectShape((value) => { value['elements'] = [textElement({ owner: { kind: 'x', id: 'a1' } })] }, /owner\.kind/)
    expectShape((value) => { value['elements'] = [textElement({ owner: { kind: 'annotation', id: '' } })] }, /owner\.id/)
    expectShape((value) => { value['elements'] = [textElement({ role: 'x' })] }, /role/)
    expectShape((value) => { value['elements'] = [textElement({ appearance: 1 })] }, /appearance/)
    expectShape((value) => { value['elements'] = [textElement({ appearance: { stylePointer: '' } })] }, /stylePointer/)
    expectShape((value) => { value['elements'] = [textElement({ viewId: '' })] }, /viewId/)
    expectShape((value) => { value['elements'] = [textElement({ hatchGroup: -1 })] }, /hatchGroup/)
    expectShape((value) => { value['elements'] = [textElement({ hatchGroup: 1.5 })] }, /hatchGroup/)
    expectShape((value) => { value['elements'] = [textElement({ hatchGroup: '0' })] }, /hatchGroup/)
  })

  it('rejects invalid shapes', () => {
    expectShape((value) => { value['elements'] = [{ ...textElement(), shape: 1 }] }, /shape/)
    expectShape((value) => { value['elements'] = [{ ...textElement(), shape: { kind: 'x' } }] }, /kind/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'line', from: { xMm: 0, yMm: 0 } } }]
    }, /shape\.to/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }], closed: true } }]
    }, /两个点/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'polyline', points: {}, closed: true } }]
    }, /points/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, 1], closed: true } }]
    }, /points\[1\]/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 1, yMm: 1 }] } }]
    }, /closed/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'circle', center: { xMm: 0, yMm: 0 }, radiusMm: 0 } }]
    }, /radiusMm/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'path', d: '' } }]
    }, /shape\.d/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'text', origin: { xMm: 0, yMm: 0 } } }]
    }, /shape\.text/)
    expectShape((value) => {
      value['elements'] = [{ ...textElement(), shape: { kind: 'raw', svg: '' } }]
    }, /shape\.svg/)
  })

  it('rejects duplicate element ids and duplicate anchor triples', () => {
    const element = textElement()
    expectShape((value) => { value['elements'] = [element, element] }, /重复/)
    expectShape((value) => { value['anchors'] = [anchor(), anchor()] }, /三元组重复/)
  })

  it('rejects invalid anchors', () => {
    expectShape((value) => { value['anchors'] = [1] }, /anchors\[0\]/)
    expectShape((value) => { value['anchors'] = [anchor({ id: '' })] }, /id/)
    expectShape((value) => { value['anchors'] = [anchor({ viewId: '' })] }, /viewId/)
    expectShape((value) => { value['anchors'] = [anchor({ componentId: '' })] }, /componentId/)
    expectShape((value) => { value['anchors'] = [anchor({ point: { xMm: 0 } })] }, /point\.yMm/)
    expectShape((value) => { value['anchors'] = [anchor({ visibility: 'x' })] }, /visibility/)
    expectShape((value) => { value['anchors'] = [anchor({ source: 'x' })] }, /source/)
  })
})

describe('PDIR-G version and presentation', () => {
  it('reads version 2 typed presentation attributes and raw visibility', () => {
    const value = {
      ...valid(),
      version: 2,
      elements: [
        textElement(TEXT_PRESENTATION),
        {
          id: 'e2',
          owner: { kind: 'figure', id: FIGURE },
          role: 'outline',
          shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
          appearance: { stylePointer: '#/l' },
          ...LINE_PRESENTATION,
          lineStyle: 'dash-dot',
        },
        {
          id: 'e3',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' },
          appearance: { stylePointer: '#/d' },
          visibility: 'visible',
        },
      ],
    }
    const parsed = parse(value)
    expect(parsed.version).toBe(2)
    expect(parsed.elements[0]).toMatchObject(TEXT_PRESENTATION)
    expect(parsed.elements[1]).toMatchObject({ ...LINE_PRESENTATION, lineStyle: 'dash-dot' })
    expect(parsed.elements[2]).toEqual({
      id: 'e3',
      owner: { kind: 'figure', id: FIGURE },
      role: 'decoration',
      shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' },
      appearance: { stylePointer: '#/d' },
      visibility: 'visible',
    })
  })

  it('keeps legacy geometry unversioned without fabricating presentation fields', () => {
    const parsed = parse({ ...valid(), elements: [textElement()] })
    expect(parsed.version).toBeUndefined()
    expect(parsed.elements[0]).not.toHaveProperty('fill')
    expect(parsed.elements[0]).not.toHaveProperty('lineStyle')
    expect(parsed.elements[0]).not.toHaveProperty('textAnchor')
    expect(parsed.elements[0]).not.toHaveProperty('textDirection')
    expect(parsed.elements[0]).not.toHaveProperty('visibility')
    const explicitV1 = parse({ ...valid(), version: 1, elements: [textElement(TEXT_PRESENTATION)] })
    expect(explicitV1.version).toBe(1)
    expect(explicitV1.elements[0]).toMatchObject(TEXT_PRESENTATION)
  })

  it('rejects unknown versions and incomplete v2 presentation', () => {
    for (const version of [0, 3, '2']) {
      expectShape((value) => { value['version'] = version }, /version 必须是 1 或 2/)
    }
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [textElement()]
    }, /必须声明 textAnchor 与 textDirection/)
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [{ ...textElement({ fill: 'none' }), textAnchor: 'start' }]
    }, /必须同时声明/)
    expectShape((value) => {
      value['elements'] = [{
        id: 'e2',
        owner: { kind: 'figure', id: FIGURE },
        role: 'outline',
        shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
        appearance: { stylePointer: '#/l' },
        textAnchor: 'start',
      }]
    }, /只有文字图元/)
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [{
        id: 'e2',
        owner: { kind: 'figure', id: FIGURE },
        role: 'outline',
        shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
        appearance: { stylePointer: '#/l' },
        fill: 'none',
        visibility: 'visible',
      }]
    }, /必须声明 fill 与 lineStyle/)
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [{
        id: 'e2',
        owner: { kind: 'figure', id: FIGURE },
        role: 'outline',
        shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
        appearance: { stylePointer: '#/l' },
        lineStyle: 'solid',
        visibility: 'visible',
      }]
    }, /必须声明 fill 与 lineStyle/)
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [{
        id: 'e2',
        owner: { kind: 'figure', id: FIGURE },
        role: 'outline',
        shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
        appearance: { stylePointer: '#/l' },
        ...LINE_PRESENTATION,
        visibility: undefined,
      }]
    }, /必须声明 visibility/)
    expectShape((value) => {
      value['version'] = 2
      value['elements'] = [textElement({ ...TEXT_PRESENTATION, fill: 'gray' })]
    }, /fill 必须是/)
    expectShape((value) => {
      value['elements'] = [textElement({ fill: 'none', lineStyle: 'solid', visibility: 'visible', textAnchor: 'start' })]
    }, /textAnchor 与 textDirection 必须同时声明/)
    expectShape((value) => {
      value['elements'] = [textElement({ ...TEXT_PRESENTATION, textDirection: 'down' })]
    }, /textDirection 必须是/)
  })
})

describe('PDIR-G references', () => {
  it('accepts owners and anchors registered in the figure', () => {
    const value = valid()
    value['elements'] = [
      textElement({ viewId: 'v1' }),
      { ...textElement({ id: 'e2', owner: { kind: 'component', id: 'c1' }, viewId: 'v1' }) },
      { ...textElement({ id: 'e3', owner: { kind: 'relation', id: 'r1' }, viewId: 'v1' }) },
      { ...textElement({ id: 'e4', owner: { kind: 'view', id: 'v1' }, viewId: 'v1' }) },
      { ...textElement({ id: 'e5', owner: { kind: 'figure', id: FIGURE } }) },
      { ...textElement({ id: 'e6', owner: { kind: 'annotation', id: 'a2' }, viewId: undefined }) },
      { ...textElement({ id: 'e7', owner: { kind: 'annotation', id: 'a3' }, viewId: 'v1' }) },
      { ...textElement({ id: 'e8', owner: { kind: 'annotation', id: 'a4' }, viewId: 'v1' }) },
      { ...textElement({ id: 'e9', owner: { kind: 'annotation', id: 'a1' }, viewId: 'v1' }) },
    ]
    value['anchors'] = [anchor()]
    expect(() => { assertGeometryMatchesPdir(parse(value), pdir(), FIGURE) }).not.toThrow()
  })

  it('rejects a different figure id and a missing figure', () => {
    expect(() => { assertGeometryMatchesPdir(parse(valid()), pdir(), 'other') })
      .toThrow(/figureId/)
    const noFigure: PdirSemantic = { ...pdir(), figures: [] }
    expect(() => { assertGeometryMatchesPdir(parse(valid()), noFigure, FIGURE) })
      .toThrow(/没有附图/)
  })

  it('rejects foreign or view-less element owners', () => {
    const cases: readonly Record<string, unknown>[] = [
      { ...textElement({ owner: { kind: 'component', id: 'missing' }, viewId: 'v1' }) },
      { ...textElement({ owner: { kind: 'relation', id: 'missing' }, viewId: 'v1' }) },
      { ...textElement({ owner: { kind: 'view', id: 'missing' }, viewId: 'missing' }) },
      { ...textElement({ owner: { kind: 'figure', id: 'other' } }) },
      { ...textElement({ owner: { kind: 'figure', id: FIGURE }, viewId: 'v1' }) },
      { ...textElement({ owner: { kind: 'component', id: 'c1' } }) },
      { ...textElement({ owner: { kind: 'component', id: 'c1' }, viewId: 'v9' }) },
      { ...textElement({ owner: { kind: 'view', id: 'v1' }, viewId: undefined }) },
      { ...textElement({ owner: { kind: 'view', id: 'v1' }, viewId: 'v9' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'missing' }, viewId: 'v1' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'a2' }, viewId: 'v1' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'a3' }, viewId: 'v9' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'a4' }, viewId: 'v9' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'a3' }, viewId: 'v2' }) },
      { ...textElement({ owner: { kind: 'annotation', id: 'a4' }, viewId: 'v2' }) },
    ]
    for (const element of cases) {
      const value = valid()
      value['elements'] = [element]
      expect(() => { assertGeometryMatchesPdir(parse(value), pdir(), FIGURE) })
        .toThrow(PdirGeometryError)
    }
  })

  it('rejects anchors outside the figure', () => {
    for (const value of [
      { ...valid(), anchors: [anchor({ viewId: 'v9' })] },
      { ...valid(), anchors: [anchor({ componentId: 'missing' })] },
    ]) {
      expect(() => { assertGeometryMatchesPdir(parse(value), pdir(), FIGURE) })
        .toThrow(/不在本图登记|不在图/)
    }
  })
})
