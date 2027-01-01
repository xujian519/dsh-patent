import { describe, expect, it, afterEach } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { RuleSet } from '@deepseek-ai/dsh-patent-core'
import { EvidenceEngine, type EvidenceExternalInputs } from '@deepseek-ai/dsh-patent-core'
import { createRuleCheckTool, ruleWarningMessages, type RuleCheckOutput } from '../src/tool/rule-check.ts'
import { assetRulesRoot } from '@deepseek-ai/dsh-patent-rule'
import { createEvaluateEvidenceTool } from '../src/tool/evaluate-evidence.ts'
import { createClaimChartBuildTool } from '../src/tool/claim-chart-build.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  for (const t of tools) ctx.tools.register(t)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
}

describe('rule_check', () => {
  it('fails explicit electrical, domain, and full scopes when selected assets are missing (F-PAT-204)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-rule-check-assets-'))
    try {
      cpSync(assetRulesRoot(), root, { recursive: true })
      const ctx = await ctxWith(createRuleCheckTool({ rulesDir: root }))
      const pack = await execute(ctx, 'rule_check', { text: 'x', scope: 'pack' }, 'r-pack')
      expect(pack.isError).toBe(false)
      rmSync(join(root, 'patent', 'electrical-section-h.yaml'))
      const electrical = await execute(ctx, 'rule_check', { text: 'x', scope: 'patent-electrical' }, 'r-missing-elec')
      expect(electrical.isError).toBe(true)
      expect(text(electrical)).toContain('电学增强规则资产')

      rmSync(join(root, 'domains', 'mechanical'), { recursive: true, force: true })
      mkdirSync(join(root, 'domains', 'mechanical'), { recursive: true })
      const domain = await execute(ctx, 'rule_check', { text: 'x', scope: 'patent-mechanical' }, 'r-missing-domain')
      expect(domain.isError).toBe(true)
      expect(text(domain)).toContain('mechanical')

      rmSync(join(root, 'patent', 'current-law.yaml'))
      const full = await execute(ctx, 'rule_check', { text: 'x', scope: 'patent-full' }, 'r-missing-full')
      expect(full.isError).toBe(true)
      expect(text(full)).toContain('current-law.yaml')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails loud on an unknown scope (empty rule set)', async () => {
    const tool = createRuleCheckTool({ loader: () => ({ rules: [] }) })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: 'x', scope: 'bogus' }, 'r-1')
    expect(result.isError).toBe(true)
  })

  it('rejects blank text so a zero-byte call cannot stand in for a gate run', async () => {
    const tool = createRuleCheckTool({ loader: () => ({ rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }), synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    for (const [label, text] of [['r-blank-1', ''], ['r-blank-2', ' \n\t ']] as const) {
      const result = await execute(ctx, 'rule_check', { text, scope: 'patent' }, label)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('text 不能为空白')
    }
  })

  it('declares an optional caseId and rejects a blank value', async () => {
    const tool = createRuleCheckTool({ loader: () => ({ rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }), synonyms: () => new Map() })
    const parameters = tool.parameters as { properties?: Record<string, { type?: string; description?: string }>; required?: string[] }
    expect(parameters.properties?.caseId?.type).toBe('string')
    expect(parameters.properties?.caseId?.description).toContain('案卷')
    expect(parameters.required ?? []).not.toContain('caseId')
    const ctx = await ctxWith(tool)
    const accepted = await execute(ctx, 'rule_check', { text: '干净文本', scope: 'patent', caseId: '2026-UM-006_保温杯' }, 'r-case-1')
    expect(accepted.isError).toBe(false)
    const blank = await execute(ctx, 'rule_check', { text: '干净文本', scope: 'patent', caseId: '  ' }, 'r-case-2')
    expect(blank.isError).toBe(true)
    expect(JSON.stringify(blank.content)).toContain('caseId 不能为空白')
  })

  it('reports a degraded synonym asset instead of silently matching keywords', async () => {
    const warning = '未找到同义词资产（assets/rules/patent/synonyms.yaml），降级为纯关键词匹配'
    const tool = createRuleCheckTool({
      loader: () => ({
        rules: [{
          id: 'r-syn',
          name: '同义词规则',
          severity: 'major',
          action: 'warn',
          check: { type: 'synonym_match', requirements: [{ element: '创造性', keywords: ['创造性'] }] },
        }],
      }),
      synonymsAsset: () => ({ synonyms: new Map(), source: null, warnings: [warning] }),
    })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '本方案具备创造性。', scope: 'patent' }, 'r-asset-warning')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect((result.value as RuleCheckOutput).assetWarnings).toEqual([warning])
    expect(text(result)).toContain('资产警告')
    expect(text(result)).toContain('降级为纯关键词匹配')
  })

  it('maps rule validation issues to model-facing warning text', () => {
    expect(ruleWarningMessages([
      { source: 'a.yaml', message: '规则文件损坏' },
      { source: 'b.yaml', message: '缺少 legalBasis' },
    ])).toEqual(['规则文件损坏', '缺少 legalBasis'])
  })

  it('surfaces loader warnings instead of dropping them', async () => {
    const warning = '规则资产降级：domains/legal 目录缺失'
    const tool = createRuleCheckTool({
      loader: () => ({
        ruleSet: {
          rules: [{
            id: 'r-load',
            name: '加载警告规则',
            severity: 'minor',
            action: 'log',
            check: { type: 'synonym_match', requirements: [{ element: '创造性', keywords: ['创造性'] }] },
          }],
        },
        warnings: [warning],
      }),
    })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '本方案具备创造性。', scope: 'patent' }, 'r-load-warning')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect((result.value as RuleCheckOutput).assetWarnings).toEqual([warning])
    expect(text(result)).toContain('资产警告')
  })

  it('patent-mechanical scope adds the mechanical domain pack on top of the full assets', async () => {
    const tool = createRuleCheckTool()
    const ctx = await ctxWith(tool)
    // 语境锚点在、但缺「作用或技术效果」的分析 → MECH-INV-001 命中
    const hit = await execute(ctx, 'rule_check', { text: '对比文件1的压板与本申请的结构等效。', scope: 'patent-mechanical' }, 'r-mech-1')
    expect(hit.isError).toBe(false)
    if (hit.isError) throw new Error('expected success')
    expect(JSON.stringify(hit.value)).toContain('MECH-INV-001')

    // 不含等效/等同的文本不评估该规则
    const clean = await execute(ctx, 'rule_check', { text: '所述壳体设置在底座上，起到支撑作用。', scope: 'patent-mechanical' }, 'r-mech-2')
    expect(clean.isError).toBe(false)
    if (clean.isError) throw new Error('expected success')
    expect(JSON.stringify(clean.value)).not.toContain('MECH-INV-001')
  })

  it('patent-medical scope adds the medical-device domain pack on top of the full assets', async () => {
    const tool = createRuleCheckTool()
    const ctx = await ctxWith(tool)
    // 语境锚点在（用途特征）、但缺「对产品本身的影响」→ MED-INV-001 命中
    const hit = await execute(ctx, 'rule_check', { text: '区别特征仅在于用于治疗的用途特征。', scope: 'patent-medical' }, 'r-med-1')
    expect(hit.isError).toBe(false)
    if (hit.isError) throw new Error('expected success')
    expect(JSON.stringify(hit.value)).toContain('MED-INV-001')

    // 不含用途特征语境的文本不评估该规则
    const clean = await execute(ctx, 'rule_check', { text: '所述壳体设置在底座上，起到支撑作用。', scope: 'patent-medical' }, 'r-med-2')
    expect(clean.isError).toBe(false)
    if (clean.isError) throw new Error('expected success')
    expect(JSON.stringify(clean.value)).not.toContain('MED-INV-001')
  })

  it('patent-software scope adds the software domain pack on top of the full assets', async () => {
    const tool = createRuleCheckTool()
    const ctx = await ctxWith(tool)
    // 语境锚点在、但缺「技术效果」→ SOFT-INV-001 命中
    const hit = await execute(ctx, 'rule_check', { text: '本方案不属于智力活动规则，其技术问题与技术手段如下。', scope: 'patent-software' }, 'r-soft-1')
    expect(hit.isError).toBe(false)
    if (hit.isError) throw new Error('expected success')
    expect(JSON.stringify(hit.value)).toContain('SOFT-INV-001')

    // 三要素齐备 → 不命中
    const complete = await execute(ctx, 'rule_check', { text: '本方案不属于智力活动规则：技术问题为识别准确率低，技术手段为卷积神经网络，技术效果为准确率提升 3%。', scope: 'patent-software' }, 'r-soft-2')
    expect(complete.isError).toBe(false)
    if (complete.isError) throw new Error('expected success')
    expect(JSON.stringify(complete.value)).not.toContain('SOFT-INV-001')

    // 未讨论客体的文本不评估该规则
    const unrelated = await execute(ctx, 'rule_check', { text: '所述壳体设置在底座上，起到支撑作用。', scope: 'patent-software' }, 'r-soft-3')
    expect(unrelated.isError).toBe(false)
    if (unrelated.isError) throw new Error('expected success')
    expect(JSON.stringify(unrelated.value)).not.toContain('SOFT-INV-001')
  })

  it('patent-chemical scope adds the chemistry domain pack on top of the full assets', async () => {
    const tool = createRuleCheckTool()
    const ctx = await ctxWith(tool)
    // 保藏语境在，但缺保藏单位、日期与分类命名 → CHEM-DIS-001 命中
    const hit = await execute(ctx, 'rule_check', { text: '菌株已保藏，保藏编号为 CCTCC NO: C2024123。', scope: 'patent-chemical' }, 'r-chem-1')
    expect(hit.isError).toBe(false)
    if (hit.isError) throw new Error('expected success')
    expect(JSON.stringify(hit.value)).toContain('CHEM-DIS-001')

    // 四要素齐备 → 不命中
    const complete = await execute(ctx, 'rule_check', {
      text: '菌株保藏于中国典型培养物保藏中心，保藏日期 2024-01-01，保藏编号 CCTCC NO: C2024123，分类命名为 Escherichia coli。',
      scope: 'patent-chemical',
    }, 'r-chem-2')
    expect(complete.isError).toBe(false)
    if (complete.isError) throw new Error('expected success')
    expect(JSON.stringify(complete.value)).not.toContain('CHEM-DIS-001')

    // 未讨论保藏的文本不评估该规则
    const unrelated = await execute(ctx, 'rule_check', { text: '本发明涉及一种化合物的制备方法。', scope: 'patent-chemical' }, 'r-chem-3')
    expect(unrelated.isError).toBe(false)
    if (unrelated.isError) throw new Error('expected success')
    expect(JSON.stringify(unrelated.value)).not.toContain('CHEM-DIS-001')
  })

  it('evaluates a keyword blocklist rule', async () => {
    const ruleSet: RuleSet = { rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '包含禁止词的文本', scope: 'patent' }, 'r-2')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('1 条违规')
    expect(text(result)).toContain('r1')
    expect(text(result)).toContain('门禁结论: 存在 block 级违规')
    expect(result.value).toMatchObject({ blocked: true })
  })

  it('renders where the hit is, so a warning can be judged without re-reading the whole text', async () => {
    const ruleSet: RuleSet = { rules: [{ id: 'PAT-RISK-001', name: '专利风险结论免责声明', severity: 'major', action: 'warn', check: { type: 'keyword_blocklist', keywords: ['专利性'] } }] }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const body = [
      '## 技术领域',
      '本发明涉及一种装置。',
      '本分析由 AI 辅助生成，不构成正式法律意见。专利申请和专利性判断应由具备资质的专利代理人或专利律师确认。',
    ].join('\n')
    const result = await execute(ctx, 'rule_check', { text: body, scope: 'patent' }, 'r-4')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('（第 3 行「专利申请和专利性判断应由具备资质的专利代理人或专利律师确认。」）')
  })

  it('states the identity of the text it read, so a second run can be compared with it', async () => {
    const ruleSet: RuleSet = { rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const body = '包含禁止词的文本'
    const result = await execute(ctx, 'rule_check', { text: body, scope: 'patent' }, 'r-5')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain(`评估输入: text ${body.length} 字 · `)
  })

  it('rejects a scope whose domain filter leaves no ordinary rule to evaluate', async () => {
    const ruleSet: RuleSet = {
      rules: [{
        id: 'other-domain', name: '其他域规则', severity: 'major', action: 'warn', domain: 'other_domain',
        check: { type: 'keyword_blocklist', keywords: ['禁止词'] },
      }],
    }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '干净文本', scope: 'patent-oa-response' }, 'r-empty-domain')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('patent-oa-response')
    expect(JSON.stringify(result.content)).toContain('请求域')
    expect(JSON.stringify(result.content)).toContain('已加载域')
    expect(JSON.stringify(result.content)).toContain('other_domain')
  })

  it('marks a dual-only scope unevaluated when notice is absent', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '答复正文。', scope: 'patent-oa-response' }, 'r-only-dual')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect((result.value as RuleCheckOutput).unevaluated).toBe(true)
    expect(text(result)).toContain('未评估')
    expect(text(result)).not.toContain('无违规')
  })

  it('evaluates dual-only scopes and omits the unevaluated flag when a notice is parsed', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const notice = '权利要求 1-2 不具备创造性，不符合专利法第22条第3款的规定。'
    const response = '关于创造性：对比文件 1 与 2 的结合无技术启示。'
    const result = await execute(ctx, 'rule_check', { text: response, scope: 'patent-oa-response', notice }, 'r-only-dual-notice')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect((result.value as RuleCheckOutput).unevaluated).toBeUndefined()
    expect(text(result)).not.toContain('未评估')
  })

  it('reports zero violations on clean text', async () => {
    const ruleSet: RuleSet = { rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '干净文本', scope: 'patent' }, 'r-3')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('无违规')
    expect(result.value).toMatchObject({ blocked: false })
  })

  const dualRules: RuleSet = {
    rules: [
      { id: 'PR-OA-008', name: '答复—驳回理由覆盖', severity: 'major', action: 'warn', check: { type: 'notice_ground_coverage' } },
      { id: 'PR-OA-009', name: '答复—未提条款引用', severity: 'major', action: 'warn', domain: 'patent_oa_response', check: { type: 'unraised_statute_citation' } },
      { id: 'PR-OA-099', name: '域外规则', severity: 'minor', action: 'warn', domain: 'unrelated_domain', check: { type: 'unraised_statute_citation' } },
    ],
  }

  it('evaluates the dual-input rules against the supplied notice', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const notice = '权利要求 1-2 不具备创造性，不符合专利法第22条第3款的规定；权利要求 3 的保护范围不清楚，不符合专利法第26条第4款的规定。'
    const response = '关于创造性：对比文件 1 与 2 的结合无技术启示。本申请符合专利法第26条第3款的规定。'
    const result = await execute(ctx, 'rule_check', { text: response, scope: 'patent-oa-response', notice }, 'r-6')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('PR-OA-008')
    expect(text(result)).toContain('PR-OA-009')
    expect(text(result)).not.toContain('PR-OA-099')
    expect(text(result)).toContain(`评估输入: text ${response.length} 字 · `)
    expect(text(result)).toContain(`notice ${notice.length} 字 · `)
  })

  it('lists the dual-input rules as unevaluated when the notice has no recognisable ground', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const notice = '第一次审查意见通知书\n申请人：某某公司\n本申请经初步审查，现进入实质审查程序。'
    const result = await execute(ctx, 'rule_check', { text: '答复正文。', scope: 'patent-oa-response', notice }, 'r-6b')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('通知书未识别到驳回理由')
    expect(text(result)).toContain('PR-OA-008、PR-OA-009')
  })

  it('reports a notice that the selected scope cannot evaluate', async () => {
    const ruleSet: RuleSet = { rules: [{ id: 'r1', name: '禁止词', severity: 'critical', action: 'block', check: { type: 'keyword_blocklist', keywords: ['禁止词'] } }] }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '干净文本', scope: 'patent', notice: '通知书正文' }, 'r-8')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain("scope 'patent' 没有可评估的双输入规则，notice 未参与判定")
  })

  it('lists the dual-input rules it did not evaluate when notice is missing', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '答复正文。', scope: 'patent-oa-response' }, 'r-7')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('双输入规则未评估（未提供 notice）: PR-OA-008、PR-OA-009')
    expect(text(result)).not.toContain('PR-OA-099')
  })

  it('keeps the dual-input filter working without a job scope', async () => {
    const tool = createRuleCheckTool({ loader: () => dualRules, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'rule_check', { text: '答复正文。', scope: 'patent' }, 'r-8')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('PR-OA-008、PR-OA-009、PR-OA-099')
  })

  it('reports no dual violation when the response covers every notice ground', async () => {
    const ruleSet: RuleSet = {
      rules: [{ id: 'PR-OA-008', name: '答复—驳回理由覆盖', severity: 'major', action: 'warn', check: { type: 'notice_ground_coverage' } }],
    }
    const tool = createRuleCheckTool({ loader: () => ruleSet, synonyms: () => new Map() })
    const ctx = await ctxWith(tool)
    const notice = '权利要求 1 不具备创造性，不符合专利法第22条第3款的规定。'
    const response = '关于创造性：对比文件 1 无技术启示，符合专利法第22条第3款的规定。'
    const result = await execute(ctx, 'rule_check', { text: response, scope: 'patent-oa-response', notice }, 'r-9')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('无违规')
  })
})

describe('evaluate_evidence', () => {
  let seenExternal: EvidenceExternalInputs | undefined
  const engine = new EvidenceEngine()
  engine.judge = (span, _basis, _evidenceType, external) => {
    seenExternal = external
    return {
      spanId: span.id, direction: span.direction, overallScore: 0.85, confidence: 0.9,
      relevanceJudgment: { dimension: 'relevance', score: 0.9, level: 'high', reasoning: 'r' },
      legalityJudgment: { dimension: 'legality', score: 0.8, level: 'high', reasoning: 'r' },
      authenticityJudgment: { dimension: 'authenticity', score: 0.7, level: 'medium', reasoning: 'r' },
      reasoning: 'reasoning', flaggedIssues: [], rulesApplied: [
        { ruleId: 'EVI-001', name: 'n', action: 'block', severity: 'error', satisfied: true, pendingInputs: [], failedConditions: [] },
        { ruleId: 'EVI-011', name: 'm', action: 'block', severity: 'error', satisfied: false, pendingInputs: ['notarized'], failedConditions: [] },
      ],
    }
  }
  engine.assessBurdenOfProof = () => ({ burdenHolder: 'h', standard: 's', hasShifted: false, reasoning: 'r' })

  it('judges a snippet and carries EVI-011 guard fields', async () => {
    const tool = createEvaluateEvidenceTool({ engine })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'evaluate_evidence', {
      snippet: 's', caseType: 'invalidation', notarized: true, translated: true, language: 'zh',
    }, 'ev-1')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('0.85')
    expect(text(result)).toContain('EVI-011')
    expect(seenExternal).toMatchObject({ notarized: true, translated: true, language: 'zh' })
  })

  it('F-PAT-414：normalizes padded caseType before recording the external input', async () => {
    const tool = createEvaluateEvidenceTool({ engine })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'evaluate_evidence', { snippet: 's', caseType: '  INFRINGEMENT  ' }, 'ev-case')
    expect(result.isError).toBe(false)
    expect(seenExternal).toMatchObject({ caseType: 'infringement' })
  })

  it('F-PAT-679：renders public-use elements, date determination, burden and supplement list through tool content', async () => {
    const tool = createEvaluateEvidenceTool({ engine: new EvidenceEngine() })
    const ctx = await ctxWith(tool)
    const full = await execute(ctx, 'evaluate_evidence', {
      snippet: '2023年1月10日，该产品在北京公开销售，现场对公众开放。',
      sourceUri: 'pub_use:x',
      filingDate: '2023-06-01',
    }, 'ev-render-full')
    expect(full.isError).toBe(false)
    const fullText = text(full)
    for (const piece of [
      '使用公开四要件:', '- 时间:', '- 地点:', '- 方式:', '- 可获取性:',
      '四要件总分:', '日期认定:', '认定日期', '构成现有技术 是', '基准日 2023-06-01',
      '举证难度:', '证据链完整性:',
    ]) expect(fullText).toContain(piece)

    const missing = await execute(ctx, 'evaluate_evidence', {
      snippet: '2023年12月1日，该产品在上海销售。',
      sourceUri: 'pub_use:x',
      filingDate: '2023-06-01',
    }, 'ev-render-missing')
    expect(missing.isError).toBe(false)
    const missingText = text(missing)
    expect(missingText).toContain('补证清单:')
    expect(missingText).toContain('时间：')
    expect(missingText).toContain('不早于现有技术截止日')
    expect(missingText).toContain('可获取性：')
    expect(missingText).toContain('构成现有技术 否')
  })

  it('F-PAT-679：renders malformed type-specific records safely without throwing', () => {
    const tool = createEvaluateEvidenceTool({ engine })
    const rendered = tool.output.render?.({ snippet: 's' }, {
      judgment: {
        spanId: 'span-x',
        overallScore: 0.5,
        confidence: 0.6,
        relevance: { score: 0.5, level: 'medium' },
        legality: { score: 0.5, level: 'medium' },
        authenticity: { score: 0.5, level: 'medium' },
        typeSpecific: {
          dateDetermination: {
            determined: '', isPriorArt: false, referenceDate: '',
            sourceDate: '', method: '', reliability: '',
          },
          fourElementsCheck: {
            timeElement: { met: true, score: 0.9, detail: '' },
            placeElement: { met: false, score: 0.2, detail: '' },
            methodElement: null,
            accessibility: { met: true, score: 0.7, detail: '开放' },
            allMet: false,
            overallScore: 0.5,
          },
          burdenDifficulty: '',
        },
        flaggedIssues: [],
        reasoning: 'r',
      },
      rulesMatched: [],
      rulesPending: [],
      rulesEvaluated: true,
      rulesDegraded: false,
      ruleWarnings: [],
    })
    const out = (rendered ?? []).map(block => block.type === 'text' ? block.text : '').join('')
    expect(out).toContain('基准日 未提供')
    expect(out).toContain('认定日期 unknown')
    expect(out).toContain('来源日期 N/A · 方法 N/A · 可靠性 N/A')
    expect(out).toContain('- 时间: 满足 · 分数 0.9')
    expect(out).not.toContain('- 时间: 满足 · 分数 0.9 ·')
    expect(out).toContain('- 地点: 未满足 · 分数 0.2')
    expect(out).toContain('地点：缺少满足依据')
    expect(out).toContain('- 方式: 未评估')
    expect(out).toContain('方式：未评估')
    expect(out).toContain('- 可获取性: 满足 · 分数 0.7 · 开放')
    expect(out).toContain('全部满足: 否')
    expect(out).not.toContain('举证难度:')
    expect(out).not.toContain('证据链完整性:')
  })
})

describe('claim_chart_build', () => {
  it('fails loud without a model port', async () => {
    const tool = createClaimChartBuildTool({})
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'claim_chart_build', { mode: 'invalidity', claim_text: 'c', targets: [] }, 'cc-1')
    expect(result.isError).toBe(true)
  })

  it('rejects empty claim_text', async () => {
    const tool = createClaimChartBuildTool({ model: { stream: async function* () { yield { type: 'done' as const } } } })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'claim_chart_build', { mode: 'invalidity', claim_text: '  ', targets: [] }, 'cc-2')
    expect(result.isError).toBe(true)
  })

  it('reports an unreadable source as invalid_tool_input, not an execution failure', async () => {
    let calls = 0
    const tool = createClaimChartBuildTool({
      model: {
        stream: async function* () {
          calls += 1
          yield { type: 'done' as const }
        },
      },
    })
    await expect(tool.execute({
      mode: 'invalidity',
      claim_text: '1. 一种装置，包括壳体。',
      targets: [{ id: 'D1', kind: 'prior-art', source_path: '/nonexistent/dsh-claim-chart/d1.txt' }],
    }, { signal } as never)).rejects.toMatchObject({
      name: 'PatentToolError',
      code: 'invalid_tool_input',
    })
    // 源文不可读在读文件阶段就已中止，模型端口一次都没被调用。
    expect(calls).toBe(0)
  })

  it('resolves a relative source_path against the injected cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-cc-cwd-'))
    writeFileSync(join(dir, 'd1.txt'), '[0032]\n壳体\n', 'utf8')
    try {
      const tool = createClaimChartBuildTool({
        cwd: dir,
        model: {
          stream: async function* () {
            throw new Error('reached-model')
          },
        },
      })
      // 源文读到才会走到模型；模型侧失败属执行失败，不是输入错误。
      await expect(tool.execute({
        mode: 'invalidity',
        claim_text: '1. 一种装置，包括壳体。',
        targets: [{ id: 'D1', kind: 'prior-art', source_path: 'd1.txt' }],
      }, { signal } as never)).rejects.toMatchObject({
        name: 'PatentToolError',
        code: 'tool_execution_failed',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
