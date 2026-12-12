/**
 * src/adversary/prompt — 对手模型提示词构建。
 *
 * 从对立审查员视角构建提示词，让模型评估答复计划的薄弱环节。
 * 提示词遵循 prompt-hygiene.ts 的 dataBlock 隔离规范：不可信外部文本（答复计划、
 * 权利要求、审查意见）经 dataBlock 序列化，与指令区物理隔离。
 */

import type { AdversaryOfficeAction, AdversaryPlanEntry } from './types.ts'
import { dataBlock } from '../prompt-hygiene.ts'

/** 对立审查员可见材料的来源标签。 */
export type AdversaryMaterialLabel = '原申请说明书' | '说明书文本(版本未核验)' | '任务材料'

/** 提供给对立审查员的材料及其来源;标签只出现在指令区。 */
export interface AdversaryMaterial {
  /** 来源标签。 */
  label: AdversaryMaterialLabel
  /** 材料正文。 */
  text: string
  /** 是否因长度上限被截断。 */
  truncated: boolean
}

/**
 * 构建对手模型提示词。
 *
 * 指令区只含开发可控的固定文本；外部数据（答复计划、权利要求、审查意见原文）
 * 经 dataBlock 隔离，防止提示注入。
 *
 * @param officeAction - 通知书结构化字段。
 * @param claimsText - 权利要求书正文。
 * @param responsePlan - 答复计划条目列表。
 * @param responsePlanSummary - 答复计划摘要（可选）。
 * @param material - 带来源标签的说明书或任务材料（可选）。
 * @returns 隔离后的完整提示词。
 */
export function buildAdversaryPrompt(
  officeAction: AdversaryOfficeAction | undefined,
  claimsText: string,
  responsePlan: AdversaryPlanEntry[] | undefined,
  responsePlanSummary?: string,
  material?: AdversaryMaterial,
): string {
  const lines: string[] = [
    '你是一位严格的专利审查员，请从对立视角评估以下意见陈述书答复计划的薄弱环节。',
    '',
    '任务要求：',
    '1. 独立识别审查意见中的全部驳回理由与涉及权利要求',
    '2. 逐条评估答复计划中每个策略的证据支撑强度与论证逻辑',
    '3. 识别答复计划的遗漏、权项不对齐、证据不足等薄弱环节',
    '4. 对每个争议点给出置信度评估（0-1）',
    '',
    '请严格输出以下 JSON 格式：',
    '{',
    '  "disputes": [',
    '    {',
    '      "statute": "规范化法条编号（如 A22.3）",',
    '      "claims": [1, 2],',
    '      "point": "争议要点描述（中文）",',
    '      "weakness": "薄弱环节说明（中文）",',
    '      "confidence": 0.8',
    '    }',
    '  ],',
    '  "overall_assessment": "整体评估（中文，100-300字）",',
    '  "divergence_reason": "与答复计划的主要分歧原因（中文）"',
    '}',
    '',
    '【审查意见】',
    dataBlock(formatOfficeAction(officeAction)),
    '',
    '【权利要求】',
    dataBlock(claimsText || '(无权利要求文本)'),
    '',
    '【答复计划】',
    dataBlock(responsePlan !== undefined ? JSON.stringify(responsePlan, null, 2) : '(无答复计划)'),
  ]

  if (responsePlanSummary !== undefined && responsePlanSummary.trim().length > 0) {
    lines.push('')
    lines.push('【答复计划摘要】')
    lines.push(dataBlock(responsePlanSummary))
  }

  if (material !== undefined) {
    lines.push('')
    lines.push(`【材料：${material.label}】`)
    lines.push(dataBlock(material.text))
    lines.push('')
    lines.push('材料限制：以上材料按其来源标签使用；标注“版本未核验”或“任务材料”时，只能陈述该文本自身记载的内容，不得据此断言原申请文件的范围、修改是否超范围或说明书是否充分公开。')
    if (material.truncated) {
      lines.push('材料超过长度上限，已按段落边界截断；未提供的部分视为未提供，不得补全或推测。')
    }
  }

  return lines.join('\n')
}

/**
 * 按段落边界把材料截到字符上限。
 *
 * 优先保留完整段落;第一段本身超限时退化为按字符截断,否则上限无法满足。
 *
 * @param text - 材料正文。
 * @param limit - 字符上限。
 * @returns 截断后的正文与是否发生截断。
 */
export function truncateMaterialByParagraph(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false }
  const kept: string[] = []
  let length = 0
  for (const paragraph of text.split(/\n\s*\n/u)) {
    if (kept.length === 0) {
      // 第一段本身超限时按字符截断:段落边界保不住,上限仍要满足。
      if (paragraph.length > limit) return { text: paragraph.slice(0, limit), truncated: true }
      kept.push(paragraph)
      length = paragraph.length
      continue
    }
    const addition = paragraph.length + 2
    if (length + addition > limit) break
    kept.push(paragraph)
    length += addition
  }
  return { text: kept.join('\n\n'), truncated: true }
}

/**
 * 格式化通知书结构化字段为可读文本。
 * @param officeAction - 通知书对象。
 * @returns 格式化后的文本。
 */
function formatOfficeAction(officeAction: AdversaryOfficeAction | undefined): string {
  if (officeAction === undefined) return '(无审查意见结构化字段)'
  const parts: string[] = []
  if (officeAction.rejectionTypes !== undefined && officeAction.rejectionTypes.length > 0) {
    parts.push(`驳回理由：${officeAction.rejectionTypes.join('、')}`)
  }
  if (officeAction.affectedClaims !== undefined && officeAction.affectedClaims.length > 0) {
    parts.push(`涉及权利要求：${officeAction.affectedClaims.join('、')}`)
  }
  const rawArguments = officeAction.examinerArguments
  const examinerArguments = rawArguments === undefined
    ? undefined
    : typeof rawArguments === 'string' ? rawArguments : rawArguments.join('\n')
  if (examinerArguments !== undefined && examinerArguments.trim().length > 0) {
    parts.push(`审查员论点原文：${examinerArguments}`)
  }
  return parts.length > 0 ? parts.join('\n') : '(审查意见结构化字段为空)'
}
