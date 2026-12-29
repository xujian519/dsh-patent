/**
 * 知识库安装的共用文件操作。
 *
 * 两个知识库安装命令（patent-knowledge:install / legal-knowledge:install）都把
 * 源库裁剪进运行时目录：先写同目录临时文件，成功后原子替换输出。这里收拢
 * 临时文件准备、提交与结果统计。
 * @module @deepseek-ai/dsh-knowledge-core/install-fs
 */

import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { resolveRealPath } from './real-path.ts'

/** Size and paths shared by every knowledge-database install result. */
export interface KnowledgeInstallResult {
  /** Source database path. */
  input: string
  /** Trimmed database path. */
  output: string
  /** Source size in bytes. */
  inputBytes: number
  /** Trimmed size in bytes. */
  outputBytes: number
}

/**
 * Verify the source exists, differs from the target path, and return its size.
 * @param input - Source database path.
 * @param output - Target database path.
 * @param sourceLabel - Source file name shown in the missing-input error.
 * @returns Source database size in bytes.
 */
export function assertDistinctInstallPaths(input: string, output: string, sourceLabel: string): number {
  if (!existsSync(input)) {
    throw /* plain-error: 安装命令面向 CLI 用户，消息由 bin 打印后退出；沿用迁移前各域安装器的原生 Error */ new Error(`输入库不存在（${input}）。请用 --from 指定 ${sourceLabel} 路径。`)
  }
  if (resolveRealPath(input) === resolveRealPath(output)) {
    throw /* plain-error: 安装命令面向 CLI 用户，消息由 bin 打印后退出；沿用迁移前各域安装器的原生 Error */ new Error('--output 与 --input 指向同一文件（含路径别名），会破坏源库，请指定不同输出路径。')
  }
  return statSync(input).size
}

/**
 * 读取表的行数。
 * @param db - 已打开的数据库连接。
 * @param table - 表名。
 * @returns 行数；表缺失或查询失败时为 -1。
 */
export function countTableRows(db: DatabaseSync, table: string): number {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }
    return row.c
  } catch {
    return -1
  }
}

/**
 * 把字节数渲染为 GB 文本。
 * @param bytes - 字节数。
 * @returns 两位小数的 GB 文本。
 */
export function formatGigabytes(bytes: number): string {
  return `${(bytes / 1073741824).toFixed(2)} GB`
}

/**
 * 准备输出路径与同目录临时文件。
 *
 * 临时文件放在输出目录内，保证随后的 rename 不跨文件系统；上一次中断留下的
 * 同名临时文件会先被清除。
 * @param output - 输出文件路径。
 * @returns 临时文件路径。
 */
export function prepareTempSibling(output: string): string {
  mkdirSync(dirname(resolve(output)), { recursive: true })
  const temp = `${resolve(output)}.tmp-${process.pid}`
  if (existsSync(temp)) rmSync(temp)
  return temp
}

/**
 * 用临时文件原子替换输出。
 *
 * 直接 rename 覆盖，绝不先删输出：rename 失败（磁盘满、权限、跨设备）时上一份
 * 已安装的库仍在原处。覆盖成功后才记账，避免失败时留下「已覆盖」的假日志。
 * 本函数不删除失败后的临时文件；调用方应在准备临时文件后拥有完整安装事务，
 * 在 rename 成功前的任何失败路径清理自己本次创建的临时路径。
 * @param temp - 已写好的临时文件。
 * @param output - 输出文件路径。
 * @param log - 日志出口；覆盖已有输出时记录一行。
 */
export function commitTempSibling(temp: string, output: string, log: (line: string) => void): void {
  const replaced = existsSync(output)
  renameSync(temp, output)
  if (replaced) log(`输出已存在，覆盖: ${output}`)
}
