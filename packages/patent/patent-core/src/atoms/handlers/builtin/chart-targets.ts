/**
 * claim-chart 目标对象的解析与按模式派生。
 *
 * 外部输入契约（snake_case source_path / kind=product）在这里归一化为内核
 * ChartTarget 形状；未显式传目标时，oa-response 与 patentability 按上一阶段
 * 产出确定性派生。目标正文的预读与切片在 chart-evidence.ts，模型输出 Schema
 * 与三关校验在 chart-validate.ts，本模块不读正文、不做校验。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/chart-targets
 */

import { type ChartMode, type ChartTarget } from '../../../claim-chart/protocol/types.ts'
import { asJsonRecord, readJsonString } from '../../../llm-json.ts'
import { type PipelineState, getStateString } from '../../handler.ts'

export type TargetsParseResult = { targets: ChartTarget[]; error: string | null }

/**
 * 解析目标对象列表：损坏 JSON / 非数组时给出可操作的错误（而非静默当空处理）。
 *
 * 字段归一化：外部输入契约（patent_workflow_run.chartTargets 文档）用
 * snake_case（source_path）与 kind=product；内核 ChartTarget 用 camelCase
 * （sourcePath）与 kind=accused-product。不归一化会让 sourcePath 恒为
 * undefined → pin-cite/引用校验静默跳过（fail-open），防幻觉引用失效。
 * 同时只产出 ChartTarget 形状（source_path 等冗余键不残留）。内联 `text` 原样进入
 * ChartTarget.text（空串按未提供处理），与 sourcePath 同为可核对正文；非字符串的
 * `text` 直接报错，避免静默丢字段。
 */
export function parseTargets(raw: string): TargetsParseResult {
  if (raw.trim().length === 0) return { targets: [], error: null }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return { targets: [], error: '输入 chart_targets 不是数组' }
    const targets: ChartTarget[] = []
    for (const [index, entry] of parsed.entries()) {
      const t = asJsonRecord(entry)
      if (t === undefined) return { targets: [], error: `chart_targets[${index}] 不是对象` }
      // id 是行映射的引用键（rows.targetId）；缺失或空串的目标无法被任何行引用，直接报错。
      const id = readJsonString(t.id)
      if (id === undefined) {
        return { targets: [], error: `chart_targets[${index}] 缺少 id（须为非空字符串）` }
      }
      // kind 归一化：外部契约用 product=被控产品；内核仅支持 prior-art/accused-product，
      // 未知 kind 直接报错（fail-closed），避免静默落入"被控产品"渲染与校验分支。
      const rawKind = t.kind === 'product' ? 'accused-product' : t.kind
      if (rawKind !== 'prior-art' && rawKind !== 'accused-product') {
        return { targets: [], error: `目标 ${JSON.stringify(id)} 的 kind 非法（仅支持 prior-art/product）: ${JSON.stringify(t.kind)}` }
      }
      let sourcePath: string | undefined
      if (typeof t.sourcePath === 'string') {
        sourcePath = t.sourcePath
      } else if (typeof t.source_path === 'string') {
        sourcePath = t.source_path
      }
      if (t.text !== undefined && typeof t.text !== 'string') {
        return { targets: [], error: `目标 ${JSON.stringify(id)} 的 text 必须是字符串（不提供正文时省略该字段）` }
      }
      targets.push({
        id,
        kind: rawKind,
        ...(typeof t.title === 'string' ? { title: t.title } : {}),
        ...(sourcePath === undefined ? {} : { sourcePath }),
        ...(typeof t.text === 'string' && t.text.trim().length > 0 ? { text: t.text } : {}),
      })
    }
    return { targets, error: null }
  } catch {
    return { targets: [], error: '输入 chart_targets JSON 解析失败' }
  }
}

/**
 * 由通知书解析产出派生 claim-chart 目标：审查员引用的对比文件逐项成为 prior-art 目标。
 *
 * OA 答复的映射对象就是通知书引用的对比文件，来源即 parse 阶段的确定性产出；派生目标
 * 没有正文（无 sourcePath/text），只能映射为 not-found / needs-evidence——覆盖判定
 * 需要可核对正文，派生阶段不代造证据。
 * 解析产出不可读、不是对象或没有引用文献时返回空列表，回落"只拆要素"语义——缺目标由
 * 上游解析质量承担，不在此兜底造目标。引用条目缺文献号时跳过该条（无法成为映射目标）。
 * @param officeActionJson - parse 阶段写入 state 的 `office_action` JSON。
 * @returns 对比文件目标列表（按解析顺序去重）；不可解析时为空列表。
 */
export function deriveOfficeActionTargets(officeActionJson: string): ChartTarget[] {
  if (officeActionJson.trim().length === 0) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(officeActionJson)
  } catch {
    return []
  }
  const notice = asJsonRecord(parsed)
  if (notice === undefined) return []
  const citations = notice.citations
  if (!Array.isArray(citations)) return []
  const targets: ChartTarget[] = []
  const seen = new Set<string>()
  for (const citation of citations) {
    const record = asJsonRecord(citation)
    if (record === undefined) continue
    const documentNumber = readJsonString(record.documentNumber)
    if (documentNumber === undefined || seen.has(documentNumber)) continue
    seen.add(documentNumber)
    targets.push({ id: documentNumber, kind: 'prior-art' })
  }
  return targets
}

/**
 * 可专利性模式未显式传 `chart_targets` 时，从过滤后的 `prior_art` 派生映射目标：
 * 检索命中就是 claim chart 的对比文件。`D<n>` 标号与过滤报告、证据台账一致；
 * 缺标号的条目按 1 基序号补 `D<n>`，同一标号只保留一个目标。
 * @param priorArt - `prior_art` 状态值（检索命中数组）。
 * @returns 去重后的对比文件目标；非数组输入返回空数组。
 */
function derivePriorArtTargets(priorArt: unknown): ChartTarget[] {
  if (!Array.isArray(priorArt)) return []
  const targets: ChartTarget[] = []
  const seen = new Set<string>()
  priorArt.forEach((entry, index) => {
    const record = asJsonRecord(entry)
    if (record === undefined) return
    const rawLabel = typeof record.dLabel === 'string' ? record.dLabel.trim() : ''
    const id = /^D\d+$/.test(rawLabel) ? rawLabel : `D${index + 1}`
    if (seen.has(id)) return
    seen.add(id)
    const rawTitle = typeof record.title === 'string' ? record.title.trim() : ''
    targets.push(rawTitle.length > 0 ? { id, kind: 'prior-art', title: rawTitle } : { id, kind: 'prior-art' })
  })
  return targets
}

/** 未显式提供目标时，按场景模式从上一阶段产出派生。 */
export function deriveModeTargets(mode: ChartMode, state: PipelineState): ChartTarget[] {
  if (mode === 'oa-response') return deriveOfficeActionTargets(getStateString(state, 'office_action'))
  if (mode === 'patentability') return derivePriorArtTargets(state['prior_art'])
  return []
}
