/**
 * 测试用根 Context 生命周期：用例内新建的根 Context 登记后由 `afterEach` 统一释放，
 * 避免插件效果、监听器与子进程在测试进程里累积。
 * @module @deepseek-ai/dsh-patent-tools/tests/context-lifecycle
 */

import type { Context } from '@deepseek-ai/cordis'

const tracked: Context[] = []

/**
 * 登记一个测试根 Context。
 * @param ctx - 待登记的根 Context。
 * @returns 原样返回的 Context，便于包住 `new Context()`。
 */
export function trackContext(ctx: Context): Context {
  tracked.push(ctx)
  return ctx
}

/**
 * 释放当前用例登记的全部根 Context。
 * @returns 全部释放完成的 Promise。
 */
export async function disposeTrackedContexts(): Promise<void> {
  for (const ctx of tracked.splice(0)) await ctx.fiber.dispose()
}
