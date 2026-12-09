import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ATTRIBUTION_WINDOW,
  attributionCandidates,
  type AttributionPair,
  type FigureHierarchyEdge,
} from '../src/figure/hierarchy-check.ts'

/** 标注语料的一条句子。 */
type CorpusCase = {
  /** 语料内唯一编号。 */
  readonly id: string
  /** 句子类别，决定它计入正例还是哪类负例。 */
  readonly kind: CaseKind
  /** 待测权利要求句或句群。 */
  readonly text: string
  /** 该句声明的图内层级。 */
  readonly edges: readonly FigureHierarchyEdge[]
  /** 句中真实成立的结构归属；负例为空。 */
  readonly attributions: readonly AttributionPair[]
}

/** 语料类别。 */
type CaseKind =
  | 'positive-short'
  | 'positive-long'
  | 'negative-claim-reference'
  | 'negative-figure-or-procedural'
  | 'negative-non-ownership'

/** 标注语料的文件结构。 */
type Corpus = {
  readonly version: number
  readonly frozenAt: string
  readonly annotation: string
  readonly sentenceSource: string
  readonly cases: readonly CorpusCase[]
}

/** 一次测量的混淆矩阵与派生指标。 */
type Metrics = {
  readonly truePositives: number
  readonly falsePositives: number
  readonly falseNegatives: number
  readonly precision: number
  readonly recall: number
}

const CORPUS = JSON.parse(
  readFileSync(new URL('./fixtures/hierarchy-attribution/corpus.json', import.meta.url), 'utf8'),
) as Corpus

/** 语料预注册的类别与规模；改动语料必须同时改这里和 README。 */
const EXPECTED_SIZE: Readonly<Record<CaseKind, number>> = {
  'positive-short': 18,
  'positive-long': 18,
  'negative-claim-reference': 12,
  'negative-figure-or-procedural': 12,
  'negative-non-ownership': 12,
}

/** 声明层级里的全部标记。 */
function nodesOf(testCase: CorpusCase): Set<string> {
  return new Set(testCase.edges.flatMap(edge => [edge.parent, edge.child]))
}

/** 把候选对压成可比较的键。 */
function keyOf(pair: AttributionPair): string {
  return `${pair.parent}>${pair.child}`
}

/**
 * 在给定窗口下测量语料。
 * @param window - `的` 两侧各允许的非数字、非句读字符数。
 * @param kind - 只测某一类时为该类；省略时测全部语料。
 * @returns 混淆矩阵与精确率、召回率。
 */
function measure(window: number, kind?: CaseKind): Metrics {
  let truePositives = 0
  let falsePositives = 0
  let falseNegatives = 0
  for (const testCase of CORPUS.cases) {
    if (kind !== undefined && testCase.kind !== kind) continue
    const found = new Set(attributionCandidates(testCase.text, nodesOf(testCase), window).map(keyOf))
    const truth = new Set(testCase.attributions.map(keyOf))
    for (const pair of found) {
      if (truth.has(pair)) truePositives += 1
      else falsePositives += 1
    }
    for (const pair of truth) {
      if (!found.has(pair)) falseNegatives += 1
    }
  }
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  }
}

describe('归属匹配窗口标注语料', () => {
  it('语料规模、类别与标注结构符合预注册', () => {
    expect(CORPUS.version).toBe(1)
    expect(CORPUS.frozenAt).toBe('2026-12-07')
    expect(CORPUS.annotation).toBe('README.md')
    expect(CORPUS.sentenceSource).toContain('constructed')
    expect(CORPUS.sentenceSource).toContain('no client case text')
    expect(CORPUS.cases).toHaveLength(72)
    expect(new Set(CORPUS.cases.map(testCase => testCase.id)).size).toBe(CORPUS.cases.length)
    for (const [kind, count] of Object.entries(EXPECTED_SIZE)) {
      expect(CORPUS.cases.filter(testCase => testCase.kind === kind), kind).toHaveLength(count)
    }
    for (const testCase of CORPUS.cases) {
      const nodes = nodesOf(testCase)
      if (testCase.kind.startsWith('positive-')) {
        expect(testCase.attributions.length, testCase.id).toBeGreaterThan(0)
      } else {
        expect(testCase.attributions, testCase.id).toEqual([])
      }
      for (const pair of testCase.attributions) {
        expect(nodes.has(pair.parent), `${testCase.id}: ${pair.parent}`).toBe(true)
        expect(nodes.has(pair.child), `${testCase.id}: ${pair.child}`).toBe(true)
        expect(pair.parent, testCase.id).not.toBe(pair.child)
      }
    }
  })

  it('8 字窗口与 40 字窗口的精确率、召回率', () => {
    const narrow = measure(ATTRIBUTION_WINDOW)
    const wide = measure(40)
    expect(ATTRIBUTION_WINDOW).toBe(8)
    // 权利要求引用前缀守卫（W2-13）在两种窗口下都生效，误报数按守卫后的行为记录。
    expect(narrow).toMatchObject({ truePositives: 18, falsePositives: 21, falseNegatives: 18 })
    expect(narrow.precision).toBeCloseTo(18 / 39, 10)
    expect(narrow.recall).toBeCloseTo(18 / 36, 10)
    expect(wide).toMatchObject({ truePositives: 36, falsePositives: 24, falseNegatives: 0 })
    expect(wide.precision).toBeCloseTo(36 / 60, 10)
    expect(wide.recall).toBe(1)
  })

  it('长修饰语正例在 8 字窗口全部漏报，在 40 字窗口全部命中', () => {
    expect(measure(ATTRIBUTION_WINDOW, 'positive-long')).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 18,
    })
    expect(measure(40, 'positive-long')).toMatchObject({
      truePositives: 18,
      falsePositives: 0,
      falseNegatives: 0,
    })
  })

  it('逐类误报来源可复现', () => {
    expect(measure(ATTRIBUTION_WINDOW, 'negative-claim-reference')).toMatchObject({ falsePositives: 5 })
    expect(measure(ATTRIBUTION_WINDOW, 'negative-figure-or-procedural')).toMatchObject({ falsePositives: 4 })
    expect(measure(ATTRIBUTION_WINDOW, 'negative-non-ownership')).toMatchObject({ falsePositives: 12 })
    expect(measure(40, 'negative-claim-reference')).toMatchObject({ falsePositives: 7 })
    expect(measure(40, 'negative-figure-or-procedural')).toMatchObject({ falsePositives: 5 })
    expect(measure(40, 'negative-non-ownership')).toMatchObject({ falsePositives: 12 })
  })

  it('预注册的判定规则维持 8 字窗口', () => {
    const narrow = measure(ATTRIBUTION_WINDOW)
    const wide = measure(40)
    const recovered = wide.truePositives - narrow.truePositives
    const addedFalsePositives = wide.falsePositives - narrow.falsePositives
    // 条件一：召回率至少提高 20 个百分点。
    expect(recovered).toBeGreaterThanOrEqual(0.2 * (narrow.truePositives + narrow.falseNegatives))
    // 条件二：精确率不得下降。
    expect(wide.precision).toBeGreaterThanOrEqual(narrow.precision)
    // 条件三：新增误报不超过 72 句中的 2 条；40 字窗口新增 3 条，因此不放宽。
    expect(addedFalsePositives).toBe(3)
    expect(addedFalsePositives).toBeGreaterThan(2)
  })
})
