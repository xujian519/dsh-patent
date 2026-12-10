import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import {
  CORPUS_PATH,
  FIGURE_RULE_IDS,
  FIGURE_RULES_COMPLETE,
  REPORT_JSON_PATH,
  REPORT_MD_PATH,
  RULES_PATH,
  evaluateCorpus,
  loadCorpus,
  loadRuleSet,
  readFindings,
  renderDefectJson,
  renderDefectReport,
  scanSpecRuleIds,
  scoreCase,
  scoreCorpus,
  validateCorpus,
  validateRuleSet,
  type ActualFinding,
  type DefectCase,
  type DefectExpectation,
  type DefectScore,
  type GateOutcome,
} from './patent-defect-eval.ts'

const ROOT = join(import.meta.dirname, '..')
const cases = loadCorpus(readFileSync(join(ROOT, CORPUS_PATH), 'utf8'))
const rules = loadRuleSet(readFileSync(join(ROOT, RULES_PATH), 'utf8'))

let score: DefectScore

beforeAll(async () => {
  score = scoreCorpus(cases, await evaluateCorpus(cases))
})

/** 构造一条最小 case，供评分纯函数用例覆写。 */
function makeCase(overrides: Partial<DefectCase> = {}): DefectCase {
  return {
    id: 'synthetic',
    domain: 'F',
    section: 'synthetic',
    gates: ['spec-check'],
    input: { specification: '## 技术领域\n本发明涉及一种装置。' },
    expected: [],
    ...overrides,
  }
}

/** 构造一条实际发现。 */
function finding(rule: string, severity: 'error' | 'warning', message: string): ActualFinding {
  return { gate: 'spec-check', rule, severity, message }
}

describe('patent-defect-eval corpus', () => {
  it('loads a self-consistent corpus, rule set and source scan', () => {
    expect(cases).toHaveLength(36)
    expect(cases.reduce((total, item) => total + item.expected.length, 0)).toBe(30)
    expect(validateCorpus(cases, rules)).toEqual([])
    expect(validateRuleSet(ROOT, rules)).toEqual([])
    expect(scanSpecRuleIds(ROOT)).toEqual(rules.specCheck)
    expect(rules.figureConsistency).toEqual([...FIGURE_RULE_IDS].sort())
    expect(FIGURE_RULES_COMPLETE).toBe(true)
  })

  it('reports missing and extra rule IDs in both allowlists', () => {
    const missingSpec = validateRuleSet(ROOT, {
      specCheck: [],
      figureConsistency: [...FIGURE_RULE_IDS],
    })
    expect(missingSpec.join('\n')).toContain('缺少 spec 规则')
    const extraSpec = validateRuleSet(ROOT, {
      specCheck: [...rules.specCheck, 'not_a_rule'],
      figureConsistency: [...FIGURE_RULE_IDS],
    })
    expect(extraSpec.join('\n')).toContain('源码已不存在的 spec 规则')
    const missingFigure = validateRuleSet(ROOT, {
      specCheck: [...rules.specCheck],
      figureConsistency: [],
    })
    expect(missingFigure.join('\n')).toContain('缺少附图规则')
    const extraFigure = validateRuleSet(ROOT, {
      specCheck: [...rules.specCheck],
      figureConsistency: [...FIGURE_RULE_IDS, 'not-a-figure-rule'],
    })
    expect(extraFigure.join('\n')).toContain('未知附图规则')
  })

  it('rejects a malformed finding instead of dropping it', () => {
    expect(() => readFindings([{ rule: 'clarity', severity: 'info', message: 'x' }], 'spec-check', () => true))
      .toThrow('severity')
    expect(() => readFindings([{ rule: 'unknown', severity: 'error', message: 'x' }], 'figure-consistency', () => false))
      .toThrow('rule 未知')
    expect(() => readFindings('not-an-array', 'spec-check', () => true)).toThrow('必须是数组')
    expect(readFindings(undefined, 'spec-check', () => true)).toEqual([])
  })

  it('scores the curated corpus without misses or false positives', () => {
    expect(score.problems).toEqual([])
    expect(score.tp).toBe(30)
    expect(score.fp).toBe(0)
    expect(score.fn).toBe(0)
    expect(score.unassessedExpectations).toBe(0)
    expect(score.unassessedGateCount).toBe(0)
    expect(score.recall).toBe(1)
    expect(score.precision).toBe(1)
    expect(score.cleanFpTotal).toBe(0)
    expect(score.knownIssues).toEqual([])
  })

  it('keeps a titled figure case assessed by dropping title from the figure projection', () => {
    const result = score.cases.find(item => item.id === 'def-fig-009')
    expect(result?.gateResults).toEqual([
      {
        gate: 'figure-consistency',
        status: 'assessed',
        tp: 1,
        fp: 0,
        fn: 0,
        unassessedExpectations: 0,
      },
    ])
  })

  it('rejects an expectation with an unknown rule before scoring', () => {
    const invalid = makeCase({
      expected: [{ gate: 'spec-check', rule: 'not_a_rule', severity: 'error' }],
    })
    expect(validateCorpus([invalid], rules).join('\n')).toContain('not_a_rule')
  })

  it('rejects duplicate no-locator expectations for one gate/rule key', () => {
    const expectation: DefectExpectation = { gate: 'spec-check', rule: 'clarity', severity: 'warning' }
    const invalid = makeCase({ expected: [expectation, expectation] })
    expect(validateCorpus([invalid], rules).join('\n')).toContain('多个无定位期望')
  })

  it('rejects a figure expectation without a figure numeral table', () => {
    const invalid = makeCase({
      gates: ['figure-consistency'],
      expected: [{ gate: 'figure-consistency', rule: 'numeral-unregistered', severity: 'error' }],
    })
    expect(validateCorpus([invalid], rules).join('\n')).toContain('缺少 figure_numerals')
  })

  it('rejects an unknown input field at the file boundary', () => {
    expect(() => loadCorpus('{"id":"x","domain":"F","section":"synthetic","gates":["spec-check"],"input":{"specification":"x","typo":1},"expected":[]}'))
      .toThrow('未知字段')
  })
})

describe('patent-defect-eval scoring', () => {
  it('counts a severity downgrade without turning it into an error-level miss', () => {
    const item = makeCase({
      expected: [{ gate: 'spec-check', rule: 'clarity', severity: 'error' }],
    })
    const outcome: GateOutcome = {
      gate: 'spec-check',
      status: 'assessed',
      findings: [finding('clarity', 'warning', '说明书包含模糊表述：约 10')],
    }
    const result = scoreCase(item, [outcome])
    expect(result).toMatchObject({
      tp: 1,
      fn: 0,
      downgrades: 1,
      errorMisses: 0,
      problems: [],
    })
  })

  it('counts a severity upgrade', () => {
    const item = makeCase({
      expected: [{ gate: 'spec-check', rule: 'clarity', severity: 'warning' }],
    })
    const outcome: GateOutcome = {
      gate: 'spec-check',
      status: 'assessed',
      findings: [finding('clarity', 'error', '说明书包含模糊表述：约 10')],
    }
    const result = scoreCase(item, [outcome])
    expect(result).toMatchObject({ tp: 1, upgrades: 1, problems: [] })
  })

  it('counts an unmatched error expectation as FN and an error-level miss', () => {
    const item = makeCase({
      expected: [{ gate: 'spec-check', rule: 'clarity', severity: 'error' }],
    })
    const outcome: GateOutcome = { gate: 'spec-check', status: 'assessed', findings: [] }
    const result = scoreCase(item, [outcome])
    expect(result).toMatchObject({ tp: 0, fn: 1, errorMisses: 1, problems: [] })
  })

  it('excludes expectations on an unassessed gate from the recall denominator', () => {
    const item = makeCase({
      gates: ['figure-consistency'],
      expected: [{ gate: 'figure-consistency', rule: 'numeral-unregistered', severity: 'error' }],
    })
    const outcome: GateOutcome = { gate: 'figure-consistency', status: 'not_assessed', findings: [] }
    const result = scoreCase(item, [outcome])
    expect(result).toMatchObject({ tp: 0, fn: 0, unassessedExpectations: 1, problems: [] })
  })

  it('rejects expectations on a not_applicable gate', () => {
    const item = makeCase({
      gates: ['figure-consistency'],
      expected: [{ gate: 'figure-consistency', rule: 'numeral-unregistered', severity: 'error' }],
    })
    const outcome: GateOutcome = { gate: 'figure-consistency', status: 'not_applicable', findings: [] }
    expect(scoreCase(item, [outcome]).problems.join('\n')).toContain('not_applicable')
  })

  it('rejects a finding with more than one candidate expectation', () => {
    const item = makeCase({
      expected: [{ gate: 'spec-check', rule: 'clarity', severity: 'warning' }],
    })
    const outcome: GateOutcome = {
      gate: 'spec-check',
      status: 'assessed',
      findings: [finding('clarity', 'warning', '约 10'), finding('clarity', 'warning', '约 20')],
    }
    expect(scoreCase(item, [outcome]).problems.join('\n')).toContain('个候选')
  })

  it('rejects two locator expectations that claim one finding', () => {
    const item = makeCase({
      expected: [
        { gate: 'spec-check', rule: 'clarity', severity: 'warning', locator: '约' },
        { gate: 'spec-check', rule: 'clarity', severity: 'warning', locator: '10' },
      ],
    })
    const outcome: GateOutcome = {
      gate: 'spec-check',
      status: 'assessed',
      findings: [finding('clarity', 'warning', '说明书包含模糊表述：约 10')],
    }
    expect(scoreCase(item, [outcome]).problems.join('\n')).toContain('争用')
  })

  it('counts every finding on a clean case as a false positive', () => {
    const item = makeCase()
    const outcome: GateOutcome = {
      gate: 'spec-check',
      status: 'assessed',
      findings: [finding('clarity', 'warning', '约 10')],
    }
    const result = scoreCase(item, [outcome])
    expect(result.fp).toBe(1)
    expect(result.unmatched).toHaveLength(1)
  })

  it('reports null rates when denominators are zero', () => {
    const empty = scoreCorpus([], [])
    expect(empty.recall).toBeNull()
    expect(empty.precision).toBeNull()
    expect(empty.fpShare).toBeNull()
    expect(empty.cleanFpAverage).toBeNull()
  })

  it('renders byte-stable Markdown and JSON reports', () => {
    const markdown = renderDefectReport(score)
    expect(renderDefectReport(score)).toBe(markdown)
    const json = renderDefectJson(score)
    expect(renderDefectJson(score)).toBe(json)
    expect(json).toContain('"metrics"')
    expect(markdown).toContain('## Known issues')
  })

  it('matches the committed reports byte-for-byte', () => {
    expect(readFileSync(join(ROOT, REPORT_MD_PATH), 'utf8')).toBe(renderDefectReport(score))
    expect(readFileSync(join(ROOT, REPORT_JSON_PATH), 'utf8')).toBe(renderDefectJson(score))
  })
})
