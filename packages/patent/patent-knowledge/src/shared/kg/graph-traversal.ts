/**
 * src/knowledge/shared/kg — 图谱遍历（图算法独立模块）。
 *
 * 从 kg-store.ts 拆出（A4 轮次 3）：getNeighbors / listByType /
 * expandNeighbors 三个图操作独立成类，经构造注入 prepared statements 与
 * getNode 回读钩子（无 DB 生命周期责任，可独立单测）。
 * @module @deepseek-ai/dsh-patent-knowledge/shared/kg/graph-traversal
 */

import type { StatementSync } from 'node:sqlite'
import { resolveResultLimit } from '@deepseek-ai/dsh-knowledge-core'
import type { KgNode } from '../../patent/types.ts'

/** 单次邻居查询的 limit 上限。 */
const MAX_NEIGHBOR_LIMIT = 200
/** 按类型列表的 limit 上限。 */
const MAX_LIST_LIMIT = 200
/** 多跳展开的 depth 上限。 */
const MAX_EXPAND_DEPTH = 5
/** 多跳展开每层邻居的 limit 上限。 */
const MAX_EXPAND_LIMIT = 200

/** 图谱邻居（目标节点 id + 关系类型）。 */
export type KgNeighbor = {
  /** 邻居节点 id */
  targetId: string
  /** 关系类型（CITES / RELATED_TO / SIMILAR_TO / CONTAINS / DEFINES…） */
  relation: string
}

/** 图谱遍历（邻居/按类型列表/多跳展开等图操作）。 */
export class GraphTraversal {
  constructor(
    private readonly stmts: {
      stmtNeighbors: StatementSync
      stmtNeighborsByRelation: StatementSync
      stmtListByType: StatementSync
    },
    private readonly getNode: (id: string) => KgNode | undefined,
  ) {}

  /**
   * 查询节点的出向邻居（按 relation 过滤可选）。
   * @param nodeId 节点 id。
   * @param relation 关系类型过滤，省略时不限关系。
   * @param limit 返回邻居数量上限（默认 20；非有限值回退默认、截断并限定在 1–200）。
   * @returns 邻居节点列表。
   */
  getNeighbors(nodeId: string, relation?: string, limit = 20): KgNeighbor[] {
    const capped = resolveResultLimit(limit, 20, MAX_NEIGHBOR_LIMIT)
    const rows = relation
      ? (this.stmts.stmtNeighborsByRelation.all(nodeId, relation, capped) as Array<{
        target: string
        relation: string
      }>)
      : (this.stmts.stmtNeighbors.all(nodeId, capped) as Array<{ target: string; relation: string }>)
    return rows.map(r => ({ targetId: r.target, relation: r.relation }))
  }

  /**
   * 按类型列出节点（用于图谱浏览/过滤）。
   * @param nodeType 节点类型。
   * @param limit 返回数量上限（默认 50；非有限值回退默认、截断并限定在 1–200）。
   * @returns 该类型的节点列表。
   */
  listByType(nodeType: string, limit = 50): KgNode[] {
    const capped = resolveResultLimit(limit, 50, MAX_LIST_LIMIT)
    const rows = this.stmts.stmtListByType.all(nodeType, capped) as Array<{ id: string }>
    return rows.map(r => this.getNode(r.id)).filter((n): n is KgNode => n !== undefined)
  }

  /**
   * 展开某个节点的邻居（去重后），附带节点详情。
   * @param nodeId 节点 id。
   * @param relation 关系类型过滤，省略时不限关系。
   * @param depth 展开深度（默认 2；非有限值回退默认、截断并限定在 1–5）。
   * @param limit 每个前沿节点返回的邻居上限（不是整层总量；默认 20；非有限值回退默认、截断并限定在 1–200）。
   * @returns 展开得到的邻居节点及其关系列表。
   */
  expandNeighbors(nodeId: string, relation?: string, depth = 2, limit = 20): Array<{ node: KgNode; relation: string }> {
    const maxDepth = resolveResultLimit(depth, 2, MAX_EXPAND_DEPTH)
    const cappedLimit = resolveResultLimit(limit, 20, MAX_EXPAND_LIMIT)
    const seen = new Set<string>([nodeId])
    const result: Array<{ node: KgNode; relation: string }> = []
    let frontier = [nodeId]

    for (let d = 0; d < maxDepth && frontier.length > 0; d++) {
      const next: string[] = []
      for (const id of frontier) {
        const neighbors = this.getNeighbors(id, relation, cappedLimit)
        for (const n of neighbors) {
          if (seen.has(n.targetId)) continue
          seen.add(n.targetId)
          const node = this.getNode(n.targetId)
          if (node) {
            result.push({ node, relation: n.relation })
            next.push(n.targetId)
          }
        }
      }
      frontier = next
    }
    return result
  }
}
