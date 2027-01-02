/**
 * 撰写域原子：claim-strategy（权利要求策略表，成文前的特征归属决策）。
 *
 * 模型只决定「哪些特征进独权、哪些进从权、怎么分层」，文本随后由
 * {@link draftClaims} 确定性渲染。本原子把决策固化成一张带原文锚点的表：
 *
 * - 每条特征必须给出来自 `source_text` 的逐字摘录，经 `locateQuote` 复核；
 *   任一特征没有命中原文即阶段失败，不降级成空表继续写；
 * - `prior_art_ref` 只接受 `novelty_conclusion` 或已过滤文献中出现过的编号，
 *   否则失败；文献未点名最接近现有技术时写 `null`；
 * - 从权树由模型给出；本阶段校验编号从 2 起连续、引用方向与 feature_id，
 *   `draftClaims` 再做形式校验；
 * - PFIE 条目带 `parentId` 时按层级分层：必要特征覆盖顶层条目，下位条目的特征作为
 *   可选特征进入从权；报告里的顶层组数与最长链取自 `pfe-consistency` 的产出，
 *   本阶段不重复走父子链；
 * - 调用方注入 `confirmed_features` 时按同一校验读取该表，不再调用模型改写归属。
 *
 * 输出 `claim_strategy` 为 JSON（不进交付正文），`claim_strategy_report` 供
 * `review_gate` 人工复核。
 *
 * 策略表类型、JSON Schema 与逐字段读取在 claim-strategy-parse.ts，锚点与从权树
 * 判定在 claim-strategy-build.ts，报告渲染在 claim-strategy-report.ts；本模块保留
 * 既有导出路径，只做提示词组装与阶段编排。
 */

import { resolveInventionTitle } from '../../../disclosure-text.ts'
import { buildPfeReference } from '../../../pfie/prompt-reference.ts'
import { tryParseJson } from '../../../llm-json.ts'
import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateArray,
  getStateString,
} from '../../handler.ts'
import { dataBlock, withStageWritingSkills } from '../../../prompt-hygiene.ts'
import { readAtomTunables } from '../../tunables.ts'
import { callLlm, degraded, requireLlm } from './llm.ts'
import { buildStrategy } from './claim-strategy-build.ts'
import {
  CLAIM_STRATEGY_SCHEMA,
  readConfirmed,
} from './claim-strategy-parse.ts'
import { readHierarchyReading, renderClaimStrategyReport } from './claim-strategy-report.ts'
import { readStateText } from './state-keys.ts'

export type {
  ClaimFeatureKind,
  ClaimStrategy,
  ClaimStrategyFeature,
  ClaimStrategyNode,
  ClaimStrategySubjectGroup,
  ConfirmedClaimStrategy,
  ConfirmedFeature,
} from './claim-strategy-parse.ts'
export { renderClaimStrategyReport } from './claim-strategy-report.ts'

/** claim-strategy 原子：带原文锚点的特征归属与从权分层。 */
export const claimStrategyAtom: Atom = {
  name: 'claim-strategy',
  description:
    '权利要求策略：逐条给出必要/可选特征与原文锚点、从权树与最接近现有技术编号，锚点未命中或文献编号编造即阶段失败',
  category: 'extract',
  inputSchema: [
    'pfe_triples',
    'merge_result',
    'features',
    'pfe_consistency_report',
    'novelty_conclusion',
    'prior_art',
    'source_text',
    'tech_domain',
    'title',
    'invention_title',
    'confirmed_features',
    'insight_confirmations',
  ],
  outputSchema: ['claim_strategy', 'claim_strategy_report', 'resolved_tech_domain'],
  usesModel: true,
}

/**
 * 读取发明名称：显式标题优先，其次原文首行。
 * @param state - 阶段执行态。
 * @param source - 交底书原文。
 * @returns 发明名称；两处都为空时用「技术方案」。
 */
function resolveInventionName(state: PipelineState, source: string): string {
  const explicit = getStateString(state, 'title').trim() || getStateString(state, 'invention_title').trim()
  return resolveInventionTitle(source, explicit, 25)
}

/** claim-strategy 执行器：调用模型（或读取确认表）并复核锚点与文献编号。 */
export class ClaimStrategyHandler implements StageHandler {
  readonly name = 'claim-strategy'
  readonly category = 'extract' as const

  /**
   * 执行权利要求策略阶段。
   * @param input - 阶段执行输入（state 携带交底书、PFIE、新颖性结论与已过滤文献）。
   * @returns `claim_strategy` / `claim_strategy_report`，或降级片段。
   */
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = input
    const tuned = readAtomTunables(state, { temperature: 0.1, promptLimit: 12000 })
    if (!tuned.ok) return degraded('claim-strategy', tuned.reason)
    const { temperature, promptLimit } = tuned.tunables
    const source = readStateText(state, 'source_text')
    if (source === undefined) return degraded('claim-strategy', '输入为空（state.source_text 缺失）')
    const novelty = getStateString(state, 'novelty_conclusion')
    const priorArt = getStateArray(state, 'prior_art')
    const name = resolveInventionName(state, source)
    const maxClaims = state['max_claims']
    const maxClaimCount = typeof maxClaims === 'number' && Number.isInteger(maxClaims) && maxClaims > 0 ? maxClaims : undefined
    const domain = getStateString(state, 'tech_domain')
    const confirmed = readConfirmed(state['confirmed_features'])
    if (typeof confirmed === 'string') return degraded('claim-strategy', confirmed)

    let raw: Record<string, unknown>
    if (confirmed !== undefined) {
      raw = confirmed
    } else {
      const missing = requireLlm(provider, 'claim-strategy')
      if (missing) return missing
      const pfeTriples = getStateArray(state, 'pfe_triples')
      const pfeFeatures = getStateArray(state, 'features')
      const pfe = buildPfeReference(
        pfeTriples,
        source,
        getStateArray(state, 'insight_confirmations'),
        getStateString(state, 'merge_result'),
        pfeFeatures,
      )
      const priorArtText = priorArt.length > 0 ? JSON.stringify(priorArt, null, 2) : '(无已过滤文献)'
      const prompt = withStageWritingSkills([
        '你是专利代理师，负责在撰写权利要求正文前确定特征归属与从权分层。',
        '只做决定，不写权利要求正文；正文随后由确定性渲染器按你的策略表生成。',
        '要求：',
        '- 先枚举交底书支持的保护客体（产品/方法/系统/用途）：每个有独立技术方案的客体填写 subject_groups 的一项，给出 subject、claim_name（该客体的权利要求主题名称，不含「一种」前缀，如「牙种植体」或「牙种植体的制备方法」）、essential_features、optional_features 与 dependent_tree（编号在本组内从 2 起连续）；只有一个客体时不要填 subject_groups，改用顶层字段；',
        '- 多客体时不得把方法特征混入产品独权，反之亦然；每个客体的独立权利要求都应独立解决一个技术问题；',
        '- 必要特征：解决技术问题不可缺少的特征，全部进入独立权利要求；不得混入实施例细节；',
        '- 可选特征：优选方案、备用方案或数值范围，进入从属权利要求；',
        '- essential_features 与 optional_features 的每一项都是对象，必须含 id（如 F1、F2，全表唯一）、text、anchor；可选特征另加 kind（fallback/preferred/range 之一）；',
        '- dependent_tree 的每一项都是对象，必须含 number（从权序号，整数，2 起连续）、parent（被引用的权项号，或表示择一引用的数组）、feature_id；',
        '- dependent_tree 的 feature_id 必须引用上面给出的 id，不得引用 PFIE 编号或数组序号；',
        ...(maxClaimCount === undefined
          ? []
          : [`- 本次撰写指令的权项上限为 ${maxClaimCount} 项：dependent_tree 至多 ${maxClaimCount - 1} 项从权；优先保留与独立权利要求有结构关系的从权，其余特征不列或写入 notes。`]),
        '- PFIE 条目带 parentId 时表示它是该上位条目的下位拆解：独权的必要特征必须覆盖每一个顶层条目（无 parentId）的问题与已确认的发明认知；未确认的发明认知已被剔除，不得作为依据；下位条目的特征进可选特征（kind 取 fallback 或 preferred），其从权项挂在承接该上位条目特征的那一项下；',
        '- 【PFIE 参考】中只保留已确认的发明认知；只有已确认的发明认知可视为发明人陈述，未确认的发明认知不能作为独立权利要求的依据；',
        '- 出现两个以上顶层条目时，先判断它们是否共享同一特定技术特征（第31条第1款）：共享则写一个独权并把各顶层特征归入必要特征，不共享则只为主构思写独权，其余在 notes 里说明应分案；',
        '- anchor 必须逐字摘录技术交底书原文，用于程序复核；摘录不得改写、拼接或转述；',
        '- prior_art_ref 只写新颖性结论或已过滤文献中出现的编号；没有点名最接近现有技术时写 null。',
        '',
        '【发明名称】',
        dataBlock(name),
        '',
        '【PFIE 参考】',
        dataBlock(pfe.slice(0, promptLimit)),
        '',
        novelty.trim().length > 0 ? `【新颖性结论】\n${dataBlock(novelty.slice(0, 2000))}` : '',
        '',
        '【已过滤文献】',
        dataBlock(priorArtText.slice(0, 4000)),
        '',
        '【技术交底书原文】',
        dataBlock(source.slice(0, promptLimit)),
        '',
        '请严格输出 JSON：subject_groups（可选）、essential_features、optional_features、dependent_tree、prior_art_ref，notes 可选。',
      ].filter(line => line !== '').join('\n'), provider, 'claim_strategy')
      const res = await callLlm(
        provider,
        'claim-strategy',
        prompt,
        { schema: CLAIM_STRATEGY_SCHEMA, temperature },
        signal,
      )
      if (!res.ok) return res.error
      const parsed = tryParseJson(res.raw)
      if (parsed === undefined) return degraded('claim-strategy', '模型输出不是 JSON 对象')
      raw = parsed
    }

    const built = buildStrategy(raw, source, novelty, priorArt, name, domain)
    if (!built.ok) return degraded('claim-strategy', built.reason)
    return {
      claim_strategy: JSON.stringify(built.strategy),
      claim_strategy_report: renderClaimStrategyReport(built.strategy, readHierarchyReading(state)),
      // 本阶段已按必要特征解析过领域；下游（说明书、A26.3/A26.4 核验）读同一结论，
      // 不再拿整段交底文本重判。用独立键，避免与调用方输入的 `tech_domain` 同名——
      // 同名输出会在阶段回退清理时先删掉输入。
      resolved_tech_domain: built.strategy.tech_domain,
    }
  }
}
