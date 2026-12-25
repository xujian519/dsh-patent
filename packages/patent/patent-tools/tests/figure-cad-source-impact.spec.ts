import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalJson,
  recomputeDrawingArtifactDigest,
  type ApprovalReceiptVerifier,
  type CaseId,
  type DrawingArtifact,
  type FigureId,
  type SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { putContentAddressed, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildCadSourceImpactReport,
  createLegacyCadSourceImpactReader,
  generateCadSourceImpactReport,
  type CadSourceImpactCurrentArtifact,
} from '../src/figure/cad-source-impact.ts'
import { buildPdirFigureArtifact, specificationSourceRef } from '../src/figure/pdir/artifact-build.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const approvals: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
}

const SPEC = [
  '## 具体实施方式',
  '',
  '电阻10与电容12分别设置在基板上。',
].join('\n')

async function baseArtifact(caseDir: string): Promise<DrawingArtifact> {
  const built = await buildPdirFigureArtifact({
    caseId: 'case-impact' as CaseId,
    figureNumber: 1,
    figureInput: {
      figure_type: 'circuit',
      numerals: { r1: '10', c1: '12' },
      circuit: {
        components: [
          { id: 'r1', kind: 'resistor', label: '10', col: 0, row: 0 },
          { id: 'c1', kind: 'capacitor', label: '12', col: 1, row: 0 },
        ],
        connections: [],
      },
    },
    typeId: 'electrical.circuit',
    caseDir,
    outputDir: join(caseDir, '04-撰写'),
    filename: 'fig1',
    style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
    fontName: 'Helvetica',
    dotEngine: 'dot',
    fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
    receiptRef: `figure_review@${'b'.repeat(64)}`,
    approvals,
    specification: { text: SPEC, sourceRef: specificationSourceRef(SPEC) },
  })
  return built.artifact
}

function sourceRef(digit: string): SourceContentRef {
  const sha256 = digit.repeat(64)
  return { ref: `cad_source_bundle@${sha256}`, sha256, mediaType: 'application/json' }
}

function mappingRef(digit: string): SourceContentRef {
  const sha256 = digit.repeat(64)
  return { ref: `cad_mapping_resolution@${sha256}`, sha256, mediaType: 'application/json' }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

async function storeCurrentArtifact(
  caseDir: string,
  base: DrawingArtifact,
  figureId: string,
  figureNumber: number,
  sources: readonly SourceContentRef[],
): Promise<{ readonly artifactRef: string; readonly pointerPath: string }> {
  const figure = base.pdir.figures[0]!
  const changed: DrawingArtifact = {
    ...base,
    figureId: figureId as FigureId,
    figureNumber,
    pdir: {
      ...base.pdir,
      document: { ...base.pdir.document, sources: [...sources] },
      figures: [{ ...figure, id: figureId as FigureId, number: figureNumber }],
    },
  }
  const artifact: DrawingArtifact = {
    ...changed,
    digests: {
      ...changed.digests,
      artifactDigest: recomputeDrawingArtifactDigest(changed),
    },
  }
  const stored = await putContentAddressed(caseDir, 'drawing_artifact', canonicalJson(artifact))
  const root = join(caseDir, 'figure-sources', 'current')
  mkdirSync(root, { recursive: true })
  const pointerPath = join(root, `fig${String(figureNumber)}.json`)
  writeFileSync(pointerPath, JSON.stringify({
    version: 1,
    caseId: 'case-impact',
    figureId,
    figureNumber,
    artifactRef: stored.ref,
    artifactDigest: artifact.digests.artifactDigest,
    sources: {
      input: { ref: `figure-sources/${'1'.repeat(64)}.input.json`, sha256: '1'.repeat(64) },
      geometry: { ref: `figure-sources/${'2'.repeat(64)}.geometry.json`, sha256: '2'.repeat(64) },
      svg: { ref: `figure-sources/${'3'.repeat(64)}.svg`, sha256: '3'.repeat(64) },
    },
  }))
  return { artifactRef: stored.ref, pointerPath }
}

describe('CAD source impact report', () => {
  it('finds a current artifact absent from index.json through its pointer and keeps pointers and receipts unchanged', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-impact-'))
    tempDirs.push(caseDir)
    const base = await baseArtifact(caseDir)
    const oldSource = sourceRef('4')
    const newSource = sourceRef('5')
    const oldMapping = mappingRef('6')
    const newMapping = mappingRef('7')
    const affected = await storeCurrentArtifact(
      caseDir,
      base,
      'fig-1',
      1,
      [oldSource, oldMapping],
    )
    const unaffected = await storeCurrentArtifact(caseDir, base, 'fig-2', 2, [sourceRef('8')])
    const indexText = existsSync(join(caseDir, 'artifacts', 'index.json'))
      ? readFileSync(join(caseDir, 'artifacts', 'index.json'), 'utf8')
      : ''
    expect(indexText).not.toContain(affected.artifactRef)
    const pointerBefore = sha256File(affected.pointerPath)
    const artifactEntriesBefore = readdirSync(join(caseDir, 'artifacts')).sort()
    const scope = { scopeType: 'case' as const, caseId: 'case-impact' }
    const generated = await generateCadSourceImpactReport(
      createLegacyCadSourceImpactReader(caseDir, scope),
      {
        oldSourceRef: oldSource,
        newSourceRef: newSource,
        oldMappingRef: oldMapping,
        newMappingRef: newMapping,
        specification: SPEC,
      },
    )

    expect(generated.report.affectedFigures).toHaveLength(1)
    expect(generated.report.affectedFigures[0]).toMatchObject({
      figureId: 'fig-1',
      figureNumber: 1,
      artifactRef: affected.artifactRef,
      newArtifactIdentityRequired: true,
      approvalContinuity: false,
      invalidatedApprovalScopes: ['figure-semantic', 'figure-delivery'],
    })
    expect(generated.report.affectedFigures[0]?.referencedOldRefs).toContain(oldSource.ref)
    expect(generated.report.affectedFigures[0]?.referencedOldRefs).toContain(oldMapping.ref)
    expect(generated.report.affectedFigures.some(item => item.artifactRef === unaffected.artifactRef)).toBe(false)
    expect(generated.report.affectedFigures[0]?.old.figureSourceDigest)
      .not.toBe(generated.report.affectedFigures[0]?.expected.figureSourceDigest)
    expect(generated.report.affectedFigures[0]?.specLinkFindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'figure-ref-mismatch' }),
    ]))
    expect(generated.ref.ref).toMatch(/^cad_source_impact@[0-9a-f]{64}$/u)
    const reread = await readCadResource(caseDir, scope, generated.ref.ref)
    expect(reread.text).toBe(canonicalJson(generated.report))
    expect(sha256File(affected.pointerPath)).toBe(pointerBefore)
    expect(readdirSync(join(caseDir, 'artifacts')).sort()).toEqual(artifactEntriesBefore)
  })

  it('isolates project A from project B under the same matter and bundle', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-impact-project-'))
    tempDirs.push(caseDir)
    const base = await baseArtifact(caseDir)
    const oldSource = sourceRef('4')
    const newSource = sourceRef('5')
    const artifact = (projectId: string, artifactDigit: string): CadSourceImpactCurrentArtifact => ({
      scope: { scopeType: 'project', matterId: 'matter-1', projectId },
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      artifactRef: `drawing_artifact@${artifactDigit.repeat(64)}`,
      artifactDigest: 'a'.repeat(64),
      pdir: {
        ...base.pdir,
        document: { ...base.pdir.document, sources: [oldSource] },
      },
    })
    const scopeA = { scopeType: 'project' as const, matterId: 'matter-1', projectId: 'a' }
    const reportA = buildCadSourceImpactReport(scopeA, [artifact('a', '1'), artifact('b', '2')], {
      oldSourceRef: oldSource,
      newSourceRef: newSource,
    })
    expect(reportA.scope).toEqual(scopeA)
    expect(reportA.affectedFigures).toHaveLength(1)
    expect(reportA.affectedFigures[0]?.artifactRef).toBe(`drawing_artifact@${'1'.repeat(64)}`)
    expect(reportA.affectedFigures.some(item => item.artifactRef === `drawing_artifact@${'2'.repeat(64)}`)).toBe(false)
  })

  it('reports source identity changes even when geometry fingerprint is also supplied', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-impact-geometry-'))
    tempDirs.push(caseDir)
    const base = await baseArtifact(caseDir)
    const oldSource = sourceRef('4')
    await storeCurrentArtifact(caseDir, base, 'fig-1', 1, [oldSource])
    const generated = await generateCadSourceImpactReport(
      createLegacyCadSourceImpactReader(caseDir, { scopeType: 'case', caseId: 'case-impact' }),
      {
        oldSourceRef: oldSource,
        newSourceRef: sourceRef('5'),
        geometryFingerprint: { old: 'volume=10', new: 'volume=11' },
      },
    )
    expect(generated.report.change.geometryFingerprintChanged).toBe(true)
    expect(generated.report.affectedFigures[0]).toMatchObject({
      newArtifactIdentityRequired: true,
      approvalContinuity: false,
    })
  })

  it('does not extend approval when only an external geometry fingerprint changes for identical bytes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-impact-same-sha-'))
    tempDirs.push(caseDir)
    const base = await baseArtifact(caseDir)
    const source = sourceRef('4')
    await storeCurrentArtifact(caseDir, base, 'fig-1', 1, [source])
    const generated = await generateCadSourceImpactReport(
      createLegacyCadSourceImpactReader(caseDir, { scopeType: 'case', caseId: 'case-impact' }),
      {
        oldSourceRef: source,
        newSourceRef: source,
        geometryFingerprint: { old: 'mesh-a', new: 'mesh-b' },
      },
    )
    expect(generated.report.affectedFigures).toHaveLength(1)
    expect(generated.report.affectedFigures[0]?.old.semanticDigest)
      .toBe(generated.report.affectedFigures[0]?.expected.semanticDigest)
    expect(generated.report.affectedFigures[0]?.approvalContinuity).toBe(false)
    expect(generated.report.summary.approvalsAutomaticallyMigrated).toBe(false)
  })
})
