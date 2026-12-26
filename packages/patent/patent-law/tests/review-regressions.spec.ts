import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractLawReferences,
  parseLawReference,
  scanUnrecognizedCitations,
  scanUnrecognizedCitationsSummary,
} from '../src/reference.ts'
import {
  createLawVerifyTool,
  LawVerifyToolError,
  type LawVerifyOutput,
} from '../src/tool/law-verify.ts'
import {
  DEFAULT_CITATION_POLICY,
  verifyCitation,
  verifyCitations,
} from '../src/verify.ts'
import type { LawBaseline, LawName, LawReference } from '../src/types.ts'
import { guidelineBaseline, statuteBaseline } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function baselines(): Map<LawName, LawBaseline> {
  return new Map<LawName, LawBaseline>([
    ['专利法', statuteBaseline()],
    ['专利审查指南', guidelineBaseline()],
  ])
}

function articleRef(article: number, raw = `专利法第${article}条`): LawReference {
  return { kind: 'law-article', law: '专利法', article, raw }
}

async function host(index: Map<LawName, LawBaseline> = baselines()): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createLawVerifyTool({ baselines: index, policies: DEFAULT_CITATION_POLICY }))
  return ctx
}

function execute(ctx: Context, args: unknown) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId('patent-law-review'),
    name: 'law_verify',
    arguments: args,
  })
}

function renderedText(result: Awaited<ReturnType<typeof execute>>): string {
  const textBlock = result.content.find(block => block.type === 'text')
  return textBlock?.type === 'text' ? textBlock.text : ''
}

function caughtSync(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('expected the operation to throw')
}

describe('review regressions in patent-law citations', () => {
  it('F-LEG-056 and F-LEG-057 reject malformed ASCII suffixes and continuations', () => {
    for (const text of [
      '专利法第22条A',
      '专利法第22条第3款abc',
      '专利法第22条A项',
      '专利法第22条_',
      '专利法第22条.2',
      '专利法第22条２２',
    ]) {
      const references = extractLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
    const continuation = extractLawReferences('专利法第22条、第23条A')
    expect(continuation.map(reference => reference.kind === 'law-article' ? reference.article : reference.path))
      .toEqual([22])
    expect(scanUnrecognizedCitations('专利法第22条、第23条A', continuation)).toContain('第23条A')

    const paragraphContinuation = extractLawReferences('专利法第22条第2款、第3款abc')
    expect(paragraphContinuation.map(reference => reference.kind === 'law-article'
      ? [reference.article, reference.paragraph]
      : reference.path)).toEqual([[22, 2]])
    expect(scanUnrecognizedCitations('专利法第22条第2款、第3款abc', paragraphContinuation))
      .toContain('第3款abc')

    expect(extractLawReferences('专利法第22条、第23条规定')).toHaveLength(2)
    expect(extractLawReferences('专利法第22条第2款、第3款规定').map(reference =>
      reference.kind === 'law-article' ? [reference.article, reference.paragraph] : reference.path))
      .toEqual([[22, 2], [22, 3]])
  })

  it('F-LEG-026 scans exact spans and keeps later unresolved fragments visible', () => {
    const text = '专利法第22条、第3款；另见第3款'
    const references = extractLawReferences(text)
    expect(references.map(reference => reference.kind === 'law-article'
      ? [reference.article, reference.paragraph]
      : reference.path)).toEqual([[22, undefined], [22, 3]])
    expect(scanUnrecognizedCitationsSummary(text, references)).toEqual({
      items: ['第3款'],
      distinct: 1,
      occurrences: 1,
      truncated: false,
    })
    expect(scanUnrecognizedCitations(text, references)).toEqual(['第3款'])

    const repeated = '专利法第22条；另见专利法第22条'
    const repeatedRefs = extractLawReferences(repeated)
    expect(repeatedRefs).toHaveLength(1)
    expect(scanUnrecognizedCitations(repeated, repeatedRefs)).toEqual([])
  })

  it('F-LEG-075 expands valid ranges and reports malformed or overlong ranges', () => {
    for (const text of [
      '专利法第22条至第24条',
      '专利法第22条到第24条',
      '专利法第22—24条',
      '专利法第二十二条至第二十四条',
      '专利法第２２—２４条',
    ]) {
      const references = extractLawReferences(text)
      expect(references.map(reference => reference.kind === 'law-article' ? reference.article : reference.path), text)
        .toEqual([22, 23, 24])
      expect(scanUnrecognizedCitationsSummary(text, references).items, text).toEqual([])
    }
    for (const text of [
      '专利法第24条至第22条',
      '专利法第22条至',
      '专利法第22条至第24',
      '专利法第22条至第24条A',
      '专利法第1条至第999条',
    ]) {
      const references = extractLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
  })

  it('F-LEG-076 expands compressed lists and reports malformed lists', () => {
    for (const text of [
      '专利法第22、23条',
      '专利法第22、23、24条',
      '专利法第22和23条',
      '专利法第22及23及24条',
      '专利法第二十二、二十三、二十四条',
      '专利法第２２，２３条',
    ]) {
      const expected = text.includes('24') || text.includes('二十四') ? [22, 23, 24] : [22, 23]
      expect(extractLawReferences(text).map(reference =>
        reference.kind === 'law-article' ? reference.article : reference.path), text).toEqual(expected)
    }
    for (const text of [
      '专利法第22、条',
      '专利法第22、23',
      '专利法第22、、23条',
      '专利法第22、23条A',
      '专利法第22、23条至第24条',
    ]) {
      const references = extractLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
  })

  it('F-LEG-073 resolves multi-character conjunction continuations', () => {
    const references = extractLawReferences('专利法第22条或者第23条、第24条')
    expect(references.map(reference => reference.kind === 'law-article' ? reference.article : reference.path))
      .toEqual([22, 23, 24])
  })

  it('F-LEG-059 preserves subitem and fails closed in findings and the tool', async () => {
    const reference = parseLawReference('专利法第22条第一款第一目')
    expect(reference).toMatchObject({ kind: 'law-article', article: 22, paragraph: 1, subitem: 1 })
    if (reference === null) return
    const finding = verifyCitation(reference, baselines())
    expect(finding.decision).toBe('unverified')
    expect(finding.reason).toContain('目')

    const ctx = await host()
    const result = await execute(ctx, { references: ['专利法第22条第一款第一目'] })
    expect(result.isError).toBe(false)
    const output = result.value as LawVerifyOutput
    expect(output.findings[0]).toMatchObject({ article: 22, paragraph: 1, subitem: 1, decision: 'unverified' })
    expect(renderedText(result)).toContain('第一目')
  })

  it('F-LEG-077 folds full-width topic letters on the guideline path', () => {
    const guideline: LawBaseline = guidelineBaseline({
      sections: [{
        path: '第二部分第四章3.2',
        topics: ['PCT'],
        text: '本节无关文本。',
        sourceDoc: '审查指南',
        verifiedOn: '2026-01-01',
      }],
      staleSections: [],
    })
    const index = new Map<LawName, LawBaseline>([['专利审查指南', guideline]])
    const reference: LawReference = {
      kind: 'guideline-section',
      law: '专利审查指南',
      path: '第二部分第四章3.2',
      raw: '审查指南第二部分第四章3.2',
    }
    expect(verifyCitation(reference, index, { proposition: '本案适用ＰＣＴ途径' }).decision).toBe('valid')
  })

  it('F-LEG-074 reports counts separately from the capped display list in the tool', async () => {
    const ctx = await host()
    const text = [
      ...Array.from({ length: 12 }, (_, index) => `专利法第${22 + index}条A`),
      '专利法第22条A',
    ].join('；')
    const result = await execute(ctx, { text })
    expect(result.isError).toBe(false)
    const output = result.value as LawVerifyOutput
    expect(output.findings).toEqual([])
    expect(output.unrecognized).toHaveLength(10)
    expect(output.unrecognizedSummary).toEqual({ distinct: 12, occurrences: 13, truncated: true })
    const content = renderedText(result)
    expect(content).toContain('13 处')
    expect(content).toContain('12 种不同片段')
    expect(content).toContain('仅列出前 10 种')
    expect(content).not.toContain('10 处')
  })

  it('F-LEG-078 validates supportThreshold in public verification APIs and tools', () => {
    const index = baselines()
    for (const bad of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, 1.0001]) {
      expect(() => verifyCitation(articleRef(22), index, { supportThreshold: bad })).toThrow(RangeError)
      expect(() => verifyCitations('没有引用', index, { supportThreshold: bad })).toThrow(RangeError)
    }
    expect(verifyCitation(articleRef(22), index, { supportThreshold: 0.0001 }).decision).toBe('valid')
    expect(verifyCitation(articleRef(22), index, { supportThreshold: 1 }).decision).toBe('valid')

    const error = caughtSync(() => createLawVerifyTool({
      baselines: index,
      policies: DEFAULT_CITATION_POLICY,
      supportThreshold: 0,
    }))
    expect(error).toBeInstanceOf(LawVerifyToolError)
    if (error instanceof LawVerifyToolError) expect(error.code).toBe('invalid_support_threshold')
  })
})
