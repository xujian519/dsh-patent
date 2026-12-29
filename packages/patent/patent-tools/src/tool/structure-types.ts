/**
 * `generate_structure_figure` 的输入/输出、manifest 与依赖类型。
 * @module @deepseek-ai/dsh-patent-tools/tool/structure-types
 */

import type { InferValue } from '@deepseek-ai/dsh-tools'
import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { COMPONENT_SCHEMA, NUMERAL_MAP_SCHEMA } from './internal/figure-schemas.ts'
import type { ToolCwdResolver } from './internal/cwd.ts'
import { CHECKED_SVGS_SCHEMA, WARNINGS_SCHEMA } from './internal/tool-output.ts'
import type { ResolvedStyle } from '../figure/drawing-style.ts'
import type { StructureAnchorVisibility, StructureRenderOutcome, StructureRenderSpec } from '../figure/freecad-renderer.ts'
import type { StructureViewName } from '../figure/freecad-structure-script.ts'
import type { FigureIndexEntry } from '../figure/index-store.ts'
import type { OutlineTextPort } from '../figure/inkscape-renderer.ts'
import { TARGET_OFFICES, type FigureTargetOffice, type TargetOffice } from '../figure/office-profile.ts'
import type { StructureHiddenLineStyle } from '../figure/structure-svg-postprocess.ts'

export type { StructureViewName } from '../figure/freecad-structure-script.ts'

/** 结构线稿在索引中的模型标识（FreeCAD TechDraw 投影，无 LLM 参与）。 */
export const STRUCTURE_FIGURE_MODEL_USED = 'freecad-structure'

/** 缺省 TechDraw 投影比例。 */
export const DEFAULT_STRUCTURE_SCALE = 1

/** 局部放大视图的缺省放大倍数（2 倍是机械图「放大图」的常用档）。 */
export const DEFAULT_DETAIL_SCALE = 2

/** manifest 中单个件号锚点（Python 侧投影后写回）。 */
export type StructureManifestAnchor = {
  numeral: string
  label: string
  /** 件号声明的归属零件下标；`null` 表示未声明归属（脚本未核对）。 */
  model: number | null
  /** 归属零件的绝对路径；未声明归属时为 `null`。 */
  modelPath: string | null
  point3d: number[]
  point2d: number[]
  /** 该锚点所属视图名；旧版 manifest 无此字段。 */
  view?: string
  /** 该视图下的可见性（渲染器回写）；旧版 manifest 无此字段。 */
  visibility?: StructureAnchorVisibility
}

/**
 * manifest 中单个零件在该视图下的几何事实。
 *
 * `bounds` 是投影占位（画布帧 `[x, y, width, height]`，与 {@link StructureManifestAnchor}
 * 的 `point2d` 同帧）；该朝向看不见这个零件时为 `null`。引线布局判「标号或引线压到
 * 别的零件」需要逐零件占位，不能用所有零件合并后的视图包围盒。
 */
export type StructureManifestPart = {
  /** 零件在渲染请求的模型列表中的下标（与 `anchors[].model` 同一口径）。 */
  index: number
  /** 模型 3D 包围盒 `[x, y, z, xLength, yLength, zLength]`（毫米）。 */
  bbox3d: number[]
  /** 零件体积（模型单位的三次方）。 */
  volume: number
  /** 该视图下的投影占位；该朝向看不见时为 `null`。 */
  bounds: number[] | null
}

/** 结构线稿中识别到的一个圆柱特征（按视图投影后的记录）。 */
export type StructureManifestCylinder = {
  /** 视图内特征标识（合并后的特征级唯一标识）；只用于分组、告警与摘要，不代替跨视图几何去重。 */
  featureId: string
  /** 所属模型在 `modelPaths` 中的下标；未知时为 null。 */
  model: number | null
  /** 特征角色：通孔、盲孔或轴类外圆柱。 */
  role: 'through_hole' | 'blind_hole' | 'shaft'
  /** 轴线单位向量（模型坐标）。 */
  axis: number[]
  /** 轴线中点（模型坐标，毫米）。 */
  center3d: number[]
  /** 圆柱直径（毫米）。 */
  diameter: number
  /** 轴向长度（毫米）。 */
  axialLength: number
  /** 相对 `center3d`、沿 `axis` 的相对轴向区间。 */
  axialRange: number[]
  /** 投影中心（画布帧，y 向下，与 `bbox`/`anchors.point2d` 同帧）。 */
  center2d: number[] | null
  /** 轴线在画布帧的投影方向（单位向量；轴近似垂直视图或退化时为 null）。 */
  axis2d: number[] | null
  /** 初始中心线候选（画布帧线段）。 */
  centerlines: { from: number[]; to: number[] }[]
  /** 冲突重试中心线候选（画布帧线段）。 */
  retryCenterlines: { from: number[]; to: number[] }[]
  /** 该特征在本视图是否具备可见投影几何（不可见时即使有识别数据也不画自动中心线）。 */
  visibleInView?: boolean
}

/** manifest 中单个视图条目（`kind` 区分普通投影视图与局部放大视图）。 */
export type StructureManifestView = {
  name: string
  /** `view` 为普通投影视图；`detail` 为局部放大视图（带 base/center3d/radiusMm/scale/reference）。 */
  kind: 'view' | 'detail'
  order: number
  path: string
  bbox: number[]
  anchors: StructureManifestAnchor[]
  /** 每零件的投影占位；旧版 manifest 无此字段（局部放大视图恒为空数组）。 */
  parts?: StructureManifestPart[]
  /** 标号放置的降级说明（找不到不压盖的位置等）；旧版 manifest 无此字段。 */
  warnings?: string[]
  /** 该视图是否为分解图（逐件 HLR + 沿装配轴排布）；旧版 manifest 无此字段。 */
  exploded?: boolean
  /** 识别到的圆柱特征；旧版 manifest 无此字段（新渲染普通视图恒为数组，可能为空）。 */
  cylinders?: StructureManifestCylinder[]
  /** 放大视图的基视图名（仅 `kind='detail'`）。 */
  base?: string
  /** 放大视图的窗口圆心（模型 3D 坐标，仅 `kind='detail'`）。 */
  center3d?: number[]
  /** 放大视图的窗口半径（模型毫米，仅 `kind='detail'`）。 */
  radiusMm?: number
  /** 放大视图的放大倍数（仅 `kind='detail'`）。 */
  scale?: number
  /** 放大视图的标号（仅 `kind='detail'`）。 */
  reference?: string
}

/** freecad-structure-script 写出的 manifest.json 结构（渲染产物契约）。 */
export type StructureManifest = {
  figureNumber: number
  /** 该图用到的模型文件绝对路径（装配体为多个，顺序即 `callouts[].model` 的下标口径）。 */
  modelPaths: string[]
  scale: number
  showHidden: boolean
  generator: string
  views: StructureManifestView[]
  /** 模型预检说明（无效几何或未闭合壳时由脚本写入；有效模型省略该字段）。 */
  modelWarnings?: string[]
}

/** Manifest 中复用的数值数组。 */
const MANIFEST_NUMBER_ARRAY_SCHEMA = {
  type: 'array',
  items: { type: 'number' },
} as const

/** Manifest 中复用的字符串数组。 */
const MANIFEST_STRING_ARRAY_SCHEMA = {
  type: 'array',
  items: { type: 'string' },
} as const

/** One manifest callout anchor schema. */
const STRUCTURE_MANIFEST_ANCHOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    numeral: { type: 'string', required: true },
    label: { type: 'string', required: true },
    model: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    modelPath: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    point3d: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    point2d: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    view: { type: 'string', description: '该锚点所属视图名；旧版 manifest 省略' },
    visibility: {
      type: 'string',
      enum: ['visible', 'occluded', 'not_assessed'],
      description: '该视图下的可见性：visible 可见；occluded 被其他零件遮挡；not_assessed 没有消隐（HLR）证据，不得当作已通过',
    },
  },
} as const

/** One manifest part schema. */
const STRUCTURE_MANIFEST_PART_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'integer', required: true },
    bbox3d: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    volume: { type: 'number', required: true },
    bounds: {
      oneOf: [
        { type: 'array', items: { type: 'number' } },
        { type: 'null' },
      ],
      required: true,
    },
  },
} as const

/** One manifest centerline segment schema. */
const STRUCTURE_MANIFEST_CENTERLINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    from: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    to: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
  },
} as const

/** One manifest cylinder feature schema. */
const STRUCTURE_MANIFEST_CYLINDER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    featureId: { type: 'string', required: true },
    model: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    role: { type: 'string', required: true, enum: ['through_hole', 'blind_hole', 'shaft'] },
    axis: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    center3d: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    diameter: { type: 'number', required: true },
    axialLength: { type: 'number', required: true },
    axialRange: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    center2d: { oneOf: [{ ...MANIFEST_NUMBER_ARRAY_SCHEMA }, { type: 'null' }], required: true },
    axis2d: { oneOf: [{ ...MANIFEST_NUMBER_ARRAY_SCHEMA }, { type: 'null' }], required: true },
    centerlines: { type: 'array', required: true, items: STRUCTURE_MANIFEST_CENTERLINE_SCHEMA },
    retryCenterlines: { type: 'array', required: true, items: STRUCTURE_MANIFEST_CENTERLINE_SCHEMA },
    visibleInView: { type: 'boolean' },
  },
} as const

/** One manifest view schema. */
const STRUCTURE_MANIFEST_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: ['view', 'detail'] },
    order: { type: 'integer', required: true },
    path: { type: 'string', required: true },
    bbox: { ...MANIFEST_NUMBER_ARRAY_SCHEMA, required: true },
    anchors: { type: 'array', required: true, items: STRUCTURE_MANIFEST_ANCHOR_SCHEMA },
    parts: { type: 'array', items: STRUCTURE_MANIFEST_PART_SCHEMA },
    warnings: MANIFEST_STRING_ARRAY_SCHEMA,
    exploded: { type: 'boolean' },
    cylinders: { type: 'array', items: STRUCTURE_MANIFEST_CYLINDER_SCHEMA },
    base: { type: 'string' },
    center3d: MANIFEST_NUMBER_ARRAY_SCHEMA,
    radiusMm: { type: 'number' },
    scale: { type: 'number' },
    reference: { type: 'string' },
  },
} as const

/** `freecad-structure-script` manifest 输出 schema。 */
export const STRUCTURE_MANIFEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figureNumber: { type: 'integer', required: true },
    modelPaths: { ...MANIFEST_STRING_ARRAY_SCHEMA, required: true },
    scale: { type: 'number', required: true },
    showHidden: { type: 'boolean', required: true },
    generator: { type: 'string', required: true },
    views: { type: 'array', required: true, items: STRUCTURE_MANIFEST_VIEW_SCHEMA },
    modelWarnings: MANIFEST_STRING_ARRAY_SCHEMA,
  },
} as const

/** 单张结构附图的渲染结果（目录批量时逐模型一条；装配体一条含多个模型）。 */
export type StructureFigureView = {
  /** 图号。 */
  figureNumber: number
  /** 该图用到的模型文件绝对路径（装配体为多个）。 */
  modelPaths: string[]
  /** 该图各视图 SVG 路径（工作区相对）。 */
  paths: string[]
  /** 解析后的 manifest。 */
  manifest: StructureManifest
}

/** 件号锚定输入（与 schema 一致）。 */
export type StructureCalloutInput = {
  /** 参考标号（阿拉伯数字字符串）。 */
  numeral: string
  /**
   * 锚定的模型 3D 坐标（毫米）。省略时由渲染脚本在该零件的真实顶点里自动选一个
   * 投影后离零件轮廓中心最远的点（单模型默认归属零件 0，装配体须给 `model`）。
   */
  point3d?: [number, number, number]
  /** 可选部件名称（写入标号表/manifest，不进图面像素）。 */
  label?: string
  /** 该件号所属零件在输入模型列表中的下标（0 起）；给定时渲染脚本核对锚点确实落在该零件上。 */
  model?: number
}

/** 局部放大视图输入（与 schema 一致）：窗口按模型坐标给出，与视图朝向、投影比例无关。 */
export type StructureDetailInput = {
  /** 窗口所在的基视图名（必须是本次 `views` 里的视图）。 */
  base: string
  /** 窗口圆心的模型 3D 坐标（毫米）。 */
  center: [number, number, number]
  /** 窗口半径（模型毫米）。 */
  radius_mm: number
  /** 放大倍数；缺省 2。 */
  scale?: number
  /** 窗口标号（如「Ⅰ」）；缺省该细节的序号。 */
  reference?: string
}

/**
 * 结构视图中心线输入（与 schema 一致）：按视图 SVG 自身坐标（毫米）给出，
 * 与 manifest 的 `bbox` 同帧，故与投影比例、视图朝向无关。
 */
export type StructureCenterlineInput = {
  /** 视图名，必须是本次 `views` 之一。 */
  view: StructureViewName
  /** 起点 `[x, y]`（毫米）。 */
  from: [number, number]
  /** 终点 `[x, y]`（毫米）。 */
  to: [number, number]
}

/** 工具输入（与 schema 一致）。 */
export type GenerateStructureFigureInput = {
  /** 可选不可变 `cad_source_bundle@<sha256>`；给出时只投影 CAS 中已核验的导出模型。 */
  cad_source_ref?: string
  /** 可选来源清单完整 SHA-256；给出时须与 cad_source_ref 尾摘要一致。 */
  cad_source_sha256?: string
  /** 模型文件路径，或其目录（批量：目录内每个受支持模型生成一图，图号自 base 递增）；与 `model_paths` 二选一。 */
  model_path?: string
  /** 装配体：多个模型文件一起投影成一张图（每个文件一个零件，件号可各自声明归属）；与 `model_path` 二选一。 */
  model_paths?: string[]
  /** 请求视图；缺省 iso/front/top/right。 */
  views?: StructureViewName[]
  /** TechDraw 投影比例；缺省取 Config.structureFigureScale 或 1。 */
  scale?: number
  /** 是否绘制隐藏线；缺省 false。 */
  show_hidden?: boolean
  /**
   * 可见线线宽（毫米）；缺省保持 FreeCAD 输出的档位（FC 0.70mm 档的 0.70）。
   * 取值须属于 {@link STRUCTURE_LINE_WIDTH_SERIES}（schema 的 enum 即此收口）。
   */
  line_width_mm?: number
  /** 隐藏线线型：`solid`（缺省，FreeCAD 原始实线）或 `dashed`。 */
  hidden_line_style?: StructureHiddenLineStyle
  /**
   * 是否自动为可见的圆柱特征画细点划线中心线。缺省取部署配置
   * `structureFigureAutoCenterlines`（默认 true）；传 false 关闭，图面与未启用时一致；
   * 识别到的 `cylinders[]` 数据仍始终写入 manifest。
   */
  auto_centerlines?: boolean
  /**
   * 分解图：沿装配轴把零件拉开成一维串后逐件投影（零件之间互不遮挡）。
   * 需要 `model_paths` 传至少两个零件；视图视线不得与装配轴近乎平行。
   */
  exploded?: boolean
  /** 件号锚定（可为空）。 */
  callouts?: StructureCalloutInput[]
  /** 局部放大视图（可为空）：把某个基视图上的一块圆形窗口放大成一张独立视图。 */
  details?: StructureDetailInput[]
  /**
   * 视图中心线（可为空）：按视图 mm 坐标画细点划线（如轴类件的轴线）。
   * 坐标与视图 SVG 自身同帧，即 manifest `bbox` 的帧；`view` 必须是本次 `views` 之一。
   */
  centerlines?: StructureCenterlineInput[]
  /** 案号。未设置 `outputDir` 时与 `workRoot` 一起选定案卷目录。 */
  case_id?: string
  /** 图号，默认 1（批量时作为起始图号）。 */
  figure_number?: number
  /** 本案附图总数（默认 1）：CNIPA 单幅也编号，PCT/USPTO 两幅以上才编号。 */
  figure_count?: number
  /** 发明名称（附图说明模板句）。 */
  invention_name?: string
  /** 目标法域（cnipa/pct/uspto）：给定时把每个视图 SVG 落版到该法域的固定幅面附图页（A4 + 页边距）并核算尺寸。 */
  target_office?: FigureTargetOffice
  /**
   * 已弃用：页码由文档层承载，传值不生效。
   * @deprecated 2027-01-01 之后删除。
   */
  sheet_index?: number
  /**
   * 已弃用：页码由文档层承载，传值不生效。
   * @deprecated 2027-01-01 之后删除。
   */
  sheet_total?: number
  /**
   * 已弃用：页码由文档层承载，传值不生效。
   * @deprecated 2027-01-01 之后删除。
   */
  sheet_number?: boolean
  /** 图号文字（如「图1」）；缺省不落图号——一个模型的多个视图最终如何编号由调用方按整案附图顺序决定。 */
  caption?: string
  /** 默认 true：落版到目标法域幅面；false 时只核算尺寸、不改写画布。 */
  fit_to_page?: boolean
  /**
   * 落版时每个视图绕绘图区中心顺时针旋转的角度（0/90/180/270，默认 0）；90/270
   * 交换落版后的宽高。横长视图配竖向版心时用 270（中国要求横放时图顶朝左）。
   */
  rotate_deg?: number
  /** 默认 true：写入附图索引（供 search_patent_figure 检索）。 */
  persist_index?: boolean
  /** 为 true 时在文字转路径之前，为每个视图 SVG 另写同名 DXF。主路径仍是 SVG。默认 false。 */
  export_dxf?: boolean
  /** 默认 true。模型字节与投影参数未变、且线稿未被改过时不再调用 FreeCAD。false 时重新投影。 */
  reuse?: boolean
}

/**
 * 单个模型的几何事实摘要（装配体为它的全部零件）。
 *
 * 由渲染脚本在同一次投影里量出，供调用方判断「哪个零件叫什么、该标几号」，
 * 不必再手填 `callouts[].point3d`。`viewBounds` 与 `modelPaths` 同序，是引线布局
 * 判「标号或引线压到别的零件」的输入。只在本次调用只出一张图时给出：目录批量
 * 逐模型各出一图，摘要只描述其中一张，给出会让调用方以为它覆盖全部。
 */
export type StructureAssembly = {
  /** 模型文件绝对路径，顺序即 `callouts[].model` 的下标口径。 */
  modelPaths: string[]
  /** 每零件的尺寸与体积（与视图无关）。 */
  parts: { index: number; path: string; bbox3d: number[]; volume: number }[]
  /** 视图名 → 该视图下每零件的投影占位（与 `parts` 同序；`null` 表示该朝向看不见）。 */
  viewBounds: Record<string, (number[] | null)[]>
}

/**
 * 装配体几何事实的输出 schema。
 *
 * `viewBounds` 是「视图名 → 每零件投影占位」的映射，键随 `views` 变化，故以
 * `additionalProperties: true` 放行而不再逐键约束。
 */
const ASSEMBLY_SCHEMA = {
  type: 'object',
  description: '几何事实：每零件 3D 包围盒与体积、各视图下的投影占位；用于判断零件归属与标号位置，不必再手填 callouts[].point3d。只在本次调用只出一张图时给出（目录批量多图时没有）',
  additionalProperties: false,
  properties: {
    modelPaths: { type: 'array', required: true, items: { type: 'string' } },
    parts: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer', required: true },
          path: { type: 'string', required: true },
          bbox3d: { type: 'array', required: true, items: { type: 'number' } },
          volume: { type: 'number', required: true },
        },
      },
    },
    viewBounds: { type: 'object', required: true, additionalProperties: true },
  },
} as const

/** 圆柱特征识别摘要 schema（仅本次渲染 manifest 带 `cylinders` 字段时输出）。 */
const CYLINDER_SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: '跨视图按物理特征几何去重后的圆柱识别摘要；旧版录制 manifest 无 cylinders 时省略',
  properties: {
    autoCenterlines: { type: 'boolean', required: true },
    throughHoles: { type: 'integer', required: true },
    blindHoles: { type: 'integer', required: true },
    shafts: { type: 'integer', required: true },
    diameters: { type: 'array', required: true, items: { type: 'number' } },
    drawn: { type: 'integer', required: true },
    skipped: { type: 'integer', required: true },
    retried: { type: 'integer', required: true },
  },
} as const

/** Output schema of `generate_structure_figure`; the exported output type is inferred from it. */
export const STRUCTURE_FIGURE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    /** 全部视图 SVG 路径（工作区相对，跨批量图合并）。 */
    paths: { type: 'array', required: true, items: { type: 'string' } },
    /** 逐图结果（单模型一条；批量多条）。 */
    figures: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          figureNumber: { type: 'integer', required: true },
          modelPaths: { type: 'array', required: true, items: { type: 'string' } },
          paths: { type: 'array', required: true, items: { type: 'string' } },
          manifest: { ...STRUCTURE_MANIFEST_SCHEMA, required: true },
        },
      },
    },
    /** 圆柱特征识别摘要（仅当新渲染 manifest 含 cylinders 字段时给出）。 */
    cylinderSummary: CYLINDER_SUMMARY_SCHEMA,
    /** 附图说明文字（「图N是…的结构示意图」，可直接落说明书）。 */
    figureDescription: { type: 'string', required: true },
    /** 逐视图的落版与尺寸核算结果（给定 target_office 时）。 */
    layouts: {
      type: 'array',
      description: '逐视图的落版与尺寸核算结果（给定 target_office 时；每个视图一项）',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true, description: '该视图 SVG 路径（工作区相对）' },
          office: { type: 'string', required: true, enum: TARGET_OFFICES },
          pageScale: { type: 'number', required: true },
          placedWidthMm: { type: 'number', required: true },
          placedHeightMm: { type: 'number', required: true },
          charHeightMm: { type: 'number' },
          reducedCharHeightMm: { type: 'number' },
          caption: { type: 'string' },
          visibleFigureNumbers: { type: 'array', items: { type: 'integer' }, description: '落版页实际可见的图号整数' },
          sheetNumber: { type: 'string', required: true, description: '已弃用；页码由文档层承载，固定为空字符串' },
        },
      },
    },
    /** 标号映射表（件号 → 名称 → 图号）。 */
    numeralMap: { type: 'array', required: true, items: NUMERAL_MAP_SCHEMA },
    /** 组件列表（与 analyze_patent_figure 输出同构）。 */
    components: { type: 'array', required: true, items: COMPONENT_SCHEMA },
    /** 几何事实摘要（单模型或装配体给出；目录批量出多图时不给）。 */
    assembly: ASSEMBLY_SCHEMA,
    /** 警告（生成方式说明、非阿拉伯数字标号等）。 */
    warnings: WARNINGS_SCHEMA,
    /** 是否已写入附图索引。 */
    indexed: { type: 'boolean', required: true },
    /** 完成复核的落版 SVG 与完整哈希（文字转路径之前）；未完成复核的视图不出现。 */
    checkedSvgs: CHECKED_SVGS_SCHEMA,
    /** 来源完整性；只说明清单与模型字节可核验，不代表整图检查通过。 */
    sourceIntegrity: {
      type: 'string',
      required: true,
      enum: ['verified', 'not_assessed', 'failed'],
    },
    /** 来源清单声明的证据水平；未传 cad_source_ref 时省略。 */
    evidenceLevel: {
      type: 'string',
      enum: ['authored', 'export-only', 'reference-only'],
    },
    /** `export_dxf` 为 true 时的 DXF 绝对路径。未请求时省略。 */
    dxfPaths: { type: 'array', items: { type: 'string' }, description: 'export_dxf 为 true 时每个视图的 DXF 绝对路径；未请求时省略' },
  },
} as const

/**
 * 工具输出。`assembly.viewBounds` 的键由运行时视图决定，schema 只声明开放对象；
 * 公开类型收窄回 {@link StructureAssembly}，其余字段均由 schema 推导。
 */
export type GenerateStructureFigureOutput =
  Omit<InferValue<typeof STRUCTURE_FIGURE_OUTPUT_SCHEMA>, 'assembly'>
  & { assembly?: StructureAssembly }

/** 依赖注入。render 为 FreeCAD 结构投影；enabled 为 Config.structureFigureEnabled 门禁。 */
export type GenerateStructureFigureDeps = {
  /** 结构投影渲染（freecad-renderer 的 renderStructureViews 或测试注入）。 */
  render: (spec: StructureRenderSpec) => Promise<StructureRenderOutcome>
  /** Config.structureFigureEnabled 门禁；缺省（未开启）时 execute 返回 setup_required。 */
  enabled?: boolean
  /**
   * 显式输出目录（绝对路径）。设置后附图写到这里。
   * 缺省时写入已解析案卷目录的 `04-撰写/`。
   */
  outputDir?: string
  /** `workbenchCaseRoot`。与 `case_id` 一起解析案卷目录。 */
  workRoot?: string
  /** 可选 upsert 进附图索引（写入失败降级为警告）。 */
  upsertIndex?: (entry: FigureIndexEntry) => Promise<void>
  /** 工作目录（相对路径基准），默认 process.cwd()。 */
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /** 投影比例默认（Config.structureFigureScale）。 */
  defaultScale?: number
  /** 视图默认（Config.structureFigureViews）。 */
  defaultViews?: readonly StructureViewName[]
  /** 隐藏线线型默认（Config.figureHiddenLineStyle）；单次调用的 `hidden_line_style` 优先。 */
  defaultHiddenLineStyle?: StructureHiddenLineStyle
  /**
   * 自动中心线默认（Config.structureFigureAutoCenterlines，默认 true）；单次调用的
   * `auto_centerlines` 优先。
   */
  defaultAutoCenterlines?: boolean
  /**
   * 渲染复核门禁（Config.figureFailOnRenderFindings）：为 true 时任一视图的复核
   * 发现除 `not-measured` 外的问题即判本次生成失败，已写入的视图保留供修正；
   * 缺省只把发现折成警告。
   */
  failOnRenderFindings?: boolean
  /**
   * 版面利用率内控下限（0–1，Config.figureMinSheetFillRatio）：渲染复核按
   * 「内容包围盒 ÷ 该图自己的画布」判，低于下限只记一条提示级发现
   * （`sheet-underfill`），不阻断交付。缺省或 0 关闭该判据。
   */
  minSheetFillRatio?: number
  /**
   * 缩印线宽下限（毫米，Config.figureMinStrokeWidthMm）：落版前量测视图 SVG 的最细
   * 实线描边，按「最细线宽 × 落版缩放 × 2/3」比较；缺省不判。
   */
  minStrokeWidthMm?: number
  /**
   * 落版字高下限（毫米，Config.figureMinCharHeightMm）：按落版页量测到的最小字高
   * 比较，低于下限即警告；中国档案只有配置才判，PCT/美国与法定 3.2 毫米取较大值。
   */
  minCharHeightMm?: number
  /**
   * 可选文字转路径（Config.figureTextToPath 注入的 port）：把每个视图 SVG 的 `<text>`
   * 换成轮廓路径。Config 未开启时缺省，视为不转换。
   */
  outlineText?: OutlineTextPort | undefined
  /** 附图落版的部署默认法域（Config.figureTargetOffice）；单次调用覆盖。 */
  targetOffice?: FigureTargetOffice
  /**
   * 体例解析端口：部署注入所级体例读取；缺省用内置基线。结构线稿取
   * `lineWidthsMm.outline` 作为投影描边，缺省值与脚本冻结值一致。
   */
  resolveStyle?: (request: {
    readonly office: TargetOffice
    readonly typeId: DrawingTypeId
  }) => Promise<ResolvedStyle>
}
