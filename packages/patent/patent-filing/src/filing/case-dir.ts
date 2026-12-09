/**
 * 案卷目录解析：与 `resolvePatentOutputDir` 的案卷判定同源。
 *
 * 成文与最终核验都要按案号找到验收制品所在的案卷；两处共用这一份判定，避免
 * `workbenchCaseRoot`、绝对案号与「就在案卷目录内调用」三种写法分叉。
 * @module @deepseek-ai/dsh-patent-filing/filing/case-dir
 */

import { existsSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { assertDeliverableName, MATTER_LOG_FILENAME } from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'

/**
 * 解析案卷目录。
 *
 * 优先 `<workRoot>/<案号>`；没有工作根时接受绝对案号或含分隔符的相对案号；最后
 * 在案卷目录内调用时认当前目录。都解析不出时返回 undefined，由调用方按门禁档位
 * 拒绝或记提示，不猜路径。
 * @param input - 携带案号的请求。
 * @param workRoot - 部署配置的 `workbenchCaseRoot`。
 * @param cwd - 工作目录。
 * @returns 案卷目录绝对路径；无法确定时为 undefined。
 * @throws PatentFilingError 配置了工作根而成文给出的案号不是单段目录名时。
 */
export function resolveCaseDir(
  input: { readonly caseId?: string | undefined },
  workRoot: string | undefined,
  cwd: string,
): string | undefined {
  const caseId = input.caseId
  if (caseId === undefined) return undefined
  const root = workRoot?.trim()
  if (root !== undefined && root !== '') {
    // 工作根下的案号只能是单段目录名：`../` 或绝对路径会把验收读取与交付引用写到案卷根之外。
    assertDeliverableName(caseId, '案号', message => new PatentFilingError(message, 'invalid_tool_input'))
    return resolve(resolve(cwd, root), caseId)
  }
  if (isAbsolute(caseId) || caseId.includes('/') || caseId.includes('\\')) return resolve(cwd, caseId)
  if (caseId === basename(cwd) && existsSync(join(cwd, MATTER_LOG_FILENAME))) return cwd
  return undefined
}
