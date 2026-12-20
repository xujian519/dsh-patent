import type {
  AdoptionAreaKind,
  AdoptionContentRole,
  AdoptionExclusionReason,
  AdoptionProjectKind,
} from './types.ts'

const BACKUP_PATTERN = /备份|backup|旧版/iu
const PROGRAM_ENVIRONMENT_DIRS: ReadonlySet<string> = new Set(['venv', 'node_modules', 'site-packages'])
const CACHE_DIRS: ReadonlySet<string> = new Set(['__pycache__', 'dist', 'build', '_build', '_索引'])
const TEMPORARY_DIRS: ReadonlySet<string> = new Set(['99-临时文件夹', '_box_xfer', 'tmp', 'temp'])
const RECEIVED_DIRS: ReadonlySet<string> = new Set(['00-交底书', '02-对比文件', '04-审查意见'])
const DRAFT_DIRS: ReadonlySet<string> = new Set(['04-撰写', '05-答复', '05-交付'])
const FIGURE_EXTENSIONS: ReadonlySet<string> = new Set(['svg', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'webp', 'drawio', 'pdir'])
const ARTIFACT_ROLES: ReadonlyMap<string, AdoptionContentRole> = new Map([
  ['drawing_artifact', 'figure'],
  ['figure_acceptance', 'figure'],
  ['figure_review', 'figure'],
  ['claims_draft', 'draft'],
  ['spec_draft', 'draft'],
  ['oa_previous_claims', 'draft'],
  ['oa_previous_claim_strategy', 'draft'],
  ['claim_strategy', 'analysis'],
  ['feature_table', 'analysis'],
  ['search_summary', 'analysis'],
  ['response_plan', 'analysis'],
  ['filing_review', 'analysis'],
])
const ANALYST_NAME_RE = /(?:分析|报告|评估|复核|检查|review|report|check|evaluation|analysis)/iu
const RECEIVED_NAME_RE = /(?:审查意见通知书|补正通知书|受理通知书|对比文件|官方来文|检索报告)/u
const DRAFT_NAME_RE = /(?:撰写|草稿|权利要求|说明书|摘要|答复|意见陈述|draft|claims?|specification)/iu
const PROJECT_OFFICE_ACTION_RE = /审查意见|答复|office.?action|(?:^|[^a-z])oa(?:[^a-z]|$)/u
const PROJECT_DRAFTING_RE = /撰写|drafting/u
const PROJECT_REEXAM_RE = /复审|无效|reexam|invalidat/u

/** Top-level names that are standard matter layouts for an explicitly scanned case directory. */
export const CANDIDATE_LAYOUT_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  '00-交底书',
  '01-检索',
  '02-对比文件',
  '03-分析',
  '04-撰写',
  '05-答复',
  '05-交付',
  '99-知识库',
  '02-复审无效',
  '02-无效诉讼',
  '04-审查意见',
])

/**
 * Decide whether one child directory is excluded from adoption by the default policy.
 * @param relativeParts - Path components relative to the scan root.
 * @returns Exclusion reason, or `undefined` when the directory is scanned.
 */
export function exclusionReasonForDirectory(relativeParts: readonly string[]): AdoptionExclusionReason | undefined {
  const lower = relativeParts.map(part => part.toLowerCase())
  if (lower.includes('_patent-case')) return 'active-case-package'
  if (relativeParts.some(part => BACKUP_PATTERN.test(part))) return 'backup'
  if (relativeParts.some(part => part.startsWith('.'))) return 'hidden'
  if (relativeParts.length === 1 && lower[0] === 'data') return 'program-environment'
  if (lower.some(part => PROGRAM_ENVIRONMENT_DIRS.has(part))) return 'program-environment'
  if (lower.some(part => CACHE_DIRS.has(part))) return 'cache'
  if (lower.some(part => TEMPORARY_DIRS.has(part))) return 'temporary'
  return undefined
}

/**
 * Suggest a content role from one candidate-relative file path; the result is a preview hint only.
 * @param relativePath - POSIX relative path of an included file.
 * @returns Content role hypothesis.
 */
export function classifyAdoptionContentRole(relativePath: string): AdoptionContentRole {
  const slash = relativePath.lastIndexOf('/')
  const name = slash === -1 ? relativePath : relativePath.slice(slash + 1)
  if (name === '') return 'unknown'
  const parent = slash === -1 ? '' : relativePath.slice(0, slash)
  const parentParts = parent === '' ? [] : parent.split('/')
  const lowerName = name.toLowerCase()
  const lowerParent = parentParts.map(part => part.toLowerCase())

  if (lowerName === '_matter-log.md' || lowerName === 'workbench-case.json' || lowerParent.includes('workflow-runs')) {
    return 'workflow-record'
  }
  if (lowerParent.includes('artifacts')) {
    if (lowerName === 'index.json') return 'workflow-record'
    const at = lowerName.indexOf('@')
    const artifactName = at === -1 ? lowerName : lowerName.slice(0, at)
    return ARTIFACT_ROLES.get(artifactName) ?? 'workflow-record'
  }
  if (lowerParent.some(part => part === 'figure-sources' || part === 'figures' || part.includes('附图'))) {
    return 'figure'
  }
  if (lowerParent.includes('01-检索')) {
    return ANALYST_NAME_RE.test(lowerName) ? 'analysis' : 'received-original'
  }
  if (lowerParent.includes('03-分析')) return 'analysis'
  if (lowerParent.some(part => RECEIVED_DIRS.has(part))) return 'received-original'
  if (RECEIVED_NAME_RE.test(name)) return 'received-original'
  const dot = lowerName.lastIndexOf('.')
  const extension = dot === -1 ? '' : lowerName.slice(dot + 1)
  if (FIGURE_EXTENSIONS.has(extension)) return 'figure'
  if (lowerParent.some(part => DRAFT_DIRS.has(part))) return 'draft'
  if (ANALYST_NAME_RE.test(name)) return 'analysis'
  if (DRAFT_NAME_RE.test(name)) return 'draft'
  return 'unknown'
}

/**
 * Suggest a project kind from one legacy directory name; the caller still requires user confirmation.
 * @param name - Directory basename.
 * @returns Project kind hypothesis, or `undefined` when the name does not identify one.
 */
export function projectKindForDirectory(name: string): AdoptionProjectKind | undefined {
  const lower = name.toLowerCase()
  if (PROJECT_REEXAM_RE.test(lower)) return 'reexamination-or-invalidation'
  if (PROJECT_OFFICE_ACTION_RE.test(lower)) return 'office-action-response'
  if (PROJECT_DRAFTING_RE.test(lower)) return 'application-drafting'
  if (lower === 'figure-sources' || lower === 'figures') return 'figure-workbench'
  return undefined
}

/**
 * Suggest a candidate area kind from path and directory hints.
 * @param candidateRelativePath - POSIX path of the candidate relative to the scanned root.
 * @param childDirectories - Top-level directory names containing candidate files.
 * @param hasWorkbenchManifest - Whether the candidate carries `workbench-case.json`.
 * @returns Area kind hypothesis requiring user confirmation.
 */
export function classifyCandidateAreaKind(
  candidateRelativePath: string,
  childDirectories: ReadonlySet<string>,
  hasWorkbenchManifest: boolean,
): AdoptionAreaKind {
  const parts = candidateRelativePath === '' ? [] : candidateRelativePath.split('/')
  if (parts.includes('02-复审无效') || parts.includes('02-无效诉讼')) return 'reexamination-or-invalidation'
  if (parts.includes('04-审查意见')) return 'office-action'
  if (hasWorkbenchManifest) return 'figure-workbench'
  if (childDirectories.has('04-撰写') || childDirectories.has('05-答复') || childDirectories.has('05-交付')) {
    return 'authored-work'
  }
  return 'generic'
}
