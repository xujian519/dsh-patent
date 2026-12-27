/**
 * 撰写域原子：figure-analysis（附图分析结果收口）。
 *
 * `analyze_patent_figure` 由 sub_agent 阶段逐图调用，阶段输出是文本。本原子把该文本
 * 按 {@link FIGURE_ANALYSIS_JSON_SCHEMA} 校验并解析成 `validate_specification` 接受的
 * `figure_analysis` 数组；schema 不匹配时降级，工作流按默认 `requireAllSteps` 判未完成，
 * 不会带着未校验的分析结果继续。无附图、视觉能力不可用或未产出结果时写
 * `figure_analysis_skipped` 说明原因，而不是静默放行。
 *
 * 输入键可由阶段参数覆盖：`source_key`（默认 `figure_analysis`）指向 sub_agent
 * 阶段落在 `state[stage.id]` 的原始文本；`figure_files` 为空时直接跳过。
 */

import {
  degraded,
  getStateArray,
  getStateString,
  type Atom,
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
} from '@deepseek-ai/dsh-patent-core'
import { assertJsonMatchesSchema } from '../figure/pdir/schema.ts'
import type { FigureTypePayloadSchema } from '../figure/pdir.ts'
import type { FigureAnalysisResult } from '../tool/spec-types.ts'

/** figure-analysis 原子：把 sub_agent 的附图分析文本收口为结构化数组。 */
export const figureAnalysisAtom: Atom = {
  name: 'figure-analysis',
  description: '附图分析结果收口（确定性）：按 JSON Schema 校验 analyze_patent_figure 的文本输出并写入 figure_analysis；schema 不匹配时降级，无附图/视觉能力不可用时写 figure_analysis_skipped',
  category: 'extract',
  inputSchema: ['figure_files', 'figure_analysis', 'source_key'],
  outputSchema: ['figure_analysis', 'figure_analysis_skipped', 'figure_analysis_report'],
}

/** 原始文本可能带的跳过标记；sub_agent 无图或无视觉能力时按约定输出它。 */
const SKIP_MARKER = /^\s*\[SKIP\]\s*(.*)$/s

/**
 * 工作流附图分析 JSON 的 schema。
 *
 * 只接受阶段指导声明的字段：未登记的字段、空标号与非法类型都按输出漂移拒绝；
 * 图号可选，给出时必须是正整数。
 */
export const FIGURE_ANALYSIS_JSON_SCHEMA: FigureTypePayloadSchema = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['usable', 'components'],
    properties: {
      figureNumber: { type: 'integer', minimum: 1 },
      usable: { type: 'boolean' },
      components: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['refNumber'],
          properties: {
            refNumber: { type: 'string', minLength: 1 },
          },
        },
      },
    },
  },
}

/**
 * 把原始输出窄化为结构化结果。
 * @param raw - sub_agent 输出（JSON 文本或已解析数组）。
 * @returns 结构化数组，或解析失败原因。
 */
function parseAnalysis(raw: unknown): { entries: FigureAnalysisResult[] } | { error: string } {
  let value = raw
  if (typeof value === 'string') {
    const text = value.trim()
    try {
      value = JSON.parse(text)
    } catch {
      return { error: '附图分析输出不是合法 JSON' }
    }
  }
  try {
    assertJsonMatchesSchema(FIGURE_ANALYSIS_JSON_SCHEMA, value, 'figure_analysis')
  } catch (error) {
    /* v8 ignore next -- the validator only throws PdirPayloadSchemaError */
    return { error: error instanceof Error ? error.message : String(error) }
  }
  const entries = value as FigureAnalysisResult[]
  const normalized: FigureAnalysisResult[] = []
  for (const [entryIndex, entry] of entries.entries()) {
    const components: FigureAnalysisResult['components'] = []
    for (const [componentIndex, component] of (entry.components ?? []).entries()) {
      const refNumber = component.refNumber.trim()
      if (refNumber.length === 0) {
        return { error: `figure_analysis[${String(entryIndex)}].components[${String(componentIndex)}].refNumber 不能为空白` }
      }
      components.push({ ...component, refNumber })
    }
    normalized.push({ ...entry, components })
  }
  return { entries: normalized }
}

/** figure-analysis 执行器：读取 sub_agent 输出并写入 `figure_analysis`。 */
export class FigureAnalysisHandler implements StageHandler {
  readonly name = 'figure-analysis'
  readonly category = 'extract' as const

  /**
   * 执行附图分析结果收口。
   * @param input - 阶段执行输入（共享状态含 figure_files 与 sub_agent 输出）。
   * @returns 下一管线状态：结构化附图分析数组与可选的跳过原因。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const figures = getStateArray(state, 'figure_files').filter((file): file is string => typeof file === 'string' && file.trim().length > 0)
    if (figures.length === 0) {
      return {
        figure_analysis: [],
        figure_analysis_skipped: '无附图（figure_files 为空），未执行附图分析',
        figure_analysis_report: '附图分析已跳过：无附图。',
      }
    }

    const sourceKey = getStateString(state, 'source_key', 'figure_analysis')
    const raw = state[sourceKey]
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim().length === 0)) {
      return {
        figure_analysis: [],
        figure_analysis_skipped: '未产出附图分析结果（sub_agent 未调用 analyze_patent_figure）',
        figure_analysis_report: '附图分析已跳过：未产出结果。',
      }
    }
    if (typeof raw === 'string') {
      const skip = SKIP_MARKER.exec(raw)
      if (skip !== null) {
        /* v8 ignore next -- the optional reason group is empty when the sub_agent omits it. */
        const reason = (skip[1] ?? '').trim() || 'sub_agent 声明跳过'
        return {
          figure_analysis: [],
          figure_analysis_skipped: reason,
          figure_analysis_report: `附图分析已跳过：${reason}。`,
        }
      }
    }

    const parsed = parseAnalysis(raw)
    if ('error' in parsed) return degraded('figure-analysis', parsed.error)
    return {
      figure_analysis: parsed.entries,
      figure_analysis_report: `附图分析结果：${parsed.entries.length} 张图（可用 ${parsed.entries.filter(entry => entry.usable).length} 张）。`,
    }
  }
}
