/**
 * merge 域原子：PFIE 四路提取融合（确定性，无 LLM）。
 *
 * 读 extract 的分键产出，按问题—发明认知配对或索引配对构造 PFIE 四元组，
 * 并给出按 parentId 链的层级读数。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/extract-merge
 */

import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateArray,
} from '../../handler.ts'
import { degraded } from './llm.ts'
import { PROBLEM_INSIGHT_MODE, parseProblemInsight } from './extract-pairing.ts'

// ---------------------------------------------------------------------------
// merge —— PFIE 四路提取融合（移植 Mady disclosure/graph.go mergeExtractionsNode）
// ---------------------------------------------------------------------------
//
// 确定性实现（无 LLM）：读 extract 的分键产出，按问题构造 PFIE 四元组。
//
// 有 `problem_insight` 时按条目配对：问题、发明认知与父子引用在同一次抽取中生成，
// 对应关系随条目传递，与数组顺序无关。没有该键时退回按索引配对的旧路径（legacy state、
// 只跑分键抽取的自定义计划），旧路径不产生层级。两条路径的多余特征/效果都并入末组；
// 索引路径的配对由构造而非校验，问题多于特征时越界组拿到空特征列表，这正是
// pfe-consistency 判定的结构事实。

/** merge 原子：融合 PFIE 提取结果为四元组。 */
export const mergeAtom: Atom = {
  name: 'merge',
  description: '融合 PFIE 提取结果（问题↔发明认知↔特征↔效果），产出 PFIE 四元组',
  category: 'extract',
  inputSchema: ['features', 'problems', 'effects', 'insight', 'problem_insight'],
  outputSchema: ['pfe_triples', 'merge_result'],
}

/**
 * PFIE 四元组：一个问题与对应的发明认知、特征、效果。
 *
 * `insight` 可选：下游消费方（keywords/novelty/draft-claims）只读问题与特征，未经
 * 问题—发明认知配对抽取的管线不应因为缺发明认知而整体降级。
 */
export type PFETriple = {
  id: string
  problem: string
  /** 发明认知：使本组特征得以奏效的机制层认知；缺省表示本组未提炼。 */
  insight?: string
  /** 上位四元组的 id（merge 由配对条目的 parent 换算）；缺省表示本组即顶层构思。 */
  parentId?: string
  features: string[]
  effects: string[]
}

/** 沿 parentId 链得到的层级读数。 */
export type PfeHierarchy = {
  /** 没有上位四元组的组数（独权应对准的构思个数）。 */
  roots: number
  /** 最长父子链的层数；顶层计为 1，无层级时亦为 1。 */
  maxDepth: number
  /** 每个父组下挂的子组 id，按四元组原序。 */
  children: Map<string, string[]>
}

/**
 * 按 parentId 链给出四元组的层级读数。
 *
 * 配对路径下抽取阶段已把父子引用校验为森林（{@link checkPairingGraph}）；`visited` 只让
 * 直接按字面构造出的环状输入能终止遍历，不在此处判罚。
 * @param triples - PFIE 四元组。
 * @returns 顶层组数、最大层深与父子邻接表。
 */
export function readPfeHierarchy(triples: readonly PFETriple[]): PfeHierarchy {
  const byId = new Map(triples.map(triple => [triple.id, triple]))
  const children = new Map<string, string[]>()
  let roots = 0
  let maxDepth = 1
  for (const triple of triples) {
    if (triple.parentId === undefined) {
      roots += 1
    } else {
      const siblings = children.get(triple.parentId) ?? []
      children.set(triple.parentId, [...siblings, triple.id])
    }
    const visited = new Set<string>([triple.id])
    let cursor = triple.parentId === undefined ? undefined : byId.get(triple.parentId)
    let depth = 1
    while (cursor !== undefined && !visited.has(cursor.id)) {
      visited.add(cursor.id)
      depth += 1
      cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId)
    }
    if (depth > maxDepth) maxDepth = depth
  }
  return { roots, maxDepth, children }
}

/**
 * 把超出锚点数的特征/效果（索引路径另有多余发明认知）并入末组；没有任何组时构造
 * 一个空问题组。两条配对路径共用。
 * @param triples - 已由锚点构造的四元组，原地追加。
 * @param features - 超出锚点数的特征，按原序并入。
 * @param effects - 超出锚点数的效果，按原序并入。
 * @param insights - 索引路径下超出问题数的发明认知，以 `；` 追加到末组。
 */
function appendSurplus(
  triples: PFETriple[],
  features: readonly string[],
  effects: readonly string[],
  insights: readonly string[] = [],
): void {
  if (features.length === 0 && effects.length === 0 && insights.length === 0) return
  const last = triples.at(-1)
  if (last === undefined) {
    triples.push({
      id: 'T1',
      problem: '',
      ...(insights.length > 0 ? { insight: insights.join('；') } : {}),
      features: [...features],
      effects: [...effects],
    })
    return
  }
  last.features.push(...features)
  last.effects.push(...effects)
  if (insights.length > 0) {
    last.insight = [last.insight, ...insights]
      .filter((value): value is string => value !== undefined)
      .join('；')
  }
}

/** merge 执行器：按问题—发明认知配对或索引配对，把提取结果构造成 PFIE 四元组。 */
export class MergeHandler implements StageHandler {
  readonly name = 'merge'
  readonly category = 'extract' as const

  /**
   * 执行 merge 阶段（提取结果配对为 PFIE 四元组），返回下一管线状态。
   * @param input - 阶段执行输入（state）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const features = getStateArray(state, 'features').map(String).filter(Boolean)
    const effects = getStateArray(state, 'effects').map(String).filter(Boolean)
    // 存在即按配对数组合并：给出但非法时降级，不得静默退回索引配对。
    const rawPairs = state[PROBLEM_INSIGHT_MODE]
    const parsedPairs = rawPairs === undefined ? undefined : parseProblemInsight(rawPairs)
    if (parsedPairs !== undefined && !parsedPairs.ok) {
      return degraded('merge', parsedPairs.reason)
    }
    const pairs = parsedPairs?.values
    const problems = pairs === undefined
      ? getStateArray(state, 'problems').map(String).filter(Boolean)
      : pairs.map(entry => entry.problem)
    const insights = getStateArray(state, 'insight').map(String).filter(Boolean)
    if (
      problems.length + features.length + effects.length
      + (pairs === undefined ? insights.length : 0) === 0
    ) {
      return degraded('merge', '四路提取结果均为空（state.problem_insight/features/problems/effects/insight）')
    }
    const pairIndexes = new Map((pairs ?? []).map((pair, index) => [pair.id, index] as const))
    const triples: PFETriple[] = pairs === undefined
      ? problems.map((problem, i) => ({
        id: `T${i + 1}`,
        problem,
        ...(insights[i] !== undefined ? { insight: insights[i] } : {}),
        features: features[i] !== undefined ? [features[i]] : [],
        effects: effects[i] !== undefined ? [effects[i]] : [],
      }))
      : pairs.map((pair, i) => {
        // parent 已在同一次输出内闭合，此处只把条目 id 换成四元组 id。
        const parentIndex = pair.parent === undefined ? undefined : pairIndexes.get(pair.parent)
        return {
          id: `T${i + 1}`,
          problem: pair.problem,
          ...(pair.insight !== undefined ? { insight: pair.insight } : {}),
          ...(parentIndex === undefined ? {} : { parentId: `T${parentIndex + 1}` }),
          features: features[i] !== undefined ? [features[i]] : [],
          effects: effects[i] !== undefined ? [effects[i]] : [],
        }
      })
    // 多于问题数的特征/效果（以及索引路径的多余发明认知）并入最后一个三元组。
    appendSurplus(
      triples,
      features.slice(problems.length),
      effects.slice(problems.length),
      pairs === undefined ? insights.slice(problems.length) : [],
    )
    const insightCount = pairs === undefined
      ? insights.length
      : pairs.filter(pair => pair.insight !== undefined).length
    const pairing = pairs === undefined ? 'index' : PROBLEM_INSIGHT_MODE
    const summary = `PFIE 融合：${problems.length} 个问题 / ${insightCount} 条发明认知 / ${features.length} 个特征 / ${effects.length} 个效果（配对: ${pairing}）`
    // 索引路径没有父子信息可读，不伪造「一层构思」；配对路径额外给出层级读数。
    const hierarchy = pairs === undefined
      ? undefined
      : readPfeHierarchy(triples)
    return {
      pfe_triples: triples,
      merge_result: hierarchy === undefined
        ? summary
        : `${summary}。层级：顶层 ${hierarchy.roots} 组，最长链 ${hierarchy.maxDepth} 层`,
    }
  }
}
