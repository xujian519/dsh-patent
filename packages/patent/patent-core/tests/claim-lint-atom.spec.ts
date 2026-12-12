import { describe, expect, it } from 'vitest'
import { ClaimLintHandler, claimLintAtom } from '../src/atoms/handlers/builtin/claim-lint.ts'
import type { ClaimLintFinding } from '../src/claim-lint/index.ts'

const handler = new ClaimLintHandler()

const findings = (out: Record<string, unknown>): ClaimLintFinding[] =>
  out.claim_lint_findings as ClaimLintFinding[]

const COMPLIANT_CLAIMS = [
  '1. 一种装置，包括壳体，其特征在于，所述壳体上设置有散热孔。',
  '2. 根据权利要求 1 所述的装置，其特征在于，所述散热孔为圆形。',
].join('\n')

describe('claim-lint atom', () => {
  it('声明以报告为主输出，分类为 gate', () => {
    expect(claimLintAtom.name).toBe('claim-lint')
    expect(claimLintAtom.category).toBe('gate')
    expect(claimLintAtom.outputSchema[0]).toBe('claim_lint_report')
    expect(claimLintAtom.inputSchema).toContain('claims_draft')
    expect(claimLintAtom.inputSchema).toContain('draft')
    expect(claimLintAtom.inputSchema).toContain('claims')
  })

  it('编号跳号时判定未通过', async () => {
    const out = await handler.execute({
      state: {
        claims_draft: [
          '1. 一种装置，包括壳体。',
          '3. 根据权利要求 1 所述的装置，其特征在于，所述壳体为金属。',
        ].join('\n'),
      },
    })
    expect(out.claim_lint_passed).toBe(false)
    expect(findings(out).some(finding => finding.rule === 'numbering')).toBe(true)
    expect(out.claim_lint_report).toContain('未通过')
  })

  it('多项从属以另一项多项从属为引用基础时命中规则', async () => {
    const out = await handler.execute({
      state: {
        claims_draft: [
          '1. 一种装置。',
          '2. 一种装置。',
          '3. 根据权利要求 1 或 2 所述的装置，其特征在于，还包括壳体。',
          '4. 根据权利要求 3 所述的装置，其特征在于，还包括转轴。',
          '5. 根据权利要求 3 或 4 所述的装置，其特征在于，还包括端盖。',
        ].join('\n'),
      },
    })
    const hits = findings(out).filter(finding => finding.rule === 'multiple-dependent')
    expect(hits.map(finding => finding.claim)).toEqual([5])
    expect(hits[0]?.basis).toContain('审查指南')
  })

  it('合规文本判定通过', async () => {
    const out = await handler.execute({ state: { claims_draft: COMPLIANT_CLAIMS } })
    expect(out.claim_lint_passed).toBe(true)
    expect(findings(out).filter(finding => finding.severity === 'error')).toEqual([])
    expect(out.claim_lint_report).toContain('检查对象：本次修改后的权利要求')
  })

  it('文档级缺陷在报告里按「全文」标注范围', async () => {
    const out = await handler.execute({
      state: { claims_draft: '## 对照表\n1. 一种装置，其特征在于，包括壳体。' },
    })
    expect(out.claim_lint_passed).toBe(false)
    expect(out.claim_lint_report).toContain('- [error] 全文｜non-claim-content')
  })

  it('缺少 claims_draft 时回退到 claims，并在报告中标明来源', async () => {
    const out = await handler.execute({ state: { claims: COMPLIANT_CLAIMS } })
    expect(out.claim_lint_report).toContain('claims 入参（可能是审查员引用的权利要求，非申请人文本）')
    expect(out.claim_lint_passed).toBe(true)
  })

  it('从答复正文抽取「修改后权利要求」段再检查，不把意见陈述当权项', async () => {
    const out = await handler.execute({
      state: {
        draft: [
          '一、总体立场',
          '请求驳回审查意见。',
          '',
          '修改后权利要求书：',
          '1. 一种装置，包括壳体。',
          '3. 根据权利要求 1 所述的装置，其特征在于，所述壳体为金属。',
          '',
          '二、本案事实',
          '对比文件 1 未公开散热孔。',
        ].join('\n'),
      },
    })
    expect(out.claim_lint_report).toContain('答复正文「修改后权利要求」段')
    expect(out.claim_lint_passed).toBe(false)
    expect(findings(out).some(finding => finding.rule === 'numbering')).toBe(true)
    expect(findings(out).some(finding => finding.rule === 'non-claim-content')).toBe(false)
  })

  it('（一）意见陈述 终止「修改后权利要求」段，不把意见陈述当权项', async () => {
    const out = await handler.execute({
      state: {
        draft: [
          '一、总体立场',
          '请求驳回审查意见。',
          '',
          '修改后权利要求书：',
          '1. 一种装置，包括壳体，其特征在于，所述壳体上设置有散热孔。',
          '（一）意见陈述',
          '对比文件 1 未公开所述散热孔，参见说明书第[0005]段。',
        ].join('\n'),
      },
    })
    expect(out.claim_lint_report).toContain('检查对象：答复正文「修改后权利要求」段')
    expect(out.claim_lint_passed).toBe(true)
    expect(findings(out).filter(finding => finding.severity === 'error')).toEqual([])
  })

  it('标题行带 Markdown 强调时仍能定位「权利要求全文」段', async () => {
    const out = await handler.execute({
      state: {
        draft: [
          '一、总体立场',
          '请求驳回审查意见。',
          '',
          '**权利要求全文**',
          '1. 一种装置，包括壳体。',
          '2. 根据权利要求 1 所述的装置，其特征在于，所述壳体为金属。',
          '',
          '三、本案事实',
          '对比文件 1 未公开散热孔。',
        ].join('\n'),
      },
    })
    expect(out.claim_lint_report).toContain('检查对象：答复正文「修改后权利要求」段')
    expect(findings(out).some(finding => finding.rule === 'non-claim-content')).toBe(false)
  })

  it('答复正文没有「修改后权利要求」段时记为未评估，不整篇当权项检查', async () => {
    const out = await handler.execute({
      state: {
        draft: [
          '一、总体立场',
          '请求驳回审查意见。',
          '2. 对比文件 1 未公开散热孔。',
        ].join('\n'),
        claims: COMPLIANT_CLAIMS,
      },
    })
    // 未修改权项是正常答复:写未评估报告,但不产生降级、也不写判定。
    expect(out._error).toBeUndefined()
    expect(String(out.claim_lint_report)).toContain('没有「修改后权利要求」段')
    expect('claim_lint_passed' in out).toBe(false)
  })

  it('claims_draft 存在时优先检查它，不看 claims', async () => {
    const out = await handler.execute({
      state: {
        claims_draft: COMPLIANT_CLAIMS,
        claims: '1. 一种装置。3. 根据权利要求 1 所述的装置。',
      },
    })
    expect(out.claim_lint_passed).toBe(true)
    expect(out.claim_lint_report).toContain('检查对象：本次修改后的权利要求')
  })

  it('两份文本都缺失时降级，不写入判定', async () => {
    const out = await handler.execute({ state: {} })
    expect(out._error).toBe('[claim-lint] 没有可检查的权利要求文本；答复未修改权项时属正常，检查结果记为未评估')
    expect('claim_lint_passed' in out).toBe(false)
    expect('claim_lint_report' in out).toBe(false)
  })
})
