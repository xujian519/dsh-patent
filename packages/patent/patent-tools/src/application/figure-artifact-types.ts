/** Staged project-scoped figure artifact references shared by import and handoff adapters. */

import type { CaseResourceRevisionRef, FigureId } from '@deepseek-ai/dsh-patent-core'

/** One immutable imported figure source and its managed project resource revision. */
export interface ImportedFigureSource {
  readonly ref: string
  readonly sha256: string
  readonly resource: CaseResourceRevisionRef
}

/** Validated project-scoped PDIR artifact and exact sources staged for handoff. */
export interface ImportedFigureArtifact {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly deliveryEligible?: boolean
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly artifact: CaseResourceRevisionRef
  readonly sources: {
    readonly input: ImportedFigureSource
    readonly geometry: ImportedFigureSource
    readonly svg: ImportedFigureSource
    readonly specification?: ImportedFigureSource
  }
}
