/**
 * claim-chart 原子：权利要求要素级证据网格构建。
 *
 * 流程：读取目标正文（source_path 文件或内联 text）→ LLM 产出要素拆分 + 逐行映射
 * （正文以数据块进入提示词）→ element-validator / mapping-machine / pin-cite-validator
 * 三关校验 → 非法打回重做（≤2 次，重做 prompt 附校验错误清单）→ gap 检测 →
 * caseId 可用时落盘 json+md。
 *
 * 覆盖判定 fail-closed：计入覆盖的 mapping 必须给出非空 quote，且目标须有可核对
 * 正文（文件或内联 text）；没有正文的目标只能落 not-found / needs-evidence。quote 与
 * pin-cite 按提示词实际给出的片段核对（`evidence_char_limit` 截断后）；内联正文与
 * 文件同受 `chart_source_max_bytes` 上限约束。
 *
 * OA 答复（mode=oa-response）未手传 `chart_targets` 时，目标由解析产出（state 的
 * `office_action`）确定性派生：映射对象即审查员引用的对比文件，不再依赖调用方手工构造。
 *
 * 目标解析与派生在 chart-targets.ts，正文预读与切片在 chart-evidence.ts，模型输出
 * Schema 与三关校验在 chart-validate.ts；本模块保留既有导出路径，只做提示词组装与
 * 重做编排。
 */

import { type Atom } from '../../atom.ts'
import { type PipelineState, type StageExecuteInput, type StageHandler, getStateString } from '../../handler.ts'
import {
  CHART_MODES,
  DRAFT_NOTICE,
  type ChartMode,
  type ChartRow,
  type ChartTarget,
  type ClaimChart,
  type ClaimElement,
} from '../../../claim-chart/protocol/types.ts'
import { deriveClaimRefs } from '../../../claim-chart/runtime/claim-refs.ts'
import { deriveInvalidityConclusion } from '../../../claim-chart/runtime/invalidity-conclusion.ts'
import { detectGaps } from '../../../claim-chart/runtime/gap-detector.ts'
import { dataBlock } from '../../../prompt-hygiene.ts'
import { readAtomTunables, readEvidenceCharLimit } from '../../tunables.ts'
import { callLlm, degraded, parseLlmJson, requireLlm, resolveInputText } from './llm.ts'
import { deriveModeTargets, parseTargets } from './chart-targets.ts'
import {
  readTargetSources,
  renderEvidenceBlock,
  renderTargetLines,
  resolveSourcePolicy,
  sliceEvidence,
  unreadableSources,
} from './chart-evidence.ts'
import { CHART_SCHEMA, claimInputFailure, validateChart } from './chart-validate.ts'

export { deriveOfficeActionTargets } from './chart-targets.ts'

/** claim-chart 原子：权利要求要素级证据网格构建。 */
export const claimChartAtom: Atom = {
  name: 'claim-chart',
  description: '权利要求要素级证据网格：要素编号 + 逐要素映射 + pin-cite + gap 检测',
  category: 'compare',
  // office_action / prior_art 是 chart_targets 缺省时按模式派生目标的来源。
  inputSchema: ['claim', 'chart_targets', 'chart_mode', 'office_action', 'prior_art'],
  outputSchema: ['claim_chart_doc', 'gap_list', 'claim_chart_paths'],
  usesModel: true,
}

/** 类型守卫：值是否为已知的图表模式。 */
function isChartMode(value: string): value is ChartMode {
  return CHART_MODES.some(mode => mode === value)
}

const MAX_RETRIES = 2

/** claim-chart 执行器：构建权利要求要素级证据网格。 */
export class ClaimChartHandler implements StageHandler {
  readonly name = 'claim-chart'
  readonly category = 'compare' as const

  /**
   * 执行 claim-chart 阶段，返回下一管线状态。
   * @param input - 阶段执行输入（state 与 LLM provider）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = input
    const tuned = readAtomTunables(state, {
      temperature: 0.1,
      promptLimit: 8000,
      maxRetries: MAX_RETRIES,
    })
    if (!tuned.ok) return degraded('claim-chart', tuned.reason)
    const { temperature, promptLimit, maxRetries } = tuned.tunables
    const evidenceLimit = readEvidenceCharLimit(state)
    if (!evidenceLimit.ok) return degraded('claim-chart', evidenceLimit.reason)
    const policyResult = await resolveSourcePolicy(state, provider?.chartSources)
    if (!policyResult.ok) return degraded('claim-chart', policyResult.reason)
    const missing = requireLlm(provider, 'claim-chart')
    if (missing) return missing
    const claim = resolveInputText(state, ['claim', 'claim_text'], '')
    const claimFailure = claimInputFailure(claim)
    if (claimFailure !== undefined) return degraded('claim-chart', claimFailure)
    // 缺省/空白 chart_mode 沿用 invalidity；显式给出的非法值降级，不静默换模式
    // （静默回退会让调用方的侵权/可专利性输入按无效模式产出结论）。
    const modeRaw = getStateString(state, 'chart_mode').trim()
    if (modeRaw !== '' && !isChartMode(modeRaw)) {
      return degraded(
        'claim-chart',
        `chart_mode 非法: ${JSON.stringify(modeRaw)}（须为 ${CHART_MODES.join(' / ')}）`,
      )
    }
    const mode: ChartMode = modeRaw === '' ? 'invalidity' : modeRaw
    const targetsRes = parseTargets(getStateString(state, 'chart_targets'))
    if (targetsRes.error) return degraded('claim-chart', targetsRes.error)
    // 显式传入的目标优先；OA 答复由解析产出派生，可专利性由过滤后的检索命中派生。
    const targets = targetsRes.targets.length > 0 ? targetsRes.targets : deriveModeTargets(mode, state)

    const sourcesResult = await readTargetSources(targets, policyResult.policy, provider?.chartSources)
    if (!sourcesResult.ok) return unreadableSources(sourcesResult.failures, policyResult.policy.cwd)
    const sources = sourcesResult.sources
    const targetLines = renderTargetLines(sources)
    const evidenceSlices = sliceEvidence(sources, evidenceLimit.value)
    const fragments = new Map(evidenceSlices.map(slice => [slice.id, slice.text]))
    const evidenceBlock = renderEvidenceBlock(evidenceSlices)
    const evidenceSection = evidenceBlock === ''
      ? ['【目标正文】', '（未提供目标正文 —— 计入覆盖的 mapping 不可用，只能输出 not-found / needs-evidence）']
      : ['【目标正文】', evidenceBlock]
    const basePrompt = [
      '你是专利权利要求分析专家。把权利要求拆分为编号要素，并逐要素映射到目标对象。',
      '',
      '【权利要求】',
      dataBlock(claim.slice(0, promptLimit)),
      '',
      '【目标对象】',
      dataBlock(targetLines),
      '',
      ...evidenceSection,
      '',
      '要求：',
      '- 要素拆分到最小技术单元（单一技术手段、单一技术效果、可独立比对），可再拆分的必须拆开',
      '- 每个要素四个字段齐全：id、claimNo、text、kind',
      '- id 为 所属权利要求序号 + 小写字母（1a/1b/1c…、2a/2b…）：同一权利要求内从 a 起连续、不跳号，claimNo 与该数字前缀一致',
      '- kind 取 preamble（主题名称）/transitional（过渡词）/limitation（技术特征）/means-plus-function（功能性限定）/markush-member（马库什要素）',
      '- 方法权利要求注意各步骤的逻辑顺序与执行主体；结构权利要求注意部件的连接关系与空间位置',
      '- 要素 text 必须为所属权利要求原文的连续子串（逐字引用，不得改写）',
      '- 每个要素对每个目标产出一行，五个字段齐全：elementId、targetId、quote、pinCite、mapping',
      '- 只输出 elements 与 rows 两个字段；要素与映射行只含上面列出的字段，不要附加其它字段（额外字段会打回重做）',
      '- quote 必须逐字复制自该目标的【目标正文】片段（剥离空白后须为正文子串，不得改写、拼接或跨段组合）',
      '- 计入覆盖的 mapping（literal / anticipation / literal-construction-dependent）必须给出非空 quote；目标没有正文时不得判覆盖',
      '- 标注"未提供正文"的目标：quote 与 pinCite 一律留空串，mapping 只能取 not-found 或 needs-evidence（不得拿标题或自造段号充数）',
      '- 正文条目带 "truncated": true 时只提供了前段正文：引用必须落在给出的片段内，未提供的部分视为未核对，不得据此判覆盖',
      '- pinCite 格式 [D1 段[0032] 图3]；正文没有 [xxxx] 段号标记时 pinCite 留空串（引用仍以 quote 逐字核对）；mapping 取值：literal（字面对应）/literal-construction-dependent/doe（等同，仅侵权）/anticipation（单篇公开，仅对比文件）/obviousness-combination（组合公开，仅对比文件）/partial/not-found/needs-evidence/construction-dependent',
      '- 无目标对象（【目标对象】为空）时只输出 elements，rows 必须为空数组 []',
      `- 场景模式：${mode}`,
      '',
      '请严格输出 JSON。',
    ].join('\n')

    let prompt = basePrompt
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const res = await callLlm(
        provider,
        'claim-chart',
        prompt,
        { schema: CHART_SCHEMA, temperature },
        signal,
      )
      if (!res.ok) return res.error
      const parsed = parseLlmJson(
        res.raw,
        (obj, raw) => {
          if (!Array.isArray(obj.elements) || !Array.isArray(obj.rows)) return null
          return { elements: obj.elements as ClaimElement[], rows: obj.rows as ChartRow[], raw }
        },
        raw => ({ elements: [], rows: [], raw }),
      )
      const elements = parsed.elements as ClaimElement[]
      const rows = parsed.rows as ChartRow[]
      const errors = validateChart(elements, rows, sources, fragments, mode, claim)
      if (errors.length === 0) {
        return this.completeChart(provider, mode, claim, elements, rows, targets)
      }
      if (attempt >= maxRetries) {
        return degraded(
          'claim-chart',
          `校验失败且重做超限（${maxRetries} 次）: ${errors.slice(0, 5).join('；')}`,
        )
      }
      prompt = `${basePrompt}\n\n【上一轮输出校验失败，请修正后重新输出】\n${errors.map(e => `- ${e}`).join('\n')}`
    }
    // 理论上不可达（循环内每个 attempt 均已 return），保留作防御性兜底
    return degraded('claim-chart', '重做循环异常退出')
  }

  /**
   * 把通过校验的要素与映射行落成图表文档与管线状态。
   * @param provider - 阶段 provider；`caseId` 可用时迁移核验标记并落盘。
   * @param mode - 图表场景模式。
   * @param claim - 权利要求原文。
   * @param elements - 已通过校验的要素。
   * @param rows - 已通过校验的映射行。
   * @param targets - 本次映射目标。
   * @returns 下一管线状态。
   */
  private async completeChart(
    provider: StageExecuteInput['provider'],
    mode: ChartMode,
    claim: string,
    elements: ClaimElement[],
    rows: ChartRow[],
    targets: ChartTarget[],
  ): Promise<PipelineState> {
    const gaps = detectGaps(rows, elements, targets)
    const caseId = provider?.caseId ?? ''
    // 落盘/核验按 mode 区分 chartId：同一 caseId 下不同场景（invalidity /
    // patentability / oa-response…）互不覆盖，verified 标记也不跨 mode 串扰。
    const chartId = `chart-${mode}`
    if (caseId !== '' && provider?.claimCharts === undefined) {
      return degraded('claim-chart', '部署未提供 claim-chart 存储端口（StageProvider.claimCharts），无法落盘')
    }
    const existing = caseId !== '' && provider?.claimCharts !== undefined
      ? provider.claimCharts.load(caseId, chartId)
      : null
    // HITL 核验标记只迁移到内容完全一致的行（mapping/quote/pinCite 指纹）：
    // 重跑产出变化后旧核验作废，不得静默迁移到未复核的新内容上。
    const verifiedByContent = new Map(
      (existing?.rows ?? [])
        .filter(r => r.verified)
        .map(r => [`${r.elementId}→${r.targetId}|${r.mapping}|${r.quote}|${r.pinCite}`, true]),
    )
    for (const row of rows) {
      row.state = row.mapping
      row.verified = verifiedByContent.has(
        `${row.elementId}→${row.targetId}|${row.mapping}|${row.quote}|${row.pinCite}`,
      )
    }
    const claims = deriveClaimRefs(claim)
    const chart: ClaimChart = {
      chartId,
      mode,
      caseId,
      elements,
      claimNos: [...new Set([...elements.map(el => el.claimNo), ...claims.map(ref => ref.claimNo)])]
        .sort((a, b) => a - b),
      // 引用关系由权利要求原文推出（不由模型填报）：从属权项的比对对象是所引用权项的
      // 全部技术特征与附加技术特征的组合，覆盖判定要用它。
      claims,
      targets,
      rows,
      gaps,
      draftNotice: DRAFT_NOTICE,
    }
    // 无效与复审另出确定性结论并随图表落盘：单篇全覆盖是"单篇对比文件是否公开权利要求
    // 全部技术特征"的直接答案，由行级映射算出，不收模型给的结论（口径归
    // invalidity-conclusion.ts）。结论作为图表的派生字段而不是独立阶段，见协议层注解。
    if (mode === 'invalidity' || mode === 'reexamination') {
      chart.invalidityConclusion = deriveInvalidityConclusion(chart)
    }
    const state: PipelineState = {
      claim_chart_doc: JSON.stringify(chart, null, 2),
      gap_list: JSON.stringify(chart.gaps),
    }
    // 落盘路径透出：claimCharts.save 返回 { jsonPath, mdPath }，供工具层
    // 透传给用户（无 caseId 时不写该键，避免空路径噪音）。
    if (caseId !== '' && provider?.claimCharts !== undefined) {
      state.claim_chart_paths = JSON.stringify(await provider.claimCharts.save(chart, caseId))
    }
    return state
  }
}
