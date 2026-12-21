import { describe, expect, it } from 'vitest'
import type {
  CandidateId,
  CaseRecord,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  ProjectId,
  RecordProjection,
  ResourceHead,
  ResourceId,
  ResourceProjection,
  ProjectionIssue,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { evaluateRestrictions, validateRecord } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  ADOPTED_FILE_DOMAIN_TYPE,
  ManagedWritingSnapshot,
  WRITING_DOCUMENT_DOMAIN_TYPE,
} from '../src/case-model.ts'
import {
  listSnapshotsForResource,
  resolveSnapshotRecord,
  SNAPSHOT_RECORD_KIND,
  snapshotInfoFromState,
} from '../src/document-snapshots.ts'
import type { DocumentType } from '../src/types.ts'

const UTC = '2026-12-20T00:00:00.000Z'
const matterId = 'matter_00000000000000000000000000000000' as MatterId
const producer = {
  kind: 'service',
  id: 'patent-writing-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

function hex32(prefix: string): string {
  return (prefix + '0'.repeat(32)).slice(0, 32)
}

function digestOf(prefix: string): Digest {
  return `sha256:${(prefix + '0'.repeat(64)).slice(0, 64)}` as Digest
}

function projectIdOf(prefix: string): ProjectId {
  return `project_${hex32(prefix)}` as ProjectId
}

function resourceIdOf(prefix: string): ResourceId {
  return `resource_${hex32(prefix)}` as ResourceId
}

function revisionIdOf(prefix: string): RevisionId {
  return `revision_${hex32(prefix)}` as RevisionId
}

function operationIdOf(prefix: string): OperationId {
  return `operation_${hex32(prefix)}` as OperationId
}

function record(kind: string, body: unknown, options: { readonly requires?: readonly string[] } = {}): CaseRecord {
  return validateRecord({
    schemaVersion: 1,
    kind,
    createdAt: UTC,
    producer,
    ...(options.requires === undefined ? {} : { requires: [...options.requires] }),
    body,
  })
}

function valid(id: Digest, value: CaseRecord): RecordProjection {
  return { id, kind: value.kind, status: 'valid', record: value }
}

function unsupported(id: Digest, value: CaseRecord): RecordProjection {
  return {
    id,
    kind: value.kind,
    status: 'unsupported',
    record: value,
    code: 'FORMAT_UNSUPPORTED',
    message: 'future capability',
    missingCapabilities: ['future'],
  }
}

function invalid(id: Digest, kind: string): RecordProjection {
  return { id, kind, status: 'invalid', code: 'RECORD_INVALID', message: 'broken' }
}

function projection(input: Partial<PatentCaseProjection> & Pick<PatentCaseProjection, 'records'>): PatentCaseProjection {
  return {
    contents: [],
    commits: [],
    resources: [],
    candidates: [],
    decisions: [],
    decisionHeads: [],
    restrictions: [],
    restrictionGeneration: 0,
    securityIssues: [],
    ...input,
  }
}

interface DocParts {
  readonly resource: ResourceProjection
  readonly resourceId: ResourceId
  readonly projectId: ProjectId
  readonly metadataId: Digest
  readonly metadataRecord: CaseRecord
  readonly metadataState: RecordProjection
  readonly revisionId: RevisionId
  readonly revisionRecord: CaseRecord
  readonly revisionState: RecordProjection
}

function documentParts(prefix: string, options: {
  readonly relativePath?: string
  readonly documentType?: DocumentType
  readonly projectId?: ProjectId
  readonly metadataId?: Digest
  readonly metadataBody?: unknown
  readonly metadataState?: RecordProjection
  readonly revisionId?: RevisionId
  readonly revisionResourceId?: ResourceId
  readonly revisionDomainRecordIds?: readonly Digest[]
  readonly revisionStateId?: Digest
  readonly extraRecords?: readonly RecordProjection[]
  readonly heads?: readonly ResourceHead[]
  readonly requiresResolution?: boolean
  readonly scope?: 'project' | 'shared'
  readonly omitProjectId?: boolean
  readonly domainType?: string
} = {}): DocParts {
  const resourceId = resourceIdOf(prefix)
  const projectId = options.projectId ?? projectIdOf('1')
  const metadataId = options.metadataId ?? digestOf(`a${prefix}`)
  const revisionId = options.revisionId ?? revisionIdOf(prefix)
  const metadataBody = options.metadataBody ?? {
    resourceId,
    projectId,
    relativePath: options.relativePath ?? `${prefix}.md`,
    documentType: options.documentType ?? 'other',
    operationId: operationIdOf('1'),
  }
  const metadataRecord = record(WRITING_DOCUMENT_DOMAIN_TYPE, metadataBody)
  const metadataState = options.metadataState ?? valid(metadataId, metadataRecord)
  const revision = record('case.revision', {
    revisionId,
    resourceId: options.revisionResourceId ?? resourceId,
    parentRevisionIds: [],
    snapshotDigest: digestOf(`b${prefix}`),
    mediaType: 'text/markdown',
    byteLength: 1,
    domainRecordIds: [...(options.revisionDomainRecordIds ?? [metadataId])],
  })
  const revisionState = valid(options.revisionStateId ?? digestOf(`c${prefix}`), revision)
  const heads = options.heads ?? [{
    revisionId,
    snapshotDigest: digestOf(`b${prefix}`),
    status: 'available',
  }]
  const scope = options.scope ?? 'project'
  const resource: ResourceProjection = {
    resourceId,
    domainType: options.domainType ?? WRITING_DOCUMENT_DOMAIN_TYPE,
    scope,
    ...(scope === 'project' && options.omitProjectId !== true ? { projectId } : {}),
    heads,
    requiresResolution: options.requiresResolution ?? false,
  }
  return {
    resource,
    resourceId,
    projectId,
    metadataId,
    metadataRecord,
    metadataState,
    revisionId,
    revisionRecord: revision,
    revisionState,
  }
}

function docSnapshot(parts: DocParts, options: {
  readonly extraRecords?: readonly RecordProjection[]
  readonly resources?: readonly ResourceProjection[]
  readonly records?: readonly RecordProjection[]
} = {}): ManagedWritingSnapshot {
  return new ManagedWritingSnapshot(matterId, projection({
    records: options.records ?? [parts.metadataState, parts.revisionState, ...(options.extraRecords ?? [])],
    resources: options.resources ?? [parts.resource],
  }))
}

interface FileParts {
  readonly resource: ResourceProjection
  readonly resourceId: ResourceId
  readonly metadataId: Digest
  readonly metadataState: RecordProjection
  readonly revisionId: RevisionId
  readonly revisionState: RecordProjection
}

function fileParts(prefix: string, options: {
  readonly relativePath?: string
  readonly mediaType?: string
  readonly metadataBody?: unknown
  readonly metadataState?: RecordProjection
  readonly metadataId?: Digest
  readonly revisionId?: RevisionId
  readonly revisionResourceId?: ResourceId
  readonly revisionDomainRecordIds?: readonly Digest[]
  readonly heads?: readonly ResourceHead[]
  readonly requiresResolution?: boolean
  readonly domainType?: string
  readonly scope?: 'project' | 'shared'
  readonly projectId?: ProjectId
} = {}): FileParts {
  const resourceId = resourceIdOf(prefix)
  const revisionId = options.revisionId ?? revisionIdOf(prefix)
  const metadataId = options.metadataId ?? digestOf(`d${prefix}`)
  const metadataBody = options.metadataBody ?? {
    resourceId,
    revisionId,
    relativePath: options.relativePath ?? `${prefix}.pdf`,
    mediaType: options.mediaType ?? 'application/pdf',
    byteLength: 8,
  }
  const metadataRecord = record(ADOPTED_FILE_DOMAIN_TYPE, metadataBody)
  const metadataState = options.metadataState ?? valid(metadataId, metadataRecord)
  const revision = record('case.revision', {
    revisionId,
    resourceId: options.revisionResourceId ?? resourceId,
    parentRevisionIds: [],
    snapshotDigest: digestOf(`e${prefix}`),
    mediaType: options.mediaType ?? 'application/pdf',
    byteLength: 8,
    domainRecordIds: [...(options.revisionDomainRecordIds ?? [metadataId])],
  })
  const revisionState = valid(digestOf(`f${prefix}`), revision)
  const heads = options.heads ?? [{
    revisionId,
    snapshotDigest: digestOf(`e${prefix}`),
    status: 'available',
  }]
  const scope = options.scope ?? 'shared'
  const resource: ResourceProjection = {
    resourceId,
    domainType: options.domainType ?? ADOPTED_FILE_DOMAIN_TYPE,
    scope,
    ...(scope === 'project' && options.projectId !== undefined ? { projectId: options.projectId } : {}),
    heads,
    requiresResolution: options.requiresResolution ?? false,
  }
  return { resource, resourceId, metadataId, metadataState, revisionId, revisionState }
}

function caught(failure: () => unknown): unknown {
  try {
    failure()
  } catch (error) {
    return error
  }
  throw new Error('expected failure')
}

describe('ManagedWritingSnapshot documents', () => {
  it('resolves documents, sorts ties, and skips uncommitted resources', () => {
    const second = documentParts('2', { relativePath: 'same.md', documentType: 'claims' })
    const first = documentParts('1', { relativePath: 'same.md', documentType: 'spec' })
    const pending = documentParts('3', { relativePath: 'later.md', heads: [] })
    const snapshot = docSnapshot(first, {
      resources: [second.resource, first.resource, pending.resource],
      records: [
        first.metadataState,
        first.revisionState,
        second.metadataState,
        second.revisionState,
        pending.metadataState,
        pending.revisionState,
      ],
    })
    const documents = snapshot.documents()
    expect(documents.map(document => document.resourceId)).toEqual([first.resourceId, second.resourceId])
    expect(documents[0]).toMatchObject({
      matterId,
      projectId: first.projectId,
      relativePath: 'same.md',
      documentType: 'spec',
      currentRevision: first.revisionId,
      createdAt: UTC,
    })
    expect(snapshot.documentResource(first.resourceId)).toEqual(first.resource)
    expect(snapshot.documentResource(resourceIdOf('9'))).toBeUndefined()
    expect(snapshot.documentResource(second.resourceId)).toEqual(second.resource)
  })

  it('rejects missing revision records, duplicate revisions, and mismatched resources', () => {
    const missing = documentParts('1')
    const missingSnapshot = docSnapshot(missing, { records: [missing.metadataState] })
    expect(caught(() => missingSnapshot.resolveDocument(missing.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
    const duplicate = documentParts('2')
    const duplicateSnapshot = docSnapshot(duplicate, {
      records: [duplicate.metadataState, duplicate.revisionState, valid(digestOf('c9'), duplicate.revisionRecord)],
    })
    expect(caught(() => duplicateSnapshot.resolveDocument(duplicate.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
    const mismatched = documentParts('3', { revisionResourceId: resourceIdOf('9') })
    expect(caught(() => docSnapshot(mismatched).resolveDocument(mismatched.resource, null))).toMatchObject({
      code: 'writing/document-not-found',
    })
    const raw = documentParts('4')
    expect(caught(() => docSnapshot(raw).resolveDocument(raw.resource, revisionIdOf('9')))).toMatchObject({
      code: 'writing/document-unreadable',
    })
  })

  it('validates metadata record presence, uniqueness, support status, fields, and ownership', () => {
    const missing = documentParts('1', { revisionDomainRecordIds: [] })
    expect(caught(() => docSnapshot(missing).resolveDocument(missing.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })

    const unrelatedId = digestOf('e1')
    const unrelatedRecord = record('patent.other.record', { ok: true })
    const unrelated = documentParts('2', { revisionDomainRecordIds: [unrelatedId] })
    const unrelatedRecords = [unrelated.metadataState, unrelated.revisionState, valid(unrelatedId, unrelatedRecord)]
    expect(caught(() => docSnapshot(unrelated, { records: unrelatedRecords })
      .resolveDocument(unrelated.resource, null))).toMatchObject({ code: 'writing/document-unreadable' })

    const duplicate = documentParts('3', { revisionDomainRecordIds: [digestOf('a3'), digestOf('a8')] })
    const duplicateMeta = valid(digestOf('a8'), record(WRITING_DOCUMENT_DOMAIN_TYPE, {
      resourceId: duplicate.resourceId,
      projectId: duplicate.projectId,
      relativePath: 'other.md',
      documentType: 'other',
      operationId: operationIdOf('1'),
    }))
    expect(caught(() => docSnapshot(duplicate, { records: [duplicate.metadataState, duplicate.revisionState, duplicateMeta] })
      .resolveDocument(duplicate.resource, null))).toMatchObject({ code: 'writing/document-unreadable' })

    const invalidPart = documentParts('4')
    const invalidSnapshot = docSnapshot(invalidPart, {
      records: [invalid(invalidPart.metadataId, WRITING_DOCUMENT_DOMAIN_TYPE), invalidPart.revisionState],
    })
    expect(caught(() => invalidSnapshot.resolveDocument(invalidPart.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })

    const unsupportedPart = documentParts('5')
    const unsupportedSnapshot = docSnapshot(unsupportedPart, {
      records: [
        unsupported(unsupportedPart.metadataId, unsupportedPart.metadataRecord),
        unsupportedPart.revisionState,
      ],
    })
    expect(caught(() => unsupportedSnapshot.resolveDocument(unsupportedPart.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })

    const malformed = documentParts('6', { metadataBody: { resourceId: resourceIdOf('6') } })
    expect(caught(() => docSnapshot(malformed).resolveDocument(malformed.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })

    const wrongResource = documentParts('7', {
      metadataBody: {
        resourceId: resourceIdOf('9'),
        projectId: projectIdOf('1'),
        relativePath: '7.md',
        documentType: 'other',
        operationId: operationIdOf('1'),
      },
    })
    expect(caught(() => docSnapshot(wrongResource).resolveDocument(wrongResource.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })

    const wrongProject = documentParts('8', {
      metadataBody: {
        resourceId: resourceIdOf('8'),
        projectId: projectIdOf('9'),
        relativePath: '8.md',
        documentType: 'other',
        operationId: operationIdOf('1'),
      },
    })
    expect(caught(() => docSnapshot(wrongProject).resolveDocument(wrongProject.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
  })

  it('rejects wrong resource kinds, missing heads, conflicting heads, unavailable content, and shared scope', () => {
    const wrongDomain = documentParts('1', { domainType: 'patent.other' })
    expect(caught(() => docSnapshot(wrongDomain).resolveDocument(wrongDomain.resource, null))).toMatchObject({
      code: 'writing/document-not-found',
    })
    const shared = documentParts('2', { scope: 'shared', omitProjectId: true })
    expect(caught(() => docSnapshot(shared).resolveDocument(shared.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
    const noProject = documentParts('3', { omitProjectId: true })
    expect(caught(() => docSnapshot(noProject).resolveDocument(noProject.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
    const noHeads = documentParts('4', { heads: [] })
    expect(caught(() => docSnapshot(noHeads).resolveDocument(noHeads.resource, null))).toMatchObject({
      code: 'writing/document-not-found',
    })
    const conflict = documentParts('5', {
      heads: [
        { revisionId: revisionIdOf('5'), snapshotDigest: digestOf('b5'), status: 'available' },
        { revisionId: revisionIdOf('9'), snapshotDigest: digestOf('b9'), status: 'available' },
      ],
    })
    expect(caught(() => docSnapshot(conflict).resolveDocument(conflict.resource, null))).toMatchObject({
      code: 'writing/document-conflict',
    })
    const cleared = documentParts('6', {
      heads: [{ revisionId: revisionIdOf('6'), snapshotDigest: digestOf('b6'), status: 'cleared' }],
    })
    expect(caught(() => docSnapshot(cleared).resolveDocument(cleared.resource, null))).toMatchObject({
      code: 'writing/document-unreadable',
    })
    const ignored = documentParts('7', { domainType: 'patent.other', heads: [] })
    const empty = documentParts('8', { heads: [] })
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [ignored.metadataState, ignored.revisionState, empty.metadataState, empty.revisionState],
      resources: [ignored.resource, empty.resource],
    }))
    expect(snapshot.documents()).toEqual([])
  })

  it('detects unsupported writing resources while ignoring unsupported records of other kinds or domains', () => {
    const domainRecord = record('patent.other.record', { ok: true }, { requires: ['future'] })
    const otherResource = record('case.resource', {
      resourceId: resourceIdOf('1'),
      scope: 'shared',
      domainType: 'patent.other',
      operationId: operationIdOf('1'),
    }, { requires: ['future'] })
    const writingResource = record('case.resource', {
      resourceId: resourceIdOf('2'),
      scope: 'shared',
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      operationId: operationIdOf('2'),
    }, { requires: ['future'] })
    const withoutWriting = new ManagedWritingSnapshot(matterId, projection({
      records: [
        unsupported(digestOf('1'), domainRecord),
        unsupported(digestOf('2'), otherResource),
      ],
    }))
    expect(withoutWriting.hasUnsupportedDocumentResource()).toBe(false)
    expect(withoutWriting.documents()).toEqual([])
    const withWriting = new ManagedWritingSnapshot(matterId, projection({
      records: [unsupported(digestOf('3'), writingResource)],
    }))
    expect(withWriting.hasUnsupportedDocumentResource()).toBe(true)
    expect(caught(() => withWriting.documents())).toMatchObject({ code: 'writing/document-unreadable' })
  })

  it('collects project titles from valid project records with deterministic precedence', () => {
    const firstProject = projectIdOf('1')
    const titledProject = projectIdOf('2')
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [
        valid(digestOf('1'), record('patent.adoption.project', { title: 'missing id' })),
        valid(digestOf('2'), record('patent.adoption.project', { projectId: firstProject, kind: 'drafting' })),
        valid(digestOf('3'), record('patent.adoption.project', { projectId: titledProject, title: 'First' })),
        valid(digestOf('4'), record('patent.adoption.project', { projectId: titledProject, title: 'Second' })),
        invalid(digestOf('5'), 'patent.adoption.project'),
        valid(digestOf('6'), record('patent.other.record', { projectId: titledProject, title: 'Ignored' })),
      ],
    }))
    expect([...snapshot.projectTitles().entries()]).toEqual([[titledProject, 'First']])
    expect([...snapshot.projectIds()].sort()).toEqual([firstProject, titledProject].sort())
  })

  it('resolves documents by identity, collects known projects, and detects path conflicts', () => {
    const first = documentParts('1')
    const snapshot = docSnapshot(first)
    expect(snapshot.resolveDocumentById(first.resourceId, null)).toMatchObject({
      revisionId: first.revisionId,
      metadataRecordId: first.metadataId,
    })
    expect(caught(() => snapshot.resolveDocumentById(resourceIdOf('9'), null))).toMatchObject({
      code: 'writing/document-not-found',
    })

    const recordedProject = projectIdOf('2')
    const shared = fileParts('3')
    const withProjects = new ManagedWritingSnapshot(matterId, projection({
      records: [valid(digestOf('7'), record('patent.adoption.project', { projectId: recordedProject }))],
      resources: [first.resource, shared.resource],
    }))
    expect([...withProjects.knownProjectIds()].sort()).toEqual([first.projectId, recordedProject].sort())

    const projectA = projectIdOf('1')
    const projectB = projectIdOf('9')
    const excluded = resourceIdOf('a')
    const metadata = (resourceId: ResourceId, projectId: ProjectId, relativePath: string): CaseRecord =>
      record(WRITING_DOCUMENT_DOMAIN_TYPE, {
        resourceId,
        projectId,
        relativePath,
        documentType: 'other',
        operationId: operationIdOf('1'),
      })
    const records = [
      invalid(digestOf('1'), WRITING_DOCUMENT_DOMAIN_TYPE),
      valid(digestOf('2'), record('patent.other.record', { ok: true })),
      valid(digestOf('3'), record(WRITING_DOCUMENT_DOMAIN_TYPE, { bad: true })),
      valid(digestOf('4'), metadata(resourceIdOf('b'), projectB, 'a.md')),
      valid(digestOf('5'), metadata(resourceIdOf('b'), projectA, 'b.md')),
      valid(digestOf('6'), metadata(excluded, projectA, 'a.md')),
    ]
    const noConflict = new ManagedWritingSnapshot(matterId, projection({ records }))
    expect(noConflict.hasDocumentPathConflict(projectA, 'a.md', excluded)).toBe(false)
    const conflict = new ManagedWritingSnapshot(matterId, projection({
      records: [...records, valid(digestOf('7'), metadata(resourceIdOf('c'), projectA, 'a.md'))],
    }))
    expect(conflict.hasDocumentPathConflict(projectA, 'a.md', excluded)).toBe(true)
  })
})

describe('ManagedWritingSnapshot materials', () => {
  it('lists sorted materials, uses basenames, and skips non-adopted or pending resources', () => {
    const second = fileParts('2', { relativePath: 'dir/same.pdf', mediaType: 'application/octet-stream' })
    const first = fileParts('1', { relativePath: 'dir/same.pdf' })
    const bare = fileParts('3', { relativePath: 'bare.pdf' })
    const notPdf = fileParts('4', { relativePath: 'notes.txt', mediaType: 'text/plain' })
    const pending = fileParts('5', { heads: [] })
    const doc = documentParts('6')
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [
        first.metadataState, first.revisionState,
        second.metadataState, second.revisionState,
        bare.metadataState, bare.revisionState,
        notPdf.metadataState, notPdf.revisionState,
        pending.metadataState, pending.revisionState,
        doc.metadataState, doc.revisionState,
      ],
      resources: [second.resource, first.resource, bare.resource, notPdf.resource, pending.resource, doc.resource],
    }))
    const materials = snapshot.materials()
    expect(materials.map(material => material.resourceId)).toEqual([
      bare.resourceId, first.resourceId, second.resourceId,
    ])
    expect(materials[1]?.fileName).toBe('same.pdf')
    expect(materials[2]?.fileName).toBe('same.pdf')
    expect(materials[0]?.fileName).toBe('bare.pdf')
    expect(caught(() => snapshot.resolveMaterial(notPdf.resource, null))).toMatchObject({
      code: 'writing/material-not-found',
    })
    expect(caught(() => snapshot.resolveMaterial(doc.resource, null))).toMatchObject({
      code: 'writing/material-not-found',
    })
  })

  it('validates material revisions, metadata ownership, and unavailable content', () => {
    const wrongDomain = fileParts('1', { domainType: 'patent.other' })
    expect(caught(() => docSnapshot(documentParts('2')).resolveMaterial(wrongDomain.resource, null))).toMatchObject({
      code: 'writing/material-not-found',
    })
    const missingRevision = fileParts('3')
    const missingRevisionSnapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [missingRevision.metadataState],
      resources: [missingRevision.resource],
    }))
    expect(caught(() => missingRevisionSnapshot.resolveMaterial(missingRevision.resource, null))).toMatchObject({
      code: 'writing/material-unreadable',
    })
    const noHeads = fileParts('4', { heads: [] })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [noHeads.metadataState, noHeads.revisionState],
      resources: [noHeads.resource],
    })).resolveMaterial(noHeads.resource, null))).toMatchObject({ code: 'writing/material-not-found' })
    const conflict = fileParts('5', { requiresResolution: true })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [conflict.metadataState, conflict.revisionState],
      resources: [conflict.resource],
    })).resolveMaterial(conflict.resource, null))).toMatchObject({ code: 'writing/material-unreadable' })
    const cleared = fileParts('6', {
      heads: [{ revisionId: revisionIdOf('6'), snapshotDigest: digestOf('e6'), status: 'cleared' }],
    })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [cleared.metadataState, cleared.revisionState],
      resources: [cleared.resource],
    })).resolveMaterial(cleared.resource, null))).toMatchObject({ code: 'writing/material-unreadable' })
    const mismatched = fileParts('7', { revisionResourceId: resourceIdOf('9') })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [mismatched.metadataState, mismatched.revisionState],
      resources: [mismatched.resource],
    })).resolveMaterial(mismatched.resource, null))).toMatchObject({ code: 'writing/material-not-found' })
    const wrongOwner = fileParts('8', {
      metadataBody: {
        resourceId: resourceIdOf('9'),
        revisionId: revisionIdOf('8'),
        relativePath: '8.pdf',
        mediaType: 'application/pdf',
        byteLength: 8,
      },
    })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [wrongOwner.metadataState, wrongOwner.revisionState],
      resources: [wrongOwner.resource],
    })).resolveMaterial(wrongOwner.resource, null))).toMatchObject({ code: 'writing/material-unreadable' })
    const wrongRevision = fileParts('9', {
      metadataBody: {
        resourceId: resourceIdOf('9'),
        revisionId: revisionIdOf('1'),
        relativePath: '9.pdf',
        mediaType: 'application/pdf',
        byteLength: 8,
      },
    })
    expect(caught(() => new ManagedWritingSnapshot(matterId, projection({
      records: [wrongRevision.metadataState, wrongRevision.revisionState],
      resources: [wrongRevision.resource],
    })).resolveMaterial(wrongRevision.resource, null))).toMatchObject({ code: 'writing/material-unreadable' })
  })
})

describe('ManagedWritingSnapshot operation lookups', () => {
  it('finds document resources created by operations and ignores mismatched scopes or domains', () => {
    const op = operationIdOf('7')
    const shared = record('case.resource', {
      resourceId: resourceIdOf('1'),
      scope: 'shared',
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      operationId: op,
    })
    const otherDomain = record('case.resource', {
      resourceId: resourceIdOf('2'),
      scope: 'project',
      projectId: projectIdOf('1'),
      domainType: 'patent.other',
      operationId: op,
    })
    const matching = record('case.resource', {
      resourceId: resourceIdOf('3'),
      scope: 'project',
      projectId: projectIdOf('1'),
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      operationId: op,
    })
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [
        valid(digestOf('1'), shared),
        valid(digestOf('2'), otherDomain),
        invalid(digestOf('3'), 'case.resource'),
      ],
    }))
    expect(snapshot.documentResourceIdByOperation(op)).toBeUndefined()
    const found = new ManagedWritingSnapshot(matterId, projection({
      records: [valid(digestOf('1'), shared), valid(digestOf('2'), otherDomain), valid(digestOf('3'), matching)],
    }))
    expect(found.documentResourceIdByOperation(op)).toBe(resourceIdOf('3'))
  })

  it('finds one metadata record per operation and rejects duplicate records', () => {
    const op = operationIdOf('5')
    const resourceId = resourceIdOf('5')
    const match = record(WRITING_DOCUMENT_DOMAIN_TYPE, {
      resourceId,
      projectId: projectIdOf('1'),
      relativePath: 'five.md',
      documentType: 'other',
      operationId: op,
    })
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [
        valid(digestOf('1'), record(WRITING_DOCUMENT_DOMAIN_TYPE, { bad: true })),
        valid(digestOf('2'), record(WRITING_DOCUMENT_DOMAIN_TYPE, {
          resourceId,
          projectId: projectIdOf('1'),
          relativePath: 'other.md',
          documentType: 'other',
          operationId: operationIdOf('6'),
        })),
        valid(digestOf('3'), record(WRITING_DOCUMENT_DOMAIN_TYPE, {
          resourceId: resourceIdOf('6'),
          projectId: projectIdOf('1'),
          relativePath: 'other.md',
          documentType: 'other',
          operationId: op,
        })),
        invalid(digestOf('4'), WRITING_DOCUMENT_DOMAIN_TYPE),
        valid(digestOf('5'), match),
      ],
    }))
    expect(snapshot.documentMetadataByOperation(op, resourceId)).toEqual({
      recordId: digestOf('5'),
      createdAt: UTC,
    })
    expect(snapshot.documentMetadataByOperation(op, resourceIdOf('9'))).toBeUndefined()
    const duplicate = new ManagedWritingSnapshot(matterId, projection({
      records: [valid(digestOf('5'), match), valid(digestOf('6'), match)],
    }))
    expect(caught(() => duplicate.documentMetadataByOperation(op, resourceId))).toMatchObject({
      code: 'writing/document-unreadable',
    })
  })

  it('identifies existing candidates by operation', () => {
    const op = operationIdOf('4')
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [],
      candidates: [{
        recordId: digestOf('1'),
        candidateId: 'candidate_00000000000000000000000000000001' as CandidateId,
        operationId: op,
        requestDigest: digestOf('2'),
        availability: 'ready',
        acceptance: 'undecided',
        issues: [],
      }],
    }))
    expect(snapshot.hasCandidateForOperation(op)).toBe(true)
    expect(snapshot.hasCandidateForOperation(operationIdOf('8'))).toBe(false)
  })
})


describe('ManagedWritingSnapshot candidate adoption and commit heads', () => {
  const candidateId = 'candidate_00000000000000000000000000000001' as CandidateId

  function candidateRecord(options: {
    readonly resourceId?: ResourceId
    readonly targets?: readonly { readonly resourceId: ResourceId; readonly baseRevisionId: RevisionId | null }[]
    readonly artifactDigests?: readonly Digest[]
    readonly domainRecordIds?: readonly Digest[]
  } = {}) {
    return record('case.candidate', {
      candidateId,
      operationId: operationIdOf('7'),
      targets: options.targets ?? [{ resourceId: options.resourceId ?? resourceIdOf('1'), baseRevisionId: null }],
      artifactDigests: options.artifactDigests ?? [digestOf('d')],
      domainRecordIds: options.domainRecordIds ?? [digestOf('a1')],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: digestOf('e'),
    })
  }

  function candidateProjection(options: {
    readonly recordId?: Digest
    readonly availability?: 'ready' | 'stale' | 'waiting' | 'blocked' | 'invalid' | 'unsupported'
    readonly acceptance?: 'undecided' | 'accepted' | 'rejected' | 'conflict'
    readonly issues?: readonly ProjectionIssue[]
  } = {}) {
    return {
      recordId: options.recordId ?? digestOf('f'),
      candidateId,
      operationId: operationIdOf('7'),
      requestDigest: digestOf('e'),
      availability: options.availability ?? 'ready',
      acceptance: options.acceptance ?? 'undecided',
      issues: options.issues ?? [],
    } as const
  }

  function snapshotWith(parts: DocParts, options: {
    readonly candidateRecord?: CaseRecord
    readonly recordState?: RecordProjection
    readonly candidates?: ReturnType<typeof candidateProjection>[]
    readonly omitCandidateRecord?: boolean
    readonly resources?: readonly ResourceProjection[]
  } = {}): ManagedWritingSnapshot {
    const candidate = options.candidateRecord ?? candidateRecord()
    const records: RecordProjection[] = [parts.metadataState]
    if (options.omitCandidateRecord !== true) {
      records.push(options.recordState ?? valid(digestOf('f'), candidate))
    }
    return new ManagedWritingSnapshot(matterId, projection({
      records,
      resources: options.resources ?? [parts.resource],
      candidates: options.candidates ?? [candidateProjection()],
    }))
  }

  it('resolves a ready candidate record and forwards adoption availability and acceptance checks', () => {
    const parts = documentParts('1')
    const snapshot = snapshotWith(parts)
    expect(snapshot.resolveCandidateRecord(candidateId)).toEqual({
      recordId: digestOf('f'),
      candidateId,
      target: { resourceId: parts.resourceId, baseRevisionId: null },
      contentDigest: digestOf('d'),
      metadataRecordId: parts.metadataId,
      metadata: {
        resourceId: parts.resourceId,
        projectId: parts.projectId,
        relativePath: '1.md',
        documentType: 'other',
        operationId: operationIdOf('1'),
      },
      createdAt: UTC,
    })
    expect(snapshot.resolveCandidateForAdoption(candidateId)).toEqual(snapshot.resolveCandidateRecord(candidateId))
    expect(caught(() => snapshot.resolveCandidateRecord(
      'candidate_ffffffffffffffffffffffffffffffff' as CandidateId,
    ))).toMatchObject({ code: 'writing/document-not-found' })
    expect(caught(() => snapshotWith(parts, { candidates: [] }).resolveCandidateForAdoption(candidateId)))
      .toMatchObject({ code: 'writing/document-not-found' })
    expect(caught(() => snapshotWith(parts, { candidates: [candidateProjection({ availability: 'stale' })] })
      .resolveCandidateForAdoption(candidateId))).toMatchObject({ code: 'writing/revision-stale' })
    const staleWithReason = caught(() => snapshotWith(parts, {
      candidates: [candidateProjection({
        availability: 'stale',
        issues: [{ code: 'REVISION_STALE', message: '候选基于旧的内容限制代次', ref: 'candidate' }],
      })],
    }).resolveCandidateForAdoption(candidateId))
    expect(staleWithReason).toMatchObject({ code: 'writing/revision-stale' })
    expect((staleWithReason as Error).message).toContain('旧的内容限制代次')
    expect(caught(() => snapshotWith(parts, { candidates: [candidateProjection({ availability: 'waiting' })] })
      .resolveCandidateForAdoption(candidateId))).toMatchObject({ code: 'writing/content-waiting' })
    const blocked = caught(() => snapshotWith(parts, {
      candidates: [candidateProjection({
        availability: 'blocked',
        issues: [{ code: 'CONTENT_WAITING', message: 'waiting', ref: 'candidate' }],
      })],
    }).resolveCandidateForAdoption(candidateId))
    expect(blocked).toMatchObject({ code: 'writing/document-conflict' })
    expect((blocked as Error).message).toContain('CONTENT_WAITING')
    expect(caught(() => snapshotWith(parts, { candidates: [candidateProjection({ acceptance: 'rejected' })] })
      .resolveCandidateForAdoption(candidateId))).toMatchObject({ code: 'writing/document-conflict' })
    expect(caught(() => snapshotWith(parts, { candidates: [candidateProjection({ acceptance: 'conflict' })] })
      .resolveCandidateForAdoption(candidateId))).toMatchObject({ code: 'writing/document-conflict' })
  })

  it('rejects structurally invalid candidates and mismatched metadata', () => {
    const parts = documentParts('1')
    expect(caught(() => snapshotWith(parts, { omitCandidateRecord: true }).resolveCandidateRecord(candidateId)))
      .toMatchObject({ code: 'writing/document-unreadable' })
    expect(caught(() => snapshotWith(parts, {
      recordState: invalid(digestOf('f'), 'case.candidate'),
    }).resolveCandidateRecord(candidateId))).toMatchObject({ code: 'writing/document-unreadable' })
    expect(caught(() => snapshotWith(parts, {
      candidateRecord: candidateRecord({
        targets: [
          { resourceId: parts.resourceId, baseRevisionId: null },
          { resourceId: resourceIdOf('9'), baseRevisionId: null },
        ],
      }),
    }).resolveCandidateRecord(candidateId))).toMatchObject({ code: 'writing/document-unreadable' })
    expect(caught(() => snapshotWith(parts, {
      candidateRecord: candidateRecord({ artifactDigests: [] }),
    }).resolveCandidateRecord(candidateId))).toMatchObject({ code: 'writing/document-unreadable' })
    expect(caught(() => snapshotWith(parts, {
      candidateRecord: candidateRecord({ resourceId: resourceIdOf('9') }),
      resources: [],
    }).resolveCandidateRecord(candidateId))).toMatchObject({ code: 'writing/document-not-found' })
    const shared = documentParts('1', { scope: 'shared' })
    expect(caught(() => snapshotWith(shared).resolveCandidateRecord(candidateId)))
      .toMatchObject({ code: 'writing/document-unreadable' })
    const wrongProject = documentParts('1', {
      metadataBody: {
        resourceId: parts.resourceId,
        projectId: projectIdOf('2'),
        relativePath: '1.md',
        documentType: 'other',
        operationId: operationIdOf('1'),
      },
    })
    expect(caught(() => snapshotWith(wrongProject).resolveCandidateRecord(candidateId)))
      .toMatchObject({ code: 'writing/document-unreadable' })
    const wrongResource = documentParts('1', {
      metadataBody: {
        resourceId: resourceIdOf('9'),
        projectId: parts.projectId,
        relativePath: '1.md',
        documentType: 'other',
        operationId: operationIdOf('1'),
      },
    })
    expect(caught(() => snapshotWith(wrongResource).resolveCandidateRecord(candidateId)))
      .toMatchObject({ code: 'writing/document-unreadable' })
  })

  it('selects ready commit heads while excluding a partially written operation commit', () => {
    const rootA = digestOf('1')
    const childB = digestOf('2')
    const ownCommit = digestOf('3')
    const waitingCommit = digestOf('4')
    const rootC = digestOf('5')
    const commit = (operationId: OperationId, parents: readonly Digest[]) => record('case.commit', {
      operationId,
      parentCommitIds: parents,
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [
        valid(rootA, commit(operationIdOf('1'), [])),
        valid(childB, commit(operationIdOf('2'), [rootA])),
        valid(ownCommit, commit(operationIdOf('3'), [rootA])),
        valid(waitingCommit, commit(operationIdOf('4'), [rootA])),
        valid(rootC, commit(operationIdOf('5'), [])),
        { id: digestOf('6'), kind: 'case.candidate', status: 'invalid', code: 'RECORD_INVALID', message: 'broken' },
      ],
      commits: [
        { recordId: rootA, status: 'ready', issues: [] },
        { recordId: childB, status: 'ready', issues: [] },
        { recordId: ownCommit, status: 'ready', issues: [] },
        { recordId: waitingCommit, status: 'waiting', issues: [] },
        { recordId: rootC, status: 'ready', issues: [] },
      ],
    }))
    expect(snapshot.commitHeadsExcluding(operationIdOf('3'))).toEqual([childB, rootC])
  })
})


describe('Managed writing snapshots module', () => {
  function snapshotCommit(operationId: OperationId, recordRefs: readonly Digest[]): CaseRecord {
    return record('case.commit', {
      operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs,
      restrictionGeneration: 0,
    })
  }

  it('rejects invalid snapshot states and bodies', () => {
    const parts = documentParts('1')
    const invalidState: RecordProjection = {
      id: digestOf('1'),
      kind: SNAPSHOT_RECORD_KIND,
      status: 'invalid',
      code: 'RECORD_INVALID',
      message: 'broken',
    }
    expect(caught(() => snapshotInfoFromState(invalidState))).toMatchObject({ code: 'writing/document-unreadable' })
    const wrongKind = valid(digestOf('2'), record(WRITING_DOCUMENT_DOMAIN_TYPE, { bad: true }))
    expect(caught(() => snapshotInfoFromState(wrongKind))).toMatchObject({ code: 'writing/document-unreadable' })
    const badBody = valid(digestOf('3'), record(SNAPSHOT_RECORD_KIND, { bad: true }))
    expect(caught(() => snapshotInfoFromState(badBody))).toMatchObject({ code: 'writing/document-unreadable' })
    const commitId = digestOf('a')
    const snap = new ManagedWritingSnapshot(matterId, projection({
      resources: [parts.resource],
      records: [
        badBody,
        valid(commitId, snapshotCommit(operationIdOf('1'), [digestOf('3')])),
      ],
      commits: [{ recordId: commitId, status: 'ready', issues: [] }],
    }))
    expect(caught(() => listSnapshotsForResource(snap, resourceIdOf('9')))).toMatchObject({ code: 'writing/document-not-found' })
    expect(caught(() => resolveSnapshotRecord(snap, digestOf('9')))).toMatchObject({ code: 'writing/document-not-found' })
    expect(caught(() => resolveSnapshotRecord(snap, digestOf('3')))).toMatchObject({ code: 'writing/document-unreadable' })
    const missingResourceId = digestOf('7')
    const missingResource = new ManagedWritingSnapshot(matterId, projection({
      resources: [parts.resource],
      records: [
        valid(missingResourceId, record(SNAPSHOT_RECORD_KIND, {
          snapshotId: 'snapshot_00000000000000000000000000000007',
          name: '缺失资源',
          resourceId: resourceIdOf('9'),
          projectId: parts.projectId,
          revisionId: parts.revisionId,
          contentDigest: digestOf('b1'),
          byteLength: 1,
          mediaType: 'text/markdown',
          relativePath: '1.md',
          operationId: operationIdOf('1'),
        })),
        valid(commitId, snapshotCommit(operationIdOf('1'), [missingResourceId])),
      ],
      commits: [{ recordId: commitId, status: 'ready', issues: [] }],
    }))
    expect(caught(() => resolveSnapshotRecord(missingResource, missingResourceId)))
      .toMatchObject({ code: 'writing/document-not-found' })
  })

  it('sorts committed snapshots by creation time, name, then record identity and rejects orphans or mismatched metadata', () => {
    const parts = documentParts('1')
    const capturedDigest = digestOf('b1')
    const snapshotBody = (snapshotId: string, name: string, overrides: Record<string, unknown> = {}) => ({
      snapshotId,
      name,
      resourceId: parts.resourceId,
      projectId: parts.projectId,
      revisionId: parts.revisionId,
      contentDigest: capturedDigest,
      byteLength: 1,
      mediaType: 'text/markdown',
      relativePath: '1.md',
      operationId: operationIdOf('1'),
      ...overrides,
    })
    const readyCommitId = digestOf('a')
    const waitingCommitId = digestOf('b')
    const orphanId = digestOf('5')
    const records = [
      parts.metadataState,
      parts.revisionState,
      valid(digestOf('1'), record(SNAPSHOT_RECORD_KIND, snapshotBody('snapshot_00000000000000000000000000000001', 'b'))),
      valid(digestOf('2'), record(SNAPSHOT_RECORD_KIND, snapshotBody('snapshot_00000000000000000000000000000002', 'a'))),
      valid(digestOf('3'), record(SNAPSHOT_RECORD_KIND, snapshotBody('snapshot_00000000000000000000000000000003', 'a'))),
      valid(digestOf('4'), record(SNAPSHOT_RECORD_KIND, snapshotBody(
        'snapshot_00000000000000000000000000000004',
        'z',
        { resourceId: resourceIdOf('2') },
      ))),
      valid(orphanId, record(SNAPSHOT_RECORD_KIND, snapshotBody(
        'snapshot_00000000000000000000000000000005',
        'orphan',
      ))),
      valid(readyCommitId, snapshotCommit(operationIdOf('8'), [digestOf('1'), digestOf('2'), digestOf('3'), digestOf('4')])),
      valid(waitingCommitId, snapshotCommit(operationIdOf('9'), [orphanId])),
    ]
    const snap = new ManagedWritingSnapshot(matterId, projection({
      resources: [parts.resource],
      records,
      commits: [
        { recordId: readyCommitId, status: 'ready', issues: [] },
        { recordId: waitingCommitId, status: 'waiting', issues: [] },
      ],
    }))
    expect(listSnapshotsForResource(snap, parts.resourceId).map(info => info.recordId))
      .toEqual([digestOf('2'), digestOf('3'), digestOf('1')])
    expect(listSnapshotsForResource(snap, parts.resourceId).map(info => info.recordId)).not.toContain(orphanId)
    expect(resolveSnapshotRecord(snap, digestOf('1'))).toMatchObject({ name: 'b', projectId: parts.projectId })
    expect(caught(() => resolveSnapshotRecord(snap, orphanId))).toMatchObject({ code: 'writing/document-not-found' })
    const mismatched = new ManagedWritingSnapshot(matterId, projection({
      resources: [parts.resource],
      records: [
        parts.metadataState,
        parts.revisionState,
        valid(digestOf('6'), record(SNAPSHOT_RECORD_KIND, snapshotBody(
          'snapshot_00000000000000000000000000000006',
          'mismatch',
          { contentDigest: digestOf('f') },
        ))),
        valid(readyCommitId, snapshotCommit(operationIdOf('8'), [digestOf('6')])),
      ],
      commits: [{ recordId: readyCommitId, status: 'ready', issues: [] }],
    }))
    expect(caught(() => resolveSnapshotRecord(mismatched, digestOf('6'))))
      .toMatchObject({ code: 'writing/document-unreadable' })
  })
})

describe('ManagedWritingSnapshot restrictions', () => {
  it('allows permitted actions and rejects denied or unevaluable actions', () => {
    const snapshot = new ManagedWritingSnapshot(matterId, projection({
      records: [],
      restrictions: [{
        recordId: digestOf('1'),
        restrictionId: 'restriction_1',
        generation: 1,
        mode: 'restrict',
        status: 'valid',
        active: true,
        effectiveRules: [
          { ruleId: 'deny-save', effect: 'deny', action: 'writing.document.save' },
          {
            ruleId: 'scoped-adopt',
            effect: 'deny',
            action: 'writing.document.adopt',
            selectors: { purposes: ['review'] },
          },
        ],
        issues: [],
      }],
    }))
    const caseService = { evaluateRestrictions }
    expect(() => { snapshot.assertRestrictionAllowed(caseService, { action: 'writing.document.read' }) }).not.toThrow()
    const denied = caught(() => { snapshot.assertRestrictionAllowed(caseService, { action: 'writing.document.save' }) })
    expect(denied).toMatchObject({ code: 'POLICY_DENIED' })
    expect((denied as Error).message).toContain('deny-save')
    const blocked = caught(() => { snapshot.assertRestrictionAllowed(caseService, { action: 'writing.document.adopt' }) })
    expect(blocked).toMatchObject({ code: 'POLICY_DENIED' })
    expect((blocked as Error).message).toContain('purposes')
  })
})
