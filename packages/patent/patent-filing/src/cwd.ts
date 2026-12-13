/**
 * 成文/验收工具的路径基准：调用会话的工作目录。
 *
 * 桌面应用里 `process.cwd()` 是启动目录，不是会话工作区；相对 `caseId`、`outputDir`
 * 与 docx 路径都必须按会话目录解析，才能落在案卷内。
 * @module @deepseek-ai/dsh-patent-filing/cwd
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

/** 一次工具调用的路径基准解析器。 */
export type ToolCwdResolver = (exec: ToolRunContext) => Promise<string>

/**
 * 构造成文/验收工具使用的路径基准解析器。
 * @param ctx - 注册工具的插件上下文。
 * @returns 按调用解析会话目录的解析器。
 */
export function toolCwdResolver(ctx: Context): ToolCwdResolver {
  return async (exec) => {
    if (exec.agent === undefined) return process.cwd()
    const working = ctx.get('workingDirectory')
    return working === undefined
      ? exec.agent.session.header.cwd ?? process.cwd()
      : working.ensure(exec.agent, exec.signal)
  }
}

/**
 * 一次工具调用的路径基准：显式 `cwd` 优先，其次按调用解析，最后退回进程目录。
 * @param options - 工具依赖里的显式目录与解析器。
 * @param exec - 当前工具调用。
 * @returns 解析后的绝对目录。
 */
export async function callCwd(
  options: { readonly cwd?: string; readonly resolveCwd?: ToolCwdResolver },
  exec: ToolRunContext,
): Promise<string> {
  if (options.cwd !== undefined) return options.cwd
  return options.resolveCwd === undefined ? process.cwd() : options.resolveCwd(exec)
}
