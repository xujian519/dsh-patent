/**
 * 通用单文件索引存储（figure / chemistry 共用）。
 *
 * 一个索引是一个 JSON 文件：`{ version, updatedAt, entries }`。写入走原子写
 * （同目录临时文件 + rename），同一文件路径的并发写入先按进程内队列排序，
 * 再在 `<file>.lock` 文件锁下重新读盘并改写，避免多个进程各自"读-改-写"时后者
 * 覆盖前者；命中损坏/版本不兼容/含无效条目的旧索引时先备份原文件再合并，避免
 * 静默丢弃原有有效条目。解析结果按文件路径进程内缓存：load 命中缓存不读盘、
 * save/upsert/update 同步更新，避免 search_patent_figure 每次调用全量重读重解析；
 * 外部文件改动只在锁内读写时被感知（load 仍走缓存）。参考 Sati 的 figure /
 * chemistry index-store。
 * @module @deepseek-ai/dsh-patent-tools/internal/index-store
 */

import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { atomicWriteJson } from '@deepseek-ai/dsh-patent-core-host'

/** 索引加载结果：条目列表 + 非致命异常提示。 */
type IndexStoreLoadResult<TEntry> = {
  entries: TEntry[]
  /** 非致命异常提示（文件损坏/版本不兼容/无效条目被忽略），无则省略。 */
  warning?: string
}

/** 索引存储实例：load 缺失/损坏返回空索引，upsert 按 entryKey 覆盖 + compare 排序。 */
type IndexStore<TEntry> = {
  /** 读取索引：文件缺失 → 空；损坏/版本不兼容 → 空 + warning（不抛出）。 */
  load(filePath: string): Promise<IndexStoreLoadResult<TEntry>>
  /** 整体写回索引（调用方负责保证目录可写；不串行化，批量重建场景用）。 */
  save(filePath: string, entries: TEntry[]): Promise<void>
  /** 按 entryKey 合并进索引：同 key 覆盖、新 key 追加，compare 排序后写回。 */
  upsert(filePath: string, entry: TEntry): Promise<void>
  /**
   * 在跨进程文件锁内读取最新条目、交给 `mutate` 改写并提交。
   *
   * 锁内重新读盘，`mutate` 看到的是其他进程刚提交的状态；抛错时不写入。
   * @param filePath - 索引文件绝对路径。
   * @param mutate - 接收锁内条目，返回下一份完整条目（按 compare 排序后写回）。
   * @returns 提交后的条目（已按 compare 排序）。
   */
  update(filePath: string, mutate: (entries: readonly TEntry[]) => TEntry[] | Promise<TEntry[]>): Promise<TEntry[]>
}

/** 索引存储工厂参数。 */
type IndexStoreOptions<TEntry> = {
  /** 索引文件版本（结构不兼容时升版，旧文件按空索引处理）。 */
  version: number
  /** 条目结构校验器：非法条目在 load 时被忽略。 */
  validateEntry: (value: unknown) => value is TEntry
  /** 条目唯一键（figure=imagePath；chemistry=sourceKey），upsert 以此判重。 */
  entryKey: (entry: TEntry) => string
  /** 写回排序（保持确定性顺序）。 */
  compare: (a: TEntry, b: TEntry) => number
  /** 索引类型名（warning 文案用，如 "附图" / "化学"）。 */
  kindLabel: string
}

/**
 * 创建单文件索引存储实例。
 * @param options - version/校验器/键/排序/文案配置。
 * @returns load/save/upsert 三接口。
 */
export function createIndexStore<TEntry>(options: IndexStoreOptions<TEntry>): IndexStore<TEntry> {
  /** 进程内写队列：同一文件路径的 upsert/update 串行执行（防读-改-写竞态）。 */
  const writeQueues = new Map<string, Promise<unknown>>()
  /** 进程内解析缓存：load 命中不读盘；save 与锁内 readIndex 同步更新。 */
  const cache = new Map<string, IndexStoreLoadResult<TEntry>>()

  async function load(filePath: string): Promise<IndexStoreLoadResult<TEntry>> {
    const cached = cache.get(filePath)
    if (cached !== undefined) return { ...cached, entries: [...cached.entries] }
    return readIndex(filePath)
  }

  /** 无条件读盘并刷新缓存（upsert 在文件锁内必须看到其他进程刚写入的条目）。 */
  async function readIndex(filePath: string): Promise<IndexStoreLoadResult<TEntry>> {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        cache.set(filePath, { entries: [] })
        return { entries: [] }
      }
      throw error
    }
    let result: IndexStoreLoadResult<TEntry>
    try {
      const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown }
      if (parsed.version !== options.version || !Array.isArray(parsed.entries)) {
        result = { entries: [], warning: `${options.kindLabel}索引版本不兼容或结构异常，已按空索引处理` }
      } else {
        const entries = parsed.entries.filter(options.validateEntry)
        const dropped = parsed.entries.length - entries.length
        result = dropped > 0
          ? { entries, warning: `${options.kindLabel}索引中存在 ${dropped} 条无效条目，已忽略` }
          : { entries }
      }
    } catch {
      result = { entries: [], warning: `${options.kindLabel}索引文件损坏，已按空索引处理` }
    }
    cache.set(filePath, result)
    return result
  }

  async function save(filePath: string, entries: TEntry[]): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true })
    await atomicWriteJson(
      filePath,
      JSON.stringify({ version: options.version, updatedAt: new Date().toISOString(), entries }, null, 2),
    )
    cache.set(filePath, { entries: [...entries] })
  }

  /** 同一文件路径的写入排队执行；失败不阻塞后续写入。 */
  async function enqueue<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(filePath) ?? Promise.resolve()
    const run = previous.then(operation)
    // 队列吞掉失败，避免一条失败阻塞后续写入；调用方 await run 感知自身失败。
    const tail = run.catch(() => {})
    writeQueues.set(filePath, tail)
    try {
      return await run
    } finally {
      // 队尾仍指向本次链时清理该路径队列（并发下后续链已接管 Map 项，不得误删）；失败路径同样清理。
      if (writeQueues.get(filePath) === tail) writeQueues.delete(filePath)
    }
  }

  async function update(
    filePath: string,
    mutate: (entries: readonly TEntry[]) => TEntry[] | Promise<TEntry[]>,
  ): Promise<TEntry[]> {
    return await enqueue(filePath, async () => {
      // 锁文件写在索引同目录；目录不存在时先建，否则 withFileLock 的独占创建会 ENOENT。
      await mkdir(dirname(filePath), { recursive: true })
      return await withFileLock(filePath, async () => {
        // 锁内重新读盘：进程内缓存可能落后于其他进程上次写入。
        const { entries, warning } = await readIndex(filePath)
        // 命中损坏/版本不兼容/含无效条目的旧索引时，先保留原始文件备份，
        // 避免用仅含新条目的内容静默覆盖掉原有的有效条目。
        if (warning !== undefined) await backupCorruptIndex(filePath)
        const next = [...await mutate(entries)]
        next.sort(options.compare)
        await save(filePath, next)
        return next
      })
    })
  }

  async function upsert(filePath: string, entry: TEntry): Promise<void> {
    await update(filePath, (entries) => {
      const key = options.entryKey(entry)
      return [...entries.filter(existing => options.entryKey(existing) !== key), entry]
    })
  }

  /** 原始索引文件备份（`.corrupt-<时间戳>` 后缀）；备份失败不阻断写入。 */
  async function backupCorruptIndex(filePath: string): Promise<void> {
    try {
      await copyFile(filePath, `${filePath}.corrupt-${Date.now()}`)
    } catch (error) {
      /* v8 ignore next -- copyFile onto a fresh .corrupt path cannot fail in a writable temp dir. */
      void error
    }
  }

  return { load, save, upsert, update }
}
