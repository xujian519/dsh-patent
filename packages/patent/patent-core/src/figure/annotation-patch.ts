/**
 * 标注桥的纯类型契约：外部标注器的受限补丁与说明书联动建议。
 *
 * `AnnotationPatch` 只能移动标号、改部件名称、删除标号与改视图名；新增附图、
 * 增删零件或改部件归属必须回到规划与语义审批。补丁绑定完整 artifact 引用与
 * `artifactDigest`，任一变化都会使旧补丁失效。`SpecLinkFinding` 只描述说明书
 * 未同步的位置，不携带改写正文的操作。
 * @module @deepseek-ai/dsh-patent-core/figure/annotation-patch
 */

import type {
  AnnotationGroupId,
  AnnotationId,
  ComponentId,
  FigureId,
  Point,
  ViewId,
} from './pdir.ts'

/** 外部标注坐标的空间定义：SVG 视口、画布与屏幕变换。 */
export type AnnotationSpace = {
  /** SVG 根元素 `viewBox` 的原点与尺寸（用户单位）。 */
  readonly viewBox: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  /** 根元素声明的画布宽（毫米）。 */
  readonly widthMm: number
  /** 根元素声明的画布高（毫米）。 */
  readonly heightMm: number
  /** 标注器暴露的 surface 像素尺寸。 */
  readonly surfacePx: {
    readonly width: number
    readonly height: number
  }
  /** 表面缩放（1 表示按 `meet` 适配；只允许正数）。 */
  readonly zoom?: number
  /** 旋转前 viewBox 内容原点在 surface 的像素偏移；缺省按 surface 居中。 */
  readonly panPx?: { readonly x: number; readonly y: number }
  /** 表面旋转（度，顺时针）；缺省 0，只接受 90 的整数倍。 */
  readonly rotationDeg?: number
}

/** 一条未解析的标注提示；补丁必须携带该数组，即使为空。 */
export type UnresolvedAnnotation = {
  /** 标注器内的标记 id 或外部对象 id。 */
  readonly markId: string
  /** 未解析原因；用于让人补充目标部件或锚点。 */
  readonly reason: 'anchor-unresolved' | 'target-ambiguous' | 'geometry-missing' | 'group-missing'
}

/** 移动标号的落点；`viewId` 必须与标注当前目标视图一致。 */
export type AnnotationMoveTarget = {
  readonly viewId: ViewId
  /** 目标部件上的可见锚点；给出时按该锚点重算引线。 */
  readonly anchorId?: string
  /** 无法解出锚点时的毫米位置提示；不承诺几何稳定。 */
  readonly positionHintMm?: Point
}

/** 四类允许的补丁操作。 */
export type AnnotationPatchOp =
  | {
    readonly op: 'move-annotation'
    readonly annotationId: AnnotationId
    readonly to: AnnotationMoveTarget
  }
  | {
    readonly op: 'relabel'
    readonly componentId: ComponentId
    readonly name: string
  }
  | {
    readonly op: 'remove-numeral'
    readonly groupId: AnnotationGroupId
  }
  | {
    readonly op: 'set-view-name'
    readonly viewId: ViewId
    readonly name: string
  }

/** 标注补丁；`unresolved` 必填，用来区分「没有未解析项」与「标注器没有报告」。 */
export type AnnotationPatch = {
  readonly version: 1
  /** 内容寻址 artifact 引用；与 `artifactDigest` 一起绑定被修改的不可变版本。 */
  readonly artifactRef: string
  /** 被修改 artifact 的摘要；图或文档任一变化都会使补丁失效。 */
  readonly artifactDigest: string
  readonly ops: readonly AnnotationPatchOp[]
  readonly unresolved: readonly UnresolvedAnnotation[]
}

/** 说明书联动发现；只建议，不包含正文改写。 */
export type SpecLinkFinding = {
  readonly kind:
    | 'numeral-missing-in-spec'
    | 'numeral-missing-in-figure'
    | 'numeral-duplicate-in-figure'
    | 'name-mismatch'
    | 'figure-ref-mismatch'
    | 'caption-purpose-mismatch'
  /** 可定位的图号、标号、名称或段落。 */
  readonly locator: {
    readonly figureNumber?: number
    readonly figureId?: FigureId
    readonly numeral?: string
    readonly name?: string
    /** `章节#段落序号`（例如「具体实施方式#3」）。 */
    readonly paragraph?: string
  }
  /** 给代理师的修改建议；不直接落笔。 */
  readonly suggestion: string
  readonly severity: 'blocking' | 'advisory'
}
