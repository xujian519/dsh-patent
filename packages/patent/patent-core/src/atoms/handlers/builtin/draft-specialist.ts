/**
 * draft-claims 的从权专员：调用、输出校验与从权句渲染。
 *
 * 独立权利要求文本已冻结，专员只重排或补充从权：构造带可选特征表的提示词
 * 调用模型，校验输出的编号连续性、父项引用与 feature_id 归属；输出不可用
 * 时返回降级原因，由执行器保留确定性从权。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/draft-specialist
 */

import {
  type DraftedClaim,
  PARENT_SCHEMA,
  renderParents,
} from '../../../claim-draft/index.ts'
import { tryParseJson } from '../../../llm-json.ts'
import { type StageExecuteInput } from '../../handler.ts'
import { dataBlock, withStageWritingSkills } from '../../../prompt-hygiene.ts'
import { callLlm } from './llm.ts'
import { readClaimNumber, readParent } from './claim-json.ts'
import { isRecord } from './state-keys.ts'
import { type StrategyFeature } from './draft-strategy.ts'

/** 从权专员输出的一条从权。 */
export type SpecialistDependent = {
  number: number
  parent: number | number[]
  feature_id: string
  text: string
}

/** 从权专员的 JSON Schema。 */
const DEPENDENTS_SCHEMA = {
  type: 'object',
  properties: {
    dependents: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          number: { type: 'integer', description: '从属权利要求编号，从 2 起连续编号' },
          parent: {
            ...PARENT_SCHEMA,
            description: '引用的在先权利要求编号；数组表示择一引用',
          },
          feature_id: { type: 'string', description: '附加特征编号，必须来自可选特征表' },
          text: { type: 'string', description: '本条从权增加的附加技术特征文本' },
        },
        required: ['number', 'parent', 'feature_id', 'text'],
      },
    },
    notes: { type: 'string', description: '调整说明（可选，不进入交付正文）' },
  },
  required: ['dependents'],
} as const

/** 从权专员的降级结果：保留确定性草稿并记录原因。 */
export type SpecialistOutcome =
  | { applied: true; dependents: SpecialistDependent[] }
  | { applied: false; reason: string }

/**
 * 检查从权专员给出的父项是否只引用在先权项。
 *
 * 编号已要求从 2 起连续，因此父项小于本项编号即必然存在。
 * @param parents - 父项。
 * @param number - 本项编号。
 * @returns 合法时返回 undefined，否则返回原因。
 */
function parentProblem(parents: readonly number[], number: number): string | undefined {
  for (const parent of parents) {
    if (parent < 1 || parent >= number) return `从权 ${String(number)} 引用了非在先权 ${String(parent)}`
  }
  return undefined
}

/**
 * 读取并校验从权专员的输出。
 * @param raw - 模型输出 JSON 文本。
 * @param optional - 可选特征表，用于把 feature_id 映射回文本。
 * @returns 从权列表，或失败原因。
 */
function readSpecialistOutput(
  raw: string,
  optional: readonly StrategyFeature[],
): SpecialistDependent[] | string {
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return '从权专员输出不是 JSON 对象'
  const dependentsRaw = parsed['dependents']
  if (!Array.isArray(dependentsRaw)) return '从权专员输出缺少 dependents 数组'
  const byId = new Map(optional.map(feature => [feature.id, feature.text]))
  const dependents: SpecialistDependent[] = []
  for (const [index, item] of dependentsRaw.entries()) {
    if (!isRecord(item)) return `dependents 第 ${index + 1} 项不是对象`
    const number = readClaimNumber(item['number'])
    if (number === undefined) {
      return `dependents 第 ${index + 1} 项的 number 不是整数：${JSON.stringify(item['number'])}`
    }
    const parent = readParent(item['parent'])
    if (parent === undefined) return `dependents 第 ${index + 1} 项（权${String(number)}）的 parent 非法`
    const text = item['text']
    if (typeof text !== 'string' || text.trim().length === 0) {
      return `dependents 第 ${index + 1} 项（权${String(number)}）缺少 text`
    }
    const featureId = item['feature_id']
    if (typeof featureId !== 'string' || featureId.trim().length === 0) {
      return `dependents 第 ${index + 1} 项（权${String(number)}）缺少 feature_id`
    }
    if (!byId.has(featureId)) {
      return `dependents 第 ${index + 1} 项（权${String(number)}）的 feature_id 不在可选特征表中`
    }
    const trimmed = text.trim()
    dependents.push({
      number,
      parent,
      feature_id: featureId,
      text: trimmed.endsWith('。') ? trimmed : `${trimmed}。`,
    })
  }
  const sorted = [...dependents].sort((left, right) => left.number - right.number)
  if (sorted.length === 0) return '从权专员没有返回任何从权'
  for (const [index, dependent] of sorted.entries()) {
    if (dependent.number !== index + 2) {
      return `从权编号必须从 2 起连续，第 ${index + 2} 项实为权${String(dependent.number)}`
    }
    const parents = typeof dependent.parent === 'number' ? [dependent.parent] : dependent.parent
    const problem = parentProblem(parents, dependent.number)
    if (problem !== undefined) return problem
  }
  return sorted
}

/**
 * 把从权专员输出渲染成完整权利要求句。
 * @param dependents - 已校验的从权。
 * @param name - 发明名称。
 * @returns 渲染后的从权列表。
 */
export function renderSpecialistDependents(
  dependents: readonly SpecialistDependent[],
  name: string,
): DraftedClaim[] {
  return dependents.map(dependent => ({
    number: dependent.number,
    type: 'dependent',
    refersTo: typeof dependent.parent === 'number' ? dependent.parent : [...dependent.parent],
    text: `根据权利要求${renderParents(dependent.parent)}所述的${name}，其特征在于，还包括：${dependent.text}`,
    featureId: dependent.feature_id,
  }))
}

/**
 * 调用从权专员：只重排/补充从权。
 * @param provider - 阶段能力提供者。
 * @param independent - 冻结的独立权利要求文本。
 * @param optional - 可选特征表。
 * @param current - 当前确定性从权。
 * @param revisionHint - 反套话回退提示；非空时只允许调整从权表述。
 * @param temperature - 采样温度。
 * @param signal - 取消信号。
 * @returns 专员输出或降级原因。
 */
export async function specializeDependents(
  provider: StageExecuteInput['provider'],
  independent: string,
  optional: readonly StrategyFeature[],
  current: readonly DraftedClaim[],
  revisionHint: string,
  temperature: number,
  signal: AbortSignal | undefined,
): Promise<SpecialistOutcome> {
  const optionalLines = optional
    .map(feature => `${feature.id}${feature.kind !== undefined ? `（${feature.kind}）` : ''} ${feature.text}`)
    .join('\n')
  const currentLines = current.map(claim => `${String(claim.number)}. ${claim.text}`).join('\n')
  const prompt = withStageWritingSkills([
    '你是从属权利要求专员。独立权利要求已冻结，你只能重排或补充从属权利要求。',
    '要求：',
    '- 不得改写、删减或新增独立权利要求；不得新增独立权利要求；',
    '- 每条从权必须引用编号更小的在先权利要求，编号从 2 起连续；',
    '- 附加技术特征只能来自给定可选特征表；text 只写该特征增加的限定，引用句由程序渲染；',
    '- feature_id 必填，且必须来自可选特征表；缺省或表外编号会使本次从权输出作废，保留确定性从权；',
    '- 不得引入可选特征表之外的技术内容。',
    revisionHint.trim().length > 0 ? '- 上一轮反套话评审要求修订：只调整从权表述，不得改变特征归属。' : '',
    '',
    '【冻结的独立权利要求】',
    dataBlock(independent),
    '',
    '【可选特征表】',
    dataBlock(optionalLines),
    '',
    '【当前从权（确定性渲染）】',
    dataBlock(currentLines),
    revisionHint.trim().length > 0 ? `【反套话修订提示】\n${dataBlock(revisionHint)}` : '',
    '',
    '请严格输出 JSON：dependents 为从权数组（number、parent、feature_id、text），notes 可选。',
  ].filter(line => line !== '').join('\n'), provider, 'draft_claims')
  const res = await callLlm(provider, 'draft-claims/dependents', prompt, { schema: DEPENDENTS_SCHEMA, temperature }, signal)
  if (!res.ok) return { applied: false, reason: '从权专员调用失败，保留确定性从权' }
  const read = readSpecialistOutput(res.raw, optional)
  if (typeof read === 'string') return { applied: false, reason: `从权专员输出不可用（${read}），保留确定性从权` }
  return { applied: true, dependents: read }
}
