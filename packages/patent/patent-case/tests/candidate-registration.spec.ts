import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  type ActorId,
  type CaseCandidateDraft,
  type DeviceId,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import { canonicalDigest, canonicalizeJson } from '../src/protocol.ts'

const UTC = '2026-12-20T00:00:00.000Z'
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const producer = {
  kind: 'service',
  id: 'patent-case-test',
  version: '1',
  actorName: 'Test User',
  actorId: brandString<ActorId>('actor_11111111111111111111111111111111'),
  deviceId: brandString<DeviceId>('device_22222222222222222222222222222222'),
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const baseResourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')

let operationSequence = 0
function operation(action: string, baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = []) {
  operationSequence += 1
  const hex = operationSequence.toString(16).padStart(32, '0')
  return {
    operationId: brandString<OperationId>(`operation_${hex}`),
    requestDigest: `sha256:${hex}${hex}` as Digest,
    matterId,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function draft(inputRefs: readonly string[] = ['seed']): CaseCandidateDraft {
  return {
    createdAt: UTC,
    producer,
    artifactDigests: [],
    domainRecordIds: [],
    inputRefs,
  }
}

async function setup() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-candidate-registration-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-candidate-registration-device-'))
  roots.push(workspace, deviceRoot)
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const create = await patentCase.beginOperation(operation('case.create'))
  await host.initializeCasePackage(create.context, workspace, {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt: UTC,
    producer,
    body: {
      matterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    },
  })
  return { workspace, deviceRoot, patentCase, host }
}

function candidateRecord(
  context: {
    readonly operationId: OperationId
    readonly requestDigest: Digest
    readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
    readonly restrictionGeneration: number
  },
  inputRefs: readonly string[],
  extra: Record<string, unknown> = {},
) {
  return {
    schemaVersion: 1,
    kind: 'case.candidate',
    createdAt: UTC,
    producer,
    body: {
      candidateId: brandString(`candidate_${String(operationSequence + 1).padStart(32, '0')}`),
      operationId: context.operationId,
      targets: context.baseRevisions.map(ref => ({ resourceId: ref.resourceId, baseRevisionId: ref.revisionId })),
      artifactDigests: [],
      domainRecordIds: [],
      inputRefs,
      restrictionGeneration: context.restrictionGeneration,
      requestDigest: context.requestDigest,
    },
    ...extra,
  }
}

describe('case candidate registration', () => {
  it('fails closed when the package already contains an invalid candidate record', async () => {
    const { workspace, patentCase, host } = await setup()
    const started = await patentCase.beginOperation(operation('candidate.invalid'))
    const invalid = {
      schemaVersion: 1,
      kind: 'case.candidate',
      createdAt: UTC,
      producer,
      body: { operationId: started.context.operationId },
    }
    const digest = canonicalDigest(invalid)
    const directory = join(workspace, '_patent-case', 'packages', matterId, 'records', 'case.candidate')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${digest.slice('sha256:'.length)}.json`), canonicalizeJson(invalid))

    await expect(host.registerCaseCandidate(started.context, workspace, draft()))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it('ignores unsupported candidates for other operations and rejects an unsupported current operation', async () => {
    const { workspace, patentCase, host } = await setup()
    const bases = [{ resourceId: baseResourceId, revisionId: null }]
    const future = await patentCase.beginOperation(operation('candidate.future', bases))
    const current = await patentCase.beginOperation(operation('candidate.current', bases))
    await host.putCaseRecord(
      future.context,
      workspace,
      candidateRecord(future.context, ['future'], { requires: ['future.candidate'] }),
      { capabilities: ['future.candidate'] },
    )

    await expect(host.registerCaseCandidate(current.context, workspace, draft()))
      .resolves.toMatchObject({ status: 'recorded' })
    await expect(host.registerCaseCandidate(future.context, workspace, draft(['future'])))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
  })

  it('rejects multiple candidates for one operation and a stored candidate with different content', async () => {
    const { workspace, patentCase, host } = await setup()
    const bases = [{ resourceId: baseResourceId, revisionId: null }]
    const duplicated = await patentCase.beginOperation(operation('candidate.duplicate', bases))
    await host.putCaseRecord(duplicated.context, workspace, candidateRecord(duplicated.context, ['first']))
    await host.putCaseRecord(duplicated.context, workspace, candidateRecord(duplicated.context, ['second']))
    await expect(host.registerCaseCandidate(duplicated.context, workspace, draft(['first'])))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const existing = await patentCase.beginOperation(operation('candidate.existing', bases))
    await host.putCaseRecord(existing.context, workspace, candidateRecord(existing.context, ['stored']))
    await expect(host.registerCaseCandidate(existing.context, workspace, draft(['different'])))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })
})
