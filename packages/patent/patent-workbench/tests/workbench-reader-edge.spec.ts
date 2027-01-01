import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  WORKBENCH_DTO_V2,
  artifactRef,
  canonicalJson,
  recomputeDrawingArtifactDigest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type { DrawingArtifact, FigureId } from '@deepseek-ai/dsh-patent-core'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  figureSourceDigest,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { PatentWorkbenchService } from '../src/rpc.ts'
import {
  assertFigureId,
  assertSha256,
  confinedPath,
  errorMessage,
} from '../src/validation.ts'
import {
  buildFixtureFigure,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const CASE = 'utility-model-shell-spring'
const FIGURE = 'fig-1'

type SourceRefJson = { ref: string; sha256: string; mediaType?: string }

type PointerJson = {
  version: 1
  caseId: string
  figureId: string
  figureNumber: number
  panelSuffix?: string
  artifactRef: string
  artifactDigest: string
  sources: {
    input: SourceRefJson
    geometry: SourceRefJson
    svg: SourceRefJson
    specification?: SourceRefJson
  }
}

const tempRoots: string[] = []
let baseRoot: string

beforeAll(async () => {
  baseRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-edge-base-'))
  tempRoots.push(baseRoot)
  await prepareWorkbenchCaseRoot(baseRoot)
}, 120_000)

afterAll(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function copyUtilityCase(): { readonly root: string; readonly caseDir: string } {
  const root = tempRoot('dsh-workbench-edge-')
  const caseDir = join(root, CASE)
  cpSync(join(baseRoot, CASE), caseDir, { recursive: true })
  return { root, caseDir }
}

function writeJson(path: string, value: unknown): void {
  if (existsSync(path)) chmodSync(path, 0o644)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function readPointer(caseDir: string, filename = 'fig1.json'): PointerJson {
  return JSON.parse(readFileSync(join(caseDir, 'figure-sources', 'current', filename), 'utf8')) as PointerJson
}

function writePointer(caseDir: string, pointer: PointerJson, filename = 'fig1.json'): void {
  writeJson(join(caseDir, 'figure-sources', 'current', filename), pointer)
}

function writeManifest(caseDir: string, manifest: unknown): void {
  writeJson(join(caseDir, 'workbench-case.json'), manifest)
}

function artifactForPointer(caseDir: string, pointer: PointerJson): DrawingArtifact {
  return JSON.parse(
    readFileSync(join(caseDir, 'artifacts', `${pointer.artifactRef}.json`), 'utf8'),
  ) as DrawingArtifact
}

function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value }
  Reflect.deleteProperty(copy, key)
  return copy
}

function finalizeArtifact(artifact: DrawingArtifact): DrawingArtifact {
  const caseSemantic = caseSemanticDigest(artifact.pdir)
  let pdir = artifact.pdir
  const confirmation = pdir.document.semanticConfirmation
  if (confirmation !== undefined && confirmation.semanticDigest !== caseSemantic) {
    pdir = {
      ...pdir,
      document: {
        ...pdir.document,
        semanticConfirmation: { ...confirmation, semanticDigest: caseSemantic },
      },
    }
  }
  const semanticDigest = caseSemanticDigest(pdir)
  const figure = pdir.figures.find(candidate => candidate.id === artifact.figureId)
  if (figure === undefined) throw new Error(`missing pdir figure ${artifact.figureId}`)
  const base: DrawingArtifact = {
    ...artifact,
    pdir,
    digests: {
      ...artifact.digests,
      caseSourceDigest: caseSourceDigest(pdir),
      caseSemanticDigest: semanticDigest,
      figureSourceDigest: figureSourceDigest(pdir, figure),
    },
  }
  return {
    ...base,
    digests: { ...base.digests, artifactDigest: recomputeDrawingArtifactDigest(base) },
  }
}

async function putVariant(
  caseDir: string,
  artifact: DrawingArtifact,
): Promise<{ readonly ref: string; readonly artifact: DrawingArtifact }> {
  const finalized = finalizeArtifact(artifact)
  const stored = await putContentAddressed(caseDir, 'drawing_artifact', canonicalJson(finalized))
  return { ref: stored.ref, artifact: finalized }
}

function minimalPointer(caseId: string, overrides: Partial<PointerJson> = {}): PointerJson {
  return {
    version: 1,
    caseId,
    figureId: FIGURE,
    figureNumber: 1,
    artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
    artifactDigest: 'b'.repeat(64),
    sources: {
      input: { ref: 'figure-sources/input.json', sha256: 'c'.repeat(64) },
      geometry: { ref: 'figure-sources/geometry.json', sha256: 'd'.repeat(64) },
      svg: { ref: 'figure-sources/figure.svg', sha256: 'e'.repeat(64) },
    },
    ...overrides,
  }
}

function writeMinimalCase(manifest: unknown = {
  schemaVersion: 1,
  caseId: 'case-a',
  applicationType: 'invention',
}): { readonly root: string; readonly caseDir: string } {
  const root = tempRoot('dsh-workbench-minimal-')
  const caseDir = join(root, 'case-a')
  mkdirSync(caseDir, { recursive: true })
  if (manifest !== undefined) writeManifest(caseDir, manifest)
  return { root, caseDir }
}

function writePointerFile(caseDir: string, name: string, content: unknown): void {
  const dir = join(caseDir, 'figure-sources', 'current')
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, name), content)
}

describe('workbench validation edge cases', () => {
  it('rejects invalid figure ids and digests and confines paths with typed errors', () => {
    expect(() => { assertFigureId('bad id') }).toThrow(/图 id 不合法/u)
    expect(() => { assertFigureId('fig:1') }).toThrow(/图 id 不合法/u)
    expect(() => { assertSha256('bad', 'digest') }).toThrow(/64 位小写十六进制摘要/u)
    const root = tempRoot('dsh-workbench-confined-')
    expect(() => confinedPath('../escape', root, '路径')).toThrow(/越出/u)
    expect(confinedPath('inside.json', root, '路径')).toBe(join(root, 'inside.json'))
    expect(errorMessage('plain failure')).toBe('plain failure')
    expect(errorMessage(new Error('typed failure'))).toBe('typed failure')
  })
})

describe('workbench reader filesystem and manifest edge cases', () => {
  it('lists empty without a root or with a root containing skipped entries', async () => {
    const rootless = new WorkbenchCaseReader()
    expect(await rootless.listCaseSummaries()).toEqual([])
    await expect(rootless.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })
    const blank = new WorkbenchCaseReader('   ')
    expect(await blank.listCaseSummaries()).toEqual([])
    await expect(blank.readSpecificationParagraph('case-a', '具体实施方式#1')).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })

    const root = tempRoot('dsh-workbench-list-skip-')
    writeFileSync(join(root, 'not-a-directory.txt'), 'file', 'utf8')
    mkdirSync(join(root, '.hidden'))
    mkdirSync(join(root, 'empty-case'))
    const reader = new WorkbenchCaseReader(root)
    expect(await reader.listCaseSummaries()).toEqual([])
  })

  it('reports root, case, and manifest filesystem failures with stable codes', async () => {
    const root = tempRoot('dsh-workbench-root-errors-')
    const fileRoot = join(root, 'root-file')
    writeFileSync(fileRoot, 'not a directory', 'utf8')
    const fileReader = new WorkbenchCaseReader(fileRoot)
    await expect(fileReader.listCaseSummaries()).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    await expect(fileReader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const emptyRoot = tempRoot('dsh-workbench-empty-root-')
    const emptyReader = new WorkbenchCaseReader(emptyRoot)
    expect(await emptyReader.listCaseSummaries()).toEqual([])
    expect(await new WorkbenchCaseReader(join(emptyRoot, 'missing-root')).listCaseSummaries()).toEqual([])
    await expect(emptyReader.readCaseSummary('missing-case')).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })

    const caseFileRoot = tempRoot('dsh-workbench-case-file-')
    writeFileSync(join(caseFileRoot, 'case-file'), 'not a directory', 'utf8')
    await expect(new WorkbenchCaseReader(caseFileRoot).readCaseSummary('case-file')).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })

    const brokenRoot = tempRoot('dsh-workbench-broken-case-')
    const brokenCase = join(brokenRoot, 'broken')
    mkdirSync(brokenCase)
    writeFileSync(join(brokenCase, 'workbench-case.json'), 'not json', 'utf8')
    await expect(new WorkbenchCaseReader(brokenRoot).listCaseSummaries()).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const missingManifestRoot = tempRoot('dsh-workbench-no-manifest-')
    mkdirSync(join(missingManifestRoot, 'case-a'))
    await expect(new WorkbenchCaseReader(missingManifestRoot).readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })

    const dirManifest = writeMinimalCase()
    unlinkSync(join(dirManifest.caseDir, 'workbench-case.json'))
    mkdirSync(join(dirManifest.caseDir, 'workbench-case.json'))
    await expect(new WorkbenchCaseReader(dirManifest.root).readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('validates every manifest field and accepts a minimal manifest without a title or figures', async () => {
    const invalid: readonly { readonly manifest: unknown; readonly message: RegExp }[] = [
      { manifest: [], message: /案件清单必须是 JSON 对象/u },
      { manifest: null, message: /案件清单必须是 JSON 对象/u },
      { manifest: 'text', message: /案件清单必须是 JSON 对象/u },
      { manifest: { schemaVersion: 2 }, message: /案件清单版本不受支持/u },
      { manifest: { schemaVersion: 1 }, message: /案件清单缺少 caseId/u },
      { manifest: { schemaVersion: 1, caseId: '   ' }, message: /案件清单缺少 caseId/u },
      { manifest: { schemaVersion: 1, caseId: 'other' }, message: /案件清单属于 other/u },
      { manifest: { schemaVersion: 1, caseId: 'case-a', applicationType: 'design' }, message: /applicationType 不合法/u },
      {
        manifest: { schemaVersion: 1, caseId: 'case-a', applicationType: 'invention', abstractFigureNumber: '2' },
        message: /abstractFigureNumber 必须是正整数/u,
      },
      {
        manifest: { schemaVersion: 1, caseId: 'case-a', applicationType: 'invention', abstractFigureNumber: 1.5 },
        message: /abstractFigureNumber 必须是正整数/u,
      },
      {
        manifest: { schemaVersion: 1, caseId: 'case-a', applicationType: 'invention', abstractFigureNumber: 0 },
        message: /abstractFigureNumber 必须是正整数/u,
      },
    ]
    for (const item of invalid) {
      const prepared = writeMinimalCase(item.manifest)
      await expect(new WorkbenchCaseReader(prepared.root).readCaseSummary('case-a'))
        .rejects.toThrow(item.message)
    }

    const minimal = writeMinimalCase({
      schemaVersion: 1,
      caseId: 'case-a',
      applicationType: 'invention',
      title: '   ',
    })
    const reader = new WorkbenchCaseReader(minimal.root)
    const summary = await reader.readCaseSummary('case-a')
    expect(summary.title).toBeUndefined()
    expect(summary.abstractFigureNumber).toBeUndefined()
    expect(summary.figureNumbers).toEqual([])
    expect(summary.currentVersions).toEqual([])
  })

  it('rejects malformed pointer directories, pointer fields, duplicates, and skips dangling entries', async () => {
    const root = tempRoot('dsh-workbench-pointers-')
    const caseDir = join(root, 'case-a')
    mkdirSync(caseDir, { recursive: true })
    writeManifest(caseDir, { schemaVersion: 1, caseId: 'case-a', applicationType: 'invention' })
    const current = join(caseDir, 'figure-sources', 'current')
    mkdirSync(current, { recursive: true })

    const reader = new WorkbenchCaseReader(root)
    await expect(reader.readCaseSummary('case-a')).resolves.toMatchObject({ figureNumbers: [] })

    const listAsFile = writeMinimalCase()
    mkdirSync(join(listAsFile.caseDir, 'figure-sources'), { recursive: true })
    writeFileSync(join(listAsFile.caseDir, 'figure-sources', 'current'), 'not a directory', 'utf8')
    await expect(new WorkbenchCaseReader(listAsFile.root).readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    writePointerFile(caseDir, 'bad.json', { broken: true })
    await expect(reader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    unlinkSync(join(current, 'bad.json'))

    writePointerFile(caseDir, 'fig1.json', minimalPointer('other-case'))
    await expect(reader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'CROSS_CASE_REFERENCE' },
    })
    writePointerFile(caseDir, 'fig1.json', minimalPointer('case-a', { figureNumber: 0 }))
    await expect(reader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    writePointerFile(caseDir, 'fig1.json', minimalPointer('case-a', {
      figureNumber: 1,
      figureId: FIGURE,
      panelSuffix: 'A',
    }))
    await expect(reader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    writePointerFile(caseDir, 'fig1.json', minimalPointer('case-a'))
    writePointerFile(caseDir, 'fig2.json', minimalPointer('case-a', { figureNumber: 2, figureId: FIGURE }))
    await expect(reader.readCaseSummary('case-a')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    writePointerFile(caseDir, 'fig2.json', minimalPointer('case-a', { figureNumber: 2, figureId: 'fig-2' }))
    symlinkSync('missing-target.json', join(current, 'ghost.json'))
    const summary = await reader.readCaseSummary('case-a')
    expect(summary.currentVersions.map(item => item.figureId)).toEqual([FIGURE, 'fig-2'])
    unlinkSync(join(current, 'ghost.json'))

    writePointerFile(caseDir, 'fig1.json', minimalPointer('case-a'))
    writePointerFile(caseDir, 'fig1A.json', minimalPointer('case-a', {
      figureNumber: 1,
      figureId: 'fig-1A',
      panelSuffix: 'A',
    }))
    unlinkSync(join(current, 'fig2.json'))
    const panelSummary = await reader.readCaseSummary('case-a')
    expect(panelSummary.currentVersions.map(item => item.figureId)).toEqual([FIGURE, 'fig-1A'])
  })
})

describe('workbench reader snapshot and version edge cases', () => {
  it('reports pointer identity mismatches and artifact source failures', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const basePointer = readPointer(caseDir)

    const mismatchDigest = structuredClone(basePointer)
    mismatchDigest.artifactDigest = '0'.repeat(64)
    writePointer(caseDir, mismatchDigest)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const mismatchNumber = structuredClone(basePointer)
    mismatchNumber.figureNumber = 2
    writePointer(caseDir, mismatchNumber, 'fig2.json')
    unlinkSync(join(caseDir, 'figure-sources', 'current', 'fig1.json'))
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    unlinkSync(join(caseDir, 'figure-sources', 'current', 'fig2.json'))
    writePointer(caseDir, basePointer)

    const parseRef = await putContentAddressed(caseDir, 'drawing_artifact', 'not json')
    const parsePointer = structuredClone(basePointer)
    parsePointer.artifactRef = parseRef.ref
    parsePointer.artifactDigest = parseRef.digest
    writePointer(caseDir, parsePointer)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const artifact = artifactForPointer(caseDir, basePointer)
    const pretty = JSON.stringify(artifact, null, 2)
    const stored = await putContentAddressed(caseDir, 'drawing_artifact', pretty)
    const digestPointer = structuredClone(basePointer)
    digestPointer.artifactRef = stored.ref
    digestPointer.artifactDigest = artifact.digests.artifactDigest
    writePointer(caseDir, digestPointer)
    expect(artifactRef(artifact)).not.toBe(stored.ref)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('reads historical versions without pointers and derives panel identity from the figure id', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)
    const artifact = artifactForPointer(caseDir, pointer)
    const baseSnapshot = await reader.readFigureVersionSnapshot(CASE, FIGURE, pointer.artifactRef)
    expect(baseSnapshot.panelSuffix).toBeUndefined()

    const { ref: otherRef } = await putVariant(caseDir, {
      ...omit(artifact, 'geometryContent'),
      figureId: 'fig-10' as FigureId,
      pdir: {
        ...artifact.pdir,
        figures: artifact.pdir.figures.map(figure => (
          figure.id === artifact.figureId ? { ...figure, id: 'fig-10' as FigureId } : figure
        )),
      },
    })
    const derived = await reader.readFigureVersionSnapshot(CASE, 'fig-10', otherRef)
    expect(derived.figureId).toBe('fig-10')
    expect(derived.panelSuffix).toBeUndefined()

    const { ref: unrelatedRef } = await putVariant(caseDir, {
      ...omit(artifact, 'geometryContent'),
      figureId: 'x1' as FigureId,
      pdir: {
        ...artifact.pdir,
        figures: artifact.pdir.figures.map(figure => (
          figure.id === artifact.figureId ? { ...figure, id: 'x1' as FigureId } : figure
        )),
      },
    })
    const unrelated = await reader.readFigureVersionSnapshot(CASE, 'x1', unrelatedRef)
    expect(unrelated.figureId).toBe('x1')
    expect(unrelated.panelSuffix).toBeUndefined()

    rmSync(join(caseDir, 'figure-sources', 'current'), { recursive: true, force: true })
    const pointerless = await reader.readFigureVersionSnapshot(CASE, FIGURE, pointer.artifactRef)
    expect(pointerless.artifactRef).toBe(pointer.artifactRef)
    expect(pointerless.sourceDigests.every(source => source.present)).toBe(true)
  })

  it('covers version listing fallbacks, malformed artifacts, and panel suffix snapshots', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)
    await expect(reader.listFigureVersions(CASE, 'fig-99')).rejects.toMatchObject({
      workbenchError: { code: 'FIGURE_NOT_FOUND' },
    })

    const artifactsDir = join(caseDir, 'artifacts')
    const savedArtifacts = tempRoot('dsh-workbench-artifacts-backup-')
    cpSync(artifactsDir, savedArtifacts, { recursive: true })

    rmSync(artifactsDir, { recursive: true, force: true })
    const noArtifacts = await reader.listFigureVersions(CASE, FIGURE)
    expect(noArtifacts).toEqual([{
      artifactRef: pointer.artifactRef,
      artifactDigest: pointer.artifactDigest,
      evidenceGrade: 'pdir',
      current: true,
    }])

    writeFileSync(artifactsDir, 'not a directory', 'utf8')
    await expect(reader.listFigureVersions(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    unlinkSync(artifactsDir)
    cpSync(savedArtifacts, artifactsDir, { recursive: true })

    const foreignRef = `drawing_artifact@${'1'.repeat(64)}`
    const brokenRef = `drawing_artifact@${'2'.repeat(64)}`
    writeFileSync(join(artifactsDir, `${foreignRef}.json`), '{"version":999}', 'utf8')
    writeFileSync(join(artifactsDir, `${brokenRef}.json`), 'not json', 'utf8')

    const fixture = readWorkbenchFixture('utility-model-shell-spring.json')
    const figure = fixture.figures[0]!
    const first = structuredClone(figure.input)
    ;(first['sections'] as { parts: Array<{ outline: number[][] }> }).parts[0]!.outline[0]![0] = 5
    await buildFixtureFigure(caseDir, fixture, figure, first)
    const second = structuredClone(figure.input)
    ;(second['sections'] as { parts: Array<{ outline: number[][] }> }).parts[0]!.outline[0]![0] = 6
    await buildFixtureFigure(caseDir, fixture, figure, second)
    const third = structuredClone(figure.input)
    ;(third['sections'] as { parts: Array<{ outline: number[][] }> }).parts[0]!.outline[0]![0] = 7
    const current = await buildFixtureFigure(caseDir, fixture, figure, third)

    const versions = await reader.listFigureVersions(CASE, FIGURE)
    expect(versions[0]?.artifactRef).toBe(current.artifactRef)
    expect(versions[0]?.current).toBe(true)
    expect(versions.length).toBeGreaterThanOrEqual(2)

    unlinkSync(join(artifactsDir, `${current.artifactRef}.json`))
    const synthetic = await reader.listFigureVersions(CASE, FIGURE)
    expect(synthetic[0]).toMatchObject({ artifactRef: current.artifactRef, current: true })

    const panelBase: DrawingArtifact = {
      ...omit(current.artifact, 'geometryContent'),
      figureId: 'fig-1A' as FigureId,
      pdir: {
        ...current.artifact.pdir,
        document: omit(current.artifact.pdir.document, 'semanticConfirmation'),
        figures: current.artifact.pdir.figures.map(candidate => (
          candidate.id === current.artifact.figureId ? { ...candidate, id: 'fig-1A' as FigureId } : candidate
        )),
      },
    }
    const panel = await putVariant(caseDir, panelBase)
    const panelPointer = structuredClone(readPointer(caseDir))
    panelPointer.figureId = 'fig-1A'
    panelPointer.panelSuffix = 'A'
    panelPointer.artifactRef = panel.ref
    panelPointer.artifactDigest = panel.artifact.digests.artifactDigest
    panelPointer.sources.geometry = { ref: 'figure-sources/missing.geometry.json', sha256: '0'.repeat(64) }
    writePointer(caseDir, panelPointer, 'fig1A.json')
    const derivedPanel = await reader.readFigureVersionSnapshot(CASE, 'fig-1A', panel.ref)
    expect(derivedPanel.panelSuffix).toBe('A')
    const panelSnapshot = await reader.readFigureSnapshot(CASE, 'fig-1A')
    expect(panelSnapshot.artifactRef).toBe(panel.ref)
    expect(panelSnapshot.panelSuffix).toBe('A')
    const summary = await reader.readCaseSummary(CASE)
    expect(summary.currentVersions.map(item => item.figureId)).toEqual([FIGURE, 'fig-1A', 'fig-2'])
  })
})

describe('workbench reader artifact confinement', () => {
  it('rejects an artifact symlink that resolves outside the case directory', async () => {
    if (process.platform === 'win32') return
    const { root, caseDir } = copyUtilityCase()
    const pointer = readPointer(caseDir)
    const artifactPath = join(caseDir, 'artifacts', `${pointer.artifactRef}.json`)
    const outsideDir = tempRoot('dsh-workbench-outside-')
    const outsidePath = join(outsideDir, 'artifact.json')
    cpSync(artifactPath, outsidePath)
    unlinkSync(artifactPath)
    symlinkSync(outsidePath, artifactPath)
    const reader = new WorkbenchCaseReader(root)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'PATH_NOT_ALLOWED' },
    })
  })
})

describe('workbench reader optional-source edge cases', () => {
  it('reports missing geometry, unreadable inputs, hash mismatches, and check failures', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)

    const badInput = structuredClone(pointer)
    badInput.sources.input = { ref: 'figure-sources/current', sha256: pointer.sources.input.sha256 }
    writePointer(caseDir, badInput)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const mismatchedGeometry = structuredClone(pointer)
    mismatchedGeometry.sources.geometry.sha256 = '0'.repeat(64)
    writePointer(caseDir, mismatchedGeometry)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const missingGeometry = structuredClone(pointer)
    missingGeometry.sources.geometry = { ref: 'figure-sources/missing.geometry.json', sha256: '0'.repeat(64) }
    writePointer(caseDir, missingGeometry)
    const noGeometry = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(noGeometry.pdir.geometry).toBeUndefined()
    expect(noGeometry.sourceDigests.find(source => source.role === 'geometry')?.present).toBe(false)

    const svgMismatch = structuredClone(pointer)
    svgMismatch.sources.svg.sha256 = '0'.repeat(64)
    writePointer(caseDir, svgMismatch)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'SVG_HASH_MISMATCH' },
    })

    const inputMismatch = structuredClone(pointer)
    inputMismatch.sources.input.sha256 = '0'.repeat(64)
    writePointer(caseDir, inputMismatch)
    const noInput = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(noInput.sourceDigests.find(source => source.role === 'input')?.present).toBe(false)

    const specMismatch = structuredClone(pointer)
    if (specMismatch.sources.specification !== undefined) {
      specMismatch.sources.specification.sha256 = '0'.repeat(64)
    }
    writePointer(caseDir, specMismatch)
    const noSpec = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(noSpec.sourceDigests.find(source => source.role === 'specification')?.present).toBe(false)

    const throwReader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: () => Promise.reject(new Error('verification exploded')),
      },
    })
    writePointer(caseDir, pointer)
    await expect(throwReader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const badGeometryPointer = structuredClone(pointer)
    const badGeometryText = 'not json'
    const badGeometryRef = `figure-sources/${sha256Hex(badGeometryText)}.geometry.json`
    writeFileSync(join(caseDir, badGeometryRef), badGeometryText, 'utf8')
    badGeometryPointer.sources.geometry = { ref: badGeometryRef, sha256: sha256Hex(badGeometryText) }
    writePointer(caseDir, badGeometryPointer)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const withoutGeometryArtifact = await putVariant(
      caseDir,
      omit(artifactForPointer(caseDir, pointer), 'geometryContent'),
    )
    const parseFailurePointer = structuredClone(pointer)
    parseFailurePointer.artifactRef = withoutGeometryArtifact.ref
    parseFailurePointer.artifactDigest = withoutGeometryArtifact.artifact.digests.artifactDigest
    parseFailurePointer.sources.geometry = { ref: badGeometryRef, sha256: sha256Hex(badGeometryText) }
    writePointer(caseDir, parseFailurePointer)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('reports SVG source hash mismatches and media payload mismatches', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)
    const artifact = artifactForPointer(caseDir, pointer)

    const svgPath = join(caseDir, pointer.sources.svg.ref)
    chmodSync(svgPath, 0o644)
    const alteredSvg = `${readFileSync(svgPath, 'utf8')}<!-- altered -->\n`
    writeFileSync(svgPath, alteredSvg, 'utf8')
    const alteredSha = createHash('sha256').update(alteredSvg, 'utf8').digest('hex')
    const alteredPointer = structuredClone(pointer)
    alteredPointer.sources.svg.sha256 = alteredSha
    writePointer(caseDir, alteredPointer)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'SVG_HASH_MISMATCH' },
    })

    const deliveryMismatchPointer = structuredClone(pointer)
    const alteredArtifact: DrawingArtifact = {
      ...artifact,
      chain: {
        ...artifact.chain,
        checkedSvgSha256: alteredSha,
        deliveredSvgSha256: artifact.chain.checkedSvgSha256,
      },
      supportingEvidence: [{
        ref: pointer.sources.svg.ref,
        sha256: alteredSha,
        mediaType: 'image/svg+xml',
      }],
    }
    const stored = await putVariant(caseDir, alteredArtifact)
    deliveryMismatchPointer.artifactRef = stored.ref
    deliveryMismatchPointer.artifactDigest = stored.artifact.digests.artifactDigest
    writePointer(caseDir, deliveryMismatchPointer)
    await expect(reader.readFigureMedia(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'SVG_HASH_MISMATCH' },
    })
    await expect(reader.readFigureVersionMedia(CASE, FIGURE, stored.ref)).rejects.toMatchObject({
      workbenchError: { code: 'SVG_HASH_MISMATCH' },
    })
  })

  it('reads artifacts without optional geometry, input, specification, and semantic confirmation', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root, { capabilities: { coverageMatrix: true } })
    const pointer = readPointer(caseDir)
    const baseArtifact = artifactForPointer(caseDir, pointer)

    const withoutGeometry: DrawingArtifact = omit(baseArtifact, 'geometryContent')
    const noGeometry = await putVariant(caseDir, withoutGeometry)
    const geometrySnapshot = await reader.readFigureVersionSnapshot(CASE, FIGURE, noGeometry.ref)
    expect(geometrySnapshot.pdir.geometry).toBeUndefined()
    expect(geometrySnapshot.sourceDigests.find(source => source.role === 'geometry')?.present).toBe(false)

    const withoutInput: DrawingArtifact = {
      ...baseArtifact,
      supportingEvidence: baseArtifact.supportingEvidence.filter(source => source.mediaType !== 'application/json'),
    }
    const noInput = await putVariant(caseDir, withoutInput)
    const inputSnapshot = await reader.readFigureVersionSnapshot(CASE, FIGURE, noInput.ref)
    expect(inputSnapshot.sourceDigests.find(source => source.role === 'input')?.present).toBe(false)

    const withoutSpecDocument = {
      ...baseArtifact.pdir.document,
      sources: baseArtifact.pdir.document.sources.filter(source => !source.ref.startsWith('figure-sources/specification.')),
    }
    const withoutConfirmation = omit(withoutSpecDocument, 'semanticConfirmation')
    const withoutSpec: DrawingArtifact = {
      ...baseArtifact,
      pdir: { ...baseArtifact.pdir, document: withoutConfirmation },
    }
    const noSpec = await putVariant(caseDir, withoutSpec)
    const specSnapshot = await reader.readFigureVersionSnapshot(CASE, FIGURE, noSpec.ref)
    expect(specSnapshot.sourceDigests.find(source => source.role === 'specification')?.present).toBe(false)
    const unspeccedPointer = structuredClone(pointer)
    unspeccedPointer.artifactRef = noSpec.ref
    unspeccedPointer.artifactDigest = noSpec.artifact.digests.artifactDigest
    delete unspeccedPointer.sources.specification
    writePointer(caseDir, unspeccedPointer)
    const matrix = await reader.readCoverageMatrix({
      version: WORKBENCH_DTO_V2,
      caseId: CASE as never,
      figureId: FIGURE as never,
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
      customerFigureNumbers: [1],
      originalRegions: [{
        figureNumber: 1,
        region: { xMm: 0, yMm: 0, widthMm: 10, heightMm: 10 },
        confirmed: true,
        sourceQuote: '客户来图',
      }],
    }, new AbortController().signal)
    expect(matrix.rows.length).toBeGreaterThan(0)
    expect(matrix.degraded.some(reason => reason.includes('说明书'))).toBe(true)
    writePointer(caseDir, pointer)

    const review = await reader.compareFigureVersions(CASE, FIGURE, noSpec.ref, pointer.artifactRef)
    expect(review.original.artifactRef).toBe(noSpec.ref)
    expect(review.current.artifactRef).toBe(pointer.artifactRef)
    expect(review.previousReceipt).toBeUndefined()
    const geometrylessReview = await reader.compareFigureVersions(CASE, FIGURE, noGeometry.ref, pointer.artifactRef)
    expect(geometrylessReview.original.artifactRef).toBe(noGeometry.ref)
    await expect(reader.compareFigureVersions(CASE, FIGURE, pointer.artifactRef, 'bad-ref'))
      .rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
    rmSync(join(caseDir, 'figure-sources', 'current'), { recursive: true, force: true })
    await expect(reader.compareFigureVersions(CASE, FIGURE, pointer.artifactRef))
      .rejects.toMatchObject({ workbenchError: { code: 'FIGURE_NOT_FOUND' } })
  })

  it('readCurrentRevisionContext rejects missing geometry and SVG plus specification locator errors', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)

    const mismatchedGeometry = structuredClone(pointer)
    mismatchedGeometry.sources.geometry.sha256 = '0'.repeat(64)
    writePointer(caseDir, mismatchedGeometry)
    await expect(reader.readFigureSnapshot(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const missingGeometry = structuredClone(pointer)
    missingGeometry.sources.geometry = { ref: 'figure-sources/missing.geometry.json', sha256: '0'.repeat(64) }
    writePointer(caseDir, missingGeometry)
    await expect(reader.readCurrentRevisionContext(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const missingSvg = structuredClone(pointer)
    missingSvg.sources.svg = { ref: 'figure-sources/missing.svg', sha256: pointer.sources.svg.sha256 }
    writePointer(caseDir, missingSvg)
    await expect(reader.readCurrentRevisionContext(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const alteredSvgPointer = structuredClone(pointer)
    const alteredSvg = `${readFileSync(join(caseDir, pointer.sources.svg.ref), 'utf8')}<!-- edited -->\n`
    chmodSync(join(caseDir, pointer.sources.svg.ref), 0o644)
    writeFileSync(join(caseDir, pointer.sources.svg.ref), alteredSvg, 'utf8')
    const alteredSha = sha256Hex(alteredSvg)
    const artifact = artifactForPointer(caseDir, pointer)
    const stored = await putVariant(caseDir, {
      ...artifact,
      chain: { ...artifact.chain, checkedSvgSha256: alteredSha },
    })
    alteredSvgPointer.artifactRef = stored.ref
    alteredSvgPointer.artifactDigest = stored.artifact.digests.artifactDigest
    alteredSvgPointer.sources.svg.sha256 = alteredSha
    writePointer(caseDir, alteredSvgPointer)
    await expect(reader.readCurrentRevisionContext(CASE, FIGURE)).rejects.toMatchObject({
      workbenchError: { code: 'SVG_HASH_MISMATCH' },
    })

    for (const bad of ['', 'x'.repeat(201), 'line\nbreak', null as never]) {
      await expect(reader.readSpecificationParagraph(CASE, bad)).rejects.toMatchObject({
        workbenchError: { code: 'INVALID_INPUT' },
      })
    }

    const noSpecPointer = structuredClone(pointer)
    unlinkSync(join(caseDir, 'figure-sources', 'current', 'fig2.json'))
    delete noSpecPointer.sources.specification
    writePointer(caseDir, noSpecPointer)
    const absent = await reader.readSpecificationParagraph(CASE, '具体实施方式#1')
    expect(absent.found).toBe(false)

    writePointer(caseDir, pointer)
    unlinkSync(join(caseDir, pointer.sources.specification!.ref))
    const missingSource = await reader.readSpecificationParagraph(CASE, '具体实施方式#1')
    expect(missingSource.found).toBe(false)
  })

  it('exposes all Remote reader methods and validates service configuration', async () => {
    const { root, caseDir } = copyUtilityCase()
    const snapshot = await new WorkbenchCaseReader(root).readFigureSnapshot(CASE, FIGURE)
    const ctx = new Context()
    try {
      await ctx.use(PatentWorkbenchService, { caseRoot: root })
      const service = ctx.get('patentWorkbench') as PatentWorkbenchService
      const signal = new AbortController().signal
      const versions = await service.listFigureVersions(CASE, FIGURE, signal)
      expect(versions.length).toBeGreaterThan(0)
      const historical = await service.readFigureVersionSnapshot(CASE, FIGURE, snapshot.artifactRef, signal)
      expect(historical.artifactRef).toBe(snapshot.artifactRef)
      const media = await service.readFigureMedia(CASE, FIGURE, signal)
      expect(media.svgText).toContain('<svg')
      const versionMedia = await service.readFigureVersionMedia(CASE, FIGURE, snapshot.artifactRef, signal)
      expect(versionMedia.svgSha256).toBe(snapshot.svgSha256)
      const paragraph = await service.readSpecificationParagraph(CASE, '具体实施方式#1', signal)
      expect(paragraph.found).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }

    for (const config of [
      { caseRoot: root, approvalIssuer: 'issuer', approvalKey: '' },
      { caseRoot: root, approvalIssuer: '', approvalKey: 'key' },
      { caseRoot: root, approvalIssuer: ' ', approvalKey: 'key' },
      { caseRoot: root, approvalIssuer: 'issuer', approvalKey: '\t' },
      { caseRoot: root, restrictedEdit: true, approvalIssuer: '', approvalKey: '' },
      { caseRoot: root, restrictedEdit: true, approvalIssuer: ' ', approvalKey: ' ' },
    ]) {
      const failing = new Context()
      try {
        await expect(failing.use(PatentWorkbenchService, config)).rejects.toThrow(/approvalIssuer|approvalKey/u)
      } finally {
        await failing.fiber.dispose()
      }
    }

    const direct = new Context()
    try {
      const service = new PatentWorkbenchService(direct, { caseRoot: root })
      const summary = await service.readCaseSummary(CASE, new AbortController().signal)
      expect(summary.caseId).toBe(CASE)
    } finally {
      await direct.fiber.dispose()
    }
    expect(readPointer(caseDir)).toBeDefined()
  })
})
