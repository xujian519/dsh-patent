import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase, {
  PatentCaseProtocolError,
  type MatterId,
  type OperationId,
  type PatentCaseProtocolErrorCode,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccessService, {
  type RemoteAccessAction,
  type RemoteAccessBinding,
  type RemoteAccessRole,
} from '@deepseek-ai/dsh-api-remote-access'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import {
  remoteErrorOf,
  remoteMethods,
  type PeerScope,
  type Principal,
} from '@deepseek-ai/dsh-typert-protocol'
import PatentWritingService from '../src/index.ts'
import { caseFailureOf } from '../src/errors.ts'
import type { WritingErrorCode } from '../src/types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'writing-guest': { readonly kind: 'writing-guest'; readonly guest: string }
  }
}

const GUEST: Principal = { kind: 'writing-guest', guest: 'guest-one' }
const HEX = '0'.repeat(32)
const MATTER_ID = `matter_${HEX}` as MatterId
const PROJECT_ID = `project_${HEX}` as ProjectId
const RESOURCE_ID = `resource_${HEX}` as ResourceId
const REVISION_ID = `revision_${HEX}` as RevisionId
const OPERATION_ID = `operation_${HEX}` as OperationId
const MATTER_ACTIONS = [
  'patentWriting/openCase',
  'patentWriting/listDocuments',
  'patentWriting/readDocument',
  'patentWriting/analyzeDocument',
  'patentWriting/listMaterials',
  'patentWriting/openMaterial',
  'patentWriting/createDocumentCandidate',
  'patentWriting/saveDocumentCandidate',
  'patentWriting/listDocumentVersions',
  'patentWriting/restoreDocumentCandidate',
  'patentWriting/renameDocumentCandidate',
  'patentWriting/adoptDocumentCandidate',
  'patentWriting/readLocalIndex',
  'patentWriting/rebuildLocalIndex',
  'patentWriting/exportDocument',
  'patentWriting/extractDocxDocument',
  'patentWriting/createDocumentSnapshot',
  'patentWriting/listDocumentSnapshots',
  'patentWriting/restoreDocumentSnapshotCandidate',
  'patentWriting/writeRecoveryDraft',
  'patentWriting/readRecoveryDraft',
  'patentWriting/clearRecoveryDraft',
] as const satisfies readonly RemoteAccessAction[]

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function peerFor(ctx: Context, principal: Principal): PeerScope {
  return {
    id: 'peer' as PeerScope['id'],
    ctx,
    principal,
    signal: new AbortController().signal,
    interactions: 'answer',
    dispose: async () => {},
  }
}

async function setup(): Promise<Context> {
  const root = await mkdtemp(join(tmpdir(), 'patent-writing-remote-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const deviceRoot = join(root, 'device')
  await mkdir(workspace, { recursive: true })
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  await ctx.plugin(PatentWritingService, { workspaceRoot: workspace })
  return ctx
}

function invoke(ctx: Context, peer: PeerScope, method: string, args: Record<string, unknown>): Promise<unknown> {
  return ctx.typertGateway.invoke({ namespace: 'patentWriting', method, args, peer })
}

describe('PatentWritingService Remote contract', () => {
  it('exposes the frozen endpoint names and patent-matter resource readers', async () => {
    const ctx = await setup()
    const markers = remoteMethods(ctx.patentWriting)
    expect(markers.map(marker => ({
      endpoint: marker.exportName ?? marker.method,
      resources: Object.keys(marker.resources ?? {}),
    }))).toEqual([
      { endpoint: 'listAuthorizedMatters', resources: [] },
      { endpoint: 'openCase', resources: ['patent-matter'] },
      { endpoint: 'listDocuments', resources: ['patent-matter'] },
      { endpoint: 'readDocument', resources: ['patent-matter'] },
      { endpoint: 'analyzeDocument', resources: ['patent-matter'] },
      { endpoint: 'listMaterials', resources: ['patent-matter'] },
      { endpoint: 'openMaterial', resources: ['patent-matter'] },
      { endpoint: 'createDocumentCandidate', resources: ['patent-matter'] },
      { endpoint: 'saveDocumentCandidate', resources: ['patent-matter'] },
      { endpoint: 'listDocumentVersions', resources: ['patent-matter'] },
      { endpoint: 'restoreDocumentCandidate', resources: ['patent-matter'] },
      { endpoint: 'renameDocumentCandidate', resources: ['patent-matter'] },
      { endpoint: 'adoptDocumentCandidate', resources: ['patent-matter'] },
      { endpoint: 'writeRecoveryDraft', resources: ['patent-matter'] },
      { endpoint: 'readRecoveryDraft', resources: ['patent-matter'] },
      { endpoint: 'clearRecoveryDraft', resources: ['patent-matter'] },
      { endpoint: 'createDocumentSnapshot', resources: ['patent-matter'] },
      { endpoint: 'listDocumentSnapshots', resources: ['patent-matter'] },
      { endpoint: 'restoreDocumentSnapshotCandidate', resources: ['patent-matter'] },
      { endpoint: 'exportDocument', resources: ['patent-matter'] },
      { endpoint: 'extractDocxDocument', resources: ['patent-matter'] },
      { endpoint: 'readLocalIndex', resources: ['patent-matter'] },
      { endpoint: 'rebuildLocalIndex', resources: ['patent-matter'] },
    ])
  })

  it('denies non-owner callers without a policy and honors per-matter grants', async () => {
    const ctx = await setup()
    const owner = peerFor(ctx, { kind: 'owner' })
    const guest = peerFor(ctx, GUEST)

    await expect(invoke(ctx, owner, 'listAuthorizedMatters', {})).resolves.toEqual([])
    const denied = await invoke(ctx, guest, 'openCase', { matterId: MATTER_ID }).catch((error: unknown) => error)
    expect(remoteErrorOf(denied)).toMatchObject({
      code: 'remote-access/denied',
      details: { action: 'patentWriting/openCase', reason: 'no-allow' },
    })
    const deniedList = await invoke(ctx, guest, 'listAuthorizedMatters', {}).catch((error: unknown) => error)
    expect(remoteErrorOf(deniedList)).toMatchObject({ code: 'remote-access/denied' })

    const matterRole: RemoteAccessRole<'patent-matter'> = {
      name: 'writing:test-matter',
      resource: 'patent-matter',
      actions: MATTER_ACTIONS,
    }
    const globalRole: RemoteAccessRole<'global'> = {
      name: 'writing:test-global',
      resource: 'global',
      actions: ['patentWriting/listAuthorizedMatters'],
    }
    const bindings: readonly RemoteAccessBinding[] = [
      { role: globalRole, resource: { kind: 'global' } },
      { role: matterRole, resource: { kind: 'patent-matter', id: MATTER_ID } },
    ]
    const disposePolicy = ctx.remoteAccess.registerPolicy('writing-guest', {
      bindings: () => bindings,
    })
    try {
      await expect(invoke(ctx, guest, 'listAuthorizedMatters', {})).resolves.toEqual([])
      const createRequest = {
        operationId: OPERATION_ID,
        projectId: PROJECT_ID,
        relativePath: 'claims.md',
        documentType: 'claims',
        content: '1. 一种装置。',
      }
      const saveRequest = {
        operationId: OPERATION_ID,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        content: '1. 一种改进的装置。',
      }
      const restoreRequest = {
        operationId: OPERATION_ID,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        sourceRevisionId: REVISION_ID,
      }
      const renameRequest = {
        operationId: OPERATION_ID,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        relativePath: 'renamed.md',
      }
      const adoptRequest = {
        operationId: OPERATION_ID,
        candidateId: 'candidate_00000000000000000000000000000000',
      }
      const exportRequest = {
        resourceId: RESOURCE_ID,
        revisionId: null,
        format: 'txt',
        relativePath: 'exports/out.txt',
      }
      const snapshotRequest = {
        operationId: OPERATION_ID,
        resourceId: RESOURCE_ID,
        revisionId: null,
        name: 'v1',
      }
      const restoreSnapshotRequest = {
        operationId: OPERATION_ID,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        snapshotRecordId: `sha256:${'0'.repeat(64)}`,
      }
      const recoveryScope = {
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        editorInstanceId: 'editor-1',
      }
      const recoveryWrite = {
        ...recoveryScope,
        editSequence: 1,
        content: 'draft',
      }
      const calls: readonly [string, Record<string, unknown>][] = [
        ['openCase', { matterId: MATTER_ID }],
        ['listDocuments', { matterId: MATTER_ID, projectId: PROJECT_ID }],
        ['readDocument', { matterId: MATTER_ID, resourceId: RESOURCE_ID, revisionId: null }],
        ['analyzeDocument', { matterId: MATTER_ID, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
        ['listMaterials', { matterId: MATTER_ID }],
        ['openMaterial', { matterId: MATTER_ID, resourceId: RESOURCE_ID, revisionId: null }],
        ['createDocumentCandidate', { matterId: MATTER_ID, request: createRequest }],
        ['saveDocumentCandidate', { matterId: MATTER_ID, request: saveRequest }],
        ['listDocumentVersions', { matterId: MATTER_ID, resourceId: RESOURCE_ID }],
        ['restoreDocumentCandidate', { matterId: MATTER_ID, request: restoreRequest }],
        ['renameDocumentCandidate', { matterId: MATTER_ID, request: renameRequest }],
        ['adoptDocumentCandidate', { matterId: MATTER_ID, request: adoptRequest }],
        ['readLocalIndex', { matterId: MATTER_ID }],
        ['rebuildLocalIndex', { matterId: MATTER_ID }],
        ['exportDocument', { matterId: MATTER_ID, request: exportRequest }],
        ['extractDocxDocument', { matterId: MATTER_ID, resourceId: RESOURCE_ID, revisionId: null }],
        ['createDocumentSnapshot', { matterId: MATTER_ID, request: snapshotRequest }],
        ['listDocumentSnapshots', { matterId: MATTER_ID, resourceId: RESOURCE_ID }],
        ['restoreDocumentSnapshotCandidate', { matterId: MATTER_ID, request: restoreSnapshotRequest }],
        ['writeRecoveryDraft', { matterId: MATTER_ID, request: recoveryWrite }],
        ['readRecoveryDraft', { matterId: MATTER_ID, scope: recoveryScope }],
        ['clearRecoveryDraft', { matterId: MATTER_ID, scope: recoveryScope }],
      ]
      for (const [method, args] of calls) {
        const failure = await invoke(ctx, guest, method, args).catch((error: unknown) => error)
        expect(remoteErrorOf(failure)).toMatchObject({
          code: 'writing/operation-not-allowed',
          details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
        })
      }
    } finally {
      disposePolicy()
    }
  })

  it('maps every patent-case protocol category to a stable writing Remote failure', () => {
    const cases: readonly [PatentCaseProtocolErrorCode, WritingErrorCode][] = [
      ['AUTHENTICATION_REQUIRED', 'writing/operation-not-allowed'],
      ['AUTHORIZATION_DENIED', 'writing/operation-not-allowed'],
      ['CASE_READ_ONLY', 'writing/operation-not-allowed'],
      ['POLICY_DENIED', 'writing/operation-not-allowed'],
      ['TOOL_NOT_ADAPTED', 'writing/operation-not-allowed'],
      ['CASE_NOT_ADOPTED', 'writing/case-not-adopted'],
      ['RESTRICTION_CHANGED', 'writing/restriction-changed'],
      ['REVISION_STALE', 'writing/revision-stale'],
      ['DEPENDENCY_STALE', 'writing/revision-stale'],
      ['CONTENT_WAITING', 'writing/content-waiting'],
      ['OPERATION_ID_CONFLICT', 'writing/document-conflict'],
      ['CONCURRENT_WRITE', 'writing/document-conflict'],
      ['OPERATION_OUTCOME_UNKNOWN', 'writing/operation-outcome-unknown'],
      ['SERVICE_UNAVAILABLE', 'writing/service-unavailable'],
      ['WORKSPACE_CONFLICT', 'writing/case-unreadable'],
      ['FORMAT_UNSUPPORTED', 'writing/case-unreadable'],
      ['RECORD_INVALID', 'writing/case-unreadable'],
      ['DIGEST_MISMATCH', 'writing/case-unreadable'],
      ['REFERENCE_MISSING', 'writing/case-unreadable'],
      ['CONTENT_CORRUPT', 'writing/case-unreadable'],
      ['CONTENT_CLEARED', 'writing/case-unreadable'],
      ['BACKUP_INCOMPLETE', 'writing/case-unreadable'],
      ['RESTORE_CONFLICT', 'writing/case-unreadable'],
    ]
    for (const [protocolCode, writingCode] of cases) {
      const failure = caseFailureOf(new PatentCaseProtocolError(protocolCode, `failure:${protocolCode}`))
      expect(remoteErrorOf(failure)).toMatchObject({
        code: writingCode,
        message: `failure:${protocolCode}`,
        details: { patentCaseCode: protocolCode },
      })
    }
  })
})
