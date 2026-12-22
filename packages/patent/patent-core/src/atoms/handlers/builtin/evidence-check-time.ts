/**
 * evidence-check 时间基准：举证期限与现有技术截止日解析。
 *
 * 举证期限须为具体日期；现有技术截止日优先取显式 reference_date，否则取申请日与
 * 优先权日中较早者。解析错误在此返回，由执行器统一降级。
 */

import { type PipelineState } from '../../handler.ts'
import {
  formatIsoDate,
  parseDateFlexible,
  priorArtReference,
  readDateText,
  readStrictDateText,
} from '../../../evidence/date.ts'

/** 举证期限解析结果。 */
type DeadlineResolution = { date: Date; text: string } | { missing: true } | { error: string }

/** 执行器已拒绝错误后，期限检查只会看到可用或缺失。 */
export type ResolvedDeadline = Exclude<DeadlineResolution, { error: string }>

/**
 * 读取举证期限。非字符串、仅到月或不可解析均视为录入错误（降级）。
 * @param state - 阶段执行态。
 * @param key - 举证期限状态键。
 * @returns 解析出的期限、缺失标记或错误原因。
 */
export function resolveDeadline(state: PipelineState, key: string): DeadlineResolution {
  const raw = state[key]
  if (raw === undefined || raw === null) return { missing: true }
  if (typeof raw !== 'string') return { error: `state.${key} 必须是字符串` }
  if (raw.trim() === '') return { missing: true }
  const label = `举证期限（state.${key}）`
  const resolved = readStrictDateText(raw, {
    monthOnly: text => `${label}仅精确到月：${text}`,
    unparsable: text => `${label}无法解析：${text}`,
  })
  return 'error' in resolved ? resolved : { date: resolved.date, text: resolved.text }
}

/** 现有技术截止日解析结果。 */
type ReferenceResolution =
  | { date: Date; text: string; basis: 'reference-date' | 'filing-date' | 'priority-date' }
  | { missing: true }
  | { error: string }

/** 执行器已拒绝错误后，公开日检查只会看到可用或缺失。 */
export type ResolvedReference = Exclude<ReferenceResolution, { error: string }>

/**
 * 解析现有技术截止日：优先 `reference_date`，否则取申请日与优先权日中较早者。
 * @param state - 阶段执行态。
 * @param referenceKey - 截止日状态键。
 * @param filingKey - 申请日状态键。
 * @param priorityKey - 优先权日状态键。
 * @returns 截止日、缺失标记或错误原因。
 */
export function resolveReference(
  state: PipelineState,
  referenceKey: string,
  filingKey: string,
  priorityKey: string,
): ReferenceResolution {
  const explicit = state[referenceKey]
  const explicitText = typeof explicit === 'string' ? explicit.trim() : ''
  if (explicitText !== '') {
    const label = `现有技术截止日（state.${referenceKey}）`
    const resolved = readStrictDateText(explicitText, {
      monthOnly: text => `${label}仅精确到月：${text}`,
      unparsable: text => `${label}无法解析：${text}`,
    })
    if ('error' in resolved) return resolved
    return { date: resolved.date, text: resolved.text, basis: 'reference-date' }
  }
  if (explicit !== undefined && explicit !== null && typeof explicit !== 'string') {
    return { error: `state.${referenceKey} 必须是字符串` }
  }

  const readOptional = (key: string): string | undefined | { error: string } => {
    const raw = state[key]
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'string') return { error: `state.${key} 必须是字符串` }
    const reading = readDateText(raw)
    if (reading.status === 'resolved') return reading.text
    if (reading.status === 'missing') return undefined
    return { error: `state.${key} 无法解析为具体日期：${reading.text}` }
  }
  const filing = readOptional(filingKey)
  if (filing !== undefined && typeof filing !== 'string') return filing
  const priority = readOptional(priorityKey)
  if (priority !== undefined && typeof priority !== 'string') return priority
  if (filing === undefined && priority === undefined) return { missing: true }

  const reference = priorArtReference({
    ...(filing !== undefined ? { filingDate: filing } : {}),
    ...(priority !== undefined ? { priorityDate: priority } : {}),
  })
  /* v8 ignore next 3 -- both supplied dates were validated above, so priorArtReference resolves one. */
  if (reference === undefined) {
    return { error: `无法从 ${filingKey}/${priorityKey} 解析现有技术截止日` }
  }
  const date = parseDateFlexible(reference.date)
  /* v8 ignore next 3 -- priorArtReference only returns parsed dates. */
  if (date === null) {
    return { error: `现有技术截止日无法解析：${reference.date}` }
  }
  return {
    date,
    text: formatIsoDate(date),
    basis: reference.basis === 'priority-date' ? 'priority-date' : 'filing-date',
  }
}
