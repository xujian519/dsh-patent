/**
 * 专利确定性规则回归评测。
 *
 * 对固定语料运行 `spec-check`（mode=spec）与 `figure-consistency` 两个确定性入口，
 * 按 `(gate, rule, locator)` 匹配期望项，报告 TP/FP/FN、未评估期望、级别降级/升级
 * 与干净稿误报。评测不调用模型，也不改生产代码；语料与规则清单都在
 * `scripts/fixtures/patent-defect-corpus/`。
 *
 * 用法：`pnpm exec tsx scripts/patent-defect-eval.ts [--write|--check]`
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { PatentType, TechDomain } from '@deepseek-ai/dsh-patent-core'
import {
  FigureConsistencyHandler,
  type FigureConsistencyFinding,
} from '@deepseek-ai/dsh-patent-tools/src/atoms/figure-consistency.ts'
import { SpecCheckHandler } from '@deepseek-ai/dsh-patent-tools/src/atoms/spec-check.ts'
import type { FigureNumeralEntry } from '@deepseek-ai/dsh-patent-tools/src/figure/numeral-store.ts'
import type { FigureAnalysisResult } from '@deepseek-ai/dsh-patent-tools/src/tool/spec-types.ts'

/** 评测语料路径（相对仓库根）。 */
export const CORPUS_PATH = 'scripts/fixtures/patent-defect-corpus/subset.jsonl'

/** 规则允许清单路径（相对仓库根）。 */
export const RULES_PATH = 'scripts/fixtures/patent-defect-corpus/rules.json'

/** 人可读报告路径（相对仓库根）。 */
export const REPORT_MD_PATH = 'reports/patent-defect-eval.md'

/** 机器可读报告路径（相对仓库根）。 */
export const REPORT_JSON_PATH = 'reports/patent-defect-eval.json'

/** 规则字面量所在目录（相对仓库根）。 */
const SPEC_RULE_DIR = 'packages/patent/patent-tools/src/tool'

/**
 * Spec 规则在源码中的两种字面量形式：`rule: '…'` 对象字段与 `violation('…')`
 * 工厂首参。新增构造形式时同步此表，否则清单会把仍在产出的规则判为已不存在。
 */
const SPEC_RULE_LITERAL_PATTERNS = [
  /rule:\s*'([^']+)'/g,
  /violation\(\s*'([^']+)'/g,
] as const

/** 图片来源的封闭规则号；新增联合值时必须同步 `rules.json`。 */
export const FIGURE_RULE_IDS = [
  'drawing-count-mismatch',
  'figure-number-duplicate',
  'figure-number-gap',
  'figure-number-order',
  'figure-reference-missing',
  'numeral-unmentioned',
  'numeral-unregistered',
] as const satisfies readonly FigureConsistencyFinding['rule'][]

type MissingFigureRule = Exclude<FigureConsistencyFinding['rule'], (typeof FIGURE_RULE_IDS)[number]>

/** 编译期证明 {@link FIGURE_RULE_IDS} 覆盖该封闭联合。 */
export const FIGURE_RULES_COMPLETE: MissingFigureRule extends never ? true : never = true

/** 被评的确定性 gate。 */
export type DefectGate = 'spec-check' | 'figure-consistency'

/** 期望与发现的严重级。 */
export type DefectSeverity = 'error' | 'warning'

/** 一条应当被检出的缺陷。 */
export type DefectExpectation = {
  gate: DefectGate
  rule: string
  severity: DefectSeverity
  /** 定位串必须逐字出现在 message；同一 gate/rule 多实例时必填。 */
  locator?: string
}

/** 一条评测语料的输入；字段与两个 handler 读取的 state 键对应。 */
export type DefectInput = {
  specification: string
  claims?: string
  title?: string
  abstract?: string
  tech_domain?: TechDomain
  patent_type?: PatentType
  has_drawings?: boolean
  drawing_count?: number
  abstract_figure_number?: number
  figure_analysis?: FigureAnalysisResult[]
  /** 首版每案至多一张作用域表，两个被评入口共用这一份夹具事实。 */
  figure_numerals?: FigureNumeralEntry
}

/** 一条确定性规则评测语料。 */
export type DefectCase = {
  id: string
  /** IPC 大类字母，只用于描述性分组。 */
  domain: string
  /** 注入缺陷所在章节；干净基线写 baseline。 */
  section: string
  /** 本 case 参与评分的 gate；未声明的 gate 不运行、不计 FP。 */
  gates: DefectGate[]
  input: DefectInput
  expected: DefectExpectation[]
}

/** 单个 gate 在一次执行后的评估状态。 */
export type GateStatus = 'assessed' | 'not_assessed' | 'not_applicable' | 'degraded'

/** 一条实际发现，已补齐 gate 归属。 */
export type ActualFinding = {
  gate: DefectGate
  rule: string
  severity: DefectSeverity
  message: string
}

/** 一个 gate 的实际执行结果。 */
export type GateOutcome = {
  gate: DefectGate
  status: GateStatus
  findings: ActualFinding[]
}

/** 一个 gate 的匹配计数。 */
export type GateResult = {
  gate: DefectGate
  status: GateStatus
  tp: number
  fp: number
  fn: number
  unassessedExpectations: number
}

/** 一条 case 的评分结果。 */
export type CaseResult = {
  id: string
  gateResults: GateResult[]
  tp: number
  fp: number
  fn: number
  unassessedExpectations: number
  errorMisses: number
  downgrades: number
  upgrades: number
  /** 未匹配任何期望项的实际发现。 */
  unmatched: ActualFinding[]
  problems: string[]
}

/** 分 gate 的汇总。 */
export type GateSummary = {
  gate: DefectGate
  cases: number
  tp: number
  fp: number
  fn: number
  unassessedExpectations: number
}

/** 干净基线上的误报，供 known-issue 清单使用。 */
export type KnownIssue = {
  caseId: string
  gate: DefectGate
  rule: string
  severity: DefectSeverity
  message: string
}

/** 整份语料的评分。 */
export type DefectScore = {
  caseCount: number
  cleanCaseCount: number
  expectationCount: number
  tp: number
  fp: number
  fn: number
  unassessedExpectations: number
  unassessedGateCount: number
  errorMisses: number
  downgrades: number
  upgrades: number
  cleanFpTotal: number
  cleanFpAverage: number | null
  recall: number | null
  precision: number | null
  fpShare: number | null
  byGate: GateSummary[]
  cases: CaseResult[]
  knownIssues: KnownIssue[]
  problems: string[]
}

/** 规则允许清单。 */
export type RuleSet = {
  specCheck: readonly string[]
  figureConsistency: readonly string[]
}

const GATES: readonly DefectGate[] = ['spec-check', 'figure-consistency']
const TECH_DOMAINS: readonly TechDomain[] = ['mechanical', 'electrical', 'chemical', 'software', 'general']
const PATENT_TYPES: readonly PatentType[] = ['invention', 'utility_model']
const CASE_KEYS = new Set(['id', 'domain', 'section', 'gates', 'input', 'expected'])
const INPUT_KEYS = new Set([
  'specification',
  'claims',
  'title',
  'abstract',
  'tech_domain',
  'patent_type',
  'has_drawings',
  'drawing_count',
  'abstract_figure_number',
  'figure_analysis',
  'figure_numerals',
])
const EXPECTATION_KEYS = new Set(['gate', 'rule', 'severity', 'locator'])

/** 判断值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 判断值是否为合法 gate。 */
function isGate(value: unknown): value is DefectGate {
  return value === 'spec-check' || value === 'figure-consistency'
}

/** 判断值是否为合法严重级。 */
function isSeverity(value: unknown): value is DefectSeverity {
  return value === 'error' || value === 'warning'
}

/** 判断字符串是否为图片来源的规则号。 */
function isFigureRule(value: string): value is FigureConsistencyFinding['rule'] {
  return (FIGURE_RULE_IDS as readonly string[]).includes(value)
}

/** 把未知值渲染成可读文本，避免对象走默认字符串化。 */
function formatUnknown(value: unknown): string {
  return JSON.stringify(value)
}

/** 读取必填非空字符串。 */
function requiredString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} 的 ${key} 必须是非空字符串`)
  return value
}

/** 读取可选非空字符串。 */
function optionalString(record: Record<string, unknown>, key: string, where: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} 的 ${key} 必须是非空字符串`)
  return value
}

/** 读取可选布尔值。 */
function optionalBoolean(record: Record<string, unknown>, key: string, where: string): boolean | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(`${where} 的 ${key} 必须是布尔值`)
  return value
}

/** 读取可选正整数。 */
function optionalPositiveInteger(record: Record<string, unknown>, key: string, where: string): number | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`${where} 的 ${key} 必须是正整数`)
  }
  return value
}

/** 读取可选非负整数。 */
function optionalNonNegativeInteger(record: Record<string, unknown>, key: string, where: string): number | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where} 的 ${key} 必须是非负整数`)
  }
  return value
}

/** 解析 gate 数组。 */
function readGates(value: unknown, where: string): DefectGate[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} 的 gates 必须是非空数组`)
  const gates: DefectGate[] = []
  for (const item of value) {
    if (!isGate(item)) throw new Error(`${where} 的 gates 含未知值：${String(item)}`)
    if (gates.includes(item)) throw new Error(`${where} 的 gates 重复：${item}`)
    gates.push(item)
  }
  return gates
}

/** 解析附图分析结果。 */
function readFigureAnalysis(value: unknown, where: string): FigureAnalysisResult[] {
  if (!Array.isArray(value)) throw new Error(`${where} 的 figure_analysis 必须是数组`)
  return value.map((item, index) => {
    const itemWhere = `${where} 的 figure_analysis[${index}]`
    if (!isRecord(item)) throw new Error(`${itemWhere} 必须是对象`)
    const usable = item['usable']
    if (typeof usable !== 'boolean') throw new Error(`${itemWhere} 的 usable 必须是布尔值`)
    const figureNumber = optionalPositiveInteger(item, 'figureNumber', itemWhere)
    let components: Array<{ refNumber: string }> | undefined
    if (item['components'] !== undefined) {
      if (!Array.isArray(item['components'])) throw new Error(`${itemWhere} 的 components 必须是数组`)
      components = item['components'].map((component, componentIndex) => {
        if (!isRecord(component)) throw new Error(`${itemWhere} 的 components[${componentIndex}] 必须是对象`)
        return { refNumber: requiredString(component, 'refNumber', `${itemWhere} 的 components[${componentIndex}]`) }
      })
    }
    return {
      usable,
      ...(figureNumber === undefined ? {} : { figureNumber }),
      ...(components === undefined ? {} : { components }),
    }
  })
}

/** 解析一张附图标记表。 */
function readFigureNumerals(value: unknown, where: string): FigureNumeralEntry {
  if (!isRecord(value)) throw new Error(`${where} 的 figure_numerals 必须是对象`)
  const scope = requiredString(value, 'scope', `${where} 的 figure_numerals`)
  const rawNumerals = value['numerals']
  if (!Array.isArray(rawNumerals) || rawNumerals.length === 0) {
    throw new Error(`${where} 的 figure_numerals.numerals 必须是非空数组`)
  }
  const numerals = rawNumerals.map((item, index) => {
    const itemWhere = `${where} 的 figure_numerals.numerals[${index}]`
    if (!isRecord(item)) throw new Error(`${itemWhere} 必须是对象`)
    return {
      componentId: requiredString(item, 'componentId', itemWhere),
      label: requiredString(item, 'label', itemWhere),
      numeral: requiredString(item, 'numeral', itemWhere),
    }
  })
  return { scope, numerals }
}

/** 解析输入对象。 */
function readInput(value: unknown, where: string): DefectInput {
  if (!isRecord(value)) throw new Error(`${where} 的 input 必须是对象`)
  for (const key of Object.keys(value)) {
    if (!INPUT_KEYS.has(key)) throw new Error(`${where} 的 input 含未知字段：${key}`)
  }
  const specification = requiredString(value, 'specification', `${where} 的 input`)
  const claims = optionalString(value, 'claims', `${where} 的 input`)
  const title = optionalString(value, 'title', `${where} 的 input`)
  const abstract = optionalString(value, 'abstract', `${where} 的 input`)
  const techDomain = value['tech_domain']
  if (techDomain !== undefined && !TECH_DOMAINS.includes(techDomain as TechDomain)) {
    throw new Error(`${where} 的 input.tech_domain 未知：${formatUnknown(techDomain)}`)
  }
  const patentType = value['patent_type']
  if (patentType !== undefined && !PATENT_TYPES.includes(patentType as PatentType)) {
    throw new Error(`${where} 的 input.patent_type 未知：${formatUnknown(patentType)}`)
  }
  const hasDrawings = optionalBoolean(value, 'has_drawings', `${where} 的 input`)
  const drawingCount = optionalNonNegativeInteger(value, 'drawing_count', `${where} 的 input`)
  const abstractFigureNumber = optionalPositiveInteger(value, 'abstract_figure_number', `${where} 的 input`)
  const figureAnalysis = value['figure_analysis'] === undefined
    ? undefined
    : readFigureAnalysis(value['figure_analysis'], `${where} 的 input`)
  const figureNumerals = value['figure_numerals'] === undefined
    ? undefined
    : readFigureNumerals(value['figure_numerals'], `${where} 的 input`)
  return {
    specification,
    ...(claims === undefined ? {} : { claims }),
    ...(title === undefined ? {} : { title }),
    ...(abstract === undefined ? {} : { abstract }),
    ...(techDomain === undefined ? {} : { tech_domain: techDomain as TechDomain }),
    ...(patentType === undefined ? {} : { patent_type: patentType as PatentType }),
    ...(hasDrawings === undefined ? {} : { has_drawings: hasDrawings }),
    ...(drawingCount === undefined ? {} : { drawing_count: drawingCount }),
    ...(abstractFigureNumber === undefined ? {} : { abstract_figure_number: abstractFigureNumber }),
    ...(figureAnalysis === undefined ? {} : { figure_analysis: figureAnalysis }),
    ...(figureNumerals === undefined ? {} : { figure_numerals: figureNumerals }),
  }
}

/** 解析期望项数组。 */
function readExpectations(value: unknown, where: string): DefectExpectation[] {
  if (!Array.isArray(value)) throw new Error(`${where} 的 expected 必须是数组`)
  return value.map((item, index) => {
    const itemWhere = `${where} 的 expected[${index}]`
    if (!isRecord(item)) throw new Error(`${itemWhere} 必须是对象`)
    for (const key of Object.keys(item)) {
      if (!EXPECTATION_KEYS.has(key)) throw new Error(`${itemWhere} 含未知字段：${key}`)
    }
    const gate = item['gate']
    if (!isGate(gate)) throw new Error(`${itemWhere} 的 gate 未知：${String(gate)}`)
    const rule = requiredString(item, 'rule', itemWhere)
    const severity = item['severity']
    if (!isSeverity(severity)) throw new Error(`${itemWhere} 的 severity 必须是 error 或 warning`)
    const locator = optionalString(item, 'locator', itemWhere)
    return { gate, rule, severity, ...(locator === undefined ? {} : { locator }) }
  })
}

/** 解析一条语料。 */
function readCase(value: unknown, line: number): DefectCase {
  const where = `subset.jsonl 第 ${line} 行`
  if (!isRecord(value)) throw new Error(`${where} 必须是对象`)
  for (const key of Object.keys(value)) {
    if (!CASE_KEYS.has(key)) throw new Error(`${where} 含未知字段：${key}`)
  }
  return {
    id: requiredString(value, 'id', where),
    domain: requiredString(value, 'domain', where),
    section: requiredString(value, 'section', where),
    gates: readGates(value['gates'], where),
    input: readInput(value['input'], where),
    expected: readExpectations(value['expected'], where),
  }
}

/**
 * 读取 JSONL 语料。
 * @param text - `subset.jsonl` 全文。
 * @returns 按文件顺序排列的语料。
 * @throws 某行不是 JSON 或字段形状不符时抛出。
 */
export function loadCorpus(text: string): DefectCase[] {
  return text.split('\n').flatMap((line, index) => {
    if (line.trim() === '') return []
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      throw new Error(`subset.jsonl 第 ${index + 1} 行不是合法 JSON`)
    }
    return [readCase(parsed, index + 1)]
  })
}

/**
 * 读取规则允许清单。
 * @param text - `rules.json` 全文。
 * @returns 两份规则号数组。
 * @throws JSON 或数组形状不符时抛出。
 */
export function loadRuleSet(text: string): RuleSet {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('rules.json 不是合法 JSON')
  }
  if (!isRecord(parsed)) throw new Error('rules.json 必须是对象')
  const specCheck = parsed['specCheck']
  const figureConsistency = parsed['figureConsistency']
  if (!Array.isArray(specCheck) || !specCheck.every(item => typeof item === 'string' && item.trim() !== '')) {
    throw new Error('rules.json 的 specCheck 必须是非空字符串数组')
  }
  if (!Array.isArray(figureConsistency) || !figureConsistency.every(item => typeof item === 'string' && item.trim() !== '')) {
    throw new Error('rules.json 的 figureConsistency 必须是非空字符串数组')
  }
  return { specCheck, figureConsistency }
}

/**
 * 扫描源码里的 spec 规则字面量（`rule:` 字段与 `violation()` 首参）。
 * @param root - 仓库根目录。
 * @returns 去重并排序的规则号。
 */
export function scanSpecRuleIds(root: string): string[] {
  const dir = join(root, SPEC_RULE_DIR)
  const files = readdirSync(dir)
    .filter(file => file.endsWith('.ts') && (file.startsWith('spec-') || file === 'validate-specification.ts'))
    .sort()
  const rules = new Set<string>()
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8')
    for (const pattern of SPEC_RULE_LITERAL_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const rule = match[1]
        if (rule !== undefined) rules.add(rule)
      }
    }
  }
  return [...rules].sort()
}

/**
 * 校验语料与规则清单。
 * @param cases - 已解析的语料。
 * @param rules - 允许清单。
 * @returns 问题列表；空数组表示通过。
 */
export function validateCorpus(cases: readonly DefectCase[], rules: RuleSet): string[] {
  const problems: string[] = []
  const ids = new Set<string>()
  for (const item of cases) {
    if (ids.has(item.id)) problems.push(`${item.id}: id 重复`)
    ids.add(item.id)
    const allowed = item.gates.includes('spec-check') ? rules.specCheck : []
    const figureAllowed = item.gates.includes('figure-consistency') ? rules.figureConsistency : []
    const plainKeys = new Set<string>()
    for (const expectation of item.expected) {
      if (!item.gates.includes(expectation.gate)) {
        problems.push(`${item.id}: 期望 gate ${expectation.gate} 未在 gates 中声明`)
        continue
      }
      const known = expectation.gate === 'spec-check' ? allowed : figureAllowed
      if (!known.includes(expectation.rule)) {
        problems.push(`${item.id}: 未知 ${expectation.gate} 规则 ${expectation.rule}`)
      }
      if (expectation.locator === undefined) {
        const key = `${expectation.gate}\u0000${expectation.rule}`
        if (plainKeys.has(key)) problems.push(`${item.id}: ${expectation.gate}/${expectation.rule} 有多个无定位期望`)
        plainKeys.add(key)
      }
    }
    if (item.expected.some(expectation => expectation.gate === 'figure-consistency')
      && item.input.figure_numerals === undefined) {
      problems.push(`${item.id}: 附图期望缺少 figure_numerals，figure-consistency 会未评估`)
    }
  }
  return problems
}

/**
 * 校验规则清单与源码字面量、图片来源的封闭联合一致。
 * @param root - 仓库根目录。
 * @param rules - 允许清单。
 * @returns 问题列表；空数组表示通过。
 */
export function validateRuleSet(root: string, rules: RuleSet): string[] {
  const problems: string[] = []
  const scanned = scanSpecRuleIds(root)
  const declaredSpec = [...rules.specCheck].sort()
  const missingSpec = scanned.filter(rule => !declaredSpec.includes(rule))
  const extraSpec = declaredSpec.filter(rule => !scanned.includes(rule))
  if (missingSpec.length > 0) problems.push(`rules.json 缺少 spec 规则：${missingSpec.join('、')}`)
  if (extraSpec.length > 0) problems.push(`rules.json 含源码已不存在的 spec 规则：${extraSpec.join('、')}`)
  const declaredFigure = [...rules.figureConsistency].sort()
  const expectedFigure: readonly string[] = [...FIGURE_RULE_IDS].sort()
  const missingFigure = expectedFigure.filter(rule => !declaredFigure.includes(rule))
  const extraFigure = declaredFigure.filter(rule => !expectedFigure.includes(rule))
  if (missingFigure.length > 0) problems.push(`rules.json 缺少附图规则：${missingFigure.join('、')}`)
  if (extraFigure.length > 0) problems.push(`rules.json 含未知附图规则：${extraFigure.join('、')}`)
  return problems
}

/**
 * 把 handler 输出的发现收宽为 actual findings。
 *
 * 形状漂移直接抛错，避免异常条目被静默丢弃后仍报告 0 FP/FN。
 * @param value - handler 输出的 findings 数组；`undefined` 视为空数组。
 * @param gate - 发现归属的 gate。
 * @param acceptsRule - 规则号白名单判定。
 * @returns 合法的实际发现。
 * @throws findings 不是数组，或条目缺字段、规则号未知、severity 非法时。
 */
export function readFindings(
  value: unknown,
  gate: DefectGate,
  acceptsRule: (rule: string) => boolean,
): ActualFinding[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${gate}: findings 必须是数组`)
  return value.map((item, index) => {
    const where = `${gate} findings[${String(index)}]`
    if (!isRecord(item)) throw new Error(`${where} 必须是对象`)
    const rule = item['rule']
    const severity = item['severity']
    const message = item['message']
    if (typeof rule !== 'string' || !acceptsRule(rule)) {
      throw new Error(`${where} 的 rule 未知：${String(rule)}`)
    }
    if (!isSeverity(severity)) throw new Error(`${where} 的 severity 必须是 error 或 warning`)
    if (typeof message !== 'string') throw new Error(`${where} 的 message 必须是字符串`)
    return { gate, rule, severity, message }
  })
}

/** 把 `SpecCheckHandler` 的违规项收宽为 actual findings。 */
function readSpecFindings(value: unknown): ActualFinding[] {
  return readFindings(value, 'spec-check', () => true)
}

/** 把 `FigureConsistencyHandler` 的发现收宽为 actual findings。 */
function readFigureFindings(value: unknown): ActualFinding[] {
  return readFindings(value, 'figure-consistency', isFigureRule)
}

/** 运行 `SpecCheckHandler`，按 adapter 规则投影 state。 */
async function runSpecCheck(input: DefectInput): Promise<GateOutcome> {
  const state: Record<string, unknown> = { mode: 'spec', specification: input.specification }
  const optional: ReadonlyArray<[string, unknown]> = [
    ['claims', input.claims],
    ['title', input.title],
    ['abstract', input.abstract],
    ['tech_domain', input.tech_domain],
    ['patent_type', input.patent_type],
    ['has_drawings', input.has_drawings],
    ['drawing_count', input.drawing_count],
    ['abstract_figure_number', input.abstract_figure_number],
    ['figure_analysis', input.figure_analysis],
  ]
  for (const [key, value] of optional) {
    if (value !== undefined) state[key] = value
  }
  if (input.figure_numerals !== undefined) {
    state['numeral_table'] = input.figure_numerals.numerals.map(item => ({ numeral: item.numeral }))
  }
  const out = await new SpecCheckHandler().execute({ state })
  const status: GateStatus = typeof out['spec_check_passed'] === 'boolean' ? 'assessed' : 'degraded'
  return { gate: 'spec-check', status, findings: readSpecFindings(out['spec_check_violations']) }
}

/** 把 figure-consistency 的原始状态映射到语料评分口径。 */
function mapFigureStatus(rawStatus: unknown): GateStatus {
  if (rawStatus === 'passed' || rawStatus === 'failed') return 'assessed'
  if (rawStatus === 'not_assessed') return 'not_assessed'
  if (rawStatus === 'not_applicable') return 'not_applicable'
  return 'degraded'
}

/** 运行 `FigureConsistencyHandler`，只投影该 handler 读取的键。 */
async function runFigureConsistency(input: DefectInput): Promise<GateOutcome> {
  const state: Record<string, unknown> = { specification: input.specification }
  if (input.has_drawings !== undefined) state['has_drawings'] = input.has_drawings
  if (input.figure_analysis !== undefined) state['figure_analysis'] = input.figure_analysis
  if (input.drawing_count !== undefined) state['drawing_count'] = input.drawing_count
  const tables = input.figure_numerals === undefined ? [] : [input.figure_numerals]
  const out = await new FigureConsistencyHandler({
    loadTables: () => Promise.resolve({ entries: tables }),
  }).execute({ state })
  const status = mapFigureStatus(out['figure_consistency_status'])
  return { gate: 'figure-consistency', status, findings: readFigureFindings(out['figure_consistency_findings']) }
}

/** 判断期望项是否匹配一条实际发现。 */
function expectationMatches(expectation: DefectExpectation, finding: ActualFinding): boolean {
  return expectation.gate === finding.gate
    && expectation.rule === finding.rule
    && (expectation.locator === undefined || finding.message.includes(expectation.locator))
}

/** 对一个 gate 做一对一匹配。 */
function scoreGate(
  caseId: string,
  gate: DefectGate,
  status: GateStatus,
  expectations: readonly DefectExpectation[],
  findings: readonly ActualFinding[],
  problems: string[],
): GateResult & {
  unmatched: ActualFinding[]
  errorMisses: number
  downgrades: number
  upgrades: number
} {
  if (status !== 'assessed') {
    if (status === 'not_applicable' && expectations.length > 0) {
      problems.push(`${caseId}: ${gate} 为 not_applicable 但存在期望项`)
    }
    return {
      gate,
      status,
      tp: 0,
      fp: 0,
      fn: 0,
      unassessedExpectations: status === 'not_applicable' ? 0 : expectations.length,
      unmatched: [],
      errorMisses: 0,
      downgrades: 0,
      upgrades: 0,
    }
  }
  for (const finding of findings) {
    const claimants = expectations.filter(expectation => expectation.locator !== undefined && expectationMatches(expectation, finding))
    if (claimants.length > 1) {
      problems.push(`${caseId}: ${gate} 的发现「${finding.rule}」可被 ${String(claimants.length)} 条带定位期望争用`)
    }
  }
  const ordered = [
    ...expectations.filter(expectation => expectation.locator !== undefined),
    ...expectations.filter(expectation => expectation.locator === undefined),
  ]
  const used = new Set<number>()
  let tp = 0
  let fn = 0
  let errorMisses = 0
  let downgrades = 0
  let upgrades = 0
  for (const expectation of ordered) {
    const candidates = findings.flatMap((finding, index) => (
      !used.has(index) && expectationMatches(expectation, finding) ? [index] : []
    ))
    if (candidates.length === 0) {
      fn += 1
      if (expectation.severity === 'error') errorMisses += 1
      continue
    }
    if (candidates.length > 1) {
      problems.push(`${caseId}: ${gate}/${expectation.rule} 的期望有 ${String(candidates.length)} 个候选，语料歧义`)
      fn += 1
      if (expectation.severity === 'error') errorMisses += 1
      continue
    }
    const index = candidates[0]
    /* v8 ignore next -- candidates has exactly one element here. */
    if (index === undefined) continue
    used.add(index)
    tp += 1
    const actualSeverity = findings[index]?.severity
    if (expectation.severity === 'error' && actualSeverity === 'warning') downgrades += 1
    if (expectation.severity === 'warning' && actualSeverity === 'error') upgrades += 1
  }
  const unmatched = findings.filter((_, index) => !used.has(index))
  return {
    gate,
    status,
    tp,
    fp: unmatched.length,
    fn,
    unassessedExpectations: 0,
    unmatched,
    errorMisses,
    downgrades,
    upgrades,
  }
}

/**
 * 对一条 case 的实际结果做匹配。
 * @param item - 语料。
 * @param outcomes - 每个声明 gate 的执行结果。
 * @returns case 计数与问题列表。
 */
export function scoreCase(item: DefectCase, outcomes: readonly GateOutcome[]): CaseResult {
  const problems: string[] = []
  const byGate = new Map<DefectGate, GateOutcome>()
  for (const outcome of outcomes) {
    if (byGate.has(outcome.gate)) problems.push(`${item.id}: gate ${outcome.gate} 有多个执行结果`)
    byGate.set(outcome.gate, outcome)
    if (!item.gates.includes(outcome.gate)) problems.push(`${item.id}: 执行了未声明的 gate ${outcome.gate}`)
  }
  const gateResults: GateResult[] = []
  const unmatched: ActualFinding[] = []
  let tp = 0
  let fp = 0
  let fn = 0
  let unassessedExpectations = 0
  let errorMisses = 0
  let downgrades = 0
  let upgrades = 0
  for (const gate of item.gates) {
    const outcome = byGate.get(gate)
    if (outcome === undefined) {
      problems.push(`${item.id}: gate ${gate} 没有执行结果`)
      continue
    }
    if (outcome.status !== 'assessed' && outcome.findings.length > 0) {
      problems.push(`${item.id}: ${gate} 状态为 ${outcome.status} 却产出 findings`)
    }
    if (outcome.findings.some(finding => finding.gate !== gate)) {
      problems.push(`${item.id}: ${gate} 的结果含其他 gate 的 findings`)
    }
    const expectations = item.expected.filter(expectation => expectation.gate === gate)
    const scored = scoreGate(item.id, gate, outcome.status, expectations, outcome.findings, problems)
    gateResults.push({
      gate: scored.gate,
      status: scored.status,
      tp: scored.tp,
      fp: scored.fp,
      fn: scored.fn,
      unassessedExpectations: scored.unassessedExpectations,
    })
    tp += scored.tp
    fp += scored.fp
    fn += scored.fn
    unassessedExpectations += scored.unassessedExpectations
    errorMisses += scored.errorMisses
    downgrades += scored.downgrades
    upgrades += scored.upgrades
    unmatched.push(...scored.unmatched)
  }
  for (const expectation of item.expected) {
    if (!item.gates.includes(expectation.gate)) {
      problems.push(`${item.id}: 期望 gate ${expectation.gate} 未执行`)
    }
  }
  return {
    id: item.id,
    gateResults,
    tp,
    fp,
    fn,
    unassessedExpectations,
    errorMisses,
    downgrades,
    upgrades,
    unmatched,
    problems,
  }
}

/** 计算比率；分母为零返回 null。 */
function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator
}

/**
 * 汇总整份语料的评分。
 * @param cases - 语料。
 * @param results - 与 `cases` 同序的评分结果。
 * @returns 汇总评分与问题列表。
 */
export function scoreCorpus(cases: readonly DefectCase[], results: readonly CaseResult[]): DefectScore {
  const problems: string[] = []
  if (cases.length !== results.length) problems.push(`语料 ${cases.length} 条与结果 ${results.length} 条数量不一致`)
  for (const result of results) problems.push(...result.problems)
  const tp = results.reduce((sum, result) => sum + result.tp, 0)
  const fp = results.reduce((sum, result) => sum + result.fp, 0)
  const fn = results.reduce((sum, result) => sum + result.fn, 0)
  const unassessedExpectations = results.reduce((sum, result) => sum + result.unassessedExpectations, 0)
  const errorMisses = results.reduce((sum, result) => sum + result.errorMisses, 0)
  const downgrades = results.reduce((sum, result) => sum + result.downgrades, 0)
  const upgrades = results.reduce((sum, result) => sum + result.upgrades, 0)
  const cleanPairs = cases.flatMap((item, index) => item.expected.length === 0 ? [{ item, result: results[index] }] : [])
  const cleanFpTotal = cleanPairs.reduce((sum, pair) => sum + (pair.result?.fp ?? 0), 0)
  const knownIssues: KnownIssue[] = cleanPairs.flatMap(pair => (pair.result?.unmatched ?? []).map(finding => ({
    caseId: pair.item.id,
    ...finding,
  })))
  const byGate: GateSummary[] = GATES.map((gate) => {
    const gateResults = results.flatMap(result => result.gateResults).filter(result => result.gate === gate)
    return {
      gate,
      cases: cases.filter(item => item.gates.includes(gate)).length,
      tp: gateResults.reduce((sum, result) => sum + result.tp, 0),
      fp: gateResults.reduce((sum, result) => sum + result.fp, 0),
      fn: gateResults.reduce((sum, result) => sum + result.fn, 0),
      unassessedExpectations: gateResults.reduce((sum, result) => sum + result.unassessedExpectations, 0),
    }
  })
  return {
    caseCount: cases.length,
    cleanCaseCount: cleanPairs.length,
    expectationCount: cases.reduce((sum, item) => sum + item.expected.length, 0),
    tp,
    fp,
    fn,
    unassessedExpectations,
    unassessedGateCount: results.reduce((sum, result) => sum
      + result.gateResults.filter(gate => gate.status === 'not_assessed' || gate.status === 'degraded').length, 0),
    errorMisses,
    downgrades,
    upgrades,
    cleanFpTotal,
    cleanFpAverage: cleanPairs.length === 0 ? null : cleanFpTotal / cleanPairs.length,
    recall: rate(tp, tp + fn),
    precision: rate(tp, tp + fp),
    fpShare: rate(fp, tp + fp),
    byGate,
    cases: [...results],
    knownIssues,
    problems,
  }
}

/**
 * 对整份语料跑两个 handler 并评分。
 * @param cases - 已校验的语料。
 * @returns 与 `cases` 同序的评分结果。
 */
export async function evaluateCorpus(cases: readonly DefectCase[]): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  for (const item of cases) {
    const outcomes: GateOutcome[] = []
    for (const gate of item.gates) {
      outcomes.push(gate === 'spec-check' ? await runSpecCheck(item.input) : await runFigureConsistency(item.input))
    }
    results.push(scoreCase(item, outcomes))
  }
  return results
}

/** 渲染比率文本；null 明确写成 null。 */
function formatRate(value: number | null): string {
  return value === null ? 'null（分母为 0）' : `${(value * 100).toFixed(1)}%`
}

/** 渲染平均数文本。 */
function formatAverage(value: number | null): string {
  return value === null ? 'null（无干净基线）' : value.toFixed(2)
}

/**
 * 渲染 Markdown 报告。
 * @param score - 汇总评分。
 * @returns 以单个换行结尾的 Markdown。
 */
export function renderDefectReport(score: DefectScore): string {
  const lines = [
    '# 确定性规则回归评测',
    '',
    `语料 \`${CORPUS_PATH}\`：${String(score.caseCount)} 个 case（${String(score.cleanCaseCount)} 个干净基线），${String(score.expectationCount)} 条期望；评测 \`spec-check\`（mode=spec）与 \`figure-consistency\`。本报告只描述本语料上的观察值，不推断生产准确率，也不给出收紧或放宽阈值的建议；期望项按当前规则的实际输出人工固化，100% 只表示与当前规则回归一致，不表示规则正确或覆盖面充分。后续动作限定为修复规则、补充语料、继续观察。`,
    '',
    '## 观察值',
    '',
    '| 指标 | 值 |',
    '| --- | --- |',
    `| TP | ${String(score.tp)} |`,
    `| FP | ${String(score.fp)} |`,
    `| FN | ${String(score.fn)} |`,
    `| 未评估期望数 | ${String(score.unassessedExpectations)} |`,
    `| 未评估 gate 数 | ${String(score.unassessedGateCount)} |`,
    `| error 级未检出数 | ${String(score.errorMisses)} |`,
    `| 降级（期望 error、实得 warning） | ${String(score.downgrades)} |`,
    `| 升级（期望 warning、实得 error） | ${String(score.upgrades)} |`,
    `| 召回 | ${formatRate(score.recall)} |`,
    `| 精确率 | ${formatRate(score.precision)} |`,
    `| 误报发现占比 | ${formatRate(score.fpShare)} |`,
    `| 干净稿误报总数 | ${String(score.cleanFpTotal)} |`,
    `| 每份干净稿平均误报数 | ${formatAverage(score.cleanFpAverage)} |`,
    '',
    '## 分 gate',
    '',
    '| gate | case 数 | TP | FP | FN | 未评估期望 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...score.byGate.map(gate => `| ${gate.gate} | ${String(gate.cases)} | ${String(gate.tp)} | ${String(gate.fp)} | ${String(gate.fn)} | ${String(gate.unassessedExpectations)} |`),
    '',
    '## 逐案',
    '',
    '| case | gate 状态 | TP | FP | FN | 未评估期望 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...score.cases.map((result) => {
      const statuses = result.gateResults.map(gate => `${gate.gate}:${gate.status}`).join('；')
      return `| ${result.id} | ${statuses} | ${String(result.tp)} | ${String(result.fp)} | ${String(result.fn)} | ${String(result.unassessedExpectations)} |`
    }),
    '',
    '## Known issues',
    '',
    ...(score.knownIssues.length === 0
      ? ['无。干净基线没有产生未登记发现。']
      : score.knownIssues.map(issue => `- ${issue.caseId} / ${issue.gate} / ${issue.rule}（${issue.severity}）：${issue.message}`)),
    '',
    '## 口径',
    '',
    'TP 是匹配成功的期望项；FP 是未匹配任何期望项的实际发现；FN 是未匹配实际发现的期望项。未评估 gate 上的期望单列为“未评估期望”，不进入召回分母；`not_applicable` gate 上出现期望按语料错误处理。期望 error、实得 warning 记“降级”，仍算 TP，但另计入该列；期望 warning、实得 error 记“升级”。召回、精确率与误报发现占比的分母为零时报告 `null`，不写作 0 或 100%。',
    '',
    `分母：召回 = TP + FN = ${String(score.tp + score.fn)}；精确率与误报发现占比 = TP + FP = ${String(score.tp + score.fp)}。`,
    '',
    `规则允许清单为 \`${RULES_PATH}\`；\`--check\` 会重新扫描源码的 \`rule: '...'\` 字面量，清单漂移或期望引用未知规则都会在评分前失败。`,
    '',
  ]
  return `${lines.join('\n').trimEnd()}\n`
}

/**
 * 渲染机器可读报告。
 * @param score - 汇总评分。
 * @returns 以单个换行结尾的 JSON。
 */
export function renderDefectJson(score: DefectScore): string {
  const payload = {
    corpus: CORPUS_PATH,
    ruleSet: RULES_PATH,
    metrics: {
      caseCount: score.caseCount,
      cleanCaseCount: score.cleanCaseCount,
      expectationCount: score.expectationCount,
      tp: score.tp,
      fp: score.fp,
      fn: score.fn,
      unassessedExpectations: score.unassessedExpectations,
      unassessedGateCount: score.unassessedGateCount,
      errorMisses: score.errorMisses,
      downgrades: score.downgrades,
      upgrades: score.upgrades,
      cleanFpTotal: score.cleanFpTotal,
      cleanFpAverage: score.cleanFpAverage,
      recall: score.recall,
      precision: score.precision,
      fpShare: score.fpShare,
    },
    gates: score.byGate,
    cases: score.cases.map(result => ({
      id: result.id,
      gates: result.gateResults,
      tp: result.tp,
      fp: result.fp,
      fn: result.fn,
      unassessedExpectations: result.unassessedExpectations,
      errorMisses: result.errorMisses,
      downgrades: result.downgrades,
      upgrades: result.upgrades,
      unmatched: result.unmatched,
    })),
    knownIssues: score.knownIssues,
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/** 读取已存在的报告；不存在时返回 undefined。 */
function readReport(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/**
 * 运行评测并打印报告。`--check` 比较已提交报告，`--write` 替换报告。
 */
async function main(): Promise<void> {
  const root = join(import.meta.dirname, '..')
  const args = process.argv.slice(2)
  const cases = loadCorpus(readFileSync(join(root, CORPUS_PATH), 'utf8'))
  const rules = loadRuleSet(readFileSync(join(root, RULES_PATH), 'utf8'))
  const problems = [...validateCorpus(cases, rules), ...validateRuleSet(root, rules)]
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exitCode = 1
    return
  }
  const score = scoreCorpus(cases, await evaluateCorpus(cases))
  if (score.problems.length > 0) {
    for (const problem of score.problems) console.error(problem)
    process.exitCode = 1
    return
  }
  const markdown = renderDefectReport(score)
  const json = renderDefectJson(score)
  if (args.includes('--check')) {
    const problemsFromFiles: string[] = []
    for (const [path, expected] of [[REPORT_MD_PATH, markdown], [REPORT_JSON_PATH, json]] as const) {
      const existing = readReport(join(root, path))
      if (existing === undefined) problemsFromFiles.push(`${path} 不存在`)
      else if (existing !== expected) problemsFromFiles.push(`${path} 与复跑结果不一致`)
    }
    if (problemsFromFiles.length > 0) {
      for (const problem of problemsFromFiles) console.error(problem)
      process.exitCode = 1
      return
    }
  }
  if (args.includes('--write')) {
    writeFileSync(join(root, REPORT_MD_PATH), markdown)
    writeFileSync(join(root, REPORT_JSON_PATH), json)
  }
  console.log(markdown)
}

if (process.argv[1]?.endsWith('patent-defect-eval.ts')) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
