/**
 * 版本与补正复核：并排对照原始申请日材料与当前版本，分类列出排版、标号、零件增删、
 * 关系与几何变化，并为新增或改动内容给出原始披露位置。
 *
 * 差异按两个不可变版本的 PDIR-S、PDIR-G 与摘要计算：仅坐标移动/重排记为排版变化，
 * 不改写 `technicalChanged`；零件/关系/几何本体变化要求专业复核；后补材料宣称的
 * 原始引文必须在原始披露中逐字定位，定位不到记矛盾。旧回执只有在宿主从受信存储
 * 读取并验签、且绑定摘要与当前版本一致时才有效，调用方声明摘要不能替代验签。
 * @module @deepseek-ai/dsh-patent-tools/figure/version-review
 */

import {
  canonicalJson,
  locateQuote,
  SPEC_PART_HEADINGS,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  Component,
  FigureId,
  Geometry,
  PdirGeometry,
  PdirSemantic,
  Relation,
} from '@deepseek-ai/dsh-patent-core'
import { specificationParagraphs } from './semantics/paragraphs.ts'
import { translateSvgPathData } from './svg-path-transform.ts'

/** 一个不可变版本的对照输入。 */
export type VersionReviewSnapshot = {
  /** 制品引用（`drawing_artifact@...`）；本地版本可缺省。 */
  readonly artifactRef?: string
  readonly artifactDigest: string
  readonly semanticDigest: string
  readonly pdir: PdirSemantic
  readonly geometry?: PdirGeometry
  readonly svgSha256?: string
}

/** 宣称来自原始申请日的引文；必须能在原始披露中逐字定位。 */
export type ClaimedOriginalBasis = {
  readonly subject: 'component' | 'relation'
  readonly id: string
  readonly quote: string
}

/**
 * 受信存储与验签后的旧回执事实；只有宿主从权威存储读取信封并校验签发者、
 * 签名、案件、scope 与结论后才可提供。
 */
export type PreviousReceiptVerification = {
  readonly receiptRef: string
  readonly scope: string
  readonly issuer: string
  readonly decision: 'approved' | 'rejected'
  readonly semanticDigest?: string
  readonly artifactDigest?: string
}

/** 旧回执（语义或交付）；调用方声明的摘要不能替代受信存储读取与验签。 */
export type PreviousReceipt = {
  readonly receiptRef: string
  readonly scope?: string
  readonly semanticDigest?: string
  readonly artifactDigest?: string
  /** 宿主验签结果；缺省时旧回执一律视为未验证。 */
  readonly verification?: PreviousReceiptVerification
}

/** 版本与补正复核输入。 */
export type VersionReviewInput = {
  readonly caseId: CaseId
  readonly figureId: FigureId
  /** 原始申请日版本（或指定的较早不可变版本）。 */
  readonly original: VersionReviewSnapshot
  /** 当前版本。 */
  readonly current: VersionReviewSnapshot
  /** 原始申请日材料全文与可重读来源引用。 */
  readonly originalDisclosure?: { readonly text: string; readonly sourceRef: string }
  /** 宣称来自原始材料的具体引文。 */
  readonly claimedOriginal?: readonly ClaimedOriginalBasis[]
  /** 旧回执；用于核对它能否批准当前版本。 */
  readonly previousReceipt?: PreviousReceipt
}

/** 差异分类。 */
export type VersionReviewCategory =
  | 'layout'
  | 'numerals'
  | 'component-added'
  | 'component-removed'
  | 'component-changed'
  | 'relation-added'
  | 'relation-removed'
  | 'relation-changed'
  | 'geometry-changed'

/** 原始披露位置。 */
export type OriginalDisclosureLocation = {
  readonly found: boolean
  readonly sourceRef?: string
  readonly paragraph?: string
  readonly quote?: string
  readonly range?: { readonly start: number; readonly end: number }
}

/** 一条版本差异。 */
export type VersionReviewDifference = {
  readonly category: VersionReviewCategory
  readonly code: string
  readonly message: string
  readonly subjectKind: 'component' | 'relation' | 'geometry' | 'numeral' | 'layout'
  readonly subjectId?: string
  readonly originalValue?: string
  readonly currentValue?: string
  readonly originalDisclosure?: OriginalDisclosureLocation
  readonly requiresProfessionalReview: boolean
}

/** 宣称原始依据的核验结论。 */
export type ClaimedOriginalFinding = {
  readonly subject: 'component' | 'relation'
  readonly id: string
  readonly quote: string
  readonly status: 'located' | 'not-found' | 'unverified'
  readonly location?: OriginalDisclosureLocation
  readonly message: string
}

/** 旧回执有效性；密码学校验与摘要绑定分开报告，只有两者同时成立才算有效。 */
export type PreviousReceiptStatus = {
  readonly receiptRef: string
  readonly status: 'verified' | 'stale' | 'unverified'
  /** 受信存储读取与签发者/签名/决定校验是否通过。 */
  readonly verified: boolean
  readonly boundToCurrent: boolean
  readonly reason: string
}

/** 版本摘要。 */
export type VersionSummary = {
  readonly artifactRef?: string
  readonly artifactDigest: string
  readonly semanticDigest: string
  readonly svgSha256?: string
}

/** 版本与补正复核结果。 */
export type VersionReviewResult = {
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly original: VersionSummary
  readonly current: VersionSummary
  readonly differences: readonly VersionReviewDifference[]
  readonly claimedOriginalFindings: readonly ClaimedOriginalFinding[]
  readonly previousReceipt?: PreviousReceiptStatus
  readonly technicalChanged: boolean
  readonly layoutOnly: boolean
  readonly requiresProfessionalReview: boolean
  readonly status: 'unchanged' | 'layout-only' | 'requires-professional-review' | 'contradiction'
  readonly summary: string
}

/** 版本摘要投影。 */
function summarize(snapshot: VersionReviewSnapshot): VersionSummary {
  return {
    ...(snapshot.artifactRef === undefined ? {} : { artifactRef: snapshot.artifactRef }),
    artifactDigest: snapshot.artifactDigest,
    semanticDigest: snapshot.semanticDigest,
    ...(snapshot.svgSha256 === undefined ? {} : { svgSha256: snapshot.svgSha256 }),
  }
}

/** 数值精度归一（毫米三位小数），避免浮点噪声算作变化。 */
function roundMm(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** 把 path 数据平移到首点原点，消去纯平移对技术签名的影响。 */
function normalizedPathData(d: string): string {
  const numbers = [...d.matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)].map(match => Number(match[0]))
  if (numbers.length < 2) return d
  try {
    return translateSvgPathData(d, -(numbers[0] as number), -(numbers[1] as number))
  } catch {
    // 非法 path 无法平移，按原文本比较，避免隐藏形状或命令变化。
    return d
  }
}

/** 原始 SVG 片段的技术签名：忽略纯平移属性，保留尺寸、形状命令与内容。 */
function rawTechnicalSignature(svg: string): string {
  return svg
    .replace(/\btransform\s*=\s*["']translate\([^)]*\)["']/gi, '')
    .replace(/\b(?:x|y|cx|cy|x1|y1|x2|y2)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\bd\s*=\s*"([^"]*)"/gi, (_match, path: string) => `d="${normalizedPathData(path)}"`)
    .replace(/\bd\s*=\s*'([^']*)'/gi, (_match, path: string) => `d='${normalizedPathData(path)}'`)
}

/** 图元的主体技术签名：忽略绝对坐标位置，保留方向、形状、文字与呈现属性。 */
/** 序列化可缺省字段：顶层 `undefined` 单独编码，避免 canonicalJson 拒绝可选字段缺省。 */
function canonicalValue(value: unknown): string {
  return value === undefined ? 'undefined' : canonicalJson(value)
}

function technicalSignature(element: Geometry): string {
  const shape = element.shape
  const head = [
    element.role,
    `${element.owner.kind}:${String(element.owner.id)}`,
    shape.kind,
    element.fill ?? '',
    element.fillRule ?? '',
    element.lineStyle ?? '',
    element.visibility ?? '',
    element.textAnchor ?? '',
    element.textDirection ?? '',
    element.appearance.stylePointer,
  ].join('|')
  switch (shape.kind) {
    case 'line': {
      const dx = roundMm(shape.to.xMm - shape.from.xMm)
      const dy = roundMm(shape.to.yMm - shape.from.yMm)
      return `${head}|dx:${String(dx)}|dy:${String(dy)}`
    }
    case 'polyline': {
      const origin = shape.points[0]
      if (origin === undefined) return `${head}|empty:${String(shape.closed)}`
      const relative = shape.points.map(point =>
        `${String(roundMm(point.xMm - origin.xMm))},${String(roundMm(point.yMm - origin.yMm))}`)
      return `${head}|closed:${String(shape.closed)}|points:${relative.join(' ')}`
    }
    case 'circle':
      return `${head}|r:${String(roundMm(shape.radiusMm))}`
    case 'path':
      return `${head}|${normalizedPathData(shape.d)}`
    case 'text':
      return `${head}|text:${shape.text}`
    case 'raw':
      return `${head}|raw:${rawTechnicalSignature(shape.svg)}`
  }
}

/** 图元是否属于排版承载（标注/文字/引线），增删只记排版变化。 */
function isPresentationElement(element: Geometry): boolean {
  if (element.owner.kind === 'annotation') return true
  return element.role === 'numeral' || element.role === 'caption' || element.role === 'view-name'
    || element.role === 'leader'
}

/** 构造原始披露位置查询器。 */
function disclosureLocator(input: VersionReviewInput): {
  locate: (quotes: readonly string[]) => OriginalDisclosureLocation
  locateParagraph: (required: readonly string[]) => OriginalDisclosureLocation
} {
  const disclosure = input.originalDisclosure
  if (disclosure === undefined) {
    const empty: OriginalDisclosureLocation = { found: false }
    return {
      locate: () => empty,
      locateParagraph: () => empty,
    }
  }
  const paragraphs = specificationParagraphs(disclosure.text)
  const paragraphOf = (slice: string): string | undefined => {
    const match = paragraphs.find(paragraph => locateQuote(slice, paragraph.text).matched)
    return match === undefined
      ? undefined
      : `${SPEC_PART_HEADINGS[match.partId]}#${String(match.index)}`
  }
  const location = (slice: string, range: { readonly start: number; readonly end: number }): OriginalDisclosureLocation => {
    const paragraph = paragraphOf(slice)
    return {
      found: true,
      sourceRef: disclosure.sourceRef,
      ...(paragraph === undefined ? {} : { paragraph }),
      quote: slice,
      range,
    }
  }
  const locate = (quotes: readonly string[]): OriginalDisclosureLocation => {
    for (const quote of quotes) {
      const trimmed = quote.trim()
      if (trimmed === '') continue
      const anchor = locateQuote(trimmed, disclosure.text)
      if (!anchor.matched || anchor.range === undefined) continue
      const slice = disclosure.text.slice(anchor.range.start, anchor.range.end)
      return location(slice, { start: anchor.range.start, end: anchor.range.end })
    }
    return { found: false, sourceRef: disclosure.sourceRef }
  }
  const locateParagraph = (required: readonly string[]): OriginalDisclosureLocation => {
    const terms = required.map(term => term.trim()).filter(term => term !== '')
    if (terms.length === 0) return { found: false, sourceRef: disclosure.sourceRef }
    for (const paragraph of paragraphs) {
      if (!terms.every(term => paragraph.text.includes(term))) continue
      return {
        found: true,
        sourceRef: disclosure.sourceRef,
        paragraph: `${SPEC_PART_HEADINGS[paragraph.partId]}#${String(paragraph.index)}`,
        quote: paragraph.text,
      }
    }
    return { found: false, sourceRef: disclosure.sourceRef }
  }
  return { locate, locateParagraph }
}

/** 关系原始披露位置：优先标签，否则要求同一段同时提到两端名称/标号。 */
function relationLocation(
  locator: ReturnType<typeof disclosureLocator>,
  relation: Relation,
  components: ReadonlyMap<string, Component>,
): OriginalDisclosureLocation {
  const label = relation.label?.trim() ?? ''
  if (label !== '') {
    const byLabel = locator.locate([label])
    if (byLabel.found) return byLabel
  }
  const source = components.get(String(relation.source))
  const target = components.get(String(relation.target))
  const terms = [source, target].flatMap((component) => {
    if (component === undefined) return []
    const numeral = component.numeral?.trim() ?? ''
    const name = component.name.trim()
    return [numeral, name].filter(value => value !== '')
  })
  return locator.locateParagraph(terms)
}

/** 关系字段差异描述。 */
function relationChangeCode(before: Relation, after: Relation): string {
  if (before.source === after.target && before.target === after.source) return 'relation-reversed'
  if (before.kind !== after.kind) return 'relation-kind-changed'
  if (before.direction !== after.direction) return 'relation-direction-changed'
  if (before.label !== after.label) return 'relation-label-changed'
  return 'relation-endpoints-changed'
}

/**
 * 构造版本与补正复核结果。
 *
 * 比较两侧 PDIR-S 组件/关系/载荷与 PDIR-G 几何；仅位置或排版承载变化算排版/标号，
 * 其余变化要求专业复核。宣称的原始引文不在原始披露内即判矛盾；旧回执绑定摘要
 * 与当前版本不同则标 stale。
 * @param input - 两版不可变快照、原始披露、宣称依据与旧回执。
 * @returns 分类差异、原始披露位置、旧回执状态与总状态。
 */
export function reviewFigureVersion(input: VersionReviewInput): VersionReviewResult {
  const locator = disclosureLocator(input)
  const differences: VersionReviewDifference[] = []
  const beforeComponents = new Map<string, Component>(input.original.pdir.document.components.map(item => [String(item.id), item]))
  const afterComponents = new Map<string, Component>(input.current.pdir.document.components.map(item => [String(item.id), item]))
  for (const [id, after] of afterComponents) {
    const before = beforeComponents.get(id)
    if (before === undefined) {
      differences.push({
        category: 'component-added',
        code: 'component-added',
        message: `新增部件 ${after.name || String(after.id)}${after.numeral ?? ''}`,
        subjectKind: 'component',
        subjectId: id,
        currentValue: `${after.name}${after.numeral ?? ''}`,
        originalDisclosure: locator.locate([after.name, `${after.name}${after.numeral ?? ''}`]),
        requiresProfessionalReview: true,
      })
      continue
    }
    if ((before.numeral ?? '') !== (after.numeral ?? '')) {
      differences.push({
        category: 'numerals',
        code: 'numeral-changed',
        message: `部件 ${after.name || id} 的标号由 ${before.numeral ?? '无'} 改为 ${after.numeral ?? '无'}`,
        subjectKind: 'numeral',
        subjectId: id,
        originalValue: before.numeral ?? '',
        currentValue: after.numeral ?? '',
        originalDisclosure: locator.locate([after.name, `${after.name}${after.numeral ?? ''}`]),
        requiresProfessionalReview: true,
      })
    }
    if (before.name !== after.name || before.kind !== after.kind || before.parent !== after.parent) {
      differences.push({
        category: 'component-changed',
        code: 'component-changed',
        message: `部件 ${id} 的名称/类型/上级发生变化`,
        subjectKind: 'component',
        subjectId: id,
        originalValue: `${before.name}|${before.kind}|${String(before.parent ?? '')}`,
        currentValue: `${after.name}|${after.kind}|${String(after.parent ?? '')}`,
        originalDisclosure: locator.locate([after.name, before.name]),
        requiresProfessionalReview: true,
      })
    }
    if (canonicalJson(before.evidence) !== canonicalJson(after.evidence)) {
      differences.push({
        category: 'component-changed',
        code: 'component-evidence-changed',
        message: `部件 ${id} 的依据发生变化`,
        subjectKind: 'component',
        subjectId: id,
        originalValue: canonicalJson(before.evidence),
        currentValue: canonicalJson(after.evidence),
        originalDisclosure: locator.locate([after.name, before.name]),
        requiresProfessionalReview: true,
      })
    }
  }
  for (const [id, before] of beforeComponents) {
    if (afterComponents.has(id)) continue
    differences.push({
      category: 'component-removed',
      code: 'component-removed',
      message: `删除部件 ${before.name || id}${before.numeral ?? ''}`,
      subjectKind: 'component',
      subjectId: id,
      originalValue: `${before.name}${before.numeral ?? ''}`,
      originalDisclosure: locator.locate([before.name, `${before.name}${before.numeral ?? ''}`]),
      requiresProfessionalReview: true,
    })
  }
  const beforeRelations = new Map<string, Relation>(input.original.pdir.document.relations.map(item => [String(item.id), item]))
  const afterRelations = new Map<string, Relation>(input.current.pdir.document.relations.map(item => [String(item.id), item]))
  for (const [id, after] of afterRelations) {
    const before = beforeRelations.get(id)
    if (before === undefined) {
      differences.push({
        category: 'relation-added',
        code: 'relation-added',
        message: `新增关系 ${String(after.source)}→${String(after.target)}（${after.kind}）`,
        subjectKind: 'relation',
        subjectId: id,
        currentValue: canonicalJson(after),
        originalDisclosure: relationLocation(locator, after, afterComponents),
        requiresProfessionalReview: true,
      })
      continue
    }
    if (canonicalJson(before) !== canonicalJson(after)) {
      const code = relationChangeCode(before, after)
      differences.push({
        category: 'relation-changed',
        code,
        message: `关系 ${id} 发生变化：${code}`,
        subjectKind: 'relation',
        subjectId: id,
        originalValue: canonicalJson(before),
        currentValue: canonicalJson(after),
        originalDisclosure: relationLocation(locator, after, afterComponents),
        requiresProfessionalReview: true,
      })
    }
  }
  for (const [id, before] of beforeRelations) {
    if (afterRelations.has(id)) continue
    differences.push({
      category: 'relation-removed',
      code: 'relation-removed',
      message: `删除关系 ${String(before.source)}→${String(before.target)}（${before.kind}）`,
      subjectKind: 'relation',
      subjectId: id,
      originalValue: canonicalJson(before),
      originalDisclosure: relationLocation(locator, before, beforeComponents),
      requiresProfessionalReview: true,
    })
  }
  // 图形载荷（如剖视轮廓/连线）在无几何对照时也用于识别几何变化。
  const beforeFigures = new Map(input.original.pdir.figures.map(figure => [String(figure.id), figure]))
  const afterFigures = new Map(input.current.pdir.figures.map(figure => [String(figure.id), figure]))
  for (const [figureId, afterFigure] of afterFigures) {
    const beforeFigure = beforeFigures.get(figureId)
    if (beforeFigure === undefined) continue
    const pushFigureChange = (
      category: VersionReviewDifference['category'],
      code: string,
      message: string,
      subjectKind: VersionReviewDifference['subjectKind'] = 'geometry',
    ): void => {
      differences.push({
        category,
        code,
        message,
        subjectKind,
        subjectId: figureId,
        requiresProfessionalReview: true,
      })
    }
    if (beforeFigure.number !== afterFigure.number) {
      pushFigureChange('numerals', 'figure-number-changed', `图号由 ${String(beforeFigure.number)} 改为 ${String(afterFigure.number)}`, 'numeral')
    }
    if (beforeFigure.typeId !== afterFigure.typeId) {
      pushFigureChange('geometry-changed', 'figure-type-changed', `图 ${String(afterFigure.number)} 的图型由 ${beforeFigure.typeId} 改为 ${afterFigure.typeId}`)
    }
    if (canonicalJson(beforeFigure.views) !== canonicalJson(afterFigure.views)) {
      pushFigureChange('geometry-changed', 'figure-views-changed', `图 ${String(afterFigure.number)} 的视图定义发生变化`)
    }
    if (canonicalJson(beforeFigure.annotations) !== canonicalJson(afterFigure.annotations)) {
      pushFigureChange('geometry-changed', 'figure-annotations-changed', `图 ${String(afterFigure.number)} 的标注定义发生变化`)
    }
    if (canonicalJson(beforeFigure.constraints) !== canonicalJson(afterFigure.constraints)) {
      pushFigureChange('geometry-changed', 'figure-constraints-changed', `图 ${String(afterFigure.number)} 的约束定义发生变化`)
    }
    if (canonicalJson(beforeFigure.issues) !== canonicalJson(afterFigure.issues)) {
      pushFigureChange('geometry-changed', 'figure-issues-changed', `图 ${String(afterFigure.number)} 的问题记录发生变化`)
    }
    if (canonicalJson(beforeFigure.components) !== canonicalJson(afterFigure.components)) {
      pushFigureChange('component-changed', 'figure-components-changed', `图 ${String(afterFigure.number)} 的组件成员发生变化`, 'component')
    }
    if (canonicalJson(beforeFigure.relations) !== canonicalJson(afterFigure.relations)) {
      pushFigureChange('relation-changed', 'figure-relations-changed', `图 ${String(afterFigure.number)} 的关系成员发生变化`, 'relation')
    }
    if (canonicalValue(beforeFigure.content) !== canonicalValue(afterFigure.content)) {
      pushFigureChange('geometry-changed', 'figure-content-changed', `图 ${String(afterFigure.number)} 的内容/来源标识发生变化`)
    }
    if (canonicalValue(beforeFigure.payload) !== canonicalValue(afterFigure.payload)) {
      pushFigureChange('geometry-changed', 'figure-payload-changed', `图 ${String(afterFigure.number)} 的图型语义载荷发生变化`)
    }
  }
  const beforeGeometry = input.original.geometry
  const afterGeometry = input.current.geometry
  if (beforeGeometry !== undefined && afterGeometry !== undefined) {
    if (beforeGeometry.widthMm !== afterGeometry.widthMm || beforeGeometry.heightMm !== afterGeometry.heightMm) {
      differences.push({
        category: 'geometry-changed',
        code: 'figure-canvas-changed',
        message: '图面画布尺寸发生变化',
        subjectKind: 'geometry',
        requiresProfessionalReview: true,
      })
    }
    if (canonicalJson(beforeGeometry.anchors) !== canonicalJson(afterGeometry.anchors)) {
      differences.push({
        category: 'geometry-changed',
        code: 'figure-anchors-changed',
        message: '图面锚点发生变化',
        subjectKind: 'geometry',
        requiresProfessionalReview: true,
      })
    }
    const beforeElements = new Map(beforeGeometry.elements.map(element => [element.id, element]))
    const afterElements = new Map(afterGeometry.elements.map(element => [element.id, element]))
    for (const [id, after] of afterElements) {
      const before = beforeElements.get(id)
      if (before === undefined) {
        const presentation = isPresentationElement(after)
        differences.push(presentation
          ? {
            category: 'layout',
            code: 'layout-element-added',
            message: `新增排版图元 ${id}`,
            subjectKind: 'layout',
            subjectId: id,
            requiresProfessionalReview: false,
          }
          : {
            category: 'geometry-changed',
            code: 'geometry-element-added',
            message: `新增几何图元 ${id}`,
            subjectKind: 'geometry',
            subjectId: id,
            currentValue: technicalSignature(after),
            requiresProfessionalReview: true,
          })
        continue
      }
      if (technicalSignature(before) !== technicalSignature(after)) {
        differences.push({
          category: 'geometry-changed',
          code: 'geometry-element-changed',
          message: `几何图元 ${id} 的形状或样式发生变化`,
          subjectKind: 'geometry',
          subjectId: id,
          originalValue: technicalSignature(before),
          currentValue: technicalSignature(after),
          requiresProfessionalReview: true,
        })
      } else if (before.viewId !== after.viewId || before.hatchGroup !== after.hatchGroup) {
        differences.push({
          category: 'geometry-changed',
          code: 'geometry-element-ownership-changed',
          message: `几何图元 ${id} 的视图或剖面线分组发生变化`,
          subjectKind: 'geometry',
          subjectId: id,
          originalValue: `${String(before.viewId ?? '')}|${String(before.hatchGroup ?? '')}`,
          currentValue: `${String(after.viewId ?? '')}|${String(after.hatchGroup ?? '')}`,
          requiresProfessionalReview: true,
        })
      } else if (canonicalJson(before.shape) !== canonicalJson(after.shape)) {
        differences.push({
          category: 'layout',
          code: 'layout-shift',
          message: `图元 ${id} 仅位置/排版移动`,
          subjectKind: 'layout',
          subjectId: id,
          requiresProfessionalReview: false,
        })
      }
    }
    for (const [id, before] of beforeElements) {
      if (afterElements.has(id)) continue
      const presentation = isPresentationElement(before)
      differences.push(presentation
        ? {
          category: 'layout',
          code: 'layout-element-removed',
          message: `移除排版图元 ${id}`,
          subjectKind: 'layout',
          subjectId: id,
          requiresProfessionalReview: false,
        }
        : {
          category: 'geometry-changed',
          code: 'geometry-element-removed',
          message: `移除几何图元 ${id}`,
          subjectKind: 'geometry',
          subjectId: id,
          originalValue: technicalSignature(before),
          requiresProfessionalReview: true,
        })
    }
  } else if (input.original.semanticDigest !== input.current.semanticDigest
    || input.original.artifactDigest !== input.current.artifactDigest) {
    differences.push({
      category: 'geometry-changed',
      code: 'geometry-unavailable',
      message: '缺少可对照的 PDIR-G，无法区分排版移动与几何变化',
      subjectKind: 'geometry',
      requiresProfessionalReview: true,
    })
  }
  if (differences.length === 0
    && (input.original.semanticDigest !== input.current.semanticDigest
      || input.original.artifactDigest !== input.current.artifactDigest)) {
    differences.push({
      category: 'geometry-changed',
      code: 'unclassified-semantic-change',
      message: '两版摘要不同但未定位到已知字段差异，需人工复核是否存在未分类变化',
      subjectKind: 'geometry',
      requiresProfessionalReview: true,
    })
  }
  const claimedOriginalFindings: ClaimedOriginalFinding[] = (input.claimedOriginal ?? []).map((claim) => {
    if (input.originalDisclosure === undefined) {
      return {
        subject: claim.subject,
        id: claim.id,
        quote: claim.quote,
        status: 'unverified',
        message: `未提供原始申请日材料，无法核验 ${claim.subject}:${claim.id} 的原始引文`,
      }
    }
    const located = locator.locate([claim.quote])
    if (located.found) {
      return {
        subject: claim.subject,
        id: claim.id,
        quote: claim.quote,
        status: 'located',
        location: located,
        message: '宣称的原始引文已在原始披露中定位',
      }
    }
    return {
      subject: claim.subject,
      id: claim.id,
      quote: claim.quote,
      status: 'not-found',
      message: '宣称的原始引文未在原始披露中定位，不能当作原始依据',
    }
  })
  let previousReceipt: PreviousReceiptStatus | undefined
  if (input.previousReceipt !== undefined) {
    const receipt = input.previousReceipt
    const verification = receipt.verification
    const verified = verification !== undefined
      && verification.receiptRef === receipt.receiptRef
      && verification.issuer.trim() !== ''
      && verification.decision === 'approved'
    if (verification === undefined || !verified) {
      previousReceipt = {
        receiptRef: receipt.receiptRef,
        status: 'unverified',
        verified: false,
        boundToCurrent: false,
        reason: verification === undefined
          ? '回执未从受信存储读取并验签，不能凭调用方声明的摘要判定有效'
          : '回执验签结果与引用不一致、签发者缺失或结论不是 approved',
      }
    } else {
      const semanticBound = verification.semanticDigest !== undefined
      const artifactBound = verification.artifactDigest !== undefined
      const semanticMatches = verification.semanticDigest === undefined
        || verification.semanticDigest === input.current.semanticDigest
      const artifactMatches = verification.artifactDigest === undefined
        || verification.artifactDigest === input.current.artifactDigest
      const boundToCurrent = (semanticBound || artifactBound) && semanticMatches && artifactMatches
      previousReceipt = {
        receiptRef: receipt.receiptRef,
        status: boundToCurrent ? 'verified' : 'stale',
        verified: true,
        boundToCurrent,
        reason: boundToCurrent
          ? '受信回执已验签且绑定的摘要与当前版本一致'
          : '受信回执已验签但绑定的是旧版本摘要，不能批准当前版本',
      }
    }
  }
  const contradiction = claimedOriginalFindings.some(finding => finding.status === 'not-found')
  const technicalChanged = differences.some(diff => diff.category !== 'layout')
  const requiresProfessionalReview = differences.some(diff => diff.requiresProfessionalReview)
    || claimedOriginalFindings.some(finding => finding.status !== 'located')
  const layoutOnly = differences.length > 0 && differences.every(diff => diff.category === 'layout')
  let status: VersionReviewResult['status']
  if (contradiction) status = 'contradiction'
  else if (requiresProfessionalReview) status = 'requires-professional-review'
  else if (differences.length === 0) status = 'unchanged'
  else status = 'layout-only'
  let summary: string
  if (differences.length === 0) {
    const contradictionSuffix = contradiction ? '（原始依据核验存在矛盾）' : ''
    summary = `版本复核：两版无差异${contradictionSuffix}`
  } else {
    const technicalText = technicalChanged ? '是' : '否'
    const reviewText = requiresProfessionalReview ? '是' : '否'
    summary = `版本复核：${String(differences.length)} 项差异（技术变化 ${technicalText}，需专业复核 ${reviewText}）`
  }
  return {
    caseId: input.caseId,
    figureId: input.figureId,
    original: summarize(input.original),
    current: summarize(input.current),
    differences,
    claimedOriginalFindings,
    ...(previousReceipt === undefined ? {} : { previousReceipt }),
    technicalChanged,
    layoutOnly,
    requiresProfessionalReview,
    status,
    summary,
  }
}
