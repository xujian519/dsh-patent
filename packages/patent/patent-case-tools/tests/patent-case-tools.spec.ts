import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  type PeerScope,
  type Principal,
  type RemoteInvocation,
} from '@deepseek-ai/dsh-typert-protocol'
import PatentCase, {
  type CaseHostWriter,
  type CandidateId,
  type Digest,
  type MatterId,
  type OperationContext,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  canonicalDigest,
  contentDigest,
  PatentCaseProtocolError,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { artifactRef, type ArtifactName } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  ARTIFACT_RECORD_KIND,
  createCaseToolScope,
  type CaseToolProducer,
  type CaseToolScope,
} from '../src/index.ts'
import { mapObjectReadError } from '../src/managed-artifacts.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const GUEST: Principal = { kind: 'test-guest', guest: 'g1' }

function invocationAs(principal: Principal): RemoteInvocation {
  const peer = { principal } as PeerScope
  return { peer } as RemoteInvocation
}

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) {
    try {
      await chmod(root, 0o700)
    } catch (_chmodFailed) {
      // Only directories made read-only need restoration.
    }
    await rm(root, { recursive: true, force: true })
  }
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-tools-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-tools-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot }
}

async function service(deviceRoot: string, workspace: string) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  return context
}

const producer: CaseToolProducer = {
  id: 'patent-case-tools-test',
  version: '0.3.0',
  actorName: '测试用户',
}

const producerRecord = {
  kind: 'service',
  id: 'patent-case-tools-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

const matterA = 'matter_11111111111111111111111111111111' as MatterId
const matterB = 'matter_22222222222222222222222222222222' as MatterId
const resourceA = 'resource_11111111111111111111111111111111' as ResourceId
const resourceB = 'resource_22222222222222222222222222222222' as ResourceId

let operationSequence = 0
function operation(
  matter: MatterId,
  action = 'case.write',
  baseRevisions: OperationContext['baseRevisions'] = [],
  restrictionGeneration = 0,
) {
  operationSequence += 1
  return {
    operationId: `operation_${operationSequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}` as Digest,
    matterId: matter,
    projectId: null,
    baseRevisions,
    restrictionGeneration,
    action,
  }
}

function protocolErrorCode(reason: unknown): string | undefined {
  if (typeof reason !== 'object' || reason === null || !('code' in reason)) return undefined
  return typeof reason.code === 'string' ? reason.code : undefined
}

function record(kind: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: '2026-12-20T00:00:00.000Z',
    producer: producerRecord,
    body,
    ...extra,
  }
}

async function createCase(
  context: Context,
  workspace: string,
  matter: MatterId,
  resource: ResourceId,
): Promise<{ host: CaseHostWriter; resourceId: ResourceId }> {
  const host = createCaseHostWriter(context.patentCase)
  const create = await context.patentCase.beginOperation(operation(matter, 'case.create'))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId: matter,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const resourceOp = await context.patentCase.beginOperation(operation(matter, 'case.resource'))
  await host.putCaseRecord(resourceOp.context, workspace, record('case.resource', {
    resourceId: resource,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: resourceOp.context.operationId,
  }))
  return { host, resourceId: resource }
}

async function addRestriction(
  context: Context,
  workspace: string,
  matter: MatterId,
  generation: number,
): Promise<void> {
  const host = createCaseHostWriter(context.patentCase)
  const opened = await context.patentCase.beginOperation(operation(matter, 'case.restriction'))
  await host.putCaseRecord(opened.context, workspace, record('case.restriction', {
    restrictionId: `restriction_${String(generation).repeat(32)}`,
    generation,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules: [{ ruleId: 'test-later', effect: 'deny', action: 'test.later' }],
    operationId: opened.context.operationId,
  }))
}

function artifactWrite(name: ArtifactName, text: string, createdAt = '2026-12-20T00:00:00.000Z') {
  return {
    name,
    text,
    stageId: 'draft_claims',
    manifestId: 'patent_disclosure_v1',
    runId: 'run-1',
    createdAt,
  }
}

async function addCommittedRevision(
  context: Context,
  workspace: string,
  matter: MatterId,
  resource: ResourceId,
) {
  const host = createCaseHostWriter(context.patentCase)
  operationSequence += 1
  const revisionId = `revision_${operationSequence.toString(16).padStart(32, '0')}` as RevisionId
  const bytes = encoder.encode(`committed-${operationSequence}`)
  const snapshotDigest = contentDigest(bytes)
  const started = await context.patentCase.beginOperation(
    operation(matter, 'case.commit', [{ resourceId: resource, revisionId: null }]),
  )
  const revision = record('case.revision', {
    revisionId,
    resourceId: resource,
    parentRevisionIds: [],
    snapshotDigest,
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  })
  await host.putCaseRecord(started.context, workspace, revision)
  await host.putCaseObject(started.context, workspace, bytes)
  await host.publishCaseCommit(started.context, workspace, record('case.commit', {
    operationId: started.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId: resource, revisionId }],
    recordRefs: [canonicalDigest(revision)],
    restrictionGeneration: 0,
  }))
  return { revisionId, snapshotDigest, bytes }
}

async function addResource(
  context: Context,
  workspace: string,
  matter: MatterId,
  resource: ResourceId,
): Promise<void> {
  const host = createCaseHostWriter(context.patentCase)
  const opened = await context.patentCase.beginOperation(operation(matter, 'case.resource'))
  await host.putCaseRecord(opened.context, workspace, record('case.resource', {
    resourceId: resource,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: opened.context.operationId,
  }))
}

async function putValidationRecord(
  context: Context,
  workspace: string,
  matter: MatterId,
  body: Record<string, unknown>,
): Promise<Digest> {
  const host = createCaseHostWriter(context.patentCase)
  const opened = await context.patentCase.beginOperation(operation(matter, 'case.validation'))
  const written = await host.putCaseRecord(opened.context, workspace, record('case.validation', {
    capability: 'patent.filing.review',
    implementationVersion: '1.0.0',
    ruleVersion: 'rules-1',
    inputRefs: [],
    outputDigests: [],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
    ...body,
  }))
  return written.digest
}

async function makeScope(
  context: Context,
  workspace: string,
  matter: MatterId,
  resource: ResourceId,
  extra: { capabilities?: readonly string[] } = {},
): Promise<CaseToolScope> {
  return createCaseToolScope(context.patentCase, {
    operation: operation(matter, 'case.write', [{ resourceId: resource, revisionId: null }]),
    workspaceRoot: workspace,
    producer,
    ...extra,
  })
}

describe('managed patent-case tool scope', () => {
  it('writes scoped artifacts without the legacy index and registers one candidate', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const scope = await makeScope(context, workspace, matterA, resourceA)

    const meta = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权利要求 1'))
    expect(meta).toEqual({
      name: 'claims_draft',
      ref: artifactRef('claims_draft', '权利要求 1'),
      digest: artifactRef('claims_draft', '权利要求 1').split('@')[1],
      bytes: encoder.encode('权利要求 1').byteLength,
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'run-1',
      createdAt: '2026-12-20T00:00:00.000Z',
    })
    await expect(scope.artifacts.getArtifact(meta.ref)).resolves.toEqual({ text: '权利要求 1', meta })
    expect(scope.artifactRefs).toEqual([meta.ref])
    await expect(stat(join(workspace, 'artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })

    const evidence = await scope.artifacts.putContentAddressed('figure_review', '{"version":1}')
    expect(evidence.digest).toMatch(/^[0-9a-f]{64}$/)
    await expect(scope.artifacts.getArtifact(evidence.ref)).resolves.toEqual({ text: '{"version":1}' })
    expect((await scope.artifacts.listArtifacts()).map(item => item.ref)).toEqual([meta.ref])

    const rawWrite = await scope.putObject('scope-object')
    expect(rawWrite).toEqual({
      digest: contentDigest(encoder.encode('scope-object')),
      byteLength: encoder.encode('scope-object').byteLength,
    })
    expect(Uint8Array.from((await scope.readObject(rawWrite.digest)).bytes)).toEqual(encoder.encode('scope-object'))
    const binaryWrite = await scope.putObject(encoder.encode('binary-object'))
    expect(Uint8Array.from((await scope.readObject(binaryWrite.digest)).bytes)).toEqual(encoder.encode('binary-object'))

    const artifactDigest = contentDigest(encoder.encode('权利要求 1'))
    const ownObject = await scope.readObject(artifactDigest)
    expect(ownObject).toMatchObject({ matterId: matterA, digest: artifactDigest, byteLength: encoder.encode('权利要求 1').byteLength })
    expect(Uint8Array.from(ownObject.bytes)).toEqual(encoder.encode('权利要求 1'))
    await expect(scope.readObject(contentDigest(encoder.encode('missing-object'))))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const registration = await scope.registerCandidate({
      inputRefs: ['claims.md', 'claims.md'],
      artifactDigests: [contentDigest(encoder.encode('额外证据'))],
    })
    expect(registration.status).toBe('recorded')
    expect(registration.candidateId).toMatch(/^candidate_[0-9a-f]{32}$/)
    expect(registration.candidateRecordId).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(registration.artifactRefs).toEqual([meta.ref, evidence.ref])
    await expect(context.patentCase.readOperationResult(scope.context)).resolves.toEqual({
      kind: 'candidate',
      recordId: registration.candidateRecordId,
    })
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const candidate = projection.records.find(item => item.id === registration.candidateRecordId)
    expect(candidate?.status).toBe('valid')
    if (candidate?.status !== 'valid' || candidate.record.kind !== 'case.candidate') {
      throw new Error('candidate record missing')
    }
    expect(candidate.record.body).toMatchObject({
      operationId: scope.context.operationId,
      targets: [{ resourceId: resourceA, baseRevisionId: null }],
      inputRefs: ['claims.md'],
      restrictionGeneration: 0,
      requestDigest: scope.context.requestDigest,
    })
    expect(candidate.record.body.domainRecordIds).toHaveLength(2)
    expect(candidate.record.body.artifactDigests).toHaveLength(3)
    await expect(scope.registerCandidate()).resolves.toMatchObject({
      status: 'replayed',
      candidateId: registration.candidateId,
      candidateRecordId: registration.candidateRecordId,
    })
    await expect(scope.artifacts.putArtifact(artifactWrite('spec_draft', '说明书')))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('records professional validations bound to base revisions, restriction generation, and candidate outputs', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const { revisionId, snapshotDigest, bytes } = await addCommittedRevision(context, workspace, matterA, resourceA)
    const op = operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }])
    const scope = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    const revision = await scope.readRevision(resourceA, revisionId)
    expect(revision).toMatchObject({
      matterId: matterA,
      resourceId: resourceA,
      revisionId,
      snapshotDigest,
      mediaType: 'text/plain',
      byteLength: bytes.byteLength,
    })
    expect(Uint8Array.from(revision.bytes)).toEqual(bytes)
    const undeclared = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })
    await expect(undeclared.readRevision(resourceA, revisionId)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const artifact = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    const artifactDigest = contentDigest(encoder.encode('权项'))
    const first = await scope.putValidation({
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['claims.md'],
      outputDigests: [artifactDigest],
      outcome: 'passed',
      conditions: [],
      integration: {
        mode: 'independent',
        revisionRefs: [{ resourceId: resourceA, revisionId, snapshotDigest }],
      },
    })
    expect(first.validationId).toMatch(/^validation_[0-9a-f]{32}$/)
    expect(first.restrictionGeneration).toBe(0)
    expect(first.recordId).toMatch(/^sha256:[0-9a-f]{64}$/)
    const explicit = await scope.putValidation({
      validationId: 'validation_11111111111111111111111111111111',
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['claims.md'],
      outputDigests: [artifactDigest],
      outcome: 'not_assessed',
      conditions: ['awaiting review'],
    })
    expect(explicit.validationId).toBe('validation_11111111111111111111111111111111')
    const registration = await scope.registerCandidate({
      inputRefs: ['claims.md'],
      requiredValidations: [{
        capability: 'patent.filing.review',
        implementationVersion: '1.0.0',
        ruleVersion: 'rules-1',
      }],
    })
    expect(registration.status).toBe('recorded')
    const validations = await scope.readValidations()
    expect(validations).toHaveLength(2)
    expect(validations.find(item => item.recordId === first.recordId)?.body)
      .toMatchObject({ validationId: first.validationId, outcome: 'passed' })
    await expect(scope.putValidation({
      capability: 'late',
      implementationVersion: '1',
      ruleVersion: '1',
      inputRefs: [],
      outputDigests: [],
      outcome: 'passed',
      conditions: [],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const candidate = projection.records.find(item => item.id === registration.candidateRecordId)
    if (candidate?.status !== 'valid' || candidate.record.kind !== 'case.candidate') {
      throw new Error('candidate missing')
    }
    expect(candidate.record.body.domainRecordIds).toHaveLength(3)
    expect(candidate.record.body.artifactDigests).toEqual([artifactDigest])
    const validation = projection.records.find(item => item.id === first.recordId)
    expect(validation?.status).toBe('valid')
    if (validation?.status !== 'valid' || validation.record.kind !== 'case.validation') {
      throw new Error('validation missing')
    }
    expect(validation.record.body).toMatchObject({
      validationId: first.validationId,
      capability: 'patent.filing.review',
      restrictionGeneration: 0,
      integration: {
        mode: 'independent',
        revisionRefs: [{ resourceId: resourceA, revisionId, snapshotDigest }],
      },
    })
    expect(artifact.ref).toContain('claims_draft@')

    const outside = await context.patentCase.beginOperation(operation(matterA, 'case.validation'))
    await createCaseHostWriter(context.patentCase).putCaseRecord(outside.context, workspace, record('case.validation', {
      validationId: 'validation_22222222222222222222222222222222',
      capability: 'unrelated.check',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: [],
      outputDigests: [],
      outcome: 'passed',
      conditions: [],
      restrictionGeneration: 0,
    }))

    const gateValidations = await scope.readGateValidations()
    expect(gateValidations).toHaveLength(3)
    expect(gateValidations.some(item => item.body.capability === 'unrelated.check')).toBe(true)
    const replay = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    const repeated = await replay.putValidation({
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['claims.md'],
      outputDigests: [artifactDigest],
      outcome: 'passed',
      conditions: [],
      integration: {
        mode: 'independent',
        revisionRefs: [{ resourceId: resourceA, revisionId, snapshotDigest }],
      },
    })
    expect(repeated.recordId).toBe(first.recordId)
    await expect(replay.putValidation({
      validationId: 'validation_11111111111111111111111111111111',
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['claims.md'],
      outputDigests: [artifactDigest],
      outcome: 'failed',
      conditions: ['awaiting review'],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(replay.registerCandidate({
      inputRefs: ['claims.md'],
      requiredValidations: [{
        capability: 'patent.filing.review',
        implementationVersion: '1.0.0',
        ruleVersion: 'rules-1',
      }],
    })).resolves.toMatchObject({ status: 'replayed', candidateId: registration.candidateId })
  })

  it('rejects validation bindings, candidate outputs, and unmet validation requirements before registration', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const { revisionId, snapshotDigest } = await addCommittedRevision(context, workspace, matterA, resourceA)
    const op = operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }])
    const scope = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    const base = {
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['claims.md'],
      outputDigests: [] as Digest[],
      outcome: 'passed' as const,
      conditions: [] as string[],
    }
    await expect(scope.putValidation({
      ...base,
      integration: {
        mode: 'independent',
        revisionRefs: [{ resourceId: resourceB, revisionId, snapshotDigest }],
      },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(scope.putValidation({
      ...base,
      integration: {
        mode: 'independent',
        revisionRefs: [{
          resourceId: resourceA,
          revisionId,
          snapshotDigest: `sha256:${'0'.repeat(64)}` as Digest,
        }],
      },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const artifact = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    const artifactDigest = contentDigest(encoder.encode('权项'))
    expect(artifact.ref).toContain('claims_draft@')
    const orphan = await scope.putValidation({
      ...base,
      outputDigests: [contentDigest(encoder.encode('not-a-candidate-output'))],
    })
    expect(orphan.validationId).toMatch(/^validation_/)
    await expect(scope.registerCandidate()).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(scope.readValidations()).resolves.toEqual([])

    const missingScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }]),
      workspaceRoot: workspace,
      producer,
    })
    const requirement = {
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
    }
    await expect(missingScope.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await missingScope.putValidation({ ...base, outcome: 'failed' })
    await expect(missingScope.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    const conditionalScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }]),
      workspaceRoot: workspace,
      producer,
    })
    await conditionalScope.putValidation({ ...base, conditions: ['needs signature'] })
    await expect(conditionalScope.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    expect(projection.records.some(item => item.status === 'valid' && item.record.kind === 'case.candidate')).toBe(false)

    const valid = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }]),
      workspaceRoot: workspace,
      producer,
    })
    await valid.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    await valid.putValidation({ ...base, outputDigests: [artifactDigest] })
    await expect(valid.registerCandidate({
      requiredValidations: [{ ...requirement, ruleVersion: 'rules-2' }],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(valid.registerCandidate({
      requiredValidations: [{ ...requirement, implementationVersion: '2.0.0' }],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(valid.registerCandidate({
      requiredValidations: [{ ...requirement, capability: 'other' }],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await valid.registerCandidate({ requiredValidations: [requirement] })

    const replayRequirement = await createCaseToolScope(context.patentCase, {
      context: (await createCaseToolScope(context.patentCase, {
        operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }]),
        workspaceRoot: workspace,
        producer,
      })).context,
      workspaceRoot: workspace,
      producer,
    })
    await expect(replayRequirement.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('rejects candidate validations not bound to the current generation, outputs, or revisions', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const { revisionId, snapshotDigest } = await addCommittedRevision(context, workspace, matterA, resourceA)
    const requirement = {
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
    }
    const oldGenerationId = await putValidationRecord(context, workspace, matterA, {
      validationId: 'validation_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      restrictionGeneration: 0,
    })
    await addRestriction(context, workspace, matterA, 1)
    const oldGenerationScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }], 1),
      workspaceRoot: workspace,
      producer,
    })
    await oldGenerationScope.registerCandidate({ domainRecordIds: [oldGenerationId] })
    await expect(oldGenerationScope.registerCandidate({
      domainRecordIds: [oldGenerationId],
      requiredValidations: [requirement],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const unownedOutputId = await putValidationRecord(context, workspace, matterA, {
      validationId: 'validation_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      outputDigests: [contentDigest(encoder.encode('not-candidate-output'))],
      restrictionGeneration: 1,
    })
    const unownedOutputScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }], 1),
      workspaceRoot: workspace,
      producer,
    })
    await unownedOutputScope.registerCandidate({ domainRecordIds: [unownedOutputId] })
    await expect(unownedOutputScope.registerCandidate({
      domainRecordIds: [unownedOutputId],
      requiredValidations: [requirement],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const wrongSnapshotId = await putValidationRecord(context, workspace, matterA, {
      validationId: 'validation_cccccccccccccccccccccccccccccccc',
      restrictionGeneration: 1,
      integration: {
        mode: 'independent',
        revisionRefs: [{
          resourceId: resourceA,
          revisionId,
          snapshotDigest: `sha256:${'f'.repeat(64)}` as Digest,
        }],
      },
    })
    const wrongSnapshotScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }], 1),
      workspaceRoot: workspace,
      producer,
    })
    await wrongSnapshotScope.registerCandidate({ domainRecordIds: [wrongSnapshotId] })
    await expect(wrongSnapshotScope.registerCandidate({
      domainRecordIds: [wrongSnapshotId],
      requiredValidations: [requirement],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const correctId = await putValidationRecord(context, workspace, matterA, {
      validationId: 'validation_dddddddddddddddddddddddddddddddd',
      restrictionGeneration: 1,
      integration: {
        mode: 'independent',
        revisionRefs: [{ resourceId: resourceA, revisionId, snapshotDigest }],
      },
    })
    const correctScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }], 1),
      workspaceRoot: workspace,
      producer,
    })
    await correctScope.registerCandidate({ domainRecordIds: [correctId] })
    await expect(correctScope.registerCandidate({
      domainRecordIds: [correctId],
      requiredValidations: [requirement],
    })).resolves.toMatchObject({ status: 'replayed' })
  })

  it('binds required validations to every existing target revision and candidate outputs', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const resourceC = 'resource_33333333333333333333333333333333' as ResourceId
    await addResource(context, workspace, matterA, resourceB)
    await addResource(context, workspace, matterA, resourceC)
    const first = await addCommittedRevision(context, workspace, matterA, resourceA)
    const second = await addCommittedRevision(context, workspace, matterA, resourceB)
    const baseRevisions = [
      { resourceId: resourceA, revisionId: first.revisionId },
      { resourceId: resourceB, revisionId: second.revisionId },
    ]
    const requirement = {
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
    }
    const validationBase = {
      capability: requirement.capability,
      implementationVersion: requirement.implementationVersion,
      ruleVersion: requirement.ruleVersion,
      inputRefs: [],
      outputDigests: [] as Digest[],
      outcome: 'passed' as const,
      conditions: [] as string[],
    }
    const scope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', baseRevisions),
      workspaceRoot: workspace,
      producer,
    })
    const artifact = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    const artifactDigest = contentDigest(encoder.encode('权项'))
    expect(artifact.ref).toContain('claims_draft@')
    await scope.putValidation({ ...validationBase, outputDigests: [artifactDigest] })
    await expect(scope.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await scope.putValidation({
      ...validationBase,
      outputDigests: [artifactDigest],
      integration: {
        mode: 'independent',
        revisionRefs: [{
          resourceId: resourceA,
          revisionId: first.revisionId,
          snapshotDigest: first.snapshotDigest,
        }],
      },
    })
    await expect(scope.registerCandidate({ requiredValidations: [requirement] }))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await scope.putValidation({
      ...validationBase,
      outputDigests: [artifactDigest],
      integration: {
        mode: 'joint',
        revisionRefs: [
          { resourceId: resourceA, revisionId: first.revisionId, snapshotDigest: first.snapshotDigest },
          { resourceId: resourceB, revisionId: second.revisionId, snapshotDigest: second.snapshotDigest },
        ],
      },
    })
    await expect(scope.registerCandidate({ requiredValidations: [requirement] }))
      .resolves.toMatchObject({ status: 'recorded' })

    const subsetScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', baseRevisions),
      workspaceRoot: workspace,
      producer,
    })
    await subsetScope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    await subsetScope.putValidation({
      ...validationBase,
      outputDigests: [artifactDigest],
      integration: {
        mode: 'joint',
        revisionRefs: [
          { resourceId: resourceA, revisionId: first.revisionId, snapshotDigest: first.snapshotDigest },
          { resourceId: resourceB, revisionId: second.revisionId, snapshotDigest: second.snapshotDigest },
        ],
      },
    })
    await expect(subsetScope.registerCandidate({
      targets: [{ resourceId: resourceA, baseRevisionId: first.revisionId }],
      requiredValidations: [requirement],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const injectedNewResourceId = await putValidationRecord(context, workspace, matterA, {
      validationId: 'validation_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      integration: {
        mode: 'independent',
        revisionRefs: [{
          resourceId: resourceA,
          revisionId: first.revisionId,
          snapshotDigest: first.snapshotDigest,
        }],
      },
    })
    const newResourceScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceC, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })
    await newResourceScope.registerCandidate({ domainRecordIds: [injectedNewResourceId] })
    await expect(newResourceScope.registerCandidate({
      domainRecordIds: [injectedNewResourceId],
      requiredValidations: [requirement],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const plainNewResourceScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceC, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })
    await plainNewResourceScope.putValidation(validationBase)
    await expect(plainNewResourceScope.registerCandidate({ requiredValidations: [requirement] }))
      .resolves.toMatchObject({ status: 'recorded' })
  })

  it('serializes conflicting validation ids across concurrent scopes', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const { revisionId } = await addCommittedRevision(context, workspace, matterA, resourceA)
    const baseRevisions = [{ resourceId: resourceA, revisionId }]
    const firstScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', baseRevisions),
      workspaceRoot: workspace,
      producer,
    })
    const secondScope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', baseRevisions),
      workspaceRoot: workspace,
      producer,
    })
    const validation = {
      validationId: 'validation_99999999999999999999999999999999',
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: [],
      outputDigests: [],
      conditions: [],
    } as const
    const results = await Promise.allSettled([
      firstScope.putValidation({ ...validation, outcome: 'passed' }),
      secondScope.putValidation({ ...validation, outcome: 'failed' }),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter(result => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(['RECORD_INVALID', 'CONCURRENT_WRITE']).toContain(protocolErrorCode(rejected[0]?.reason))
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const recorded = projection.records.filter(item => item.status === 'valid'
      && item.record.kind === 'case.validation'
      && item.record.body.validationId === validation.validationId)
    expect(recorded).toHaveLength(1)
  })

  it('fails validation writes when the restriction generation changes', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const { revisionId } = await addCommittedRevision(context, workspace, matterA, resourceA)
    const scope = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA, 'filing.review', [{ resourceId: resourceA, revisionId }]),
      workspaceRoot: workspace,
      producer,
    })
    await addRestriction(context, workspace, matterA, 1)
    await expect(scope.putValidation({
      capability: 'patent.filing.review',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: [],
      outputDigests: [],
      outcome: 'passed',
      conditions: [],
    })).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.readRevision(resourceA, revisionId)).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.readValidations()).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.readGateValidations()).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
  })

  it('isolates concurrent scopes for different matters and never reads another case', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    await createCase(context, workspace, matterB, resourceB)
    const scopeA = await makeScope(context, workspace, matterA, resourceA)
    const scopeB = await makeScope(context, workspace, matterB, resourceB)
    const [metaA, metaB] = await Promise.all([
      scopeA.artifacts.putArtifact(artifactWrite('claims_draft', '案件 A 权项')),
      scopeB.artifacts.putArtifact(artifactWrite('claims_draft', '案件 B 权项')),
    ])
    expect(metaA.ref).not.toBe(metaB.ref)
    expect((await scopeA.artifacts.getArtifact(metaA.ref)).text).toBe('案件 A 权项')
    expect((await scopeB.artifacts.getArtifact(metaB.ref)).text).toBe('案件 B 权项')
    await expect(scopeA.artifacts.getArtifact(metaB.ref)).rejects.toMatchObject({ code: 'missing-artifact' })
    expect((await scopeA.artifacts.listArtifacts()).map(item => item.ref)).toEqual([metaA.ref])
    const [candidateA, candidateB] = await Promise.all([
      scopeA.registerCandidate(),
      scopeB.registerCandidate(),
    ])
    expect(candidateA.candidateRecordId).not.toBe(candidateB.candidateRecordId)
  })

  it('validates workspace, producer, and trusted context before any write', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    await expect(createCaseToolScope(context.patentCase, {
      operation: operation(matterA),
      workspaceRoot: '  ',
      producer,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    for (const invalidProducer of [
      { ...producer, id: '' },
      { ...producer, version: '' },
      { ...producer, actorName: '' },
    ]) {
      await expect(createCaseToolScope(context.patentCase, {
        operation: operation(matterA),
        workspaceRoot: workspace,
        producer: invalidProducer,
      })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    }
    const original = await makeScope(context, workspace, matterA, resourceA)
    const badKind = { ...original.context, kind: 'bad' as OperationContext['kind'] }
    await expect(createCaseToolScope(context.patentCase, {
      context: badKind,
      workspaceRoot: workspace,
      producer,
    })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    const cloned: OperationContext = { ...original.context }
    await expect(createCaseToolScope(context.patentCase, {
      context: cloned,
      workspaceRoot: workspace,
      producer,
    })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(createCaseToolScope(context.patentCase, {
      context: original.context,
      workspaceRoot: workspace,
      producer,
      capabilities: ['future.cap'],
    })).resolves.toMatchObject({ matterId: matterA })
  })

  it('handles artifact validation, idempotency, evidence upgrade, and conflict errors', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const scope = await makeScope(context, workspace, matterA, resourceA)
    await expect(scope.artifacts.putArtifact({ ...artifactWrite('claims_draft', '权项'), name: 'nope' as ArtifactName }))
      .rejects.toMatchObject({ code: 'invalid-name' })
    await expect(scope.artifacts.putArtifact(artifactWrite('claims_draft', '  ')))
      .rejects.toMatchObject({ code: 'empty-artifact' })
    await expect(scope.artifacts.putContentAddressed('nope' as ArtifactName, '正文'))
      .rejects.toMatchObject({ code: 'invalid-name' })
    await expect(scope.artifacts.putContentAddressed('claims_draft', '  '))
      .rejects.toMatchObject({ code: 'empty-artifact' })

    const first = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项', '2026-12-20T00:00:00.000Z'))
    expect(await scope.artifacts.putContentAddressed('claims_draft', '权项')).toEqual({
      ref: first.ref,
      digest: first.digest,
    })
    const again = await scope.artifacts.putArtifact({
      ...artifactWrite('claims_draft', '权项', '2026-12-21T00:00:00.000Z'),
      stageId: 'another-stage',
    })
    expect(again).toEqual(first)

    const evidence = await scope.artifacts.putContentAddressed('spec_draft', '说明书')
    expect(await scope.artifacts.putContentAddressed('spec_draft', '说明书')).toEqual(evidence)
    const upgraded = await scope.artifacts.putArtifact(artifactWrite('spec_draft', '说明书', '2026-12-20T00:01:00.000Z'))
    expect(upgraded.ref).toBe(evidence.ref)
    await expect(scope.artifacts.getArtifact(evidence.ref)).resolves.toMatchObject({ text: '说明书', meta: upgraded })
    expect((await scope.artifacts.listArtifacts()).map(item => item.ref).sort()).toEqual([first.ref, upgraded.ref].sort())

    const recovered = await scope.artifacts.putArtifact({
      ...artifactWrite('search_summary', '检索', '2026-12-20T00:02:00.000Z'),
      recoveredFromRun: 'source-run',
    })
    expect(recovered.recoveredFromRun).toBe('source-run')

    const missingRef = 'spec_draft@abcdef123456'
    await expect(scope.artifacts.getArtifact(missingRef)).rejects.toMatchObject({ code: 'missing-artifact' })
    const unknownMeta = { ...recovered, ref: 'search_summary@000000000000', digest: '000000000000' }
    await expect(scope.artifacts.getArtifact(unknownMeta.ref)).rejects.toMatchObject({ code: 'missing-artifact' })

    const conflictText = '冲突内容'
    const conflictRef = artifactRef('claims_draft', conflictText)
    const otherBytes = encoder.encode('不同内容')
    const otherDigest = contentDigest(otherBytes)
    const write = await context.patentCase.beginOperation(operation(matterA, 'case.conflict'))
    const conflictHost = createCaseHostWriter(context.patentCase)
    await conflictHost.putCaseObject(write.context, workspace, otherBytes)
    await conflictHost.putCaseRecord(write.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'claims_draft',
      ref: conflictRef,
      digest: conflictRef.split('@')[1],
      contentDigest: otherDigest,
      bytes: otherBytes.byteLength,
      mediaType: 'text/markdown',
      operationId: write.context.operationId,
      createdAt: '2026-12-20T00:03:00.000Z',
    }))
    const conflictScope = await makeScope(context, workspace, matterA, resourceA)
    await expect(conflictScope.artifacts.putArtifact(artifactWrite('claims_draft', conflictText)))
      .rejects.toMatchObject({ code: 'digest-mismatch' })
    await expect(conflictScope.artifacts.putContentAddressed('claims_draft', conflictText))
      .rejects.toMatchObject({ code: 'digest-mismatch' })
    await expect(conflictScope.artifacts.getArtifact(conflictRef)).rejects.toMatchObject({ code: 'digest-mismatch' })
  })

  it('keeps content reuse for general evidence while operation-owned evidence remains isolated', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const first = await makeScope(context, workspace, matterA, resourceA)
    const second = await makeScope(context, workspace, matterA, resourceA)
    const left = await first.artifacts.putContentAddressed('drawing_artifact', '{"same":true}')
    const right = await second.artifacts.putContentAddressed('drawing_artifact', '{"same":true}')
    expect(right).toEqual(left)
    await first.registerCandidate()
    await second.registerCandidate()
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const records = projection.records.filter(state => state.status === 'valid'
      && state.record.kind === ARTIFACT_RECORD_KIND
      && state.record.body['ref'] === left.ref)
    expect(records).toHaveLength(1)
    const third = await makeScope(context, workspace, matterA, resourceA)
    const fourth = await makeScope(context, workspace, matterA, resourceA)
    const ownedLeft = await third.putOperationEvidence('drawing_artifact', '{"owned":true}')
    const ownedRight = await fourth.putOperationEvidence('drawing_artifact', '{"owned":true}')
    expect(ownedRight).toEqual(ownedLeft)
    const afterOwned = await context.patentCase.readCaseProjection(workspace, matterA)
    const ownedRecords = afterOwned.records.filter(state => state.status === 'valid'
      && state.record.kind === ARTIFACT_RECORD_KIND
      && state.record.body['ref'] === ownedLeft.ref)
    expect(ownedRecords).toHaveLength(2)
    expect(new Set(ownedRecords.map(state => state.status === 'valid'
      && state.record.kind === ARTIFACT_RECORD_KIND ? state.record.body['operationId'] : undefined)).size).toBe(2)
  })

  it('rejects missing base targets and supports explicit candidate options', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const noBase = await createCaseToolScope(context.patentCase, {
      operation: operation(matterA),
      workspaceRoot: workspace,
      producer,
    })
    await expect(noBase.registerCandidate()).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const scope = await makeScope(context, workspace, matterA, resourceA)
    await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    await scope.artifacts.putArtifact(artifactWrite('spec_draft', '权项', '2026-12-20T00:00:00.000Z'))
    const explicitId = 'candidate_11111111111111111111111111111111' as CandidateId
    const registration = await scope.registerCandidate({
      candidateId: explicitId,
      targets: [{ resourceId: resourceA, baseRevisionId: null }],
      inputRefs: ['a', 'a'],
    })
    expect(registration.candidateId).toBe(explicitId)
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const candidate = projection.records.find(item => item.id === registration.candidateRecordId)
    if (candidate?.status !== 'valid' || candidate.record.kind !== 'case.candidate') {
      throw new Error('candidate missing')
    }
    expect(candidate.record.body.artifactDigests).toHaveLength(1)
    expect(candidate.record.body.inputRefs).toEqual(['a'])
  })

  it('fails closed on every managed read or write when the restriction generation changes', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const scope = await makeScope(context, workspace, matterA, resourceA)
    const stored = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '旧限制代次下写入'))
    await addRestriction(context, workspace, matterA, 1)

    await expect(scope.artifacts.putArtifact(artifactWrite('spec_draft', '晚到写入')))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.artifacts.putContentAddressed('figure_review', '晚到凭证'))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.artifacts.getArtifact(stored.ref)).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.artifacts.listArtifacts()).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.putObject('晚到对象')).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.readObject(stored.digest as Digest)).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(scope.registerCandidate()).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
  })

  it('replays an existing candidate and rejects conflicting candidate reuse', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const op = operation(matterA, 'case.write', [{ resourceId: resourceA, revisionId: null }])
    const first = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    await first.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    const explicitId = 'candidate_22222222222222222222222222222222' as CandidateId
    const recorded = await first.registerCandidate({ candidateId: explicitId, inputRefs: ['claims.md'] })
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const recordedCandidate = projection.records.find(item => item.id === recorded.candidateRecordId)
    if (recordedCandidate?.status !== 'valid' || recordedCandidate.record.kind !== 'case.candidate') {
      throw new Error('candidate missing')
    }
    const replay = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    await expect(replay.registerCandidate()).resolves.toEqual({
      status: 'replayed',
      candidateId: explicitId,
      candidateRecordId: recorded.candidateRecordId,
      artifactRefs: [],
    })
    await expect(replay.registerCandidate({ candidateId: 'candidate_33333333333333333333333333333333' as CandidateId }))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const replaySame = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    const same = await replaySame.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    await expect(replaySame.registerCandidate({
      targets: [{ resourceId: resourceA, baseRevisionId: null }],
      artifactDigests: recordedCandidate.record.body.artifactDigests,
      domainRecordIds: recordedCandidate.record.body.domainRecordIds,
      inputRefs: ['claims.md'],
    })).resolves.toEqual({
      status: 'replayed',
      candidateId: explicitId,
      candidateRecordId: recorded.candidateRecordId,
      artifactRefs: [same.ref],
    })
    await expect(replaySame.artifacts.putArtifact(artifactWrite('spec_draft', '说明书')))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const changed = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    await changed.artifacts.putArtifact(artifactWrite('spec_draft', '不同正文'))
    await expect(changed.registerCandidate()).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const badOptions = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    await expect(badOptions.registerCandidate({
      targets: [{ resourceId: resourceB, baseRevisionId: null }],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(badOptions.registerCandidate({
      artifactDigests: [contentDigest(encoder.encode('unexpected'))],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(badOptions.registerCandidate({
      domainRecordIds: [canonicalDigest({ unexpected: true })],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(badOptions.registerCandidate({
      inputRefs: ['unexpected-input'],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('recovers an unrecorded candidate by operation id without publishing a duplicate', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const { host } = await createCase(context, workspace, matterA, resourceA)
    const op = operation(matterA, 'case.write', [{ resourceId: resourceA, revisionId: null }])
    const started = await context.patentCase.beginOperation(op)
    const candidateId = 'candidate_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as CandidateId
    const existing = await host.putCaseRecord(started.context, workspace, {
      ...record('case.candidate', {
        candidateId,
        operationId: started.context.operationId,
        targets: [{ resourceId: resourceA, baseRevisionId: null }],
        artifactDigests: [],
        domainRecordIds: [],
        inputRefs: [],
        restrictionGeneration: 0,
        requestDigest: started.context.requestDigest,
      }),
      producer: { ...producerRecord, ...started.context.principal },
    })

    const recovered = await createCaseToolScope(context.patentCase, {
      operation: op,
      workspaceRoot: workspace,
      producer,
    })
    await expect(recovered.registerCandidate()).resolves.toEqual({
      status: 'recorded',
      candidateId,
      candidateRecordId: existing.digest,
      artifactRefs: [],
    })
    await expect(recovered.registerCandidate()).resolves.toMatchObject({
      status: 'replayed',
      candidateId,
      candidateRecordId: existing.digest,
    })
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    expect(projection.records.filter(item => item.status === 'valid'
      && item.record.kind === 'case.candidate'
      && item.record.body.operationId === started.context.operationId)).toHaveLength(1)
    await expect(context.patentCase.readOperationResult(started.context)).resolves.toEqual({
      kind: 'candidate',
      recordId: existing.digest,
    })
  })

  it('serializes candidate registration for one operation across concurrent scopes', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const op = operation(matterA, 'case.write', [{ resourceId: resourceA, revisionId: null }])
    const first = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
    const second = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })

    const results = await Promise.allSettled([
      first.registerCandidate(),
      second.registerCandidate(),
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'CONCURRENT_WRITE' })
      }
    }
    const projection = await context.patentCase.readCaseProjection(workspace, matterA)
    const candidates = projection.records.filter(item => item.status === 'valid'
      && item.record.kind === 'case.candidate'
      && item.record.body.operationId === op.operationId)
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0]
    if (candidate?.status !== 'valid' || candidate.record.kind !== 'case.candidate') {
      throw new Error('candidate missing')
    }
    expect(candidate.record.body.candidateId).toBeDefined()
    const rejected = results.findIndex(result => result.status === 'rejected')
    if (rejected !== -1) {
      const retry = await createCaseToolScope(context.patentCase, { operation: op, workspaceRoot: workspace, producer })
      await expect(retry.registerCandidate()).resolves.toMatchObject({
        status: 'replayed',
        candidateId: candidate.record.body.candidateId,
        candidateRecordId: candidate.id,
      })
    }
  })

  it('maps missing, waiting, corrupt, cleared, and foreign object states', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    const scope = await makeScope(context, workspace, matterA, resourceA)
    const host = createCaseHostWriter(context.patentCase)

    const missingObjectText = 'missing-object'
    const missingObjectRef = artifactRef('figure_review', missingObjectText)
    const missingObjectDigest = contentDigest(encoder.encode(missingObjectText))
    const missingObjectOp = await context.patentCase.beginOperation(operation(matterA, 'case.missing'))
    await host.putCaseRecord(missingObjectOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'figure_review',
      ref: missingObjectRef,
      digest: missingObjectRef.split('@')[1],
      contentDigest: missingObjectDigest,
      bytes: encoder.encode(missingObjectText).byteLength,
      mediaType: 'application/json',
      operationId: missingObjectOp.context.operationId,
      createdAt: '2026-12-20T00:00:00.000Z',
    }))
    await expect(scope.artifacts.getArtifact(missingObjectRef)).rejects.toMatchObject({ code: 'missing-artifact' })

    const evidenceText = 'receipt'
    const evidence = await scope.artifacts.putContentAddressed('figure_review', evidenceText)
    const fullHex = evidence.digest
    const evidencePath = join(workspace, '_patent-case', 'packages', matterA, 'objects', 'sha256', fullHex.slice(0, 2), fullHex.slice(2))
    await chmod(evidencePath, 0o644)
    await writeFile(evidencePath, 'tampered')
    await expect(scope.artifacts.getArtifact(evidence.ref)).rejects.toMatchObject({ code: 'digest-mismatch' })

    const clearText = 'cleared'
    const clearRef = artifactRef('figure_review', clearText)
    const clearDigest = contentDigest(encoder.encode(clearText))
    const clearOp = await context.patentCase.beginOperation(operation(matterA, 'case.clearing'))
    await host.putCaseObject(clearOp.context, workspace, encoder.encode(clearText))
    await host.putCaseRecord(clearOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'figure_review',
      ref: clearRef,
      digest: clearRef.split('@')[1],
      contentDigest: clearDigest,
      bytes: encoder.encode(clearText).byteLength,
      mediaType: 'application/json',
      operationId: clearOp.context.operationId,
      createdAt: '2026-12-20T00:00:00.000Z',
    }))
    const clearRecord = await context.patentCase.beginOperation(operation(matterA, 'case.clearing'))
    await host.putCaseRecord(clearRecord.context, workspace, record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: clearRecord.context.operationId,
      objectDigests: [clearDigest],
      reason: 'test',
      effectiveAt: '2026-12-20T00:10:00.000Z',
      authorizedBy: 'test',
    }))
    await expect(scope.artifacts.getArtifact(clearRef)).rejects.toMatchObject({ code: 'missing-artifact' })

    const waitingText = 'waiting'
    const waitingRef = artifactRef('figure_review', waitingText)
    const waitingDigest = contentDigest(encoder.encode(waitingText))
    const waitingOp = await context.patentCase.beginOperation(operation(matterA, 'case.waiting'))
    await host.putCaseRecord(waitingOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'figure_review',
      ref: waitingRef,
      digest: waitingRef.split('@')[1],
      contentDigest: waitingDigest,
      bytes: encoder.encode(waitingText).byteLength,
      mediaType: 'application/json',
      operationId: waitingOp.context.operationId,
      createdAt: '2026-12-20T00:00:00.000Z',
    }))
    const revisionOp = await context.patentCase.beginOperation(operation(matterA, 'case.revision'))
    await host.putCaseRecord(revisionOp.context, workspace, record('case.revision', {
      revisionId: 'revision_11111111111111111111111111111111',
      resourceId: resourceA,
      parentRevisionIds: [],
      snapshotDigest: waitingDigest,
      mediaType: 'application/json',
      byteLength: encoder.encode(waitingText).byteLength,
      domainRecordIds: [],
    }))
    await expect(scope.artifacts.getArtifact(waitingRef)).rejects.toMatchObject({ code: 'missing-artifact' })

    const wrongObjectText = 'wrong-object'
    const wrongBytes = encoder.encode(wrongObjectText)
    const wrongDigest = contentDigest(wrongBytes)
    await host.putCaseObject(revisionOp.context, workspace, wrongBytes)
    const wrongArtifactText = 'claimed-artifact'
    const wrongRef = artifactRef('figure_review', wrongArtifactText)
    const wrongOp = await context.patentCase.beginOperation(operation(matterA, 'case.wrong'))
    await host.putCaseRecord(wrongOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'figure_review',
      ref: wrongRef,
      digest: wrongRef.split('@')[1],
      contentDigest: wrongDigest,
      bytes: wrongBytes.byteLength,
      mediaType: 'application/json',
      operationId: wrongOp.context.operationId,
      createdAt: '2026-12-20T00:00:00.000Z',
    }))
    await expect(scope.artifacts.getArtifact(wrongRef)).rejects.toMatchObject({ code: 'digest-mismatch' })

    const twoEntryText = 'two-entries'
    const twoEntryRef = artifactRef('claims_draft', twoEntryText)
    const twoEntryBytes = encoder.encode(twoEntryText)
    for (const contentDigestValue of [
      contentDigest(twoEntryBytes),
      contentDigest(encoder.encode('another-content')),
    ]) {
      const entryOp = await context.patentCase.beginOperation(operation(matterA, 'case.two-entry'))
      await host.putCaseRecord(entryOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
        registration: 'evidence',
        artifactName: 'claims_draft',
        ref: twoEntryRef,
        digest: twoEntryRef.split('@')[1],
        contentDigest: contentDigestValue,
        bytes: twoEntryBytes.byteLength,
        mediaType: 'text/markdown',
        operationId: entryOp.context.operationId,
        createdAt: '2026-12-20T00:00:00.000Z',
      }))
    }
    await expect(scope.artifacts.getArtifact(twoEntryRef)).rejects.toMatchObject({ code: 'digest-mismatch' })
  })

  it('keeps first metadata on duplicate workflow refs, sorts equal timestamps, and defaults createdAt', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const { host } = await createCase(context, workspace, matterA, resourceA)
    const scope = await makeScope(context, workspace, matterA, resourceA)
    const first = await scope.artifacts.putArtifact(artifactWrite('claims_draft', '权项', '2026-12-20T00:00:00.000Z'))
    const sameTime = await scope.artifacts.putArtifact(artifactWrite('spec_draft', '说明书', '2026-12-20T00:00:00.000Z'))
    const duplicateOp = await context.patentCase.beginOperation(operation(matterA, 'case.duplicate'))
    await host.putCaseRecord(duplicateOp.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'artifact',
      artifactName: 'claims_draft',
      ref: first.ref,
      digest: first.digest,
      contentDigest: contentDigest(encoder.encode('权项')),
      bytes: encoder.encode('权项').byteLength,
      mediaType: 'text/markdown',
      operationId: duplicateOp.context.operationId,
      createdAt: '2026-12-20T00:05:00.000Z',
      stageId: 'later',
      manifestId: 'later',
      runId: 'later',
    }))
    const listed = await scope.artifacts.listArtifacts()
    expect(listed).toHaveLength(2)
    expect(listed.find(item => item.ref === first.ref)).toEqual(first)
    expect(listed.map(item => item.ref).sort()).toEqual([first.ref, sameTime.ref].sort())

    const undated = await scope.artifacts.putArtifact({
      name: 'claim_strategy',
      text: '策略',
      stageId: 'claim_strategy',
      manifestId: 'patent_disclosure_v1',
      runId: 'run-1',
    })
    expect(undated.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    await expect(scope.artifacts.getArtifact(first.ref)).resolves.toMatchObject({ meta: first })
  })

  it('rejects non-candidate, missing, and foreign existing results before replaying', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const { host } = await createCase(context, workspace, matterA, resourceA)

    const commitOp = operation(matterA, 'case.commit', [{ resourceId: resourceA, revisionId: null }])
    const commitStarted = await context.patentCase.beginOperation(commitOp)
    const bytes = encoder.encode('commit-bytes')
    const revisionId = 'revision_11111111111111111111111111111111' as const
    const revision = record('case.revision', {
      revisionId,
      resourceId: resourceA,
      parentRevisionIds: [],
      snapshotDigest: contentDigest(bytes),
      mediaType: 'text/plain',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    })
    await host.putCaseRecord(commitStarted.context, workspace, revision)
    await host.putCaseObject(commitStarted.context, workspace, bytes)
    await host.publishCaseCommit(commitStarted.context, workspace, record('case.commit', {
      operationId: commitStarted.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: resourceA, revisionId }],
      recordRefs: [canonicalDigest(revision)],
      restrictionGeneration: 0,
    }))
    const commitScope = await createCaseToolScope(context.patentCase, { operation: commitOp, workspaceRoot: workspace, producer })
    await expect(commitScope.registerCandidate()).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const missingOp = await context.patentCase.beginOperation(operation(matterA, 'case.missing-result'))
    await host.recordOperationResult(missingOp.context, {
      kind: 'candidate',
      recordId: `sha256:${'a'.repeat(64)}` as Digest,
    })
    const missingScope = await createCaseToolScope(context.patentCase, {
      context: missingOp.context,
      workspaceRoot: workspace,
      producer,
    })
    await expect(missingScope.registerCandidate()).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const nonCandidateProjection = await context.patentCase.readCaseProjection(workspace, matterA)
    const bootstrap = nonCandidateProjection.records.find(item => item.status === 'valid' && item.record.kind === 'case.bootstrap')
    if (bootstrap === undefined) throw new Error('bootstrap missing')
    const nonCandidateOp = await context.patentCase.beginOperation(operation(matterA, 'case.non-candidate'))
    await host.recordOperationResult(nonCandidateOp.context, { kind: 'candidate', recordId: bootstrap.id as Digest })
    const nonCandidateScope = await createCaseToolScope(context.patentCase, {
      context: nonCandidateOp.context,
      workspaceRoot: workspace,
      producer,
    })
    await expect(nonCandidateScope.registerCandidate()).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const firstScope = await makeScope(context, workspace, matterA, resourceA)
    await firstScope.artifacts.putArtifact(artifactWrite('claims_draft', '权项'))
    const recorded = await firstScope.registerCandidate()
    const foreignOp = await context.patentCase.beginOperation(operation(matterA, 'case.foreign'))
    await host.recordOperationResult(foreignOp.context, { kind: 'candidate', recordId: recorded.candidateRecordId })
    const foreignScope = await createCaseToolScope(context.patentCase, {
      context: foreignOp.context,
      workspaceRoot: workspace,
      producer,
    })
    await expect(foreignScope.registerCandidate()).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it('reports invalid and unsupported artifact metadata records', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const { host } = await createCase(context, workspace, matterA, resourceA)
    const unsupportedScope = await makeScope(context, workspace, matterA, resourceA)
    const unsupportedOp = await context.patentCase.beginOperation(operation(matterA, 'case.unsupported'))
    await host.putCaseRecord(
      unsupportedOp.context,
      workspace,
      record(ARTIFACT_RECORD_KIND, { registration: 'evidence' }, { requires: ['future.cap'] }),
      { capabilities: ['future.cap'] },
    )
    await expect(unsupportedScope.artifacts.listArtifacts()).rejects.toMatchObject({ code: 'index-unreadable' })

    await createCase(context, workspace, matterB, resourceB)
    const invalidScope = await makeScope(context, workspace, matterB, resourceB)
    const artifactRecords = join(workspace, '_patent-case', 'packages', matterB, 'records', ARTIFACT_RECORD_KIND)
    await mkdir(artifactRecords, { recursive: true })
    await writeFile(join(artifactRecords, `${'0'.repeat(64)}.json`), JSON.stringify(record(ARTIFACT_RECORD_KIND, {})))
    await expect(invalidScope.artifacts.listArtifacts()).rejects.toMatchObject({ code: 'index-unreadable' })
    await rm(join(artifactRecords, `${'0'.repeat(64)}.json`))

    const otherRecords = join(workspace, '_patent-case', 'packages', matterB, 'records', 'patent.other.record')
    await mkdir(otherRecords, { recursive: true })
    await writeFile(join(otherRecords, `${'1'.repeat(64)}.json`), JSON.stringify(record('patent.other.record', {})))
    await expect(invalidScope.artifacts.listArtifacts()).resolves.toEqual([])
  })

  it('maps object read failures and rethrows unknown failures', () => {
    const digest = `sha256:${'a'.repeat(64)}` as Digest
    const thrownCode = (fn: () => unknown): string => {
      try {
        fn()
      } catch (error) {
        if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
          return error.code
        }
      }
      return ''
    }
    expect(thrownCode(() => mapObjectReadError(new PatentCaseProtocolError('CONTENT_CORRUPT', 'bad'), digest)))
      .toBe('digest-mismatch')
    for (const code of ['CONTENT_WAITING', 'CONTENT_CLEARED', 'REFERENCE_MISSING'] as const) {
      expect(thrownCode(() => mapObjectReadError(new PatentCaseProtocolError(code, 'missing'), digest)))
        .toBe('missing-artifact')
    }
    expect(thrownCode(() => mapObjectReadError(new PatentCaseProtocolError('AUTHORIZATION_DENIED', 'denied'), digest)))
      .toBe('AUTHORIZATION_DENIED')
    const ioFailure = new Error('io')
    let caught: unknown
    try {
      mapObjectReadError(ioFailure, digest)
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(ioFailure)
  })

  it('uses trusted invocation identity and rechecks per-case authorization for each operation', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    await createCase(context, workspace, matterA, resourceA)
    await createCase(context, workspace, matterB, resourceB)
    const guestContext = context.extend({ invocation: invocationAs(GUEST) })
    await expect(createCaseToolScope(guestContext.patentCase, {
      operation: operation(matterA, 'case.guest', [{ resourceId: resourceA, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    const dispose = context.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'test-guest' && request.matterId === matterA)
    const scope = await createCaseToolScope(guestContext.patentCase, {
      operation: operation(matterA, 'case.guest', [{ resourceId: resourceA, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })
    const meta = await scope.artifacts.putArtifact(artifactWrite('claims_draft', 'guest-write'))
    expect(meta.name).toBe('claims_draft')
    await expect(createCaseToolScope(guestContext.patentCase, {
      operation: operation(matterB, 'case.guest', [{ resourceId: resourceB, revisionId: null }]),
      workspaceRoot: workspace,
      producer,
    })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    dispose()
    await expect(scope.artifacts.getArtifact(meta.ref)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
  })
})
