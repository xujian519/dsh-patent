/** Ready-commit indexes shared by project-scoped managed workbench lookups. */

import type { PatentCaseProjection } from '@deepseek-ai/dsh-patent-case'

/** Resource ids and record ids published by at least one ready case commit. */
export interface CommittedCaseRecords {
  readonly resourceIds: ReadonlySet<string>
  readonly recordIds: ReadonlySet<string>
}

/**
 * Collect resource and record ids referenced by ready commits only.
 * @param projection - Case projection read with all required capabilities.
 * @returns Committed resource and record id sets.
 */
export function committedCaseRecords(projection: PatentCaseProjection): CommittedCaseRecords {
  const readyCommitIds = new Set(projection.commits
    .filter(commit => commit.status === 'ready')
    .map(commit => String(commit.recordId)))
  const resourceIds = new Set<string>()
  const recordIds = new Set<string>()
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit' || !readyCommitIds.has(state.id)) continue
    for (const revision of state.record.body.revisions) resourceIds.add(String(revision.resourceId))
    for (const ref of state.record.body.recordRefs) recordIds.add(String(ref))
  }
  return { resourceIds, recordIds }
}
