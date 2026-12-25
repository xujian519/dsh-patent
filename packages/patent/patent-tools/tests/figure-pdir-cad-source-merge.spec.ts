import { describe, expect, it } from 'vitest'
import type { CaseId, FigureId, PdirSemantic, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { compilePdir } from '../src/figure/pdir/index.ts'
import { mergeCadSourceIntoPdir } from '../src/figure/pdir/cad-source-merge.ts'
import type { VerifiedCadSource } from '../src/figure/pdir/cad-source-store.ts'

const id = 'f'.repeat(64)
const bundle: SourceContentRef = { ref: `cad_source_bundle@${id}`, sha256: id, mediaType: 'application/json' }
const step = (digit: string): SourceContentRef => {
  const sha = digit.repeat(64)
  return { ref: `figure-sources/${sha}.step`, sha256: sha, mediaType: 'model/step' }
}

function verified(exports: readonly SourceContentRef[]): VerifiedCadSource {
  return {
    bundle: {
      schemaVersion: 1,
      evidenceLevel: 'authored',
      provider: { providerId: 'fixture', adapterVersion: '1' },
      sourceFiles: [],
      exportFiles: [],
      limitations: [],
    },
    bundleRef: bundle,
    exportFiles: exports.map(source => ({ source })),
    evidenceLevel: 'authored',
  }
}

function pdir(typeId: 'mechanical.structure' | 'mechanical.assembly'): PdirSemantic {
  return compilePdir({
    caseId: 'case-merge' as CaseId,
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-merge' as FigureId,
      figureNumber: 1,
      typeId,
      input: typeId === 'mechanical.structure'
        ? { model_path: 'models/part.step', views: ['front', 'top'] }
        : { model_paths: ['models/a.step', 'models/b.step'], views: ['front'] },
    }],
  })
}

describe('mergeCadSourceIntoPdir', () => {
  it('adds the bundle and single export reference to the document and every view', () => {
    const base = pdir('mechanical.structure')
    const merged = mergeCadSourceIntoPdir(base, 'fig-merge' as FigureId, verified([step('1')]))
    expect(merged.document.sources).toEqual([bundle, step('1')])
    expect(merged.figures[0]?.views.every(view => view.sourceContent?.ref === step('1').ref)).toBe(true)
  })

  it('keeps every assembly model in document sources without inventing one view reference', () => {
    const base = pdir('mechanical.assembly')
    const merged = mergeCadSourceIntoPdir(base, 'fig-merge' as FigureId, verified([step('2'), step('3')]))
    expect(merged.document.sources).toEqual([bundle, step('2'), step('3')])
    expect(merged.figures[0]?.views.every(view => view.sourceContent === undefined)).toBe(true)
  })

  it('rejects a ref already present with a different digest', () => {
    const base = pdir('mechanical.structure')
    const conflicting = {
      ...base,
      document: {
        ...base.document,
        sources: [{ ...bundle, sha256: 'e'.repeat(64) }],
      },
    }
    expect(() => mergeCadSourceIntoPdir(conflicting, 'fig-merge' as FigureId, verified([step('1')])))
      .toThrow(/摘要或媒体类型不一致/u)
  })
})
