/**
 * src/patent/graph — 图状态工具：深拷贝快照 + 类型安全读写。
 *
 * 深拷贝用 structuredClone（Node >= 17 全局可用；本项目 Node >= 22.13），
 * 保留 int64/Date 等类型（不做 JSON 往返），对齐 Mady PregelState.Clone 的
 * "保留类型"设计意图。
 */

import { GraphEngineError, type GraphState } from './types.ts'

/** 深拷贝图状态（BSP 快照）。
 *
 * 不可克隆的值（函数、Symbol、带闭包的类实例）直接报错：JSON 往返会把它们静默删掉，
 * 同一超步的兄弟节点随后看到的快照与真实状态不一致，且没有任何降级标记。
 * @param state - 要拷贝的图状态。
 * @returns 深拷贝后的图状态。
 */
export function cloneState(state: GraphState): GraphState {
  try {
    return structuredClone(state)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new GraphEngineError(
      `图状态无法深拷贝：state 含不可克隆值（函数、Symbol 或类实例），请改为保存可序列化数据（${detail}）`,
    )
  }
}

export { getStateString, getStateArray } from '../atoms/handler.ts'
