/**
 * 附图草稿工具共用的错误映射与案卷解析。
 *
 * `draft_patent_figure` 与 `finalize_patent_figure` 共享草稿领域错误的工具码映射、
 * 图号参数校验、案卷目录解析与带映射的草稿读取，避免两份工具维护同一份边界。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/draft-tool
 */

import { lookupCaseRoot } from '@deepseek-ai/dsh-patent-core-host'
import { PatentToolError } from '../../error.ts'
import { FigureDraftError } from '../../figure/draft.ts'
import type { FigureDraft } from '../../figure/draft.ts'
import { readFigureDraftFile } from '../../figure/draft-store.ts'

/**
 * 把草稿领域错误映射为工具错误。
 * @param error - 捕获的异常。
 * @param tool - 调用工具名，写入错误上下文。
 * @returns 非草稿错误原样返回；草稿错误换成带工具错误码的 `PatentToolError`。
 */
export function mapFigureDraftError(error: unknown, tool: string): unknown {
  if (!(error instanceof FigureDraftError)) return error
  let code: 'file_stale_version' | 'file_conflict' | 'tool_execution_failed' = 'tool_execution_failed'
  if (error.code === 'stale-revision') code = 'file_stale_version'
  else if (error.code === 'conflict' || error.code === 'invalid-transition') code = 'file_conflict'
  return new PatentToolError(code, error.message, { tool })
}

/**
 * 校验并返回附图图号参数。
 * @param figureNumber - 工具输入图号。
 * @param tool - 调用工具名，写入错误上下文。
 * @returns 通过校验的图号。
 * @throws PatentToolError 图号不是大于 0 的整数（`invalid_tool_input`）。
 */
export function requireFigureNumber(figureNumber: number, tool: string): number {
  if (!Number.isInteger(figureNumber) || figureNumber < 1) {
    throw new PatentToolError('invalid_tool_input', `figure_number 必须是大于 0 的整数：${String(figureNumber)}`, { tool })
  }
  return figureNumber
}

/**
 * 校验并返回可选的图数参数。
 * @param figureCount - 工具输入的 figure_count。
 * @param figureNumber - 当前图号，图数不得小于它。
 * @param tool - 调用工具名，写入错误上下文。
 * @returns 通过校验的图数；未给出时为 undefined。
 * @throws PatentToolError 图数不是不小于图号的整数（`invalid_tool_input`）。
 */
export function requireFigureCount(
  figureCount: number | undefined,
  figureNumber: number,
  tool: string,
): number | undefined {
  if (figureCount !== undefined
    && (!Number.isInteger(figureCount) || figureCount < figureNumber)) {
    throw new PatentToolError(
      'invalid_tool_input',
      `figure_count 必须是不小于图号 ${figureNumber} 的整数：${String(figureCount)}`,
      { tool },
    )
  }
  return figureCount
}

/**
 * 解析工具调用对应的案卷目录。
 * @param options - 案号、调用工作目录、部署工作根与路径允许开关。
 * @returns 案卷目录绝对路径。
 * @throws PatentToolError 案号无法解析到案卷目录（`invalid_tool_input`）。
 */
export function resolveFigureDraftCaseDir(options: {
  readonly caseId: string
  readonly cwd: string
  readonly workRoot?: string | undefined
  readonly allowCasePath?: boolean | undefined
  readonly tool: string
}): string {
  const caseRoot = lookupCaseRoot({
    caseId: options.caseId,
    workRoot: options.workRoot,
    cwd: options.cwd,
    createNameError: message => new PatentToolError('invalid_tool_input', message, { tool: options.tool }),
    ...(options.allowCasePath === true ? { allowCasePath: true } : {}),
  })
  if (caseRoot.kind === 'unresolved') {
    throw new PatentToolError('invalid_tool_input', `无法解析案卷目录：案号 ${options.caseId}`, { tool: options.tool })
  }
  return caseRoot.dir
}

/**
 * 读取案卷中的附图草稿并把草稿领域错误映射为工具错误。
 * @param caseDir - 案卷目录。
 * @param figureNumber - 图号。
 * @param tool - 调用工具名，写入错误上下文。
 * @returns 草稿状态；尚未建立草稿时 undefined。
 * @throws PatentToolError 草稿文件损坏或领域错误。
 */
export async function readFigureDraftForTool(
  caseDir: string,
  figureNumber: number,
  tool: string,
): Promise<FigureDraft | undefined> {
  try {
    return await readFigureDraftFile(caseDir, figureNumber)
  } catch (error) {
    throw mapFigureDraftError(error, tool)
  }
}
