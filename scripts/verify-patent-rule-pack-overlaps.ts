/**
 * 规则包跨层重复一致性门禁。
 *
 * base 层与 patent 层各为不同入口提供完整规则集：`base/compliance.yaml` 的三条通用合规
 * 规则在 `patent/compliance.yaml` 有一份副本，`BASE-CITE-001` 与 `PAT-CITE-001` 是同一
 * 法条引用核验的两套 id。副本可以存在，但载荷必须保持一致——只改一边会让同一核验在不同
 * scope 下给出不同判据。
 *
 * 用法：`pnpm exec tsx scripts/verify-patent-rule-pack-overlaps.ts`
 */

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { load as loadYaml } from 'js-yaml'

const ROOT = join(import.meta.dirname, '..')
const BASE_DIR = 'packages/patent/patent-rule/assets/rules/base'
const PATENT_DIR = 'packages/patent/patent-rule/assets/rules/patent'

/** 同一核验在两层使用的两套 id：base 层 id → patent 层 id。 */
export const RENAMED_COUNTERPARTS: ReadonlyArray<readonly [string, string]> = [
  ['BASE-CITE-001', 'PAT-CITE-001'],
]

/** 一条规则的字段集合；值由 YAML 解析而来。 */
export type RuleRecord = Record<string, unknown>

/** 比较副本时忽略的字段：id 与只服务加载器、文档的标注。 */
const IDENTITY_FIELDS = new Set(['id', 'name', 'domain', 'description'])

/**
 * 稳定序列化：对象键排序后输出 JSON，使字段顺序不影响比较。
 * @param value - 任意 JSON 值。
 * @returns 规范化的 JSON 文本。
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  }
  return value === undefined ? 'undefined' : JSON.stringify(value)
}

/**
 * 去掉身份字段后的规则载荷。
 * @param rule - 规则对象。
 * @returns 只含判定字段的对象。
 */
function payload(rule: RuleRecord): RuleRecord {
  return Object.fromEntries(Object.entries(rule).filter(([key]) => !IDENTITY_FIELDS.has(key)))
}

/**
 * 比较两层的重复规则。
 * @param baseCompliance - base 层 compliance 规则（YAML key → 规则）。
 * @param patentCompliance - patent 层 compliance 规则（YAML key → 规则）。
 * @param baseCitation - base 层 citation 规则（YAML key → 规则）。
 * @returns 不一致项；空数组表示副本一致或不存在。
 */
export function compareOverlaps(
  baseCompliance: Readonly<Record<string, RuleRecord>>,
  patentCompliance: Readonly<Record<string, RuleRecord>>,
  baseCitation: Readonly<Record<string, RuleRecord>>,
): string[] {
  const problems: string[] = []
  for (const [key, rule] of Object.entries(baseCompliance)) {
    const copy = patentCompliance[key]
    if (copy === undefined) continue
    if (canonical(rule) !== canonical(copy)) {
      const id = typeof rule['id'] === 'string' ? rule['id'] : key
      problems.push(`规则 ${id} 在 base 与 patent 两层的副本不一致：同步两份资产或删除一层副本`)
    }
  }
  for (const [baseId, patentId] of RENAMED_COUNTERPARTS) {
    const left = Object.values(baseCitation).find(rule => rule['id'] === baseId)
    const right = Object.values(patentCompliance).find(rule => rule['id'] === patentId)
    if (left === undefined || right === undefined) {
      problems.push(`同一核验的两套 id 缺一侧：${baseId} / ${patentId}`)
      continue
    }
    if (canonical(payload(left)) !== canonical(payload(right))) {
      problems.push(`${baseId} 与 ${patentId} 是同一核验的两套 id，除身份字段外的载荷必须一致`)
    }
  }
  return problems
}

/**
 * 读取资产文件的规则映射。
 * @param root - 仓库根目录。
 * @param dir - 规则包目录（仓库相对）。
 * @param file - 规则文件名。
 * @returns YAML key → 规则对象。
 */
function loadRules(root: string, dir: string, file: string): Record<string, RuleRecord> {
  const parsed = loadYaml(readFileSync(join(root, dir, file), 'utf8')) as { rules?: Record<string, RuleRecord> }
  return parsed.rules ?? {}
}

/**
 * 校验随包资产的跨层重复规则。
 * @param repositoryRoot - 仓库根目录；缺省为本仓库。
 * @returns 不一致项；空数组表示通过。
 */
export function rulePackOverlapProblems(repositoryRoot: string = ROOT): string[] {
  return compareOverlaps(
    loadRules(repositoryRoot, BASE_DIR, 'compliance.yaml'),
    loadRules(repositoryRoot, PATENT_DIR, 'compliance.yaml'),
    loadRules(repositoryRoot, BASE_DIR, 'citation.yaml'),
  )
}

/**
 * Run the gate: report every inconsistency and set a non-zero exit code.
 * @param repositoryRoot - repository root to read the rule packs from.
 */
export function main(repositoryRoot: string = ROOT): void {
  const problems = rulePackOverlapProblems(repositoryRoot)
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exitCode = 1
    return
  }
  console.log('verify-patent-rule-pack-overlaps: base 与 patent 的重复规则载荷一致')
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main()
