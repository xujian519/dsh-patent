import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { projectKindForDirectory } from './classification.ts'
import { compareText } from './stats.ts'
import type { AdoptionPreviewId, AdoptionProjectKind } from './types.ts'

/** One candidate-relative file considered when grouping project hints. */
export interface ProjectGroupFile {
  readonly candidateRelativePath: string
}

/** One inferred project grouping and its exact files; hints still require user confirmation. */
export interface AdoptionProjectGroup<F extends ProjectGroupFile = ProjectGroupFile> {
  readonly previewId: AdoptionPreviewId
  readonly kind: AdoptionProjectKind
  readonly projectPath: string
  readonly files: readonly F[]
}

function projectPreviewId(
  candidateId: AdoptionPreviewId,
  kind: AdoptionProjectKind,
  projectPath: string,
): AdoptionPreviewId {
  const hash = createHash('sha256')
  hash.update('patent-case-adoption/project/v1\0')
  hash.update(candidateId)
  hash.update('\0')
  hash.update(kind)
  hash.update('\0')
  hash.update(projectPath)
  return brandString<AdoptionPreviewId>(`preview_${hash.digest('hex').slice(0, 16)}`)
}

function firstProjectPart(parts: readonly string[]): { readonly kind: AdoptionProjectKind; readonly projectPath: string } | undefined {
  for (let index = 0; index < parts.length; index += 1) {
    const kind = projectKindForDirectory(parts[index] as string)
    if (kind !== undefined) return { kind, projectPath: parts.slice(0, index + 1).join('/') }
  }
  return undefined
}

function candidatePathParts(candidateRel: string): readonly string[] {
  return candidateRel === '' ? [] : candidateRel.split('/')
}

function projectMatchForFile(
  candidateRelativePath: string,
): { readonly kind: AdoptionProjectKind; readonly projectPath: string } | undefined {
  const slash = candidateRelativePath.lastIndexOf('/')
  if (slash === -1) return undefined
  return firstProjectPart(candidateRelativePath.slice(0, slash).split('/'))
}

/**
 * Group candidate files into the project hints shown by the adoption preview.
 * @param ownedFiles - Files owned by one candidate, in deterministic path order.
 * @param candidateRel - Candidate location relative to its scanned root.
 * @param candidateId - Anonymous preview id of the owning candidate.
 * @param hasManifest - Whether the candidate root directly carries `workbench-case.json`.
 * @returns Project groups with stable preview ids; files without a project hint belong to the shared group.
 */
export function projectGroupsOf<F extends ProjectGroupFile>(
  ownedFiles: readonly F[],
  candidateRel: string,
  candidateId: AdoptionPreviewId,
  hasManifest: boolean,
): readonly AdoptionProjectGroup<F>[] {
  const candidateMatch = firstProjectPart(candidatePathParts(candidateRel))
  if (candidateMatch !== undefined) {
    return [{
      previewId: projectPreviewId(candidateId, candidateMatch.kind, candidateMatch.projectPath),
      kind: candidateMatch.kind,
      projectPath: candidateMatch.projectPath,
      files: ownedFiles,
    }]
  }
  if (ownedFiles.length === 0) return []
  const groups = new Map<string, { readonly kind: AdoptionProjectKind; readonly projectPath: string; readonly files: F[] }>()
  for (const file of ownedFiles) {
    const match = projectMatchForFile(file.candidateRelativePath)
    let kind: AdoptionProjectKind
    let projectPath: string
    if (match === undefined) {
      kind = hasManifest ? 'figure-workbench' : 'shared'
      projectPath = ''
    } else {
      kind = match.kind
      projectPath = match.projectPath
    }
    const key = `${kind}\0${projectPath}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { kind, projectPath, files: [file] })
    else group.files.push(file)
  }
  return [...groups.values()]
    .sort((left, right) => compareText(`${left.kind}\0${left.projectPath}`, `${right.kind}\0${right.projectPath}`))
    .map(group => ({
      previewId: projectPreviewId(candidateId, group.kind, group.projectPath),
      kind: group.kind,
      projectPath: group.projectPath,
      files: group.files,
    }))
}
