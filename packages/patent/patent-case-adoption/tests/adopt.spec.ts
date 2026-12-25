import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseRecord,
  DomainCaseRecord,
  JsonObject,
  PatentCaseProjection,
  ProjectId,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest, canonicalizeJson, type Digest } from '@deepseek-ai/dsh-patent-case/protocol'
import { APPLICATION_PROJECT_CAPABILITY } from '@deepseek-ai/dsh-patent-core'
import {
  adoptLegacyCandidate,
  scanLegacyWorkspace,
  type AdoptLegacyCandidateRequest,
  type AdoptionCandidatePreview,
  type AdoptionPreviewId,
} from '../src/index.ts'
import {
  buildFileRecord,
  buildProjectRecord,
  buildResourceRecord,
  buildRevisionRecord,
  buildSummaryRecord,
  mediaTypeForPath,
} from '../src/adoption-records.ts'
import { adoptionRequestDigest, resolveConfirmedAdoptionPlan } from '../src/adoption-plan.ts'
import { scanLegacyWorkspacesDetailed } from '../src/scan.ts'

const roots: string[] = []
const contexts: Context[] = []
const producer = { id: 'dsh-patent-case-adoption', version: '0.3.0', actorName: '测试用户' }
const fixedCreatedAt = '2026-12-20T00:00:00.000Z'

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function put(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function snapshotTree(root: string): Promise<string[]> {
  const entries: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        entries.push(`dir:${relativePath}`)
        await walk(join(current, entry.name), relativePath)
      } else {
        const bytes = await readFile(join(current, entry.name))
        entries.push(`file:${relativePath}:${bytes.toString('base64')}`)
      }
    }
  }
  await walk(root, '')
  return entries
}

async function createFixture() {
  const legacyRoot = await tempRoot('dsh-case-adopt-legacy-')
  const workspace = await tempRoot('dsh-case-adopt-workspace-')
  const deviceRoot = await tempRoot('dsh-case-adopt-device-')
  const support = await tempRoot('dsh-case-adopt-support-')
  await put(legacyRoot, 'CaseA/_matter-log.md', [
    '# CaseA log',
    '- 2026-12-20T10:00:00+08:00 | UTC 2026-12-20T02:00:00.000Z | 撰写 | 产物 04-撰写/claims.md、04-撰写/missing.md | 取代 04-撰写/old.md | 张三 | 修改',
    '- 2024-01-01 | 撰写 | 产物：04-撰写/claims-copy.md | 取代：old.docx',
    '普通说明文字',
  ].join('\n'))
  await put(legacyRoot, 'CaseA/artifacts/index.json', JSON.stringify({
    version: 1,
    artifacts: [
      { name: 'claims_draft', ref: 'claims_draft@aaaaaaaaaaaa', digest: 'aaaa' },
      { name: 'drawing_artifact', ref: 'drawing_artifact@bbbbbbbbbbbb', digest: 'bbbb' },
    ],
  }))
  await put(legacyRoot, 'CaseA/00-交底书/input.txt', 'disclosure')
  await put(legacyRoot, 'CaseA/00-交底书/noextension', 'no-extension')
  await put(legacyRoot, 'CaseA/03-分析/analysis.md', 'analysis')
  await put(legacyRoot, 'CaseA/03-分析/empty.bin', '')
  await put(legacyRoot, 'CaseA/04-撰写/claims.md', 'claims-body\n')
  await put(legacyRoot, 'CaseA/04-撰写/claims-copy.md', 'claims-body\n')
  await put(legacyRoot, 'CaseA/04-撰写/figure.svg', '<svg/>')
  await put(legacyRoot, 'CaseA/05-答复/response.pdf', 'response')
  await put(legacyRoot, 'CaseA/workflow-runs/run.json', '{"run":1}')
  await put(legacyRoot, 'CaseB/_matter-log.md', '# CaseB log\n')
  await put(legacyRoot, 'CaseB/04-撰写/other.md', 'other-case')
  await put(legacyRoot, 'misc.txt', 'unassigned')
  return { legacyRoot, workspace, deviceRoot, support }
}

async function mount(
  deviceRoot: string,
  workspaces: readonly string[],
  exportRoots?: readonly string[],
): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces: [...workspaces],
    ...(exportRoots === undefined ? {} : { exportRoots: [...exportRoots] }),
  })
  return context
}

function caseAOf(preview: readonly AdoptionCandidatePreview[]): AdoptionCandidatePreview {
  const candidate = preview.find(item => item.files === 11 && item.areaKind === 'authored-work')
  if (candidate === undefined) throw new Error('missing CaseA preview')
  return candidate
}

function requestFor(
  service: Context['patentCase'],
  candidate: AdoptionCandidatePreview,
  legacyRoot: string,
  workspace: string,
  projects?: AdoptLegacyCandidateRequest['projects'],
): AdoptLegacyCandidateRequest {
  return {
    matterId: service.createId('matter'),
    operationId: service.createId('operation'),
    roots: [legacyRoot],
    previewId: candidate.previewId,
    fingerprint: candidate.fingerprint,
    workspaceRoot: workspace,
    producer,
    ...(projects === undefined ? {} : { projects }),
  }
}

function isDomainRecord(record: CaseRecord): record is DomainCaseRecord {
  return !record.kind.startsWith('case.')
}

function domainBodies(projection: PatentCaseProjection, kind: string): JsonObject[] {
  const result: JsonObject[] = []
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== kind || !isDomainRecord(item.record)) continue
    result.push(item.record.body)
  }
  return result
}

function bootstrapBody(projection: PatentCaseProjection) {
  for (const item of projection.records) {
    if (item.status === 'valid' && item.record.kind === 'case.bootstrap') return item.record
  }
  throw new Error('missing bootstrap record')
}

async function writeStartingBootstrap(
  service: Context['patentCase'],
  request: AdoptLegacyCandidateRequest,
  candidate: AdoptionCandidatePreview,
  createdAt = fixedCreatedAt,
) {
  const started = await service.beginOperation({
    operationId: request.operationId,
    requestDigest: adoptionRequestDigest(request),
    matterId: request.matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.adopt',
  })
  const bootstrap = {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt,
    producer: {
      kind: 'service',
      id: producer.id,
      version: producer.version,
      actorName: producer.actorName,
      actorId: started.context.principal.actorId,
      deviceId: started.context.principal.deviceId,
    },
    body: {
      matterId: request.matterId,
      source: { kind: 'adopted', evidenceDigests: [candidate.fingerprint] },
      operationId: request.operationId,
    },
  } as const
  await createCaseHostWriter(service).initializeCasePackage(started.context, request.workspaceRoot, bootstrap)
  return { started, bootstrap }
}

async function writeOtherBootstrap(
  service: Context['patentCase'],
  request: AdoptLegacyCandidateRequest,
  candidate: AdoptionCandidatePreview,
  createdAt: string,
) {
  const otherRequest = { ...request, operationId: service.createId('operation') }
  return writeStartingBootstrap(service, otherRequest, candidate, createdAt)
}

async function dropOperationJournal(deviceRoot: string): Promise<void> {
  await rm(join(deviceRoot, 'operations'), { recursive: true, force: true })
}

async function switchDeviceIdentity(deviceRoot: string, hex: string): Promise<void> {
  await dropOperationJournal(deviceRoot)
  await writeFile(join(deviceRoot, 'device.json'), JSON.stringify({
    schemaVersion: 1,
    deviceId: `device_${hex.repeat(32)}`,
    actorId: `actor_${hex.repeat(32)}`,
    actorName: producer.actorName,
  }))
}

function packageRootOf(workspace: string, matterId: AdoptLegacyCandidateRequest['matterId']): string {
  return join(workspace, '_patent-case', 'packages', matterId)
}

function producerRecordFor(started: Awaited<ReturnType<typeof writeStartingBootstrap>>['started']) {
  const principal = started.context.principal
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: principal.actorId,
    deviceId: principal.deviceId,
  }
}

async function writePackageRecord(packageRoot: string, record: object): Promise<Digest> {
  const digest = canonicalDigest(record)
  const kind = (record as { readonly kind?: unknown }).kind
  if (typeof kind !== 'string') throw new Error('record kind must be a string')
  let relative: string
  if (kind === 'case.bootstrap') relative = `bootstrap/${digest.slice(7)}.json`
  else if (kind === 'case.commit') relative = `commits/${digest.slice(7)}.json`
  else relative = `records/${kind}/${digest.slice(7)}.json`
  await put(packageRoot, relative, canonicalizeJson(record))
  return digest
}

async function readSinglePackageRecord(
  packageRoot: string,
  relativeDir: string,
): Promise<{ readonly name: string; readonly record: JsonObject }> {
  const dir = join(packageRoot, relativeDir)
  const names = await readdir(dir)
  expect(names).toHaveLength(1)
  const name = names[0] as string
  const record = JSON.parse(await readFile(join(dir, name), 'utf8')) as JsonObject
  return { name, record }
}

async function replacePackageRecord(
  packageRoot: string,
  relativeDir: string,
  oldName: string,
  record: object,
): Promise<Digest> {
  const digest = canonicalDigest(record)
  await rm(join(packageRoot, relativeDir, oldName))
  await put(packageRoot, `${relativeDir}/${digest.slice(7)}.json`, canonicalizeJson(record))
  return digest
}

async function replaceSummaryRecord(packageRoot: string, record: object): Promise<Digest> {
  const dir = join(packageRoot, 'records', 'patent.adoption.summary')
  for (const name of await readdir(dir)) await rm(join(dir, name))
  const digest = canonicalDigest(record)
  await put(packageRoot, `records/patent.adoption.summary/${digest.slice(7)}.json`, canonicalizeJson(record))
  return digest
}

async function adoptedPackage() {
  const { legacyRoot, workspace, deviceRoot } = await createFixture()
  const context = await mount(deviceRoot, [workspace])
  const service = context.patentCase
  const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
  const request = requestFor(service, candidate, legacyRoot, workspace)
  const first = await adoptLegacyCandidate(service, request)
  return {
    legacyRoot,
    workspace,
    deviceRoot,
    service,
    candidate,
    request,
    first,
    packageRoot: packageRootOf(workspace, request.matterId),
  }
}

async function bootstrapOnlyPackage(projects?: AdoptLegacyCandidateRequest['projects']) {
  const { legacyRoot, workspace, deviceRoot } = await createFixture()
  const context = await mount(deviceRoot, [workspace])
  const service = context.patentCase
  const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
  const request = requestFor(service, candidate, legacyRoot, workspace, projects)
  const { started } = await writeStartingBootstrap(service, request, candidate)
  const detailed = await scanLegacyWorkspacesDetailed([legacyRoot])
  const plan = resolveConfirmedAdoptionPlan(detailed, request)
  return {
    legacyRoot,
    workspace,
    deviceRoot,
    service,
    candidate,
    request,
    plan,
    producerRecord: producerRecordFor(started),
    packageRoot: packageRootOf(workspace, request.matterId),
  }
}

async function expectIntactAdoption(
  service: Context['patentCase'],
  workspace: string,
  matterId: AdoptLegacyCandidateRequest['matterId'],
  commitId: Digest,
): Promise<void> {
  const projection = await service.readCaseProjection(workspace, matterId)
  expect(projection.commits).toEqual([{ recordId: commitId, status: 'ready', issues: [] }])
  expect(projection.resources).toHaveLength(11)
  expect(projection.records.some(item => item.status === 'invalid' || item.status === 'unsupported')).toBe(false)
  const files = domainBodies(projection, 'patent.adoption.file')
  expect(files).toHaveLength(11)
  const claims = files.find(file => file['relativePath'] === '04-撰写/claims.md') as JsonObject
  const revision = await service.readCaseRevision(
    workspace,
    matterId,
    claims['resourceId'] as ResourceId,
    claims['revisionId'] as RevisionId,
  )
  expect(Buffer.from(revision.bytes).toString('utf8')).toBe('claims-body\n')
}

describe('confirmed legacy adoption commit', () => {
  it('adopts the exact confirmed candidate without changing legacy files', async () => {
    const { legacyRoot, workspace, deviceRoot, support } = await createFixture()
    const context = await mount(deviceRoot, [workspace], [support])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const before = await snapshotTree(legacyRoot)
    const request = requestFor(service, candidate, legacyRoot, workspace)

    const result = await adoptLegacyCandidate(service, request)

    expect(result.status).toBe('adopted')
    expect(result.matterId).toBe(request.matterId)
    expect(result.operationId).toBe(request.operationId)
    expect(result.commitId).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(await snapshotTree(legacyRoot)).toEqual(before)
    expect(await service.listAuthorizedCases(workspace)).toEqual([request.matterId])

    const projection = await service.readCaseProjection(workspace, request.matterId)
    expect(projection.commits).toEqual([{ recordId: result.commitId, status: 'ready', issues: [] }])
    expect(projection.resources).toHaveLength(11)
    expect(new Set(projection.resources.map(resource => resource.heads[0]?.snapshotDigest)).size).toBe(10)
    expect(projection.resources.every(resource =>
      resource.domainType === 'patent.adoption.file'
      && resource.scope === 'shared'
      && resource.heads.length === 1
      && resource.heads[0]?.status === 'available')).toBe(true)

    const files = domainBodies(projection, 'patent.adoption.file')
    expect(files).toHaveLength(11)
    expect(files.some(file => file['relativePath'] === '04-撰写/other.md')).toBe(false)
    const claims = files.find(file => file['relativePath'] === '04-撰写/claims.md') as JsonObject
    const copy = files.find(file => file['relativePath'] === '04-撰写/claims-copy.md') as JsonObject
    expect(claims['digest']).toBe(copy['digest'])
    expect(claims).toMatchObject({ contentRole: 'draft', mediaType: 'text/markdown', byteLength: 12 })
    expect(claims['projectId']).toBeUndefined()
    const noExtension = files.find(file => file['relativePath'] === '00-交底书/noextension') as JsonObject
    expect(noExtension['mediaType']).toBe('application/octet-stream')

    const summary = domainBodies(projection, 'patent.adoption.summary')[0] as JsonObject
    expect(summary).toMatchObject({
      operationId: request.operationId,
      previewId: candidate.previewId,
      fingerprint: candidate.fingerprint,
      areaKind: candidate.areaKind,
      files: 11,
      uniqueObjects: 10,
      sharedFiles: 11,
      projects: [],
    })
    const bootstrap = bootstrapBody(projection)
    expect(bootstrap.body.source).toEqual({ kind: 'adopted', evidenceDigests: [candidate.fingerprint] })
    expect(bootstrap.body.operationId).toBe(request.operationId)

    const clues = domainBodies(projection, 'patent.adoption.legacy-clue')
    expect(clues).toHaveLength(2)
    const logClue = clues.find(clue => clue['clueKind'] === 'matter-log') as JsonObject
    expect(logClue).toMatchObject({
      authoritative: false,
      structuredEntries: 1,
      legacyEntries: 1,
      unparsedLines: 1,
    })
    expect(logClue['entries']).toEqual([
      {
        format: 'structured',
        action: '撰写',
        artifacts: ['04-撰写/claims.md', '04-撰写/missing.md'],
        supersedes: ['04-撰写/old.md'],
      },
      {
        format: 'legacy',
        action: '撰写',
        artifacts: ['04-撰写/claims-copy.md'],
        supersedes: ['old.docx'],
      },
    ])
    const indexClue = clues.find(clue => clue['clueKind'] === 'artifact-index') as JsonObject
    expect(indexClue).toMatchObject({ authoritative: false, malformed: false })
    expect(indexClue['entries']).toEqual([
      { ref: 'claims_draft@aaaaaaaaaaaa', digest: 'aaaa' },
      { ref: 'drawing_artifact@bbbbbbbbbbbb', digest: 'bbbb' },
    ])

    const forbiddenKinds = ['case.candidate', 'case.decision', 'case.validation', 'case.requirement', 'case.restriction']
    expect(projection.records.some(item => item.status === 'valid' && forbiddenKinds.includes(item.record.kind))).toBe(false)
    for (const item of projection.records) {
      if (item.status === 'valid' && item.record.kind === 'case.revision') {
        expect(item.record.body.parentRevisionIds).toEqual([])
      }
    }

    const revision = await service.readCaseRevision(
      workspace,
      request.matterId,
      claims['resourceId'] as ResourceId,
      claims['revisionId'] as RevisionId,
    )
    expect(Buffer.from(revision.bytes).toString('utf8')).toBe('claims-body\n')
    const backup = await service.exportCasePackage(workspace, request.matterId, join(support, 'backup'))
    expect(backup.manifest.files.filter(file => file.relativePath.startsWith('objects/'))).toHaveLength(10)
  })

  it('applies only confirmed project ownership and keeps other hints shared', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const drafting = candidate.projectHints.find(hint => hint.kind === 'application-drafting')
    const office = candidate.projectHints.find(hint => hint.kind === 'office-action-response')
    if (drafting === undefined || office === undefined) throw new Error('missing project hints')
    const request = requestFor(service, candidate, legacyRoot, workspace, [
      { previewId: drafting.previewId, kind: 'application-drafting', title: '撰写项目' },
      { previewId: office.previewId, kind: 'reexamination-or-invalidation' },
    ])

    await adoptLegacyCandidate(service, request)

    const projection = await service.readCaseProjection(workspace, request.matterId)
    const projects = domainBodies(projection, 'patent.adoption.project')
    expect(projects).toHaveLength(2)
    const draftingRecord = projects.find(project => project['previewId'] === drafting.previewId) as JsonObject
    const officeRecord = projects.find(project => project['previewId'] === office.previewId) as JsonObject
    expect(draftingRecord).toMatchObject({ kind: 'application-drafting', title: '撰写项目', files: 3 })
    expect(officeRecord).toMatchObject({ kind: 'reexamination-or-invalidation', files: 1 })
    expect(officeRecord['title']).toBeUndefined()
    expect(draftingRecord['operationId']).toBe(request.operationId)

    const files = domainBodies(projection, 'patent.adoption.file')
    const draftingFiles = files.filter(file =>
      typeof file['relativePath'] === 'string' && file['relativePath'].startsWith('04-撰写/'))
    expect(draftingFiles).toHaveLength(3)
    expect(draftingFiles.every(file => file['projectId'] === draftingRecord['projectId'])).toBe(true)
    const response = files.find(file => file['relativePath'] === '05-答复/response.pdf') as JsonObject
    expect(response['projectId']).toBe(officeRecord['projectId'])
    const log = files.find(file => file['relativePath'] === '_matter-log.md') as JsonObject
    expect(log['projectId']).toBeUndefined()

    const resources = new Map(projection.resources.map(resource => [resource.resourceId, resource]))
    const draftingResource = resources.get((draftingFiles[0] as JsonObject)['resourceId'] as ResourceId)
    expect(draftingResource).toMatchObject({ scope: 'project', projectId: draftingRecord['projectId'] })
    const logResource = resources.get(log['resourceId'] as ResourceId)
    expect(logResource).toMatchObject({ scope: 'shared' })
    const summary = domainBodies(projection, 'patent.adoption.summary')[0] as JsonObject
    expect(summary['sharedFiles']).toBe(7)
  })

  it('replays the same operation and refuses to merge another initialization', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    const replay = await adoptLegacyCandidate(service, request)
    expect(replay).toEqual({
      status: 'replayed',
      matterId: request.matterId,
      operationId: request.operationId,
      commitId: first.commitId,
    })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)

    const secondRequest = { ...requestFor(service, candidate, legacyRoot, workspace), matterId: request.matterId }
    await expect(adoptLegacyCandidate(service, secondRequest)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)

    const otherMatter = { ...requestFor(service, candidate, legacyRoot, workspace), operationId: request.operationId }
    await expect(adoptLegacyCandidate(service, otherMatter)).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const secondStart = await service.beginOperation({
      operationId: secondRequest.operationId,
      requestDigest: adoptionRequestDigest(secondRequest),
      matterId: secondRequest.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.adopt',
    })
    await createCaseHostWriter(service).initializeCasePackage(secondStart.context, workspace, {
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: fixedCreatedAt,
      producer: {
        kind: 'service',
        id: producer.id,
        version: producer.version,
        actorName: producer.actorName,
        actorId: secondStart.context.principal.actorId,
        deviceId: secondStart.context.principal.deviceId,
      },
      body: {
        matterId: request.matterId,
        source: { kind: 'adopted', evidenceDigests: [candidate.fingerprint] },
        operationId: secondRequest.operationId,
      },
    })
    const thirdRequest = { ...requestFor(service, candidate, legacyRoot, workspace), matterId: request.matterId }
    const beforeThird = await snapshotTree(packageRoot)
    await expect(adoptLegacyCandidate(service, thirdRequest)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(beforeThird)
  })

  it('refuses replay when an existing commit recordRefs differ from the confirmed plan', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)

    await expect(adoptLegacyCandidate(service, request)).resolves.toEqual({
      status: 'replayed',
      matterId: request.matterId,
      operationId: request.operationId,
      commitId: first.commitId,
    })

    const commitNames = await readdir(join(packageRoot, 'commits'))
    expect(commitNames).toHaveLength(1)
    const commitPath = join(packageRoot, 'commits', commitNames[0] as string)
    const commitRecord = JSON.parse(await readFile(commitPath, 'utf8')) as JsonObject
    const commitBody = commitRecord['body'] as JsonObject
    const recordRefs = commitBody['recordRefs'] as string[]
    expect(recordRefs.length).toBeGreaterThan(1)
    const tamperedCommit = {
      ...commitRecord,
      body: { ...commitBody, recordRefs: recordRefs.slice(1) },
    }
    const tamperedCommitId = canonicalDigest(tamperedCommit)
    await rm(commitPath)
    await put(packageRoot, `commits/${tamperedCommitId.slice(7)}.json`, canonicalizeJson(tamperedCommit))
    const afterTamper = await snapshotTree(packageRoot)

    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterTamper)
    await expectIntactAdoption(service, workspace, request.matterId, tamperedCommitId)

    await dropOperationJournal(deviceRoot)
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterTamper)
    await expectIntactAdoption(service, workspace, request.matterId, tamperedCommitId)
  })

  it('refuses replay when an existing summary record fields differ from the confirmed plan', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)

    const summaryDir = join(packageRoot, 'records', 'patent.adoption.summary')
    const summaryNames = await readdir(summaryDir)
    expect(summaryNames).toHaveLength(1)
    const summaryName = summaryNames[0] as string
    const summaryPath = join(summaryDir, summaryName)
    const summaryRecord = JSON.parse(await readFile(summaryPath, 'utf8')) as JsonObject
    const summaryBody = summaryRecord['body'] as JsonObject
    const tamperedSummary = {
      ...summaryRecord,
      body: {
        ...summaryBody,
        files: (summaryBody['files'] as number) + 1,
        uniqueObjects: (summaryBody['uniqueObjects'] as number) + 1,
      },
    }
    const tamperedSummaryId = canonicalDigest(tamperedSummary)
    await rm(summaryPath)
    await put(
      packageRoot,
      `records/patent.adoption.summary/${tamperedSummaryId.slice(7)}.json`,
      canonicalizeJson(tamperedSummary),
    )

    const oldSummaryId = `sha256:${summaryName.slice(0, -'.json'.length)}`
    const commitNames = await readdir(join(packageRoot, 'commits'))
    expect(commitNames).toHaveLength(1)
    const commitPath = join(packageRoot, 'commits', commitNames[0] as string)
    const commitRecord = JSON.parse(await readFile(commitPath, 'utf8')) as JsonObject
    const commitBody = commitRecord['body'] as JsonObject
    const tamperedCommit = {
      ...commitRecord,
      body: {
        ...commitBody,
        recordRefs: (commitBody['recordRefs'] as string[])
          .map(ref => (ref === oldSummaryId ? tamperedSummaryId : ref)),
      },
    }
    const tamperedCommitId = canonicalDigest(tamperedCommit)
    await rm(commitPath)
    await put(packageRoot, `commits/${tamperedCommitId.slice(7)}.json`, canonicalizeJson(tamperedCommit))
    const afterTamper = await snapshotTree(packageRoot)
    await dropOperationJournal(deviceRoot)

    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterTamper)
    await expectIntactAdoption(service, workspace, request.matterId, tamperedCommitId)
  })

  it('refuses a different producer principal replaying the same operation without writing records', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    await switchDeviceIdentity(deviceRoot, 'b')
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)
    await expectIntactAdoption(service, workspace, request.matterId, first.commitId)
  })

  it('replays an existing adoption commit without rewriting when the operation journal is missing', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    await dropOperationJournal(deviceRoot)
    const replay = await adoptLegacyCandidate(service, request)
    expect(replay).toEqual({
      status: 'replayed',
      matterId: request.matterId,
      operationId: request.operationId,
      commitId: first.commitId,
    })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)
    await expectIntactAdoption(service, workspace, request.matterId, first.commitId)
  })

  it('refuses the same operation with a different request producer identity before writing', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    await dropOperationJournal(deviceRoot)
    const changed = { ...request, producer: { ...producer, version: '9.9.9' } }
    await expect(adoptLegacyCandidate(service, changed)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)
    await expectIntactAdoption(service, workspace, request.matterId, first.commitId)
  })

  it('refuses a different preview replay with the same operation and producer before writing', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const otherFixture = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const otherCandidate = caseAOf((await scanLegacyWorkspace(otherFixture.legacyRoot)).preview)
    expect(otherCandidate.fingerprint).toBe(candidate.fingerprint)
    expect(otherCandidate.previewId).not.toBe(candidate.previewId)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    await dropOperationJournal(deviceRoot)
    const otherRequest = {
      ...requestFor(service, otherCandidate, otherFixture.legacyRoot, workspace),
      matterId: request.matterId,
      operationId: request.operationId,
    }
    await expect(adoptLegacyCandidate(service, otherRequest)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)
    await expectIntactAdoption(service, workspace, request.matterId, first.commitId)
  })

  it('refuses a different producer and preview replay without writing records', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const otherFixture = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const otherCandidate = caseAOf((await scanLegacyWorkspace(otherFixture.legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const afterFirst = await snapshotTree(packageRoot)

    await switchDeviceIdentity(deviceRoot, 'c')
    const otherRequest = {
      ...requestFor(service, otherCandidate, otherFixture.legacyRoot, workspace),
      matterId: request.matterId,
      operationId: request.operationId,
    }
    await expect(adoptLegacyCandidate(service, otherRequest)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(afterFirst)
    await expectIntactAdoption(service, workspace, request.matterId, first.commitId)
  })

  it('resumes adoption inspection after a capability-bearing application commit', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await adoptLegacyCandidate(service, request)
    const writer = createCaseHostWriter(service)
    const operationId = service.createId('operation')
    const started = await service.beginOperation({
      operationId,
      requestDigest: canonicalDigest({ operationId, action: 'project.fixture' }),
      matterId: request.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'project.fixture',
    })
    const producerRecord = {
      kind: 'service' as const,
      id: producer.id,
      version: producer.version,
      actorName: producer.actorName,
      actorId: started.context.principal.actorId,
      deviceId: started.context.principal.deviceId,
    }
    const written = await writer.putCaseRecord(started.context, workspace, {
      schemaVersion: 1,
      kind: 'patent.application.project',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      requires: [APPLICATION_PROJECT_CAPABILITY],
      body: {
        schemaVersion: 1,
        projectId: 'project_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        title: '接管后的项目',
        applicationType: 'invention',
        operationId: started.context.operationId,
        requestDigest: canonicalDigest({
          schemaVersion: 1,
          kind: 'patent.application.project.create',
          matterId: request.matterId,
          projectId: 'project_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          title: '接管后的项目',
          applicationType: 'invention',
        }),
      },
    }, { capabilities: [APPLICATION_PROJECT_CAPABILITY] })
    await writer.publishCaseCommit(started.context, workspace, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        operationId: started.context.operationId,
        parentCommitIds: [first.commitId],
        revisions: [],
        recordRefs: [written.digest],
        restrictionGeneration: 0,
      },
    }, { capabilities: [APPLICATION_PROJECT_CAPABILITY] })

    await rm(join(deviceRoot, 'operations', 'results', `${request.operationId}.json`))

    await expect(adoptLegacyCandidate(service, request)).resolves.toEqual({
      status: 'replayed',
      matterId: request.matterId,
      operationId: request.operationId,
      commitId: first.commitId,
    })
  })

  it('resumes an intent that already wrote its bootstrap and keeps its timestamp', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    await writeStartingBootstrap(service, request, candidate)

    const result = await adoptLegacyCandidate(service, request)

    expect(result.status).toBe('replayed')
    const projection = await service.readCaseProjection(workspace, request.matterId)
    expect(projection.commits).toHaveLength(1)
    expect(projection.commits[0]?.status).toBe('ready')
    for (const item of projection.records) {
      if (item.status === 'valid') expect(item.record.createdAt).toBe(fixedCreatedAt)
    }
    expect(domainBodies(projection, 'patent.adoption.file')).toHaveLength(11)
  })

  it('requires a primary choice among duplicate initializations and resumes only the selected adoption', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await writeStartingBootstrap(service, request, candidate)
    const second = await writeOtherBootstrap(service, request, candidate, '2026-12-20T00:01:00.000Z')
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    const before = await snapshotTree(packageRoot)

    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(before)

    const selected = await service.selectPrimaryBootstrap(workspace, request.matterId, canonicalDigest(first.bootstrap))
    expect(selected.status).toBe('selected')
    const result = await adoptLegacyCandidate(service, request)
    expect(result).toMatchObject({ status: 'replayed', matterId: request.matterId, operationId: request.operationId })

    const projection = await service.readCaseProjection(workspace, request.matterId)
    expect(projection.records.filter(item => item.status === 'valid' && item.record.kind === 'case.bootstrap')).toHaveLength(2)
    expect(projection.commits).toHaveLength(1)
    expect(projection.commits[0]?.status).toBe('ready')
    for (const item of projection.records) {
      if (item.status === 'valid' && item.record.kind !== 'case.bootstrap') {
        expect(item.record.createdAt).toBe(fixedCreatedAt)
      }
    }
    const secondDigest = canonicalDigest(second.bootstrap)
    expect(await readFile(join(packageRoot, 'bootstrap', `${secondDigest.slice(7)}.json`), 'utf8'))
      .toBe(canonicalizeJson(second.bootstrap))
  })

  it('refuses to merge an adoption when another duplicate initialization is the selected primary', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    await writeStartingBootstrap(service, request, candidate)
    const second = await writeOtherBootstrap(service, request, candidate, '2026-12-20T00:01:00.000Z')
    const packageRoot = join(workspace, '_patent-case', 'packages', request.matterId)
    await service.selectPrimaryBootstrap(workspace, request.matterId, canonicalDigest(second.bootstrap))
    const before = await snapshotTree(packageRoot)

    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(before)
  })

  it('rejects stale previews, invalid confirmations, and incomplete producer identities', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const sharedHint = candidate.projectHints.find(hint => hint.kind === 'shared')
    const drafting = candidate.projectHints.find(hint => hint.kind === 'application-drafting')
    if (sharedHint === undefined || drafting === undefined) throw new Error('missing project hints')

    await expect(adoptLegacyCandidate(service, {
      ...requestFor(service, candidate, legacyRoot, workspace),
      fingerprint: `sha256:${'0'.repeat(64)}` as Digest,
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    await expect(adoptLegacyCandidate(service, {
      ...requestFor(service, candidate, legacyRoot, workspace),
      previewId: brandString<AdoptionPreviewId>('preview_ffffffffffffffff'),
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    await expect(adoptLegacyCandidate(service, {
      ...requestFor(service, candidate, legacyRoot, workspace),
      producer: { ...producer, id: '   ' },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(adoptLegacyCandidate(service, requestFor(
      service,
      candidate,
      legacyRoot,
      workspace,
      [{ previewId: sharedHint.previewId, kind: 'application-drafting' }],
    ))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(adoptLegacyCandidate(service, requestFor(
      service,
      candidate,
      legacyRoot,
      workspace,
      [
        { previewId: drafting.previewId, kind: 'application-drafting' },
        { previewId: drafting.previewId, kind: 'figure-workbench' },
      ],
    ))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(adoptLegacyCandidate(service, requestFor(
      service,
      candidate,
      legacyRoot,
      workspace,
      [{ previewId: brandString<AdoptionPreviewId>('preview_eeeeeeeeeeeeeeee'), kind: 'figure-workbench' }],
    ))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await service.listAuthorizedCases(workspace)).toEqual([])
  })

  it('fails closed for non-commit results, orphan content, and unreadable existing packages', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)

    const nonCommit = requestFor(service, candidate, legacyRoot, workspace)
    const started = await service.beginOperation({
      operationId: nonCommit.operationId,
      requestDigest: adoptionRequestDigest(nonCommit),
      matterId: nonCommit.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.adopt',
    })
    await createCaseHostWriter(service).recordOperationResult(started.context, {
      kind: 'candidate',
      recordId: `sha256:${'1'.repeat(64)}` as Digest,
    })
    await expect(adoptLegacyCandidate(service, nonCommit)).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const orphan = requestFor(service, candidate, legacyRoot, workspace)
    const orphanRoot = join(workspace, '_patent-case', 'packages', orphan.matterId)
    await mkdir(join(orphanRoot, 'objects', 'sha256', 'aa'), { recursive: true })
    await writeFile(join(orphanRoot, 'objects', 'sha256', 'aa', 'b'.repeat(62)), 'orphan')
    await expect(adoptLegacyCandidate(service, orphan)).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })

    const damaged = requestFor(service, candidate, legacyRoot, workspace)
    const damagedStart = await service.beginOperation({
      operationId: damaged.operationId,
      requestDigest: adoptionRequestDigest(damaged),
      matterId: damaged.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.adopt',
    })
    await createCaseHostWriter(service).initializeCasePackage(damagedStart.context, workspace, {
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: fixedCreatedAt,
      producer: {
        kind: 'service',
        id: producer.id,
        version: producer.version,
        actorName: producer.actorName,
        actorId: damagedStart.context.principal.actorId,
        deviceId: damagedStart.context.principal.deviceId,
      },
      body: {
        matterId: damaged.matterId,
        source: { kind: 'adopted', evidenceDigests: [candidate.fingerprint] },
        operationId: damaged.operationId,
      },
    })
    const damagedRoot = join(workspace, '_patent-case', 'packages', damaged.matterId)
    await put(damagedRoot, `records/patent.adoption.file/${'a'.repeat(64)}.json`, '{broken')
    await expect(adoptLegacyCandidate(service, damaged)).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const anchoredElsewhere = requestFor(service, candidate, legacyRoot, workspace)
    const anchored = await adoptLegacyCandidate(service, anchoredElsewhere)
    expect(anchored.status).toBe('adopted')
    const otherWorkspace = await tempRoot('dsh-case-adopt-other-')
    await put(otherWorkspace, 'placeholder.txt', 'other')
    const otherContext = await mount(deviceRoot, [workspace, otherWorkspace])
    const conflicting = {
      ...requestFor(otherContext.patentCase, candidate, legacyRoot, otherWorkspace),
      matterId: anchoredElsewhere.matterId,
    }
    await expect(adoptLegacyCandidate(otherContext.patentCase, conflicting))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('resumes adoption over matching records and ignores unrelated existing records', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const drafting = candidate.projectHints.find(hint => hint.kind === 'application-drafting')
    const office = candidate.projectHints.find(hint => hint.kind === 'office-action-response')
    if (drafting === undefined || office === undefined) throw new Error('missing project hints')
    const request = requestFor(service, candidate, legacyRoot, workspace, [
      { previewId: drafting.previewId, kind: 'application-drafting', title: '撰写项目' },
      { previewId: office.previewId, kind: 'reexamination-or-invalidation' },
    ])
    const { started } = await writeStartingBootstrap(service, request, candidate)
    const plan = resolveConfirmedAdoptionPlan(await scanLegacyWorkspacesDetailed([legacyRoot]), request)
    const producerRecord = producerRecordFor(started)
    const packageRoot = packageRootOf(workspace, request.matterId)
    const inputFile = plan.files.find(item => item.file.candidateRelativePath.endsWith('input.txt'))
    if (inputFile === undefined) throw new Error('missing input file')
    const mediaType = mediaTypeForPath(inputFile.file.candidateRelativePath)
    const fileRecord = buildFileRecord({ planned: inputFile, plan, mediaType, createdAt: fixedCreatedAt, producer: producerRecord })
    const revisionRecord = buildRevisionRecord({
      planned: inputFile,
      mediaType,
      domainRecordIds: [canonicalDigest(fileRecord)],
      createdAt: fixedCreatedAt,
      producer: producerRecord,
    })
    for (const project of plan.projects) {
      await writePackageRecord(
        packageRoot,
        buildProjectRecord({ project, plan, createdAt: fixedCreatedAt, producer: producerRecord }),
      )
    }
    const summaryRecord = buildSummaryRecord({ plan, createdAt: fixedCreatedAt, producer: producerRecord })
    await writePackageRecord(packageRoot, summaryRecord)
    await writePackageRecord(
      packageRoot,
      buildResourceRecord({ planned: inputFile, operationId: plan.operationId, createdAt: fixedCreatedAt, producer: producerRecord }),
    )
    await writePackageRecord(packageRoot, revisionRecord)

    const otherOperationId = service.createId('operation')
    const unknownResourceId = brandString<ResourceId>(`resource_${'1'.repeat(32)}`)
    const unknownRevisionId = brandString<RevisionId>(`revision_${'2'.repeat(32)}`)
    const unknownProjectId = brandString<ProjectId>(`project_${'3'.repeat(32)}`)
    await writePackageRecord(packageRoot, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        resourceId: unknownResourceId,
        scope: 'shared',
        domainType: 'patent.adoption.file',
        operationId: otherOperationId,
      },
    })
    await writePackageRecord(packageRoot, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        revisionId: unknownRevisionId,
        resourceId: unknownResourceId,
        parentRevisionIds: [],
        snapshotDigest: inputFile.file.digest,
        mediaType,
        byteLength: inputFile.file.bytes,
        domainRecordIds: [],
      },
    })
    await writePackageRecord(packageRoot, {
      ...summaryRecord,
      body: { ...summaryRecord.body, operationId: otherOperationId },
    })
    await writePackageRecord(packageRoot, {
      schemaVersion: 1,
      kind: 'patent.adoption.project',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        projectId: unknownProjectId,
        previewId: drafting.previewId,
        kind: 'application-drafting',
        operationId: otherOperationId,
      },
    })
    await writePackageRecord(packageRoot, {
      schemaVersion: 1,
      kind: 'patent.adoption.project',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        projectId: 42,
        previewId: drafting.previewId,
        kind: 'application-drafting',
        operationId: otherOperationId,
      },
    })
    await writePackageRecord(packageRoot, {
      schemaVersion: 1,
      kind: 'case.clearing',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        clearingId: `clearing_${'5'.repeat(32)}`,
        operationId: otherOperationId,
        objectDigests: [inputFile.file.digest],
        reason: '测试清理记录',
        effectiveAt: fixedCreatedAt,
        authorizedBy: 'tester',
      },
    })

    const result = await adoptLegacyCandidate(service, request)
    expect(result.status).toBe('replayed')
    expect(result.commitId).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('refuses replay when stored summary projects do not match the request', async () => {
    const { service, request, packageRoot } = await adoptedPackage()
    const { record: summaryRecord } = await readSinglePackageRecord(packageRoot, 'records/patent.adoption.summary')
    const body = summaryRecord['body'] as JsonObject
    type ProjectsMutation = JsonObject | Array<string | null | JsonObject | JsonObject[]>
    const variants: { readonly label: string; readonly projects: ProjectsMutation }[] = [
      { label: 'non-array projects', projects: { previewId: 'preview_x' } },
      { label: 'string project entry', projects: ['bad'] },
      { label: 'null project entry', projects: [null] },
      { label: 'array project entry', projects: [[]] },
      { label: 'non-string previewId', projects: [{ previewId: 1, kind: 'application-drafting' }] },
      { label: 'non-string kind', projects: [{ previewId: 'preview_x', kind: 2 }] },
      { label: 'non-string title', projects: [{ previewId: 'preview_x', kind: 'application-drafting', title: 3 }] },
      {
        label: 'well-formed mismatch',
        projects: [
          { previewId: 'preview_b', kind: 'application-drafting', title: 'B' },
          { previewId: 'preview_a', kind: 'reexamination-or-invalidation' },
        ],
      },
    ]
    for (const variant of variants) {
      await replaceSummaryRecord(packageRoot, { ...summaryRecord, body: { ...body, projects: variant.projects } })
      await expect(adoptLegacyCandidate(service, request), variant.label).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /不同请求记录/,
      })
    }
  })

  it('refuses replay when the existing bootstrap digest differs from the exact adoption record', async () => {
    const { service, request, packageRoot } = await adoptedPackage()
    const { name, record } = await readSinglePackageRecord(packageRoot, 'bootstrap')
    await replacePackageRecord(packageRoot, 'bootstrap', name, { ...record, requires: [] })
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
      code: 'WORKSPACE_CONFLICT',
      message: /完整摘要不一致/,
    })
  })

  it('refuses duplicate operation summaries and commits in an existing package', async () => {
    {
      const { service, request, packageRoot } = await adoptedPackage()
      const { record: summaryRecord } = await readSinglePackageRecord(packageRoot, 'records/patent.adoption.summary')
      const body = summaryRecord['body'] as JsonObject
      await writePackageRecord(packageRoot, {
        ...summaryRecord,
        body: { ...body, files: (body['files'] as number) + 1 },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /多份同一接管操作的汇总记录/,
      })
    }
    {
      const { service, request, packageRoot } = await adoptedPackage()
      const { record: commitRecord } = await readSinglePackageRecord(packageRoot, 'commits')
      const body = commitRecord['body'] as JsonObject
      await writePackageRecord(packageRoot, {
        ...commitRecord,
        body: { ...body, recordRefs: [] },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /多份同一接管操作的提交/,
      })
    }
  })

  it('refuses an existing commit that is not ready or does not match the replay context', async () => {
    {
      const { service, request, packageRoot } = await adoptedPackage()
      const { name, record } = await readSinglePackageRecord(packageRoot, 'commits')
      const body = record['body'] as JsonObject
      await replacePackageRecord(packageRoot, 'commits', name, {
        ...record,
        body: { ...body, recordRefs: [...(body['recordRefs'] as string[]), `sha256:${'f'.repeat(64)}`] },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /接管提交尚未就绪/,
      })
    }
    for (const mutation of ['producer', 'createdAt'] as const) {
      const { service, request, packageRoot } = await adoptedPackage()
      const { name, record } = await readSinglePackageRecord(packageRoot, 'commits')
      const changed = mutation === 'producer'
        ? { ...record, producer: { ...(record['producer'] as JsonObject), actorName: '其他用户' } }
        : { ...record, createdAt: '2026-12-20T00:01:00.000Z' }
      await replacePackageRecord(packageRoot, 'commits', name, changed)
      await expect(adoptLegacyCandidate(service, request), mutation).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /提交与本次调用上下文不一致/,
      })
    }
  })

  it('refuses replay when an existing ready commit has no adoption summary', async () => {
    const { service, request, packageRoot } = await adoptedPackage()
    const { name: summaryName } = await readSinglePackageRecord(packageRoot, 'records/patent.adoption.summary')
    const summaryId = `sha256:${summaryName.slice(0, -'.json'.length)}`
    await rm(join(packageRoot, 'records', 'patent.adoption.summary', summaryName))
    const { name: commitName, record: commitRecord } = await readSinglePackageRecord(packageRoot, 'commits')
    const body = commitRecord['body'] as JsonObject
    await replacePackageRecord(packageRoot, 'commits', commitName, {
      ...commitRecord,
      body: {
        ...body,
        recordRefs: (body['recordRefs'] as string[]).filter(ref => ref !== summaryId),
      },
    })
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
      code: 'WORKSPACE_CONFLICT',
      message: /缺少既有接管提交的汇总记录/,
    })
  })

  it('refuses a duplicate bootstrap for the same operation before appending records', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const first = await writeStartingBootstrap(service, request, candidate)
    await writeStartingBootstrap(service, request, candidate, '2026-12-20T00:01:00.000Z')
    await service.selectPrimaryBootstrap(workspace, request.matterId, canonicalDigest(first.bootstrap))
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
      code: 'WORKSPACE_CONFLICT',
      message: /不同的初始化记录/,
    })
  })

  it('fails closed when the bootstrap listing names a bootstrap absent from the projection', async () => {
    const { legacyRoot, workspace, deviceRoot } = await createFixture()
    const context = await mount(deviceRoot, [workspace])
    const service = context.patentCase
    const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
    const request = requestFor(service, candidate, legacyRoot, workspace)
    const { started } = await writeStartingBootstrap(service, request, candidate)
    await writeStartingBootstrap(service, request, candidate, '2026-12-20T00:01:00.000Z')
    const missingId = `sha256:${'f'.repeat(64)}` as Digest
    vi.spyOn(service, 'listCaseBootstraps').mockResolvedValue({
      matterId: request.matterId,
      bootstraps: [{
        recordId: missingId,
        createdAt: fixedCreatedAt,
        operationId: request.operationId,
        source: { kind: 'adopted', evidenceDigests: [candidate.fingerprint] },
        producer: producerRecordFor(started),
        primary: true,
      }],
      primaryBootstrapId: missingId,
      requiresPrimarySelection: false,
    } as never)
    await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
      code: 'WORKSPACE_CONFLICT',
      message: /需先由用户选择主初始化记录/,
    })
  })

  it('refuses existing commits before initializing and treats an unrelated commit package as not adopted', async () => {
    {
      const { legacyRoot, workspace, deviceRoot } = await createFixture()
      const context = await mount(deviceRoot, [workspace])
      const service = context.patentCase
      const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
      const request = requestFor(service, candidate, legacyRoot, workspace)
      const started = await service.beginOperation({
        operationId: request.operationId,
        requestDigest: adoptionRequestDigest(request),
        matterId: request.matterId,
        projectId: null,
        baseRevisions: [],
        restrictionGeneration: 0,
        action: 'case.adopt',
      })
      await writePackageRecord(packageRootOf(workspace, request.matterId), {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt: fixedCreatedAt,
        producer: producerRecordFor(started),
        body: {
          operationId: request.operationId,
          parentCommitIds: [],
          revisions: [],
          recordRefs: [],
          restrictionGeneration: 0,
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /已有提交记录/,
      })
    }
    {
      const { legacyRoot, workspace, deviceRoot } = await createFixture()
      const context = await mount(deviceRoot, [workspace])
      const service = context.patentCase
      const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
      const request = requestFor(service, candidate, legacyRoot, workspace)
      const started = await service.beginOperation({
        operationId: request.operationId,
        requestDigest: adoptionRequestDigest(request),
        matterId: request.matterId,
        projectId: null,
        baseRevisions: [],
        restrictionGeneration: 0,
        action: 'case.adopt',
      })
      await writePackageRecord(packageRootOf(workspace, request.matterId), {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt: fixedCreatedAt,
        producer: producerRecordFor(started),
        body: {
          operationId: service.createId('operation'),
          parentCommitIds: [],
          revisions: [],
          recordRefs: [],
          restrictionGeneration: 0,
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    }
  })

  it('refuses conflicting resource, revision, project, summary, and domain records before writing', async () => {
    {
      const { service, request, plan, producerRecord, packageRoot } = await bootstrapOnlyPackage()
      const planned = plan.files[0]
      if (planned === undefined) throw new Error('missing planned file')
      await writePackageRecord(packageRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt: fixedCreatedAt,
        producer: producerRecord,
        body: {
          resourceId: planned.resourceId,
          scope: 'shared',
          domainType: 'other.domain',
          operationId: plan.operationId,
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一资源编号的不同定义/,
      })
    }
    {
      const { service, request, plan, producerRecord, packageRoot } = await bootstrapOnlyPackage()
      await writePackageRecord(packageRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt: fixedCreatedAt,
        producer: producerRecord,
        body: {
          resourceId: brandString<ResourceId>(`resource_${'4'.repeat(32)}`),
          scope: 'shared',
          domainType: 'patent.adoption.file',
          operationId: plan.operationId,
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一接管操作的其他资源定义/,
      })
    }
    {
      const { service, request, plan, producerRecord, packageRoot } = await bootstrapOnlyPackage()
      const planned = plan.files[0]
      if (planned === undefined) throw new Error('missing planned file')
      await writePackageRecord(packageRoot, {
        schemaVersion: 1,
        kind: 'case.revision',
        createdAt: fixedCreatedAt,
        producer: producerRecord,
        body: {
          revisionId: planned.revisionId,
          resourceId: planned.resourceId,
          parentRevisionIds: [],
          snapshotDigest: planned.file.digest,
          mediaType: 'application/octet-stream',
          byteLength: planned.file.bytes,
          domainRecordIds: [],
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一资源版本编号的不同记录/,
      })
    }
    {
      const { legacyRoot, workspace, deviceRoot } = await createFixture()
      const context = await mount(deviceRoot, [workspace])
      const service = context.patentCase
      const candidate = caseAOf((await scanLegacyWorkspace(legacyRoot)).preview)
      const drafting = candidate.projectHints.find(hint => hint.kind === 'application-drafting')
      if (drafting === undefined) throw new Error('missing drafting hint')
      const request = requestFor(service, candidate, legacyRoot, workspace, [
        { previewId: drafting.previewId, kind: 'application-drafting' },
      ])
      const { started } = await writeStartingBootstrap(service, request, candidate)
      const plan = resolveConfirmedAdoptionPlan(await scanLegacyWorkspacesDetailed([legacyRoot]), request)
      const project = plan.projects[0]
      if (project === undefined) throw new Error('missing planned project')
      await writePackageRecord(packageRootOf(workspace, request.matterId), {
        schemaVersion: 1,
        kind: 'patent.adoption.project',
        createdAt: fixedCreatedAt,
        producer: producerRecordFor(started),
        body: {
          projectId: project.projectId,
          previewId: project.previewId,
          kind: 'reexamination-or-invalidation',
          operationId: plan.operationId,
        },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一项目编号的不同记录/,
      })
    }
    {
      const { service, request, plan, producerRecord, packageRoot } = await bootstrapOnlyPackage()
      const summary = buildSummaryRecord({ plan, createdAt: fixedCreatedAt, producer: producerRecord })
      await writePackageRecord(packageRoot, {
        ...summary,
        body: { ...summary.body, files: 0 },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一接管操作的不同汇总记录/,
      })
    }
    {
      const { service, request, plan, producerRecord, packageRoot } = await bootstrapOnlyPackage()
      await writePackageRecord(packageRoot, {
        schemaVersion: 1,
        kind: 'patent.adoption.legacy-clue',
        createdAt: fixedCreatedAt,
        producer: producerRecord,
        body: { operationId: plan.operationId, clueKind: 'matter-log' },
      })
      await expect(adoptLegacyCandidate(service, request)).rejects.toMatchObject({
        code: 'WORKSPACE_CONFLICT',
        message: /同一接管操作的其他记录/,
      })
    }
  })
})
