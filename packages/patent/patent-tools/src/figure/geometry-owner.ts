/**
 * 从 PDIR-G 的 `Geometry.owner` 派生 SVG 关联标识。
 *
 * owner 是唯一身份来源：`data-dsh-entity` 取 `owner.id`；视图内图元写
 * `data-dsh-view`；只有 annotation owner 能派生标注两项，`data-annotation-id`
 * 取该标注在 PDIR-S 中的 `Annotation.groupId`。标注缺失时 fail loud，不用 owner id
 * 顶替组 id。
 * @module @deepseek-ai/dsh-patent-tools/figure/geometry-owner
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Annotation, Geometry } from './pdir.ts'
import type { SvgIdentity } from './svg-identity.ts'

/** 标识派生失败的类别。 */
export type GeometryOwnerErrorCode = 'annotation_missing' | 'view_mismatch'

/** 标识派生失败：owner 与 PDIR-S 或所在视图不一致。 */
export class GeometryOwnerError extends Error {
  /** 失败类别。 */
  readonly code: GeometryOwnerErrorCode

  constructor(code: GeometryOwnerErrorCode, message: string) {
    super(message)
    this.name = 'GeometryOwnerError'
    this.code = code
  }
}

/** 派生所需的最小几何字段。 */
export type OwnedGeometry = Pick<Geometry, 'owner' | 'viewId'>

/**
 * 派生一个图元的 SVG 关联标识。
 *
 * annotation owner 必须能在图中找到同 id 的 `Annotation`；视图 owner 的图元若
 * 声明了 `viewId`，必须与 owner id 相同。其它 owner 原样使用 id 与可选视图。
 * @param geometry - 带 owner 的图元；图级图元省略 `viewId`。
 * @param annotations - 该图的 PDIR-S 标注集合。
 * @returns 可直接交给 {@link withSvgIdentity} 的身份。
 * @throws GeometryOwnerError 标注缺失或视图 owner 与图元视图不一致时。
 */
export function svgIdentityForGeometry(
  geometry: OwnedGeometry,
  annotations: readonly Annotation[],
): SvgIdentity {
  const owner = geometry.owner
  switch (owner.kind) {
    case 'annotation': {
      const annotation = annotations.find(item => item.id === owner.id)
      if (annotation === undefined) {
        throw new GeometryOwnerError(
          'annotation_missing',
          `标注 owner ${owner.id} 在 PDIR-S 中没有对应标注`,
        )
      }
      return {
        kind: 'annotation',
        id: owner.id,
        groupId: annotation.groupId,
        ...(geometry.viewId === undefined ? {} : { viewId: geometry.viewId }),
      }
    }
    case 'view':
      if (geometry.viewId !== undefined && geometry.viewId !== owner.id) {
        throw new GeometryOwnerError(
          'view_mismatch',
          `视图 owner ${owner.id} 的图元声明了另一个视图 ${geometry.viewId}`,
        )
      }
      return { kind: 'view', id: owner.id, viewId: owner.id }
    case 'component':
    case 'relation':
    case 'figure':
      return {
        kind: owner.kind,
        id: owner.id,
        ...(geometry.viewId === undefined ? {} : { viewId: geometry.viewId }),
      }
    /* v8 ignore start -- GeometryOwner is closed; the compiler rejects a new kind before this branch runs. */
    default:
      return assertNever(owner, 'geometry owner')
    /* v8 ignore stop */
  }
}
