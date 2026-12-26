import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  assertLegalLawIndexReadable,
  createLegalLawIndex,
  LegalLawBaselineError,
  legalLawNames,
  loadLegalLawBaselines,
  loadLegalLawBaselinesAsync,
  parseLegalLawManifest,
} from '../src/baseline.ts'
import {
  createLegalLawReferenceParser,
  extractLegalLawReferences,
  parseLegalLawReference,
  scanUnrecognizedLegalCitations,
  scanUnrecognizedLegalCitationsSummary,
} from '../src/reference.ts'
import {
  createLegalLawVerifyTool,
  LegalLawVerifyToolError,
  type LegalLawVerifyOutput,
} from '../src/tool/law-verify.ts'
import {
  DEFAULT_LEGAL_CITATION_POLICY,
  resolveLegalCitationPolicy,
  verifyLegalCitation,
  verifyLegalCitations,
} from '../src/verify.ts'
import type {
  LegalArticleEntry,
  LegalCitationPolicySet,
  LegalLawBaseline,
  LegalLawIndex,
  LegalLawName,
  LegalLawReference,
} from '../src/types.ts'

const tempDirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixtureDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'legal-law-review-'))
  tempDirs.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

function manifestText(rows: Array<[string, string, string]>): string {
  return JSON.stringify({ laws: rows })
}

function lawYaml(law: string, document: string, article = 1): string {
  return [
    `law: ${law}`,
    `document: ${document}`,
    'articles:',
    `  - article: ${article}`,
    '    topics: [测试]',
    '    text: null',
    '    sourceDoc: null',
    '    verifiedOn: null',
  ].join('\n')
}

function lawIndex(law: string, document: string): string {
  return [
    `law: ${law}`,
    `document: ${document}`,
    'maxArticle: 1260',
    'maxVerifiedOn: 2026-10-23',
    'articles:',
    '  - article: 143',
    '    topics: [民事法律行为]',
    '    paragraphs: [1]',
    '    text: 具备下列条件的民事法律行为有效：',
    '    sourceDoc: 官方全文',
    '    verifiedOn: 2026-10-23',
  ].join('\n')
}

function verifiedEntry(article = 143, overrides: Partial<LegalArticleEntry> = {}): LegalArticleEntry {
  return {
    article,
    paragraphs: [1],
    topics: ['民事法律行为'],
    text: '具备下列条件的民事法律行为有效：',
    sourceDoc: '官方全文',
    verifiedOn: '2026-10-23',
    ...overrides,
  }
}

function legalBaseline(overrides: Partial<LegalLawBaseline> = {}): LegalLawBaseline {
  return {
    law: '民法典',
    document: '中华人民共和国民法典',
    revision: null,
    maxArticle: 1260,
    maxVerifiedOn: '2026-10-23',
    maxSource: 'fixture',
    articles: [verifiedEntry()],
    ...overrides,
  }
}

function baselines(overrides: Partial<LegalLawBaseline> = {}): Map<LegalLawName, LegalLawBaseline> {
  return new Map<LegalLawName, LegalLawBaseline>([['民法典', legalBaseline(overrides)]])
}

function articleRef(article: number, raw = `民法典第${article}条`): LegalLawReference {
  return { kind: 'law-article', law: '民法典', article, raw }
}

async function host(
  index: Map<LegalLawName, LegalLawBaseline> | LegalLawIndex = baselines(),
  policies: LegalCitationPolicySet = DEFAULT_LEGAL_CITATION_POLICY,
): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createLegalLawVerifyTool({ baselines: index, policies }))
  return ctx
}

function execute(ctx: Context, args: unknown) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId('legal-law-review'),
    name: 'legal_law_verify',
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

async function caughtAsync(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the operation to reject')
}

describe('F-LEG-024 per-index reference parser isolation', () => {
  it('keeps name tables isolated across interleaved indexes and cached manifests', async () => {
    const accounting = fixtureDir({
      'accounting.yaml': lawIndex('会计法', '中华人民共和国会计法'),
      'manifest.json': manifestText([['会计法', '中华人民共和国会计法', 'accounting.yaml']]),
    })
    const securities = fixtureDir({
      'securities.yaml': lawIndex('证券法', '中华人民共和国证券法'),
      'manifest.json': manifestText([['证券法', '中华人民共和国证券法', 'securities.yaml']]),
    })
    const indexA = createLegalLawIndex(accounting)
    const indexB = createLegalLawIndex(securities)
    await Promise.all([indexA.loadNames(), indexB.loadNames()])

    expect(indexA.references?.parse('会计法第143条')?.law).toBe('会计法')
    expect(indexA.references?.parse('证券法第143条')).toBeNull()
    expect(indexB.references?.parse('证券法第143条')?.law).toBe('证券法')
    expect(indexB.references?.parse('会计法第143条')).toBeNull()
    expect(await indexA.loadNames()).toEqual(['会计法'])
    expect(indexA.references?.parse('会计法第143条')?.law).toBe('会计法')
    expect(indexA.references?.parse('证券法第143条')).toBeNull()
  })

  it('binds a verification tool to its own index parser after another index loads', async () => {
    const accounting = fixtureDir({
      'accounting.yaml': lawIndex('会计法', '中华人民共和国会计法'),
      'manifest.json': manifestText([['会计法', '中华人民共和国会计法', 'accounting.yaml']]),
    })
    const indexA = createLegalLawIndex(accounting)
    await indexA.loadNames()
    const securities = fixtureDir({
      'securities.yaml': lawIndex('证券法', '中华人民共和国证券法'),
      'manifest.json': manifestText([['证券法', '中华人民共和国证券法', 'securities.yaml']]),
    })
    const indexB = createLegalLawIndex(securities)
    await indexB.loadNames()

    const ctx = await host(indexA)
    const result = await execute(ctx, { references: ['会计法第143条'] })
    expect(result.isError).toBe(false)
    const output = result.value as LegalLawVerifyOutput
    expect(output.findings).toHaveLength(1)
    expect(output.findings[0]).toMatchObject({ law: '会计法', article: 143, decision: 'valid' })
  })
})

describe('F-LEG-025 and F-LEG-049 index read failures', () => {
  it('wraps unreadable law files in LegalLawBaselineError with the cause for sync and async corpus loads', async () => {
    const dir = fixtureDir({})
    mkdirSync(join(dir, 'broken.yaml'))
    const syncError = caughtSync(() => loadLegalLawBaselines(dir))
    expect(syncError).toBeInstanceOf(LegalLawBaselineError)
    if (syncError instanceof LegalLawBaselineError) {
      expect(syncError.message).toContain('法条索引文件不可读')
      expect(syncError.cause).toBeInstanceOf(Error)
    }
    const asyncError = await caughtAsync(loadLegalLawBaselinesAsync(dir))
    expect(asyncError).toBeInstanceOf(LegalLawBaselineError)
    if (asyncError instanceof LegalLawBaselineError) {
      expect(asyncError.message).toContain('法条索引文件不可读')
      expect(asyncError.cause).toBeInstanceOf(Error)
    }
  })

  it('rejects a manifest path that is a directory during registration and manifest loading', async () => {
    const dir = fixtureDir({ 'accounting.yaml': lawYaml('会计法', '中华人民共和国会计法') })
    mkdirSync(join(dir, 'manifest.json'))
    const readError = caughtSync(() => { assertLegalLawIndexReadable(dir) })
    expect(readError).toBeInstanceOf(LegalLawBaselineError)
    if (readError instanceof LegalLawBaselineError) {
      expect(readError.message).toContain('法条索引清单不可读')
      expect(readError.cause).toBeInstanceOf(Error)
    }
    const manifestError = await caughtAsync(createLegalLawIndex(dir).loadNames())
    expect(manifestError).toBeInstanceOf(LegalLawBaselineError)
    if (manifestError instanceof LegalLawBaselineError) {
      expect(manifestError.cause).toBeInstanceOf(Error)
    }
  })

  it('wraps malformed manifest JSON in LegalLawBaselineError with its origin', async () => {
    const dir = fixtureDir({
      'accounting.yaml': lawYaml('会计法', '中华人民共和国会计法'),
      'manifest.json': '{',
    })
    const error = await caughtAsync(createLegalLawIndex(dir).loadNames())
    expect(error).toBeInstanceOf(LegalLawBaselineError)
    if (error instanceof LegalLawBaselineError) {
      expect(error.origin).toBe(join(dir, 'manifest.json'))
    }
  })
})

describe('whole-corpus conflict detection and read abort', () => {
  it('rejects law-name, alias, and title collisions across corpus files', () => {
    const cases: Array<{ files: Record<string, string>; message: string }> = [
      {
        files: {
          'a.yaml': lawYaml('甲法', '中华人民共和国乙法'),
          'b.yaml': lawYaml('中华人民共和国乙法', '另一名称'),
        },
        message: '共享规范化名称',
      },
      {
        files: {
          'a.yaml': lawYaml('甲法', '共同标题'),
          'b.yaml': lawYaml('乙法', '共同标题'),
        },
        message: '使用相同标题',
      },
      {
        files: {
          'a.yaml': lawYaml('乙法', '中华人民共和国乙法'),
          'b.yaml': lawYaml('甲法', '乙法'),
        },
        message: '的正式标题与',
      },
      {
        files: {
          'a.yaml': lawYaml('甲法', '某别名'),
          'b.yaml': lawYaml('乙法', '某别名（试行）'),
        },
        message: '共享规范化别名',
      },
    ]
    for (const item of cases) {
      expect(() => loadLegalLawBaselines(fixtureDir(item.files))).toThrow(item.message)
    }
    const emptyAlias = loadLegalLawBaselines(fixtureDir({
      'a.yaml': lawYaml('甲法', '(注释)'),
    }))
    expect(emptyAlias.get('甲法')?.document).toBe('(注释)')
  })

  it('rethrows the signal reason when cancelled during a file read', async () => {
    const dir = fixtureDir({ 'civil-code.yaml': lawYaml('民法典', '中华人民共和国民法典') })
    const controller = new AbortController()
    const pending = loadLegalLawBaselinesAsync(dir, controller.signal)
    controller.abort(new Error('read abort'))
    await expect(pending).rejects.toThrow('read abort')
  })
})

describe('F-LEG-047 abort during the final async corpus yield', () => {
  it('does not commit names when an abort arrives during the last file yield', async () => {
    const dir = fixtureDir({
      'late.yaml': lawYaml('晚中止法', '中华人民共和国晚中止法'),
    })
    const controller = new AbortController()
    let calls = 0
    const original = controller.signal.throwIfAborted.bind(controller.signal)
    Object.defineProperty(controller.signal, 'throwIfAborted', {
      configurable: true,
      value: () => {
        calls += 1
        if (calls === 3) controller.abort(new Error('late abort'))
        original()
      },
    })
    await expect(loadLegalLawBaselinesAsync(dir, controller.signal)).rejects.toThrow('late abort')
    expect(calls).toBeGreaterThanOrEqual(3)
    expect(legalLawNames()).not.toContain('晚中止法')
  })
})

describe('F-LEG-045 prototype-safe law name lookup', () => {
  it('parses custom law names that collide with Object.prototype keys', () => {
    const parser = createLegalLawReferenceParser(['constructor', '__proto__'], new Map())
    expect(parser.parse('constructor第1条')).toMatchObject({ law: 'constructor', article: 1 })
    expect(parser.extract('constructor第1条，__proto__第2条').map(reference => reference.law))
      .toEqual(['constructor', '__proto__'])
    expect(parser.parse('toString第1条')).toBeNull()
    expect(parseLegalLawReference('__proto__第1条')).toBeNull()
  })

  it('loads a manifest declaring constructor as a law name', async () => {
    const dir = fixtureDir({
      'constructor.yaml': lawYaml('constructor', 'constructor法'),
      'manifest.json': manifestText([['constructor', 'constructor法', 'constructor.yaml']]),
    })
    const index = createLegalLawIndex(dir)
    await index.loadNames()
    expect(index.references?.parse('constructor第1条')).toMatchObject({ law: 'constructor', article: 1 })
  })
})

describe('F-LEG-064 manifest alias uniqueness', () => {
  it('rejects duplicate formal titles and normalized alias collisions', () => {
    expect(() => parseLegalLawManifest(manifestText([
      ['甲法', '共同正式名称', 'a.yaml'],
      ['乙法', '共同正式名称', 'b.yaml'],
    ]), 'manifest.json')).toThrow(LegalLawBaselineError)

    expect(() => parseLegalLawManifest(manifestText([
      ['甲法', '中华人民共和国甲法（试行）', 'a.yaml'],
      ['乙法', '中华人民共和国甲法', 'b.yaml'],
    ]), 'manifest.json')).toThrow(/别名冲突|正式标题冲突/)

    expect(() => parseLegalLawManifest(manifestText([
      ['甲法', 'Alpha Law', 'a.yaml'],
      ['乙法', '  alpha   law  ', 'b.yaml'],
    ]), 'manifest.json')).toThrow(LegalLawBaselineError)

    expect(() => parseLegalLawManifest(manifestText([
      ['甲法', '乙法', 'a.yaml'],
      ['乙法', '中华人民共和国乙法', 'b.yaml'],
    ]), 'manifest.json')).toThrow(LegalLawBaselineError)

    const emptyAlias = parseLegalLawManifest(manifestText([
      ['甲法', '(注释)', 'a.yaml'],
    ]), 'manifest.json')
    expect(emptyAlias.get('甲法')?.document).toBe('(注释)')
  })

  it('keeps a unique title resolvable to its law', async () => {
    const dir = fixtureDir({
      'a.yaml': lawIndex('甲法', '中华人民共和国甲法'),
      'manifest.json': manifestText([['甲法', '中华人民共和国甲法', 'a.yaml']]),
    })
    const index = createLegalLawIndex(dir)
    await index.loadNames()
    expect(index.references?.parse('中华人民共和国甲法第143条')?.law).toBe('甲法')
  })
})

describe('F-LEG-056, F-LEG-057, F-LEG-073, F-LEG-075, and F-LEG-076 citation grammar', () => {
  it('rejects invalid ASCII suffixes and malformed continuations instead of truncating them', () => {
    for (const text of [
      '民法典第143条A',
      '民法典第143条第2款abc',
      '民法典第143条A项',
      '民法典第143条_',
      '民法典第143条.2',
      '民法典第143条２２',
    ]) {
      const references = extractLegalLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedLegalCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
    const continuation = extractLegalLawReferences('民法典第143条、第144条A')
    expect(continuation.map(reference => reference.article)).toEqual([143])
    expect(scanUnrecognizedLegalCitations('民法典第143条、第144条A', continuation)).toContain('第144条A')

    const paragraphContinuation = extractLegalLawReferences('民法典第143条第2款、第3款abc')
    expect(paragraphContinuation.map(reference => [reference.article, reference.paragraph])).toEqual([[143, 2]])
    expect(scanUnrecognizedLegalCitations('民法典第143条第2款、第3款abc', paragraphContinuation))
      .toContain('第3款abc')

    expect(extractLegalLawReferences('民法典第143条规定')).toHaveLength(1)
    expect(extractLegalLawReferences('民法典第143条、第144条规定').map(reference => reference.article))
      .toEqual([143, 144])
  })

  it('expands complete ranges into every article in written order', () => {
    for (const text of [
      '民法典第143条至第145条',
      '民法典第143条到第145条',
      '民法典第143—145条',
      '民法典第143~145条',
      '民法典第一百四十三条至第一百四十五条',
      '民法典第１４３—１４５条',
    ]) {
      const references = extractLegalLawReferences(text)
      expect(references.map(reference => reference.article), text).toEqual([143, 144, 145])
      expect(scanUnrecognizedLegalCitationsSummary(text, references).items, text).toEqual([])
    }
  })

  it('reports malformed, descending, overlong, or dangling ranges as unrecognized', () => {
    for (const text of [
      '民法典第145条至第143条',
      '民法典第143条至',
      '民法典第143条至第145',
      '民法典第143条至第145条A',
    ]) {
      const references = extractLegalLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedLegalCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
    const overlong = extractLegalLawReferences('民法典第1条至第999条')
    expect(overlong).toEqual([])
    expect(scanUnrecognizedLegalCitationsSummary('民法典第1条至第999条', overlong).items.length).toBeGreaterThan(0)
  })

  it('expands compressed article lists with shared 第 and 条 markers', () => {
    for (const text of [
      '民法典第143、144条',
      '民法典第143、144、145条',
      '民法典第143和144条',
      '民法典第143及144及145条',
      '民法典第143与144条',
      '民法典第一百四十三、一百四十四、一百四十五条',
      '民法典第１４３，１４４条',
    ]) {
      const expected = text.includes('145') || text.includes('一百四十五') ? [143, 144, 145] : [143, 144]
      expect(extractLegalLawReferences(text).map(reference => reference.article), text).toEqual(expected)
    }
  })

  it('reports malformed compressed lists as unrecognized instead of dropping them', () => {
    for (const text of [
      '民法典第143、条',
      '民法典第143、144',
      '民法典第143、、144条',
      '民法典第143、144条A',
      '民法典第143、144条至第145条',
    ]) {
      const references = extractLegalLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedLegalCitationsSummary(text, references).items.length, text).toBeGreaterThan(0)
    }
  })

  it('resolves formal multi-character conjunction continuations for subsequent laws', () => {
    expect(extractLegalLawReferences('民法典第143条或者第144条、第145条').map(reference => reference.article))
      .toEqual([143, 144, 145])
  })
})

describe('F-LEG-026 exact recognized spans for unrecognized scanning', () => {
  it('does not let an earlier continuation hide a later unresolved fragment with the same text', () => {
    const text = '民法典第143条、第3款；另见第3款'
    const references = extractLegalLawReferences(text)
    expect(references.map(reference => [reference.article, reference.paragraph]))
      .toEqual([[143, undefined], [143, 3]])
    expect(scanUnrecognizedLegalCitationsSummary(text, references)).toEqual({
      items: ['第3款'],
      distinct: 1,
      occurrences: 1,
      truncated: false,
    })
    expect(scanUnrecognizedLegalCitations(text, references)).toEqual(['第3款'])
  })

  it('covers every repeated complete citation occurrence without reporting it', () => {
    const text = '民法典第143条；另见民法典第143条'
    const references = extractLegalLawReferences(text)
    expect(references).toHaveLength(1)
    expect(scanUnrecognizedLegalCitations(text, references)).toEqual([])
  })
})

describe('F-LEG-059 fourth-level subitems', () => {
  it('preserves subitem and fails closed instead of validating a broader article or item', () => {
    for (const text of [
      '民法典第143条第一款第一目',
      '民法典第143条第一目',
      '民法典第143条第一项第一目',
      '民法典第143条第九目',
    ]) {
      const reference = parseLegalLawReference(text)
      if (reference === null) throw new Error(`${text} was not parsed`)
      expect(reference.article, text).toBe(143)
      expect(reference.subitem, text).toBeTypeOf('number')
      const finding = verifyLegalCitation(reference, baselines())
      expect(finding.decision, text).toBe('unverified')
      expect(finding.reason, text).toContain('目')
    }
  })

  it('renders the subitem in the tool finding and report table', async () => {
    const ctx = await host()
    const result = await execute(ctx, { references: ['民法典第143条第一款第一目'] })
    expect(result.isError).toBe(false)
    const output = result.value as LegalLawVerifyOutput
    expect(output.findings[0]).toMatchObject({ article: 143, paragraph: 1, subitem: 1, decision: 'unverified' })
    expect(renderedText(result)).toContain('第一目')
  })
})

describe('F-LEG-027 and F-LEG-074 citation table and unrecognized counts', () => {
  it('renders multiline or pipe-bearing reasons as a single table row', async () => {
    const ctx = await host()
    const result = await execute(ctx, {
      references: ['民法典第143条'],
      proposition: '无关|命题\n第二行',
    })
    expect(result.isError).toBe(false)
    const content = renderedText(result)
    const rowLines = content.split('\n').filter(line => line.startsWith('| 《民法典》'))
    expect(rowLines).toHaveLength(1)
    expect(rowLines[0]).toContain('\\|')
    expect(content).toContain('无关\\|命题 第二行')
  })

  it('reports distinct and occurrence counts separately from the capped display list', async () => {
    const ctx = await host()
    const text = [
      ...Array.from({ length: 12 }, (_, index) => `民法典第${143 + index}条A`),
      '民法典第143条A',
    ].join('；')
    const result = await execute(ctx, { text })
    expect(result.isError).toBe(false)
    const output = result.value as LegalLawVerifyOutput
    expect(output.findings).toEqual([])
    expect(output.unrecognized).toHaveLength(10)
    expect(output.unrecognizedSummary).toEqual({ distinct: 12, occurrences: 13, truncated: true })
    const content = renderedText(result)
    expect(content).toContain('13 处')
    expect(content).toContain('12 种不同片段')
    expect(content).toContain('仅列出前 10 种')
  })
})

describe('F-LEG-077 Unicode width folding and F-LEG-078 threshold validation', () => {
  it('folds full-width topic letters when deciding a competing article', () => {
    const articleOne = verifiedEntry(1, { topics: ['其他'], text: '第一条的无关文本' })
    const articleTwo = verifiedEntry(2, { topics: ['PCT'], text: '第二条的无关文本' })
    const index = baselines({ articles: [articleOne, articleTwo] })
    const finding = verifyLegalCitation(articleRef(1), index, { proposition: '本案适用ＰＣＴ途径' })
    expect(finding.decision).toBe('mismatch')
    expect(resolveLegalCitationPolicy(finding, DEFAULT_LEGAL_CITATION_POLICY)).toBe('block')
  })

  it('rejects invalid supportThreshold values in public verification APIs and tools', () => {
    for (const bad of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, 1.0001]) {
      expect(() => verifyLegalCitation(articleRef(143), baselines(), { supportThreshold: bad })).toThrow(RangeError)
      expect(() => verifyLegalCitations('没有引用', baselines(), { supportThreshold: bad })).toThrow(RangeError)
    }
    expect(verifyLegalCitation(articleRef(143), baselines(), { supportThreshold: 0.0001 }).decision).toBe('valid')
    expect(verifyLegalCitation(articleRef(143), baselines(), { supportThreshold: 1 }).decision).toBe('valid')

    const error = caughtSync(() => createLegalLawVerifyTool({
      baselines: baselines(),
      policies: DEFAULT_LEGAL_CITATION_POLICY,
      supportThreshold: 0,
    }))
    expect(error).toBeInstanceOf(LegalLawVerifyToolError)
    if (error instanceof LegalLawVerifyToolError) expect(error.code).toBe('invalid_support_threshold')
  })
})
