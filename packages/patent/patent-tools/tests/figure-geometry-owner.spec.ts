import { describe, expect, it } from 'vitest'
import { GeometryOwnerError, svgIdentityForGeometry } from '../src/figure/geometry-owner.ts'
import type { OwnedGeometry } from '../src/figure/geometry-owner.ts'
import type { Annotation, AnnotationGroupId, AnnotationId, ComponentId, FigureId, RelationId, ViewId } from '../src/figure/pdir.ts'
import { svgIdentityAttributes, withSvgIdentity } from '../src/figure/svg-identity.ts'
import type { SvgIdentity } from '../src/figure/svg-identity.ts'

const component = (id: string, viewId?: string): OwnedGeometry => ({
  owner: { kind: 'component', id: id as ComponentId },
  ...(viewId === undefined ? {} : { viewId: viewId as ViewId }),
})

const relation = (id: string): OwnedGeometry => ({
  owner: { kind: 'relation', id: id as RelationId },
  viewId: 'front' as ViewId,
})

const view = (id: string, viewId?: string): OwnedGeometry => ({
  owner: { kind: 'view', id: id as ViewId },
  ...(viewId === undefined ? {} : { viewId: viewId as ViewId }),
})

const figure = (id: string): OwnedGeometry => ({
  owner: { kind: 'figure', id: id as FigureId },
})

const annotationOwner = (id: string, viewId?: string): OwnedGeometry => ({
  owner: { kind: 'annotation', id: id as AnnotationId },
  ...(viewId === undefined ? {} : { viewId: viewId as ViewId }),
})

const annotation = (id: string, groupId: string): Annotation => ({
  id: id as AnnotationId,
  groupId: groupId as AnnotationGroupId,
  kind: 'numeral',
  target: { kind: 'view', viewId: 'front' as ViewId },
  evidence: [],
})

const countGroups = (text: string): number => text.match(/<g\b/g)?.length ?? 0

describe('svgIdentityForGeometry：五类 owner', () => {
  it('部件、关系与附图直接取 owner id，视图按几何字段写入', () => {
    expect(svgIdentityAttributes(svgIdentityForGeometry(component('housing', 'front'), [])))
      .toBe(' data-dsh-entity="housing" data-dsh-view="front"')
    expect(svgIdentityAttributes(svgIdentityForGeometry(relation('connects-a-b'), [])))
      .toBe(' data-dsh-entity="connects-a-b" data-dsh-view="front"')
    expect(svgIdentityAttributes(svgIdentityForGeometry(figure('fig-1'), [])))
      .toBe(' data-dsh-entity="fig-1"')
  })

  it('视图 owner 未声明几何视图时补 owner id', () => {
    expect(svgIdentityAttributes(svgIdentityForGeometry(view('front'), [])))
      .toBe(' data-dsh-entity="front" data-dsh-view="front"')
    expect(svgIdentityAttributes(svgIdentityForGeometry(view('front', 'front'), [])))
      .toBe(' data-dsh-entity="front" data-dsh-view="front"')
  })

  it('视图 owner 声明了另一个视图时失败', () => {
    try {
      svgIdentityForGeometry(view('front', 'detail-a'), [])
      expect.unreachable('应当拒绝视图不一致')
    } catch (error) {
      expect(error).toMatchObject({ name: 'GeometryOwnerError', code: 'view_mismatch' })
      expect(error).toBeInstanceOf(GeometryOwnerError)
    }
  })

  it('标注 owner 只从 PDIR-S 标注派生组 id', () => {
    const identity = svgIdentityForGeometry(annotationOwner('label-1', 'front'), [annotation('label-1', 'group-1')])
    expect(identity).toEqual({ kind: 'annotation', id: 'label-1', groupId: 'group-1', viewId: 'front' })
    expect(svgIdentityAttributes(identity)).toBe(
      ' data-dsh-entity="label-1" data-dsh-view="front" data-dsh-annotation="label-1" data-annotation-id="group-1"',
    )
  })

  it('标注缺失时失败，不用 owner id 顶替', () => {
    try {
      svgIdentityForGeometry(annotationOwner('label-1'), [])
      expect.unreachable('应当拒绝缺失标注')
    } catch (error) {
      expect(error).toMatchObject({ name: 'GeometryOwnerError', code: 'annotation_missing' })
      expect(error).toBeInstanceOf(GeometryOwnerError)
    }
  })

  it('非 annotation owner 不产生标注两项', () => {
    for (const owned of [component('a', 'front'), relation('r'), view('front'), figure('fig-1')]) {
      expect(svgIdentityAttributes(svgIdentityForGeometry(owned, [annotation('a', 'g')])))
        .not.toMatch(/data-dsh-annotation|data-annotation-id/)
    }
  })
})

describe('withSvgIdentity：五类身份不新增包装', () => {
  it('每个 owner 都写在既有单元素上，<g> 计数不变', () => {
    const identities: SvgIdentity[] = [
      svgIdentityForGeometry(component('a', 'front'), []),
      svgIdentityForGeometry(relation('r'), []),
      svgIdentityForGeometry(view('front'), []),
      svgIdentityForGeometry(figure('fig-1'), []),
      svgIdentityForGeometry(annotationOwner('label-1'), [annotation('label-1', 'group-1')]),
    ]
    for (const identity of identities) {
      const line = '<line x1="1" y1="2" x2="3" y2="4"/>'
      const tagged = withSvgIdentity(line, identity)
      expect(tagged).toContain(`data-dsh-entity="${identity.id}"`)
      expect(countGroups(tagged)).toBe(0)
      expect(tagged.match(/^<line\b/)).not.toBeNull()
    }
  })
})
