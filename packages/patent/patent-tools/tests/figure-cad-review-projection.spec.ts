import { describe, expect, it } from 'vitest'
import type {
  AnchorId,
  ComponentId,
  Geometry,
  PdirGeometry,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { projectCadReviewThreads } from '../src/figure/cad-review-projection.ts'

const VIEW_A = 'view:A' as ViewId
const VIEW_B = 'view:B' as ViewId

const element: Geometry = {
  id: 'element-c',
  owner: { kind: 'component', id: 'cmp-c' as ComponentId },
  viewId: VIEW_A,
  role: 'outline',
  shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 2 },
  appearance: { stylePointer: 'outline' },
}

const geometry: PdirGeometry = {
  version: 2,
  figureId: 'fig-1' as never,
  widthMm: 100,
  heightMm: 80,
  elements: [element],
  anchors: [
    {
      id: 'anchor:a' as AnchorId,
      viewId: VIEW_A,
      componentId: 'cmp-a' as ComponentId,
      point: { xMm: 10, yMm: 20 },
      visibility: 'visible',
      source: 'explicit',
    },
    {
      id: 'anchor:b' as AnchorId,
      viewId: VIEW_B,
      componentId: 'cmp-a' as ComponentId,
      point: { xMm: 15, yMm: 25 },
      visibility: 'occluded',
      source: 'explicit',
    },
    {
      id: 'anchor:other' as AnchorId,
      viewId: VIEW_A,
      componentId: 'cmp-other' as ComponentId,
      point: { xMm: 90, yMm: 70 },
      visibility: 'visible',
      source: 'explicit',
    },
  ],
}

describe('CAD review projection', () => {
  it('reports the same opinion independently per view using only its own component anchors', () => {
    const result = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{ threadId: 'thread-a', componentId: 'cmp-a', ruleId: 'feature-center' }],
      views: [
        { viewId: VIEW_A, viewName: 'front', offsetXMm: 0, offsetYMm: 0 },
        { viewId: VIEW_B, viewName: 'right', offsetXMm: 40, offsetYMm: 0 },
      ],
    })
    expect(result[0]?.views).toEqual([
      expect.objectContaining({ viewId: VIEW_A, pointSharedMm: { xMm: 10, yMm: 20 }, visibility: 'visible' }),
      expect.objectContaining({ viewId: VIEW_B, pointSharedMm: { xMm: 15, yMm: 25 }, visibility: 'occluded' }),
    ])
  })

  it('uses not_assessed when the component exists but has no anchor or visibility evidence', () => {
    const result = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{ threadId: 'thread-c', componentId: 'cmp-c', ruleId: 'feature-center' }],
      views: [{ viewId: VIEW_A, viewName: 'front' }],
    })
    expect(result[0]).toMatchObject({
      unlocatedReason: 'component-anchor-missing',
      views: [expect.objectContaining({ viewId: VIEW_A, visibility: 'not_assessed', coordinateSpace: 'unlocalized' })],
    })
  })

  it('never borrows another component anchor when the requested component is absent', () => {
    const result = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{ threadId: 'thread-missing', componentId: 'cmp-missing', ruleId: 'feature-center' }],
      views: [{ viewId: VIEW_A, viewName: 'front' }],
    })
    expect(result[0]).toMatchObject({ views: [], unlocatedReason: 'component-not-in-pdir' })
  })

  it('does not choose another rule anchor when one component has multiple anchors in a view', () => {
    const multiAnchorGeometry: PdirGeometry = {
      ...geometry,
      anchors: [
        {
          id: 'anchor:a0' as AnchorId,
          viewId: VIEW_A,
          componentId: 'cmp-a' as ComponentId,
          point: { xMm: 10, yMm: 20 },
          visibility: 'occluded',
          source: 'explicit',
        },
        {
          id: 'anchor:a1' as AnchorId,
          viewId: VIEW_A,
          componentId: 'cmp-a' as ComponentId,
          point: { xMm: 30, yMm: 40 },
          visibility: 'visible',
          source: 'explicit',
        },
      ],
    }
    const ambiguous = projectCadReviewThreads({
      pdir: multiAnchorGeometry,
      opinions: [{ threadId: 'thread-a', componentId: 'cmp-a', ruleId: 'rule-a' }],
    })
    expect(ambiguous[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      visibility: 'not_assessed',
      coordinateSpace: 'unlocalized',
      canvasConversion: 'unavailable',
    })
    expect(ambiguous[0]?.views[0]?.pointSharedMm).toBeUndefined()
    expect(ambiguous[0]?.views[0]?.reason).toContain('多个锚点')

    const exact = projectCadReviewThreads({
      pdir: multiAnchorGeometry,
      opinions: [{ threadId: 'thread-a', componentId: 'cmp-a', ruleId: 'rule-a' }],
      visibility: [{
        threadId: 'thread-a',
        componentId: 'cmp-a',
        ruleId: 'rule-a',
        viewId: VIEW_A,
        visibility: 'occluded',
        anchorId: 'anchor:a0',
      }],
    })
    expect(exact[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      pointSharedMm: { xMm: 10, yMm: 20 },
      visibility: 'occluded',
      coordinateSpace: 'pdir-shared-mm',
      canvasConversion: 'not-required',
    })
  })

  it('applies caller ray evidence only to the exact thread/component/rule/view and converts hinted view mm with offsets', () => {
    const result = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{
        threadId: 'thread-c',
        componentId: 'cmp-c',
        ruleId: 'feature-center',
        locationHint: { view: 'front', pointMm: [7, 8] },
      }],
      views: [{ viewId: VIEW_A, viewName: 'front', offsetXMm: 100, offsetYMm: 50 }],
      visibility: [{
        threadId: 'thread-c', componentId: 'cmp-c', ruleId: 'feature-center', viewId: VIEW_A, visibility: 'occluded',
      }],
    })
    expect(result[0]?.views[0]).toMatchObject({
      pointSharedMm: { xMm: 107, yMm: 58 },
      visibility: 'occluded',
      coordinateSpace: 'pdir-shared-mm',
      canvasConversion: 'view-offset-applied',
    })
  })
})
