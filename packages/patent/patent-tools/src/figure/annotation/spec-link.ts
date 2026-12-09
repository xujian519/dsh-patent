/**
 * 说明书联动建议：把 PDIR-S 的标号与说明书正文中的名称／标号对、图号引用
 * 对照，输出可定位到段落的 `SpecLinkFinding`。本模块只读正文，不提供改写操作。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation/spec-link
 */

import { SPEC_PART_HEADINGS, extractNameNumeralPairMatches } from '@deepseek-ai/dsh-patent-core'
import type {
  Component,
  FigureId,
  PdirFigure,
  PdirSemantic,
  SpecLinkFinding,
} from '@deepseek-ai/dsh-patent-core'
import { normalizeNumeral } from '../numeral-token.ts'
import { specificationParagraphs } from '../semantics/paragraphs.ts'

/** 联动查询输入。 */
export type SpecLinkInput = {
  /** 说明书 Markdown 全文。 */
  readonly specification: string
  /** 案件级 PDIR-S。 */
  readonly pdir: PdirSemantic
  /** 要对照的图。 */
  readonly figureId: FigureId
}

/** 正文中的一个标号命中。 */
type NumericHit = {
  readonly name: string
  readonly paragraph: string
}

/**
 * 生成说明书联动发现。
 *
 * 图面期望取 PDIR-S 中本图组件的标号；正文期望取各段落抽出的名称／标号对。
 * 缺失与名称不一致按阻断级报告；图号引用缺失按提示级报告。结果不修改正文。
 * @param input - 说明书、PDIR-S 与图 id。
 * @returns 按图号与标号排序的发现；没有差异时为空数组。
 */
export function findSpecLinkFindings(input: SpecLinkInput): SpecLinkFinding[] {
  const figure = requireFigure(input.pdir, input.figureId)
  const components = figure.components
    .map(id => input.pdir.document.components.find(component => component.id === id))
    .filter((component): component is Component => component !== undefined)
  const findings: SpecLinkFinding[] = []
  const expected = new Map<string, Component>()
  for (const component of components) {
    const numeral = component.numeral === undefined ? undefined : normalizeNumeral(component.numeral)
    if (numeral === undefined) continue
    const existing = expected.get(numeral)
    if (existing !== undefined) {
      // PDIR 不变量要求同一图内标号唯一；真出现时报告冲突，不静默覆盖前一个部件。
      findings.push({
        kind: 'numeral-duplicate-in-figure',
        locator: { figureNumber: figure.number, figureId: figure.id, numeral, name: component.name },
        suggestion: `图面标号 ${numeral} 同时用于「${existing.name}」与「${component.name}」；同一图内标号应唯一，请重新分配。`,
        severity: 'blocking',
      })
      continue
    }
    expected.set(numeral, component)
  }
  const hits = collectHits(input.specification)
  for (const [numeral, component] of expected) {
    const numeralHits = hits.get(numeral)
    if (numeralHits === undefined) {
      findings.push({
        kind: 'numeral-missing-in-spec',
        locator: { figureNumber: figure.number, figureId: figure.id, numeral },
        suggestion: `在说明书中补充标号 ${numeral}（${component.name}）的名称与引用；不要只改图面。`,
        severity: 'blocking',
      })
      continue
    }
    // 同一标号可能在多段以不同名称出现；逐处比对，不只信首次命中。
    for (const hit of numeralHits) {
      if (component.name.trim() === hit.name.trim()) continue
      findings.push({
        kind: 'name-mismatch',
        locator: {
          figureNumber: figure.number,
          figureId: figure.id,
          numeral,
          name: hit.name,
          paragraph: hit.paragraph,
        },
        suggestion: `图面部件名「${component.name}」与说明书「${hit.name}」不一致；请确认应以哪一处为准。`,
        severity: 'blocking',
      })
    }
  }
  const figureNumerals = new Set(expected.keys())
  for (const [numeral, numeralHits] of hits) {
    if (figureNumerals.has(numeral)) continue
    if (input.pdir.document.components.some(component =>
      component.numeral !== undefined && normalizeNumeral(component.numeral) === numeral)) {
      continue
    }
    const hit = numeralHits[0] as NumericHit
    findings.push({
      kind: 'numeral-missing-in-figure',
      locator: {
        figureNumber: figure.number,
        figureId: figure.id,
        numeral,
        name: hit.name,
        paragraph: hit.paragraph,
      },
      suggestion: `说明书的标号 ${numeral}（${hit.name}）未出现在任何图面部件中；请补充图面标记或核对正文。`,
      severity: 'blocking',
    })
  }
  if (!hasFigureReference(input.specification, figure.number)) {
    findings.push({
      kind: 'figure-ref-mismatch',
      locator: { figureNumber: figure.number, figureId: figure.id },
      suggestion: `说明书没有出现「图${String(figure.number)}」的引用；请检查附图说明与正文引用。`,
      severity: 'advisory',
    })
  }
  return findings.sort((left, right) => findingKey(left) < findingKey(right) ? -1 : 1)
}

/**
 * 收集每个标号在正文中的全部命中。
 *
 * 同一标号可能在多段（甚至同一段）以不同名称出现；名称比对要逐处进行，
 * 只保留首次命中会漏掉后面写成另一名称的段落。同一段落内重复的同名不再重复记录。
 * @param specification - 说明书 Markdown 全文。
 * @returns 标号到命中列表的映射，按出现顺序。
 */
function collectHits(specification: string): Map<string, NumericHit[]> {
  const hits = new Map<string, NumericHit[]>()
  for (const paragraph of specificationParagraphs(specification)) {
    const locator = `${SPEC_PART_HEADINGS[paragraph.partId]}#${String(paragraph.index)}`
    for (const pair of extractNameNumeralPairMatches(paragraph.text)) {
      const numeral = normalizeNumeral(pair.numeral)
      /* v8 ignore next -- 抽取器的 numeral 由模式保证可归一，这里只为类型收窄。 */
      if (numeral === undefined) continue
      const list = hits.get(numeral) ?? []
      if (list.some(hit => hit.name === pair.name && hit.paragraph === locator)) continue
      list.push({ name: pair.name, paragraph: locator })
      hits.set(numeral, list)
    }
  }
  return hits
}

/** 正文是否引用图号；允许「图 1」的空白写法。 */
function hasFigureReference(specification: string, figureNumber: number): boolean {
  return new RegExp(`图\\s*${String(figureNumber)}(?!\\d)`, 'u').test(specification)
}

/** 排序键：先图号与标号，再发现类型。 */
function findingKey(finding: SpecLinkFinding): string {
  return `${String(finding.locator.figureNumber)}\u0000${finding.locator.numeral ?? ''}\u0000${finding.kind}`
}

/** 取图；调用方已按 artifact 校验图存在。 */
function requireFigure(pdir: PdirSemantic, figureId: FigureId): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  /* v8 ignore next -- artifact 校验已保证图存在；缺失是运行时缺陷。 */
  if (figure === undefined) throw new Error(`PDIR 中没有附图 ${figureId}`)
  return figure
}
