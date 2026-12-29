import { describe, expect, it } from 'vitest'
import type { AnchorId, AnnotationId, ComponentId, FigureId, PdirGeometry, ViewId } from '@deepseek-ai/dsh-patent-core'
import { boundsRegion, componentRegion, shapePoints } from '../src/figure-geometry.ts'

const COMPONENT = 'component-1' as ComponentId
const VIEW = 'view-1' as ViewId

function element(
  id: string,
  options: {
    readonly owner?: 'component' | 'annotation'
    readonly componentId?: ComponentId
    readonly role?: 'outline' | 'leader' | 'numeral'
    readonly viewId?: ViewId
    readonly shape?: PdirGeometry['elements'][number]['shape']
  } = {},
): PdirGeometry['elements'][number] {
  return {
    id,
    owner: options.owner === 'annotation'
      ? { kind: 'annotation', id: 'annotation-1' as AnnotationId }
      : { kind: 'component', id: options.componentId ?? COMPONENT },
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    role: options.role ?? 'outline',
    shape: options.shape ?? { kind: 'line', from: { xMm: 10, yMm: 20 }, to: { xMm: 30, yMm: 40 } },
    appearance: { stylePointer: '/style/0' },
  }
}

function geometry(overrides: Partial<PdirGeometry> = {}): PdirGeometry {
  return {
    figureId: 'figure-1' as FigureId,
    widthMm: 100,
    heightMm: 80,
    elements: [],
    anchors: [],
    ...overrides,
  }
}

describe('figure geometry helpers', () => {
  it('extracts points for every shape kind', () => {
    expect(shapePoints({ kind: 'line', from: { xMm: 1, yMm: 2 }, to: { xMm: 3, yMm: 4 } }))
      .toEqual([{ xMm: 1, yMm: 2 }, { xMm: 3, yMm: 4 }])
    expect(shapePoints({ kind: 'polyline', points: [{ xMm: 5, yMm: 6 }], closed: false }))
      .toEqual([{ xMm: 5, yMm: 6 }])
    expect(shapePoints({ kind: 'circle', center: { xMm: 10, yMm: 20 }, radiusMm: 2 }))
      .toEqual([{ xMm: 8, yMm: 18 }, { xMm: 12, yMm: 22 }])
    expect(shapePoints({ kind: 'text', origin: { xMm: 7, yMm: 8 }, text: '1' })).toEqual([{ xMm: 7, yMm: 8 }])
    expect(shapePoints({ kind: 'path', d: 'M0 0' })).toEqual([])
    expect(shapePoints({ kind: 'raw', svg: '<svg/>' })).toEqual([])
  })

  it('clamps and rounds bounds and rejects empty or non-finite points', () => {
    expect(boundsRegion([], 100, 80)).toBeUndefined()
    expect(boundsRegion([{ xMm: Number.NaN, yMm: 0 }], 100, 80)).toBeUndefined()
    expect(boundsRegion([{ xMm: -5, yMm: -5 }, { xMm: 200, yMm: 200 }], 100, 80)).toEqual({
      xMm: 0,
      yMm: 0,
      widthMm: 100,
      heightMm: 80,
    })
    expect(boundsRegion([{ xMm: 10, yMm: 10 }, { xMm: 11, yMm: 11 }], 100, 80)).toEqual({
      xMm: 8.5,
      yMm: 8.5,
      widthMm: 4,
      heightMm: 4,
    })
  })

  it('locates components with visible fallback, view filtering and anchors', () => {
    expect(componentRegion(geometry(), String(COMPONENT))).toBeUndefined()

    const leaderOnly = geometry({
      elements: [element('leader', { role: 'leader', shape: { kind: 'line', from: { xMm: 1, yMm: 2 }, to: { xMm: 3, yMm: 4 } } })],
    })
    expect(componentRegion(leaderOnly, String(COMPONENT))).toEqual({ xMm: 0, yMm: 0.5, widthMm: 4.5, heightMm: 5 })

    const visiblePreferred = geometry({
      elements: [
        element('leader', { role: 'leader', shape: { kind: 'text', origin: { xMm: 80, yMm: 70 }, text: '1' } }),
        element('outline', { shape: { kind: 'line', from: { xMm: 10, yMm: 10 }, to: { xMm: 20, yMm: 20 } } }),
        element('other-view', { componentId: 'component-2' as ComponentId, viewId: 'view-2' as ViewId, shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } } }),
        element('annotation', { owner: 'annotation', shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } } }),
      ],
      anchors: [{
        id: 'anchor-1' as AnchorId,
        viewId: VIEW,
        componentId: COMPONENT,
        point: { xMm: 25, yMm: 30 },
        visibility: 'visible',
        source: 'auto',
      }, {
        id: 'anchor-other-view' as AnchorId,
        viewId: 'view-2' as ViewId,
        componentId: 'component-2' as ComponentId,
        point: { xMm: 0, yMm: 0 },
        visibility: 'visible',
        source: 'auto',
      }],
    })
    expect(componentRegion(visiblePreferred, String(COMPONENT))).toEqual({
      xMm: 8.5,
      yMm: 8.5,
      widthMm: 18,
      heightMm: 23,
    })
    expect(componentRegion(visiblePreferred, String(COMPONENT), String(VIEW))).toEqual({
      xMm: 8.5,
      yMm: 8.5,
      widthMm: 18,
      heightMm: 23,
    })
    const viewOnly = geometry({ elements: [element('view-element', { viewId: VIEW })] })
    expect(componentRegion(viewOnly, String(COMPONENT), String(VIEW))).toBeDefined()
    expect(componentRegion(viewOnly, String(COMPONENT), 'missing-view')).toBeUndefined()
    expect(componentRegion(geometry({
      elements: [element('viewless', { role: 'outline' })],
      anchors: [{
        id: 'anchor-2' as AnchorId,
        viewId: VIEW,
        componentId: COMPONENT,
        point: { xMm: 1, yMm: 1 },
        visibility: 'visible',
        source: 'auto',
      }],
    }), String(COMPONENT), String(VIEW))).toBeDefined()
  })
})
