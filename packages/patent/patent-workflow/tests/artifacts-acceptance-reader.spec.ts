import { describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  artifactRef,
  canonicalJson,
  contentDigest,
  environmentDigest,
  figureAcceptanceRef,
  recomputeDrawingArtifactDigest,
  recordDigest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  DrawingArtifact,
  FigureAcceptanceFile,
  FigureAcceptanceFileV1,
  FigureAcceptanceRecordV1,
  FigureCheckReport,
  FigureChecks,
  FigureId,
  LegacyDrawingArtifact,
  PdirSemantic,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import {
  createAcceptanceArtifactReader,
  createScopedAcceptanceArtifactReader,
  readFigureAcceptanceFileFromStore,
} from '../src/artifacts/acceptance-reader.ts'
import { bindArtifactStore, createUnconfinedArtifactStore, putArtifact } from '../src/artifacts/store.ts'

/** 两级只读引用：验收 ref → 记录 → artifactRef → artifact，逐级重算摘要。 */

const notAssessed: FigureCheckReport = {
  status: 'not_assessed',
  findings: [],
  assessmentIssues: [],
  summary: '未评估',
}

const checks: FigureChecks = {
  renderCheck: notAssessed,
  annotationCheck: notAssessed,
  analysisComparison: notAssessed,
  reproducibilityCheck: notAssessed,
  evidenceCheck: { ...notAssessed, objects: [] },
}

function legacyArtifact(inputSha: string, inputRef = 'figure-input.json'): LegacyDrawingArtifact {
  const legacySemanticDigest = contentDigest({ inputSha256: inputSha, numerals: [] })
  const engine = {
    renderer: 'svg-emitter' as const,
    version: '1',
    environment: { fontFiles: [], platform: 'darwin' },
  }
  const environmentSha256 = environmentDigest(engine)
  const artifactDigest = contentDigest({
    legacySemanticDigest,
    figureSourceDigest: inputSha,
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    configDigest: 'e'.repeat(64),
    environmentDigest: environmentSha256,
    engine: { renderer: engine.renderer, version: engine.version },
    ruleVersion: '1',
  })
  return {
    version: 1,
    caseId: 'case-1' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: { ref: inputRef, sha256: inputSha, mediaType: 'application/json' },
    supportingEvidence: [],
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      legacySemanticDigest,
      figureSourceDigest: inputSha,
      configDigest: 'e'.repeat(64),
      environmentDigest: environmentSha256,
      artifactDigest,
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: inputSha, deliveredSvgSha256: inputSha },
  }
}

function pdirArtifact(): DrawingArtifact {
  const engine = {
    renderer: 'svg-emitter' as const,
    version: '1',
    environment: { fontFiles: [], platform: 'darwin' },
  }
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: 'case-1' as CaseId,
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as FigureId,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  const base: DrawingArtifact = {
    version: 2,
    caseId: 'case-1' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    pdir,
    supportingEvidence: [],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      caseSourceDigest: '1'.repeat(64),
      caseSemanticDigest: '2'.repeat(64),
      figureSourceDigest: '3'.repeat(64),
      configDigest: 'e'.repeat(64),
      environmentDigest: environmentDigest(engine),
      artifactDigest: '',
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: '4'.repeat(64), deliveredSvgSha256: '5'.repeat(64) },
  }
  return { ...base, digests: { ...base.digests, artifactDigest: recomputeDrawingArtifactDigest(base) } }
}

function acceptanceFor(artifact: VersionedDrawingArtifact): FigureAcceptanceFileV1 {
  return acceptanceForRef(artifactRef(artifact), artifact.digests.artifactDigest, artifact.caseId)
}

function acceptanceForRef(ref: string, digest: string, caseId = 'case-1' as CaseId): FigureAcceptanceFileV1 {
  const recordBase = {
    version: 1 as const,
    scope: 'figure' as const,
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
    artifactRef: ref,
    artifactDigest: digest,
    checks,
    manualReview: { status: 'pending' as const },
  }
  const record: FigureAcceptanceRecordV1 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const caseRecord = {
    version: 1 as const,
    scope: 'case' as const,
    caseId,
    figures: [{
      figureNumber: 1,
      artifactDigest: digest,
      recordDigest: record.recordDigest,
    }],
    checks: { setConsistency: notAssessed, claimReferenceCheck: notAssessed, claimRelationCheck: notAssessed },
    summary: '草稿',
  }
  const fileBase = { version: 1 as const, generatedBy: record.generatedBy, figures: [record], case: caseRecord }
  return { ...fileBase, recordDigest: recordDigest(fileBase) }
}

async function setup(): Promise<{
  caseDir: string
  acceptanceRef: string
  artifactRef: string
  artifactPath: string
}> {
  const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
  const inputText = JSON.stringify({ figure: 1, source: 'claim 1' })
  writeFileSync(join(caseDir, 'figure-input.json'), inputText)
  const artifact = legacyArtifact(sha256Hex(inputText))
  const artifactMeta = await putArtifact(caseDir, {
    name: 'drawing_artifact',
    text: canonicalJson(artifact),
    stageId: 'generate_patent_figure',
    manifestId: 'patent_figure',
    runId: 'run-1',
  })
  expect(artifactMeta.ref).toBe(artifactRef(artifact))
  const acceptance = acceptanceFor(artifact)
  const acceptanceMeta = await putArtifact(caseDir, {
    name: 'figure_acceptance',
    text: canonicalJson(acceptance),
    stageId: 'verify_patent_figure',
    manifestId: 'patent_figure',
    runId: 'run-1',
  })
  expect(acceptanceMeta.ref).toBe(figureAcceptanceRef(acceptance))
  return {
    caseDir,
    acceptanceRef: acceptanceMeta.ref,
    artifactRef: artifactMeta.ref,
    artifactPath: join(caseDir, 'artifacts', `${artifactMeta.ref}.json`),
  }
}


/** 重算文件摘要，用于构造结构合法但引用不一致的验收文件。 */
function resign(file: FigureAcceptanceFileV1): FigureAcceptanceFileV1 {
  const { recordDigest: _recordDigest, ...base } = file
  return { ...base, recordDigest: recordDigest(base) }
}

/** 把一份验收文件写进案件制品库。 */
async function putAcceptance(caseDir: string, file: FigureAcceptanceFile): Promise<string> {
  return (await putArtifact(caseDir, {
    name: 'figure_acceptance',
    text: canonicalJson(file),
    stageId: 'verify_patent_figure',
    manifestId: 'patent_figure',
    runId: 'run-extra',
  })).ref
}

describe('acceptance artifact reader', () => {
  it('resolves the acceptance ref, record and artifactRef', async () => {
    const seeded = await setup()
    try {
      const read = await createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef: seeded.acceptanceRef,
      })
      expect(read.acceptanceRef).toBe(seeded.acceptanceRef)
      expect(read.artifactRef).toBe(seeded.artifactRef)
      expect(read.record.artifactRef).toBe(seeded.artifactRef)
      expect(read.artifact.version).toBe(1)
      expect(read.artifact.figureNumber).toBe(1)
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a missing acceptance ref', async () => {
    const seeded = await setup()
    try {
      await expect(createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
      })).rejects.toMatchObject({ code: 'acceptance-unreadable' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('rejects an artifact whose stored bytes changed', async () => {
    const seeded = await setup()
    try {
      chmodSync(seeded.artifactPath, 0o644)
      writeFileSync(seeded.artifactPath, '{"version":1,"tampered":true}')
      await expect(createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef: seeded.acceptanceRef,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a source file whose bytes changed', async () => {
    const seeded = await setup()
    try {
      writeFileSync(join(seeded.caseDir, 'figure-input.json'), JSON.stringify({ figure: 1, source: 'changed' }))
      await expect(createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef: seeded.acceptanceRef,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('resolves a PDIR v2 artifact and rejects tampered bytes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const artifact = pdirArtifact()
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-2',
      })
      const acceptance = acceptanceFor(artifact)
      const acceptanceMeta = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: canonicalJson(acceptance),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-2',
      })
      const read = await createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: acceptanceMeta.ref,
      })
      expect(read.artifact.version).toBe(2)
      expect(read.artifact.figureNumber).toBe(1)
      expect(read.artifactRef).toBe(artifactMeta.ref)

      const artifactPath = join(caseDir, 'artifacts', `${artifactMeta.ref}.json`)
      chmodSync(artifactPath, 0o644)
      writeFileSync(artifactPath, canonicalJson({ ...artifact, figureNumber: 2 }))
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: acceptanceMeta.ref,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects unreadable artifact JSON, non-objects and unpublished versions', async () => {
    const cases: readonly { readonly text: string; readonly code: string }[] = [
      { text: '{', code: 'artifact-unreadable' },
      { text: '[]', code: 'artifact-unreadable' },
      { text: '{"version":3}', code: 'artifact-version-unsupported' },
    ]
    for (const item of cases) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
      try {
        const artifactMeta = await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text: item.text,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: 'run-3',
        })
        const acceptanceMeta = await putArtifact(caseDir, {
          name: 'figure_acceptance',
          text: canonicalJson(acceptanceForRef(artifactMeta.ref, '1'.repeat(64))),
          stageId: 'verify_patent_figure',
          manifestId: 'patent_figure',
          runId: 'run-3',
        })
        await expect(createAcceptanceArtifactReader().read({
          caseDir,
          acceptanceRef: acceptanceMeta.ref,
        })).rejects.toMatchObject({ code: item.code })
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects a v2 artifact whose digests do not match its content', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const broken = {
        ...pdirArtifact(),
        digests: { ...pdirArtifact().digests, artifactDigest: '9'.repeat(64) },
      }
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(broken),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-4',
      })
      const acceptanceMeta = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: canonicalJson(acceptanceForRef(artifactMeta.ref, broken.digests.artifactDigest)),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-4',
      })
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: acceptanceMeta.ref,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('verifies v2 geometryContent and supportingEvidence sources', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const geometryText = JSON.stringify({ version: 1, shapes: [] })
      const geometryMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: geometryText,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-5',
      })
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: svgText,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-5',
      })
      const artifact = pdirArtifact()
      const withSources: DrawingArtifact = {
        ...artifact,
        geometryContent: {
          ref: geometryMeta.ref,
          sha256: sha256Hex(geometryText),
          mediaType: 'application/json',
        },
        supportingEvidence: [{
          ref: svgMeta.ref,
          sha256: sha256Hex(svgText),
          mediaType: 'image/svg+xml',
        }],
        digests: { ...artifact.digests, artifactDigest: '' },
      }
      const complete: DrawingArtifact = {
        ...withSources,
        digests: { ...withSources.digests, artifactDigest: recomputeDrawingArtifactDigest(withSources) },
      }
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(complete),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-5',
      })
      const acceptanceMeta = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: canonicalJson(acceptanceFor(complete)),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-5',
      })
      const read = await createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: acceptanceMeta.ref,
      })
      expect(read.artifactRef).toBe(artifactMeta.ref)
      expect(read.artifact.version).toBe(2)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
  it('rejects an artifactRef mismatch from a stored alias', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const inputText = JSON.stringify({ figure: 1 })
      writeFileSync(join(caseDir, 'figure-input.json'), inputText)
      const artifact = legacyArtifact(sha256Hex(inputText))
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson({ ...artifact, artifactRef: `drawing_artifact@${'f'.repeat(64)}` }),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-alias',
      })
      const acceptanceMeta = await putAcceptance(
        caseDir,
        acceptanceForRef(artifactMeta.ref, artifact.digests.artifactDigest),
      )
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: acceptanceMeta,
      })).rejects.toMatchObject({ code: 'reference-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a caseId mismatch between the acceptance file and artifact', async () => {
    const seeded = await setup()
    try {
      let missing: unknown
      try {
        await createAcceptanceArtifactReader().read({
          caseDir: seeded.caseDir,
          acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        })
      } catch (error) {
        missing = error
      }
      expect(missing).toMatchObject({ code: 'acceptance-unreadable' })

      const artifact = legacyArtifact(sha256Hex('{"figure":1}'))
      const artifactMeta = await putArtifact(seeded.caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-case-mismatch',
      })
      const acceptance = acceptanceForRef(artifactMeta.ref, artifact.digests.artifactDigest, 'case-2' as CaseId)
      const acceptanceRef = await putAcceptance(seeded.caseDir, acceptance)
      await expect(createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef,
      })).rejects.toMatchObject({ code: 'case-mismatch' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a figureNumber mismatch and a digest mismatch', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const base = pdirArtifact()
      const figure = { ...base.pdir.figures[0]!, number: 2 }
      const withFigure: DrawingArtifact = {
        ...base,
        figureNumber: 2,
        pdir: { ...base.pdir, figures: [figure] },
        digests: { ...base.digests, artifactDigest: '' },
      }
      const artifact: DrawingArtifact = {
        ...withFigure,
        digests: { ...withFigure.digests, artifactDigest: recomputeDrawingArtifactDigest(withFigure) },
      }
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-figure-number',
      })
      const wrongNumber = await putAcceptance(caseDir, acceptanceForRef(artifactMeta.ref, artifact.digests.artifactDigest))
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: wrongNumber,
        figureNumber: 1,
      })).rejects.toMatchObject({ code: 'reference-mismatch' })

      const normal = pdirArtifact()
      const normalMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(normal),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-wrong-digest',
      })
      const wrongDigest = await putAcceptance(caseDir, acceptanceForRef(normalMeta.ref, '9'.repeat(64)))
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: wrongDigest,
        figureNumber: 1,
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a missing artifact and an invalid acceptance ref', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const missingArtifact = await putAcceptance(
        caseDir,
        acceptanceForRef(`drawing_artifact@${'a'.repeat(64)}`, '1'.repeat(64)),
      )
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: missingArtifact,
      })).rejects.toMatchObject({ code: 'artifact-unreadable' })

      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: 'figure_acceptance@zz',
      })).rejects.toMatchObject({ code: 'reference-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rethrows a non-artifact read failure', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const file = acceptanceFor(legacyArtifact(sha256Hex('{}')))
      const ref = figureAcceptanceRef(file)
      mkdirSync(join(caseDir, 'artifacts', `${ref}.json`), { recursive: true })
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: ref,
      })).rejects.toThrow(/EISDIR|illegal operation/)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects unpublished acceptance versions and corrupted acceptance digests', async () => {
    for (const item of [
      { text: '{"version":3}', code: 'acceptance-version-unsupported' },
      { text: '{"version":1}', code: 'content-mismatch' },
    ] as const) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
      try {
        const meta = await putArtifact(caseDir, {
          name: 'figure_acceptance',
          text: item.text,
          stageId: 'verify_patent_figure',
          manifestId: 'patent_figure',
          runId: 'run-bad-acceptance',
        })
        await expect(createAcceptanceArtifactReader().read({
          caseDir,
          acceptanceRef: meta.ref,
        })).rejects.toMatchObject({ code: item.code })
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('maps legacy and v2 shape errors to content-mismatch', async () => {
    for (const text of ['{"version":1}', '{"version":2}']) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
      try {
        const artifactMeta = await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: 'run-shape',
        })
        const acceptanceRef = await putAcceptance(
          caseDir,
          acceptanceForRef(artifactMeta.ref, '1'.repeat(64)),
        )
        await expect(createAcceptanceArtifactReader().read({
          caseDir,
          acceptanceRef,
        })).rejects.toMatchObject({ code: 'content-mismatch' })
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects a requested figure number that is absent from the case summary', async () => {
    const seeded = await setup()
    try {
      await expect(createAcceptanceArtifactReader().read({
        caseDir: seeded.caseDir,
        acceptanceRef: seeded.acceptanceRef,
        figureNumber: 2,
      })).rejects.toMatchObject({ code: 'reference-mismatch' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a case summary that points at no record and a multi-figure file without a number', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const artifact = legacyArtifact(sha256Hex('{}'))
      const base = acceptanceFor(artifact)
      const brokenSummary = resign({
        ...base,
        case: {
          ...base.case,
          figures: [{ ...base.case.figures[0]!, recordDigest: '9'.repeat(64) }],
        },
      })
      const brokenRef = await putAcceptance(caseDir, brokenSummary)
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: brokenRef,
        figureNumber: 1,
      })).rejects.toMatchObject({ code: 'reference-mismatch' })

      const empty = resign({
        ...base,
        figures: [],
        case: { ...base.case, figures: [] },
      })
      const emptyRef = await putAcceptance(caseDir, empty)
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: emptyRef,
      })).rejects.toMatchObject({ code: 'invalid-input' })

      const unregistered = resign({
        ...base,
        case: { ...base.case, figures: [] },
      })
      const unregisteredRef = await putAcceptance(caseDir, unregistered)
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef: unregisteredRef,
      })).rejects.toMatchObject({ code: 'reference-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects an input path outside the case directory', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const artifact = {
        ...legacyArtifact(sha256Hex('outside')),
        inputContent: { ref: '../outside.json', sha256: sha256Hex('outside'), mediaType: 'application/json' as const },
      }
      await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-escape',
      })
      const acceptanceRef = await putAcceptance(caseDir, acceptanceFor(artifact))
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a legacy artifact whose digest collection is not an object', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-reader-'))
    try {
      const artifact = { ...legacyArtifact(sha256Hex('{}')), digests: null }
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'run-digests',
      })
      const acceptanceRef = await putAcceptance(
        caseDir,
        acceptanceForRef(artifactMeta.ref, '1'.repeat(64)),
      )
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

})

describe('scoped acceptance artifact reader', () => {
  it('reads through a scoped store and verifies callback-supplied source bytes', async () => {
    const seeded = await setup()
    try {
      const artifacts = bindArtifactStore(createUnconfinedArtifactStore(), seeded.caseDir)
      const sourceText = readFileSync(join(seeded.caseDir, 'figure-input.json'), 'utf8')
      await expect(readFigureAcceptanceFileFromStore(artifacts, seeded.acceptanceRef)).resolves.toMatchObject({
        case: { caseId: 'case-1' },
      })
      await expect(createScopedAcceptanceArtifactReader(artifacts).read({
        caseDir: '/unused',
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
      })).rejects.toMatchObject({ code: 'acceptance-unreadable' })
      const read = await createScopedAcceptanceArtifactReader(
        artifacts,
        async () => new TextEncoder().encode(sourceText),
      ).read({ caseDir: '/unused', acceptanceRef: seeded.acceptanceRef })
      expect(read).toMatchObject({ acceptanceRef: seeded.acceptanceRef, artifactRef: seeded.artifactRef })

      await expect(createScopedAcceptanceArtifactReader(artifacts).read({
        caseDir: '/unused',
        acceptanceRef: seeded.acceptanceRef,
      })).rejects.toMatchObject({ code: 'artifact-unreadable' })
      await expect(createScopedAcceptanceArtifactReader(artifacts, async () => undefined).read({
        caseDir: '/unused',
        acceptanceRef: seeded.acceptanceRef,
      })).rejects.toMatchObject({ code: 'artifact-unreadable' })
      await expect(createScopedAcceptanceArtifactReader(artifacts, async () => 'changed').read({
        caseDir: '/unused',
        acceptanceRef: seeded.acceptanceRef,
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(seeded.caseDir, { recursive: true, force: true })
    }
  })

  it('reads a source that is itself a content-addressed artifact through the same port', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-scoped-'))
    try {
      const sourceText = '{"source":"artifact"}'
      const source = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: sourceText,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'source',
      })
      const artifact = legacyArtifact(sha256Hex(sourceText), source.ref)
      const artifactMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: canonicalJson(artifact),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'artifact',
      })
      const acceptance = acceptanceFor(artifact)
      const acceptanceMeta = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: canonicalJson(acceptance),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'acceptance',
      })
      const artifacts = bindArtifactStore(createUnconfinedArtifactStore(), caseDir)
      const read = await createScopedAcceptanceArtifactReader(artifacts).read({
        caseDir: '/unused',
        acceptanceRef: acceptanceMeta.ref,
      })
      expect(read.artifactRef).toBe(artifactMeta.ref)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
