/**
 * PDIR-S／PDIR-G 的纯类型契约。
 *
 * PDIR-S 是无坐标的案件级语义：组件与关系在案件内只出现一次，图通过 branded id
 * 引用它们。PDIR-G 是全毫米、逐图元带 owner 的坐标层，Solver 是唯一坐标写入者。
 * 本模块只声明数据字段，不做校验、不含运行时行为；JSON 边界校验与编译/投影由
 * `patent-tools` 的图型插件实现。
 * @module @deepseek-ai/dsh-patent-core/figure/pdir
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** 案件标识；来自案卷持久元数据，不由单图摘要派生。 */
export type CaseId = Branded<'CaseId'>

/** 案件级组件标识；同一部件跨图引用同一个 id。 */
export type ComponentId = Branded<'ComponentId'>

/** 案件级关系标识。 */
export type RelationId = Branded<'RelationId'>

/** 视图标识。 */
export type ViewId = Branded<'ViewId'>

/** 附图标识。 */
export type FigureId = Branded<'FigureId'>

/** 标号、引线或辅助文字对象的标识；同一 groupId 内仍逐对象唯一。 */
export type AnnotationId = Branded<'AnnotationId'>

/** 同一标号、引线与其辅助文字共享的组标识。 */
export type AnnotationGroupId = Branded<'AnnotationGroupId'>

/** 逐视图、逐部件的几何锚点标识。 */
export type AnchorId = Branded<'AnchorId'>

/** 申请类型；外观设计不在本期 PDIR 范围内。 */
export type ApplicationType = 'invention' | 'utility_model'

/** 单图内容类别：结构、效果/性能、流程、示意、外观或未知。 */
export type FigureContentKind =
  | 'structure'
  | 'circuit'
  | 'effect'
  | 'process'
  | 'schematic'
  | 'appearance'
  | 'unknown'

/**
 * 单图来源类别。
 *
 * `raster-container` 只表示位图容器（PNG/JPEG 文件或 SVG 内嵌 `<image>`），
 * 不表示照片内容；照片须由 `photo` 明确标识或经确认的例外给出。
 */
export type FigureSourceKind =
  | 'cad-model'
  | 'vector'
  | 'line-art'
  | 'raster-container'
  | 'photo'
  | 'unknown'

/** 单图的内容、来源与用途标识；每幅图一条，供规划、PDIR、验收与预检共用。 */
export type FigureContentIdentity = {
  /** 图型与证据支持的内容类别。 */
  readonly content: FigureContentKind
  /** 图面来源；位图容器不等同照片。 */
  readonly source: FigureSourceKind
  /** 表达目的；与附图说明或规划用途一致。 */
  readonly purpose: string
  /** 照片例外经人工确认时为 true；依据写入 `basis` 或审批记录。 */
  readonly photoExceptionConfirmed?: boolean
}

/** 注册表图型 id（如 `mechanical.section`）；旧工具名只作为注册表别名接受。 */
export type DrawingTypeId = string

/** 组件之间的 12 种权威关系词汇。 */
export type RelationKind =
  | 'contains'
  | 'supports'
  | 'connects'
  | 'drives'
  | 'slides'
  | 'rotates'
  | 'coaxial'
  | 'adjacent'
  | 'data_flow'
  | 'control_flow'
  | 'electrical'
  | 'message'

/** `SourceContentRef.mediaType` 已发布的取值。 */
export const SOURCE_MEDIA_TYPES = [
  'application/json',
  'text/plain',
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/webp',
  'model/step',
  'model/iges',
  'application/octet-stream',
] as const

/** 可重读来源内容的媒体类型。 */
export type SourceMediaType = (typeof SOURCE_MEDIA_TYPES)[number]

/**
 * 可重读的来源内容引用。
 *
 * 读取方必须按 `sha256` 重新计算完整摘要；只有摘要而没有可读内容时，来源完整性
 * 只能记为 `not_assessed`。
 */
export type SourceContentRef = {
  /** 内容寻址引用（artifact ref 或等价的可定位引用）。 */
  readonly ref: string
  /** 完整 SHA-256（64 位十六进制）。 */
  readonly sha256: string
  /** 内容媒体类型。 */
  readonly mediaType: SourceMediaType
}

/** 证据的公共字段：原文、文档摘要与可重读来源。 */
export type EvidenceBase = {
  /** 支撑该对象的原文片段或模型对象名称。 */
  readonly quote: string
  /** 来源文档的完整 SHA-256。 */
  readonly documentDigest: string
  /** 供成文阶段复核 quote、段落与摘要的可重读内容。 */
  readonly sourceContent: SourceContentRef
}

/**
 * 一条逐对象证据。
 *
 * 文本来源必须能通过 `sourceContent` 重读原文；`drawing` 只指既有参考图，不得
 * 引用本次正在生成的图；`cad-model` 只用于用户提供的几何文件；`user-confirmed`
 * 必须绑定可信的确认 receipt。
 */
export type EvidenceRef =
  | (EvidenceBase & {
    readonly source: 'specification' | 'claims' | 'abstract'
    /** 段落编号或等价定位（如 `[0012]`）。 */
    readonly paragraph: string
  })
  | (EvidenceBase & {
    readonly source: 'drawing' | 'cad-model'
    /** 可重定位的图元或模型对象路径。 */
    readonly locator: string
  })
  | (EvidenceBase & {
    readonly source: 'user-confirmed'
    /** 确认人。 */
    readonly confirmedBy: string
    /** 确认时间（ISO 8601）。 */
    readonly confirmedAt: string
    /** 确认所依据的内容或理由。 */
    readonly basis: string
    /** 绑定 `caseId + evidenceDigest` 的可信确认 receipt 引用。 */
    readonly confirmationReceiptRef: string
  })

/** 案件级组件；同一部件在全部附图中复用本对象与编号。 */
export type Component = {
  readonly id: ComponentId
  readonly name: string
  /** 附图标记；同一部件全局唯一。 */
  readonly numeral?: string
  readonly kind: 'structure' | 'moving' | 'power' | 'control' | 'material'
  /** 上层组件；仅用于表达组成层级。 */
  readonly parent?: ComponentId
  /** 逐条依据；PDIR 通路为空时产生 `unsupported`。 */
  readonly evidence: readonly EvidenceRef[]
}

/** 案件级关系；端点只能引用案件级组件。 */
export type Relation = {
  readonly id: RelationId
  readonly source: ComponentId
  readonly target: ComponentId
  readonly kind: RelationKind
  readonly direction: 'directed' | 'undirected'
  readonly label?: string
  readonly evidence: readonly EvidenceRef[]
}

/** 一张视图的语义描述；坐标由 Solver 产出，不在这里保存。 */
export type DrawingView = {
  readonly id: ViewId
  readonly kind: 'primary' | 'section' | 'detail' | 'auxiliary' | 'state'
  readonly name?: string
  /** 视图名称与表达目的的依据；PDIR 通路为空时产生 `unsupported`。 */
  readonly evidence: readonly EvidenceRef[]
  /** 投影法；本期只支持第一角投影。 */
  readonly projection: 'first-angle'
  /** 局部放大或剖视所依附的基视图。 */
  readonly baseView?: ViewId
  readonly scale?: number
  /** 外部几何或既有矢量内容的不可变引用；不得用路径字符串猜测内容。 */
  readonly sourceContent?: SourceContentRef
}

/** 标注可指向的对象；部件锚点由视图、部件与锚点 id 三元组定位。 */
export type AnnotationTarget =
  | { readonly kind: 'component'; readonly viewId: ViewId; readonly componentId: ComponentId; readonly anchorId?: AnchorId }
  | { readonly kind: 'relation'; readonly viewId: ViewId; readonly relationId: RelationId }
  | { readonly kind: 'view'; readonly viewId: ViewId }
  | { readonly kind: 'figure'; readonly figureId: FigureId }

/** 标号、引线或辅助文字；同一组共享 `groupId`。 */
export type Annotation = {
  readonly id: AnnotationId
  readonly groupId: AnnotationGroupId
  readonly kind: 'numeral' | 'text' | 'leader' | 'view-name' | 'caption'
  readonly target: AnnotationTarget
  readonly text?: string
  /** 文本、标号目标与辅助说明的依据；引线复用同组标号的那一项。 */
  readonly evidence: readonly EvidenceRef[]
  /**
   * 文字图元原点落点（画布毫米），Solver 重建布局时优先于载荷里的旧坐标。
   *
   * 只有标注补丁会写这个值；未移动的标注不携带它。它与 PDIR-G 的
   * `Shape.text.origin` 同义，不是文字框的左基线或视觉中心；提供方按该原点
   * 平移对应标注的图元。
   */
  readonly anchorHintMm?: Point
}

/**
 * 逐图型语义载荷的合并扩展点。
 *
 * 图型插件通过 declaration merging 登记自己的版本化载荷；禁止 `unknown`、任意
 * JSON 或未版本化扩展字段。未注册的图型不会得到默认载荷，注册表必须在解析处
 * fail loud（见 {@link FigureTypePayloadFor}）。
 */
export interface FigureTypePayloadMap {
  /** 原始 DOT：带摘要的 opaque 载荷，只允许旧通路投影。 */
  'dot.raw': { readonly version: 1; readonly dot: string }
  /** 内置模板：带摘要的 opaque 载荷，只允许旧通路投影。 */
  'template.generic': { readonly version: 1; readonly template: string; readonly sourceContent?: SourceContentRef }
}

/** 已注册图型的载荷联合。 */
export type FigureTypePayload = FigureTypePayloadMap[keyof FigureTypePayloadMap]

/**
 * 指定图型的载荷类型。
 *
 * 未注册的图型解析为 `never`：消费端必须在注册表边界失败，不能退化成任意 JSON。
 */
export type FigureTypePayloadFor<T extends DrawingTypeId> = T extends keyof FigureTypePayloadMap
  ? FigureTypePayloadMap[T]
  : never

/** 案件级 PDIR-S 文档；图只引用这里定义的组件与关系。 */
export type PdirDocument = {
  readonly version: 1
  readonly caseId: CaseId
  readonly applicationType: ApplicationType
  readonly components: readonly Component[]
  readonly relations: readonly Relation[]
  readonly sources: readonly SourceContentRef[]
  /** PDIR 通路出图前必须完成；digest 对排除本字段后的 canonical PDIR 计算。 */
  readonly semanticConfirmation?: {
    readonly status: 'approved'
    readonly semanticDigest: string
    readonly approvalReceiptRef: string
  }
}

/** 单张附图的 PDIR-S 节点。 */
export type PdirFigure = {
  readonly id: FigureId
  readonly number: number
  readonly typeId: DrawingTypeId
  readonly views: readonly DrawingView[]
  /** 本图只引用这些案件级组件；期望清单与同图关系检查以此集合为边界。 */
  readonly components: readonly ComponentId[]
  /** 本图只引用这些案件级关系。 */
  readonly relations: readonly RelationId[]
  /** 无损保存该图型全部语义输入；坐标提示不是权威几何。 */
  readonly payload: FigureTypePayload
  /** 内容、来源与用途标识；旧制品缺省时由类型与证据推导。 */
  readonly content?: FigureContentIdentity
  readonly annotations: readonly Annotation[]
  readonly constraints: readonly Constraint[]
  readonly issues: readonly PdirIssue[]
}

/** PDIR-S 的根对象：一份案件文档加全部附图。 */
export type PdirSemantic = {
  readonly document: PdirDocument
  readonly figures: readonly PdirFigure[]
}

/** 图面毫米坐标；Solver 是唯一写入者。 */
export type Point = { readonly xMm: number; readonly yMm: number }

/** PDIR-G 版本；`2` 携带类型化呈现属性，缺省或 `1` 是未携带呈现属性的历史版本。 */
export type PdirGeometryVersion = 1 | 2

/** 图元填充：`solid` 为黑色实心，`none` 为空心。 */
export type GeometryFill = 'solid' | 'none'

/** 闭合路径的填充规则；剖视涂黑用 even-odd 排除孔洞。 */
export type GeometryFillRule = 'evenodd'

/** 图元线型：实线、虚线、点线、点划线或不描边。 */
export type GeometryLineStyle = 'solid' | 'dashed' | 'dotted' | 'dash-dot' | 'none'

/** 文字水平锚点；与 SVG `text-anchor` 同义。 */
export type GeometryTextAnchor = 'start' | 'middle' | 'end'

/** 文字方向：水平自左向右，或绕原点逆时针旋转 90° 自下而上。 */
export type GeometryTextDirection = 'horizontal' | 'vertical-up'

/** 图元可见性：隐藏图元不绘制，也不参与遮挡判定。 */
export type GeometryVisibility = 'visible' | 'hidden'

/** 一个几何图元的形状；不含描边、字号等体例值。 */
export type Shape =
  | { readonly kind: 'line'; readonly from: Point; readonly to: Point }
  | { readonly kind: 'polyline'; readonly points: readonly Point[]; readonly closed: boolean }
  | { readonly kind: 'circle'; readonly center: Point; readonly radiusMm: number }
  | { readonly kind: 'path'; readonly d: string }
  | { readonly kind: 'text'; readonly origin: Point; readonly text: string }
  /**
   * 不透明 SVG 片段，已按毫米排版：外观设计用调用方提供的视图矢量，
   * Solver 只负责落版，不再把它拆成可重算图元。
   */
  | { readonly kind: 'raw'; readonly svg: string }

/** 指向 `ResolvedStyle` 的 JSON Pointer；渲染前解析，不携带第二份体例数值。 */
export type AppearanceRef = { readonly stylePointer: string }

/** 声明式约束；只检查，不参与求解。 */
export type Constraint = {
  readonly id: string
  readonly kind: 'coincident' | 'parallel' | 'perpendicular' | 'aligned' | 'equal-spacing'
  readonly subjects: readonly ComponentId[]
  readonly enforcement: 'check-only'
}

/** PDIR 编译或规划阶段发现的未支持与未量测事项。 */
export type PdirIssue = {
  readonly code: 'unsupported' | 'missing-capability' | 'invalid-input' | 'not-assessed'
  readonly message: string
  readonly severity: 'blocking' | 'advisory'
  readonly figureId?: FigureId
  readonly componentId?: ComponentId
  readonly relationId?: RelationId
}

/** 可序列化透传图元的渲染适配器白名单。 */
export type RendererAdapterId = 'svg-emitter' | 'graphviz' | 'freecad-techdraw'

/** 图元的归属判别联合；不要求所有图元都属于某个部件。 */
export type GeometryOwner =
  | { readonly kind: 'component'; readonly id: ComponentId }
  | { readonly kind: 'relation'; readonly id: RelationId }
  | { readonly kind: 'view'; readonly id: ViewId }
  | { readonly kind: 'figure'; readonly id: FigureId }
  | { readonly kind: 'annotation'; readonly id: AnnotationId }

/** 逐视图的几何锚点；可见性由渲染器核对并以本字段回传。 */
export type GeometryAnchor = {
  readonly id: AnchorId
  readonly viewId: ViewId
  readonly componentId: ComponentId
  readonly point: Point
  readonly visibility: 'visible' | 'occluded' | 'not_assessed'
  readonly source: 'auto' | 'explicit'
}

/** 一张附图的 PDIR-G。 */
export type PdirGeometry = {
  /** 缺省按历史版本读取；新求解结果写 `2` 并带齐呈现属性。 */
  readonly version?: PdirGeometryVersion
  readonly figureId: FigureId
  readonly widthMm: number
  readonly heightMm: number
  readonly elements: readonly Geometry[]
  /** 数组形式可直接进入 JSON Schema；同一视图、部件、锚点 id 三元组唯一。 */
  readonly anchors: readonly GeometryAnchor[]
}

/** 一个已求解的图元；标注 id 只从 `owner.kind === 'annotation'` 的 owner 派生。 */
export type Geometry = {
  readonly id: string
  readonly owner: GeometryOwner
  /** 图号等案件/图级图元省略；视图内图元必填。 */
  readonly viewId?: ViewId
  readonly role:
    | 'outline'
    | 'hatch'
    | 'centerline'
    | 'leader'
    | 'numeral'
    | 'symbol'
    | 'edge'
    | 'caption'
    | 'view-name'
    | 'axis'
    | 'data'
    | 'decoration'
  /** 同一零件轮廓分组号；渲染时写成 `data-dsh-hatch-group`，供渲染复核跳过组内比较。 */
  readonly hatchGroup?: number
  readonly shape: Shape
  /** 指向 `DrawingStyle` 的档位；渲染前解析。 */
  readonly appearance: AppearanceRef
  /**
   * 呈现属性；`raw` 图元由片段自带样式，不记录填充与线型。
   * 旧版 PDIR-G 缺省这些字段，读取方不得用默认值冒充已记录样式。
   */
  readonly fill?: GeometryFill
  /** 仅对闭合 `path` 有意义；省略时按 SVG 默认 nonzero 处理。 */
  readonly fillRule?: GeometryFillRule
  readonly lineStyle?: GeometryLineStyle
  readonly textAnchor?: GeometryTextAnchor
  readonly textDirection?: GeometryTextDirection
  readonly visibility?: GeometryVisibility
}
