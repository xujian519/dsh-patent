import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadActivationOverrides,
  loadElectricalRuleSet,
  loadPatentComplianceRuleSet,
  loadPatentElectricalRuleSet,
  loadPatentFullRuleSet,
  PatentRuleAssetError,
  selectGateRules,
} from '@deepseek-ai/dsh-patent-rule'

const COMPLIANCE = 'compliance.yaml'
const ELECTRICAL = 'electrical-section-h.yaml'
const OVERRIDES = 'activation-overrides.yaml'

/** 搭建一个 rulesDir 夹具：patent/ 下写指定文件。 */
function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'patent-compliance-'))
  const patentDir = join(root, 'patent')
  mkdirSync(patentDir)
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(patentDir, name), content, 'utf8')
  }
  return root
}

const GOOD_RULE = '  - id: C1\n    name: n\n    severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["x"] }\n'

describe('patent compliance loading', () => {
  it('loadPatentComplianceRuleSet surfaces non-fatal rule warnings from the asset', () => {
    const root = makeFixture({
      [COMPLIANCE]: 'rules:\n' + GOOD_RULE + '  - severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["y"] }\n',
    })
    const loaded = loadPatentComplianceRuleSet(root)
    expect(loaded.source).not.toBeNull()
    expect(loaded.ruleSet.rules.length).toBe(1)
    expect(loaded.warnings.some(w => w.includes('缺少 id'))).toBe(true)
  })

  it('loadPatentElectricalRuleSet merges base and electrical assets', () => {
    const root = makeFixture({
      [COMPLIANCE]: 'version: "1.0"\nrules:\n' + GOOD_RULE,
      [ELECTRICAL]: 'version: "2.0"\nrules:\n  - id: E1\n    name: e\n    severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["e"] }\n',
    })
    const loaded = loadPatentElectricalRuleSet(root)
    expect(loaded.ruleSet.rules.map(r => r.id).sort()).toEqual(['C1', 'E1'])
    expect(loaded.ruleSet.version).toBe('1.0')
    expect(loaded.source).toContain(COMPLIANCE)
    expect(loaded.source).toContain(ELECTRICAL)
    expect(loaded.warnings.length).toBe(0)
  })

  it('loadPatentElectricalRuleSet falls back to the electrical version', () => {
    const root = makeFixture({
      [COMPLIANCE]: 'rules:\n' + GOOD_RULE,
      [ELECTRICAL]: 'version: "3.0"\nrules:\n  - id: E1\n    name: e\n    severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["e"] }\n',
    })
    const loaded = loadPatentElectricalRuleSet(root)
    expect(loaded.ruleSet.version).toBe('3.0')
  })

  it('loadPatentElectricalRuleSet defaults the merged version when neither asset declares one', () => {
    const root = makeFixture({
      [COMPLIANCE]: 'rules:\n' + GOOD_RULE,
      [ELECTRICAL]: 'rules:\n  - id: E1\n    name: e\n    severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["e"] }\n',
    })
    const loaded = loadPatentElectricalRuleSet(root)
    expect(loaded.ruleSet.version).toBe('1.0')
  })

  it('loadPatentElectricalRuleSet falls back to base when the electrical asset is missing', () => {
    const root = makeFixture({ [COMPLIANCE]: 'rules:\n' + GOOD_RULE })
    const loaded = loadPatentElectricalRuleSet(root)
    expect(loaded.ruleSet.rules.map(r => r.id)).toEqual(['C1'])
    expect(loaded.source).toContain(COMPLIANCE)
    expect(loaded.source).not.toContain(ELECTRICAL)
  })

  it('loadElectricalRuleSet fails loud when the explicitly selected electrical asset is missing (F-PAT-204)', () => {
    const root = makeFixture({ [COMPLIANCE]: 'rules:\n' + GOOD_RULE })
    expect(() => loadElectricalRuleSet(root)).toThrow(/电学增强规则资产/u)
    expect(() => loadElectricalRuleSet(root)).toThrow(new RegExp(ELECTRICAL))
  })

  it('loadPatentElectricalRuleSet fails loud when compliance is missing', () => {
    expect(() => loadPatentElectricalRuleSet('/nonexistent/rules-root'))
      .toThrow(/未找到可解析的专利合规规则资产/)
  })

  it('loadActivationOverrides fails loud on broken files and reports bad entries', () => {
    const root = makeFixture({ [OVERRIDES]: 'overrides: [\n' })
    expect(() => loadActivationOverrides(root)).toThrow(PatentRuleAssetError)
    expect(() => loadActivationOverrides(root)).toThrow(/激活覆盖文件解析失败/u)

    writeFileSync(join(root, 'patent', OVERRIDES), 'foo: bar\n', 'utf8')
    const noOverrides = loadActivationOverrides(root)
    expect(noOverrides.source).not.toBeNull()
    expect(noOverrides.byId.size).toBe(0)
    // 顶层没有 overrides 段时补丁表为空；未知顶层键（如拼错的 `premise-vocab`）必须告警，
    // 否则整段评审结论会因为一个拼错的键而静默消失。
    expect(noOverrides.warnings.some(w => w.includes('未知顶层键 "foo"'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: 42\n', 'utf8')
    const badValue = loadActivationOverrides(root)
    expect(badValue.byId.size).toBe(0)
    expect(badValue.warnings.some(w => w.includes('覆盖值必须是对象'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { action: detonate }\n', 'utf8')
    const badAction = loadActivationOverrides(root)
    expect(badAction.byId.size).toBe(0)
    expect(badAction.warnings.some(w => w.includes('非法 action'))).toBe(true)

    // check 级字段非法值：补丁整条跳过（fail-safe，不应用半截补丁）。四种非法形态各一：
    // 非数组 / 空数组 / 元素全为空串的数组 / 非布尔开关。
    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { addKeywords: "x" }\n', 'utf8')
    const badKeywords = loadActivationOverrides(root)
    expect(badKeywords.byId.size).toBe(0)
    expect(badKeywords.warnings.some(w => w.includes('addKeywords 必须是非空字符串数组'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { additionalNegationWords: [] }\n', 'utf8')
    const emptyWords = loadActivationOverrides(root)
    expect(emptyWords.byId.size).toBe(0)
    expect(emptyWords.warnings.some(w => w.includes('additionalNegationWords 必须是非空字符串数组'))).toBe(true)

    // 元素全为空串的数组与空数组同责：空串被 word.length > 0 守卫丢弃，豁免不了任何命中，
    // 与资产解析器（RuleLoader.parseCheck）判据一致。带首尾空白的元素则整表保留——它按
    // 字面参与匹配，会生效，拒绝它会连带丢弃作者真正写下的放行词。
    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { additionalNegationWords: [""] }\n', 'utf8')
    const blankWords = loadActivationOverrides(root)
    expect(blankWords.byId.size).toBe(0)
    expect(blankWords.warnings.some(w => w.includes('additionalNegationWords 必须是非空字符串数组'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { additionalNegationWords: ["防 ", "反"] }\n', 'utf8')
    const paddedWords = loadActivationOverrides(root)
    expect(paddedWords.byId.get('ID1')?.additionalNegationWords).toEqual(['防 ', '反'])
    expect(paddedWords.warnings.length).toBe(0)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { negationContext: "yes" }\n', 'utf8')
    const badFlag = loadActivationOverrides(root)
    expect(badFlag.byId.size).toBe(0)
    expect(badFlag.warnings.some(w => w.includes('negationContext 必须是布尔值'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { validity: "2026" }\n', 'utf8')
    const badValidity = loadActivationOverrides(root)
    expect(badValidity.byId.size).toBe(0)
    expect(badValidity.warnings.some(w => w.includes('validity 必须是对象'))).toBe(true)
    expect(badValidity.warnings.some(w => w.includes('validity 无有效字段'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { validity: { guidelineRevision: "2026", effectiveTo: "soon" } }\n', 'utf8')
    const partialValidity = loadActivationOverrides(root)
    expect(partialValidity.byId.get('ID1')?.validity).toEqual({ guidelineRevision: '2026' })
    expect(partialValidity.warnings.some(w => w.includes('validity.effectiveTo 必须是 YYYY-MM-DD'))).toBe(true)

    writeFileSync(join(root, 'patent', OVERRIDES), 'overrides:\n  ID1: { action: review }\n', 'utf8')
    const valid = loadActivationOverrides(root)
    expect(valid.byId.get('ID1')?.action).toBe('review')
    expect(valid.warnings.length).toBe(0)

    rmSync(join(root, 'patent', OVERRIDES))
    mkdirSync(join(root, 'patent', OVERRIDES))
    try {
      expect(() => loadActivationOverrides(root)).toThrow(PatentRuleAssetError)
      expect(() => loadActivationOverrides(root)).toThrow(/激活覆盖文件无法读取/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // premise-vocab 写成标量时词表整体失效；告警必须落在词表本身，否则作者只能看到
  // 「规则不生效」，定位不到拼错的顶层值。
  it('loadActivationOverrides warns when premise-vocab is not a mapping', () => {
    const root = makeFixture({ [OVERRIDES]: 'premise-vocab: 42\noverrides: {}\n' })
    try {
      const loaded = loadActivationOverrides(root)
      expect(loaded.byId.size).toBe(0)
      expect(loaded.warnings.some(w => w.includes('premise-vocab 必须是映射'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // 顶层写成数组或标量时整份覆盖文件加载失败，不再静默消失。
  it('loadActivationOverrides fails loud when the overrides file top level is not an object', () => {
    const root = makeFixture({ [OVERRIDES]: '- 1\n- 2\n' })
    try {
      expect(() => loadActivationOverrides(root)).toThrow(PatentRuleAssetError)
      expect(() => loadActivationOverrides(root)).toThrow(/顶层必须是对象/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('loadActivationOverrides wraps non-asset file errors as PatentRuleAssetError', () => {
    const root = makeFixture({ [OVERRIDES]: 'overrides: &a [*a]\n' })
    try {
      expect(() => loadActivationOverrides(root)).toThrow(PatentRuleAssetError)
      expect(() => loadActivationOverrides(root)).toThrow(/激活覆盖文件加载失败/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('selectGateRules drops the version when the rule set has none', () => {
    const gateRules = selectGateRules({ rules: [] })
    expect(gateRules.version).toBeUndefined()
    expect(gateRules.rules).toEqual([])
  })

  it('wires every PAT-* keyword rule into the output gate', () => {
    const { ruleSet } = loadPatentFullRuleSet()
    const gateIds = new Set(selectGateRules(ruleSet).rules.map(rule => rule.id))
    const patKeywordRules = ruleSet.rules
      .filter(rule => rule.id.startsWith('PAT-') && rule.check.type === 'keyword_blocklist')
      .map(rule => rule.id)
      .sort()
    expect(patKeywordRules).toEqual(['PAT-ABS-001', 'PAT-APPROVAL-001', 'PAT-RISK-001'])
    for (const id of patKeywordRules) expect(gateIds.has(id), id).toBe(true)
  })

  it('leaves no PAT-* rule without a wired executor', () => {
    const { ruleSet } = loadPatentFullRuleSet()
    const gateIds = new Set(selectGateRules(ruleSet).rules.map(rule => rule.id))
    for (const rule of ruleSet.rules.filter(candidate => candidate.id.startsWith('PAT-'))) {
      // Keyword rules run automatically on the gated delivery tools; the
      // citation rule runs through rule_check's full-set evaluation.
      expect(gateIds.has(rule.id) || rule.check.type === 'citation_analysis', rule.id).toBe(true)
    }
  })

  it('loadPatentFullRuleSet fails loud when compliance is missing', () => {
    expect(() => loadPatentFullRuleSet('/nonexistent/rules-root'))
      .toThrow(/未找到可解析的专利合规规则资产/)
  })
})
