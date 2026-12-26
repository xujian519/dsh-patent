/**
 * 验收文件副本路径的越界防护。
 *
 * 验收记录本身写入案卷的内容寻址存储；`acceptance_out` 只是给调用方看的副本，
 * 因此允许落在工作目录或案卷目录内，二者之外的路径一律拒绝。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/acceptance-path
 */

import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { PatentToolError } from '../../error.ts'

/**
 * 解析验收文件副本路径。
 * @param path - 调用方给出的路径。
 * @param cwd - 工作目录。
 * @param caseDir - 案卷目录。
 * @param tool - 报错归属的工具名。
 * @returns 绝对路径。
 * @throws PatentToolError 路径越出两个允许根。
 */
export function resolveAcceptancePath(path: string, cwd: string, caseDir: string, tool: string): string {
  let firstError: unknown
  for (const root of [cwd, caseDir]) {
    try {
      return resolveConfinedPath(path, root, '验收文件路径', message => new PatentToolError(
        'invalid_tool_input',
        message,
        { tool },
      ))
    } catch (error) {
      firstError ??= error
    }
  }
  /* v8 ignore next 2 -- 循环至少尝试一次，firstError 必然已赋值。 */
  const detail = firstError instanceof Error ? firstError.message : `验收文件路径越界：${path}`
  throw new PatentToolError('invalid_tool_input', detail, { tool })
}
