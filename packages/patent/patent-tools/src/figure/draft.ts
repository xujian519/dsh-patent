/**
 * 附图草稿状态：结构化输入、修订号守卫、定稿与重开。
 *
 * 草稿是轻量预演路线的状态对象，不写 PDIR 文档、验收记录或 receipt。每份图稿以
 * 图号唯一保存一份草稿：一次渲染生成一个修订号，调用方给出的基线修订号与当前
 * 修订号不符时拒绝（过期修订号）。定稿冻结当前修订号并记录附图页摘要；定稿后的
 * 修改开启下一个修订号并回到草稿状态，冻结记录保持不可变。
 * @module @deepseek-ai/dsh-patent-tools/figure/draft
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { errorMessage, isRecord } from '@deepseek-ai/dsh-value'
import { resolveDrawingType } from './registry.ts'

/** 草稿持久化版本；字段变化时递增。 */
export const FIGURE_DRAFT_VERSION = 1 as const

/** 完整摘要格式。 */
const SHA256_PATTERN = /^[0-9a-f]{64}$/u

/** 草稿生命周期状态。 */
export type FigureDraftStatus = 'draft' | 'finalized'

/** 草稿的结构化附图输入：可被 canonical JSON 序列化的对象。 */
export type FigureDraftInput = Readonly<Record<string, unknown>>

/** 一条草稿渲染检查发现。 */
export type FigureDraftFinding = {
  /** 检查标识，例如渲染复核或合规检查的规则名。 */
  readonly check: string
  /** 发现严重度。 */
  readonly severity: 'error' | 'warning' | 'info'
  /** 面向调用方的说明。 */
  readonly message: string
  /** 该规则缺少判不了的输入；仅 `info` 使用。 */
  readonly notAssessed?: boolean
}

/** 草稿渲染复核使用的判据快照；定稿与成文复核据此复现同一渲染检查。 */
export type FigureDraftRenderOptions = {
  /** 文字与图线净距（毫米）。 */
  readonly textClearanceMm?: number
  /** 字高下限（毫米）。 */
  readonly minFontMm?: number
  /** 源图标号净距目标（毫米）。 */
  readonly labelGapMm?: number
  /** 源图标号净距容差（毫米）。 */
  readonly labelGapToleranceMm?: number
}

/** 草稿落版指标快照；供形式合规在定稿与成文复核时重算字高与缩放判据。 */
export type FigureDraftPageMetrics = {
  /** 源图到页面的缩放比。 */
  readonly pageScale: number
  /** 落版后的图面字高（毫米）；未声明或未量测时缺省。 */
  readonly charHeightMm?: number
  /** 图形宽度（毫米）。 */
  readonly drawingWidthMm: number
  /** 图形高度（毫米）。 */
  readonly drawingHeightMm: number
  /** 落版后的图形宽度（毫米）。 */
  readonly placedWidthMm: number
  /** 落版后的图形高度（毫米）。 */
  readonly placedHeightMm: number
}

/**
 * 只保留已给出的渲染复核判据字段，省略缺省项。
 * @param options - 渲染复核判据候选值。
 * @returns 压缩后的渲染判据快照。
 */
export function renderCriteriaObject(options: {
  readonly textClearanceMm?: number | undefined
  readonly minFontMm?: number | undefined
  readonly labelGapMm?: number | undefined
  readonly labelGapToleranceMm?: number | undefined
}): FigureDraftRenderOptions {
  const { textClearanceMm, minFontMm, labelGapMm, labelGapToleranceMm } = options
  return {
    ...(textClearanceMm === undefined ? {} : { textClearanceMm }),
    ...(minFontMm === undefined ? {} : { minFontMm }),
    ...(labelGapMm === undefined ? {} : { labelGapMm }),
    ...(labelGapToleranceMm === undefined ? {} : { labelGapToleranceMm }),
  }
}

/**
 * 按图型文字净距与部署阈值组装草稿渲染复核判据。
 * @param textClearanceMm - 该图型的文字与图线净距（毫米）。
 * @param thresholds - 部署配置的复核阈值。
 * @returns 渲染复核判据快照。
 */
export function draftRenderOptions(
  textClearanceMm: number,
  thresholds: {
    readonly minFontMm?: number | undefined
    readonly leaderLabelGapMm?: number | undefined
    readonly leaderLabelGapToleranceMm?: number | undefined
  },
): FigureDraftRenderOptions {
  return renderCriteriaObject({
    textClearanceMm,
    minFontMm: thresholds.minFontMm,
    labelGapMm: thresholds.leaderLabelGapMm,
    labelGapToleranceMm: thresholds.leaderLabelGapToleranceMm,
  })
}

/** 草稿渲染时的合规上下文快照；随草稿状态持久化并写入定稿事实。 */
export type FigureDraftRenderContext = {
  /** 渲染时采用的全案附图总数。 */
  readonly figureCount: number
  /** 草稿页是否实际绘有图号。 */
  readonly hasCaption: boolean
  /** 落版指标。 */
  readonly metrics: FigureDraftPageMetrics
  /** 渲染复核判据。 */
  readonly renderOptions: FigureDraftRenderOptions
}

/** 一个修订号的渲染产物引用与检查结果。 */
export type FigureDraftRender = {
  /** 草稿 SVG 的 sha256 摘要。 */
  readonly svgDigest: string
  /** 预览 PNG 的路径。 */
  readonly previewPath: string
  /** 本次渲染的检查发现。 */
  readonly findings: readonly FigureDraftFinding[]
  /** 本次渲染的合规上下文；定稿与成文复核据此复现检查。 */
  readonly renderContext?: FigureDraftRenderContext
}

/** 一个已冻结修订号的附图页摘要。 */
export type FigureDraftFrozenRevision = {
  /** 冻结的修订号。 */
  readonly revision: number
  /** 该修订号附图页的 sha256 摘要。 */
  readonly pageDigest: string
}

/** 一份附图草稿的完整状态。 */
export type FigureDraft = {
  /** 持久化版本，固定为 {@link FIGURE_DRAFT_VERSION}。 */
  readonly version: typeof FIGURE_DRAFT_VERSION
  /** 所属案卷 id。 */
  readonly caseId: CaseId
  /** 图号，从 1 起。 */
  readonly figureNumber: number
  /** 规范图型 id。 */
  readonly typeId: DrawingTypeId
  /** 生命周期状态。 */
  readonly status: FigureDraftStatus
  /** 当前修订号，从 1 起单调递增。 */
  readonly revision: number
  /** 当前修订号的结构化附图输入。 */
  readonly input: FigureDraftInput
  /** 当前修订号草稿 SVG 的 sha256 摘要。 */
  readonly svgDigest: string
  /** 当前修订号预览 PNG 的路径。 */
  readonly previewPath: string
  /** 当前修订号的检查发现。 */
  readonly findings: readonly FigureDraftFinding[]
  /** 每个冻结修订号的附图页摘要，按修订号升序。 */
  readonly frozenRevisions: readonly FigureDraftFrozenRevision[]
  /** 当前修订号渲染时的合规上下文快照；旧草稿缺省。 */
  readonly renderContext?: FigureDraftRenderContext
}

/** 草稿失败分类。 */
export type FigureDraftErrorCode =
  | 'shape-invalid'
  | 'stale-revision'
  | 'invalid-transition'
  | 'io-failed'
  | 'conflict'

/** 草稿状态、存储或迁移不符合契约。 */
export class FigureDraftError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: FigureDraftErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigureDraftErrorCode, message: string) {
    super(message, code)
  }
}

/** 新建草稿的输入：案卷、图号、图型、结构化输入与首个修订号的渲染结果。 */
export type FigureDraftInit = {
  /** 所属案卷 id。 */
  readonly caseId: CaseId
  /** 图号，从 1 起。 */
  readonly figureNumber: number
  /** 规范图型 id。 */
  readonly typeId: DrawingTypeId
  /** 结构化附图输入。 */
  readonly input: FigureDraftInput
  /** 修订号 1 的渲染结果。 */
  readonly render: FigureDraftRender
}

/** 修改一次草稿的输入：基线修订号、新输入与新渲染结果。 */
export type FigureDraftRevisionChange = {
  /** 调用方读到的当前修订号。 */
  readonly expectedRevision: number
  /** 变更后的图型 id；省略时沿用当前图型。 */
  readonly typeId?: DrawingTypeId
  /** 变更后的结构化附图输入。 */
  readonly input: FigureDraftInput
  /** 新修订号的渲染结果。 */
  readonly render: FigureDraftRender
}

/** 定稿的输入：基线修订号与附图页摘要。 */
export type FigureDraftFinalizeChange = {
  /** 调用方读到的当前修订号。 */
  readonly expectedRevision: number
  /** 该修订号附图页的 sha256 摘要。 */
  readonly pageDigest: string
}

/** 草稿顶层字段。 */
const DRAFT_KEYS: ReadonlySet<string> = new Set([
  'version',
  'caseId',
  'figureNumber',
  'typeId',
  'status',
  'revision',
  'input',
  'svgDigest',
  'previewPath',
  'findings',
  'frozenRevisions',
  'renderContext',
])

/** 单条检查发现的字段。 */
const FINDING_KEYS: ReadonlySet<string> = new Set(['check', 'severity', 'message', 'notAssessed'])

/** 单个冻结修订号的字段。 */
const FROZEN_KEYS: ReadonlySet<string> = new Set(['revision', 'pageDigest'])

/** 渲染判据快照的字段。 */
const RENDER_OPTIONS_KEYS: ReadonlySet<string> = new Set(['textClearanceMm', 'minFontMm', 'labelGapMm', 'labelGapToleranceMm'])

/** 落版指标快照的字段。 */
const PAGE_METRICS_KEYS: ReadonlySet<string> = new Set([
  'pageScale',
  'charHeightMm',
  'drawingWidthMm',
  'drawingHeightMm',
  'placedWidthMm',
  'placedHeightMm',
])

/** 合规上下文快照的字段。 */
const RENDER_CONTEXT_KEYS: ReadonlySet<string> = new Set(['figureCount', 'hasCaption', 'metrics', 'renderOptions'])

/**
 * 创建修订号 1 的草稿。
 * @param init - 案卷、图号、图型、结构化输入与渲染结果。
 * @returns 已校验的草稿状态。
 * @throws FigureDraftError 任一字段不合法。
 */
export function createFigureDraft(init: FigureDraftInit): FigureDraft {
  return readFigureDraft({
    version: FIGURE_DRAFT_VERSION,
    caseId: init.caseId,
    figureNumber: init.figureNumber,
    typeId: init.typeId,
    status: 'draft',
    revision: 1,
    input: init.input,
    svgDigest: init.render.svgDigest,
    previewPath: init.render.previewPath,
    findings: init.render.findings,
    frozenRevisions: [],
    ...(init.render.renderContext === undefined ? {} : { renderContext: init.render.renderContext }),
  })
}

/**
 * 以下一修订号渲染变更后的草稿；已定稿草稿回到草稿状态，冻结记录保持不可变。
 * @param draft - 当前草稿状态。
 * @param change - 基线修订号、变更后的输入与渲染结果。
 * @returns 修订号加一的草稿状态。
 * @throws FigureDraftError 基线修订号与当前修订号不符（`stale-revision`），或字段不合法。
 */
export function reviseFigureDraft(draft: FigureDraft, change: FigureDraftRevisionChange): FigureDraft {
  const current = readFigureDraft(draft)
  requireExpectedRevision(current, change.expectedRevision)
  return readFigureDraft({
    version: FIGURE_DRAFT_VERSION,
    caseId: current.caseId,
    figureNumber: current.figureNumber,
    typeId: change.typeId ?? current.typeId,
    status: 'draft',
    revision: current.revision + 1,
    input: change.input,
    svgDigest: change.render.svgDigest,
    previewPath: change.render.previewPath,
    findings: change.render.findings,
    frozenRevisions: current.frozenRevisions,
    ...(change.render.renderContext === undefined ? {} : { renderContext: change.render.renderContext }),
  })
}

/**
 * 冻结当前修订号并记录附图页摘要。
 * @param draft - 当前草稿状态；必须是草稿。
 * @param change - 基线修订号与附图页摘要。
 * @returns 已定稿的草稿状态，冻结记录追加当前修订号。
 * @throws FigureDraftError 基线修订号不符（`stale-revision`）、已定稿（`invalid-transition`）或摘要不合法。
 */
export function finalizeFigureDraft(draft: FigureDraft, change: FigureDraftFinalizeChange): FigureDraft {
  const current = readFigureDraft(draft)
  requireExpectedRevision(current, change.expectedRevision)
  if (current.status === 'finalized') {
    throw new FigureDraftError(
      'invalid-transition',
      `附图草稿修订号 ${current.revision} 已定稿；继续修改请用 reviseFigureDraft 开启新修订号`,
    )
  }
  return readFigureDraft({
    ...current,
    status: 'finalized',
    frozenRevisions: [...current.frozenRevisions, { revision: current.revision, pageDigest: change.pageDigest }],
  })
}

/**
 * 校验并读出草稿状态：未知字段、非法图型、损坏摘要与不一致的冻结记录都拒绝。
 * @param value - 来自持久化 JSON 或调用方的候选值。
 * @returns 已校验的草稿状态。
 * @throws FigureDraftError 字段不合法或状态不一致（`shape-invalid`）。
 */
export function readFigureDraft(value: unknown): FigureDraft {
  const record = requireRecord(value, 'FigureDraft')
  rejectUnknownKeys(record, DRAFT_KEYS, 'FigureDraft')
  if (record['version'] !== FIGURE_DRAFT_VERSION) {
    throw new FigureDraftError('shape-invalid', `FigureDraft.version 只接受 ${FIGURE_DRAFT_VERSION}：${String(record['version'])}`)
  }
  const caseId = requireText(record['caseId'], 'FigureDraft.caseId')
  const figureNumber = requirePositiveInteger(record['figureNumber'], 'FigureDraft.figureNumber')
  const typeId = requireDraftType(record['typeId'])
  const status = record['status']
  if (status !== 'draft' && status !== 'finalized') {
    throw new FigureDraftError('shape-invalid', `FigureDraft.status 只接受 draft 或 finalized：${String(status)}`)
  }
  const revision = requirePositiveInteger(record['revision'], 'FigureDraft.revision')
  const input = requireInput(record['input'])
  const svgDigest = requireSha256(record['svgDigest'], 'FigureDraft.svgDigest')
  const previewPath = requireText(record['previewPath'], 'FigureDraft.previewPath')
  const findings = readFindings(record['findings'])
  const frozenRevisions = readFrozenRevisions(record['frozenRevisions'], revision, status)
  const renderContext = record['renderContext'] === undefined
    ? undefined
    : readRenderContext(record['renderContext'])
  return {
    version: FIGURE_DRAFT_VERSION,
    caseId: brandString<CaseId>(caseId),
    figureNumber,
    typeId,
    status,
    revision,
    input,
    svgDigest,
    previewPath,
    findings,
    frozenRevisions,
    ...(renderContext === undefined ? {} : { renderContext }),
  }
}

/**
 * 校验调用方的基线修订号与当前修订号一致。
 * @param draft - 已校验的草稿。
 * @param expectedRevision - 调用方读到的修订号。
 * @throws FigureDraftError 两者不符（`stale-revision`）。
 */
function requireExpectedRevision(draft: FigureDraft, expectedRevision: number): void {
  if (!Number.isInteger(expectedRevision) || expectedRevision !== draft.revision) {
    throw new FigureDraftError(
      'stale-revision',
      `附图草稿修订号已变化：基线 ${String(expectedRevision)}，当前 ${draft.revision}`,
    )
  }
}

/**
 * 确认候选值是 JSON 对象。
 * @param value - 候选值。
 * @param label - 错误消息里的字段路径。
 * @returns 同一对象。
 * @throws FigureDraftError 不是对象（`shape-invalid`）。
 */
function requireRecord(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new FigureDraftError('shape-invalid', `${label} 必须是对象：${JSON.stringify(value)}`)
  }
  return value
}

/**
 * 拒绝契约之外的字段。
 * @param record - 已确认是对象的记录。
 * @param allowed - 契约字段集合。
 * @param label - 错误消息里的对象名。
 * @throws FigureDraftError 含未知字段（`shape-invalid`）。
 */
function rejectUnknownKeys(record: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new FigureDraftError('shape-invalid', `${label} 含未知字段：${key}`)
  }
}

/**
 * 读取必填文本并拒绝空白值。
 * @param value - 候选文本。
 * @param label - 错误消息里的字段路径。
 * @returns 原文本。
 * @throws FigureDraftError 不是非空字符串（`shape-invalid`）。
 */
function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new FigureDraftError('shape-invalid', `${label} 必须是非空字符串：${JSON.stringify(value)}`)
  }
  return value
}

/**
 * 读取完整 sha256 摘要。
 * @param value - 候选摘要。
 * @param label - 错误消息里的字段路径。
 * @returns 原摘要。
 * @throws FigureDraftError 不是 64 位小写十六进制（`shape-invalid`）。
 */
function requireSha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new FigureDraftError('shape-invalid', `${label} 必须是完整的 64 位小写十六进制摘要：${String(value)}`)
  }
  return value
}

/**
 * 读取正整数。
 * @param value - 候选数值。
 * @param label - 错误消息里的字段路径。
 * @returns 原数值。
 * @throws FigureDraftError 不是大于 0 的整数（`shape-invalid`）。
 */
function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new FigureDraftError('shape-invalid', `${label} 必须是大于 0 的整数：${String(value)}`)
  }
  return value
}

/**
 * 读取规范图型 id：未登记图型与旧图型名都拒绝。
 * @param value - `typeId` 字段。
 * @returns 规范图型 id。
 * @throws FigureDraftError 未登记或不是规范 id（`shape-invalid`）。
 */
function requireDraftType(value: unknown): DrawingTypeId {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new FigureDraftError('shape-invalid', 'FigureDraft.typeId 必须是非空图型 id')
  }
  const resolution = resolveDrawingType(value)
  if (!resolution.ok) {
    throw new FigureDraftError('shape-invalid', `FigureDraft.typeId 未登记：${resolution.message}`)
  }
  if (resolution.type.id !== value) {
    throw new FigureDraftError(
      'shape-invalid',
      `FigureDraft.typeId 使用了旧图型名 ${value}；必须写规范 id ${resolution.type.id}`,
    )
  }
  return resolution.type.id
}

/**
 * 读取结构化输入并确认可被 canonical JSON 序列化。
 * @param value - `input` 字段。
 * @returns 同一对象。
 * @throws FigureDraftError 不是对象或含不可序列化的值（`shape-invalid`）。
 */
function requireInput(value: unknown): FigureDraftInput {
  if (!isRecord(value)) {
    throw new FigureDraftError('shape-invalid', 'FigureDraft.input 必须是对象')
  }
  try {
    canonicalJson(value)
  } catch (error) {
    throw new FigureDraftError(
      'shape-invalid',
      `FigureDraft.input 必须是可序列化为 JSON 的对象：${errorMessage(error)}`,
    )
  }
  return value
}

/**
 * 读取检查发现列表。
 * @param value - `findings` 字段。
 * @returns 已校验的发现列表。
 * @throws FigureDraftError 不是数组或任一条不合法（`shape-invalid`）。
 */
function readFindings(value: unknown): readonly FigureDraftFinding[] {
  if (!Array.isArray(value)) {
    throw new FigureDraftError('shape-invalid', 'FigureDraft.findings 必须是数组')
  }
  return value.map((finding, index) => readFinding(finding, index))
}

/**
 * 读取一条检查发现。
 * @param value - 候选发现。
 * @param index - 在 `findings` 中的位置。
 * @returns 已校验的发现。
 * @throws FigureDraftError 字段不合法（`shape-invalid`）。
 */
function readFinding(value: unknown, index: number): FigureDraftFinding {
  const label = `FigureDraft.findings[${index}]`
  const record = requireRecord(value, label)
  rejectUnknownKeys(record, FINDING_KEYS, label)
  const check = requireText(record['check'], `${label}.check`)
  const severity = record['severity']
  if (severity !== 'error' && severity !== 'warning' && severity !== 'info') {
    throw new FigureDraftError('shape-invalid', `${label}.severity 只接受 error、warning 或 info：${String(severity)}`)
  }
  const message = requireText(record['message'], `${label}.message`)
  const notAssessed = record['notAssessed']
  if (notAssessed !== undefined && typeof notAssessed !== 'boolean') {
    throw new FigureDraftError('shape-invalid', `${label}.notAssessed 必须是布尔值：${JSON.stringify(notAssessed)}`)
  }
  return notAssessed === undefined ? { check, severity, message } : { check, severity, message, notAssessed }
}

/**
 * 读取渲染合规上下文快照。
 * @param value - `renderContext` 字段。
 * @returns 已校验的上下文快照。
 * @throws FigureDraftError 字段不合法（`shape-invalid`）。
 */
function readRenderContext(value: unknown): FigureDraftRenderContext {
  const record = requireRecord(value, 'FigureDraft.renderContext')
  rejectUnknownKeys(record, RENDER_CONTEXT_KEYS, 'FigureDraft.renderContext')
  const figureCount = requirePositiveInteger(record['figureCount'], 'FigureDraft.renderContext.figureCount')
  const hasCaption = record['hasCaption']
  if (typeof hasCaption !== 'boolean') {
    throw new FigureDraftError('shape-invalid', 'FigureDraft.renderContext.hasCaption 必须是布尔值')
  }
  const metrics = readPageMetrics(record['metrics'])
  const renderOptions = readRenderOptions(record['renderOptions'])
  return { figureCount, hasCaption, metrics, renderOptions }
}

/**
 * 读取落版指标快照。
 * @param value - `metrics` 字段。
 * @returns 已校验的落版指标。
 * @throws FigureDraftError 字段不合法（`shape-invalid`）。
 */
function readPageMetrics(value: unknown): FigureDraftPageMetrics {
  const label = 'FigureDraft.renderContext.metrics'
  const record = requireRecord(value, label)
  rejectUnknownKeys(record, PAGE_METRICS_KEYS, label)
  const pageScale = requireNonNegativeNumber(record['pageScale'], `${label}.pageScale`)
  if (pageScale <= 0) {
    throw new FigureDraftError('shape-invalid', `${label}.pageScale 必须是正数：${String(pageScale)}`)
  }
  const charHeightMm = record['charHeightMm']
  if (charHeightMm !== undefined && (typeof charHeightMm !== 'number' || !Number.isFinite(charHeightMm) || charHeightMm < 0)) {
    throw new FigureDraftError('shape-invalid', `${label}.charHeightMm 必须是非负有限数字`)
  }
  return {
    pageScale,
    ...(charHeightMm === undefined ? {} : { charHeightMm }),
    drawingWidthMm: requireNonNegativeNumber(record['drawingWidthMm'], `${label}.drawingWidthMm`),
    drawingHeightMm: requireNonNegativeNumber(record['drawingHeightMm'], `${label}.drawingHeightMm`),
    placedWidthMm: requireNonNegativeNumber(record['placedWidthMm'], `${label}.placedWidthMm`),
    placedHeightMm: requireNonNegativeNumber(record['placedHeightMm'], `${label}.placedHeightMm`),
  }
}

/**
 * 读取渲染复核判据快照。
 * @param value - `renderOptions` 字段。
 * @returns 已校验的渲染判据。
 * @throws FigureDraftError 字段不合法（`shape-invalid`）。
 */
function readRenderOptions(value: unknown): FigureDraftRenderOptions {
  const label = 'FigureDraft.renderContext.renderOptions'
  const record = requireRecord(value, label)
  rejectUnknownKeys(record, RENDER_OPTIONS_KEYS, label)
  const textClearanceMm = optionalDraftNumber(record['textClearanceMm'], `${label}.textClearanceMm`, false)
  const minFontMm = optionalDraftNumber(record['minFontMm'], `${label}.minFontMm`, true)
  const labelGapMm = optionalDraftNumber(record['labelGapMm'], `${label}.labelGapMm`, true)
  const labelGapToleranceMm = optionalDraftNumber(record['labelGapToleranceMm'], `${label}.labelGapToleranceMm`, false)
  return renderCriteriaObject({ textClearanceMm, minFontMm, labelGapMm, labelGapToleranceMm })
}

/**
 * 读取非负有限数字。
 * @param value - 候选值。
 * @param label - 错误消息里的字段路径。
 * @returns 原数值。
 * @throws FigureDraftError 不是非负有限数字（`shape-invalid`）。
 */
function requireNonNegativeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new FigureDraftError('shape-invalid', `${label} 必须是非负有限数字：${String(value)}`)
  }
  return value
}

/**
 * 读取可选的正数或非负数。
 * @param value - 候选值。
 * @param label - 错误消息里的字段路径。
 * @param positive - 为 true 时要求大于 0，否则允许 0。
 * @returns 数值或 undefined。
 * @throws FigureDraftError 数值不合法（`shape-invalid`）。
 */
function optionalDraftNumber(value: unknown, label: string, positive: boolean): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive ? value <= 0 : value < 0)) {
    const requirement = positive ? '正' : '非负'
    throw new FigureDraftError('shape-invalid', `${label} 必须是${requirement}有限数字：${JSON.stringify(value)}`)
  }
  return value
}

/**
 * 读取冻结修订号列表并核对它与当前状态一致。
 *
 * 冻结修订号必须严格递增且不大于当前修订号；已定稿草稿的最后一条冻结记录必须是
 * 当前修订号，草稿状态不得已冻结当前修订号。
 * @param value - `frozenRevisions` 字段。
 * @param revision - 当前修订号。
 * @param status - 当前生命周期状态。
 * @returns 已校验的冻结记录。
 * @throws FigureDraftError 列表不合法或与状态不一致（`shape-invalid`）。
 */
function readFrozenRevisions(
  value: unknown,
  revision: number,
  status: FigureDraftStatus,
): readonly FigureDraftFrozenRevision[] {
  if (!Array.isArray(value)) {
    throw new FigureDraftError('shape-invalid', 'FigureDraft.frozenRevisions 必须是数组')
  }
  const frozen: FigureDraftFrozenRevision[] = []
  let previous = 0
  for (const [index, entry] of value.entries()) {
    const label = `FigureDraft.frozenRevisions[${index}]`
    const record = requireRecord(entry, label)
    rejectUnknownKeys(record, FROZEN_KEYS, label)
    const frozenRevision = requirePositiveInteger(record['revision'], `${label}.revision`)
    const pageDigest = requireSha256(record['pageDigest'], `${label}.pageDigest`)
    if (frozenRevision <= previous) {
      throw new FigureDraftError('shape-invalid', `${label}.revision 必须按修订号严格递增：${frozenRevision}`)
    }
    if (frozenRevision > revision) {
      throw new FigureDraftError(
        'shape-invalid',
        `${label}.revision ${frozenRevision} 不能大于当前修订号 ${revision}`,
      )
    }
    previous = frozenRevision
    frozen.push({ revision: frozenRevision, pageDigest })
  }
  const last = frozen.at(-1)
  if (status === 'finalized' && last?.revision !== revision) {
    throw new FigureDraftError(
      'shape-invalid',
      `FigureDraft 已定稿但冻结记录不包含当前修订号 ${revision}`,
    )
  }
  if (status === 'draft' && last?.revision === revision) {
    throw new FigureDraftError(
      'shape-invalid',
      `FigureDraft 仍是草稿但冻结记录包含当前修订号 ${revision}`,
    )
  }
  return frozen
}
