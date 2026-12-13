/**
 * 专利工具的路径基准：调用会话的工作目录。
 *
 * 这些工具把相对路径解析成案卷文件，必须与 `read` / `write` / `bash` 使用同一目录。
 * 打包后的桌面应用里 `process.cwd()` 是启动目录（例如 profile 目录），不是会话工作区；
 * 以它为基准会把成文 docx、附图与工作流记录写到案卷之外。
 *
 * 有 Agent 时读取 `workingDirectory`（与文件工具同一服务，支持会话内切换目录）；
 * 服务缺失时回退会话头的 cwd；没有 Agent 的库调用才用进程目录。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/cwd
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

/** 一次工具调用的路径基准解析器。 */
export type ToolCwdResolver = (exec: ToolRunContext) => Promise<string>

/**
 * 构造本组合使用的路径基准解析器。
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
 * @param deps - 工具依赖里的显式目录与解析器。
 * @param exec - 当前工具调用。
 * @returns 解析后的绝对目录。
 */
export async function callCwd(
  deps: { readonly cwd?: string; readonly resolveCwd?: ToolCwdResolver },
  exec: ToolRunContext,
): Promise<string> {
  if (deps.cwd !== undefined) return deps.cwd
  return deps.resolveCwd === undefined ? process.cwd() : deps.resolveCwd(exec)
}
