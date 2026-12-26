/**
 * 附图源件路径约束与安全读取。
 *
 * 模型给出的 `figureFiles` 路径必须落在允许的工作根内；读取前对真实路径二次约束，
 * 拒绝符号链接越界、FIFO/目录/设备等非常规文件与超出单图/合计上限的源件，读取按
 * 分块设界，并在交给 headless Chrome 之前对 SVG 做静态安全校验。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-source
 */

import { constants } from 'node:fs'
import { mkdir, open, realpath, stat, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { PatentFilingError } from '../types.ts'
import { assertStaticSvgFigure } from './figure-svg-safety.ts'

/** 单幅附图源件允许的最大字节数。 */
export const MAX_FILING_FIGURE_BYTES = 16 * 1024 * 1024

/** 一次成文全部附图源件允许的最大合计字节数。 */
export const MAX_FILING_FIGURE_TOTAL_BYTES = 32 * 1024 * 1024

/** 准备入文及读回的栅格位图允许的最大字节数；高倍率 SVG 栅格化产物可超过源件上限。 */
export const MAX_FILING_PREPARED_RASTER_BYTES = 32 * 1024 * 1024

/** 有界读取附图源件的分块大小。 */
const FIGURE_READ_CHUNK_BYTES = 64 * 1024

/** 生成侧 `figure-input.json` 元数据的最大字节数。 */
const MAX_FIGURE_SIDECAR_BYTES = 1024 * 1024

/** 打开附图源件的标志：只读、不跟随符号链接，并以非阻塞方式拒绝 FIFO 等非常规文件。 */
const FIGURE_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/** 需要静态安全校验的矢量源件扩展名。 */
const SVG_EXTENSIONS = new Set(['.svg'])

/** 单个附图路径约束后的结果。 */
export interface ConfinedFigurePath {
  /** 按根目录解析后的绝对路径（保持调用方给出的目录拼写）。 */
  readonly path: string
  /** 命中的允许根目录。 */
  readonly root: string
}

/** 已完成路径约束与常规文件检查的附图源件。 */
export interface FigurePathEntry extends ConfinedFigurePath {
  /** realpath 归一化后的真实路径。 */
  readonly realPath: string
}

/** 已完成有界读取与静态安全校验的附图源件。 */
export interface FigureSourceEntry extends FigurePathEntry {
  /** 小写扩展名，含前导点。 */
  readonly extension: string
  /** 读取到的完整字节（不超过单图与合计上限）。 */
  readonly bytes: Buffer
}

/** 已复制到本次调用临时目录的附图源件。 */
export interface StagedFigureSource extends FigureSourceEntry {
  /** 临时目录里的已校验整文件拷贝路径。 */
  readonly stagedPath: string
}

/**
 * 判断文件系统错误是否为路径不存在。
 * @param error - 捕获的错误值。
 * @returns errno 为 ENOENT 时为 true。
 */
function isMissingPathError(error: unknown): boolean {
  return (error as { readonly code?: unknown }).code === 'ENOENT'
}

/**
 * 把路径约束失败转换成工具输入错误。
 * @param message - 约束失败说明。
 * @returns 带工具输入错误码的领域错误。
 */
function figurePathError(message: string): PatentFilingError {
  return new PatentFilingError(message, 'invalid_tool_input')
}

/**
 * 把文件系统读取失败包装成领域错误。
 * @param path - 调用方给出的附图路径。
 * @param error - 原始错误。
 * @returns 带稳定错误码的领域错误。
 */
function figureReadError(path: string, error: unknown): PatentFilingError {
  const reason = error instanceof Error ? error.message : /* v8 ignore next -- fs 只以 Error 拒绝；非 Error 分支是防御性文案 */ String(error)
  return new PatentFilingError(`读取附图失败：${path}：${reason}`, 'filing_figure_source_invalid', { cause: error })
}

/**
 * 构造非普通文件错误。
 * @param path - 文件路径。
 * @param subject - 错误消息里的文件类别。
 * @returns 领域错误。
 */
function figureNotRegularError(path: string, subject: string): PatentFilingError {
  return new PatentFilingError(`读取${subject}失败：${path}：${subject}不是普通文件`, 'filing_figure_source_invalid')
}

/**
 * 构造超过字节上限错误。
 * @param path - 文件路径。
 * @param subject - 错误消息里的文件类别。
 * @param maxBytes - 允许的最大字节数。
 * @returns 领域错误。
 */
function figureSizeError(path: string, subject: string, maxBytes: number): PatentFilingError {
  const limit = subject === '附图' ? `附图超过单图 ${String(maxBytes)} 字节上限` : `${subject}超过 ${String(maxBytes)} 字节上限`
  return new PatentFilingError(`${limit}：${path}`, 'filing_figure_source_invalid')
}

/**
 * 计算附图体积上限错误；未超限时返回 undefined。
 * @param path - 附图路径。
 * @param size - 待加入的字节数。
 * @param totalBytes - 已累计字节数。
 * @returns 超限错误或 undefined。
 */
function figureLimitError(path: string, size: number, totalBytes: number): PatentFilingError | undefined {
  if (totalBytes + size > MAX_FILING_FIGURE_TOTAL_BYTES) {
    return new PatentFilingError(
      `附图总大小超过 ${String(MAX_FILING_FIGURE_TOTAL_BYTES)} 字节上限：${path}`,
      'filing_figure_source_invalid',
    )
  }
  if (size > MAX_FILING_FIGURE_BYTES) return figureSizeError(path, '附图', MAX_FILING_FIGURE_BYTES)
  return undefined
}

/** 有界读取超限分支所需的上下文。 */
interface BoundedReadOverflow {
  readonly path: string
  readonly subject: string
  readonly maxBytes: number
  readonly totalBytes?: number
}

/**
 * 从已打开句柄有界读取字节；超过允许额度即拒绝。
 * @param handle - 已打开的文件句柄。
 * @param allowed - 本次最多读取的字节数。
 * @param overflow - 超限分支的路径、类别、上限与已累计字节。
 * @returns 读取到的字节。
 */
async function readBoundedBytes(
  handle: FileHandle,
  allowed: number,
  overflow: BoundedReadOverflow,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let read = 0
  for (;;) {
    const buffer = Buffer.alloc(Math.min(FIGURE_READ_CHUNK_BYTES, allowed - read + 1))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
    if (bytesRead === 0) break
    read += bytesRead
    /* v8 ignore start -- stat 已限体积；只有读取期间文件继续增长才会触发超限分支。 */
    if (read > allowed) {
      if (overflow.totalBytes !== undefined && overflow.totalBytes + read > MAX_FILING_FIGURE_TOTAL_BYTES) {
        throw new PatentFilingError(
          `附图总大小超过 ${String(MAX_FILING_FIGURE_TOTAL_BYTES)} 字节上限：${overflow.path}`,
          'filing_figure_source_invalid',
        )
      }
      throw figureSizeError(overflow.path, overflow.subject, overflow.maxBytes)
    }
    /* v8 ignore stop */
    chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
  }
  return Buffer.concat(chunks, read)
}

/**
 * 解析成文允许的附图工作根目录。
 * @param cwd - 会话工作目录；配置项是相对路径时的基准。
 * @param options - 显式工作根与 `workRoot` 配置。
 * @returns 允许的根目录列表；显式给出时按 cwd 解析，缺省为 cwd 与解析后的 `workRoot`。
 */
export function filingFigureRoots(
  cwd: string,
  options: { readonly figureRoots?: readonly string[]; readonly workRoot?: string },
): readonly string[] {
  if (options.figureRoots !== undefined) return options.figureRoots.map(root => resolve(cwd, root))
  const roots = [resolve(cwd)]
  if (options.workRoot !== undefined) roots.push(resolve(cwd, options.workRoot))
  return roots
}

/**
 * 把单个附图路径约束到允许根目录之一。
 * @param file - 调用方给出的附图路径。
 * @param roots - 允许的工作根目录列表。
 * @returns 解析后的路径与命中的根目录。
 * @throws PatentFilingError 路径越出所有允许根目录时。
 */
function confineFigurePath(file: string, roots: readonly string[]): ConfinedFigurePath {
  if (roots.length === 0) {
    throw new PatentFilingError('附图路径约束缺少允许的工作根', 'invalid_tool_input')
  }
  const failures: unknown[] = []
  for (const root of roots) {
    try {
      const path = resolveConfinedPath(file, root, '附图路径', figurePathError)
      return { path, root }
    } catch (error) {
      failures.push(error)
    }
  }
  throw failures[0]
}

/**
 * 约束并检查附图源件：路径必须落在允许根内，真实路径不得经符号链接越界，
 * 必须是普通文件，且体积不超过单图/合计上限。
 * @param figures - 调用方给出的附图路径列表。
 * @param roots - 允许的工作根目录列表。
 * @returns 通过检查的源件路径记录（未读取字节）。
 * @throws PatentFilingError 路径越界、源件缺失、非常规文件或超限时。
 */
export async function inspectFigurePaths(
  figures: readonly string[],
  roots: readonly string[],
): Promise<FigurePathEntry[]> {
  if (figures.length === 0) return []
  const confined = figures.map(file => confineFigurePath(file, roots))
  const missing: string[] = []
  const resolved: Array<{ readonly confined: ConfinedFigurePath; readonly realPath: string }> = []
  for (const item of confined) {
    try {
      resolved.push({ confined: item, realPath: await realpath(item.path) })
    } catch (error) {
      if (isMissingPathError(error)) {
        missing.push(item.path)
        continue
      }
      throw figureReadError(item.path, error)
    }
  }
  if (missing.length > 0) {
    throw new PatentFilingError(`附图源件不存在：${missing.join('、')}`)
  }
  const entries: FigurePathEntry[] = []
  let totalBytes = 0
  for (const item of resolved) {
    /* v8 ignore start -- 二次真实路径复核只在检查与解析之间路径被并发替换时才会触发。 */
    resolveConfinedPath(item.realPath, item.confined.root, '附图路径', figurePathError)
    /* v8 ignore stop */
    let stats
    try {
      stats = await stat(item.realPath)
    } catch (error) {
      /* v8 ignore next -- realpath 成功后 stat 失败只在文件被并发删除时出现。 */
      throw figureReadError(item.confined.path, error)
    }
    if (!stats.isFile()) {
      throw figureNotRegularError(item.confined.path, '附图')
    }
    const limit = figureLimitError(item.confined.path, stats.size, totalBytes)
    if (limit !== undefined) throw limit
    totalBytes += stats.size
    entries.push({ path: item.confined.path, root: item.confined.root, realPath: item.realPath })
  }
  return entries
}

/**
 * 有界读取并经静态校验附图源件；`.svg` 必须在交给 Chrome 前通过安全检查。
 * @param entries - 已通过 {@link inspectFigurePaths} 的源件记录。
 * @returns 带字节内容与扩展名的源件列表。
 * @throws PatentFilingError 文件非常规、读取超限、读取期间变化或 SVG 含可执行/外链内容时。
 */
export async function loadFigureSources(entries: readonly FigurePathEntry[]): Promise<FigureSourceEntry[]> {
  const loaded: FigureSourceEntry[] = []
  let totalBytes = 0
  for (const entry of entries) {
    let handle: FileHandle
    try {
      handle = await open(entry.realPath, FIGURE_OPEN_FLAGS)
    } catch (error) {
      /* v8 ignore next -- inspectFigurePaths 已确认真实路径可打开；失败只在并发删除/权限变化时出现。 */
      throw figureReadError(entry.path, error)
    }
    try {
      const stats = await handle.stat()
      /* v8 ignore next -- inspectFigurePaths 已确认普通文件；此处防打开后类型替换。 */
      if (!stats.isFile()) throw figureNotRegularError(entry.path, '附图')
      const limit = figureLimitError(entry.path, stats.size, totalBytes)
      /* v8 ignore next -- inspectFigurePaths 已限体积；此处防打开后文件增长。 */
      if (limit !== undefined) throw limit
      const allowed = Math.min(MAX_FILING_FIGURE_BYTES, MAX_FILING_FIGURE_TOTAL_BYTES - totalBytes)
      const bytes = await readBoundedBytes(handle, allowed, {
        path: entry.path,
        subject: '附图',
        maxBytes: MAX_FILING_FIGURE_BYTES,
        totalBytes,
      })
      let confirmedPath: string
      try {
        confirmedPath = await realpath(entry.realPath)
      } catch (error) {
        /* v8 ignore next -- 读取期间真实路径消失只在并发删除时出现。 */
        throw figureReadError(entry.path, error)
      }
      /* v8 ignore start -- 读取后复核路径与类型，只在读取期间被并发替换时触发。 */
      resolveConfinedPath(confirmedPath, entry.root, '附图路径', figurePathError)
      let confirmedStats
      try {
        confirmedStats = await stat(confirmedPath)
      } catch (error) {
        throw figureReadError(entry.path, error)
      }
      if (!confirmedStats.isFile() || confirmedStats.dev !== stats.dev || confirmedStats.ino !== stats.ino) {
        throw new PatentFilingError(`附图在读取期间发生变化：${entry.path}`, 'filing_figure_source_invalid')
      }
      /* v8 ignore stop */
      const extension = extname(entry.path).toLowerCase()
      if (SVG_EXTENSIONS.has(extension)) assertStaticSvgFigure(bytes, entry.path)
      loaded.push({ ...entry, extension, bytes })
      totalBytes += bytes.byteLength
    } finally {
      await handle.close()
    }
  }
  return loaded
}

/**
 * 有界读取一个普通文件；不存在时抛出原始文件系统错误。
 * @param path - 文件路径。
 * @param maxBytes - 允许的最大字节数。
 * @param subject - 错误消息里的文件类别。
 * @returns 完整字节。
 * @throws PatentFilingError 文件非常规或超过上限时。
 */
async function readRegularFileBounded(path: string, maxBytes: number, subject: string): Promise<Buffer> {
  const realPath = await realpath(path)
  const handle = await open(realPath, FIGURE_OPEN_FLAGS)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) throw figureNotRegularError(path, subject)
    if (stats.size > maxBytes) throw figureSizeError(path, subject, maxBytes)
    return await readBoundedBytes(handle, maxBytes, { path, subject, maxBytes })
  } finally {
    await handle.close()
  }
}

/**
 * 有界读取一个普通附图文件（用于附图证据复核与准备入文位图读回）。
 * @param path - 附图路径。
 * @param maxBytes - 单文件允许的最大字节数。
 * @returns 完整字节。
 * @throws PatentFilingError 文件非常规或超过上限时；不存在的文件抛出原始文件系统错误。
 */
export async function readFigureFileBounded(
  path: string,
  maxBytes: number = MAX_FILING_FIGURE_BYTES,
): Promise<Buffer> {
  return readRegularFileBounded(path, maxBytes, '附图')
}

/**
 * 有界读取准备入文或读回的栅格位图；上限高于源件上限以容纳高倍率 SVG 栅格化产物。
 * @param path - 准备入文位图路径。
 * @returns 完整字节。
 * @throws PatentFilingError 文件非常规或超过位图上限时；不存在的文件抛出原始文件系统错误。
 */
export async function readPreparedRasterFileBounded(path: string): Promise<Buffer> {
  return readRegularFileBounded(path, MAX_FILING_PREPARED_RASTER_BYTES, '准备入文位图')
}

/**
 * 读取源图可选的生成侧 `figure-input.json` 元数据；缺失或不可读时返回 undefined。
 * @param source - 已校验的 SVG 源件。
 * @returns 元数据字节；不适用或不可读时 undefined。
 */
async function optionalFigureSidecar(source: FigureSourceEntry): Promise<Buffer | undefined> {
  if (!SVG_EXTENSIONS.has(source.extension)) return undefined
  const sidecarPath = join(dirname(source.path), `${basename(source.path, extname(source.path))}.figure-input.json`)
  try {
    const realSidecar = await realpath(sidecarPath)
    resolveConfinedPath(realSidecar, source.root, '附图元数据', figurePathError)
    return await readFigureFileBounded(realSidecar, MAX_FIGURE_SIDECAR_BYTES)
  } catch (error) {
    /* 生成侧元数据是可选项；缺失、越界或超限时保持成文引擎原有的忽略行为。 */
    void error
    return undefined
  }
}

/**
 * 把已校验的附图源件字节复制到本次调用的临时目录，供 Chrome 栅格化与成文引擎读取；
 * SVG 旁可读的生成侧 `figure-input.json` 同步复制为暂存源的同名 sidecar。
 * @param sources - 已校验的源件列表。
 * @param work - 本次调用的临时目录。
 * @returns 与输入顺序一致的已暂存源件记录。
 */
export async function stageFigureSources(
  sources: readonly FigureSourceEntry[],
  work: string,
): Promise<StagedFigureSource[]> {
  if (sources.length === 0) return []
  const dir = join(work, 'figure-inputs')
  await mkdir(dir, { recursive: true })
  const staged: StagedFigureSource[] = []
  for (const [index, source] of sources.entries()) {
    const stem = `figure-${String(index + 1)}`
    const stagedPath = join(dir, `${stem}${source.extension}`)
    await writeFile(stagedPath, source.bytes, { mode: 0o600 })
    const sidecar = await optionalFigureSidecar(source)
    if (sidecar !== undefined) await writeFile(join(dir, `${stem}.figure-input.json`), sidecar, { mode: 0o600 })
    staged.push({ ...source, stagedPath })
  }
  return staged
}
