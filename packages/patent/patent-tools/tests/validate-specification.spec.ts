import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { validateArgs } from '@deepseek-ai/dsh-tools'
import { FIGURE_ANALYSIS_INPUT_SCHEMA } from '../src/tool/internal/figure-schemas.ts'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { draftClaims, extractNumericFindings } from '@deepseek-ai/dsh-patent-core'
import { deriveClaimUnits, deriveCoverageEntries } from '../src/tool/claim-inputs.ts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { checkClaimCoverage, checkClaimSet, extractClaimFeatures } from '../src/tool/spec-claim-coverage.ts'
import {
  checkFigureMarkConsistency,
  extractClaimMarks,
  knownFigureNumbers,
  parseFigureNumber,
} from '../src/tool/spec-figure-marks.ts'
import { checkNumericRangeCoverage, extractNumericRanges, formatRange } from '../src/tool/spec-numeric.ts'
import {
  checkChemicalCharacterization,
  checkEffectQuantification,
  checkSmilesValidity,
} from '../src/tool/spec-quantification.ts'
import {
  computeSpecScore,
  createValidateSpecificationTool,
  renderSpecification,
  validateSpecification,
} from '../src/tool/validate-specification.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/** A specification text that passes every deterministic rule. */
const VALID_SPEC = [
  '## 技术领域',
  '本发明涉及一种检测装置。',
  '## 背景技术',
  '现有检测装置存在精度不足的问题。',
  '## 发明内容',
  '本发明要解决现有检测装置精度不足的技术问题。',
  '本发明提供一种高精度检测装置，包括壳体。',
  '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
  '## 附图说明',
  '图1是本发明实施例的结构示意图。',
  '## 具体实施方式',
  '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。',
].join('\n')

describe('validateSpecification', () => {
  it('passes a complete specification', () => {
    const out = validateSpecification({ text: VALID_SPEC, patent_type: 'invention' })
    expect(out).toMatchObject({ passed: true, score: 1, violations: [] })
    // vitest asymmetric matcher is typed any; the field holds the matcher object
    const anyDigest = expect.any(String) as string
    expect(out.evaluated.filter(item => ['text', 'draft'].includes(item.field))).toEqual([
      { field: 'text', chars: VALID_SPEC.length, digest: anyDigest },
      { field: 'draft', chars: VALID_SPEC.length, digest: anyDigest },
    ])
  })

  it('records the identity of every text field it read, so another run can be compared', () => {
    const first = validateSpecification({ text: VALID_SPEC, abstract: '摘要。' })
    const second = validateSpecification({ text: `${VALID_SPEC}约` , abstract: '摘要。' })
    expect(first.evaluated.filter(e => ['text', 'abstract', 'draft'].includes(e.field)).map(e => e.field))
      .toEqual(['text', 'abstract', 'draft'])
    expect(second.evaluated[0]?.chars).toBe(first.evaluated[0]!.chars + 1)
    expect(second.evaluated[0]?.digest).not.toBe(first.evaluated[0]!.digest)
    // A field the caller did not supply is not reported at all.
    expect(first.evaluated.map(e => e.field)).not.toContain('claims')
  })

  it('records structured inputs so changes that can change verdicts alter evaluation identity', () => {
    const base = {
      text: VALID_SPEC,
      figure_analysis: [{ usable: true, components: [{ refNumber: '1' }] }],
      numeral_table: [{ numeral: '1' }],
    }
    const first = validateSpecification(base)
    const changed = validateSpecification({ ...base, numeral_table: [{ numeral: '99' }] })
    expect(first.evaluated.find(e => e.field === 'numeral_table')).toBeDefined()
    expect(changed.evaluated.find(e => e.field === 'numeral_table')?.digest)
      .not.toBe(first.evaluated.find(e => e.field === 'numeral_table')?.digest)
    expect(first.evaluated.find(e => e.field === 'figure_analysis')).toBeDefined()
    expect(first.evaluated.find(e => e.field === 'formal_blocking_rules')).toBeDefined()
  })

  it('reports missing required sections', () => {
    const out = validateSpecification({ text: '## 技术领域\n本发明涉及一种装置。' })
    const v = out.violations.find(x => x.rule === 'sections')
    expect(out.passed).toBe(false)
    expect(v?.severity).toBe('error')
    expect(v?.message).toContain('缺少必要章节')
  })

  it('reports an empty specification text', () => {
    const out = validateSpecification({ text: '' })
    const v = out.violations.find(x => x.rule === 'sections')
    expect(v?.message).toContain('text 为空')
  })

  it('reports a summary without the technical problem', () => {
    const text = VALID_SPEC.replace('本发明要解决现有检测装置精度不足的技术问题。\n', '')
    const v = validateSpecification({ text }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(v.map(x => x.message).join()).toContain('技术问题')
  })

  it('reports a summary without the technical solution', () => {
    const text = VALID_SPEC.replace('本发明提供一种高精度检测装置，包括壳体。\n', '')
    const v = validateSpecification({ text }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(v.map(x => x.message).join()).toContain('技术方案')
  })

  it('reports a summary without the beneficial effects', () => {
    const text = VALID_SPEC.replace('本发明的有益效果是：与现有技术相比，检测精度提高20%。\n', '')
    const v = validateSpecification({ text }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(v.map(x => x.message).join()).toContain('有益效果')
  })

  it('does not accept a restated prior-art solution as the invention solution', () => {
    const restated = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有检测装置精度不足。\n## 发明内容\n本发明要解决现有技术方案精度不足的问题。本发明的有益效果是：提高精度。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    const restatedViolations = validateSpecification({ text: restated }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(restatedViolations.map(x => x.message).join()).toContain('未写明技术方案')

    const background = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有检测装置精度不足。\n## 发明内容\n针对现有技术方案精度不足的问题。本发明的有益效果是：提高检测精度。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    expect(validateSpecification({ text: background }).violations.filter(x => x.rule === 'invention_content_elements').map(x => x.message).join()).toContain('未写明技术方案')

    const effectOnly = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有检测装置精度不足。\n## 发明内容\n本发明要解决现有检测装置精度不足的技术问题。本发明的有益效果是：提高上述技术方案的检测精度。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    expect(validateSpecification({ text: effectOnly }).violations.filter(x => x.rule === 'invention_content_elements').map(x => x.message).join()).toContain('未写明技术方案')

    const provided = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有检测装置精度不足。\n## 发明内容\n本发明要解决现有检测装置精度不足的技术问题。本发明提供一种高精度检测装置。本发明的有益效果是：提高检测精度。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    expect(validateSpecification({ text: provided }).violations.filter(x => x.rule === 'invention_content_elements')).toEqual([])

    const below = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有检测装置精度不足。\n## 发明内容\n本发明要解决现有检测装置精度不足的技术问题。技术方案如下：一种高精度检测装置。本发明的有益效果是：提高检测精度。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    expect(validateSpecification({ text: below }).violations.filter(x => x.rule === 'invention_content_elements')).toEqual([])
  })

  it('does not check a summary heading the Chinese templates do not emit', () => {
    const text = VALID_SPEC.replace('## 发明内容', '## SUMMARY OF THE INVENTION')
    const v = validateSpecification({ text }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(v).toEqual([])
  })

  it('skips an empty summary section', () => {
    const text = '## 发明内容\n\n## 附图说明\n图1是本发明实施例的结构示意图。'
    const v = validateSpecification({ text }).violations.filter(x => x.rule === 'invention_content_elements')
    expect(v).toEqual([])
  })

  it('reports a title over 40 characters as an error', () => {
    const out = validateSpecification({ text: VALID_SPEC, title: '一'.repeat(41) })
    const v = out.violations.find(x => x.rule === 'title_length')
    expect(v?.severity).toBe('error')
    expect(v?.message).toContain('41')
  })

  it('reports a 26–40 character title as a warning', () => {
    const out = validateSpecification({ text: VALID_SPEC, title: '一种检测装置'.repeat(5) })
    const v = out.violations.find(x => x.rule === 'title_length')
    expect(v?.severity).toBe('warning')
    expect(v?.message).toContain('25')
  })

  it('reports an abstract over 300 characters', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '字'.repeat(301) })
    const v = out.violations.find(x => x.rule === 'abstract_length')
    expect(v?.severity).toBe('error')
  })

  it('warns when an abstract is within 20 characters of the 300-character limit', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '字'.repeat(281) })
    const v = out.violations.find(x => x.rule === 'abstract_length')
    expect(v?.severity).toBe('warning')
    expect(v?.message).toContain('281')
  })

  it('accepts an abstract at the 300-character limit', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '字'.repeat(300) })
    const v = out.violations.find(x => x.rule === 'abstract_length')
    expect(v?.severity).toBe('warning')
    expect(out.violations.some(x => x.rule === 'abstract_length' && x.severity === 'error')).toBe(false)
  })

  it('does not warn at 280 characters', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '字'.repeat(280) })
    expect(out.violations.find(x => x.rule === 'abstract_length')).toBeUndefined()
  })

  it('does not require a keyword line in an ordinary abstract', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '一种检测装置的摘要。' })
    expect(out.violations.some(x => x.rule === 'abstract_keyword_line')).toBe(false)
    expect(out.violations.some(x => x.rule === 'abstract_keywords')).toBe(false)
  })

  it('reports an abstract keyword line as an error', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '一种检测装置的摘要。\n关键词：检测' })
    const v = out.violations.find(x => x.rule === 'abstract_keyword_line')
    expect(v?.severity).toBe('error')
  })

  it('reports the abstract figure designation as not assessed when the request form omits it', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '摘要内容。' })
    expect(out.violations.find(x => x.rule === 'abstract_drawing')).toBeUndefined()
    expect(out.not_assessed.map(item => item.id)).toContain('abstract-drawing-designation')
  })

  it('reports vague wording', () => {
    const out = validateSpecification({ text: VALID_SPEC + '约 10% 的实施例。' })
    const v = out.violations.find(x => x.rule === 'clarity')
    expect(v?.severity).toBe('warning')
    expect(v?.message).toContain('约')
  })

  it('reports where the vague wording is, so the warning can be judged in place', () => {
    const text = '## 技术领域\n本发明涉及一种装置。\n## 具体实施方式\n本实施例中温度约为 60℃，时间为 2 小时。'
    const v = validateSpecification({ text }).violations.find(x => x.rule === 'clarity')
    expect(v?.line).toBe(4)
    expect(v?.matchedSentence).toBe('本实施例中温度约为 60℃，时间为 2 小时。')
  })

  it('does not treat 尽可能、不可能 or 可能性 as vague wording', () => {
    const text = '## 技术领域\n本发明涉及一种装置。\n## 具体实施方式\n应尽可能提高精度，不可能脱落，也不存在失效的可能性。'
    expect(validateSpecification({ text }).violations.find(x => x.rule === 'clarity')).toBeUndefined()
  })

  it('locates a hedge 可能 at its own line when an excluded 尽可能 appears earlier', () => {
    const text = '## 技术领域\n本发明涉及一种装置。\n## 具体实施方式\n应尽可能提高精度。\n所述温度可能为60℃。'
    const v = validateSpecification({ text }).violations.find(x => x.rule === 'clarity')
    expect(v?.line).toBe(5)
    expect(v?.matchedSentence).toBe('所述温度可能为60℃。')
  })

  it('reports where an unquantified effect statement is', () => {
    const text = '## 发明内容\n本发明显著提高了熬制效率，改善了药材利用率。\n## 具体实施方式\n实施例1：一种装置。'
    const v = validateSpecification({ text }).violations.find(x => x.rule === 'effect_data_quantified')
    expect(v?.line).toBe(2)
    expect(v?.matchedSentence).toContain('显著提高了熬制效率')
  })

  it('reports body figure references without a drawing section', () => {
    const text = '## 技术领域\n本发明涉及一种装置。\n## 背景技术\n背景。\n## 发明内容\n发明内容，如图1所示。\n## 具体实施方式\n实施例1：装置。'
    const out = validateSpecification({ text })
    const v = out.violations.find(x => x.rule === 'drawings')
    expect(v?.severity).toBe('warning')
    expect(v?.message).toContain('缺少附图说明章节')
  })

  it('reports a specification without embodiments', () => {
    const text = '## 技术领域\n本发明涉及一种装置。\n## 背景技术\n背景。\n## 发明内容\n发明内容。\n## 附图说明\n无附图。\n## 具体实施方式\n实施过程描述。'
    const out = validateSpecification({ text })
    const v = out.violations.find(x => x.rule === 'embodiments')
    expect(v?.severity).toBe('error')
  })

  it('counts 实施方式 wording as an embodiment while ignoring the 具体实施方式 heading', () => {
    const text = VALID_SPEC.replace('实施例1：', '实施方式1：').replace('本实施例', '本实施方式')
    const out = validateSpecification({ text })
    expect(out.violations.find(x => x.rule === 'embodiments')).toBeUndefined()
  })

  it('reports numeric-range endpoint and midpoint gaps', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n所述温度为20-90℃。' })
    const endpoints = out.violations.find(x => x.rule === 'numeric_range_endpoints')
    const midpoints = out.violations.find(x => x.rule === 'numeric_range_midpoint')
    expect(endpoints?.severity).toBe('error')
    expect(midpoints?.severity).toBe('warning')
  })

  it('does not report numeric ranges that appear only in 背景技术', () => {
    const text = VALID_SPEC.replace('现有检测装置存在精度不足的问题。', '现有检测装置适用温度为20-90℃。')
    const out = validateSpecification({ text })
    expect(out.violations.some(violation => violation.rule === 'numeric_range_endpoints')).toBe(false)
  })

  it('reports unquantified effect claims', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n所述装置效果显著提升。' })
    const v = out.violations.find(x => x.rule === 'effect_data_quantified')
    expect(v?.severity).toBe('warning')
  })

  it('reports missing chemical characterization for chemical domain', () => {
    const out = validateSpecification({ text: VALID_SPEC, tech_domain: 'chemical' })
    const v = out.violations.find(x => x.rule === 'chemical_characterization')
    expect(v?.severity).toBe('warning')
  })

  it('skips chemical characterization when any technique is present', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n经NMR表征。', tech_domain: 'chemical' })
    expect(out.violations.find(x => x.rule === 'chemical_characterization')).toBeUndefined()
  })

  it('skips chemical characterization for non-chemical domains', () => {
    const out = validateSpecification({ text: VALID_SPEC, tech_domain: 'mechanical' })
    expect(out.violations.find(x => x.rule === 'chemical_characterization')).toBeUndefined()
  })

  it('reports claim features missing from the specification', () => {
    const claims = '一种检测装置，其特征在于，包括所述壳体、所述传感器、所述支架。'
    const out = validateSpecification({ text: VALID_SPEC, claims })
    const v = out.violations.find(x => x.rule === 'claim_coverage')
    expect(v?.severity).toBe('error')
    expect(v?.message).toContain('2/3')
  })

  it('draftClaims 的独立权利要求特征进入 A26.4 覆盖检查', () => {
    const drafted = draftClaims({
      invention_name: '散热壳体',
      tech_domain: 'mechanical',
      technical_features: ['铝合金壳体', '螺栓', '传感器'],
    })
    const claims = drafted.claims.map(item => item.text).join('\n')
    const uncovered = validateSpecification({ text: '本发明涉及一种铝合金壳体。', claims })
    const v = uncovered.violations.find(x => x.rule === 'claim_coverage')
    expect(v).toBeDefined()
    expect(v?.message).toContain('螺栓')
    expect(v?.message).toContain('传感器')

    const covered = validateSpecification({ text: '本发明涉及一种铝合金壳体，包括螺栓和传感器。', claims })
    expect(covered.violations.find(x => x.rule === 'claim_coverage')).toBeUndefined()
  })

  it('runs the numeric-range checks on a range written with Chinese units', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n所述厚度为20毫米至90毫米。' })
    const v = out.violations.find(x => x.rule === 'numeric_range_endpoints')
    expect(v?.severity).toBe('error')
    expect(v?.message).toContain('20-90毫米')
  })

  it('treats the Chinese and Latin spellings of a unit as the same claim feature', () => {
    const claims = '一种检测装置，包括所述壳体、所述支架、所述电路，厚度为10mm。'
    const covered = validateSpecification({ text: VALID_SPEC + '\n壳体、支架、电路，厚度为10毫米。', claims })
    expect(covered.violations.find(x => x.rule === 'claim_coverage')).toBeUndefined()

    const uncovered = validateSpecification({ text: VALID_SPEC + '\n壳体、支架、电路，厚度为12毫米。', claims })
    const v = uncovered.violations.find(x => x.rule === 'claim_coverage')
    expect(v?.severity).toBe('warning')
    expect(v?.message).toContain('10mm')
  })
})

describe('numeric range helpers', () => {
  it('extracts numeric ranges and normalizes temperature units', () => {
    expect(extractNumericRanges('温度为20-90℃，压力为0.1-2MPa。')).toEqual([
      { min: 20, max: 90, unit: '°' },
      { min: 0.1, max: 2, unit: 'MPa' },
    ])
  })

  it('detects missing endpoints and midpoints', () => {
    const r = checkNumericRangeCoverage('温度为20-90℃。')
    expect(r.endpointMissing).toEqual([{ min: 20, max: 90, unit: '°' }])
    expect(r.midpointMissing).toEqual([{ min: 20, max: 90, unit: '°' }])
  })

  it('passes when endpoints and midpoint are present', () => {
    const r = checkNumericRangeCoverage('温度为20-90℃，优选20℃、60℃、90℃。')
    expect(r.endpointMissing).toEqual([])
    expect(r.midpointMissing).toEqual([])
  })

  it('recognizes the separators shared with the novelty track and still requires a trailing unit', () => {
    expect(extractNumericRanges('温度为20–90℃，压力为20到30MPa。')).toEqual([
      { min: 20, max: 90, unit: '°' },
      { min: 20, max: 30, unit: 'MPa' },
    ])
    expect(extractNumericRanges('重量比50-80')).toEqual([])
  })

  it('reads ranges and values written with Chinese units', () => {
    expect(extractNumericRanges('厚度为20毫米至90毫米。')).toEqual([{ min: 20, max: 90, unit: '毫米' }])
    expect(checkNumericRangeCoverage('厚度为20毫米至90毫米。')).toEqual({
      endpointMissing: [{ min: 20, max: 90, unit: '毫米' }],
      midpointMissing: [{ min: 20, max: 90, unit: '毫米' }],
    })
    expect(checkNumericRangeCoverage('厚度为20毫米至90毫米，优选20毫米、55毫米、90毫米。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
  })

  it('compares a Chinese-unit range with values written in the same unit in Latin letters', () => {
    const r = checkNumericRangeCoverage('厚度为20毫米至90毫米，优选20mm、55mm、90mm。')
    expect(r).toEqual({ endpointMissing: [], midpointMissing: [] })
  })

  it('converts mixed-unit ranges before endpoint and midpoint coverage (F-PAT-363)', () => {
    expect(extractNumericRanges('厚度为5mm至2cm。')).toEqual([{ min: 0.5, max: 2, unit: 'cm' }])
    expect(extractNumericRanges('质量为500g至1kg。')).toEqual([{ min: 0.5, max: 1, unit: 'kg' }])
    expect(extractNumericRanges('厚度为5cm至2m。')).toEqual([{ min: 0.05, max: 2, unit: 'm' }])
    expect(extractNumericRanges('厚度为5毫米至2厘米。')).toEqual([{ min: 0.5, max: 2, unit: '厘米' }])
    expect(extractNumericRanges('厚度为5cm至20mm。')).toEqual([])

    expect(checkNumericRangeCoverage('厚度为5mm至2cm，优选5mm、12.5mm、2cm。'))
      .toEqual({ endpointMissing: [], midpointMissing: [] })
    expect(checkNumericRangeCoverage('厚度为5mm至2cm，优选5mm、2cm。'))
      .toEqual({ endpointMissing: [], midpointMissing: [{ min: 0.5, max: 2, unit: 'cm' }] })
    expect(checkNumericRangeCoverage('厚度为20毫米至90毫米，优选2cm、5.5cm、9cm。'))
      .toEqual({ endpointMissing: [], midpointMissing: [] })
    expect(checkNumericRangeCoverage('压力为0.1-2MPa，优选100kPa、1000kPa、2MPa。'))
      .toEqual({ endpointMissing: [], midpointMissing: [] })
  })

  it('skips mixed-unit ranges that cannot be converted and keeps unknown unit case (F-PAT-363/F-PAT-364)', () => {
    expect(extractNumericRanges('参数为5mm至2kg。')).toEqual([])
    expect(extractNumericRanges('参数为5Pa至2mPa。')).toEqual([])
    expect(extractNumericRanges('浓度为5-10mM。')).toEqual([{ min: 5, max: 10, unit: 'mM' }])
    expect(extractNumericRanges('黏度为5-10mPa。')).toEqual([{ min: 5, max: 10, unit: 'mPa' }])
    expect(extractNumericRanges('湿度为50-80％。')).toEqual([{ min: 50, max: 80, unit: '%' }])
    expect(extractNumericRanges(`${'9'.repeat(400)}-${'9'.repeat(400)}℃。`)).toEqual([])
    expect(checkNumericRangeCoverage('浓度为5-10mM，优选5mm、7.5mm、10mm。')).toEqual({
      endpointMissing: [{ min: 5, max: 10, unit: 'mM' }],
      midpointMissing: [{ min: 5, max: 10, unit: 'mM' }],
    })
  })
})

describe('numeric range helpers · 带符号数值与完整单位（F-PAT-358 / F-PAT-365 / F-PAT-370）', () => {
  it('带符号的上下限与单值整体读出，连接符与负号互不吞掉', () => {
    expect(extractNumericRanges('温度为-20至40℃，优选-20℃、10℃、40℃。')).toEqual([{ min: -20, max: 40, unit: '°' }])
    expect(extractNumericRanges('温度为-5至-1℃。')).toEqual([{ min: -5, max: -1, unit: '°' }])
    expect(extractNumericRanges('变化量为−3%至3%。')).toEqual([{ min: -3, max: 3, unit: '%' }])
    expect(extractNumericRanges('变化量为－3%至3%。')).toEqual([{ min: -3, max: 3, unit: '%' }])
    expect(extractNumericRanges('变化量为+3%至+5%。')).toEqual([{ min: 3, max: 5, unit: '%' }])
    expect(extractNumericRanges('温度为-0.5至-0.1MPa。')).toEqual([{ min: -0.5, max: -0.1, unit: 'MPa' }])
    expect(extractNumericRanges('温度为20-90℃。')).toEqual([{ min: 20, max: 90, unit: '°' }])
  })

  it('范围外的负值示例不算端点或中点，负区间配齐示例后不报缺口', () => {
    expect(checkNumericRangeCoverage('温度为0-20℃，优选-10℃。')).toEqual({
      endpointMissing: [{ min: 0, max: 20, unit: '°' }],
      midpointMissing: [{ min: 0, max: 20, unit: '°' }],
    })
    expect(checkNumericRangeCoverage('温度为0-10℃，优选-10℃。')).toEqual({
      endpointMissing: [{ min: 0, max: 10, unit: '°' }],
      midpointMissing: [{ min: 0, max: 10, unit: '°' }],
    })
    expect(checkNumericRangeCoverage('温度为-20至40℃，优选-20℃、10℃、40℃。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
    expect(checkNumericRangeCoverage('温度为-5至-1℃，优选-5℃、-3℃、-1℃。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
  })

  it('复合单位整体读出并按自身比较，不被简单单位示例满足', () => {
    expect(extractNumericRanges('浓度为1-5mol/L。')).toEqual([{ min: 1, max: 5, unit: 'mol/L' }])
    expect(extractNumericRanges('剂量为5-10mg/kg。')).toEqual([{ min: 5, max: 10, unit: 'mg/kg' }])
    expect(extractNumericRanges('黏度为1-5mPa·s。')).toEqual([{ min: 1, max: 5, unit: 'mPa·s' }])
    expect(formatRange({ min: 1, max: 5, unit: 'mol/L' })).toBe('1-5mol/L')
    expect(formatRange({ min: 20, max: 90, unit: '°F' })).toBe('20-90°F')
    expect(checkNumericRangeCoverage('浓度为1-5mol/L，优选1mol/L、3mol/L、5mol/L。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
    expect(checkNumericRangeCoverage('浓度为1-5mol/L，优选1mol、3mol、5mol。')).toEqual({
      endpointMissing: [{ min: 1, max: 5, unit: 'mol/L' }],
      midpointMissing: [{ min: 1, max: 5, unit: 'mol/L' }],
    })
    expect(checkNumericRangeCoverage('浓度为1-5mol/L，优选1mg/L、3mg/L、5mg/L。')).toEqual({
      endpointMissing: [{ min: 1, max: 5, unit: 'mol/L' }],
      midpointMissing: [{ min: 1, max: 5, unit: 'mol/L' }],
    })
    expect(checkNumericRangeCoverage('温度为20-90°F，优选20℃、55℃、90℃。')).toEqual({
      endpointMissing: [{ min: 20, max: 90, unit: '°F' }],
      midpointMissing: [{ min: 20, max: 90, unit: '°F' }],
    })
  })

  it('摄氏度范围与单值参与覆盖判定，并与 ℃ 写法互相换算', () => {
    expect(extractNumericRanges('温度为20摄氏度至90摄氏度。')).toEqual([{ min: 20, max: 90, unit: '摄氏度' }])
    expect(checkNumericRangeCoverage('温度为20摄氏度至90摄氏度。')).toEqual({
      endpointMissing: [{ min: 20, max: 90, unit: '摄氏度' }],
      midpointMissing: [{ min: 20, max: 90, unit: '摄氏度' }],
    })
    expect(checkNumericRangeCoverage('温度为20摄氏度至90摄氏度，优选20摄氏度、55摄氏度、90摄氏度。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
    expect(checkNumericRangeCoverage('温度为20摄氏度至90摄氏度，优选20℃、55℃、90℃。')).toEqual({
      endpointMissing: [],
      midpointMissing: [],
    })
  })

  it('带负号的范围渲染不与连接符混淆', () => {
    expect(formatRange({ min: -20, max: 40, unit: '°' })).toBe('-20至40℃')
    expect(formatRange({ min: -5, max: -1, unit: '°' })).toBe('-5至-1℃')
    expect(formatRange({ min: 20, max: 90, unit: '°' })).toBe('20-90℃')
  })
})

/**
 * 同一句专利文本会同时进入两条生产路径：本包的 validate_specification 与
 * patent-core 的新颖性数值范围核验。每条用例断言两侧读出同一个区间；
 * `specSideRequiresUnit` 是唯一保留的规则差异——规格校验要求尾随单位（它要用同单位的
 * 单值比对端点与中点），因此缺单位的写法只由新颖性侧读出区间。
 */
const SHARED_VOCABULARY_CASES: ReadonlyArray<{
  text: string
  min: number
  max: number
  unit: string
  specSideRequiresUnit: boolean
}> = [
  { text: '温度 20℃ 至 90℃', min: 20, max: 90, unit: '°', specSideRequiresUnit: false },
  { text: '20℃至90℃', min: 20, max: 90, unit: '°', specSideRequiresUnit: false },
  { text: '厚度 5mg-10mg', min: 5, max: 10, unit: 'mg', specSideRequiresUnit: false },
  { text: '宽度 10mm~20mm', min: 10, max: 20, unit: 'mm', specSideRequiresUnit: false },
  { text: '厚度 20毫米至90毫米', min: 20, max: 90, unit: '毫米', specSideRequiresUnit: false },
  { text: '厚度 1-3mm', min: 1, max: 3, unit: 'mm', specSideRequiresUnit: false },
  { text: '温度为20–90℃', min: 20, max: 90, unit: '°', specSideRequiresUnit: false },
  { text: '压力为20到30MPa', min: 20, max: 30, unit: 'MPa', specSideRequiresUnit: false },
  { text: '温度 25°c至30°c', min: 25, max: 30, unit: '°', specSideRequiresUnit: false },
  { text: '成功率约70%—75%', min: 70, max: 75, unit: '%', specSideRequiresUnit: false },
  { text: '温度 20℃至90', min: 20, max: 90, unit: '°', specSideRequiresUnit: true },
  { text: '重量比 50-80', min: 50, max: 80, unit: '', specSideRequiresUnit: true },
]

describe('numeric range vocabulary shared with the novelty track', () => {
  it('reads one identical interval per text on both paths', () => {
    for (const { text, min, max, unit, specSideRequiresUnit } of SHARED_VOCABULARY_CASES) {
      const novelty = extractNumericFindings(text).filter(finding => !finding.isPoint)
      expect(novelty, text).toHaveLength(1)
      expect(novelty[0], text).toMatchObject({ lower: min, upper: max, isPoint: false })
      // 新颖性侧把拉丁单位统一为小写（`extractUnit` 的既有行为），故按小写比对。
      expect(novelty[0]?.unit, text).toBe(unit.toLowerCase())

      expect(extractNumericRanges(text), text)
        .toEqual(specSideRequiresUnit ? [] : [{ min, max, unit }])
    }
  })
})

describe('effect quantification', () => {
  it('flags unquantified effect sentences', () => {
    expect(checkEffectQuantification('所述装置效果显著提升。')).toEqual(['所述装置效果显著提升'])
    expect(checkEffectQuantification('所述装置效果提升了20%。')).toEqual([])
  })

  it('does not flag negated or retracted effect statements (F-PAT-375)', () => {
    expect(checkEffectQuantification('本发明没有显著提高检测精度。')).toEqual([])
    expect(checkEffectQuantification('本发明未显著改善检测精度。')).toEqual([])
    expect(checkEffectQuantification('本发明未能有效降低误报率。')).toEqual([])
    expect(checkEffectQuantification('本发明显著提高检测精度并不成立。')).toEqual([])
    expect(checkEffectQuantification('不利于显著提高检测精度。')).toEqual([])
    expect(checkEffectQuantification('现有技术没有显著提高检测精度。')).toEqual([])
    expect(checkEffectQuantification('本发明显著提高了检测精度。')).toEqual(['本发明显著提高了检测精度'])
    expect(checkEffectQuantification('本发明显著提高检测精度 20%。')).toEqual([])
    expect(checkEffectQuantification('本发明并非不能显著提高检测精度。')).toEqual(['本发明并非不能显著提高检测精度'])
  })

  it('validateSpecification skips negated effect statements (F-PAT-375)', () => {
    const text = '## 技术领域\n本发明涉及一种检测装置。\n## 背景技术\n现有技术没有显著提高检测精度。\n## 发明内容\n本发明要解决现有检测装置精度不足的技术问题。本发明提供一种高精度检测装置。本发明的有益效果是：与现有技术相比，检测精度提高20%。\n## 具体实施方式\n实施例1：本实施例提供一种检测装置。'
    expect(validateSpecification({ text }).violations.some(x => x.rule === 'effect_data_quantified')).toBe(false)
  })
})

describe('chemical characterization', () => {
  it('returns the fully-missing characterization terms', () => {
    const missing = checkChemicalCharacterization('经NMR和MS表征。')
    expect(missing).not.toContain('NMR')
    expect(missing).not.toContain('MS')
    expect(checkChemicalCharacterization('')).toHaveLength(21)
  })
})

describe('claim feature extraction', () => {
  it('dedupes features and filters generic terms', () => {
    const features = extractClaimFeatures('所述壳体与所述壳体连接，还包括所述装置。')
    expect(features).toContain('壳体')
    expect(features).not.toContain('装置')
  })

  it('reads the enumerated features of an independent claim', () => {
    const features = extractClaimFeatures('一种装置，其特征在于，包括：铝合金壳体；螺栓；传感器。')
    expect(features).toEqual(['铝合金壳体', '螺栓', '传感器'])
  })

  it('skips method steps and out-of-range candidates in an enumerated list', () => {
    expect(extractClaimFeatures('一种方法，其特征在于，包括：获取待识别图像；输出识别结果。')).toEqual([])
    expect(extractClaimFeatures('一种装置，其特征在于，包括：轴。')).toEqual([])
    expect(extractClaimFeatures('一种装置，其特征在于，包括：甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥甲乙甲。')).toEqual([])
    expect(extractClaimFeatures('一种装置，其特征在于，包括：ABC。')).toEqual([])
    expect(extractClaimFeatures('一种装置，其特征在于，包括：A2 型壳体。')).toEqual([])
  })

  it('权项数值保留符号与完整单位 token，连接符不读成负号（F-PAT-358 / F-PAT-365）', () => {
    expect(extractClaimFeatures('1. 一种装置，其特征在于，厚度为-5mm。')).toContain('-5mm')
    expect(extractClaimFeatures('1. 一种装置，其特征在于，厚度为−5mm。')).toContain('-5mm')
    expect(extractClaimFeatures('1. 一种装置，其特征在于，浓度为5mol/L。')).toContain('5mol/L')
    expect(extractClaimFeatures('1. 一种装置，其特征在于，剂量为7mg/kg。')).toContain('7mg/kg')
    const range = extractClaimFeatures('1. 一种装置，其特征在于，黏度为1-5mPa·s。')
    expect(range).toContain('5mPa·s')
    expect(range).not.toContain('-5mPa·s')
  })

  it('说明书里的正值或简单单位不能覆盖权项里的负值或复合单位', () => {
    expect(checkClaimCoverage('1. 一种装置，其特征在于，厚度为-5mm。', '厚度为5mm。').missing).toContain('-5mm')
    expect(checkClaimCoverage('1. 一种装置，其特征在于，浓度为5mol/L。', '浓度为5mol。').missing).toContain('5mol/L')
    expect(checkClaimCoverage('1. 一种装置，其特征在于，剂量为7mg/kg。', '剂量为7mg。').missing).toContain('7mg/kg')
    expect(checkClaimCoverage('1. 一种装置，其特征在于，浓度为5mol/L。', '浓度为5mol/L。').missing).toEqual([])
    expect(checkClaimCoverage('1. 一种装置，其特征在于，厚度为-5mm。', '厚度为-5mm。').missing).toEqual([])
  })
})

describe('figure mark consistency', () => {
  const FIGURE_SPEC = '## 技术领域\n本发明涉及一种装置。\n## 背景技术\n背景。\n## 发明内容\n内容。\n## 附图说明\n图1是结构示意图；图中：1-壳体；2-缓冲层；\n## 具体实施方式\n实施例1：如图1所示。'

  it('reports missing and dangling figure marks', () => {
    const figures = [{ usable: true, components: [{ refNumber: '1' }, { refNumber: '3' }] }]
    const out = validateSpecification({ text: FIGURE_SPEC, figure_analysis: figures })
    const missing = out.violations.find(x => x.rule === 'figure_mark_consistency' && x.severity === 'warning')
    const dangling = out.violations.find(x => x.rule === 'figure_mark_consistency' && x.severity === 'error')
    expect(missing?.message).toContain('3')
    expect(dangling?.message).toContain('2')
  })

  it('reports a mark dangling when it is only registered in the numeral table', () => {
    const figures = [{ usable: true, components: [{ refNumber: '1' }, { refNumber: '3' }] }]
    const out = validateSpecification({
      text: FIGURE_SPEC,
      figure_analysis: figures,
      numeral_table: [{ numeral: '2' }],
    })
    const dangling = out.violations.find(x => x.rule === 'figure_mark_consistency' && x.severity === 'error')
    expect(dangling?.message).toContain('2')
  })

  it('accepts an unmodified analyze_patent_figure result through the parameter schema', () => {
    const analysis = {
      imagePath: 'fig1.png',
      figureNumber: 1,
      figureType: 'structure',
      overallDescription: '一种装置的主视图',
      components: [{ refNumber: '1', name: '壳体', kind: 'mechanical', description: '外壳' }],
      connections: [{ source: '1', target: '1', kind: 'connects', description: '固定连接' }],
      figureDescription: '图1是结构示意图。',
      confidence: 0.9,
      warnings: [],
      usable: true,
      modelUsed: 'provider/model',
      drawingStatus: 'proposal',
    }
    expect(validateArgs(
      { figure_analysis: FIGURE_ANALYSIS_INPUT_SCHEMA },
      { figure_analysis: [analysis] },
    )).toEqual([])
  })

  it('merges the drawing description with the analysis figure numbers', () => {
    const text = '## 附图说明\n图1是结构示意图；图2是剖视图。\n## 具体实施方式\n实施例1。'
    expect(knownFigureNumbers(text, [{ usable: true, figureNumber: 1 }])).toEqual([1, 2])
  })

  it('reads a full-width figure number', () => {
    expect(parseFigureNumber('１')).toBe(1)
    expect(knownFigureNumbers('## 附图说明\n图１是结构示意图。')).toEqual([1])
  })

  it('does not read a step ordinal or a measurement as a mark', () => {
    for (const body of ['第1步，将材料加热至10℃。', '步骤1：将材料加热至10毫米。']) {
      const text = `## 技术领域\n本发明涉及一种装置。\n## 附图说明\n图1是结构示意图；图中：1-壳体；10-底座；\n## 具体实施方式\n${body}`
      const violations = checkFigureMarkConsistency(text, [
        { usable: true, components: [{ refNumber: '1' }, { refNumber: '10' }] },
      ])
      const unmentioned = violations.find(v =>
        v.rule === 'figure_mark_consistency' && v.severity === 'warning' && v.message.includes('未在说明书正文'))
      expect(unmentioned?.message).toContain('1')
      expect(unmentioned?.message).toContain('10')
    }
  })

  it('counts a mark at the end of the text as mentioned', () => {
    const text = '## 附图说明\n图1是结构示意图；图中：1-壳体；\n## 具体实施方式\n参见1'
    const violations = checkFigureMarkConsistency(text, [
      { usable: true, components: [{ refNumber: '1' }] },
    ])
    expect(violations.some(v => v.message.includes('未在说明书正文'))).toBe(false)
  })

  it('counts a mark followed by ordinary text as mentioned', () => {
    const text = '## 附图说明\n图1是结构示意图；图中：1-壳体；\n## 具体实施方式\n壳体1与底座固定连接。'
    const violations = checkFigureMarkConsistency(text, [
      { usable: true, components: [{ refNumber: '1' }] },
    ])
    expect(violations.some(v => v.message.includes('未在说明书正文'))).toBe(false)
  })

  it('warns when figures are unusable', () => {
    const figures = [{ usable: false, components: [] }]
    const out = checkFigureMarkConsistency(FIGURE_SPEC, figures)
    expect(out[0]?.message).toContain('不可用')
  })

  it('does not call a mark dangling when its figure was not analysed', () => {
    // 图2 的分析结果不可用：它的标号 9 没有被读出来，但这不等于图面上没有 9。
    const figures = [
      { usable: true, components: [{ refNumber: '1' }] },
      { usable: false, components: [{ refNumber: '9' }] },
    ]
    const text = '## 附图说明\n图1是结构示意图；图中：1-壳体；9-轴；\n## 具体实施方式\n实施例1：壳体1与轴9。'
    const out = checkFigureMarkConsistency(text, figures, '一种装置，包括壳体（1）和轴（9）。')
    expect(out.map(v => v.severity)).not.toContain('error')
    expect(out.map(v => v.message).join('\n')).toContain('不可用')
  })

  it('图面标号未在正文与权利要求中提及时报 warning', () => {
    const figures = [{ usable: true, components: [{ refNumber: '100' }] }]
    const text = '## 附图说明\n图1是结构示意图；图中：100-壳体；\n## 具体实施方式\n实施例1：装置包括壳体。'
    const out = checkFigureMarkConsistency(text, figures)
    expect(out.map(v => v.message).join('\n')).toContain('100 未在说明书正文')
  })

  it('正文提及标号时不报缺失；数字串中的标号不误判', () => {
    const figures = [{ usable: true, components: [{ refNumber: '100' }] }]
    const text = '## 附图说明\n图1是结构示意图；图中：100-壳体；\n## 具体实施方式\n实施例1：壳体100固定连接。'
    expect(checkFigureMarkConsistency(text, figures)).toEqual([])
    const noise = '## 附图说明\n图1是结构示意图；图中：100-壳体；\n## 具体实施方式\n实施例1：容量2100毫升。'
    expect(checkFigureMarkConsistency(noise, figures).map(v => v.message).join('\n')).toContain('未在说明书正文')
  })

  it('权利要求括号标号必须在图面存在，标号提取去重', () => {
    expect(extractClaimMarks('一种装置，包括壳体（100）和盖体(102)，所述壳体（100）……')).toEqual(['100', '102'])
    expect(extractClaimMarks('一种方法，包括步骤（1）和壳体（10）。')).toEqual(['10'])
    expect(extractClaimMarks(undefined)).toEqual([])
    expect(extractClaimMarks('')).toEqual([])
    const figures = [{ usable: true, components: [{ refNumber: '100' }] }]
    const text = '## 附图说明\n图1是结构示意图；图中：100-壳体；\n## 具体实施方式\n实施例1：壳体100。'
    const out = checkFigureMarkConsistency(text, figures, '一种装置，包括壳体（100）和盖体（200）')
    expect(out.find(v => v.rule === 'claim_figure_mark_reference')?.message).toContain('200 在附图中不存在')
  })

  it('权利要求只在权项提及标号不能证明说明书正文提及', () => {
    const figures = [{ usable: true, components: [{ refNumber: '100' }, { refNumber: '200' }] }]
    const text = '## 附图说明\n图1是结构示意图；图中：100-壳体；200-盖体；\n## 具体实施方式\n实施例1：装置包括壳体。'
    const out = checkFigureMarkConsistency(text, figures, '一种装置，包括壳体（100）和盖体（200）。')
    const unmentioned = out.find(v =>
      v.rule === 'figure_mark_consistency' && v.message.includes('未在说明书正文'))
    expect(unmentioned?.message).toContain('100')
    expect(unmentioned?.message).toContain('200')
    expect(out.find(v => v.rule === 'claim_figure_mark_reference')).toBeUndefined()
  })
})

describe('checkSmilesValidity', () => {
  it('reports nothing when RDKit is unavailable (dsh default)', () => {
    expect(checkSmilesValidity('CC(=O)O', () => false)).toEqual([])
  })

  it('reports nothing even when an availability override is injected', () => {
    expect(checkSmilesValidity('CC(=O)O', () => true)).toEqual([])
  })
})

describe('computeSpecScore', () => {
  it('scores errors and warnings', () => {
    expect(computeSpecScore([])).toEqual({ passed: true, score: 1 })
    expect(computeSpecScore([{ rule: 'x', family: 'structure', severity: 'error', message: '' }])).toEqual({ passed: false, score: 0.75 })
    expect(computeSpecScore([{ rule: 'x', family: 'structure', severity: 'warning', message: '' }])).toEqual({ passed: true, score: 0.9 })
  })
})

describe('renderSpecification', () => {
  it('renders pass and violation prose', () => {
    expect(renderSpecification({
      passed: true,
      score: 1,
      formalBlockingPassed: true,
      draftDigest: 'draft-digest',
      violations: [],
      not_assessed: [],
      evaluated: [],
    })).toContain('通过')
    const fail = {
      passed: false,
      score: 0.75,
      formalBlockingPassed: false,
      draftDigest: 'draft-digest',
      violations: [{
        rule: 'sections',
        family: 'structure' as const,
        severity: 'error' as const,
        blocking: true,
        message: '缺少必要章节',
        suggestion: '请补充',
      }],
      not_assessed: [],
      evaluated: [],
    }
    expect(renderSpecification(fail)).toContain('未通过')
    expect(renderSpecification(fail)).toContain('请补充')
    expect(renderSpecification(fail)).toContain('正式提交阻断：未通过（1 项阻断）')
    expect(renderSpecification(fail)).toContain('[阻断]')
  })

  it('renders the evaluated-input identity', () => {
    const out = renderSpecification({
      passed: true,
      score: 1,
      formalBlockingPassed: true,
      draftDigest: 'draft-digest',
      violations: [],
      not_assessed: [],
      evaluated: [{ field: 'text', chars: 12164, digest: '3f9a2c1b' }],
    })
    expect(out).toContain('评估输入: text 12164 字 · 3f9a2c1b')
  })
})

describe('createValidateSpecificationTool', () => {
  it('returns the validate_specification tool definition', async () => {
    const tool = createValidateSpecificationTool()
    expect(tool.name).toBe('validate_specification')
    expect(typeof tool.execute).toBe('function')
    expect(typeof tool.output.render).toBe('function')
    const value = await tool.execute({ text: VALID_SPEC, patent_type: 'invention' }, {} as never)
    expect(value).toMatchObject({
      passed: true,
      score: 1,
      violations: [],
    })
    const evaluated = (value as { evaluated?: Array<{ field?: string; chars?: number; digest?: string }> }).evaluated ?? []
    expect(evaluated.map(item => ({ field: item.field, chars: item.chars }))).toEqual(expect.arrayContaining([
      { field: 'text', chars: VALID_SPEC.length },
      { field: 'draft', chars: VALID_SPEC.length },
    ]))
    expect(evaluated.every(item => typeof item.digest === 'string' && item.digest.startsWith('sha256:'))).toBe(true)
    const output = value as { not_assessed: unknown[] }
    expect(output.not_assessed.length).toBeGreaterThan(0)
  })

  it('renders model-facing text', () => {
    const tool = createValidateSpecificationTool()
    const blocks = tool.output.render({}, {
      passed: true,
      score: 1,
      formalBlockingPassed: true,
      draftDigest: 'draft-digest',
      violations: [],
      not_assessed: [],
      evaluated: [],
    })
    // vitest asymmetric matcher is typed any; the literal text field holds the matcher object
    const textMatcher = expect.stringContaining('通过') as string
    expect(blocks).toEqual([{ type: 'text', text: textMatcher }])
  })

  it('wires the injectable isRdkitAvailable dependency', async () => {
    let called = false
    const tool = createValidateSpecificationTool({ isRdkitAvailable: () => { called = true; return false } })
    await tool.execute({ text: VALID_SPEC }, {} as never)
    expect(called).toBe(true)
  })

  it('validates without a text field', () => {
    const out = validateSpecification({ title: '一种装置' })
    const v = out.violations.find(x => x.rule === 'sections')
    expect(v?.message).toContain('text 为空')
  })

  it('rejects a call with no text and a blank text as argument errors instead of reporting a pass', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.tools.register(createValidateSpecificationTool())

    const missing = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('spec-missing-text'),
      name: 'validate_specification',
      arguments: {},
    })
    expect(missing.isError).toBe(true)
    expect(missing.error?.info).toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })

    const blank = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('spec-blank-text'),
      name: 'validate_specification',
      arguments: { text: ' \n\t ' },
    })
    expect(blank.isError).toBe(true)
    expect(blank.error?.info).toMatchObject({ name: 'PatentToolError', code: 'invalid_tool_input' })
    expect(JSON.stringify(blank.content)).toContain('text 为空')
  })
})

describe('numeric range edge cases', () => {
  it('drops reversed ranges and keeps non-temperature units in the endpoint report', () => {
    const ranges = extractNumericRanges('温度90-20℃，压力为0.1-2MPa。')
    expect(ranges).toEqual([{ min: 0.1, max: 2, unit: 'MPa' }])
    const out = validateSpecification({ text: VALID_SPEC + '\n温度90-20℃，压力为0.1-2MPa。' })
    const v = out.violations.find(x => x.rule === 'numeric_range_endpoints')
    expect(v?.message).toContain('0.1-2MPa')
    expect(v?.message).not.toContain('20-90')
  })

  it('treats an overflowing number as not finite', () => {
    const coverage = checkNumericRangeCoverage('9'.repeat(400) + '℃')
    expect(coverage.endpointMissing).toEqual([])
  })

  it('evaluates both endpoint operands when values miss the range min', () => {
    const covered = checkNumericRangeCoverage('温度为20-90℃，优选30℃、50℃。')
    expect(covered.endpointMissing).toHaveLength(1)
    expect(covered.midpointMissing).toEqual([])
    const both = checkNumericRangeCoverage('温度为20-90℃，优选20℃、60℃、90℃。')
    expect(both.endpointMissing).toEqual([])
  })
})

describe('figure mark consistency edge cases', () => {
  const NO_DRAWING_SPEC = '## 技术领域\n本发明涉及一种装置。\n## 背景技术\n背景。\n## 发明内容\n内容。\n## 具体实施方式\n实施例1：装置。'

  it('accepts an empty figure analysis list', () => {
    expect(checkFigureMarkConsistency(VALID_SPEC, [])).toEqual([])
  })

  it('warns when the spec lacks a drawing section', () => {
    const figures = [{ usable: true, components: [{ refNumber: '1' }] }]
    const out = checkFigureMarkConsistency(NO_DRAWING_SPEC, figures)
    expect(out[0]?.message).toContain('缺少附图说明章节')
  })

  it('skips non-numeric marks and reports no missing or dangling marks', () => {
    const figures = [{ usable: true, components: [{ refNumber: '1' }, { refNumber: '2' }, { refNumber: 'U1' }] }]
    const text = '## 附图说明\n图1是结构示意图；图中：1-壳体；2-缓冲层；\n## 具体实施方式\n实施例1：壳体1与缓冲层2连接。'
    const out = checkFigureMarkConsistency(text, figures)
    expect(out).toEqual([])
  })

  it('flags a non-numeric mark in an unusable figure analysis', () => {
    const figures = [{ usable: false, components: [{ refNumber: 'x' }] }]
    const out = checkFigureMarkConsistency('## 附图说明\n图中：1-壳体；', figures)
    expect(out[0]?.severity).toBe('warning')
  })

  it('normalizes full-width marks listed in the drawing description', () => {
    const text = '## 附图说明\n图1是结构示意图；图中：１０-壳体；\n## 具体实施方式\n实施例1：壳体10。'
    const out = checkFigureMarkConsistency(text, [{ usable: true, components: [{ refNumber: '10' }] }])
    expect(out).toEqual([])
  })
})

describe('abstract and claim coverage edge cases', () => {
  it('accepts a requested summary figure that exists', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      abstract: '摘要内容。',
      abstract_figure_number: 1,
    })
    expect(out.violations.find(x => x.rule === 'abstract_drawing_number')).toBeUndefined()
  })

  it('reports a requested summary figure that does not exist', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      abstract: '摘要内容。',
      abstract_figure_number: 9,
    })
    const v = out.violations.find(x => x.rule === 'abstract_drawing_number')
    expect(v?.message).toContain('图9在附图中不存在')
    expect(v?.suggestion).toContain('核对附图说明')
  })

  it('reconciles the designated abstract figure with the analyzed figures', () => {
    const figures = [
      { figureNumber: 2, usable: true, components: [{ refNumber: '100' }] },
    ]
    // 附图说明与分析结果合并：说明里声明了图1，即使本次只分析了图2，图1 也属于本申请。
    expect(knownFigureNumbers('## 附图说明\n图1是结构示意图；图中：100-壳体；', figures)).toEqual([1, 2])
    expect(knownFigureNumbers('## 附图说明\n图1是主视图；图2是图1的剖视图；')).toEqual([1, 2])
    // 分析结果未带图号时退回「图N」提取。
    expect(knownFigureNumbers('## 附图说明\n图3是俯视图。', [{ usable: true, components: [] }])).toEqual([3])
    expect(knownFigureNumbers('## 技术领域\n本发明涉及一种装置。')).toEqual([])
    const out = validateSpecification({
      text: VALID_SPEC,
      abstract: '摘要内容。摘要附图为图2。',
      figure_analysis: figures,
    })
    expect(out.violations.filter(x => x.rule === 'abstract_drawing')).toEqual([])
  })

  it('keeps summary-figure readability and designation as not assessed', () => {
    const out = validateSpecification({ text: VALID_SPEC, abstract: '摘要内容。' })
    const ids = out.not_assessed.map(item => item.id)
    expect(ids).toContain('abstract-drawing-designation')
    expect(ids).toContain('drawing-legibility')
    // 缺少充分公开/概括范围实体报告时，A26.3 与 A26.4 概括范围必须列入未评估。
    expect(ids).toContain('enablement')
    expect(ids).toContain('claim-support-breadth')
    expect(out.not_assessed.find(item => item.id === 'enablement')?.reason).not.toContain('enablement_report')
    expect(out.not_assessed.find(item => item.id === 'claim-support-breadth')?.reason).not.toContain('claim_breadth_report')
  })

  it('lists SMILES validity as not assessed because RDKit is not bundled', () => {
    const chemical = validateSpecification({ text: VALID_SPEC, tech_domain: 'chemical' })
    expect(chemical.not_assessed.map(item => item.id)).toContain('smiles-validity')
    expect(renderSpecification(chemical)).toContain('smiles-validity')
    const mechanical = validateSpecification({ text: VALID_SPEC })
    expect(mechanical.not_assessed.map(item => item.id)).not.toContain('smiles-validity')
    const mentioned = validateSpecification({ text: `${VALID_SPEC}\nSMILES: CCO` })
    expect(mentioned.not_assessed.map(item => item.id)).toContain('smiles-validity')
  })

  it('含算法表述但未声明 tech_domain=software 时显式列为未评估', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      claims: '1. 一种反向传播算法，其特征在于，包括：计算输出误差。',
    })
    const ids = out.not_assessed.map(item => item.id)
    expect(ids).toContain('software-domain-rules')
    // 声明软件域后不再列为未评估，并实际跑软件规则
    const scoped = validateSpecification({
      text: VALID_SPEC,
      claims: '1. 一种反向传播算法，其特征在于，包括：计算输出误差。',
      tech_domain: 'software',
    })
    expect(scoped.not_assessed.map(item => item.id)).not.toContain('software-domain-rules')
    expect(scoped.violations.some(violation => violation.rule === 'software_algorithm_subject')).toBe(true)
    // 无算法表述的机械文本不列入
    expect(validateSpecification({ text: VALID_SPEC }).not_assessed.map(item => item.id)).not.toContain('software-domain-rules')
  })

  it('records upstream enablement and claim-breadth reports as evaluated inputs', () => {
    const report = '充分公开实体判定（A26.3）：通过'
    const breadth = '权利要求概括范围判定（A26.4）：通过'
    const out = validateSpecification({
      text: VALID_SPEC,
      enablement_report: report,
      claim_breadth_report: breadth,
    })
    expect(out.evaluated.find(item => item.field === 'enablement_report')).toMatchObject({
      field: 'enablement_report',
      chars: report.length,
    })
    expect(out.evaluated.find(item => item.field === 'claim_breadth_report')).toMatchObject({
      field: 'claim_breadth_report',
      chars: breadth.length,
    })
    expect(out.not_assessed.map(item => item.id)).not.toContain('enablement')
    expect(out.not_assessed.map(item => item.id)).not.toContain('claim-support-breadth')
  })

  it('warns at 50% claim coverage and passes when fully covered', () => {
    const half = validateSpecification({
      text: VALID_SPEC + '\n壳体、支架。',
      claims: '一种装置，其特征在于，包括所述壳体、所述支架、所述电路、所述传感器。',
    })
    const coverage = half.violations.find(x => x.rule === 'claim_coverage')
    expect(coverage?.severity).toBe('warning')
    expect(coverage?.message).toContain('2/4')

    const full = validateSpecification({
      text: VALID_SPEC + '\n壳体、支架、电路、传感器。',
      claims: '一种装置，其特征在于，包括所述壳体、所述支架、所述电路、所述传感器。',
    })
    expect(full.violations.find(x => x.rule === 'claim_coverage')).toBeUndefined()
  })
})

describe('validateSpecification: 结构化权利要求（单一性 A31.1）', () => {
  const UNRELATED = [
    { number: 1, kind: 'independent' as const, preamble: '一种太阳能发电装置', characterized: '包括光伏板、逆变器和支架' },
    { number: 2, kind: 'independent' as const, preamble: '一种中药煎煮设备', characterized: '包括药罐、加热盘和温控器' },
  ]

  it('技术主题无关的独立权利要求 → error，未通过', () => {
    const out = validateSpecification({ text: VALID_SPEC, claim_units: UNRELATED })
    const unity = out.violations.find(v => v.rule === 'claim_unity')
    expect(unity?.severity).toBe('error')
    expect(unity?.section).toBe('权利要求书')
    expect(unity?.message).toContain('独立权利要求 1 与 2')
    expect(unity?.message).toContain('低于 60% 阈值')
    expect(unity?.suggestion).toContain('专利法第31条第1款')
    expect(out.passed).toBe(false)
  })

  it('技术关联度偏低但达阈值 → warning', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      claim_units: [
        {
          number: 1,
          kind: 'independent',
          preamble: '一种智能门锁',
          characterized: '包括锁体、指纹识别模块、控制模块和驱动电机，指纹识别模块采集指纹后由控制模块驱动电机开合锁体',
        },
        {
          number: 2,
          kind: 'independent',
          preamble: '一种智能门锁的指纹解锁方法',
          characterized: '通过指纹识别模块采集指纹，由控制模块比对指纹特征后驱动电机开合锁体',
        },
      ],
    })
    const unity = out.violations.find(v => v.rule === 'claim_unity')
    expect(unity?.severity).toBe('warning')
    expect(unity?.message).toContain('接近 60% 阈值')
  })

  it('单一性良好时不产生违规', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      claim_units: [
        { number: 1, kind: 'independent', preamble: '一种智能门锁', characterized: '包括锁体、指纹识别模块、控制模块和驱动电机' },
        {
          number: 2,
          kind: 'independent',
          preamble: '一种智能门锁',
          characterized: '包括锁体、指纹识别模块、控制模块、驱动电机和报警模块',
        },
        { number: 3, kind: 'dependent', preamble: '根据权利要求1所述的智能门锁', characterized: '报警模块为声光报警器' },
      ],
    })
    expect(out.violations.find(v => v.rule === 'claim_unity')).toBeUndefined()
  })

  it('claim_units 为空数组时不执行单一性检查', () => {
    const out = validateSpecification({ text: VALID_SPEC, claim_units: [] })
    expect(out.violations.find(v => v.rule === 'claim_unity')).toBeUndefined()
  })

  it('consumes derived claim_units and coverage_entries produced from a drafted claim set', () => {
    const drafted = draftClaims({
      invention_name: '检测装置',
      technical_features: ['壳体', '弹簧'],
      optional_features: ['所述壳体为矩形'],
    })
    const claims = drafted.claims.map(claim => `${String(claim.number)}. ${claim.text}`).join('\n')
    const spec = [
      '## 技术领域',
      '本发明涉及一种检测装置。',
      '## 背景技术',
      '现有检测装置存在精度不足的问题。',
      '## 发明内容',
      '本发明要解决现有检测装置精度不足的技术问题。',
      '本发明提供一种高精度检测装置。',
      '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
      '## 具体实施方式',
      '实施例1：本实施例提供一种检测装置，包括壳体和弹簧，所述壳体为矩形。',
    ].join('\n')
    const claimUnits = deriveClaimUnits(claims)
    const coverageEntries = deriveCoverageEntries(claims, spec)
    expect(claimUnits).toHaveLength(2)
    expect(coverageEntries).toHaveLength(2)
    const out = validateSpecification({
      text: spec,
      claims,
      claim_units: claimUnits,
      coverage_entries: coverageEntries,
    })
    expect(out.violations.find(v => v.rule === 'claim_coverage_gap')).toBeUndefined()
    expect(out.violations.find(v => v.rule === 'claim_unity')).toBeUndefined()
    expect(out.violations.find(v => v.rule === 'claim_embodiment_coverage')?.severity).not.toBe('error')
  })
})

describe('validateSpecification: 权项—实施例覆盖矩阵', () => {
  it('全部特征未获实施例支持 → error', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      coverage_entries: [{ claim_id: 'claim_1', features: ['导电涂层', '散热结构'], embodiment_refs: [] }],
    })
    const coverage = out.violations.find(v => v.rule === 'claim_embodiment_coverage')
    expect(coverage?.severity).toBe('error')
    expect(coverage?.section).toBe('具体实施方式')
    expect(coverage?.message).toContain('权利要求 claim_1 的 2/2 项特征未获实施例支持：导电涂层、散热结构')
    expect(out.passed).toBe(false)
  })

  it('部分特征未获支持 → warning 并列出未覆盖特征', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      coverage_entries: [
        { claim_id: 'claim_2', features: ['导电涂层', '散热结构'], embodiment_refs: ['实施例1记载导电涂层采用石墨烯'] },
      ],
    })
    const coverage = out.violations.find(v => v.rule === 'claim_embodiment_coverage')
    expect(coverage?.severity).toBe('warning')
    expect(coverage?.message).toContain('1/2')
    expect(coverage?.message).toContain('散热结构')
  })

  it('全部特征获支持时不产生违规', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      coverage_entries: [
        { claim_id: 'claim_1', features: ['导电涂层'], embodiment_refs: ['实施例1记载导电涂层采用石墨烯'] },
      ],
    })
    expect(out.violations.find(v => v.rule === 'claim_embodiment_coverage')).toBeUndefined()
  })

  it('条目编号非法 → 逐条报错而不是静默丢弃', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      coverage_entries: [{ claim_id: 'claim_x', features: ['导电涂层'], embodiment_refs: ['导电涂层'] }],
    })
    const entry = out.violations.find(v => v.rule === 'claim_coverage_entry')
    expect(entry?.severity).toBe('error')
    expect(entry?.message).toContain('claim_x')
    expect(entry?.message).toContain('claim id 格式非法')
    expect(out.violations.find(v => v.rule === 'claim_embodiment_coverage')).toBeUndefined()
  })

  it('claim_units 提供时按最大权利要求编号约束覆盖条目编号', () => {
    const emptyUnits = validateSpecification({
      text: VALID_SPEC,
      claim_units: [],
      coverage_entries: [{ claim_id: 'claim_1', features: ['壳体'], embodiment_refs: ['壳体'] }],
    })
    expect(emptyUnits.violations.find(v => v.rule === 'claim_coverage_entry')?.message).toContain('claim 编号超出权利要求数量')

    const out = validateSpecification({
      text: VALID_SPEC,
      claim_units: [{ number: 1, kind: 'independent', preamble: '一种装置' }],
      coverage_entries: [{ claim_id: 'claim_7', features: ['壳体'], embodiment_refs: ['壳体'] }],
    })
    const entry = out.violations.find(v => v.rule === 'claim_coverage_entry')
    expect(entry?.message).toContain('claim 编号超出权利要求数量')

    const sparse = validateSpecification({
      text: VALID_SPEC,
      claim_units: [
        { number: 1, kind: 'independent', preamble: '一种装置' },
        { number: 3, kind: 'dependent', preamble: '根据权利要求 1 所述' },
      ],
      coverage_entries: [{ claim_id: 'claim_3', features: ['壳体'], embodiment_refs: ['壳体'] }],
    })
    expect(sparse.violations.find(v => v.rule === 'claim_coverage_entry')).toBeUndefined()
  })

  it('单一性取相似度最低的一对，三份独立权利要求逐个比较', () => {
    const violations = checkClaimSet({
      text: VALID_SPEC,
      claim_units: [
        { number: 1, kind: 'independent', preamble: '一种检测装置', characterized: '包括壳体' },
        { number: 2, kind: 'independent', preamble: '一种检测装置', characterized: '包括壳体' },
        { number: 3, kind: 'independent', preamble: '一种通信方法', characterized: '发送数据包' },
      ],
    })
    const unity = violations.find(v => v.rule === 'claim_unity')
    expect(unity?.message).toContain('独立权利要求 1 与 3')
  })

  it('条目缺少技术特征 → 按条目非法报出，不给覆盖率读数', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      coverage_entries: [{ claim_id: 'claim_1', features: [], embodiment_refs: ['实施例1记载导电涂层采用石墨烯'] }],
    })
    const entry = out.violations.find(v => v.rule === 'claim_coverage_entry')
    expect(entry?.message).toContain('未提供技术特征')
    expect(out.violations.find(v => v.rule === 'claim_embodiment_coverage')).toBeUndefined()
  })

  it('条目编号断档 → 报出缺失的权利要求编号', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      claim_units: [
        { number: 1, kind: 'independent', preamble: '一种装置' },
        { number: 2, kind: 'dependent', preamble: '根据权利要求 1' },
        { number: 3, kind: 'dependent', preamble: '根据权利要求 1' },
      ],
      coverage_entries: [
        { claim_id: 'claim_1', features: ['导电涂层'], embodiment_refs: ['实施例1记载导电涂层'] },
        { claim_id: 'claim_3', features: ['散热结构'], embodiment_refs: ['实施例2记载散热结构'] },
      ],
    })
    const gap = out.violations.find(v => v.rule === 'claim_coverage_gap')
    expect(gap?.severity).toBe('warning')
    expect(gap?.message).toContain('缺少权利要求 2')
  })
})

describe('renderSpecification with section and no suggestion', () => {
  it('renders section markers and bare lines', () => {
    const out = renderSpecification({
      passed: false,
      score: 0.9,
      formalBlockingPassed: false,
      draftDigest: 'draft-digest',
      violations: [
        { rule: 'sections', family: 'structure' as const, severity: 'error' as const, section: '摘要', message: '摘要过长', suggestion: '压缩' },
        { rule: 'clarity', family: 'description' as const, severity: 'warning' as const, message: '模糊表述' },
      ],
      not_assessed: [],
      evaluated: [],
    })
    expect(out).toContain('（摘要）')
    expect(out).toContain('压缩')
    expect(out).not.toContain('模糊表述（')
  })

  it('renders the locator when a violation carries one', () => {
    const out = renderSpecification({
      passed: false,
      score: 0.9,
      formalBlockingPassed: true,
      draftDigest: 'draft-digest',
      violations: [
        { rule: 'clarity', family: 'description' as const, severity: 'warning' as const, message: '模糊表述：约', line: 12, matchedSentence: '本实施例中温度约为 60℃。' },
      ],
      not_assessed: [],
      evaluated: [],
    })
    expect(out).toContain('模糊表述：约（第 12 行「本实施例中温度约为 60℃。」）')
  })
})

describe('validateSpecification: 实用新型客体（A2.3）', () => {
  const METHOD_CLAIMS = '1. 一种螺栓的制造方法，其特征在于：包括热镦粗与搓丝。'

  it('实用新型 + 方法主题 → error，整体未通过', () => {
    const out = validateSpecification({ text: VALID_SPEC, claims: METHOD_CLAIMS, patent_type: 'utility_model' })
    const violation = out.violations.find(v => v.rule === 'utility_model_method_claim')
    expect(violation?.severity).toBe('error')
    expect(violation?.family).toBe('claims')
    expect(violation?.message).toContain('第 1 项权利要求')
    expect(out.passed).toBe(false)
  })

  it('同一份方法权要在发明申请下不报', () => {
    const out = validateSpecification({ text: VALID_SPEC, claims: METHOD_CLAIMS, patent_type: 'invention' })
    expect(out.violations.find(v => v.rule === 'utility_model_method_claim')).toBeUndefined()
  })

  it('实用新型 + 产品主题不报，组合物主题报错', () => {
    const product = validateSpecification({
      text: VALID_SPEC,
      claims: '1. 一种螺栓，其特征在于：包括螺栓本体与垫圈。',
      patent_type: 'utility_model',
    })
    expect(product.violations.find(v => v.rule === 'utility_model_method_claim')).toBeUndefined()
    expect(product.violations.find(v => v.rule === 'utility_model_composition')).toBeUndefined()

    const composition = validateSpecification({
      text: VALID_SPEC,
      claims: '1. 一种润滑脂组合物，其特征在于：由基础油与稠化剂组成。',
      patent_type: 'utility_model',
    })
    expect(composition.violations.find(v => v.rule === 'utility_model_composition')?.severity).toBe('error')
  })
})

describe('validateSpecification: 法源与图文标记（A3）', () => {
  const FIGURE_TEXT = [
    '## 技术领域',
    '本发明涉及一种装置。',
    '## 背景技术',
    '背景。',
    '## 发明内容',
    '内容。',
    '## 附图说明',
    '图1是结构示意图；图中：1-壳体；2-弹簧；3-盖板；',
    '## 具体实施方式',
    '实施例1：如图1所示，壳体1与弹簧2连接，盖板3盖合。',
  ].join('\n')
  const FIGURES = [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }, { refNumber: '2' }, { refNumber: '3' }] }]

  it('实用新型缺图引用细则第二十条第五款与指南第一部分第二章7.3', () => {
    const out = validateSpecification({ text: VALID_SPEC, patent_type: 'utility_model', has_drawings: false })
    const violation = out.violations.find(v => v.rule === 'utility_model_drawings')
    expect(violation?.message).toContain('《专利法实施细则》第二十条第五款')
    expect(violation?.message).toContain('实用新型专利申请说明书应当有表示要求保护的产品的形状、构造或者其结合的附图')
    expect(violation?.message).toContain('《专利审查指南》第一部分第二章 7.3')
    expect(violation?.message).not.toContain('第二十七条')
  })

  it('权项标号引用与技术特征的说明书支持分别报告', () => {
    const out = validateSpecification({
      text: FIGURE_TEXT,
      claims: '1. 一种装置，其特征在于，包括：铝合金壳体；弹簧；盖板；所述壳体（9）。',
      figure_analysis: FIGURES,
    })
    const reference = out.violations.find(v => v.rule === 'claim_figure_mark_reference')
    expect(reference?.severity).toBe('warning')
    expect(reference?.message).toContain('9 在附图中不存在')
    const support = out.violations.find(v => v.rule === 'claim_coverage')
    expect(support?.message).toContain('铝合金壳体')
    expect(reference?.rule).not.toBe(support?.rule)
  })

  it('权项未引用标号时不适用，技术特征支持仍单独检查', () => {
    const out = validateSpecification({
      text: FIGURE_TEXT,
      claims: '1. 一种装置，其特征在于，包括：铝合金壳体；弹簧；盖板。',
      figure_analysis: FIGURES,
    })
    expect(out.violations.find(v => v.rule === 'claim_figure_mark_reference')).toBeUndefined()
    expect(out.violations.find(v => v.rule === 'claim_coverage')?.message).toContain('铝合金壳体')
    expect(out.not_assessed.map(item => item.id)).not.toContain('claim-figure-marks')
  })

  it('权项全文缺失或标号写法不可靠时列为未评估', () => {
    const missing = validateSpecification({ text: FIGURE_TEXT, figure_analysis: FIGURES })
    const missingItem = missing.not_assessed.find(item => item.id === 'claim-figure-marks')
    expect(missingItem?.reason).toContain('未提供权利要求全文')
    expect(missingItem?.blocking).toBeUndefined()

    const unreliable = validateSpecification({
      text: FIGURE_TEXT,
      claims: '一种装置，包括壳体1。',
      figure_analysis: FIGURES,
    })
    const unreliableItem = unreliable.not_assessed.find(item => item.id === 'claim-figure-marks')
    expect(unreliableItem?.reason).toContain('未加括号')
    expect(unreliable.violations.find(v => v.rule === 'claim_figure_mark_reference')).toBeUndefined()
  })

  it('步骤号和物理量不作为附图标记提及', () => {
    const text = [
      '## 技术领域',
      '本发明涉及一种装置。',
      '## 背景技术',
      '背景。',
      '## 发明内容',
      '内容。',
      '## 附图说明',
      '图1是结构示意图；图中：1-壳体；10-底座；',
      '## 具体实施方式',
      '步骤1：将材料加热至10毫米。',
    ].join('\n')
    const out = validateSpecification({
      text,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }, { refNumber: '10' }] }],
    })
    const unmentioned = out.violations.find(v =>
      v.rule === 'figure_mark_consistency' && v.message.includes('未在说明书正文'))
    expect(unmentioned?.message).toContain('1')
    expect(unmentioned?.message).toContain('10')
  })
})

describe('validateSpecification: 带符号数值范围（F-PAT-358）', () => {
  it('负区间示例配齐时不出端点与中间值提示', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n所述温度为-20至40℃，优选-20℃、10℃、40℃。' })
    expect(out.violations.find(x => x.rule === 'numeric_range_endpoints')).toBeUndefined()
    expect(out.violations.find(x => x.rule === 'numeric_range_midpoint')).toBeUndefined()
  })

  it('负到负区间缺少端点示例时报 error，渲染不与连接符混淆', () => {
    const out = validateSpecification({ text: VALID_SPEC + '\n所述温度为-5至-1℃。' })
    const endpoints = out.violations.find(x => x.rule === 'numeric_range_endpoints')
    expect(endpoints?.severity).toBe('error')
    expect(endpoints?.message).toContain('-5至-1℃')
  })
})
