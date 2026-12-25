import { describe, expect, it } from 'vitest'
import { WORKBENCH_DTO_V2 } from '@deepseek-ai/dsh-patent-core'
import type { MatterId, ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest, OperationId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { ArtifactError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchReadError } from '../src/errors.ts'
import {
  appliedResult,
  assertRevisionCommitCurrent,
  awaitingResult,
  commitRequestDigest,
  managedWorkbenchError,
  operationIdFor,
  revisionQueueKey,
} from '../src/managed-revision-support.ts'

describe('managed revision result and error mapping', () => {
  it('omits an absent snapshot from awaiting and applied results', () => {
    expect(awaitingResult('awaiting', 'drawing_artifact@a', 'b', undefined)).toEqual({
      version: WORKBENCH_DTO_V2,
      requestId: 'awaiting',
      status: 'awaiting-approval',
      artifactRef: 'drawing_artifact@a',
      artifactDigest: 'b',
      approvalRequired: true,
      invalidatesApproval: true,
    })
    expect(appliedResult('applied', 'drawing_artifact@a', 'b', undefined)).toEqual({
      version: WORKBENCH_DTO_V2,
      requestId: 'applied',
      status: 'applied',
      artifactRef: 'drawing_artifact@a',
      artifactDigest: 'b',
      approvalRequired: false,
      invalidatesApproval: false,
    })
  })

  it('isolates operation identities, commit digests, and queues by project', () => {
    const first = brandString<ProjectId>('project_11111111111111111111111111111111')
    const second = brandString<ProjectId>('project_22222222222222222222222222222222')
    const firstMatter = brandString<MatterId>('matter_11111111111111111111111111111111')
    const secondMatter = brandString<MatterId>('matter_22222222222222222222222222222222')
    const firstScope = { matterId: firstMatter, projectId: first }
    const secondScope = { matterId: firstMatter, projectId: second }
    const otherMatterScope = { matterId: secondMatter, projectId: first }
    expect(operationIdFor('figure.patch', 'request', firstScope)).not.toBe(operationIdFor('figure.patch', 'request', secondScope))
    expect(operationIdFor('figure.patch', 'request', firstScope)).not.toBe(operationIdFor('figure.patch', 'request', otherMatterScope))
    expect(operationIdFor('figure.patch', 'request', firstScope)).not.toBe(operationIdFor('figure.patch', 'request'))
    expect(revisionQueueKey('case', 'fig-1', first)).not.toBe(revisionQueueKey('case', 'fig-1', second))
    expect(revisionQueueKey('case', 'fig-1')).not.toBe(revisionQueueKey('case', 'fig-1', first))
    const candidate = {
      recordId: brandString<Digest>(`sha256:${'1'.repeat(64)}`),
      createdAt: '2026-12-21T00:00:00.000Z',
      operationId: brandString<OperationId>(`operation_${'1'.repeat(32)}`),
      requestDigest: brandString<Digest>(`sha256:${'2'.repeat(64)}`),
      targets: [],
      domainRecordIds: [],
      inputRefs: [],
    }
    const common = {
      candidate,
      baseRevisions: [],
      artifactRef: 'drawing_artifact@' + 'a'.repeat(64),
      deliveryEligible: true,
    }
    expect(commitRequestDigest(common)).not.toBe(commitRequestDigest({ ...common, scope: firstScope }))
    expect(commitRequestDigest({ ...common, scope: firstScope }))
      .not.toBe(commitRequestDigest({ ...common, scope: secondScope }))
    expect(commitRequestDigest({ ...common, scope: firstScope }))
      .not.toBe(commitRequestDigest({ ...common, scope: otherMatterScope }))
  })

  it('rejects stale restriction, projection, and branch states before a staged revision commits', () => {
    const resourceId = brandString<ResourceId>(`resource_${'3'.repeat(32)}`)
    const revisionId = brandString<RevisionId>(`revision_${'4'.repeat(32)}`)
    const candidate = {
      recordId: brandString<Digest>(`sha256:${'1'.repeat(64)}`),
      createdAt: '2026-12-21T00:00:00.000Z',
      operationId: brandString<OperationId>(`operation_${'1'.repeat(32)}`),
      requestDigest: brandString<Digest>(`sha256:${'2'.repeat(64)}`),
      targets: [{ resourceId, baseRevisionId: revisionId }],
      domainRecordIds: [],
      inputRefs: [],
    }
    const current = {
      projectionResourceId: resourceId,
      projectionRevisionId: revisionId,
      restrictionGeneration: 2,
      commitHeads: [brandString<Digest>(`sha256:${'5'.repeat(64)}`)],
    }
    expect(() => { assertRevisionCommitCurrent(candidate, current, 2) }).not.toThrow()
    expect(() => { assertRevisionCommitCurrent(candidate, { ...current, restrictionGeneration: 3 }, 2) })
      .toThrow(/限制已变化/u)
    expect(() => {
      assertRevisionCommitCurrent(candidate, {
        ...current,
        projectionRevisionId: brandString<RevisionId>(`revision_${'6'.repeat(32)}`),
      }, 2)
    }).toThrow(/落后于当前项目投影/u)
    expect(() => { assertRevisionCommitCurrent(candidate, { ...current, commitHeads: [] }, 2) })
      .toThrow(/多个提交头部/u)
  })

  it('maps workbench, protocol, artifact, and unknown failures into stable workbench errors', () => {
    expect(managedWorkbenchError(new WorkbenchReadError('INVALID_INPUT', 'bad'))).toEqual({ code: 'INVALID_INPUT', message: 'bad' })
    for (const code of ['RESTRICTION_CHANGED', 'REVISION_STALE', 'DEPENDENCY_STALE'] as const) {
      expect(managedWorkbenchError(new PatentCaseProtocolError(code, 'stale'))).toEqual({ code: 'STALE_VERSION', message: 'stale' })
    }
    for (const code of ['OPERATION_ID_CONFLICT', 'CONCURRENT_WRITE'] as const) {
      expect(managedWorkbenchError(new PatentCaseProtocolError(code, 'conflict'))).toEqual({ code: 'CONFLICT', message: 'conflict' })
    }
    for (const code of ['AUTHORIZATION_DENIED', 'AUTHENTICATION_REQUIRED', 'POLICY_DENIED', 'CASE_READ_ONLY', 'TOOL_NOT_ADAPTED'] as const) {
      expect(managedWorkbenchError(new PatentCaseProtocolError(code, 'denied'))).toEqual({ code: 'OPERATION_NOT_ALLOWED', message: 'denied' })
    }
    expect(managedWorkbenchError(new PatentCaseProtocolError('RECORD_INVALID', 'broken'))).toEqual({ code: 'ARTIFACT_UNREADABLE', message: 'broken' })
    expect(managedWorkbenchError(new ArtifactError('missing-artifact', 'gone'))).toEqual({ code: 'ARTIFACT_UNREADABLE', message: 'gone' })
    expect(managedWorkbenchError(new Error('unexpected'))).toEqual({ code: 'ARTIFACT_UNREADABLE', message: 'unexpected' })
    expect(managedWorkbenchError('non-error')).toEqual({ code: 'ARTIFACT_UNREADABLE', message: 'non-error' })
  })
})
