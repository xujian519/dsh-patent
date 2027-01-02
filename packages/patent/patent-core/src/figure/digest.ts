/**
 * 附图证据链的 canonical JSON 与内容摘要。
 *
 * 摘要必须能由任何读取方从内容重算，所以序列化规则固定为：对象键按 UTF-16
 * 码元升序，数组保持原顺序，对象中值为 `undefined` 的键省略，数组中的
 * `undefined`、函数、符号、`bigint` 与非有限数值一律拒绝。数值沿用
 * `JSON.stringify` 的最短往返格式，`-0` 序列化为 `0`；调用方不得依赖负零。
 *
 * 自引用字段（`recordDigest`、`receiptRef`、`artifactRef`）只从顶层排除：摘要
 * 输入是除该字段外的 canonical payload，不覆盖摘要字段自身。
 * @module @deepseek-ai/dsh-patent-core/figure/digest
 */

import { createHash } from 'node:crypto'

/** canonical 序列化选项。 */
export type CanonicalJsonOptions = {
  /** 顶层排除的字段名；用于不含自身摘要的待签发 payload。 */
  readonly exclude?: readonly string[]
}

/** 摘要或 canonical 化遇到的非法输入。 */
export class CanonicalJsonError extends Error {
  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'CanonicalJsonError'
  }
}

/**
 * 把 JSON 值序列化为 canonical JSON 文本。
 * @param value - 待序列化值；必须是 JSON 可表示的值。
 * @param options - 顶层排除字段。
 * @returns 键有序、无多余空白的 canonical JSON。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function canonicalJson(value: unknown, options: CanonicalJsonOptions = {}): string {
  const excluded = new Set(options.exclude ?? [])
  return writeValue(value, excluded, new Set())
}

/**
 * 计算 JSON 值的完整 SHA-256（64 位小写十六进制）。
 * @param value - 待摘要值。
 * @param options - 顶层排除字段。
 * @returns 64 位十六进制摘要。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function contentDigest(value: unknown, options: CanonicalJsonOptions = {}): string {
  return sha256Hex(canonicalJson(value, options))
}

/**
 * 计算验收记录的 `recordDigest`：排除 `recordDigest` 自身后的完整摘要。
 * @param record - 验收记录或验收文件。
 * @returns 64 位十六进制摘要。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function recordDigest(record: object): string {
  return contentDigest(record, { exclude: ['recordDigest'] })
}

/**
 * 计算审批信封的 `receiptRef`：排除 `receiptRef` 自身后的完整摘要。
 * @param receipt - `ApprovalReceipt` 或包含它的信封。
 * @param artifactName - 制品名前缀；默认 `figure_review`，发明认知确认使用 `insight_confirmation`。
 * @returns `<artifactName>@<64 位小写十六进制>`。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function receiptRef(
  receipt: object,
  artifactName: 'figure_review' | 'insight_confirmation' = 'figure_review',
): string {
  return `${artifactName}@${contentDigest(receipt, { exclude: ['receiptRef'] })}`
}

/**
 * 计算附图 artifact 的内容寻址引用：对完整 artifact canonical JSON 取摘要。
 * @param artifact - `LegacyDrawingArtifact` 或 `DrawingArtifact`；自身不含 `artifactRef`。
 * @returns `drawing_artifact@<64 位小写十六进制>`。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function artifactRef(artifact: object): string {
  return `drawing_artifact@${contentDigest(artifact, { exclude: ['artifactRef'] })}`
}

/**
 * 计算验收文件的引用。
 * @param acceptance - `FigureAcceptanceFile`。
 * @returns `figure_acceptance@<64 位小写十六进制>`。
 * @throws CanonicalJsonError 遇到循环引用或 JSON 不可表示的值。
 */
export function figureAcceptanceRef(acceptance: object): string {
  return `figure_acceptance@${contentDigest(acceptance)}`
}

/**
 * 计算文本字节的完整 SHA-256。
 * @param text - UTF-8 文本。
 * @returns 64 位小写十六进制摘要。
 */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * 序列化一个 JSON 值；`stack` 记录当前递归路径以拒绝环。
 * @param value - 当前值。
 * @param excluded - 顶层排除字段（只对最外层对象生效）。
 * @param stack - 当前递归路径上的对象。
 * @returns canonical JSON 文本。
 */
function writeValue(value: unknown, excluded: ReadonlySet<string>, stack: ReadonlySet<object>): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('canonical JSON 不接受非有限数值')
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'object':
      return Array.isArray(value)
        ? writeArray(value, stack)
        : writeObject(value, excluded, stack)
    default:
      throw new CanonicalJsonError(`canonical JSON 不接受 ${typeof value} 值`)
  }
}

/**
 * 序列化数组；数组顺序即摘要输入的一部分。
 * @param value - 数组。
 * @param stack - 当前递归路径上的对象。
 * @returns canonical JSON 数组文本。
 */
function writeArray(value: readonly unknown[], stack: ReadonlySet<object>): string {
  if (stack.has(value)) throw new CanonicalJsonError('canonical JSON 不接受循环引用')
  const next = new Set(stack)
  next.add(value)
  const items = value.map(item => writeValue(item, EMPTY_EXCLUDED, next))
  return `[${items.join(',')}]`
}

/**
 * 序列化对象：键排序、省略 `undefined` 值，并应用顶层排除。
 * @param value - 对象。
 * @param excluded - 顶层排除字段。
 * @param stack - 当前递归路径上的对象。
 * @returns canonical JSON 对象文本。
 */
function writeObject(value: object, excluded: ReadonlySet<string>, stack: ReadonlySet<object>): string {
  if (stack.has(value)) throw new CanonicalJsonError('canonical JSON 不接受循环引用')
  const next = new Set(stack)
  next.add(value)
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter(key => !excluded.has(key))
    .filter(key => record[key] !== undefined)
    .sort()
  const entries = keys.map(key => `${JSON.stringify(key)}:${writeValue(record[key], EMPTY_EXCLUDED, next)}`)
  return `{${entries.join(',')}}`
}

/** 嵌套值没有顶层排除字段。 */
const EMPTY_EXCLUDED: ReadonlySet<string> = new Set()
