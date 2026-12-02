/**
 * `triz_contradiction_analysis` tool: 交底书侧的技术矛盾识别与参数完备性检查。
 *
 * 用途是发明人侧的三件事：由矛盾给出可替代手段方向（方案生成），列出交底书提到
 * 却没给取值的工程参数（补强清单），再把矛盾与其推荐原理折成待发明人确认的候选
 * PFIE 单元（候选面）。模型只负责识别，编号合法性、矩阵落格与证据定位由
 * `@deepseek-ai/dsh-patent-core` 判定；证据无法在原文定位的矛盾被丢弃并计数。
 *
 * 产物不进入创造性三步法第二步的「实际解决的技术问题」表述——该问题必须相对
 * 区别特征确定且不含解决手段。
 * @module @deepseek-ai/dsh-patent-tools/tool/triz-contradiction-analysis
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  applyTrizDirections,
  asJsonArray,
  asJsonRecord,
  buildTrizAnalysis,
  buildTrizCandidateUnits,
  extractTrizContradictions,
  extractTrizDirections,
  readJsonNumber,
  readJsonString,
  separationView,
  type PatentModelPort,
  type TrizContradictionAnalysis,
  type TrizSeparationView,
} from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { loggedToolModel } from './internal/model-call-log.ts'

/** Input for the triz_contradiction_analysis tool. */
export type TrizContradictionAnalysisInput = {
  /** 技术交底书或技术方案原文。 */
  text: string
  /** 可选关注方向（收窄识别范围，如「节拍」「良率」）。 */
  focus?: string
}

/** Injected model port (the integrator wires a createLlmModelPort over ctx.llm). */
export type TrizContradictionAnalysisDeps = {
  model?: PatentModelPort
}

/** 一条矛盾的工具输出形状（JSON 值，字段与内核类型同构）。 */
type TrizContradictionJson = {
  id: string
  improving: { number: number; name: string }
  worsening: { number: number; name: string }
  statement: string
  evidence: string
  principles: Array<{ number: number; name: string }>
  separations: TrizSeparationJson[]
  matrixStatus: string
  solutionDirections: string[]
}

/** 一条参数缺口的工具输出形状。 */
type TrizParameterGapJson = {
  parameter: { number: number; name: string }
  missing: string[]
  detail: string
}

/** 一条未采纳项的工具输出形状。 */
type TrizUnmappedJson = {
  statement: string
  reason: string
}

/** 一条分离原理的工具输出形状。 */
type TrizSeparationJson = TrizSeparationView

/** 物理矛盾的一条方案方向。 */
type TrizPhysicalDirectionJson = {
  text: string
  separationId?: string
}

/** 一条物理矛盾的工具输出形状。 */
type TrizPhysicalContradictionJson = {
  id: string
  parameter: { number: number; name: string }
  demands: [string, string]
  statement: string
  evidence: string
  separations: TrizSeparationJson[]
  solutionDirections: TrizPhysicalDirectionJson[]
}

/** 一条候选 PFIE 单元的工具输出形状（字段与内核类型同构）。 */
type TrizCandidateUnitJson = {
  id: string
  contradictionId: string
  problem: string
  insight: string
  feature: string
  effect: string
  principles: Array<{ number: number; name: string }>
  separations: TrizSeparationJson[]
  contradictionEvidence: string
  status: string
}

/** 一条未折出候选的矛盾记录。 */
type TrizCandidateSkipJson = {
  contradictionId: string
  matrixStatus: string
  directionCount: number
}

/** 方向生成状态：ok 已生成，skipped 无矛盾，failed 第二次调用失败。 */
type TrizDirectionStatus = {
  status: 'ok' | 'skipped' | 'failed'
  dropped: number
  message?: string
}

/** Output of the triz_contradiction_analysis tool. */
type TrizContradictionAnalysisOutput = {
  contradictions: TrizContradictionJson[]
  physical_contradictions: TrizPhysicalContradictionJson[]
  parameter_gaps: TrizParameterGapJson[]
  unmapped: TrizUnmappedJson[]
  dropped_for_evidence: number
  direction_generation: TrizDirectionStatus
  candidate_units: TrizCandidateUnitJson[]
  candidate_skips: TrizCandidateSkipJson[]
}

const DESCRIPTION = [
  '交底书侧的技术矛盾与物理矛盾分析、参数完备性检查（发明人侧用途）。',
  '从交底书识别「改善某工程参数的同时牺牲另一工程参数」的技术矛盾，落格到 TRIZ 39x39 经典矛盾矩阵取推荐发明原理；',
  '同时识别「同一参数既要 A 又要 B」的物理矛盾。',
  '并列出交底书提到但未给出取值的工程参数（缺现状值／目标值／单位／测量口径）。',
  '三处用途：① 方案生成——第二次模型调用在矩阵落格后按推荐原理或分离原理生成可替代的手段方向；生成失败时矛盾与缺口仍返回，候选为空；② 交底书补强——把缺口清单交发明人补充；③ 候选 PFIE 单元——把有支撑的矛盾与方向折成 candidate_units，一条方向一个候选，status 恒为 pending-inventor-confirmation。',
  '物理矛盾方向只有选定合法分离原理才折候选；未选定分离原理的方向保留在结果中并计入 candidate_skips，无推荐原理的矩阵转录空缺同样计入 candidate_skips。',
  '识别由模型完成，编号合法性（1-39）、矩阵落格、分离原理 id 合法性与证据定位由程序判定：evidence 必须在交底书原文中逐字定位，否则该条矛盾被丢弃并计入 dropped_for_evidence。',
  'candidate_units 的 feature 与 insight 是手段假设、没有原文锚点，只用于与发明人确认；未确认前不得写入 pfe_triples、权利要求策略或说明书正文。',
  '本工具不产出审查语义的技术问题表述，也不构成法律结论；',
  '创造性三步法第二步的「实际解决的技术问题」必须相对区别特征确定且不含解决手段，不得由本工具的产物代填。',
].join('')

/** 矩阵状态的模型可读标签。 */
const MATRIX_STATUS_LABELS: Record<string, string> = {
  recommended: '矩阵有推荐原理',
  physical: '对角格（经典矩阵无条目）',
  gap: '矩阵转录空缺（无推荐原理）',
}

/** 缺口维度的模型可读标签。 */
const GAP_KIND_LABELS: Record<string, string> = {
  'current-value': '缺现状值',
  'target-value': '缺目标值',
  unit: '缺单位',
  'test-method': '缺测量口径',
  other: '其它缺口',
}

/** 读取字符串；非字符串按空串渲染。 */
function text(value: unknown): string {
  return readJsonString(value) ?? ''
}

/** 读取参数引用行「名称（编号）」。 */
function renderParameterRef(value: unknown): string {
  const record = asJsonRecord(value)
  if (record === undefined) return '未命名参数'
  const no = readJsonNumber(record.number)
  const name = text(record.name)
  return no === undefined ? name : `${name}（${no}）`
}

/** 读取原理引用的行内列表「编号 名称」；非对象与空文本丢弃。 */
function principleList(value: unknown): string[] {
  return asJsonArray(value)
    .map((entry) => {
      const principle = asJsonRecord(entry)
      if (principle === undefined) return ''
      const no = readJsonNumber(principle.number)
      const name = text(principle.name)
      return no === undefined ? name : `${no} ${name}`.trim()
    })
    .filter(entry => entry.length > 0)
}

/** 读取分离原理引用的行内列表（名称优先，缺失时用 id）。 */
function separationList(value: unknown): string[] {
  return asJsonArray(value)
    .map((entry) => {
      const separation = asJsonRecord(entry)
      if (separation === undefined) return ''
      const name = text(separation.name)
      return name.length > 0 ? name : text(separation.id)
    })
    .filter(entry => entry.length > 0)
}

/** 分离原理 id → 名称的映射，供物理矛盾方向标注。 */
function separationNameMap(value: unknown): Map<string, string> {
  const map = new Map<string, string>()
  for (const entry of asJsonArray(value)) {
    const separation = asJsonRecord(entry)
    if (separation === undefined) continue
    const id = text(separation.id)
    if (id.length === 0) continue
    const name = text(separation.name)
    map.set(id, name.length > 0 ? name : id)
  }
  return map
}

/** 分离原理图例：每条原理只渲染一次，供物理段共用。 */
function renderSeparationLegend(value: unknown): string[] {
  const lines: string[] = []
  for (const entry of asJsonArray(value)) {
    const separation = asJsonRecord(entry)
    if (separation === undefined) continue
    const name = text(separation.name)
    const id = text(separation.id)
    if (name.length === 0 && id.length === 0) continue
    const description = text(separation.description)
    const signals = asJsonArray(separation.signals).map(text).filter(signal => signal.length > 0)
    const label = name.length > 0 ? name : id
    const detail = description.length > 0 ? ` — ${description}` : ''
    const signalText = signals.length > 0 ? ` Signals: ${signals.join('; ')}` : ''
    lines.push(`- ${label}${detail}${signalText}`)
  }
  return lines
}

/** 渲染一条物理矛盾：方向标注选定的分离原理，未选定的单独列出。 */
function renderPhysicalContradiction(value: unknown, index: number): string[] {
  const record = asJsonRecord(value)
  if (record === undefined) return []
  const demands = asJsonArray(record.demands).map(text).filter(demand => demand.length > 0)
  const demandText = demands.length === 2
    ? `既要求「${demands[0]}」，又要求「${demands[1]}」`
    : demands.length > 0
      ? `要求「${demands.join('」「')}」`
      : '两个相反要求未给出'
  const lines = [
    `- ${text(record.id) || `P${index + 1}`} 参数「${renderParameterRef(record.parameter)}」：${demandText}`,
    `  - 矛盾：${text(record.statement)}`,
    `  - 证据：${text(record.evidence)}`,
  ]
  const names = separationNameMap(record.separations)
  const supported: string[] = []
  const unsupported: string[] = []
  for (const entry of asJsonArray(record.solutionDirections)) {
    if (typeof entry === 'string') {
      const directionText = text(entry)
      if (directionText.length > 0) unsupported.push(directionText)
      continue
    }
    const direction = asJsonRecord(entry)
    if (direction === undefined) continue
    const directionText = text(direction.text)
    if (directionText.length === 0) continue
    const separationId = text(direction.separationId)
    const name = separationId.length > 0 ? names.get(separationId) : undefined
    if (name === undefined) unsupported.push(directionText)
    else supported.push(`${directionText}（${name}）`)
  }
  if (supported.length > 0) {
    lines.push('  - 候选方案方向：', ...supported.map(direction => `    - ${direction}`))
  }
  if (unsupported.length > 0) {
    lines.push('  - 未折出候选的方向：', ...unsupported.map(direction => `    - ${direction}（未选定分离原理）`))
  }
  return lines
}

/** 渲染物理矛盾段；图例只出现一次，无物理矛盾时整段省略。 */
function renderPhysicalSection(values: readonly unknown[]): string[] {
  if (values.length === 0) return []
  const lines = ['', '## 物理矛盾（分离原理）', '']
  const legendEntry = values
    .map(value => asJsonRecord(value))
    .find(record => record !== undefined && asJsonArray(record.separations).length > 0)
  const legend = legendEntry === undefined ? [] : renderSeparationLegend(legendEntry.separations)
  if (legend.length > 0) lines.push('分离原理图例：', ...legend, '')
  for (const [index, value] of values.entries()) lines.push(...renderPhysicalContradiction(value, index))
  return lines
}

/** 渲染一条矛盾。 */
function renderContradiction(value: unknown, index: number): string[] {
  const record = asJsonRecord(value)
  if (record === undefined) return []
  const status = text(record.matrixStatus)
  const lines = [
    `- ${text(record.id) || `C${index + 1}`} 改善「${renderParameterRef(record.improving)}」↔ 恶化「${renderParameterRef(record.worsening)}」｜${MATRIX_STATUS_LABELS[status] ?? status}`,
    `  - 矛盾：${text(record.statement)}`,
    `  - 证据：${text(record.evidence)}`,
  ]
  const principles = principleList(record.principles)
  lines.push(principles.length > 0 ? `  - 推荐原理：${principles.join('；')}` : '  - 推荐原理：无（矩阵无条目或转录空缺）')
  const separations = separationList(record.separations)
  if (separations.length > 0) lines.push(`  - 分离原理：${separations.join('；')}`)
  const directions = asJsonArray(record.solutionDirections).map(text).filter(entry => entry.length > 0)
  if (directions.length > 0) {
    lines.push('  - 候选方案方向：', ...directions.map(direction => `    - ${direction}`))
  }
  return lines
}

/** 渲染一条候选 PFIE 单元。 */
function renderCandidate(value: unknown, index: number): string[] {
  const record = asJsonRecord(value)
  if (record === undefined) return []
  const principles = principleList(record.principles)
  const separations = separationList(record.separations)
  const support: string[] = []
  if (principles.length > 0) support.push(`  - 所依原理：${principles.join('；')}`)
  if (separations.length > 0) support.push(`  - 所依分离原理：${separations.join('；')}`)
  return [
    `- ${text(record.id) || `K${index + 1}`} ← ${text(record.contradictionId)}`,
    `  - 问题：${text(record.problem)}`,
    `  - 发明认知（原理推导，非发明人陈述）：${text(record.insight)}`,
    `  - 特征（无原文锚点）：${text(record.feature)}`,
    `  - 期望效果：${text(record.effect)}`,
    ...support,
    `  - 来源矛盾证据（只支撑矛盾，不支撑本候选的特征与认知）：${text(record.contradictionEvidence)}`,
  ]
}

/** 渲染一条未折出候选的矛盾记录。 */
function renderCandidateSkip(value: unknown): string {
  const record = asJsonRecord(value)
  if (record === undefined) return ''
  const status = text(record.matrixStatus)
  const count = readJsonNumber(record.directionCount) ?? 0
  const id = text(record.contradictionId)
  if (status === 'physical') {
    return `- ${id}：${count} 条方案方向未选定分离原理，未折出候选`
  }
  return `- ${id}：${count} 条方案方向无推荐原理可依（${MATRIX_STATUS_LABELS[status] ?? status}），未折出候选`
}

/** 渲染一条参数缺口。 */
function renderGap(value: unknown): string {
  const record = asJsonRecord(value)
  if (record === undefined) return ''
  const missing = asJsonArray(record.missing)
    .map(kind => GAP_KIND_LABELS[text(kind)] ?? text(kind))
    .filter(entry => entry.length > 0)
  const detail = text(record.detail)
  return `- ${renderParameterRef(record.parameter)}：${missing.join('、')}${detail.length > 0 ? ` —— ${detail}` : ''}`
}

/** 渲染一条未采纳项。 */
function renderUnmapped(value: unknown): string {
  const record = asJsonRecord(value)
  if (record === undefined) return ''
  const statement = text(record.statement)
  if (statement.length === 0) return ''
  return `- ${statement} —— ${text(record.reason)}`
}

/**
 * 渲染工具结果为模型可读文本（纯函数，从 canonical 值派生）。
 * @param value - the tool's canonical output value.
 * @returns the model-facing prose.
 */
export function renderTrizContradictionAnalysis(value: unknown): string {
  const record = asJsonRecord(value)
  if (record === undefined) return 'triz_contradiction_analysis: 无结果'
  const contradictions = asJsonArray(record.contradictions)
  const physicalContradictions = asJsonArray(record.physical_contradictions)
  const gaps = asJsonArray(record.parameter_gaps)
  const unmapped = asJsonArray(record.unmapped)
  const candidates = asJsonArray(record.candidate_units)
  const candidateSkips = asJsonArray(record.candidate_skips)
  const dropped = readJsonNumber(record.dropped_for_evidence) ?? 0
  const statusCounts = contradictions.map((entry) => {
    const item = asJsonRecord(entry)
    return item === undefined ? '' : text(item.matrixStatus)
  })
  const withPrinciples = statusCounts.filter(status => status === 'recommended').length
  const diagonalCells = statusCounts.filter(status => status === 'physical').length
  const gapCells = statusCounts.filter(status => status === 'gap').length
  const principleBacked = candidates.filter((entry) => {
    const candidate = asJsonRecord(entry)
    return candidate !== undefined && asJsonArray(candidate.principles).length > 0
  }).length
  const separationBacked = candidates.filter((entry) => {
    const candidate = asJsonRecord(entry)
    return candidate !== undefined && asJsonArray(candidate.separations).length > 0
  }).length
  const gapSkips = candidateSkips.filter((entry) => {
    const skip = asJsonRecord(entry)
    return skip !== undefined && text(skip.matrixStatus) === 'gap'
  }).length
  const separationSkips = candidateSkips.filter((entry) => {
    const skip = asJsonRecord(entry)
    return skip !== undefined && text(skip.matrixStatus) === 'physical'
  }).length

  const directionGeneration = asJsonRecord(record.direction_generation)
  const directionStatus = directionGeneration === undefined ? '' : text(directionGeneration.status)
  const directionDropped = directionGeneration === undefined
    ? 0
    : (readJsonNumber(directionGeneration.dropped) ?? 0)
  const directionLines: string[] = []
  if (directionStatus === 'failed') {
    const message = text(directionGeneration?.message)
    directionLines.push(`方案方向生成失败：${message.length > 0 ? message : '未知原因'}；矛盾与缺口仍可用。`)
  } else if (directionStatus === 'ok' && directionDropped > 0) {
    directionLines.push(`方案方向：已生成；未采纳 ${directionDropped} 条。`)
  }

  const lines = [
    `triz_contradiction_analysis: 技术矛盾 ${contradictions.length} 条（有推荐原理 ${withPrinciples}、对角格 ${diagonalCells}、矩阵空缺 ${gapCells}），`
    + `物理矛盾 ${physicalContradictions.length} 条，参数缺口 ${gaps.length} 项，未采纳 ${unmapped.length} 条（其中证据未定位丢弃 ${dropped} 条）。`,
    `候选 PFIE 单元 ${candidates.length} 条（原理支撑 ${principleBacked}、分离原理支撑 ${separationBacked}）；`
    + `未折出候选 ${candidateSkips.length} 条（矩阵空缺 ${gapSkips}、未选定分离原理 ${separationSkips}）。`,
    ...directionLines,
    '',
    '## 技术矛盾（发明人侧：方案方向与交底书补强，不作三步法第二步的问题表述）',
  ]
  if (contradictions.length === 0) {
    lines.push('未识别到有原文证据支撑的技术矛盾。')
  } else {
    for (const [index, entry] of contradictions.entries()) lines.push(...renderContradiction(entry, index))
  }
  lines.push(...renderPhysicalSection(physicalContradictions))
  lines.push('', '## 候选 PFIE 单元（待发明人确认，未进四元组表）')
  if (candidates.length === 0 && candidateSkips.length === 0) {
    lines.push('无候选：矛盾未给出方案方向，或方案方向没有可依的矩阵原理/分离原理。')
  } else {
    lines.push(`候选 ${candidates.length} 条，status 均为 pending-inventor-confirmation；发明人确认前不得写入 pfe_triples、权利要求策略或说明书正文。`)
    for (const [index, entry] of candidates.entries()) lines.push(...renderCandidate(entry, index))
    lines.push(...candidateSkips.map(renderCandidateSkip).filter(line => line.length > 0))
  }
  lines.push('', '## 参数完备性缺口（交底书补强清单）')
  const gapLines = gaps.map(renderGap).filter(line => line.length > 0)
  lines.push(...(gapLines.length > 0 ? gapLines : ['无缺口记录。']))
  if (unmapped.length > 0) {
    lines.push('', '## 未采纳')
    lines.push(...unmapped.map(renderUnmapped).filter(line => line.length > 0))
  }
  return lines.join('\n')
}

/** 组装工具输出：把内核的只读结构摊成可变 JSON 值。 */
function toOutput(
  analysis: TrizContradictionAnalysis,
  directionGeneration: TrizDirectionStatus,
): TrizContradictionAnalysisOutput {
  const candidates = buildTrizCandidateUnits(analysis.contradictions, analysis.physicalContradictions)
  return {
    contradictions: analysis.contradictions.map(contradiction => ({
      id: contradiction.id,
      improving: { number: contradiction.improving.number, name: contradiction.improving.name },
      worsening: { number: contradiction.worsening.number, name: contradiction.worsening.name },
      statement: contradiction.statement,
      evidence: contradiction.evidence,
      principles: contradiction.principles.map(principle => ({ number: principle.number, name: principle.name })),
      separations: contradiction.separations.map(separationView),
      matrixStatus: contradiction.matrixStatus,
      solutionDirections: [...contradiction.solutionDirections],
    })),
    physical_contradictions: analysis.physicalContradictions.map(physical => ({
      id: physical.id,
      parameter: { number: physical.parameter.number, name: physical.parameter.name },
      demands: [physical.demands[0], physical.demands[1]],
      statement: physical.statement,
      evidence: physical.evidence,
      separations: physical.separations.map(separationView),
      solutionDirections: physical.solutionDirections.map(direction => (
        direction.separationId === undefined
          ? { text: direction.text }
          : { text: direction.text, separationId: direction.separationId }
      )),
    })),
    parameter_gaps: analysis.parameterGaps.map(gap => ({
      parameter: { number: gap.parameter.number, name: gap.parameter.name },
      missing: [...gap.missing],
      detail: gap.detail,
    })),
    unmapped: analysis.unmapped.map(item => ({ statement: item.statement, reason: item.reason })),
    dropped_for_evidence: analysis.droppedForEvidence,
    direction_generation: directionGeneration,
    candidate_units: candidates.units.map(unit => ({
      id: unit.id,
      contradictionId: unit.contradictionId,
      problem: unit.problem,
      insight: unit.insight,
      feature: unit.feature,
      effect: unit.effect,
      principles: unit.principles.map(principle => ({ number: principle.number, name: principle.name })),
      separations: unit.separations.map(separationView),
      contradictionEvidence: unit.contradictionEvidence,
      status: unit.status,
    })),
    candidate_skips: candidates.skipped.map(skip => ({
      contradictionId: skip.contradictionId,
      matrixStatus: skip.matrixStatus,
      directionCount: skip.directionCount,
    })),
  }
}

/**
 * 运行一个 TRIZ 阶段调用；取消时统一折成 tool_aborted，避免调用方把取消当普通失败。
 * @param run - 阶段调用，接收 focus 与取消信号。
 * @param args - 工具输入，提供可选的 focus。
 * @param signal - 调用方取消信号。
 * @returns 阶段调用的结果。
 */
async function runTrizStage<T>(
  run: (options: { focus?: string; signal: AbortSignal }) => Promise<T>,
  args: TrizContradictionAnalysisInput,
  signal: AbortSignal,
): Promise<T> {
  const outcome = await run({
    ...(args.focus === undefined ? {} : { focus: args.focus }),
    signal,
  })
  if (signal.aborted) {
    throw new PatentToolError('tool_aborted', 'triz_contradiction_analysis aborted', { tool: 'triz_contradiction_analysis' })
  }
  return outcome
}

/**
 * Build the `triz_contradiction_analysis` tool over an injectable model port.
 * @param deps - the model port driving contradiction recognition.
 * @returns a registry-ready tool definition.
 */
export function createTrizContradictionAnalysisTool(deps: TrizContradictionAnalysisDeps = {}): ToolDefinition {
  return defineTool({
    name: 'triz_contradiction_analysis',
    description: DESCRIPTION,
    parameters: {
      text: { type: 'string', required: true, description: '技术交底书或技术方案原文（矛盾与缺口都从这段文本识别，证据需可在其中逐字定位）。' },
      focus: { type: 'string', description: '可选关注方向，收窄识别范围（如「节拍」「良率」「温差」）。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          contradictions: { type: 'array', required: true, items: { type: 'json' } },
          physical_contradictions: { type: 'array', required: true, items: { type: 'json' } },
          parameter_gaps: { type: 'array', required: true, items: { type: 'json' } },
          unmapped: { type: 'array', required: true, items: { type: 'json' } },
          dropped_for_evidence: { type: 'integer', required: true },
          direction_generation: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              status: { type: 'string', required: true },
              dropped: { type: 'integer', required: true },
              message: { type: 'string' },
            },
          },
          candidate_units: { type: 'array', required: true, items: { type: 'json' } },
          candidate_skips: { type: 'array', required: true, items: { type: 'json' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderTrizContradictionAnalysis(value) }],
    },
    async execute(args, exec) {
      const sourceText = args.text
      if (sourceText.trim().length === 0) {
        throw new PatentToolError('invalid_tool_input', 'text 为空（须为技术交底书或技术方案原文）', { tool: 'triz_contradiction_analysis' })
      }
      const model = loggedToolModel(exec, deps.model, { callSite: 'triz_contradiction_analysis' })
      if (model === undefined) {
        throw new PatentToolError('setup_required', '未配置 LLM（模型客户端缺失），无法识别技术矛盾', { tool: 'triz_contradiction_analysis' })
      }
      const outcome = await runTrizStage(
        options => extractTrizContradictions(model, sourceText, options),
        args,
        exec.signal,
      )
      if (!outcome.ok) {
        throw new PatentToolError('tool_execution_failed', outcome.message, { tool: 'triz_contradiction_analysis' })
      }
      const analysis = buildTrizAnalysis(outcome.extraction, sourceText)
      const hasContradictions = analysis.contradictions.length > 0 || analysis.physicalContradictions.length > 0
      let directionGeneration: TrizDirectionStatus = { status: 'skipped', dropped: 0 }
      let enriched = analysis
      if (hasContradictions) {
        const directionOutcome = await runTrizStage(
          options => extractTrizDirections(model, analysis, sourceText, options),
          args,
          exec.signal,
        )
        if (!directionOutcome.ok) {
          directionGeneration = { status: 'failed', dropped: 0, message: directionOutcome.message }
        } else {
          const applied = applyTrizDirections(analysis, directionOutcome.extraction)
          enriched = applied.analysis
          directionGeneration = { status: 'ok', dropped: applied.dropped }
        }
      }
      return toOutput(enriched, directionGeneration)
    },
  })
}
