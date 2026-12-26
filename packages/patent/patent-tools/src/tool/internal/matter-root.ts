/**
 * 当前会话所属案卷目录的识别：从工作目录向上找到第一个含事件日志的目录。
 *
 * 附图索引工作区级共享，条目必须记住自己来自哪个案卷，检索才能只返回本案附图。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/matter-root
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { MATTER_LOG_FILENAME } from '@deepseek-ai/dsh-patent-core-host'

/**
 * Find the case directory containing `cwd`.
 *
 * The match is on the literal path: a case entered through a symlink returns
 * that symlink's path, so the same case reached through two names yields two
 * identities and search fails closed rather than mixing cases.
 * @param cwd - the session working directory.
 * @returns the nearest ancestor carrying the matter log, or undefined when
 *   the working directory is outside a case.
 */
export function findMatterRoot(cwd: string): string | undefined {
  let dir = resolve(cwd)
  for (;;) {
    if (existsSync(join(dir, MATTER_LOG_FILENAME))) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}
