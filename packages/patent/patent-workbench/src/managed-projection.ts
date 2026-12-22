/** Project-aware selection of one committed managed workbench projection resource. */

import { APPLICATION_PROJECT_RECORD_TYPE } from '@deepseek-ai/dsh-patent-core'
import type { ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type { PatentCaseProjection, ResourceProjection } from '@deepseek-ai/dsh-patent-case'
import { WorkbenchReadError } from './errors.ts'
import { committedCaseRecords } from './managed-commit-index.ts'

const WORKBENCH_PROJECTION_DOMAIN_TYPE = 'patent.figure.workbench'

function matchesProjectionRecord(
  state: PatentCaseProjection['records'][number],
  projectId: ProjectId | undefined,
): boolean {
  if (state.status === 'invalid' || state.record.kind !== 'case.resource') return false
  const body = state.record.body
  if (body.domainType !== WORKBENCH_PROJECTION_DOMAIN_TYPE) return false
  if (projectId === undefined) return body.scope === 'shared'
  return body.scope === 'project' && body.projectId === projectId
}

function matchesProjectionResource(
  resource: ResourceProjection,
  projectId: ProjectId | undefined,
): boolean {
  if (resource.domainType !== WORKBENCH_PROJECTION_DOMAIN_TYPE) return false
  if (projectId === undefined) return resource.scope === 'shared'
  return resource.scope === 'project' && resource.projectId === projectId
}

function hasKnownProject(projection: PatentCaseProjection, projectId: ProjectId): boolean {
  const committed = committedCaseRecords(projection)
  if (projection.resources.some(resource => resource.scope === 'project' && resource.projectId === projectId
    && committed.resourceIds.has(String(resource.resourceId)))) {
    return true
  }
  return projection.records.some(state => state.status === 'valid'
    && state.record.kind === APPLICATION_PROJECT_RECORD_TYPE
    && committed.recordIds.has(state.id)
    && state.record.body['projectId'] === projectId)
}

function ambiguityCode(projectId: ProjectId | undefined): 'ARTIFACT_UNREADABLE' | 'PROJECT_AMBIGUOUS' {
  return projectId === undefined ? 'ARTIFACT_UNREADABLE' : 'PROJECT_AMBIGUOUS'
}

/**
 * Select the sole committed workbench projection for one shared or project scope.
 * @param projection - Case projection read with all application capabilities.
 * @param projectId - Selected project, or undefined for the shared compatibility projection.
 * @param caseDir - Stable MatterId used in diagnostics.
 * @returns The selected projection resource with a non-empty head set.
 */
export function selectManagedProjectionResource(
  projection: PatentCaseProjection,
  projectId: ProjectId | undefined,
  caseDir: string,
): ResourceProjection {
  if (projectId !== undefined && !hasKnownProject(projection, projectId)) {
    throw new WorkbenchReadError('PROJECT_NOT_FOUND', `受管案件 ${caseDir} 不存在项目 ${String(projectId)}`)
  }
  const projectionResources = projection.resources.filter(item => matchesProjectionResource(item, projectId))
  if (projectionResources.length === 0) {
    if (projection.records.some(state => state.status === 'unsupported'
      && matchesProjectionRecord(state, projectId))) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '受管图面投影需要当前宿主不支持的能力', {
        patentCaseCode: 'FORMAT_UNSUPPORTED',
      })
    }
    if (projection.records.some(state => state.status === 'valid'
      && matchesProjectionRecord(state, projectId))) {
      throw new WorkbenchReadError(ambiguityCode(projectId), `受管案件 ${caseDir} 的图面投影资源定义不唯一`)
    }
    if (projectId === undefined && projection.resources.some(resource =>
      resource.domainType === WORKBENCH_PROJECTION_DOMAIN_TYPE
      && resource.scope === 'project'
      && resource.heads.length > 0)) {
      throw new WorkbenchReadError('PROJECT_REQUIRED', `受管案件 ${caseDir} 的图面投影需要显式项目引用`)
    }
    throw new WorkbenchReadError('CASE_NOT_FOUND', `受管案件 ${caseDir} 尚无已提交的图面投影`)
  }
  if (projectionResources.length !== 1) {
    throw new WorkbenchReadError(
      ambiguityCode(projectId),
      `受管案件 ${caseDir} 存在多个图面投影资源，需先解决分支`,
    )
  }
  const resource = projectionResources[0] as ResourceProjection
  if (resource.heads.length === 0) {
    const unsupportedRevision = projection.records.some(state => state.status === 'unsupported'
      && state.record.kind === 'case.revision'
      && state.record.body.resourceId === resource.resourceId)
    if (unsupportedRevision) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '受管图面投影需要当前宿主不支持的能力', {
        patentCaseCode: 'FORMAT_UNSUPPORTED',
      })
    }
    throw new WorkbenchReadError('CASE_NOT_FOUND', `受管案件 ${caseDir} 尚无已提交的图面投影`)
  }
  if (resource.requiresResolution) {
    throw new WorkbenchReadError(
      ambiguityCode(projectId),
      `受管案件 ${caseDir} 存在多个生效图面投影，需先解决分支`,
    )
  }
  return resource
}
