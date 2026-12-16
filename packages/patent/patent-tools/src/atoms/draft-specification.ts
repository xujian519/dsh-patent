/**
 * 撰写域原子：draft-specification（确定性说明书草稿）。
 *
 * 包装既有的 `draftSpecification`：把工作流状态里的技术方案、技术问题、有益效果、
 * 实施例与附图说明组装成五部分说明书草案，供 `spec-check mode=spec` 执行
 * A26.3/A26.4 检查。不调用模型；缺技术方案时降级。
 *
 * 缺背景技术时用已解析的技术问题拼出背景，缺实施例时用交底书「技术方案」小节的原文
 * 段落充当具体实施方式；两者都只使用交底书已有的文字，不引入原文之外的事实。派生
 * 实施例不再按特征表逐字过滤（措辞不同会把整块丢弃），改写警告说明未标注特征编号。真正
 * 没有任何输入时仍保留撰写指引占位，由 `spec-check` 报出。
 */

import {
  degraded,
  extractHeadingSection,
  extractTechnicalSolution,
  getStateArray,
  resolveInventionTitle,
  type Atom,
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
} from '@deepseek-ai/dsh-patent-core'
import { renderAmendmentReserveReport } from '../tool/amendment-reserve.ts'
import {
  draftSpecification,
  renderDraftSpecification,
  type DraftSpecificationInput,
} from '../tool/draft-specification.ts'
import type { SpecFigureMark } from '../tool/spec-blocks.ts'
import { firstStateString, resolvePatentType, resolveTechDomain } from './state-values.ts'

/** draft-specification 原子：从工作流状态生成五部分说明书草案。 */
export const draftSpecificationAtom: Atom = {
  name: 'draft-specification',
  description: '生成说明书草案与摘要（技术领域/背景技术/发明内容/具体实施方式，有附图时含附图说明，确定性）：读取技术方案、技术领域、主要用途、问题、效果、实施例、PFIE 特征与附图分析，按实施例标题切分具体实施方式并复核每块原文锚点，标注命中的特征编号（F1、F2…）与附图标记；摘录未命中原文、有特征表却未命中特征、或有附图标记表却未命中标记的块整块丢弃并报告，标题前的总述段不要求这些引用。读取权利要求书，把交底原文里写明的结构等同、步骤替换、数值上下界抄入实施例索引，定位不到的记缺口且不补写。输出 ≤300 字摘要、完整度与缺失章节，供 spec-check 的 spec 模式检查 A26.3/A26.4',
  category: 'extract',
  inputSchema: [
    'title',
    'invention_title',
    'source_text',
    'text',
    'input',
    'problems',
    'effects',
    'technical_field',
    'technical_problem',
    'beneficial_effects',
    'main_use',
    'background',
    'embodiments',
    'features',
    'figure_analysis',
    'drawing_descriptions',
    'tech_domain',
    'resolved_tech_domain',
    'patent_type',
    'has_drawings',
    'claims_draft',
  ],
  // title/patent_type 是调用方输入：同名键不能声明为输出，否则阶段回退清理会先删掉输入。
  outputSchema: [
    'specification',
    'abstract',
    'embodiment_blocks',
    'dropped_embodiment_blocks',
    'draft_specification_warnings',
    'draft_title',
    'draft_patent_type',
    'complete',
    'missing_inputs',
    'amendment_reserve_report',
    'amendment_reserve_passed',
    'amendment_reserve_gaps',
  ],
}

/**
 * 读取字符串数组，丢弃非字符串与空项。
 * @param state - 阶段执行态。
 * @param key - 数组键。
 * @returns 非空字符串项。
 */
function stringList(state: PipelineState, key: string): string[] {
  const values: string[] = []
  for (const value of getStateArray(state, key)) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text.length > 0) values.push(text)
  }
  return values
}

/**
 * 读取 `figure_analysis` 中可用的附图标记；图号缺省按数组序号加一。
 *
 * 该键来自上游 stage 的共享状态，读取时按状态边界窄化：不可用图、缺失图号与
 * 非法组件都跳过，不把畸形项写进实施例引用。
 * @param state - 阶段执行态。
 * @returns 去重后的附图标记。
 */
function readFigureMarks(state: PipelineState): SpecFigureMark[] {
  const marks: SpecFigureMark[] = []
  const seen = new Set<string>()
  for (const [index, entry] of getStateArray(state, 'figure_analysis').entries()) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    if (record['usable'] === false) continue
    const rawNumber = record['figureNumber']
    const figureNumber = typeof rawNumber === 'number' && Number.isInteger(rawNumber) && rawNumber > 0
      ? rawNumber
      : index + 1
    const components = Array.isArray(record['components']) ? record['components'] : []
    for (const component of components) {
      if (component === null || typeof component !== 'object' || Array.isArray(component)) continue
      const rawRef = (component as Record<string, unknown>)['refNumber']
      if (typeof rawRef !== 'string') continue
      const refNumber = rawRef.trim()
      if (refNumber.length === 0) continue
      const key = `${figureNumber}\u0000${refNumber}`
      if (seen.has(key)) continue
      seen.add(key)
      marks.push({ figure_number: figureNumber, ref_number: refNumber })
    }
  }
  return marks
}

/**
 * 解析发明名称：显式标题优先，其次「发明名称」小节，最后取首个非标题行。
 * @param state - 阶段执行态。
 * @returns 发明名称。
 */
function resolveTitle(state: PipelineState): string {
  const explicit = firstStateString(state, ['title', 'invention_title'])
  const source = firstStateString(state, ['source_text', 'text', 'input'])
  return resolveInventionTitle(source, explicit)
}

/** draft-specification 执行器：组装说明书草案并写入 `specification`。 */
export class DraftSpecificationHandler implements StageHandler {
  readonly name = 'draft-specification'
  readonly category = 'extract' as const

  /**
   * 执行说明书草稿阶段。
   * @param input - 阶段执行输入（state 携带技术方案与可选分析结果）。
   * @returns 下一管线状态：说明书草案文本与撰写警告。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const solution = firstStateString(state, ['source_text', 'text', 'input'])
    if (solution.length === 0) {
      return degraded('draft-specification', '输入为空（state.source_text / text / input）')
    }

    const problems = stringList(state, 'problems')
    const effects = stringList(state, 'effects')
    const embodiments = stringList(state, 'embodiments')
    const features = stringList(state, 'features')
    const figureMarks = readFigureMarks(state)
    const drawingDescriptions = stringList(state, 'drawing_descriptions')
    const technicalField = firstStateString(state, ['technical_field'])
    const mainUse = firstStateString(state, ['main_use'])
    const problem = firstStateString(state, ['technical_problem', 'problem']) || problems.join('；')
    const beneficialEffects = firstStateString(state, ['beneficial_effects', 'effects']) || effects.join('；')
    const background = firstStateString(state, ['background'])
    // 交底书没有背景技术小节时，用已提取的技术问题拼出背景，不引入原文之外的事实。
    let derivedBackground = background
    if (derivedBackground.length === 0 && problem.length > 0) derivedBackground = `现有技术中，${problem}。`
    // 没有显式实施例时，用交底书「技术方案」小节的原文段落作为具体实施方式；
    // 每段都是原文子串，`buildEmbodimentBlocks` 的整块锚点复核能通过。
    const derivedEmbodiments = embodiments.length > 0
      ? embodiments
      : (extractHeadingSection(solution, /^技术方案$/u) ?? '')
        .split(/\n{2,}/u)
        .map(paragraph => paragraph.trim())
        .filter(paragraph => paragraph.length > 0 && !paragraph.startsWith('#'))
    const techDomain = resolveTechDomain(state)
    const patentType = resolvePatentType(state)
    const derivedEmbodimentsUsed = embodiments.length === 0 && derivedEmbodiments.length > 0
    const draftInput: DraftSpecificationInput = {
      title: resolveTitle(state),
      technical_solution: extractTechnicalSolution(solution),
      source_text: solution,
      has_drawings: state['has_drawings'] === true,
      ...(derivedEmbodiments.length > 0 ? { embodiments: derivedEmbodiments } : {}),
      // 派生块来自技术方案小节原文；特征表按逐字匹配会整块丢弃它，因此这条路径不传特征表。
      ...(features.length > 0 && !derivedEmbodimentsUsed ? { features } : {}),
      ...(figureMarks.length > 0 && !derivedEmbodimentsUsed ? { figure_marks: figureMarks } : {}),
      ...(technicalField.length > 0 ? { technical_field: technicalField } : {}),
      ...(problem.length > 0 ? { technical_problem: problem } : {}),
      ...(beneficialEffects.length > 0 ? { beneficial_effects: beneficialEffects } : {}),
      ...(mainUse.length > 0 ? { main_use: mainUse } : {}),
      ...(derivedBackground.length > 0 ? { background: derivedBackground } : {}),
      ...(drawingDescriptions.length > 0 ? { drawing_descriptions: drawingDescriptions } : {}),
      ...(techDomain !== undefined ? { tech_domain: techDomain } : {}),
      ...(patentType !== undefined ? { patent_type: patentType } : {}),
      claims: firstStateString(state, ['claims_draft']),
    }
    const draft = draftSpecification(draftInput)
    const reserve = draft.amendment_reserve
    return {
      specification: renderDraftSpecification(draft),
      abstract: draft.abstract,
      embodiment_blocks: draft.embodiment_blocks,
      dropped_embodiment_blocks: draft.dropped_embodiment_blocks,
      draft_specification_warnings: derivedEmbodimentsUsed
        ? ['具体实施方式由交底书「技术方案」小节派生，未标注特征编号', ...draft.warnings]
        : draft.warnings,
      draft_title: draft.title,
      draft_patent_type: draft.patent_type,
      complete: draft.complete,
      missing_inputs: draft.missing_inputs,
      amendment_reserve_report: renderAmendmentReserveReport(reserve),
      amendment_reserve_gaps: reserve.gaps,
      ...(reserve.status === 'not-assessed' ? {} : { amendment_reserve_passed: reserve.status === 'passed' }),
    }
  }
}
