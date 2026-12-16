/**
 * 内容卫生策略：共享 JSON 的默认清单、部署覆盖校验与策略摘要。
 *
 * TS 与 Python 消费同一份版本化策略；build 把解析后的策略正文与摘要一起交给
 * `verify.py`，Python 校验摘要后按同一清单扫描成品，不维护第二份手写词表。
 * @module @deepseek-ai/dsh-patent-filing/filing/content-hygiene
 */

import { readFileSync } from 'node:fs'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'
import { defaultContentHygienePath } from './assets.ts'

/** 内容卫生策略版本。 */
export const CONTENT_HYGIENE_POLICY_VERSION = 1

/** 四类内容卫生词表：内部痕迹、正文占位、著录项允许占位与效果来源提示。 */
export type ContentHygienePolicy = {
  /** 策略版本。 */
  readonly version: typeof CONTENT_HYGIENE_POLICY_VERSION
  /** 内部复核标记；formal 禁止出现。 */
  readonly internalTraces: readonly string[]
  /** 正文占位；formal 禁止出现在正文中。 */
  readonly bodyPlaceholders: readonly string[]
  /** 著录项允许使用的占位文本；只用于报告，不因著录项占位拒绝 formal。 */
  readonly bibliographicPlaceholders: readonly string[]
  /** 效果来源提示；只作为提示上报，不全局拒绝。 */
  readonly effectSourceHints: readonly string[]
}

/** 部署覆盖：每个键给出完整替换该类的词表。 */
export type ContentHygienePolicyOverride = Readonly<Record<string, readonly string[]>>

/** 解析后的策略与摘要；摘要覆盖规范 JSON 正文。 */
export type ResolvedContentHygienePolicy = {
  readonly policy: ContentHygienePolicy
  /** `sha256:<64 hex>` 摘要；与传给 verify.py 的正文摘要一致。 */
  readonly digest: string
  /** canonical JSON 正文；写盘给 verify.py 的字节内容。 */
  readonly text: string
}

const CATEGORY_KEYS = [
  'internalTraces',
  'bodyPlaceholders',
  'bibliographicPlaceholders',
  'effectSourceHints',
] as const

/** 校验一个词表并返回去重后的副本。 */
function validateTerms(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new PatentFilingError(`内容卫生策略的 ${label} 必须是字符串数组`, 'filing_content_hygiene_invalid')
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new PatentFilingError(`内容卫生策略的 ${label} 含空词条或非字符串项`, 'filing_content_hygiene_invalid')
    }
    const term = item.trim()
    if (!seen.has(term)) {
      seen.add(term)
      result.push(term)
    }
  }
  return result
}

/**
 * 校验并规范化策略对象。
 * @param value - 来自 JSON 文件或部署配置的候选值。
 * @param source - 错误消息里的来源说明。
 * @returns 已校验策略。
 * @throws PatentFilingError 版本、字段或词表不合法时。
 */
export function validateContentHygienePolicy(value: unknown, source = '内容卫生策略'): ContentHygienePolicy {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PatentFilingError(`${source} 必须是 JSON 对象`, 'filing_content_hygiene_invalid')
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'version' && !(CATEGORY_KEYS as readonly string[]).includes(key)) {
      throw new PatentFilingError(`${source} 含未知字段 ${key}`, 'filing_content_hygiene_invalid')
    }
  }
  if (record['version'] !== CONTENT_HYGIENE_POLICY_VERSION) {
    throw new PatentFilingError(
      `${source} 版本 ${String(record['version'])} 不受支持；只接受 ${String(CONTENT_HYGIENE_POLICY_VERSION)}`,
      'filing_content_hygiene_invalid',
    )
  }
  return {
    version: CONTENT_HYGIENE_POLICY_VERSION,
    internalTraces: validateTerms(record['internalTraces'], 'internalTraces'),
    bodyPlaceholders: validateTerms(record['bodyPlaceholders'], 'bodyPlaceholders'),
    bibliographicPlaceholders: validateTerms(record['bibliographicPlaceholders'], 'bibliographicPlaceholders'),
    effectSourceHints: validateTerms(record['effectSourceHints'], 'effectSourceHints'),
  }
}

/**
 * 从磁盘读取并校验内容卫生策略文件。
 * @param path - 策略 JSON 文件路径。
 * @param source - 错误消息里的来源说明。
 * @returns 已校验策略。
 * @throws PatentFilingError 文件不可读、JSON 非法或字段不合法时。
 */
export function loadContentHygienePolicyFile(path: string, source = '内容卫生策略'): ContentHygienePolicy {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new PatentFilingError(
      `无法读取内容卫生策略 ${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFileSync only throws Error */ String(error)}`,
      'filing_content_hygiene_invalid',
      { cause: error },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new PatentFilingError(`${source} 不是合法 JSON`, 'filing_content_hygiene_invalid', { cause: error })
  }
  return validateContentHygienePolicy(parsed, source)
}

/**
 * 载入随包默认内容卫生策略。
 * @returns 已校验的默认策略。
 */
export function loadDefaultContentHygienePolicy(): ContentHygienePolicy {
  return loadContentHygienePolicyFile(defaultContentHygienePath(), '随包内容卫生策略')
}

/**
 * 解析部署覆盖与默认策略，并计算正文摘要。
 * @param override - 部署配置给出的覆盖；缺省使用随包默认清单。
 * @returns 解析后的策略、canonical JSON 正文与摘要。
 * @throws PatentFilingError 覆盖含未知类别或非法词条时。
 */
export function resolveContentHygienePolicy(
  override?: ContentHygienePolicyOverride,
): ResolvedContentHygienePolicy {
  const defaults = loadDefaultContentHygienePolicy()
  const merged: Record<string, unknown> = { ...defaults }
  if (override !== undefined) {
    for (const key of Object.keys(override)) {
      if (!(CATEGORY_KEYS as readonly string[]).includes(key)) {
        throw new PatentFilingError(`内容卫生策略覆盖含未知字段 ${key}`, 'filing_content_hygiene_invalid')
      }
      merged[key] = validateTerms(override[key], `contentHygienePolicy.${key}`)
    }
  }
  const policy = validateContentHygienePolicy(merged, '内容卫生策略')
  const text = canonicalJson(policy)
  return { policy, digest: `sha256:${sha256Hex(text)}`, text }
}

/**
 * 计算策略摘要。
 * @param policy - 已校验策略。
 * @returns `sha256:<64 hex>` 摘要。
 */
export function contentHygienePolicyDigest(policy: ContentHygienePolicy): string {
  return `sha256:${sha256Hex(canonicalJson(policy))}`
}

/**
 * 判断著录项字段是否使用允许占位。
 * @param value - 草案著录项字段值。
 * @param policy - 内容卫生策略。
 * @returns 命中允许占位时为 true。
 */
export function isBibliographicPlaceholder(value: string, policy: ContentHygienePolicy): boolean {
  return policy.bibliographicPlaceholders.some(term => value.includes(term))
}
