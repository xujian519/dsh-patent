/** Project-scoped selection keys and revision requests for the workbench client. */

import type {
  AnnotationPatchOp,
  ProjectAnnotationPatchRequest,
  ProjectRef,
  ProjectRevisionApprovalRequest,
} from '@deepseek-ai/dsh-patent-workbench/types'

/**
 * Build a cache and selection key for one figure inside an explicit project.
 * @param project - Full matter and project identity.
 * @param figureId - Stable figure resource id.
 * @returns Collision-safe project-figure key.
 */
export function projectFigureResourceKey(project: ProjectRef, figureId: string): string {
  return JSON.stringify(['project', String(project.matterId), String(project.projectId), figureId])
}

/**
 * Build the state-reset identity for one project selection.
 * @param project - Full matter and project identity.
 * @returns Collision-safe project identity.
 */
export function projectSelectionKey(project: ProjectRef): string {
  return JSON.stringify(['project', String(project.matterId), String(project.projectId)])
}

/**
 * Build one project-bound patch request from the visible project snapshot.
 * @param project - Explicit matter and project selection.
 * @param snapshot - Current project snapshot.
 * @param ops - Restricted patch operations.
 * @param requestId - Unique client request id.
 * @param mode - Optional patch mode.
 * @returns Project-bound patch request.
 */
export function buildProjectAnnotationPatchRequest(
  project: ProjectRef,
  snapshot: Pick<ProjectAnnotationPatchRequest, 'figureId' | 'artifactRef' | 'artifactDigest' | 'svgSha256'>,
  ops: readonly AnnotationPatchOp[],
  requestId: string,
  mode?: 'full' | 'narrow',
): ProjectAnnotationPatchRequest {
  return {
    version: 1,
    requestId,
    project,
    figureId: snapshot.figureId,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    svgSha256: snapshot.svgSha256,
    patch: {
      version: 1,
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      ops: [...ops],
      unresolved: [],
    },
    ...(mode === undefined ? {} : { mode }),
  }
}

/**
 * Build one project-bound approval request from the pending snapshot.
 * @param project - Explicit matter and project selection.
 * @param snapshot - Pending project snapshot.
 * @param requestId - Unique client request id.
 * @returns Project-bound approval request.
 */
export function buildProjectRevisionApprovalRequest(
  project: ProjectRef,
  snapshot: Pick<ProjectRevisionApprovalRequest, 'figureId' | 'artifactRef' | 'artifactDigest'> & {
    readonly pdir: { readonly semanticDigest: string }
  },
  requestId: string,
): ProjectRevisionApprovalRequest {
  return {
    version: 1,
    requestId,
    project,
    figureId: snapshot.figureId,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    semanticDigest: snapshot.pdir.semanticDigest,
  }
}
