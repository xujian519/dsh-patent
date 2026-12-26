/**
 * 案卷目录解析：与 `resolvePatentOutputDir` 的案卷判定同源，解析逻辑本身在
 * `patent-core` 的 `lookupCaseRoot`（成文与工具两处共用一份）。
 *
 * 成文与最终核验都要按案号找到验收制品所在的案卷；这里只把无法确定映射为
 * undefined，由调用方按门禁档位拒绝或记提示。
 * @module @deepseek-ai/dsh-patent-filing/filing/case-dir
 */

import { lookupCaseRoot } from '@deepseek-ai/dsh-patent-core-host'
import { PatentFilingError } from '../types.ts'

/**
 * 解析案卷目录。
 *
 * 解析顺序见 `lookupCaseRoot`：`<workRoot>/<案号>` → 绝对/相对案号 → 当前案卷目录 →
 * 工作流工具建出的 `data/cases/<案号>` 树。都解析不出时返回 undefined，不猜路径。
 * @param input - 携带案号的请求。
 * @param workRoot - 部署配置的 `workbenchCaseRoot`。
 * @param cwd - 工作目录。
 * @param allowCasePath - 是否允许案号携带路径形式；缺省 false。
 * @returns 案卷目录绝对路径；无法确定时为 undefined。
 * @throws PatentFilingError 案号不是单段目录名且未允许路径形式时。
 */
export function resolveCaseDir(
  input: { readonly caseId?: string | undefined },
  workRoot: string | undefined,
  cwd: string,
  allowCasePath = false,
): string | undefined {
  const found = lookupCaseRoot({
    caseId: input.caseId,
    workRoot,
    cwd,
    allowCasePath,
    createNameError: message => new PatentFilingError(message, 'invalid_tool_input'),
  })
  if (found.kind === 'unresolved') return undefined
  return found.dir
}
