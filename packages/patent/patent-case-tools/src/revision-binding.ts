/** Shared validation that a professional operation only reads revisions declared by its base revisions. */

import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CasePackageReadOptions,
  CaseRevisionContent,
  Digest,
  OperationContext,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'

/**
 * Verify that one resource revision pair is declared by the operation context.
 * @param context - Minted operation context carrying declared base revisions.
 * @param resourceId - Resource identity to check.
 * @param revisionId - Exact revision identity to check.
 * @throws PatentCaseProtocolError when the pair is not a declared base revision.
 */
export function assertDeclaredBaseRevision(
  context: OperationContext,
  resourceId: ResourceId,
  revisionId: RevisionId,
): void {
  const declared = context.baseRevisions.some(base =>
    base.resourceId === resourceId && base.revisionId === revisionId)
  if (!declared) {
    throw new PatentCaseProtocolError(
      'RECORD_INVALID',
      `资源版本 ${resourceId}/${revisionId} 不在本次操作声明的基准版本中`,
    )
  }
}

/**
 * Read one declared base revision and optionally verify its snapshot digest.
 * @param service - Public case service carrying the current host invocation.
 * @param workspaceRoot - Authorized workspace containing the case package.
 * @param context - Minted operation context carrying declared base revisions.
 * @param resourceId - Resource identity to read.
 * @param revisionId - Exact revision identity to read.
 * @param readOptions - Record capabilities understood by this host.
 * @param expectedSnapshotDigest - Optional snapshot digest that must match the committed revision.
 * @returns Verified committed revision bytes and metadata.
 * @throws PatentCaseProtocolError when the revision is undeclared or its digest differs.
 */
export async function readBoundCaseRevision(
  service: PatentCase,
  workspaceRoot: string,
  context: OperationContext,
  resourceId: ResourceId,
  revisionId: RevisionId,
  readOptions: CasePackageReadOptions,
  expectedSnapshotDigest?: Digest,
): Promise<CaseRevisionContent> {
  assertDeclaredBaseRevision(context, resourceId, revisionId)
  const revision = await service.readCaseRevision(
    workspaceRoot,
    context.matterId,
    resourceId,
    revisionId,
    readOptions,
  )
  if (expectedSnapshotDigest !== undefined && revision.snapshotDigest !== expectedSnapshotDigest) {
    throw new PatentCaseProtocolError(
      'RECORD_INVALID',
      `资源版本 ${resourceId}/${revisionId} 的快照摘要与案件记录不一致`,
    )
  }
  return revision
}
