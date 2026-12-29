/**
 * 本包原子与阶段处理器注册进全局注册表。
 * @module @deepseek-ai/dsh-patent-tools/wiring/atoms
 */

import type { Context } from '@deepseek-ai/cordis'
import { globalAtomRegistry, globalStageHandlerRegistry } from '@deepseek-ai/dsh-patent-core'
import type { Atom, StageHandler } from '@deepseek-ai/dsh-patent-core'

/**
 * 把本包自有的 atom/handler 注册包装为 Cordis effect：插件 dispose 时撤销本次注册。
 *
 * patent-core 的内置 atom 由 `registerBuiltinAtoms()` 全局共享，归属核心而非单个插件，
 * 不在本 effect 内撤销。
 * @param ctx - 插件上下文。
 * @param pairs - 本包注册的 atom 与 handler。
 */
export function registerPackageAtoms(
  ctx: Context,
  pairs: readonly { atom: Atom; handler: StageHandler }[],
): void {
  ctx.effect(
    () => {
      const disposers = pairs.flatMap(({ atom, handler }) => [
        globalAtomRegistry.register(atom),
        globalStageHandlerRegistry.register(handler),
      ])
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    },
    'patent-tools: workflow atoms',
  )
}
