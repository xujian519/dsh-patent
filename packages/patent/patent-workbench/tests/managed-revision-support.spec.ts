import { describe, expect, it } from 'vitest'
import { WORKBENCH_DTO_V1 } from '@deepseek-ai/dsh-patent-core'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { ArtifactError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchReadError } from '../src/errors.ts'
import {
  appliedResult,
  awaitingResult,
  managedWorkbenchError,
  messageOf,
} from '../src/managed-revision-support.ts'

describe('managed revision result and error mapping', () => {
  it('omits an absent snapshot from awaiting and applied results', () => {
    expect(awaitingResult('awaiting', 'drawing_artifact@a', 'b', undefined)).toEqual({
      version: WORKBENCH_DTO_V1,
      requestId: 'awaiting',
      status: 'awaiting-approval',
      artifactRef: 'drawing_artifact@a',
      artifactDigest: 'b',
      approvalRequired: true,
      invalidatesApproval: true,
    })
    expect(appliedResult('applied', 'drawing_artifact@a', 'b', undefined)).toEqual({
      version: WORKBENCH_DTO_V1,
      requestId: 'applied',
      status: 'applied',
      artifactRef: 'drawing_artifact@a',
      artifactDigest: 'b',
      approvalRequired: false,
      invalidatesApproval: false,
    })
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
    expect(messageOf(new Error('error-message'))).toBe('error-message')
    expect(messageOf('plain-message')).toBe('plain-message')
  })
})
