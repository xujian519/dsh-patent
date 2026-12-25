/**
 * 矢量图型的输入映射与构建（工具层 snake_case JSON → 各图型模块的领域输入）。
 *
 * 五个直接绘制 SVG 的图型（电路图、曲线图、剖视图、时序图、外观设计视图）
 * 与 dot-builder 的节点连线图型平行：这里把模型的 JSON 输入映射为各模块
 * 的输入类型，并统一返回 {@link VectorFigureSpec} 与需要随结果返回的提示。
 * @module @deepseek-ai/dsh-patent-tools/figure/vector-figure-build
 */

import { VectorFigureError } from './vector-figure.ts'
import type { ResolvedStyle } from './drawing-style.ts'
import type { VectorFigureSpec } from './vector-figure.ts'
import { defined } from '@deepseek-ai/dsh-value'
import { CIRCUIT_SYMBOL_KINDS, buildCircuitDiagram } from './circuit-diagram.ts'
import type { CircuitSymbolKind } from './circuit-diagram.ts'
import { buildPlotDiagram } from './plot-diagram.ts'
import { layoutSectionDiagram } from './section-diagram.ts'
import { buildSequenceDiagram } from './sequence-diagram.ts'
import { renderVectorLayout } from './vector-layout.ts'
import { withViewName } from './vector-view-name.ts'
import { APPEARANCE_VIEW_NAMES, buildAppearanceViewSheet } from './appearance-view-sheet.ts'
import type { AppearanceViewName } from './appearance-view-sheet.ts'
import type { RelationDirection, SectionRelationKind } from './relations.ts'

/** 直接绘制 SVG 的图型（不经 Graphviz）。 */
const VECTOR_FIGURE_TYPES = ['circuit', 'plot', 'cross_section', 'sequence_diagram', 'appearance_view'] as const

/** 矢量图型名。 */
export type VectorFigureType = (typeof VECTOR_FIGURE_TYPES)[number]

/**
 * 是否为矢量图型。
 * @param figureType - 工具解析后的图型。
 * @returns 属于直接绘制 SVG 的图型时 true。
 */
export function isVectorFigureType(figureType: string): figureType is VectorFigureType {
  return (VECTOR_FIGURE_TYPES as readonly string[]).includes(figureType)
}

/** 电路图输入（与工具 schema 同形）。 */
export type CircuitFigureJson = {
  components: readonly {
    id: string
    kind: CircuitSymbolKind
    label?: string
    col: number
    row: number
  }[]
  connections: readonly { from: string; to: string; label?: string }[]
  cell_width_mm?: number
  cell_height_mm?: number
}

/** 曲线图输入（与工具 schema 同形）。 */
export type PlotFigureJson = {
  series: readonly { name?: string; points: readonly (readonly number[])[]; marker?: 'none' | 'circle' | 'square' | 'triangle' }[]
  x_label: string
  y_label: string
  x_unit?: string
  y_unit?: string
  x_range?: readonly number[]
  y_range?: readonly number[]
  tick_count?: number
  show_grid?: boolean
  data_source?: string
  width_mm?: number
  height_mm?: number
}

/** 剖切来源（`sections.source`）：从 CAD 模型切出零件轮廓与剖面线，代替手写坐标。 */
export type SectionSourceJson = {
  /** 模型文件路径（STEP/IGES/BREP），工作区相对或绝对。 */
  model_path: string
  /** 剖切平面：平面内一点、法向，以及可选的图面「向右」参考方向（决定视图绕法向的旋转）。 */
  plane: {
    /** 平面内一点（毫米，模型坐标）。 */
    origin: readonly number[]
    /** 平面法向（任意非零长度，模型坐标）。 */
    normal: readonly number[]
    /** 图面「向右」的参考方向（任意非零、与法向不平行）；缺省按 +X → +Y → +Z 取第一个可用轴。 */
    reference?: readonly number[]
  }
  /**
   * 图面比例（默认 1）：切出的轮廓与剖面线坐标乘以它。给定时 `labels`、`centerlines`
   * 与 `cutting_marks` 也用同一比例下的图面毫米坐标。
   */
  scale?: number
  /**
   * 零件整体尺寸（毫米，三个数，顺序无关）：与模型包围盒比对，不符即报错。STEP 只保证按
   * 模型单位读入，不声明就无从核对图面比例，故给出它才能挡住「单位读错、图面比例全错」。
   */
  part_size_mm?: readonly number[]
}

/** 剖视图装配关系（`sections.relations`）；端点引用 `parts[].label` 的标号文本。 */
export type SectionRelationJson = {
  /** 源零件标签（`parts[].label`，须在零件中唯一存在）。 */
  from: string
  /** 目标零件标签（`parts[].label`，须在零件中唯一存在）。 */
  to: string
  /** 装配关系类型。 */
  kind: SectionRelationKind
  /** 关系方向；缺省按关系类型取默认方向。 */
  direction?: RelationDirection
  /** 关系说明。 */
  label?: string
}

/** 剖视图输入（与工具 schema 同形）。 */
export type SectionFigureJson = {
  outline?: readonly (readonly number[])[]
  parts: readonly {
    label?: string
    /**
     * 同一零件的多个轮廓共用的分组标识（非空字符串）。同组轮廓与孔环共用剖面线分组，
     * 渲染复核不比较组内剖面线取向、不判组内叠压；省略时每个 `parts` 项各自成组。
     */
    part_group?: string
    /** 零件闭合轮廓（毫米）；给了 `source` 时由工具从模型切出，不要再给。 */
    outline?: readonly (readonly number[])[]
    /**
     * 落在某个材料区域内的图面毫米坐标点：`source` 模式下用它把本 entry 与模型切出的材料区域
     * 对上（区域顺序由 OCCT 决定，按序号对会把标号与剖面线挂到别的区域上）。
     */
    anchor?: readonly number[]
    /**
     * 该零件轮廓内的孔（毫米，工具从模型切出时填入）。
     *
     * 模型输入不接受本字段（schema 的 `additionalProperties: false` 会拒绝）：孔环必须与材料
     * 外环来自同一次剖切，手写孔环与轮廓对不上时剖面线会穿出材料。
     */
    holes?: readonly (readonly (readonly number[])[])[]
    /**
     * 已按区域裁好的剖面线段（毫米，工具从模型切出时填入）。
     *
     * 模型输入不接受本字段：现有裁剪按单个多边形求交，带孔区域会把孔里也打上剖面线，故带孔
     * 零件的剖面线只能来自模型。
     */
    hatch_segments?: readonly {
      readonly from: readonly number[]
      readonly to: readonly number[]
    }[]
    /** `'none'` 表示只画轮廓；`'solid'` 表示黑色涂黑并保留孔洞。 */
    hatch?: { angle_deg?: number; spacing_mm?: number; direction?: 'forward' | 'backward' } | 'none' | 'solid'
    /** 该零件轮廓的粗实线线宽（毫米）；缺省用顶层 `stroke_width_mm`。 */
    stroke_width_mm?: number
  }[]
  /** 剖切来源：给出时零件轮廓（含孔）与剖面线由模型切出，`parts` 只给标号、剖面线参数与线宽。 */
  source?: SectionSourceJson
  /** 装配关系（可选）；缺省时剖视图关系检查为 `not_assessed`，不按“无关系”处理。 */
  relations?: readonly SectionRelationJson[]
  labels?: readonly {
    text: string
    at: readonly number[]
    from?: readonly number[]
  }[]
  centerlines?: readonly {
    from: readonly number[]
    to: readonly number[]
  }[]
  cutting_marks?: readonly {
    id: string
    from: readonly number[]
    to: readonly number[]
    arrow: 'left' | 'right' | 'up' | 'down'
  }[]
  break_lines?: readonly {
    from: readonly number[]
    to: readonly number[]
    style?: 'zigzag' | 'wavy' | undefined
    amplitude_mm?: number | undefined
    teeth?: number | undefined
  }[]
  label_font_size_mm?: number
  /** 轮廓与剖切位置线的粗实线线宽（毫米），默认 0.5。 */
  stroke_width_mm?: number
  /** 剖面线、中心线与引线的细实线线宽（毫米），默认 0.25。 */
  thin_stroke_width_mm?: number
  padding_mm?: number
}

/** 时序图输入（与工具 schema 同形）。 */
export type SequenceFigureJson = {
  participants: readonly { id: string; label: string }[]
  messages: readonly { from: string; to: string; label: string; kind?: 'sync' | 'return' | 'async'; activate?: boolean }[]
  box_width_mm?: number
  message_spacing_mm?: number
  padding_mm?: number
}

/** 外观设计视图排布输入（与工具 schema 同形）。 */
export type AppearanceFigureJson = {
  views: readonly { name: AppearanceViewName; body: string; width_mm: number; height_mm: number; note?: string }[]
  extras?: readonly { name: string; body: string; width_mm: number; height_mm: number }[]
  cell_mm?: number
  caption_gap_mm?: number
  caption_font_mm?: number
  padding_mm?: number
  first_angle?: boolean
}

/** 矢量图型的可选输入集合（与工具输入字段同名）。 */
export type VectorFigureJsonInput = {
  circuit?: CircuitFigureJson
  plot?: PlotFigureJson
  sections?: SectionFigureJson
  sequence?: SequenceFigureJson
  appearance_views?: AppearanceFigureJson
  /** 剖视图：每个轮廓都必须显式给出 hatch（含 `"none"`），缺省即报错而非套用默认值。 */
  require_explicit_hatch?: boolean
  /** 剖视图：必须给出剖切位置符号（`sections.cutting_marks`），缺省即报错而非只给提示。 */
  require_cutting_marks?: boolean
  /**
   * 图面文字字号的部署默认（毫米，直绘图型的用户单位即毫米）：`sections.label_font_size_mm`
   * 缺省时用它（小四 = 4.23 毫米）。模型显式给的字号优先。
   */
  defaultFontMm?: number
  /**
   * 引线走廊净距（毫米，Config.figureLeaderClearanceMm）：剖视图在引线排布后剔除
   * 距引线小于该值的剖面线段。缺省取 0.5。
   */
  leaderClearanceMm?: number
  /**
   * 视图名（可选）：显式给出时在绘图区上方居中画一行视图名（如 `A-A`），
   * 角色 `data-dsh-role="view-name"`。省略或空白时不加任何图内文字。
   */
  view_name?: string
}

/** 矢量图构建结果：规格 + 随结果返回的检查提示。 */
type VectorFigureBuild = {
  /** 图形规格（交给 vectorFigureSvg 封装）。 */
  spec: VectorFigureSpec
  /** 图型自身的检查提示（外观设计缺视图、比例不一致等）。 */
  warnings: string[]
}

/** 取必填图型输入，缺失时报 empty_input。 */
function required<T>(value: T | undefined, figureType: VectorFigureType, field: string): T {
  if (value === undefined) {
    throw new VectorFigureError('empty_input', `${figureType} 需要 ${field} 输入`)
  }
  return value
}

/** 零件序号列表（1 起，与调用方的 parts 顺序一致）。 */
function partNumbers(indexes: readonly number[]): string {
  return indexes.map(index => `#${index + 1}`).join('、')
}

/**
 * 未指定剖面线的轮廓序号（0 起，按输入顺序）。
 * @param section - 剖视图输入。
 * @returns 未给 `hatch` 的轮廓下标。
 */
function missingHatchIndexes(section: SectionFigureJson): number[] {
  return section.parts.flatMap((part, index) => (part.hatch === undefined ? [index] : []))
}

/** 把工具输入的剖面线参数映射为布局层参数。 */
function sectionLayoutHatch(hatch: SectionFigureJson['parts'][number]['hatch']) {
  if (hatch === undefined) return undefined
  if (hatch === 'none' || hatch === 'solid') return hatch
  return {
    ...defined('angleDeg', hatch.angle_deg),
    ...defined('spacingMm', hatch.spacing_mm),
    ...defined('direction', hatch.direction),
  }
}

/**
 * 剖视图输入的图面检查：把「套用了默认剖面线」与「同一标号被多个轮廓重复承载」
 * 变成模型可见的提示 —— 二者都是图面上看不出来的输入错误。
 *
 * 不检查「多件剖面线取向相同」：镜像成对的上下两半、同一零件的多段轮廓都必须取向
 * 相同，输入里没有跨零件「哪些轮廓属于同一零件」的信息，据此报警会把正确图面判成缺陷。
 * 相邻零件取向是否可区分由渲染复核（`figure/render-check`）量测后判定；绘图侧按
 * `part_group` 把同一零件的多个轮廓与孔环写入同一 `data-dsh-hatch-group`，未给 `part_group`
 * 的零件各自成组，即使剖面线参数相同也照常比较。
 * @param section - 剖视图输入。
 * @returns 提示列表（无问题时为空数组）。
 */
function sectionWarnings(section: SectionFigureJson): string[] {
  const warnings: string[] = []
  const unhatched = missingHatchIndexes(section)
  if (unhatched.length > 0) {
    warnings.push(
      `零件 ${partNumbers(unhatched)} 未指定剖面线，已按默认 45°/3 毫米打剖面线；`
      + '若该轮廓不是被剖切的实体（轴线、引出线、非剖切件），请写 hatch: "none"；'
      + '若它们不是同一零件，相邻零件必须用相反方向或不同间距的剖面线（GB/T 4457.5）',
    )
  }
  const byLabel = new Map<string, number[]>()
  section.parts.forEach((part, index) => {
    const label = part.label?.trim() ?? ''
    if (label === '') return
    byLabel.set(label, [...(byLabel.get(label) ?? []), index])
  })
  for (const [label, indexes] of byLabel) {
    if (indexes.length < 2) continue
    warnings.push(
      `标号「${label}」出现在 ${String(indexes.length)} 个轮廓上（${partNumbers(indexes)}）：`
      + '本字段按轮廓各画一处标号（标号在轮廓右上角之外）；同一零件的多个轮廓请改用 labels 指定唯一落点',
    )
  }
  return warnings
}

/**
 * 构建矢量图型。
 * @param figureType - 矢量图型名。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 对应字段缺失或图型模块校验失败时。
 */
function requirePair(value: readonly number[], label: string): readonly [number, number] {
  const x = value[0]
  const y = value[1]
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new VectorFigureError('invalid_input', `${label}必须是两个有限数：[${String(x)}, ${String(y)}]`)
  }
  return [x, y]
}

function requireRing(points: readonly (readonly number[])[], label: string): (readonly [number, number])[] {
  return points.map(point => requirePair(point, label))
}

/**
 * 电路图：元件与连线输入 → 图形规格。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 缺少 `circuit` 输入或电路图校验失败时。
 */
function buildCircuitSpec(input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  const circuit = required(input.circuit, 'circuit', 'circuit')
  return {
    spec: buildCircuitDiagram({
      components: circuit.components,
      connections: circuit.connections,
      ...defined('cellWidthMm', circuit.cell_width_mm),
      ...defined('cellHeightMm', circuit.cell_height_mm),
    }, style),
    warnings: [],
  }
}

/**
 * 曲线图：数据系列与坐标轴输入 → 图形规格。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 缺少 `plot` 输入或数据点不是两个有限数时。
 */
function buildPlotSpec(input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  const plot = required(input.plot, 'plot', 'plot')
  return {
    spec: buildPlotDiagram({
      series: plot.series.map(series => ({
        ...series,
        points: series.points.map(point => requirePair(point, '数据点')),
      })),
      xLabel: plot.x_label,
      yLabel: plot.y_label,
      ...defined('xUnit', plot.x_unit),
      ...defined('yUnit', plot.y_unit),
      ...(plot.x_range === undefined ? {} : { xRange: requirePair(plot.x_range, 'x_range') }),
      ...(plot.y_range === undefined ? {} : { yRange: requirePair(plot.y_range, 'y_range') }),
      ...defined('tickCount', plot.tick_count),
      ...defined('showGrid', plot.show_grid),
      ...defined('dataSource', plot.data_source),
      ...defined('widthMm', plot.width_mm),
      ...defined('heightMm', plot.height_mm),
    }, style),
    warnings: ['曲线图不得作为实用新型的唯一附图（《专利审查指南》第一部分第二章 7.3(10)：不得仅有表示产品效果、性能的附图）'],
  }
}

/**
 * 剖视图：零件轮廓、剖面线与标号输入 → 图形规格。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 缺少 `sections` 输入、零件轮廓缺失，或显式剖面线、剖切符号开关不满足时。
 */
function buildSectionSpec(input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  const sections = required(input.sections, 'cross_section', 'sections')
  const labelFontSizeMm = sections.label_font_size_mm ?? input.defaultFontMm ?? style?.style.fonts.bodyMm
  const unhatched = missingHatchIndexes(sections)
  if (input.require_explicit_hatch === true && unhatched.length > 0) {
    throw new VectorFigureError(
      'invalid_input',
      `require_explicit_hatch 开启时每个轮廓都要显式给出 hatch（不被剖切的写 "none"）：零件 ${partNumbers(unhatched)} 未给`,
    )
  }
  if (input.require_cutting_marks === true && (sections.cutting_marks ?? []).length === 0) {
    throw new VectorFigureError(
      'invalid_input',
      'require_cutting_marks 开启时必须给出剖切位置符号（sections.cutting_marks：剖切标记字母 + 剖切位置线 + 投射方向）；'
      + '剖切平面与对称面重合且视图在标准位置时可省略，此时请不要开启该开关',
    )
  }
  const layout = layoutSectionDiagram({
    parts: sections.parts.map((part, index) => {
      if (part.outline === undefined) {
        throw new VectorFigureError(
          'invalid_input',
          `零件 #${index + 1} 缺少 outline：轮廓要么直接给出，要么由 sections.source 从模型切出`,
        )
      }
      if (part.part_group !== undefined && part.part_group.trim() === '') {
        throw new VectorFigureError('invalid_input', `零件 #${index + 1} 的 part_group 不能为空字符串`)
      }
      const hatch = sectionLayoutHatch(part.hatch)
      return {
        ...defined('label', part.label),
        ...defined('partGroup', part.part_group),
        outline: requireRing(part.outline, `零件 #${index + 1} outline`),
        ...(part.holes === undefined ? {} : { holes: part.holes.map(hole => requireRing(hole, `零件 #${index + 1} hole`)) }),
        ...(part.hatch_segments === undefined ? {} : {
          hatchSegments: part.hatch_segments.map(segment => ({
            from: requirePair(segment.from, `零件 #${index + 1} hatch`),
            to: requirePair(segment.to, `零件 #${index + 1} hatch`),
          })),
        }),
        ...defined('strokeWidthMm', part.stroke_width_mm),
        ...(hatch === undefined ? {} : { hatch }),
      }
    }),
    ...(sections.outline === undefined ? {} : { outline: requireRing(sections.outline, 'outline') }),
    ...(sections.labels === undefined ? {} : {
      labels: sections.labels.map(label => ({
        text: label.text,
        at: requirePair(label.at, 'label.at'),
        ...(label.from === undefined ? {} : { from: requirePair(label.from, 'label.from') }),
      })),
    }),
    ...(sections.centerlines === undefined ? {} : {
      centerlines: sections.centerlines.map(line => ({
        from: requirePair(line.from, 'centerline'),
        to: requirePair(line.to, 'centerline'),
      })),
    }),
    ...(sections.cutting_marks === undefined ? {} : {
      cuttingMarks: sections.cutting_marks.map(mark => ({
        id: mark.id,
        from: requirePair(mark.from, 'cutting_mark'),
        to: requirePair(mark.to, 'cutting_mark'),
        arrow: mark.arrow,
      })),
    }),
    ...(sections.break_lines === undefined ? {} : {
      breakLines: sections.break_lines.map(line => ({
        from: requirePair(line.from, 'break_line'),
        to: requirePair(line.to, 'break_line'),
        style: line.style,
        amplitudeMm: line.amplitude_mm,
        teeth: line.teeth,
      })),
    }),
    ...defined('labelFontSizeMm', labelFontSizeMm),
    ...defined('strokeWidthMm', sections.stroke_width_mm),
    ...defined('thinStrokeWidthMm', sections.thin_stroke_width_mm),
    ...defined('paddingMm', sections.padding_mm),
    ...defined('leaderClearanceMm', input.leaderClearanceMm ?? style?.style.leader.clearanceMm),
  }, undefined, style)
  return {
    spec: renderVectorLayout(layout),
    warnings: [
      ...sectionWarnings(sections),
      ...(layout.terminalFindings ?? []).map(finding => `端子检查失败：${finding.message}`),
    ],
  }
}

/**
 * 时序图：参与者与消息输入 → 图形规格。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 缺少 `sequence` 输入或时序图校验失败时。
 */
function buildSequenceSpec(input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  const sequence = required(input.sequence, 'sequence_diagram', 'sequence')
  return {
    spec: buildSequenceDiagram({
      participants: sequence.participants,
      messages: sequence.messages,
      ...defined('boxWidthMm', sequence.box_width_mm),
      ...defined('messageSpacingMm', sequence.message_spacing_mm),
      ...defined('paddingMm', sequence.padding_mm),
    }, style),
    warnings: [],
  }
}

/**
 * 外观设计视图：视图与附加视图排布输入 → 图形规格。
 * @param input - 工具输入的图型字段。
 * @returns 图形规格与提示。
 * @throws VectorFigureError 缺少 `appearance_views` 输入或视图排布校验失败时。
 */
function buildAppearanceSpec(input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  const appearance = required(input.appearance_views, 'appearance_view', 'appearance_views')
  const sheet = buildAppearanceViewSheet({
    views: appearance.views.map(view => ({
      name: view.name,
      body: view.body,
      widthMm: view.width_mm,
      heightMm: view.height_mm,
      ...defined('note', view.note),
    })),
    ...(appearance.extras === undefined
      ? {}
      : {
        extras: appearance.extras.map(extra => ({
          name: extra.name,
          body: extra.body,
          widthMm: extra.width_mm,
          heightMm: extra.height_mm,
        })),
      }),
    ...defined('cellMm', appearance.cell_mm),
    ...defined('captionGapMm', appearance.caption_gap_mm),
    ...defined('captionFontMm', appearance.caption_font_mm),
    ...defined('paddingMm', appearance.padding_mm),
    ...defined('firstAngle', appearance.first_angle),
  }, style)
  return { spec: sheet.spec, warnings: sheet.warnings }
}

/** 图型构造器签名：把工具 JSON 输入映射为图形规格与提示。 */
type VectorSpecBuilder = (input: VectorFigureJsonInput, style?: ResolvedStyle) => VectorFigureBuild

/**
 * 图型到规格构造器的分派表。`VectorFigureType` 是闭合联合，新增图型时缺项会编译失败；
 * 各构造器只读自己的输入字段，诊断消息按图型归属。
 */
const VECTOR_SPEC_BUILDERS: Record<VectorFigureType, VectorSpecBuilder> = {
  circuit: buildCircuitSpec,
  plot: buildPlotSpec,
  cross_section: buildSectionSpec,
  sequence_diagram: buildSequenceSpec,
  appearance_view: buildAppearanceSpec,
}

/**
 * 按图型把工具 JSON 输入构造成矢量图规格，并在显式给出视图名时把它画到绘图区上方。
 * @param figureType - 决定读取哪个输入字段、交给哪个图型构造器的图型。
 * @param input - 工具接受的矢量图 JSON 输入，字段用下划线命名。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 交给 SVG 封装的图形规格，以及该图型自身的法律与几何检查提示。
 * @throws VectorFigureError 该图型对应的输入缺失，或坐标、轮廓等字段校验不通过时（`invalid_input`）。
 */
export function buildVectorFigure(figureType: VectorFigureType, input: VectorFigureJsonInput, style?: ResolvedStyle): VectorFigureBuild {
  // 未识别的图型名按 invalid_input 拒绝：tool 层已用 isVectorFigureType 收窄，
  // 此守卫服务直接调用方。
  if (!isVectorFigureType(figureType)) {
    throw new VectorFigureError('invalid_input', `未知矢量图型：${String(figureType)}`)
  }
  const build = VECTOR_SPEC_BUILDERS[figureType](input, style)
  return { ...build, spec: withViewName(build.spec, input.view_name, input.defaultFontMm ?? style?.style.fonts.viewNameMm) }
}

/** 外观设计视图名的运行时白名单（供工具枚举复用）。 */
export const APPEARANCE_VIEW_NAMES_ALL: readonly AppearanceViewName[] = APPEARANCE_VIEW_NAMES

/** 电路符号白名单（供工具枚举复用）。 */
export const CIRCUIT_SYMBOL_KIND_NAMES: readonly CircuitSymbolKind[] = CIRCUIT_SYMBOL_KINDS
