/**
 * 持久化共享工具（workflow-store / flexible-plan-store 共用）。
 *
 * - assertSafeId：文件路径安全字符校验（防 `..` / 路径分隔符 / 隐藏文件写入）
 * - atomicWriteJson：原子写（先写同目录临时文件再 rename，避免中断/并发产生半写 JSON）
 * - StoredRecordError / parseStoredJsonRecord：磁盘记录的结构错误与顶层对象解析
 * - readOptionalTextFile：只把 ENOENT 映射为缺失，其余读取失败向上抛出
 * - JsonFileStore：每 id 一个 JSON 文件（`<dir>/<id>.json`）的通用单文件存储——
 *   save/load/list 三接口 + ENOENT 映射，parse 回调注入反序列化/校验
 */

import { chmod, mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isJsonRecord } from '@deepseek-ai/dsh-patent-core'

/**
 * 持久化记录的结构错误：磁盘内容不满足当前格式时抛出。
 *
 * durable/file 边界必须逐字段校验；错误携带来源文件与记录类型，让调用方能直接
 * 定位损坏的那份记录，而不是把解析失败混同成「记录不存在」或静默回落到默认值。
 */
export class StoredRecordError extends /* plain-error: 磁盘记录结构错误携带 file/recordKind/detail，调用方按类型捕获而非错误码 */ Error {
  /**
   * @param file - 记录所在文件路径。
   * @param recordKind - 记录类型名（如 "checkpoint" / "run"）。
   * @param detail - 具体字段或解析失败原因。
   */
  constructor(
    readonly file: string,
    readonly recordKind: string,
    readonly detail: string,
  ) {
    super(`Invalid ${recordKind} record at ${file}: ${detail}`)
    this.name = 'StoredRecordError'
  }
}

/**
 * 解析一份持久化 JSON 记录，并要求顶层是 JSON 对象。
 * @param raw - 文件原文。
 * @param file - 记录文件路径（进入错误消息）。
 * @param recordKind - 记录类型名（进入错误消息）。
 * @returns 顶层 JSON 对象。
 */
export function parseStoredJsonRecord(raw: string, file: string, recordKind: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    throw new StoredRecordError(file, recordKind, `not valid JSON (${String(error)})`)
  }
  if (!isJsonRecord(value)) {
    throw new StoredRecordError(file, recordKind, 'top-level value must be a JSON object')
  }
  return value
}

/**
 * 安全 id 字符集：任意语言的字母/数字，加组合标记、点、下划线、连字符；
 * 不允许以点或组合标记开头。
 *
 * 案号与运行键允许中文（`2026-UM-006_有机肥发酵尾气冷凝回收装置`）。这里的边界是
 * 路径注入而不是 ASCII：分隔符、`..`、点开头仍被拒绝，文件系统本身能承载 Unicode 名。
 */
export const SAFE_ID_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]*$/u

/**
 * 校验 id 可直接拼入文件路径；非法抛 RangeError（fail-closed）。
 * @param id - 待校验的标识。
 * @param what - 错误消息中的对象名（如 "caseId" / "runId"）。
 */
export function assertSafeId(id: string, what: string): void {
  if (!SAFE_ID_PATTERN.test(id)) {
    throw /* plain-error: an invalid path-segment id is caller input, reported the way Node's path APIs report it */ new RangeError(
      `Invalid ${what} ${JSON.stringify(id)}: only Unicode letters/numbers plus [._-] are allowed, and the id must not start with "."`,
    )
  }
}

/**
 * 原子写 JSON：委托 `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic`，
 * 由该包统一提供 `wx` 独占创建、文件与父目录 fsync、Windows 瞬态重试。
 * @param file - 目标文件路径。
 * @param content - 待写入的文本内容。
 */
export async function atomicWriteJson(file: string, content: string): Promise<void> {
  await writeFileAtomic(file, content, { mode: 0o644 })
}

/**
 * Read a UTF-8 text file, returning undefined only when it does not exist.
 * @param file - File path to read.
 * @returns File contents, or undefined for ENOENT.
 */
export async function readOptionalTextFile(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return undefined
    throw error
  }
}

/**
 * 写入只读文本对象；同路径已有内容时交给调用方核对，不覆盖旧版本。
 * @param path - 目标文件路径。
 * @param text - 待写入正文。
 * @param onExisting - 已有正文的领域校验；拒绝时抛出调用方定义的结构化错误。
 * @returns 本次是否新写入；已有同路径文件时为 false。
 */
export async function writeImmutableText(
  path: string,
  text: string,
  onExisting: (existing: string) => void,
): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true })
  const existing = await readOptionalTextFile(path)
  if (existing !== undefined) {
    onExisting(existing)
    await chmod(path, 0o444)
    return false
  }
  await writeFileAtomic(path, text, { mode: 0o644 })
  await chmod(path, 0o444)
  return true
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/**
 * 通用单文件 JSON 存储：每 id 一个 `<dir>/<id>.json` 文件。
 * save 先建目录再原子写；load 缺失（ENOENT）返回 undefined；listIds 只返回
 * 安全字符集的 id（过滤目录里的外来文件，避免 list→load 往返 RangeError）。
 *
 * parse 回调收到文件路径，负责把磁盘内容校验成 `T`；它的错误一律向上传播，
 * 不会被当成「记录不存在」。
 */
export class JsonFileStore<T> {
  constructor(
    private readonly dir: string,
    /**
     * 反序列化回调；`file` 是记录文件路径，供校验器构造带来源的错误。
     * 单参回调（只读 `raw`）仍然兼容。
     */
    private readonly parse: (raw: string, file: string) => T,
    /** assertSafeId 错误消息中的对象名（如 "caseId" / "runId"）。 */
    private readonly what = 'id',
  ) {}

  private fileFor(id: string): string {
    // 防御路径注入：id 直接拼入文件路径，只允许安全字符集，
    // 禁止路径分隔符与 `..`（否则可写出 dir 目录，或写入隐藏文件）。
    assertSafeId(id, this.what)
    return `${this.dir}/${id}.json`
  }

  /**
   * 保存单条记录：先建目录再原子写 `<dir>/<id>.json`。
   * @param id - 记录标识（须通过 assertSafeId 校验）。
   * @param value - 待序列化的记录内容。
   */
  async save(id: string, value: T): Promise<void> {
    const file = this.fileFor(id)
    await mkdir(this.dir, { recursive: true })
    await atomicWriteJson(file, JSON.stringify(value, null, 2))
  }

  /**
   * 读取单条记录；文件缺失（ENOENT）时返回 undefined，其余错误照常抛出。
   *
   * ENOENT 映射只覆盖读取本身：parse 在 try 之外调用，校验器抛出的任何错误
   * （即使自带 `code: 'ENOENT'`）都不会被误判成「记录不存在」。
   * @param id - 记录标识。
   * @returns 解析后的记录；文件不存在时为 undefined。
   */
  async load(id: string): Promise<T | undefined> {
    const file = this.fileFor(id)
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    return this.parse(raw, file)
  }

  /**
   * 列出目录中安全字符集的记录 id（过滤外来文件，避免 list→load 往返 RangeError）。
   * @returns 目录中 `.json` 文件名去掉后缀、且命中 SAFE_ID_PATTERN 的 id 列表。
   */
  async listIds(): Promise<string[]> {
    try {
      const files = await readdir(this.dir)
      return files
        .filter(file => file.endsWith('.json'))
        .map(file => file.slice(0, -'.json'.length))
        .filter(id => SAFE_ID_PATTERN.test(id))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}
