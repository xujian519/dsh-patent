import { cpSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { legalLawBaselineDir, loadLegalLawBaselines } from '@deepseek-ai/dsh-legal-law'
import { lawBaselineDir } from '@deepseek-ai/dsh-patent-law'
import * as PatentRule from '@deepseek-ai/dsh-patent-rule'
import { patentAssetDir } from '../src/asset-location.ts'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  blockingCitationDecisions,
  citationGateBlocking,
  citationGateUnresolved,
  isBlockingCitationDecision,
  loadCivilCitationIndex,
  renderCitationGateDenial,
} from '../src/runtime/citation-gate.ts'

const signal = new AbortController().signal

function rulesDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'patent-rule-citation-'))
  const patentDir = join(root, 'patent')
  cpSync(patentAssetDir(), patentDir, { recursive: true })
  writeFileSync(join(patentDir, 'compliance.yaml'), [
    'rules:',
    '  - id: CITE-FIXTURE',
    '    name: 夹具',
    '    severity: minor',
    '    action: warn',
    '    basisKind: practice-note',
    '    check:',
    '      type: keyword_blocklist',
    '      keywords: ["绝对可以"]',
  ].join('\n'))
  return root
}

function documentTool() {
  return defineContentToolFixture({
    name: 'render_patent_document',
    description: 'render',
    parameters: { draft: { type: 'string' } },
    async execute(): Promise<ContentBlock[]> { return [{ type: 'text', text: 'written' }] },
  })
}

async function mount(): Promise<Context> {
  const ctx = new Context()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use(PatentRule, {
    rulesDir: rulesDir(),
    citationGate: [{ tool: 'render_patent_document', textArgs: ['draft'] }],
  })
  ctx.tools.register(documentTool())
  return ctx
}

function call(ctx: Context, draft: string) {
  return executeToolFixture(ctx, {
    name: 'render_patent_document',
    callId: ToolCallId('citation-call'),
    arguments: { draft },
    signal,
  })
}

describe('isBlockingCitationDecision', () => {
  it('blocks only out-of-range and mismatch decisions', () => {
    expect(isBlockingCitationDecision('out-of-range')).toBe(true)
    expect(isBlockingCitationDecision('mismatch')).toBe(true)
    expect(isBlockingCitationDecision('valid')).toBe(false)
    expect(isBlockingCitationDecision('unmatched')).toBe(false)
    expect(isBlockingCitationDecision('not-indexed')).toBe(false)
    expect(isBlockingCitationDecision('unverified')).toBe(false)
  })
})

describe('loadCivilCitationIndex', () => {
  it('reports every missing file without throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'civil-index-missing-'))
    const index = loadCivilCitationIndex(dir)
    expect(index.baselines.size).toBe(0)
    expect(index.issues).toHaveLength(4)
    for (const issue of index.issues) expect(issue).toContain('无法加载民事法条索引')
  })

  it('keeps parsed statutes while reporting a malformed file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'civil-index-partial-'))
    writeFileSync(join(dir, 'civil-code.yaml'), [
      'law: 民法典',
      'document: 中华人民共和国民法典',
      'articles:',
      '  - article: 1',
      '    topics:',
      '      - 民法典',
    ].join('\n'))
    writeFileSync(join(dir, 'civil-procedure-law.yaml'), 'law: 民事诉讼法\ndocument: 中华人民共和国民事诉讼法\n')
    const index = loadCivilCitationIndex(dir)
    expect([...index.baselines.keys()]).toEqual(['民法典'])
    expect(index.issues).toHaveLength(3)
    expect(index.issues.some(issue => issue.includes('civil-procedure-law.yaml'))).toBe(true)
    expect(index.issues.some(issue => issue.includes('必须声明至少一个 article'))).toBe(true)
  })
})

describe('blockingCitationDecisions', () => {
  it('ignores blank text and accepts a civil-procedure article', () => {
    expect(blockingCitationDecisions('   ')).toEqual([])
    expect(blockingCitationDecisions('依照民事诉讼法第66条。')).toEqual([])
  })

  it('reports a civil-procedure article past the statute and a second call uses the cache', () => {
    const reasons = blockingCitationDecisions('民事诉讼法第999条')
    expect(reasons[0]).toContain('第999条')
    expect(blockingCitationDecisions('民事诉讼法第66条')).toEqual([])
  })

  it('blocks a patent citation narrowed to a missing paragraph', () => {
    const reasons = blockingCitationDecisions('依据专利法第22条第9款。')
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('专利法第22条第9款')
    expect(reasons[0]).toContain('不含第 9 款')
  })

  it('turns an unusable shipped patent index into a blocking reason', () => {
    const empty = mkdtempSync(join(tmpdir(), 'patent-index-missing-'))
    const reasons = blockingCitationDecisions('依照专利法第22条。', { patentLawDir: empty })
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('随包专利法条索引不可用')
    expect(blockingCitationDecisions('依照专利法第22条第3款。', { patentLawDir: lawBaselineDir() })).toEqual([])
    expect(blockingCitationDecisions('依照专利法第22条第3款。', { patentLawDir: lawBaselineDir() })).toEqual([])
  })

  it('turns missing or malformed civil index files into blocking reasons', () => {
    const empty = mkdtempSync(join(tmpdir(), 'civil-index-empty-'))
    const missing = blockingCitationDecisions('依照民事诉讼法第66条。', { civilLawDir: empty })
    expect(missing).toHaveLength(4)
    for (const reason of missing) expect(reason).toContain('随包民事法条索引不可用')
    expect(blockingCitationDecisions('依照民事诉讼法第66条。', { civilLawDir: empty })).toEqual(missing)
    expect(blockingCitationDecisions('依照民事诉讼法第66条。', { civilLawDir: legalLawBaselineDir() })).toEqual([])

    const partial = mkdtempSync(join(tmpdir(), 'civil-index-partial-gate-'))
    writeFileSync(join(partial, 'civil-code.yaml'), [
      'law: 民法典',
      'document: 中华人民共和国民法典',
      'articles:',
      '  - article: 1',
      '    topics:',
      '      - 民法典',
    ].join('\n'))
    const partialReasons = blockingCitationDecisions('依照民事诉讼法第66条。', { civilLawDir: partial })
    expect(partialReasons).toHaveLength(3)
    expect(partialReasons.every(reason => reason.includes('随包民事法条索引不可用'))).toBe(true)
  })

  it('verifies every statute the extractor recognizes unconditionally', () => {
    // 职发明/权属意见常引劳动合同法、公司法；索引缺这两部时会把合法引用判成失败。
    expect(blockingCitationDecisions('依据劳动合同法第39条。')).toEqual([])
    expect(blockingCitationDecisions('依照公司法第1条。')).toEqual([])
    expect(blockingCitationDecisions('依据劳动合同法第999条。')[0]).toContain('第999条')
  })

  it('does not flag a statute outside the shipped index as blocking', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legal-law-criminal-'))
    writeFileSync(join(dir, 'criminal-law.yaml'), [
      'law: 刑法',
      'document: 中华人民共和国刑法',
      'revision: 2023-09-01 通过',
      'maxArticle: 452',
      'articles:',
      '  - article: 264',
      '    topics:',
      '      - 刑法',
    ].join('\n'))
    // 另一个消费者（legal_law_verify）加载全部法名后，抽取器也会认识刑法；
    // 本门禁没有它的基线，不能把「未索引」报成核验失败。
    loadLegalLawBaselines(dir)
    expect(blockingCitationDecisions('依据刑法第264条。')).toEqual([])
  })

  it('applies only to the declared tool and arguments', () => {
    const entries = [{ tool: 'render_patent_document', textArgs: ['draft'], whenArgs: { template: 'oa-response' } }]
    expect(citationGateBlocking(entries, 'other', { draft: '专利法第99条' })).toEqual([])
    expect(citationGateBlocking(entries, 'render_patent_document', { template: 'claims-spec', draft: '专利法第99条' })).toEqual([])
    expect(citationGateBlocking(entries, 'render_patent_document', { template: 'oa-response', draft: '专利法第22条' })).toEqual([])
  })

  it('names the extra citations when more than eight fail', () => {
    const reasons = Array.from({ length: 9 }, (_, index) => `第${index}条`)
    expect(renderCitationGateDenial('render_patent_document', reasons)).toContain('另有 1 处')
    expect(renderCitationGateDenial('render_patent_document', ['专利法第99条'])).not.toContain('另有')
  })

  it('reads nested strings from a filing draft', () => {
    const entries = [{ tool: 'build_patent_filing', textArgs: ['draft'] }]
    const reasons = citationGateBlocking(entries, 'build_patent_filing', {
      draft: { sections: { claims: '依据专利法第999条。', description: '无引用。' } },
    })
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('第999条')
    expect(citationGateBlocking(entries, 'build_patent_filing', {
      draft: { sections: { claims: '依据专利法第22条第3款。' } },
    })).toEqual([])
  })
})

describe('citationGateUnresolved', () => {
  it('names a declared text argument the tool does not accept, or an empty one', () => {
    const entries = [{ tool: 'render_patent_document', textArgs: ['draft'] }]
    expect(citationGateUnresolved(entries, 'other', { draft: '专利法第22条' })).toEqual([])
    expect(citationGateUnresolved(entries, 'render_patent_document', { draft: '专利法第22条' })).toEqual([])
    expect(citationGateUnresolved(
      entries,
      'render_patent_document',
      { draft: '专利法第22条' },
      { properties: { draft: {} } },
    )).toEqual([])
    expect(citationGateUnresolved(entries, 'render_patent_document', {})).toEqual(['入参 draft 未提供'])
    expect(citationGateUnresolved(
      [{ tool: 'render_patent_document', textArgs: ['draftt'] }],
      'render_patent_document',
      { draftt: '专利法第22条' },
      { draft: {} },
    )).toEqual(['入参 draftt 不在 render_patent_document 的入参声明里'])
  })
})

describe('交付物引用门禁', () => {
  it('放行索引中的现行条文', async () => {
    const result = await call(await mount(), '依照专利法第22条第3款评价创造性。')
    expect(result.isError).toBe(false)
  })

  it('拒绝超出索引范围的条号', async () => {
    const result = await call(await mount(), '依照专利法第99条。')
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('交付物引用门禁拒绝')
    expect(result.error?.message).toContain('第99条')
  })

  it('声明与工具入参不一致时拒绝调用，而不是静默放行', async () => {
    const ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    await ctx.use(PatentRule, {
      rulesDir: rulesDir(),
      citationGate: [{ tool: 'render_patent_document', textArgs: ['draftt'] }],
    })
    ctx.tools.register(documentTool())
    const result = await executeToolFixture(ctx, {
      name: 'render_patent_document',
      callId: ToolCallId('citation-drift'),
      arguments: { draft: '依照专利法第22条第3款。' },
      signal,
    })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('门禁无法执行')
    expect(result.error?.message).toContain('draftt')
  })

  it('未声明门禁时不核验制品文本', async () => {
    const ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    await ctx.use(PatentRule, { rulesDir: rulesDir() })
    ctx.tools.register(documentTool())
    const result = await call(ctx, '依照专利法第99条。')
    expect(result.isError).toBe(false)
  })

  it('加载期把与工具入参不一致的声明记成告警', async () => {
    const ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.tools.register(documentTool())
    const warnSpy = vi.spyOn(ctx.logger, 'warn')
    await ctx.use(PatentRule, {
      rulesDir: rulesDir(),
      citationGate: [{ tool: 'render_patent_document', textArgs: ['draftt'] }],
    })
    expect(warnSpy.mock.calls.flat().join('\n')).toContain('交付物引用门禁')
    expect(warnSpy.mock.calls.flat().join('\n')).toContain('draftt')
  })
})
