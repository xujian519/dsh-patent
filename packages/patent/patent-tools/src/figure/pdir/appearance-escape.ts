/**
 * M1-3 图型插件：外观设计 `appearance.view`，以及 escape hatch `dot.raw` 与
 * `template.generic`。
 *
 * 外观编译把调用方矢量片段写成自包含的 `data:image/svg+xml;base64` 来源引用，
 * 使 PDIR-S 在没有案件存储的纯编译阶段也能被投影回原片段并重算完整 SHA-256。
 * Escape hatch 图型只保存旧通路的 opaque 内容，并在插件上标记 `escapeHatch: true`。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/appearance-escape
 */

import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  DrawingView,
  PdirFigure,
  SourceContentRef,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { APPEARANCE_VIEW_NAMES } from '../appearance-view-sheet.ts'
import { DIAGRAM_TEMPLATE_NAMES, findFileReferenceAttribute } from '../dot-builder.ts'
import type {
  FigureTypeCompileRequest,
  FigureTypeCompileResult,
  FigureTypePayloadFor,
  FigureTypePlugin,
} from '../pdir.ts'
import {
  APPEARANCE_PAYLOAD_SCHEMA,
  type AppearancePayload,
  type AppearanceViewGeometry,
} from './payload-appearance.ts'
import {
  DOT_RAW_PAYLOAD_SCHEMA,
  TEMPLATE_GENERIC_PAYLOAD_SCHEMA,
} from './payload-escape-hatch.ts'
import { assertPayloadMatchesSchema } from './schema.ts'
import {
  buildFigure,
  evidenceIssue,
  inputRecord,
  optionalArray,
  optionalBoolean,
  optionalPositiveNumber,
  optionalString,
  primaryView,
  PdirCompileError,
  requireArray,
  requireEnum,
  requirePositiveNumber,
  requireRecord,
  requireString,
  viewAnnotations,
  viewName,
} from './shared.ts'

/** 外观设计图型的规范 id。 */
const APPEARANCE_TYPE = 'appearance.view'

/** 原始 DOT 的规范 id。 */
const DOT_RAW_TYPE = 'dot.raw'

/** 内置模板的规范 id。 */
const TEMPLATE_TYPE = 'template.generic'

/** 内联 SVG 片段的数据 URL 前缀；来源引用可自包含并被读取方重新解码。 */
export const INLINE_SVG_DATA_URL_PREFIX = 'data:image/svg+xml;base64,'

/** 一个外观单元格的归一输入。 */
type AppearanceCellInput = {
  readonly name: string
  readonly body: string
  readonly widthMm: number
  readonly heightMm: number
  readonly note?: string
}

/** 外观设计的归一输入。 */
type AppearanceInput = {
  readonly views: readonly AppearanceCellInput[]
  readonly extras: readonly AppearanceCellInput[]
  readonly captionFontMm?: number
  readonly firstAngle: boolean
}

/**
 * 读取外观单元格数组；基本视图名必须在六个可提交视图名内，名称不得重复。
 * @param record - `appearance_views` 输入对象。
 * @param field - `views` 或 `extras`。
 * @param required - 是否为必填数组。
 * @returns 归一后的单元格，顺序与输入一致。
 * @throws PdirCompileError 名称非法或重复、片段为空、尺寸非正时。
 */
function readAppearanceCells(
  record: Record<string, unknown>,
  field: 'views' | 'extras',
  required: boolean,
): readonly AppearanceCellInput[] {
  const raw = required ? requireArray(record, field, APPEARANCE_TYPE) : optionalArray(record, field, APPEARANCE_TYPE)
  if (required && raw.length === 0) {
    throw new PdirCompileError('invalid-input', '外观设计至少需要一个基本视图')
  }
  const seen = new Set<string>()
  return raw.map((entry, index) => {
    const cell = requireRecord(entry, APPEARANCE_TYPE, `${field} 第 ${String(index + 1)} 项`)
    const name = field === 'views'
      ? requireEnum(cell.name, APPEARANCE_VIEW_NAMES, 'name', APPEARANCE_TYPE)
      : requireString(cell, 'name', APPEARANCE_TYPE)
    if (name.trim() === '') {
      throw new PdirCompileError('invalid-input', `外观设计的 ${field} 名称不能为空`)
    }
    if (seen.has(name)) {
      throw new PdirCompileError('invalid-input', `外观设计的视图名称重复：${name}`)
    }
    seen.add(name)
    const body = requireString(cell, 'body', APPEARANCE_TYPE)
    if (body.trim() === '') {
      throw new PdirCompileError('invalid-input', `外观视图 ${name} 的矢量片段为空`)
    }
    const note = optionalString(cell, 'note', APPEARANCE_TYPE)
    return {
      name,
      body,
      widthMm: requirePositiveNumber(cell, 'width_mm', APPEARANCE_TYPE),
      heightMm: requirePositiveNumber(cell, 'height_mm', APPEARANCE_TYPE),
      ...(note === undefined ? {} : { note }),
    }
  })
}

/**
 * 读取并校验 `appearance_views` 输入。
 * @param record - 图型编译请求的完整输入对象。
 * @returns 归一后的视图、附加视图、字高与投影标记。
 * @throws PdirCompileError 输入字段缺失、类型不符或名称重复时。
 */
function readAppearance(record: Record<string, unknown>): AppearanceInput {
  const appearance = requireRecord(record.appearance_views, APPEARANCE_TYPE, 'appearance_views')
  const views = readAppearanceCells(appearance, 'views', true)
  const extras = readAppearanceCells(appearance, 'extras', false)
  const names = new Set(views.map(view => view.name))
  for (const extra of extras) {
    if (names.has(extra.name)) {
      throw new PdirCompileError('invalid-input', `外观设计的视图名称重复：${extra.name}`)
    }
  }
  const captionFontMm = optionalPositiveNumber(appearance, 'caption_font_mm', APPEARANCE_TYPE)
  // 还原字段不入 payload，但仍在 JSON 边界校验，避免非法值被静默丢弃。
  optionalPositiveNumber(appearance, 'cell_mm', APPEARANCE_TYPE)
  optionalPositiveNumber(appearance, 'caption_gap_mm', APPEARANCE_TYPE)
  optionalPositiveNumber(appearance, 'padding_mm', APPEARANCE_TYPE)
  const firstAngle = optionalBoolean(appearance, 'first_angle', APPEARANCE_TYPE) ?? true
  return {
    views,
    extras,
    ...(captionFontMm === undefined ? {} : { captionFontMm }),
    firstAngle,
  }
}

/**
 * 把调用方矢量片段写成自包含来源引用。
 * @param body - 毫米坐标 SVG 片段。
 * @returns `data:image/svg+xml;base64` 引用与片段完整 SHA-256。
 */
function inlineSvgContent(body: string): SourceContentRef {
  return {
    ref: `${INLINE_SVG_DATA_URL_PREFIX}${Buffer.from(body, 'utf8').toString('base64')}`,
    sha256: sha256Hex(body),
    mediaType: 'image/svg+xml',
  }
}

/**
 * 从来源引用读回内联矢量片段并核对完整摘要。
 * @param source - 视图来源引用。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 字段说明。
 * @returns 原始片段。
 * @throws PdirCompileError 来源不是内联 SVG 或摘要不符时。
 */
export function readInlineSvgBody(source: SourceContentRef, typeId: string, what: string): string {
  return inlineSvgBody(source, typeId, what)
}

/**
 * 从来源引用读回内联矢量片段并核对完整摘要。
 * @param source - 视图来源引用。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 字段说明。
 * @returns 原始片段。
 * @throws PdirCompileError 来源不是内联 SVG 或摘要不符时。
 */
function inlineSvgBody(source: SourceContentRef, typeId: string, what: string): string {
  if (source.mediaType !== 'image/svg+xml' || !source.ref.startsWith(INLINE_SVG_DATA_URL_PREFIX)) {
    throw new PdirCompileError('invalid-pdir', `${typeId} 的${what}不是内联 SVG 片段`)
  }
  const body = Buffer.from(source.ref.slice(INLINE_SVG_DATA_URL_PREFIX.length), 'base64').toString('utf8')
  if (sha256Hex(body) !== source.sha256) {
    throw new PdirCompileError('invalid-pdir', `${typeId} 的${what}内容摘要不符`)
  }
  return body
}

/** 为每个视图注记建立视图 id 到文字的映射。 */
function viewNotes(figure: PdirFigure, typeId: string): ReadonlyMap<string, string> {
  const notes = new Map<string, string>()
  for (const annotation of figure.annotations) {
    if (annotation.kind !== 'text' || annotation.target.kind !== 'view' || annotation.text === undefined) continue
    const key = annotation.target.viewId as string
    if (notes.has(key)) {
      throw new PdirCompileError('invalid-pdir', `${typeId} 的视图 ${key} 有多条文字注释，无法还原单一 note`)
    }
    notes.set(key, annotation.text)
  }
  return notes
}

/** 把外观设计旧输入编译为 PDIR-S。 */
function compileAppearance(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, APPEARANCE_TYPE)
  const input = readAppearance(record)
  const views = input.views.map((view, index): DrawingView => ({
    id: brandString<ViewId>(`view:${request.figureId}:appearance:${String(index)}`),
    kind: 'primary',
    name: view.name,
    evidence: [],
    projection: 'first-angle',
    sourceContent: inlineSvgContent(view.body),
  }))
  const extras = input.extras.map((extra, index): DrawingView => ({
    id: brandString<ViewId>(`view:${request.figureId}:extra:${String(index)}`),
    kind: 'auxiliary',
    name: extra.name,
    evidence: [],
    projection: 'first-angle',
    sourceContent: inlineSvgContent(extra.body),
  }))
  const annotations: Annotation[] = []
  input.views.forEach((view, index) => {
    const note = view.note?.trim() ?? ''
    if (note === '') return
    const viewId = (views[index] as DrawingView).id
    const id = brandString<AnnotationId>(`ann:${request.figureId}:note:${String(index)}`)
    annotations.push({
      id,
      groupId: brandString<AnnotationGroupId>(id),
      kind: 'text',
      target: { kind: 'view', viewId },
      text: note,
      evidence: [],
    })
  })
  const payload: AppearancePayload = {
    version: 1,
    appearance: {
      views: input.views.map(view => ({ widthMm: view.widthMm, heightMm: view.heightMm })),
      extras: input.extras.map(extra => ({ widthMm: extra.widthMm, heightMm: extra.heightMm })),
      ...(input.captionFontMm === undefined ? {} : { captionFontMm: input.captionFontMm }),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  if (!input.firstAngle) {
    issues.push({
      code: 'unsupported',
      message: '外观视图输入请求第三角投影；PDIR-S 只表达第一角投影，旧通路投影将按第一角输出。',
      severity: 'advisory',
      figureId: request.figureId,
    })
  }
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: APPEARANCE_TYPE,
      view: views[0] as DrawingView,
      views: [...views, ...extras],
      componentIds: [],
      relationIds: [],
      payload,
      annotations,
      issues,
    }),
    components: [],
    relations: [],
    issues,
  }
}

/**
 * 把一个落版单元格投影为旧输入条目。
 * @param view - 视图对象。
 * @param geometry - payload 中的原始尺寸。
 * @param note - 视图注记；附加视图传 undefined。
 * @returns 旧输入单元格。
 * @throws PdirCompileError 视图缺少名称或来源时。
 */
function projectAppearanceCell(
  view: DrawingView,
  geometry: AppearanceViewGeometry,
  note: string | undefined,
): Record<string, JsonValue> {
  if (view.name === undefined || view.sourceContent === undefined) {
    throw new PdirCompileError('invalid-pdir', `外观设计视图 ${String(view.id)} 缺少名称或矢量来源`)
  }
  return {
    name: view.name,
    body: inlineSvgBody(view.sourceContent, APPEARANCE_TYPE, `视图 ${view.name} 的矢量来源`),
    width_mm: geometry.widthMm,
    height_mm: geometry.heightMm,
    ...(note === undefined ? {} : { note }),
  }
}

/** 把 PDIR-S 外观图节点投影回旧工具输入。 */
function projectAppearance(figure: PdirFigure): JsonValue {
  assertPayloadMatchesSchema(APPEARANCE_PAYLOAD_SCHEMA, figure.payload, APPEARANCE_TYPE)
  const payload = figure.payload as AppearancePayload
  const baseCount = payload.appearance.views.length
  const extraCount = payload.appearance.extras.length
  if (figure.views.length !== baseCount + extraCount) {
    throw new PdirCompileError('invalid-pdir', 'appearance.view 的 payload 视图数与图视图数不符')
  }
  const baseViews = figure.views.slice(0, baseCount)
  const extraViews = figure.views.slice(baseCount)
  const notes = viewNotes(figure, APPEARANCE_TYPE)
  const views = baseViews.map((view, index) => projectAppearanceCell(
    view,
    payload.appearance.views[index] as AppearanceViewGeometry,
    notes.get(view.id as string),
  ))
  const extras = extraViews.map((view, index) => projectAppearanceCell(
    view,
    payload.appearance.extras[index] as AppearanceViewGeometry,
    undefined,
  ))
  const appearance: Record<string, JsonValue> = { views }
  if (extras.length > 0) appearance.extras = extras
  if (payload.appearance.captionFontMm !== undefined) appearance.caption_font_mm = payload.appearance.captionFontMm
  return { figure_type: 'appearance_view', appearance_views: appearance }
}

/** 把原始 DOT 旧输入编译为 PDIR-S。 */
function compileDotRaw(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, DOT_RAW_TYPE)
  const dot = requireString(record, 'dot', DOT_RAW_TYPE)
  if (dot.trim() === '') throw new PdirCompileError('invalid-input', 'raw_dot 需要 dot 内容')
  const fileReference = findFileReferenceAttribute(dot)
  if (fileReference !== undefined) {
    throw new PdirCompileError(
      'invalid-input',
      `raw_dot 含文件引用属性 ${fileReference}=：附图必须自包含，DOT 不得引用宿主文件`,
    )
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: DOT_RAW_TYPE,
      view: primaryView(request.figureId, viewName(record, '原始 DOT', DOT_RAW_TYPE)),
      componentIds: [],
      relationIds: [],
      payload: { version: 1, dot },
      annotations: viewAnnotations(request.figureId, record, DOT_RAW_TYPE),
      issues,
    }),
    components: [],
    relations: [],
    issues,
  }
}

/** 把 PDIR-S escape hatch 节点投影回原始 DOT 输入。 */
function projectDotRaw(figure: PdirFigure): JsonValue {
  assertPayloadMatchesSchema(DOT_RAW_PAYLOAD_SCHEMA, figure.payload, DOT_RAW_TYPE)
  const payload = figure.payload as FigureTypePayloadFor<'dot.raw'>
  return { figure_type: 'raw_dot', dot: payload.dot }
}

/** 把内置模板旧输入编译为 PDIR-S。 */
function compileTemplate(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, TEMPLATE_TYPE)
  const template = requireEnum(record.template, DIAGRAM_TEMPLATE_NAMES, 'template', TEMPLATE_TYPE)
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: TEMPLATE_TYPE,
      view: primaryView(request.figureId, viewName(record, '内置模板', TEMPLATE_TYPE)),
      componentIds: [],
      relationIds: [],
      payload: { version: 1, template },
      annotations: viewAnnotations(request.figureId, record, TEMPLATE_TYPE),
      issues,
    }),
    components: [],
    relations: [],
    issues,
  }
}

/** 把 PDIR-S escape hatch 节点投影回内置模板输入。 */
function projectTemplate(figure: PdirFigure): JsonValue {
  assertPayloadMatchesSchema(TEMPLATE_GENERIC_PAYLOAD_SCHEMA, figure.payload, TEMPLATE_TYPE)
  const payload = figure.payload as FigureTypePayloadFor<'template.generic'>
  return { figure_type: 'template', template: payload.template }
}

/** 外观设计插件。 */
export const APPEARANCE_PLUGIN: FigureTypePlugin<'appearance.view'> = {
  typeId: APPEARANCE_TYPE,
  version: 1,
  payloadSchema: APPEARANCE_PAYLOAD_SCHEMA,
  compile: compileAppearance,
  projectLegacy: projectAppearance,
}

/** 原始 DOT escape hatch 插件。 */
export const DOT_RAW_PLUGIN: FigureTypePlugin<'dot.raw'> = {
  typeId: DOT_RAW_TYPE,
  version: 1,
  payloadSchema: DOT_RAW_PAYLOAD_SCHEMA,
  compile: compileDotRaw,
  projectLegacy: projectDotRaw,
  escapeHatch: true,
}

/** 内置模板 escape hatch 插件。 */
export const TEMPLATE_GENERIC_PLUGIN: FigureTypePlugin<'template.generic'> = {
  typeId: TEMPLATE_TYPE,
  version: 1,
  payloadSchema: TEMPLATE_GENERIC_PAYLOAD_SCHEMA,
  compile: compileTemplate,
  projectLegacy: projectTemplate,
  escapeHatch: true,
}

/** 只允许旧通路投影的 escape hatch 插件。 */
export const ESCAPE_HATCH_PLUGINS = [DOT_RAW_PLUGIN, TEMPLATE_GENERIC_PLUGIN] as const

/** M1-3 登记的全部图型插件。 */
export const APPEARANCE_ESCAPE_PLUGINS = [APPEARANCE_PLUGIN, ...ESCAPE_HATCH_PLUGINS] as const
