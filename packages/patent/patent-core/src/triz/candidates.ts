/**
 * 由已核验矛盾折出候选 PFIE 单元（纯函数，不调用模型）。
 *
 * 候选面与锚定面分离：矛盾的证据已逐条在交底书原文中定位，方案方向却是模型给出的
 * 手段假设，没有原文支撑。把两者混进同一张 `pfe_triples` 表会让无锚内容随四元组进入
 * 权利要求策略与说明书正文，正是 `groundedness` 与锚点校验要拦的事。因此本模块只产出
 * 待发明人确认的候选，交付面继续只读已锚定的四元组。
 * @module @deepseek-ai/dsh-patent-core/triz/candidates
 */

import type {
  TrizCandidateBuild,
  TrizCandidateSkip,
  TrizCandidateUnit,
  TrizContradiction,
  TrizPhysicalContradiction,
  TrizPrincipleRef,
  TrizSeparationRef,
} from './types.ts'
import { TRIZ_CANDIDATE_STATUS } from './types.ts'

/** 原理的行内引用「编号 名称」；名称缺失时只给编号。 */
function principleLabel(principle: TrizPrincipleRef): string {
  return principle.name.trim().length === 0 ? String(principle.number) : `${principle.number} ${principle.name}`
}

/** 分离原理的行内引用；名称缺失时只给 id。 */
function separationLabel(separation: TrizSeparationRef): string {
  return separation.name.trim().length === 0 ? separation.id : separation.name
}

/**
 * 把矛盾的推荐支撑与方案方向折成候选单元。
 *
 * 技术矛盾只有矩阵推荐原理可依；物理矛盾只有方向选定合法分离原理才可依。无支撑的
 * 方向不折候选，只计入 skipped：候选的发明认知必须由具名原理支撑，否则只是把模型
 * 的手段猜测换了个名字。
 * @param contradictions - 已核验的技术矛盾列表。
 * @param physicalContradictions - 已核验的物理矛盾列表。
 * @returns 候选单元与未折出候选的方向计数。
 */
export function buildTrizCandidateUnits(
  contradictions: readonly TrizContradiction[],
  physicalContradictions: readonly TrizPhysicalContradiction[] = [],
): TrizCandidateBuild {
  const units: TrizCandidateUnit[] = []
  const skipped: TrizCandidateSkip[] = []
  for (const contradiction of contradictions) {
    const directions = contradiction.solutionDirections.map(direction => direction.trim()).filter(direction => direction.length > 0)
    if (contradiction.principles.length === 0) {
      if (directions.length > 0) {
        skipped.push({
          contradictionId: contradiction.id,
          matrixStatus: contradiction.matrixStatus,
          directionCount: directions.length,
        })
      }
      continue
    }
    const principleText = contradiction.principles.map(principleLabel).join('、')
    const insight = `借助${principleText}化解「${contradiction.improving.name}」与「${contradiction.worsening.name}」的取舍`
    const effect = `改善${contradiction.improving.name}，且不以牺牲${contradiction.worsening.name}为代价`
    for (const direction of directions) {
      units.push({
        id: `K${units.length + 1}`,
        contradictionId: contradiction.id,
        problem: contradiction.statement,
        insight,
        feature: direction,
        effect,
        principles: contradiction.principles,
        separations: [],
        contradictionEvidence: contradiction.evidence,
        status: TRIZ_CANDIDATE_STATUS,
      })
    }
  }
  for (const physical of physicalContradictions) {
    let unsupported = 0
    for (const direction of physical.solutionDirections) {
      const text = direction.text.trim()
      if (text.length === 0) continue
      const separation = direction.separationId === undefined
        ? undefined
        : physical.separations.find(entry => entry.id === direction.separationId)
      if (separation === undefined) {
        unsupported += 1
        continue
      }
      const [demandA, demandB] = physical.demands
      const label = separationLabel(separation)
      units.push({
        id: `K${units.length + 1}`,
        contradictionId: physical.id,
        problem: physical.statement,
        insight: `借助「${label}」化解「${physical.parameter.name}」的「${demandA}」与「${demandB}」冲突`,
        feature: text,
        effect: `按「${label}」分别满足「${demandA}」与「${demandB}」，不取固定折中`,
        principles: [],
        separations: [separation],
        contradictionEvidence: physical.evidence,
        status: TRIZ_CANDIDATE_STATUS,
      })
    }
    if (unsupported > 0) {
      skipped.push({
        contradictionId: physical.id,
        matrixStatus: 'physical',
        directionCount: unsupported,
      })
    }
  }
  return { units, skipped }
}
