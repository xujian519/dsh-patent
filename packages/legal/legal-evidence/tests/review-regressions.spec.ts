import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, LegalEvidenceRuleAssetError } from '../src/index.ts'
import { LegalEvidenceEngine } from '../src/engine.ts'
import { documentaryEvaluator } from '../src/evaluators/documentary.ts'
import { electronicEvaluator } from '../src/evaluators/electronic.ts'
import { expertOpinionEvaluator } from '../src/evaluators/expert-opinion.ts'
import { inspectionRecordEvaluator, partyStatementEvaluator, physicalEvaluator } from '../src/evaluators/other-types.ts'
import { witnessTestimonyEvaluator } from '../src/evaluators/witness-testimony.ts'
import { parseLegalRuleSet } from '../src/rule-set.ts'
import type { LegalEvidenceInput } from '../src/types.ts'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-legal-evidence-regress-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const input = (overrides: Partial<LegalEvidenceInput> = {}): LegalEvidenceInput => ({
  evidenceId: 'regression',
  evidenceType: 'documentary',
  ...overrides,
})

async function hostWith(config: { rulesDir?: string }): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  apply(ctx, config)
  return ctx
}

describe('F-LEG-016 original absence reasons stay consistent across score and finding', () => {
  it('reports an explained documentary or physical absence without claiming no reason was given', () => {
    for (const [evaluator, ruleId, subject, reason] of [
      [documentaryEvaluator, 'LEGAL-EVI-001', '原件', '原件在对方处'],
      [physicalEvaluator, 'LEGAL-EVI-013', '原物', '原物随卷移交'],
    ] as const) {
      const state = input({ hasOriginal: false, originalAbsenceReason: reason })
      const finding = evaluator.checkFindings(state).find(item => item.ruleId === ruleId)
      expect(finding).toMatchObject({ passed: true, severity: 'info' })
      expect(finding?.reason).toContain(reason)
      expect(finding?.reason).not.toContain('未说明原因')
      expect(evaluator.evaluateAuthenticity(state).reasoning).toContain(`未提供${subject}但有合理说明`)
    }
  })

  it('keeps omitted, unexplained, and provided originals in distinct finding states', () => {
    for (const [evaluator, ruleId, subject] of [
      [documentaryEvaluator, 'LEGAL-EVI-001', '原件'],
      [physicalEvaluator, 'LEGAL-EVI-013', '原物'],
    ] as const) {
      const omitted = evaluator.checkFindings(input()).find(item => item.ruleId === ruleId)
      expect(omitted).toMatchObject({ passed: false, notAssessed: true })
      expect(omitted?.reason).toContain('未核实')
      const unexplained = evaluator.checkFindings(input({ hasOriginal: false })).find(item => item.ruleId === ruleId)
      expect(unexplained).toMatchObject({ passed: false })
      expect(unexplained?.notAssessed).toBeUndefined()
      expect(unexplained?.reason).toContain(`未提供${subject}且未说明原因`)
      const provided = evaluator.checkFindings(input({ hasOriginal: true })).find(item => item.ruleId === ruleId)
      expect(provided).toMatchObject({ passed: true, severity: 'info' })
    }
  })
})

describe('F-LEG-017 and F-LEG-053 weight validation', () => {
  it.each([
    ['negative', 'weights:\n  relevance: -1\n  legality: 0.5\n  authenticity: 0.5\nrules: []\n'],
    ['nan', 'weights:\n  relevance: .nan\n  legality: 0.5\n  authenticity: 0.5\nrules: []\n'],
    ['infinity', 'weights:\n  relevance: .inf\n  legality: 0.5\n  authenticity: 0.5\nrules: []\n'],
    ['negative infinity', 'weights:\n  relevance: -.inf\n  legality: 0.5\n  authenticity: 0.5\nrules: []\n'],
    ['string', 'weights:\n  relevance: "0.35"\n  legality: 0.3\n  authenticity: 0.35\nrules: []\n'],
  ] as const)('rejects %s weight with warning and finite output', (_name, yaml) => {
    const parsed = parseLegalRuleSet(yaml, 'weights.yaml')
    expect(parsed.ruleSet).not.toBeNull()
    expect(parsed.warnings.some(warning => warning.includes('relevance'))).toBe(true)
    const engine = new LegalEvidenceEngine(yaml, 'weights.yaml')
    const assessment = engine.assess(input({ factToProve: '事实', content: '内容', source: '来源', collectionLegal: true, formLegal: true }))
    for (const value of Object.values(assessment.score)) expect(Number.isFinite(value)).toBe(true)
    expect(assessment.score.overall).toBeGreaterThanOrEqual(0)
    expect(assessment.score.overall).toBeLessThanOrEqual(1)
  })

  it('normalizes positive totals that differ from one and warns once', () => {
    const parsed = parseLegalRuleSet('weights:\n  relevance: 1\n  legality: 1\n  authenticity: 1\nrules: []\n', 'sum.yaml')
    expect(parsed.ruleSet?.weights.relevance).toBeCloseTo(1 / 3)
    expect(parsed.ruleSet?.weights.legality).toBeCloseTo(1 / 3)
    expect(parsed.ruleSet?.weights.authenticity).toBeCloseTo(1 / 3)
    expect(parsed.warnings.filter(warning => warning.includes('归一化'))).toHaveLength(1)
    expect(parsed.warnings.join('\n')).not.toContain('总和必须大于 0')
  })

  it('falls back to defaults when all weights are zero', () => {
    const parsed = parseLegalRuleSet('weights:\n  relevance: 0\n  legality: 0\n  authenticity: 0\nrules: []\n', 'zero.yaml')
    expect(parsed.ruleSet?.weights).toEqual({ relevance: 0.35, legality: 0.3, authenticity: 0.35 })
    expect(parsed.warnings.some(warning => warning.includes('总和必须大于 0'))).toBe(true)
  })

  it.each([
    ['number', 'weights: 42\nrules: []\n'],
    ['array', 'weights: [0.5, 0.3, 0.2]\nrules: []\n'],
    ['string', 'weights: bad\nrules: []\n'],
    ['boolean', 'weights: true\nrules: []\n'],
    ['null', 'weights: null\nrules: []\n'],
  ] as const)('reports a %s weights container and keeps default weights', (_name, yaml) => {
    const parsed = parseLegalRuleSet(yaml, 'container.yaml')
    expect(parsed.ruleSet?.weights).toEqual({ relevance: 0.35, legality: 0.3, authenticity: 0.35 })
    expect(parsed.warnings.some(warning => warning.includes('weights') && warning.includes('映射'))).toBe(true)
  })

  it('reports unknown weight keys and top-level fields', () => {
    const parsed = parseLegalRuleSet('extraTop: true\nweights:\n  relavance: 0.6\n  legality: 0.2\n  authenticity: 0.2\n  extraWeight: 9\nrules: []\n', 'unknown.yaml')
    expect(parsed.warnings.join('\n')).toContain('extraTop')
    expect(parsed.warnings.join('\n')).toContain('relavance')
    expect(parsed.warnings.join('\n')).toContain('extraWeight')
    expect(parsed.ruleSet?.weights.legality).toBeCloseTo(0.2 / 0.75)
  })
})

describe('F-LEG-028, F-LEG-029, F-LEG-063, F-LEG-065, F-LEG-066 rule-set validation', () => {
  it.each([
    ['missing', 'weights: {}\n'],
    ['null', 'rules: null\n'],
    ['mapping', 'rules:\n  id: X\n'],
    ['scalar', 'rules: not-a-list\n'],
  ] as const)('rejects a %s rules field while allowing explicit empty rules', (_name, rulesYaml) => {
    const broken = parseLegalRuleSet(rulesYaml, 'broken.yaml')
    expect(broken.ruleSet).toBeNull()
    expect(broken.warnings.join('\n')).toContain('缺少 rules 数组')
    const empty = parseLegalRuleSet('rules: []\n', 'empty.yaml')
    expect(empty.ruleSet?.rules).toEqual([])
    const engine = new LegalEvidenceEngine('rules: []\n', 'empty.yaml')
    const findings = engine.assess(input()).findings
    expect(findings.some(finding => finding.ruleId.startsWith('LEGAL-EVI-GEN'))).toBe(false)
  })

  it('rejects duplicate ids including case and whitespace variants and skips later duplicates', () => {
    const yaml = [
      'rules:',
      '  - id: DUP',
      '    description: first',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: critical',
      '  - id: " DUP "',
      '    description: second',
      '    evidence_type: general',
      '    check: collectionLegal',
      '    severity: critical',
      '  - id: dup',
      '    description: third',
      '    evidence_type: documentary',
      '    check: other',
      '    severity: warning',
      '',
    ].join('\n')
    const parsed = parseLegalRuleSet(yaml, 'dup.yaml')
    expect(parsed.ruleSet?.rules.map(rule => rule.id)).toEqual(['DUP'])
    expect(parsed.warnings.filter(warning => warning.includes('id 重复'))).toHaveLength(2)
    const engine = new LegalEvidenceEngine(yaml, 'dup.yaml')
    const results = engine.assess(input()).findings.filter(finding => finding.ruleId === 'DUP')
    expect(results).toHaveLength(1)
    expect(results[0]?.reason).toContain('未明确待证事实')
  })

  it('rejects blank ids or descriptions and trims valid rule identities', () => {
    const yaml = [
      'rules:',
      '  - id: "   "',
      '    description: desc',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '  - id: "\\t"',
      '    description: "\\u3000"',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '  - id: " RULE-A "',
      '    description: "  with internal space  "',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: critical',
      '',
    ].join('\n')
    const parsed = parseLegalRuleSet(yaml, 'blank.yaml')
    expect(parsed.ruleSet?.rules.map(rule => rule.id)).toEqual(['RULE-A'])
    expect(parsed.ruleSet?.rules[0]?.description).toBe('with internal space')
    expect(parsed.warnings.some(warning => warning.includes('非空 id/description'))).toBe(true)
  })

  it('skips rules with unknown keys and warns about misspelled severity, legal basis, and conditions', () => {
    const yaml = [
      'rules:',
      '  - id: TYPO-SEVERITY',
      '    description: critical typo',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severty: critical',
      '    legalbasis: 民诉法',
      '    conditionz: [hasOriginal]',
      '    extraField: true',
      '  - id: VALID',
      '    description: valid',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: info',
      '',
    ].join('\n')
    const parsed = parseLegalRuleSet(yaml, 'typo.yaml')
    expect(parsed.ruleSet?.rules.map(rule => rule.id)).toEqual(['VALID'])
    const warnings = parsed.warnings.join('\n')
    expect(warnings).toContain('TYPO-SEVERITY')
    expect(warnings).toContain('rules[0]')
    expect(warnings).toContain('severty')
    expect(warnings).toContain('legalbasis')
    expect(warnings).toContain('conditionz')
    expect(warnings).toContain('extraField')
    const engine = new LegalEvidenceEngine(yaml, 'typo.yaml')
    const findings = engine.assess(input()).findings
    expect(findings.some(finding => finding.ruleId === 'TYPO-SEVERITY')).toBe(false)
    expect(findings.some(finding => finding.ruleId === 'VALID')).toBe(true)
  })

  it('validates conditions and legalBasis as explicit optional fields', () => {
    const valid = parseLegalRuleSet([
      'rules:',
      '  - id: NO-OPTIONAL',
      '    description: none',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: info',
      '  - id: EMPTY-CONDITIONS',
      '    description: empty',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: info',
      '    conditions: []',
      '  - id: WITH-OPTIONAL',
      '    description: values',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: info',
      '    legalBasis: 民事诉讼法第66条',
      '    conditions: [hasOriginal, other]',
      '',
    ].join('\n'), 'valid-optional.yaml')
    expect(valid.ruleSet?.rules[0]).not.toHaveProperty('conditions')
    expect(valid.ruleSet?.rules[0]).not.toHaveProperty('legalBasis')
    expect(valid.ruleSet?.rules[1]?.conditions).toEqual([])
    expect(valid.ruleSet?.rules[2]).toMatchObject({
      legalBasis: '民事诉讼法第66条',
      conditions: ['hasOriginal', 'other'],
    })
    expect(valid.warnings).toEqual([])

    const invalid = [
      ['scalar conditions', 'conditions: hasOriginal'],
      ['null conditions', 'conditions: null'],
      ['mixed conditions', 'conditions: [hasOriginal, 42]'],
      ['blank condition item', 'conditions: [hasOriginal, " "]'],
      ['number legalBasis', 'legalBasis: 66'],
      ['boolean legalBasis', 'legalBasis: true'],
      ['blank legalBasis', 'legalBasis: "  "'],
    ] as const
    for (const [name, extra] of invalid) {
      const yaml = [
        'rules:',
        '  - id: BAD-OPTIONAL',
        '    description: bad',
        '    evidence_type: general',
        '    check: hasFactToProve',
        '    severity: info',
        `    ${extra}`,
        '',
      ].join('\n')
      const parsed = parseLegalRuleSet(yaml, `${name}.yaml`)
      expect(parsed.ruleSet?.rules, name).toEqual([])
      expect(parsed.warnings.join('\n'), name).toContain('BAD-OPTIONAL')
    }
  })
})

describe('F-LEG-032 electronic hash scoring and findings', () => {
  const base: Partial<LegalEvidenceInput> = {
    timestamp: '2024-01-01',
    storageIntegrityVerified: true,
  }

  it('scores missing, unverified, failed, and verified hash states in the required order', () => {
    const missing = electronicEvaluator.evaluateAuthenticity(input({ ...base, evidenceType: 'electronic' }))
    const unverified = electronicEvaluator.evaluateAuthenticity(input({ ...base, evidenceType: 'electronic', contentHash: 'abc' }))
    const failed = electronicEvaluator.evaluateAuthenticity(input({ ...base, evidenceType: 'electronic', contentHash: 'abc', hashVerified: false }))
    const verified = electronicEvaluator.evaluateAuthenticity(input({ ...base, evidenceType: 'electronic', contentHash: 'abc', hashVerified: true }))
    expect(missing.score).toBeCloseTo(0.55)
    expect(failed.score).toBeLessThanOrEqual(missing.score)
    expect(unverified.score).toBeLessThan(0.85)
    expect(verified.score).toBeGreaterThan(unverified.score)
    expect(verified.reasoning).toContain('哈希已独立核验')
    expect(failed.reasoning).toContain('哈希核验失败')
    expect(failed.reasoning).toContain('哈希未独立核验')
    expect(unverified.reasoning).toContain('已记录内容哈希')
    expect(unverified.reasoning).not.toContain('哈希已独立核验')
  })

  it('reports four hash states with explicit failure and unassessed findings', () => {
    const missing = electronicEvaluator.checkFindings(input({ ...base, evidenceType: 'electronic' })).find(f => f.ruleId === 'LEGAL-EVI-005')
    expect(missing).toMatchObject({ passed: false, severity: 'warning' })
    expect(missing?.reason).toContain('未记录内容哈希')

    const unverified = electronicEvaluator.checkFindings(input({ ...base, evidenceType: 'electronic', contentHash: 'abc' })).find(f => f.ruleId === 'LEGAL-EVI-005')
    expect(unverified).toMatchObject({ passed: false, notAssessed: true, severity: 'warning' })
    expect(unverified?.reason).toContain('未独立核验')

    const failed = electronicEvaluator.checkFindings(input({ ...base, evidenceType: 'electronic', contentHash: 'abc', hashVerified: false })).find(f => f.ruleId === 'LEGAL-EVI-005')
    expect(failed).toMatchObject({ passed: false, severity: 'warning' })
    expect(failed?.notAssessed).toBeUndefined()
    expect(failed?.reason).toContain('哈希核验失败')

    const verified = electronicEvaluator.checkFindings(input({ ...base, evidenceType: 'electronic', contentHash: 'abc', hashVerified: true })).find(f => f.ruleId === 'LEGAL-EVI-005')
    expect(verified).toMatchObject({ passed: true, severity: 'info' })
  })

  it('does not credit a timestamp or storage from an unverified hash state', () => {
    const unverified = electronicEvaluator.evaluateAuthenticity(input({
      evidenceType: 'electronic', contentHash: 'abc', timestamp: '2024-01-01', storageIntegrityVerified: false,
    }))
    expect(unverified.reasoning).toContain('未独立核验')
    expect(unverified.score).toBeCloseTo(0.35)
    expect(unverified.score).not.toBeGreaterThan(0.5)
  })
})

describe('F-LEG-033 optional booleans distinguish omitted, false, and true', () => {
  const cases: Array<{
    name: string
    evaluator: {
      checkFindings: (state: LegalEvidenceInput) => Array<{ ruleId: string; passed: boolean; notAssessed?: true; reason: string }>
      evaluateAuthenticity: (state: LegalEvidenceInput) => { score: number; reasoning: string }
      evaluateLegality: (state: LegalEvidenceInput) => { score: number; reasoning: string }
    }
    field: keyof LegalEvidenceInput
    ruleId: string
    falseText: string
    type: LegalEvidenceInput['evidenceType']
    dimension: 'authenticity' | 'legality'
  }> = [
    { name: 'documentary formation time', evaluator: documentaryEvaluator, field: 'formationTimeClear', ruleId: 'LEGAL-EVI-003', falseText: '形成时间不明确', type: 'documentary', dimension: 'authenticity' },
    { name: 'party corroboration', evaluator: partyStatementEvaluator, field: 'corroborated', ruleId: 'LEGAL-EVI-012', falseText: '缺乏其他证据佐证', type: 'party_statement', dimension: 'authenticity' },
    { name: 'expert conclusion', evaluator: expertOpinionEvaluator, field: 'expertConclusionClear', ruleId: 'LEGAL-EVI-011', falseText: '鉴定结论不明确', type: 'expert_opinion', dimension: 'authenticity' },
    { name: 'expert procedure', evaluator: expertOpinionEvaluator, field: 'expertProcedureLegal', ruleId: 'LEGAL-EVI-010', falseText: '存疑', type: 'expert_opinion', dimension: 'legality' },
    { name: 'inspection witness', evaluator: inspectionRecordEvaluator, field: 'inspectionHasWitness', ruleId: 'LEGAL-EVI-015', falseText: '无见证人在场', type: 'inspection_record', dimension: 'authenticity' },
    { name: 'inspection completeness', evaluator: inspectionRecordEvaluator, field: 'inspectionRecordComplete', ruleId: 'LEGAL-EVI-016', falseText: '记录不完整', type: 'inspection_record', dimension: 'authenticity' },
    { name: 'witness corroboration', evaluator: witnessTestimonyEvaluator, field: 'corroborated', ruleId: 'LEGAL-EVI-008', falseText: '缺乏其他证据佐证', type: 'witness_testimony', dimension: 'authenticity' },
    { name: 'electronic storage', evaluator: electronicEvaluator, field: 'storageIntegrityVerified', ruleId: 'LEGAL-EVI-004', falseText: '未核验', type: 'electronic', dimension: 'authenticity' },
  ]

  it.each(cases)('$name: omitted is unassessed, false is negative, true is positive', (testCase) => {
    const base = input({ evidenceType: testCase.type })
    const omitted = testCase.evaluator.checkFindings(base).find(finding => finding.ruleId === testCase.ruleId)
    expect(omitted).toMatchObject({ passed: false, notAssessed: true })
    expect(omitted?.reason).toContain('未核实')

    const failed = testCase.evaluator.checkFindings({ ...base, [testCase.field]: false })
      .find(finding => finding.ruleId === testCase.ruleId)
    expect(failed).toMatchObject({ passed: false })
    expect(failed?.notAssessed).toBeUndefined()
    expect(failed?.reason).toContain(testCase.falseText)

    const passed = testCase.evaluator.checkFindings({ ...base, [testCase.field]: true }).find(finding => finding.ruleId === testCase.ruleId)
    if (passed !== undefined) {
      expect(passed).toMatchObject({ passed: true })
      expect(passed.notAssessed).toBeUndefined()
    }

    const scoreFor = (state: LegalEvidenceInput): number =>
      testCase.dimension === 'authenticity'
        ? testCase.evaluator.evaluateAuthenticity(state).score
        : testCase.evaluator.evaluateLegality(state).score
    const omittedScore = scoreFor(base)
    const falseScore = scoreFor({ ...base, [testCase.field]: false })
    const trueScore = scoreFor({ ...base, [testCase.field]: true })
    expect(falseScore).toBeLessThan(omittedScore)
    expect(omittedScore).toBeLessThanOrEqual(trueScore)
  })

  it('reports an undisclosed conflict as unassessed instead of a negative fact when omitted', () => {
    const omitted = witnessTestimonyEvaluator.checkFindings(input({ evidenceType: 'witness_testimony', witnessHasConflict: true }))
    expect(omitted.find(finding => finding.ruleId === 'LEGAL-EVI-007')).toMatchObject({ passed: false, notAssessed: true })
    const explicit = witnessTestimonyEvaluator.checkFindings(input({
      evidenceType: 'witness_testimony', witnessHasConflict: true, conflictDisclosed: false,
    }))
    expect(explicit.find(finding => finding.ruleId === 'LEGAL-EVI-007')).toMatchObject({ passed: false })
    expect(explicit.find(finding => finding.ruleId === 'LEGAL-EVI-007')?.notAssessed).toBeUndefined()
  })
})

describe('F-LEG-038 plugin wraps unreadable rule paths in its declared error', () => {
  it('wraps a directory at the rules path and preserves the underlying cause', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'legal-evidence-rules.yaml'))
    let caught: Error | undefined
    try {
      await hostWith({ rulesDir: dir })
    } catch (error) {
      caught = error instanceof Error ? error : undefined
    }
    expect(caught).toBeInstanceOf(LegalEvidenceRuleAssetError)
    expect(caught?.message).toContain(dir)
    const cause = (caught as Error & { cause?: { code?: string } }).cause
    expect(cause?.code).toBe('EISDIR')
  })

  it('wraps a missing file with its full path', async () => {
    const dir = tempDir()
    let caught: Error | undefined
    try {
      await hostWith({ rulesDir: dir })
    } catch (error) {
      caught = error instanceof Error ? error : undefined
    }
    expect(caught).toBeInstanceOf(LegalEvidenceRuleAssetError)
    expect(caught?.message).toContain(dir)
    expect((caught as Error & { cause?: { code?: string } }).cause?.code).toBe('ENOENT')
  })
})

describe('F-LEG-051 README rule ids match the shipped rules', () => {
  it('documents LEGAL-EVI-007 and only real rule ids', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const asset = readFileSync(join(root, 'assets', 'legal-evidence-rules.yaml'), 'utf8')
    const known = new Set([...asset.matchAll(/^\s*-\s*id:\s*([A-Z0-9-]+)/gm)].map(match => match[1]))
    for (const file of ['README.md', 'README.zh.md']) {
      const text = readFileSync(join(root, file), 'utf8')
      expect(text, file).toContain('LEGAL-EVI-007')
      expect(text, file).not.toContain('LEGAL-EVI-GEN-007')
      for (const match of text.matchAll(/LEGAL-EVI-(?:GEN-)?[0-9]{3}/g)) {
        expect(known.has(match[0]), `${file} references missing rule ${match[0]}`).toBe(true)
      }
    }
  })
})

describe('F-LEG-061 and F-LEG-062 rule introspection matches execution and isolates state', () => {
  it('exposes built-in general rules without an asset and on invalid YAML', () => {
    for (const engine of [new LegalEvidenceEngine(), new LegalEvidenceEngine('invalid: yaml: content:', 'bad.yaml')]) {
      expect(engine.getRules().map(rule => rule.id)).toEqual(['LEGAL-EVI-GEN-001', 'LEGAL-EVI-GEN-002'])
      expect(engine.getRulesByType('physical').map(rule => rule.id)).toEqual(['LEGAL-EVI-GEN-001', 'LEGAL-EVI-GEN-002'])
      const findings = engine.assess(input()).findings.filter(finding => finding.ruleId.startsWith('LEGAL-EVI-GEN'))
      expect(findings.map(finding => finding.ruleId)).toEqual(['LEGAL-EVI-GEN-001', 'LEGAL-EVI-GEN-002'])
    }
  })

  it('returns copies so mutating rule getters does not change future assessments', () => {
    const yaml = [
      'rules:',
      '  - id: G',
      '    description: general',
      '    evidence_type: general',
      '    check: hasFactToProve',
      '    severity: critical',
      '    conditions: [hasOriginal]',
      '',
    ].join('\n')
    const engine = new LegalEvidenceEngine(yaml, 'isolate.yaml')
    const before = engine.assess(input()).findings.find(finding => finding.ruleId === 'G')
    expect(before).toMatchObject({ reason: '未明确待证事实，关联性无法确认', severity: 'critical' })

    const rules = engine.getRules()
    rules[0]!.severity = 'info'
    rules[0]!.check = 'collectionLegal'
    rules[0]!.conditions?.push('mutated')
    const byType = engine.getRulesByType('documentary')
    byType[0]!.description = 'mutated'

    const after = engine.assess(input()).findings.find(finding => finding.ruleId === 'G')
    expect(after).toEqual(before)
    expect(engine.getRules()[0]).toMatchObject({
      id: 'G',
      description: 'general',
      check: 'hasFactToProve',
      severity: 'critical',
      conditions: ['hasOriginal'],
    })
  })
})
