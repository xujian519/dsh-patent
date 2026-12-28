import { describe, expect, it } from 'vitest'
import type { ChartRow, ClaimElement, ClaimRef, Mapping } from '../../src/claim-chart/protocol/types.ts'
import { deriveAllElementsCoverage } from '../../src/infringement/all-elements.ts'
import { ALL_ELEMENTS_CASES } from '../fixtures/from-mady/infringement.ts'

// 上游全面覆盖用例在 tests/fixtures/from-mady/infringement.ts（含上游路径与提交）；
// 上游由模型节点给出 all_elements_met，本模块的结论只由行级映射算出。

/** 构造一条权利要求要素。 */
function element(id: string, claimNo = 1): ClaimElement {
  return { id, claimNo, text: `特征 ${id}`, kind: 'limitation' }
}

/** 构造一条映射行。 */
function row(elementId: string, mapping: Mapping, targetId = '产品A'): ChartRow {
  return {
    elementId,
    targetId,
    quote: '引文',
    pinCite: '[产品A 图1]',
    mapping,
    state: mapping,
    verified: true,
  }
}

function independentRefs(elements: readonly ClaimElement[]): ClaimRef[] {
  return [...new Set(elements.map(element => element.claimNo))]
    .sort((left, right) => left - right)
    .map(claimNo => ({ claimNo, claimType: 'independent', refersTo: [] }))
}

function coverageOf(
  rows: readonly ChartRow[],
  targetId: string,
  elements: readonly ClaimElement[],
  claimRefs: readonly ClaimRef[] = independentRefs(elements),
) {
  return deriveAllElementsCoverage(rows, targetId, elements, claimRefs)
}

describe('deriveAllElementsCoverage', () => {
  it.each(ALL_ELEMENTS_CASES)('上游全面覆盖用例（$name）', ({ upstream, ours }) => {
    const elements = [element('1a'), element('1b')]
    const rows = upstream.allElementsMet
      ? [row('1a', 'literal'), row('1b', 'literal')]
      : [row('1a', 'literal')]
    expect(coverageOf(rows, '产品A', elements).outcome).toBe(ours)
  })

  it('全部要素字面覆盖为 literal', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'literal')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.outcome).toBe('literal')
    expect(coverage.literalElements).toEqual(['1a', '1b'])
    expect(coverage.equivalenceCandidates).toEqual([])
    expect(coverage.missingElements).toEqual([])
    expect(coverage.elementCount).toBe(2)
  })

  it('缺任一要素即 not-covered，其余要素分类不丢失', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'doe')],
      '产品A',
      [element('1a'), element('1b'), element('1c')],
    )
    expect(coverage.outcome).toBe('not-covered')
    expect(coverage.literalElements).toEqual(['1a'])
    expect(coverage.equivalenceCandidates).toEqual(['1b'])
    expect(coverage.missingElements).toEqual(['1c'])
  })

  it('无缺项但有等同候选时为 equivalence-required', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'doe')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.outcome).toBe('equivalence-required')
    expect(coverage.missingElements).toEqual([])
  })

  it('字面覆盖依赖权利要求解释时单列并降到 construction-dependent', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'literal-construction-dependent')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.outcome).toBe('construction-dependent')
    expect(coverage.literalElements).toEqual(['1a'])
    expect(coverage.constructionDependentElements).toEqual(['1b'])
  })

  it('只取指名的被诉方案目标', () => {
    const coverage = coverageOf(
      [row('1a', 'literal', 'D1'), row('1b', 'literal', '产品B')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.targetId).toBe('产品A')
    expect(coverage.outcome).toBe('not-covered')
    expect(coverage.missingElements).toEqual(['1a', '1b'])
  })

  it('现有技术侧的映射不计入被诉方案的覆盖', () => {
    const coverage = coverageOf(
      [row('1a', 'anticipation'), row('1b', 'obviousness-combination')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.outcome).toBe('not-covered')
    expect(coverage.missingElements).toEqual(['1a', '1b'])
  })

  it('仅标注权利要求解释依赖的要素归入待解释，不按缺项判不落入', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'construction-dependent')],
      '产品A',
      [element('1a'), element('1b')],
    )
    expect(coverage.outcome).toBe('construction-dependent')
    expect(coverage.constructionDependentElements).toEqual(['1b'])
    expect(coverage.missingElements).toEqual([])
  })

  it('同一要素既有字面行又要求解释时按待解释归集', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1a', 'construction-dependent')],
      '产品A',
      [element('1a')],
    )
    expect(coverage.outcome).toBe('construction-dependent')
    expect(coverage.literalElements).toEqual([])
    expect(coverage.constructionDependentElements).toEqual(['1a'])
  })

  it('要素列表为空时判 undetermined，不给实质结论', () => {
    const coverage = coverageOf([], '产品A', [])
    expect(coverage.outcome).toBe('undetermined')
    expect(coverage.elementCount).toBe(0)
    expect(coverage.claimNo).toBeUndefined()
    expect(coverage.claims).toEqual([])
  })

  it('任一权项被全部覆盖时整体结论取该权项', () => {
    const coverage = coverageOf(
      [row('1a', 'not-found'), row('2a', 'doe'), row('2b', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2), element('2b', 2)],
    )
    expect(coverage.outcome).toBe('equivalence-required')
    expect(coverage.claimNo).toBe(2)
    expect(coverage.elementCount).toBe(2)
    expect(coverage.missingElements).toEqual([])
    expect(coverage.equivalenceCandidates).toEqual(['2a'])
    expect(coverage.claims.map(claim => [claim.claimNo, claim.outcome])).toEqual([
      [1, 'not-covered'],
      [2, 'equivalence-required'],
    ])
  })

  it('低号权项覆盖更充分时整体结论取低号权项', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('1b', 'literal')],
      '产品A',
      [element('1a', 1), element('1b', 1), element('2a', 2)],
    )
    expect(coverage.outcome).toBe('literal')
    expect(coverage.claimNo).toBe(1)
    expect(coverage.literalElements).toEqual(['1a', '1b'])
    expect(coverage.claims[1]?.missingElements).toEqual(['2a'])
  })

  it('整体结论按覆盖充分度排序：待解释优先于需等同', () => {
    const coverage = coverageOf(
      [row('1a', 'doe'), row('2a', 'literal-construction-dependent')],
      '产品A',
      [element('1a', 1), element('2a', 2)],
    )
    expect(coverage.outcome).toBe('construction-dependent')
    expect(coverage.claimNo).toBe(2)
    expect(coverage.claims.map(claim => claim.outcome)).toEqual(['equivalence-required', 'construction-dependent'])
  })

  it('多个权项结论相同时取权项号最小者，逐权项结论按权项号升序', () => {
    const coverage = coverageOf(
      [row('1a', 'literal'), row('2a', 'literal')],
      '产品A',
      [element('2a', 2), element('1a', 1)],
    )
    expect(coverage.outcome).toBe('literal')
    expect(coverage.claimNo).toBe(1)
    expect(coverage.literalElements).toEqual(['1a'])
    expect(coverage.claims.map(claim => claim.claimNo)).toEqual([1, 2])
  })

  it('每个要素只在首个命中的分类中出现一次', () => {
    const result = coverageOf(
      [row('1a', 'doe'), row('1a', 'literal')],
      '产品A',
      [element('1a')],
    )
    expect(result.outcome).toBe('literal')
    expect(result.literalElements).toEqual(['1a'])
    expect(result.equivalenceCandidates).toEqual([])
  })

  it('缺少权利要求引用关系时不按独立权项判 literal，返回 undetermined 并注明原因', () => {
    const result = deriveAllElementsCoverage(
      [row('1a', 'literal'), row('2a', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2)],
      undefined,
    )
    expect(result.outcome).toBe('undetermined')
    expect(result.unassessedReason).toContain('引用关系')
    expect(result.claims.map(claim => claim.outcome)).toEqual(['undetermined', 'undetermined'])
  })

  it('从属权项未说明所引用权项或缺少权项记录时返回 undetermined', () => {
    const emptyParent = deriveAllElementsCoverage(
      [row('2a', 'literal')],
      '产品A',
      [element('2a', 2)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'dependent', refersTo: [] },
      ],
    )
    expect(emptyParent.outcome).toBe('undetermined')
    expect(emptyParent.unassessedReason).toContain('未说明所引用')
    const missingClaim = deriveAllElementsCoverage(
      [row('2a', 'literal')],
      '产品A',
      [element('2a', 2)],
      [{ claimNo: 1, claimType: 'independent', refersTo: [] }],
    )
    expect(missingClaim.outcome).toBe('undetermined')
    expect(missingClaim.unassessedReason).toContain('缺少权利要求 2')
  })

  it('独立权利要求带引用关系时判 undetermined 并说明原因', () => {
    const result = deriveAllElementsCoverage(
      [row('2a', 'literal')],
      '产品A',
      [element('2a', 2)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'independent', refersTo: [1] },
      ],
    )
    expect(result.outcome).toBe('undetermined')
    expect(result.unassessedReason).toContain('独立权利要求 2 不应包含引用关系')
  })

  it('引用链中的从属权项未说明引用关系时判 undetermined', () => {
    const result = deriveAllElementsCoverage(
      [row('2a', 'literal')],
      '产品A',
      [element('2a', 2)],
      [
        { claimNo: 1, claimType: 'dependent', refersTo: [] },
        { claimNo: 2, claimType: 'dependent', refersTo: [1] },
      ],
    )
    expect(result.outcome).toBe('undetermined')
    expect(result.unassessedReason).toContain('引用链中权利要求 1 未说明所引用权项')
  })

  it('多项从属按最佳路径取结论，引用权项无要素时不得按空集并入', () => {
    const result = deriveAllElementsCoverage(
      [row('1a', 'literal'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('3a', 3)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'independent', refersTo: [] },
        { claimNo: 3, claimType: 'dependent', refersTo: [1, 2] },
      ],
    )
    const claimThree = result.claims.find(claim => claim.claimNo === 3)
    expect(claimThree?.outcome).toBe('literal')
    expect(claimThree?.elementCount).toBe(2)
    expect(claimThree?.unassessedReason).toContain('权利要求 2 缺少要素记录')
    expect(result.outcome).toBe('literal')

    const swapped = deriveAllElementsCoverage(
      [row('1a', 'literal'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('3a', 3)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'independent', refersTo: [] },
        { claimNo: 3, claimType: 'dependent', refersTo: [2, 1] },
      ],
    )
    const swappedThree = swapped.claims.find(claim => claim.claimNo === 3)
    expect(swappedThree?.outcome).toBe('literal')
    expect(swappedThree?.elementCount).toBe(2)
    expect(swappedThree?.unassessedReason).toContain('权利要求 2 缺少要素记录')

    const betterSecondPath = deriveAllElementsCoverage(
      [row('1a', 'doe'), row('2a', 'literal'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2), element('3a', 3)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'independent', refersTo: [] },
        { claimNo: 3, claimType: 'dependent', refersTo: [1, 2] },
      ],
    )
    const betterThree = betterSecondPath.claims.find(claim => claim.claimNo === 3)
    expect(betterThree?.outcome).toBe('literal')
    expect(betterThree?.elementCount).toBe(2)

    const equalPaths = deriveAllElementsCoverage(
      [row('1a', 'literal'), row('2a', 'literal'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2), element('3a', 3)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'independent', refersTo: [] },
        { claimNo: 3, claimType: 'dependent', refersTo: [1, 2] },
      ],
    )
    expect(equalPaths.claims.find(claim => claim.claimNo === 3)?.elementCount).toBe(2)
  })

  it('单项从属引用的独立权项没有任何要素记录时判 undetermined，不按附加特征判 literal', () => {
    const result = deriveAllElementsCoverage(
      [row('2a', 'literal')],
      '产品A',
      [element('2a', 2)],
      [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'dependent', refersTo: [1] },
      ],
    )
    expect(result.outcome).toBe('undetermined')
    expect(result.claims.find(claim => claim.claimNo === 2)?.outcome).toBe('undetermined')
    expect(result.unassessedReason).toContain('引用链中权利要求 1 缺少要素记录')
    expect(result.missingElements).toEqual([])
  })

  it('传递闭包并入嵌套从属链的全部要素，并保持待解释与等同的优先级', () => {
    const refs: ClaimRef[] = [
      { claimNo: 1, claimType: 'independent', refersTo: [] },
      { claimNo: 2, claimType: 'dependent', refersTo: [1] },
      { claimNo: 3, claimType: 'dependent', refersTo: [2] },
    ]
    const allLiteral = deriveAllElementsCoverage(
      [row('1a', 'literal'), row('2a', 'literal'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2), element('3a', 3)],
      refs,
    )
    expect(allLiteral.outcome).toBe('literal')
    expect(allLiteral.claimNo).toBe(1)
    const allThree = allLiteral.claims.find(claim => claim.claimNo === 3)
    expect(allThree?.outcome).toBe('literal')
    expect(allThree?.elementCount).toBe(3)
    expect(allLiteral.claims.find(claim => claim.claimNo === 2)?.elementCount).toBe(2)

    const mixed = deriveAllElementsCoverage(
      [row('1a', 'literal-construction-dependent'), row('2a', 'doe'), row('3a', 'literal')],
      '产品A',
      [element('1a', 1), element('2a', 2), element('3a', 3)],
      refs,
    )
    const three = mixed.claims.find(claim => claim.claimNo === 3)
    expect(three?.outcome).toBe('construction-dependent')
    expect(three?.literalElements).toEqual(['3a'])
    expect(three?.equivalenceCandidates).toEqual(['2a'])
    expect(three?.constructionDependentElements).toEqual(['1a'])
  })
})
