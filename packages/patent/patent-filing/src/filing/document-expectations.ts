/**
 * 从成文度量与交付记录派生成品 DOCX 的附图期望：正文图片顺序、摘要指定、
 * 落版尺寸与图片身份。供成文读回、verify.py 和最终交付核验共用同一份口径。
 * @module @deepseek-ai/dsh-patent-filing/filing/document-expectations
 */

import type {
  DocumentFigureExpectation,
  DocumentFigureExpectations,
  FigureDeliveryPlacement,
  FigureImageIdentity,
  FigurePlacementMetric,
} from '../types.ts'
import type { FigureDeliveryManifest } from './delivery-manifest.ts'

/** 派生期望所需的逐图绑定。 */
export type ExpectedFigureBinding = {
  /** 图号（1 起）。 */
  readonly figureNumber: number
  /** 准备入文位图字节摘要。 */
  readonly preparedRasterSha256: string
  /** 准备入文位图内容身份；无法解码时缺省。 */
  readonly preparedImage?: FigureImageIdentity
}

/**
 * 由成文度量派生正文落版期望；旧引擎缺少度量时返回 undefined。
 * @param metrics - 成文报告的逐图落版度量。
 * @returns 按出现顺序的落版期望；无度量时 undefined。
 */
export function placementsFromMetrics(
  metrics: readonly FigurePlacementMetric[],
): FigureDeliveryPlacement[] | undefined {
  if (metrics.length === 0) return undefined
  return metrics.map((metric, order) => {
    const layout = metric.layout
    const role = layout?.role ?? (metric.section === 'abstract_figure' ? 'abstract-view' : 'main-page')
    const widthMm = metric.placedWidthMm
    const heightMm = metric.placedHeightMm
    return {
      order,
      figureNumber: metric.figureNumber,
      section: metric.section,
      role,
      widthMm,
      heightMm,
      areaWidthMm: layout?.areaWidthMm ?? widthMm,
      areaHeightMm: layout?.areaHeightMm ?? heightMm,
      ...(layout === undefined ? {} : { layoutDigest: layout.layoutDigest }),
    }
  })
}

/**
 * 从成文度量收集未测项说明。
 * @param metrics - 成文报告的逐图落版度量。
 * @param figures - 准备入文的逐图绑定。
 * @returns 明确记录的未测项说明。
 */
export function unmeasuredFromMetrics(
  metrics: readonly FigurePlacementMetric[],
  figures: readonly ExpectedFigureBinding[],
): string[] {
  const items: string[] = []
  for (const metric of metrics) {
    const where = `图${String(metric.figureNumber)}（${metric.section}）`
    if (metric.fontSizeSource === 'not-measured') items.push(`${where}纸面字号未测`)
    if (metric.charHeightSource === 'not-measured') items.push(`${where}纸面字高未测`)
  }
  for (const figure of figures) {
    if (figure.preparedImage?.unmeasuredReason !== undefined) {
      items.push(`图${String(figure.figureNumber)} 像素摘要未测：${figure.preparedImage.unmeasuredReason}`)
    }
  }
  return items
}

/** 构造单个正文期望项。 */
function expectationFor(
  order: number,
  figureNumber: number,
  section: string,
  role: FigureDeliveryPlacement['role'],
  mediaSha256: string,
  dimensions: Pick<FigureDeliveryPlacement, 'widthMm' | 'heightMm' | 'areaWidthMm' | 'areaHeightMm' | 'layoutDigest'> | undefined,
  image: FigureImageIdentity | undefined,
): DocumentFigureExpectation {
  return {
    order,
    figureNumber,
    section,
    role,
    ...(dimensions === undefined ? {} : dimensions),
    mediaSha256,
    ...(image === undefined ? {} : { image }),
  }
}

/**
 * 由落版列表或旧式缺省顺序构造期望。
 * @param input - 落版、逐图绑定、摘要图号与未测项。
 * @returns 期望；无法确定摘要或图序时 undefined。
 */
export function expectationsFromFigures(input: {
  readonly placements?: readonly FigureDeliveryPlacement[]
  readonly figures: readonly ExpectedFigureBinding[]
  readonly abstractFigureNumber?: number
  readonly unmeasured?: readonly string[]
}): DocumentFigureExpectations | undefined {
  const sortedFigures = [...input.figures].sort((left, right) => left.figureNumber - right.figureNumber)
  const byNumber = new Map(sortedFigures.map(figure => [figure.figureNumber, figure]))
  const unmeasured = input.unmeasured === undefined || input.unmeasured.length === 0
    ? undefined
    : [...input.unmeasured]
  if (input.placements !== undefined && input.placements.length > 0) {
    const sorted = [...input.placements].sort((left, right) => left.order - right.order)
    const drawings: DocumentFigureExpectation[] = []
    for (const placement of sorted) {
      const figure = byNumber.get(placement.figureNumber)
      if (figure === undefined) return undefined
      drawings.push(expectationFor(
        placement.order,
        placement.figureNumber,
        placement.section,
        placement.role,
        figure.preparedRasterSha256,
        placement,
        figure.preparedImage,
      ))
    }
    return {
      ...(input.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: input.abstractFigureNumber }),
      drawings,
      ...(unmeasured === undefined ? {} : { unmeasured }),
    }
  }
  if (input.abstractFigureNumber === undefined) {
    if (sortedFigures.length > 0) return undefined
    return { drawings: [], ...(unmeasured === undefined ? {} : { unmeasured }) }
  }
  const abstractFigure = byNumber.get(input.abstractFigureNumber)
  if (abstractFigure === undefined) return undefined
  const drawings: DocumentFigureExpectation[] = [
    expectationFor(
      0,
      abstractFigure.figureNumber,
      'abstract_figure',
      'abstract-view',
      abstractFigure.preparedRasterSha256,
      undefined,
      abstractFigure.preparedImage,
    ),
  ]
  for (const figure of sortedFigures) {
    drawings.push(expectationFor(
      drawings.length,
      figure.figureNumber,
      'figures',
      'main-page',
      figure.preparedRasterSha256,
      undefined,
      figure.preparedImage,
    ))
  }
  return {
    abstractFigureNumber: input.abstractFigureNumber,
    drawings,
    ...(unmeasured === undefined ? {} : { unmeasured }),
  }
}

/**
 * 判断度量是否覆盖全部图与摘要指定。
 * @param metrics - 成文报告的逐图落版度量。
 * @param figureNumbers - 期望的图号集合。
 * @param abstractFigureNumber - 摘要附图号；没有摘要节时 undefined。
 * @returns 覆盖完整时返回落版列表；否则 undefined。
 */
export function completePlacementsFromMetrics(
  metrics: readonly FigurePlacementMetric[],
  figureNumbers: readonly number[],
  abstractFigureNumber: number | undefined,
): FigureDeliveryPlacement[] | undefined {
  const placements = placementsFromMetrics(metrics)
  if (placements === undefined || figureNumbers.length === 0) return undefined
  const known = new Set(figureNumbers)
  if (!placements.every(placement => known.has(placement.figureNumber))) return undefined
  const expectedCount = figureNumbers.length + (abstractFigureNumber === undefined ? 0 : 1)
  if (placements.length !== expectedCount) return undefined
  for (const number of figureNumbers) {
    const mainPlacements = placements.filter(placement =>
      placement.figureNumber === number && placement.role === 'main-page')
    if (mainPlacements.length !== 1) return undefined
  }
  const abstractPlacements = placements.filter(placement => placement.role === 'abstract-view')
  if (abstractFigureNumber === undefined) {
    if (abstractPlacements.length !== 0) return undefined
  } else {
    if (abstractPlacements.length !== 1 || abstractPlacements[0]?.figureNumber !== abstractFigureNumber) {
      return undefined
    }
  }
  return placements
}

/**
 * 成文时由逐图绑定、摘要指定与可用落版度量派生正文期望。
 *
 * 度量完整时按度量顺序逐项带尺寸；度量缺项时仍按摘要+主图顺序核对图序与内容，
 * 只对已有度量项的尺寸作比较。
 * @param input - 逐图绑定、摘要图号、度量与未测项。
 * @returns 正文期望；无图或缺少摘要指定时返回空图期望。
 */
export function expectationsFromBuildFigures(input: {
  readonly figures: readonly ExpectedFigureBinding[]
  readonly abstractFigureNumber?: number
  readonly metrics?: readonly FigurePlacementMetric[]
  readonly unmeasured?: readonly string[]
}): DocumentFigureExpectations {
  const sorted = [...input.figures].sort((left, right) => left.figureNumber - right.figureNumber)
  const figureNumbers = sorted.map(figure => figure.figureNumber)
  const complete = completePlacementsFromMetrics(
    input.metrics ?? [],
    figureNumbers,
    input.abstractFigureNumber,
  )
  if (complete !== undefined) {
    return expectationsFromFigures({
      placements: complete,
      figures: sorted,
      ...(input.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: input.abstractFigureNumber }),
      ...(input.unmeasured === undefined ? {} : { unmeasured: input.unmeasured }),
    }) as DocumentFigureExpectations
  }
  if (sorted.length === 0) {
    return {
      drawings: [],
      ...(input.unmeasured === undefined ? {} : { unmeasured: input.unmeasured }),
    }
  }
  if (input.abstractFigureNumber === undefined) {
    return { drawings: [], ...(input.unmeasured === undefined ? {} : { unmeasured: input.unmeasured }) }
  }
  const byNumber = new Map(sorted.map(figure => [figure.figureNumber, figure]))
  const abstractFigure = byNumber.get(input.abstractFigureNumber)
  if (abstractFigure === undefined) {
    return { drawings: [], ...(input.unmeasured === undefined ? {} : { unmeasured: input.unmeasured }) }
  }
  const metricFor = (figureNumber: number, role: FigureDeliveryPlacement['role']): FigurePlacementMetric | undefined =>
    (input.metrics ?? []).find(metric =>
      metric.figureNumber === figureNumber
      && (metric.layout?.role ?? (metric.section === 'abstract_figure' ? 'abstract-view' : 'main-page')) === role)
  const order: {
    readonly binding: ExpectedFigureBinding
    readonly section: string
    readonly role: FigureDeliveryPlacement['role']
  }[] = [
    { binding: abstractFigure, section: 'abstract_figure', role: 'abstract-view' },
    ...sorted.map(figure => ({ binding: figure, section: 'figures', role: 'main-page' as const })),
  ]
  const drawings: DocumentFigureExpectation[] = order.map((entry, index) => {
    const metric = metricFor(entry.binding.figureNumber, entry.role)
    const layoutFields = metric?.layout === undefined ? {} : { layoutDigest: metric.layout.layoutDigest }
    return {
      order: index,
      figureNumber: entry.binding.figureNumber,
      section: entry.section,
      role: entry.role,
      ...(metric === undefined ? {} : {
        widthMm: metric.placedWidthMm,
        heightMm: metric.placedHeightMm,
        areaWidthMm: metric.layout?.areaWidthMm ?? metric.placedWidthMm,
        areaHeightMm: metric.layout?.areaHeightMm ?? metric.placedHeightMm,
        ...layoutFields,
      }),
      mediaSha256: entry.binding.preparedRasterSha256,
      ...(entry.binding.preparedImage === undefined ? {} : { image: entry.binding.preparedImage }),
    }
  })
  return {
    abstractFigureNumber: input.abstractFigureNumber,
    drawings,
    ...(input.unmeasured === undefined ? {} : { unmeasured: input.unmeasured }),
  }
}

/**
 * 从交付记录派生正文期望；旧记录缺少摘要指定或落版位置时返回 undefined。
 * @param manifest - 已读取的交付记录。
 * @returns 期望；信息不足时 undefined。
 */
export function expectationsFromManifest(
  manifest: FigureDeliveryManifest,
): DocumentFigureExpectations | undefined {
  const figures = manifest.version === 1
    ? [manifest]
    : manifest.figures
  const bindings: ExpectedFigureBinding[] = figures.map(figure => ({
    figureNumber: figure.figureNumber,
    preparedRasterSha256: figure.preparedRasterSha256,
    ...(figure.preparedImage === undefined ? {} : { preparedImage: figure.preparedImage }),
  }))
  if (manifest.version !== 3 || bindings.length === 0) return undefined
  return expectationsFromFigures({
    ...(manifest.placements === undefined ? {} : { placements: manifest.placements }),
    figures: bindings,
    ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
  })
}
