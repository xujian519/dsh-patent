/**
 * 交付物引用门禁：交付入参里的每一处已识别引用都要能按随包索引核验。
 *
 * 交付前置门禁只证明本会话跑过 `law_verify`。本模块在渲染前再读制品文本本身，
 * 用与 `law_verify` 相同的解析器和索引判定。条号超出范围（out-of-range）与
 * 命题与条文冲突（mismatch）拒绝这次调用；未索引、未转录与命题无对应条目
 * 不阻断——与 `patent-law` 的默认引用策略一致，索引缺口应显示而不应劝模型
 * 删掉合法引用。索引资产缺失或损坏属于部署故障，捕获后转成拒绝理由而不是
 * 未处理异常，门禁不以缺索引放行。
 * @module @deepseek-ai/dsh-patent-rule/runtime/citation-gate
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  extractLegalLawReferences,
  legalLawBaselineDir,
  parseLegalLawBaseline,
  verifyLegalCitation,
  type LegalCitationDecision,
  type LegalLawBaseline,
  type LegalLawName,
} from '@deepseek-ai/dsh-legal-law'
import { extractLawReferences, loadLawBaselines, verifyCitation } from '@deepseek-ai/dsh-patent-law'
import type { LawBaseline, LawName } from '@deepseek-ai/dsh-patent-law'

import { declaredArgsMatch, type DeclaredArgValue } from './args-match.ts'
import { gateUnresolvedIssues, structuralGateText } from './structural-gate.ts'

/** 一条交付物引用门禁：哪个工具的哪些入参是制品文本。 */
export type CitationGateEntry = {
  /** 被门禁的交付工具名。 */
  tool: string
  /** 承载制品文本的入参名。 */
  textArgs: string[]
  /** 精确匹配才生效的入参；缺省表示该工具的每次调用都核验。 */
  whenArgs?: Record<string, DeclaredArgValue>
}

/** 引用门禁的索引目录覆盖；缺省使用随包资产，测试可注入夹具目录。 */
export type CitationGateIndexOptions = {
  /** 专利法条索引目录；缺省为随包索引。 */
  patentLawDir?: string
  /** 民事法条索引目录；缺省为随包索引。 */
  civilLawDir?: string
}

/** 民事法条索引加载结果：解析成功的基线与逐文件失败原因。 */
export type CivilCitationIndex = {
  /** 按法律名称索引的基线。 */
  baselines: Map<LegalLawName, LegalLawBaseline>
  /** 每个不可读或无法解析的文件一条原因，不抛出。 */
  issues: string[]
}

const BLOCKING_DECISIONS = new Set<string>(['out-of-range', 'mismatch'])

const patentIndexes = new Map<string, Map<LawName, LawBaseline>>()
const civilIndexes = new Map<string, CivilCitationIndex>()

/**
 * Whether a citation decision blocks delivery through the citation gate.
 * Out-of-range citations and proposition mismatches block; not-indexed,
 * unverified, and unmatched findings stay visible without blocking, matching
 * patent-law's default citation policy.
 * @param decision - the decision produced by the patent or legal-law verifier.
 * @returns true when the gate denies the delivery.
 */
export function isBlockingCitationDecision(decision: LegalCitationDecision): boolean {
  return BLOCKING_DECISIONS.has(decision)
}

function patentIndex(dir?: string): Map<LawName, LawBaseline> {
  const key = dir ?? ''
  const cached = patentIndexes.get(key)
  if (cached !== undefined) return cached
  const loaded = loadLawBaselines(dir)
  patentIndexes.set(key, loaded)
  return loaded
}

/**
 * The civil statutes the patent rules cite most, parsed without the rest of
 * the legal-law corpus. Every name in `INITIAL_LAW_NAMES` must be covered:
 * the extractor recognizes those names unconditionally, so a statute missing
 * here would turn a valid citation into a blocking `not-indexed` finding.
 */
const CIVIL_LAW_INDEX_FILES = [
  'civil-code.yaml',
  'civil-procedure-law.yaml',
  'labor-contract-law.yaml',
  'company-law.yaml',
]

/**
 * Load the civil statute baselines a deliverable may cite, collecting
 * unreadable or malformed files as issues instead of throwing.
 * @param dir - directory holding the four civil statute baseline files.
 * @returns the parsed baselines and one issue per failed file.
 */
export function loadCivilCitationIndex(dir: string): CivilCitationIndex {
  const baselines = new Map<LegalLawName, LegalLawBaseline>()
  const issues: string[] = []
  for (const file of CIVIL_LAW_INDEX_FILES) {
    const path = join(dir, file)
    try {
      const baseline = parseLegalLawBaseline(readFileSync(path, 'utf8'), path)
      baselines.set(baseline.law, baseline)
    } catch (error) {
      issues.push(`无法加载民事法条索引 ${path}：${(error as Error).message}`)
    }
  }
  return { baselines, issues }
}

function civilIndex(dir?: string): CivilCitationIndex {
  const resolved = dir ?? legalLawBaselineDir()
  const cached = civilIndexes.get(resolved)
  if (cached !== undefined) return cached
  const loaded = loadCivilCitationIndex(resolved)
  civilIndexes.set(resolved, loaded)
  return loaded
}

/**
 * Citations in `text` that the shipped indexes do not accept.
 * @param text - deliverable text.
 * @param options - optional baseline directory overrides.
 * @returns one reason per blocking citation or unusable index, in order of appearance.
 */
export function blockingCitationDecisions(text: string, options: CitationGateIndexOptions = {}): string[] {
  if (text.trim() === '') return []
  const reasons: string[] = []
  const patentReferences = extractLawReferences(text)
  if (patentReferences.length > 0) {
    try {
      const patent = patentIndex(options.patentLawDir)
      for (const reference of patentReferences) {
        const finding = verifyCitation(reference, patent)
        if (isBlockingCitationDecision(finding.decision)) reasons.push(`${reference.raw}：${finding.reason}`)
      }
    } catch (error) {
      reasons.push(`随包专利法条索引不可用，无法核验引用：${(error as Error).message}`)
    }
  }
  const civilReferences = extractLegalLawReferences(text)
  if (civilReferences.length > 0) {
    const civil = civilIndex(options.civilLawDir)
    for (const issue of civil.issues) {
      reasons.push(`随包民事法条索引不可用，无法核验引用：${issue}`)
    }
    for (const reference of civilReferences) {
      // 本索引只随包了常引的几部法；其余法名（刑法、著作权法…）不在这里核验，
      // 不能把「没索引」报成核验失败——那会拒掉合法交付并劝模型删掉正确引用。
      if (!civil.baselines.has(reference.law)) continue
      const finding = verifyLegalCitation(reference, civil.baselines)
      if (isBlockingCitationDecision(finding.decision)) reasons.push(`${reference.raw}：${finding.reason}`)
    }
  }
  return reasons
}

/**
 * Blocking citations in the deliverable arguments a declaration covers.
 * @param entries - the deployment's citation gate.
 * @param tool - the tool about to run.
 * @param args - its arguments.
 * @returns the blocking reasons. Empty when no declaration applies or every citation passes.
 */
export function citationGateBlocking(
  entries: readonly CitationGateEntry[],
  tool: string,
  args: unknown,
): string[] {
  const reasons: string[] = []
  for (const entry of entries) {
    if (entry.tool !== tool || !declaredArgsMatch(entry.whenArgs, args)) continue
    reasons.push(...blockingCitationDecisions(structuralGateText(args, entry.textArgs)))
  }
  return reasons
}

/**
 * 本次调用无法执行引用门禁的原因（适用条目的制品入参缺失或名字不存在）。
 * @param entries - the deployment's citation gate.
 * @param tool - the tool about to run.
 * @param args - its arguments.
 * @param parameters - 工具入参声明；调用方能取到时传入。
 * @returns 去重后的原因；可执行时为空数组。
 */
export function citationGateUnresolved(
  entries: readonly CitationGateEntry[],
  tool: string,
  args: unknown,
  parameters?: Record<string, unknown>,
): string[] {
  return gateUnresolvedIssues(entries, tool, args, parameters)
}

/**
 * The denial a caller shows when the deliverable's citations do not pass.
 * @param tool - the tool that was denied.
 * @param reasons - the blocking citation reasons.
 * @returns the denial text.
 */
export function renderCitationGateDenial(tool: string, reasons: readonly string[]): string {
  const listed = reasons.slice(0, 8).join('\n')
  const more = reasons.length > 8 ? `\n另有 ${String(reasons.length - 8)} 处。` : ''
  return `交付物引用门禁拒绝 ${tool}：制品中的引用未通过随包索引核验。\n${listed}${more}\n`
    + '请按现行索引修正条号超出范围或与条文冲突的引用后再调用；未转录、未索引或索引资产不可用的提示请核对 law_verify 结果与安装状态，不要删除合法引用。'
}
