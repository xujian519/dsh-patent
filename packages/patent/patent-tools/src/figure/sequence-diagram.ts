/**
 * 时序图（序列图）SVG 生成（纯函数，无 IO）。
 *
 * 软件/算法类专利用时序图表达模块之间的消息交互：顶部一列参与者盒，盒底引出
 * 竖直生命线，消息画成两端落在生命线上的水平箭线（同步实心箭头 / 返回虚线箭头 /
 * 异步空心箭头），需要时在目标参与者的生命线上叠画激活条。《专利审查指南》
 * 第一部分第一章 4.3 规定附图用黑墨线条绘制、不得着色，且「流程图、框图应当
 * 作为附图，并应当在其框内给出必要的文字和符号」，故参与者名写在盒内、消息名
 * 写在箭线上方，全图只有 `#000000` 一种颜色。生命线用细实线而非虚线：该部分把
 * 虚线留给不可见轮廓，虚线生命线会被误读为轮廓线。
 *
 * 片段约定见 {@link VectorFigureSpec}：坐标单位为毫米，外壳 `<g>` 已给出描边与
 * 填充默认值，文本元素自带 `fill="#000000" stroke="none"`。
 *
 * @module @deepseek-ai/dsh-patent-tools/figure/sequence-diagram
 */

import { VectorFigureError, escapeXmlAttribute, fmt } from './vector-figure.ts'
import type { VectorFigureSpec } from './vector-figure.ts'
import { renderVectorLayout } from './vector-layout.ts'
import type { LayoutAnchor, LayoutOwnerKey, VectorLayout, VectorPrimitive } from './vector-layout.ts'
import { resolveDrawingStyle } from './style.ts'
import type { ResolvedStyle } from './drawing-style.ts'
import type { ComponentId, FigureId, RelationId, ViewId } from '@deepseek-ai/dsh-patent-core'

/** 生命线上的参与者（模块/角色）。 */
type SequenceParticipant = {
  id: string
  /** 参与者在图面上的名字（简短中文或全大写缩写）。 */
  label: string
}

/** 消息类型：'sync' 实线实心箭头 | 'return' 虚线箭头 | 'async' 实线空心箭头。 */
type MessageKind = 'sync' | 'return' | 'async'

/** 一条消息（箭线）。 */
export type SequenceMessage = {
  from: string
  to: string
  /** 消息名（简短，写在箭线上方）。 */
  label: string
  /** 消息类型：'sync' 实线实心箭头 | 'return' 虚线箭头 | 'async' 实线空心箭头，默认 'sync'。 */
  kind?: MessageKind
  /** 该消息是否在目标参与者上画激活条（细长矩形），默认 false。 */
  activate?: boolean
}

/** 时序图输入。 */
export type SequenceDiagramInput = {
  participants: readonly SequenceParticipant[]
  messages: readonly SequenceMessage[]
  /** 参与者盒宽（毫米），默认 30；盒高默认 8。 */
  boxWidthMm?: number
  /** 每条消息的垂直间距（毫米），默认 10。 */
  messageSpacingMm?: number
  /** 画布留白（毫米），默认 5。 */
  paddingMm?: number
}

/** 参与者盒默认宽度（毫米）。 */
const DEFAULT_BOX_WIDTH_MM = 30

/** 参与者盒高度（毫米）。 */
const BOX_HEIGHT_MM = 8

/** 相邻参与者盒的水平净距（毫米）：留出写箭线、箭头与消息名的横向空间。 */
const PARTICIPANT_GAP_MM = 12

/** 消息的默认垂直间距（毫米）。 */
const DEFAULT_MESSAGE_SPACING_MM = 10

/** 画布默认留白（毫米）。 */
const DEFAULT_PADDING_MM = 5

/** 激活条宽度（毫米）。 */
const ACTIVATION_BAR_WIDTH_MM = 2

/** 箭头长度（毫米）：自箭尖向箭尾量取，箭线画到箭尾为止。 */
const ARROW_HEAD_LENGTH_MM = 3

/** 箭头半宽（毫米）。 */
const ARROW_HEAD_HALF_WIDTH_MM = 1.2

/** 返回消息的虚线样式（毫米）：线段 1.5、间隔 1。 */
const RETURN_DASH_PATTERN = '1.5 1'

/** 文字基线相对其垂直中线的偏移（字号比例）：替代渲染器支持不一的 dominant-baseline。 */
const TEXT_MID_RATIO = 0.35

/** 消息名基线到箭线的间距（毫米）：保证文字不压线。 */
const MESSAGE_LABEL_GAP_MM = 1.2

/** 参与者数量上限。 */
const MAX_PARTICIPANTS = 50

/** 消息数量上限。 */
const MAX_MESSAGES = 500

/** 图面文字转义：文本节点与属性值所需转义的字符集相同（&、<、>、"）。 */
const escapeText = escapeXmlAttribute

/** 箭头样式：实心与否、虚线与否各自独立。 */
type ArrowStyle = { filled: boolean; dashed: boolean }

/** 各消息类型的箭头样式；键集即合法类型清单。 */
const ARROW_STYLES: Record<MessageKind, ArrowStyle> = {
  sync: { filled: true, dashed: false },
  return: { filled: true, dashed: true },
  async: { filled: false, dashed: false },
}

/** 合法消息类型清单（自样式表派生，避免两处清单漂移）。 */
const MESSAGE_KINDS: ReadonlySet<string> = new Set(Object.keys(ARROW_STYLES))

/** 参与者列：生命线横坐标（毫米）与图面名字。 */
type Column = { x: number; label: string }

/**
 * 校验参与者并收集 id。
 * @param participants - 参与者列表。
 * @returns 参与者 id 集合（消息端点存在性据此判断）。
 * @throws VectorFigureError('empty_input') 参与者列表为空时。
 * @throws VectorFigureError('invalid_input') id 或名字为空、id 重复或数量超上限时。
 */
function collectParticipantIds(participants: readonly SequenceParticipant[]): ReadonlySet<string> {
  if (participants.length === 0) {
    throw new VectorFigureError('empty_input', '时序图的参与者列表为空')
  }
  if (participants.length > MAX_PARTICIPANTS) {
    throw new VectorFigureError('invalid_input', `参与者数量超上限（${MAX_PARTICIPANTS}）：${participants.length}`)
  }
  const ids = new Set<string>()
  for (const [position, participant] of participants.entries()) {
    const id = participant.id.trim()
    if (id === '') {
      throw new VectorFigureError('invalid_input', `参与者 id 不能为空（第 ${position + 1} 项）`)
    }
    if (participant.label.trim() === '') {
      throw new VectorFigureError('invalid_input', `参与者 "${id}" 的名字不能为空`)
    }
    if (ids.has(id)) {
      throw new VectorFigureError('invalid_input', `参与者 id 重复：${id}`)
    }
    ids.add(id)
  }
  return ids
}

/**
 * 校验消息：端点已声明、不支持自环、消息名非空、类型合法、数量不超上限。
 * @param messages - 消息列表。
 * @param ids - {@link collectParticipantIds} 的参与者 id 集合。
 * @throws VectorFigureError('invalid_input') 任一消息非法时。
 */
function validateMessages(messages: readonly SequenceMessage[], ids: ReadonlySet<string>): void {
  if (messages.length > MAX_MESSAGES) {
    throw new VectorFigureError('invalid_input', `消息数量超上限（${MAX_MESSAGES}）：${messages.length}`)
  }
  for (const [position, message] of messages.entries()) {
    const order = position + 1
    // 参与者 id 一律按去空白后的形式比对（{@link collectParticipantIds} 亦按此建档）。
    const from = message.from.trim()
    const to = message.to.trim()
    if (!ids.has(from)) {
      throw new VectorFigureError('invalid_input', `第 ${order} 条消息的起点不是已声明的参与者：${from}`)
    }
    if (!ids.has(to)) {
      throw new VectorFigureError('invalid_input', `第 ${order} 条消息的终点不是已声明的参与者：${to}`)
    }
    if (from === to) {
      throw new VectorFigureError('invalid_input', `第 ${order} 条消息的起点与终点相同，不支持自环：${from}`)
    }
    if (message.label.trim() === '') {
      throw new VectorFigureError('invalid_input', `第 ${order} 条消息的名字不能为空`)
    }
    if (message.kind !== undefined && !MESSAGE_KINDS.has(message.kind)) {
      throw new VectorFigureError('invalid_input', `第 ${order} 条消息的类型非法：${message.kind}`)
    }
  }
}

/**
 * 解析毫米尺寸选项。
 * @param value - 调用方给出的选项值；undefined 取默认值。
 * @param fallback - 默认值。
 * @param name - 选项名（写入错误消息）。
 * @returns 解析后的选项值。
 * @throws VectorFigureError('invalid_input') 解析结果非正或非有限时。
 */
function positiveOption(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isFinite(resolved) || resolved <= 0) {
    throw new VectorFigureError('invalid_input', `${name} 必须为正有限数：${resolved}`)
  }
  return resolved
}

/** 第 position 列参与者盒中心的横坐标（毫米）。 */
function centerX(position: number, boxWidthMm: number, paddingMm: number): number {
  return paddingMm + position * (boxWidthMm + PARTICIPANT_GAP_MM) + boxWidthMm / 2
}

/** 取参与者列；id 已由 {@link validateMessages} 校验存在，此处仅收窄类型。 */
function columnOf(columns: ReadonlyMap<string, Column>, id: string): Column {
  return columns.get(id.trim()) as Column
}

/** 生命线图元：自参与者盒底边向下延伸的细实线。 */
function lifelineFragment(x: number, topY: number, bottomY: number, metrics: SequenceMetrics, owner?: LayoutOwnerKey): VectorPrimitive {
  return {
    kind: 'line',
    x1: x,
    y1: topY,
    x2: x,
    y2: bottomY,
    extra: `stroke="#000000" stroke-width="${fmt(metrics.thinStroke)}"`,
    ...(owner === undefined ? {} : { owner }),
    role: 'edge',
  }
}

/** 参与者盒图元：实线矩形与盒内居中的名字。 */
function participantFragment(
  x: number,
  boxWidthMm: number,
  topY: number,
  label: string,
  metrics: SequenceMetrics,
  owner?: LayoutOwnerKey,
): VectorPrimitive[] {
  const textY = topY + BOX_HEIGHT_MM / 2 + TEXT_MID_RATIO * metrics.fontMm
  const owned = owner === undefined ? {} : { owner }
  return [
    {
      kind: 'rect',
      x: x - boxWidthMm / 2,
      y: topY,
      width: boxWidthMm,
      height: BOX_HEIGHT_MM,
      extra: `fill="none" stroke="#000000" stroke-width="${fmt(metrics.mainStroke)}"`,
      ...owned,
      role: 'symbol',
    },
    {
      kind: 'text',
      x,
      y: textY,
      text: label,
      markup: escapeText(label),
      extra: `text-anchor="middle" fill="#000000" stroke="none" font-size="${fmt(metrics.fontMm)}"`,
      ...owned,
      role: 'numeral',
    },
  ]
}

/** 激活条图元：目标生命线上覆盖该消息行上下各半格的细长矩形。 */
function activationBarFragment(
  x: number,
  y: number,
  messageSpacingMm: number,
  metrics: SequenceMetrics,
  owner?: LayoutOwnerKey,
): VectorPrimitive {
  return {
    kind: 'rect',
    x: x - ACTIVATION_BAR_WIDTH_MM / 2,
    y: y - messageSpacingMm / 2,
    width: ACTIVATION_BAR_WIDTH_MM,
    height: messageSpacingMm,
    extra: `fill="none" stroke="#000000" stroke-width="${fmt(metrics.thinStroke)}"`,
    ...(owner === undefined ? {} : { owner }),
    role: 'decoration',
  }
}

/** 一张时序图使用的线宽与字号；由解析后的体例给出。 */
type SequenceMetrics = {
  readonly mainStroke: number
  readonly thinStroke: number
  readonly fontMm: number
}

/** 一条消息的图元：箭线（箭尾止于箭头底边）、箭头与箭线上方居中的消息名。 */
function messageFragment(
  x1: number,
  x2: number,
  y: number,
  kind: MessageKind,
  label: string,
  metrics: SequenceMetrics,
  owner?: LayoutOwnerKey,
): VectorPrimitive[] {
  const style = ARROW_STYLES[kind]
  const baseX = x2 - (x2 > x1 ? 1 : -1) * ARROW_HEAD_LENGTH_MM
  const dash = style.dashed ? ` stroke-dasharray="${RETURN_DASH_PATTERN}"` : ''
  const owned = owner === undefined ? {} : { owner }
  return [
    {
      kind: 'line',
      x1,
      y1: y,
      x2: baseX,
      y2: y,
      extra: `stroke="#000000" stroke-width="${fmt(metrics.mainStroke)}"${dash}`,
      ...owned,
      role: 'edge',
    },
    {
      kind: 'polygon',
      points: [
        { x: x2, y },
        { x: baseX, y: y - ARROW_HEAD_HALF_WIDTH_MM },
        { x: baseX, y: y + ARROW_HEAD_HALF_WIDTH_MM },
      ],
      extra: `fill="${style.filled ? '#000000' : 'none'}" stroke="#000000" stroke-width="${fmt(metrics.thinStroke)}"`,
      ...owned,
      role: 'symbol',
    },
    {
      kind: 'text',
      x: (x1 + x2) / 2,
      y: y - MESSAGE_LABEL_GAP_MM,
      text: label,
      markup: escapeText(label),
      extra: `text-anchor="middle" fill="#000000" stroke="none" font-size="${fmt(metrics.fontMm)}"`,
      ...owned,
      role: 'numeral',
    },
  ]
}

/**
 * 由参与者与消息构造时序图布局。
 *
 * 给出 `associations` 时按输入顺序标注参与者与消息的归属，并记录参与者盒中心
 * 作为该视图下的部件锚点；旧 SVG 通路不填。
 * @param input - 参与者、消息与画布选项。
 * @param associations - 可选的 PDIR 关联表。
 * @returns 毫米画布、图元、图面词语与（给出关联表时的）锚点。
 * @throws VectorFigureError('empty_input') 参与者列表为空时。
 * @throws VectorFigureError('invalid_input') 参与者/消息字段非法、id 重复、消息端点未声明、自环、类型非法、数量超上限或尺寸选项非正时。
 */
export function layoutSequenceDiagram(
  input: SequenceDiagramInput,
  associations?: SequenceLayoutAssociations,
  style?: ResolvedStyle,
): VectorLayout {
  const resolved = style ?? resolveDrawingStyle({ office: 'cnipa', typeId: 'software.sequence' })
  const metrics: SequenceMetrics = {
    mainStroke: resolved.style.lineWidthsMm.outline,
    thinStroke: resolved.style.lineWidthsMm.thin,
    fontMm: resolved.style.fonts.bodyMm,
  }
  const ids = collectParticipantIds(input.participants)
  const boxWidthMm = positiveOption(input.boxWidthMm, DEFAULT_BOX_WIDTH_MM, 'boxWidthMm')
  const messageSpacingMm = positiveOption(input.messageSpacingMm, DEFAULT_MESSAGE_SPACING_MM, 'messageSpacingMm')
  const paddingMm = positiveOption(input.paddingMm, DEFAULT_PADDING_MM, 'paddingMm')
  validateMessages(input.messages, ids)

  const columns = new Map<string, Column>()
  const columnList: Column[] = []
  input.participants.forEach((participant, position) => {
    const column: Column = { x: centerX(position, boxWidthMm, paddingMm), label: participant.label.trim() }
    columns.set(participant.id.trim(), column)
    columnList.push(column)
  })
  const componentOwner = (index: number): LayoutOwnerKey | undefined =>
    associations === undefined ? undefined : { kind: 'component', index }
  const relationOwner = (index: number): LayoutOwnerKey | undefined =>
    associations === undefined ? undefined : { kind: 'relation', index }

  const boxTop = paddingMm
  const boxBottom = boxTop + BOX_HEIGHT_MM
  // 生命线纵向盖住全部消息行，并下探半格留出收尾余量；无消息时至少一格。
  const lifelineBottom = boxBottom
    + Math.max(input.messages.length, 1) * messageSpacingMm
    + messageSpacingMm / 2
  const primitives: VectorPrimitive[] = [
    ...columnList.map((column, index) => lifelineFragment(column.x, boxBottom, lifelineBottom, metrics, componentOwner(index))),
    ...columnList.flatMap((column, index) =>
      participantFragment(column.x, boxWidthMm, boxTop, column.label, metrics, componentOwner(index)),
    ),
  ]
  for (const [position, message] of input.messages.entries()) {
    const y = boxBottom + (position + 1) * messageSpacingMm
    const target = columnOf(columns, message.to)
    const targetIndex = input.participants.findIndex(participant => participant.id.trim() === message.to.trim())
    // 激活条先入图元表：箭线随后覆盖在其上，避免条边压住箭头。
    if (message.activate === true) {
      primitives.push(activationBarFragment(target.x, y, messageSpacingMm, metrics, componentOwner(targetIndex)))
    }
    primitives.push(...messageFragment(
      columnOf(columns, message.from).x,
      target.x,
      y,
      message.kind ?? 'sync',
      message.label.trim(),
      metrics,
      relationOwner(position),
    ))
  }

  const widthMm = 2 * paddingMm
    + columnList.length * boxWidthMm
    + (columnList.length - 1) * PARTICIPANT_GAP_MM
  const heightMm = lifelineBottom + paddingMm
  const labels = [
    ...columnList.map(column => column.label),
    ...input.messages.map(message => message.label.trim()),
  ]
  const anchors: LayoutAnchor[] = associations === undefined
    ? []
    : columnList.map((column, index) => ({ owner: { kind: 'component', index }, x: column.x, y: boxTop + BOX_HEIGHT_MM / 2 }))
  return {
    widthMm,
    heightMm,
    strokeWidthMm: resolved.style.lineWidthsMm.outline,
    primitives,
    labels,
    ...(associations === undefined ? {} : { anchors }),
  }
}

/**
 * 构建时序图矢量片段：布局后用共用序列化器生成旧 SVG 规格。
 * @param input - 参与者、消息与画布选项。
 * @returns 毫米画布尺寸、SVG 片段与图面词语。
 * @throws VectorFigureError 布局校验不通过时。
 */
export function buildSequenceDiagram(input: SequenceDiagramInput, style?: ResolvedStyle): VectorFigureSpec {
  return renderVectorLayout(layoutSequenceDiagram(input, undefined, style))
}

/** Solver 提供方需要的 PDIR 关联表。 */
export type SequenceLayoutAssociations = {
  readonly viewId: ViewId
  readonly figureId: FigureId
  readonly componentIds: readonly ComponentId[]
  readonly relationIds: readonly RelationId[]
}
