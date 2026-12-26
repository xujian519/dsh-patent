/**
 * CAD 工具共用的案卷目录约束。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/cad-case-directory
 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../../error.ts'

/**
 * 把调用方给出的 case_dir 限制在授权工作区并确认它是可读目录。
 * @param cwd - 当前调用目录，用于解析相对路径。
 * @param workspaceRoot - 授权工作区根。
 * @param requested - 调用方给出的案卷目录路径。
 * @param tool - 工具名，写入结构化错误。
 * @returns 已确认存在的案卷目录绝对路径。
 */
export async function resolveCadCaseDirectory(
  cwd: string,
  workspaceRoot: string,
  requested: string,
  tool: string,
): Promise<string> {
  const root = resolve(workspaceRoot)
  const caseDir = resolveConfinedPath(resolve(cwd, requested), root, 'case_dir', () =>
    new PatentToolError('invalid_tool_input', `case_dir 越出授权工作区：${requested}`, { tool }))
  try {
    if (!(await stat(caseDir)).isDirectory()) {
      throw new PatentToolError('invalid_tool_input', `case_dir 不是目录：${requested}`, { tool })
    }
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    throw new PatentToolError('file_not_found', `case_dir 不可读：${requested}：${errorMessage(error)}`, { tool })
  }
  return caseDir
}
