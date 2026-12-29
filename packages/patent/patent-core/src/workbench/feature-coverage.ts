/**
 * 技术特征覆盖矩阵的客户端安全输入。
 * @module @deepseek-ai/dsh-patent-core/workbench/feature-coverage
 */

import type { CadGeometryFact, CadGeometryObservation } from '../figure/cad-geometry-fact.ts'
import type { ComponentId, FigureId, RelationId, SourceContentRef, ViewId } from '../figure/pdir.ts'

/** 一条权项特征及其可选的图面、几何事实声明。 */
export type FeatureCoverageFeature = {
  /** 权利要求标识（如 `claim_1`）。 */
  readonly claimId: string
  /** 技术特征原文。 */
  readonly feature: string
  /** 是否必须由图面表达；`false` 表示无需图示。 */
  readonly figureNeeded?: boolean
  /** 显式声明的附图标记号。 */
  readonly refNumbers?: readonly string[]
  /** 显式声明的图面关系。 */
  readonly relation?: {
    readonly source: string
    readonly target: string
    readonly kind?: string
    readonly direction?: 'directed' | 'undirected'
  }
  /** 可选的不可变几何事实引用。 */
  readonly geometryFactRefs?: readonly SourceContentRef[]
}

/** Geometry fact observation summary shown on a coverage row. */
export type FeatureCoverageGeometryFactSummary = {
  readonly ref: SourceContentRef
  readonly factSha256: string
  readonly kind?: CadGeometryFact['kind']
  readonly observation: CadGeometryObservation
  readonly providerId?: string
}

/** Customer-drawing original region and its confirmation process. */
export type FeatureCoverageOriginalRegion = {
  readonly figureNumber: number
  readonly componentRef?: string
  readonly region: {
    readonly xMm: number
    readonly yMm: number
    readonly widthMm: number
    readonly heightMm: number
  }
  readonly confirmed: boolean
  readonly sourceQuote?: string
}

/** One figure linked to a coverage feature. */
export type FeatureCoverageFigureLink = {
  readonly figureNumber: number
  readonly figureId: FigureId
  readonly viewIds: readonly ViewId[]
  readonly components: readonly ComponentId[]
  readonly relations: readonly RelationId[]
}

/** One evidence reference attached to a coverage feature. */
export type FeatureCoverageEvidence = {
  readonly objectKind: 'component' | 'relation' | 'view'
  readonly objectId: string
  readonly source: string
  readonly quote: string
  readonly paragraph?: string
  readonly locator?: string
}
