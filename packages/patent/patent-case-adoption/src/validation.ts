import { ADOPTION_EXCLUSION_REASONS } from './constants.ts'
import type { AdoptionScanResult, AdoptionScanValidation } from './types.ts'

/**
 * Check that a preview report's file, byte, dedup, project, reference, and exclusion counts reconcile.
 * @param result - Complete adoption scan report to inspect without modifying it.
 * @returns Whether every invariant holds and the exact failures found.
 */
export function validateAdoptionScanResult(result: AdoptionScanResult): AdoptionScanValidation {
  const failures: string[] = []
  if (result.candidateCount !== result.preview.length) {
    failures.push('candidateCount 与 preview 条数不一致')
  }
  let previewFiles = 0
  let previewBytes = 0
  let previewUniqueFiles = 0
  let previewUniqueBytes = 0
  let previewDuplicateFiles = 0
  let previewDuplicateBytes = 0
  for (const candidate of result.preview) {
    previewFiles += candidate.files
    previewBytes += candidate.bytes
    previewUniqueFiles += candidate.uniqueFiles
    previewUniqueBytes += candidate.uniqueBytes
    previewDuplicateFiles += candidate.duplicateFiles
    previewDuplicateBytes += candidate.duplicateBytes
    if (candidate.files !== candidate.uniqueFiles + candidate.duplicateFiles) {
      failures.push(`候选 ${candidate.previewId} 文件数未按去重闭合`)
    }
    if (candidate.bytes !== candidate.uniqueBytes + candidate.duplicateBytes) {
      failures.push(`候选 ${candidate.previewId} 字节数未按去重闭合`)
    }
    let hintFiles = 0
    let hintBytes = 0
    for (const hint of candidate.projectHints) {
      hintFiles += hint.files
      hintBytes += hint.bytes
    }
    if (hintFiles !== candidate.files) {
      failures.push(`候选 ${candidate.previewId} 项目提示文件数未闭合`)
    }
    if (hintBytes !== candidate.bytes) {
      failures.push(`候选 ${candidate.previewId} 项目提示字节数未闭合`)
    }
    if (candidate.artifactRefs.total !== candidate.artifactRefs.found + candidate.artifactRefs.missing) {
      failures.push(`候选 ${candidate.previewId} 产物引用数未闭合`)
    }
    if (candidate.supersedeRefs.total !== candidate.supersedeRefs.found + candidate.supersedeRefs.missing) {
      failures.push(`候选 ${candidate.previewId} 取代引用数未闭合`)
    }
  }
  if (result.unassigned.files !== result.unassigned.uniqueFiles + result.unassigned.duplicateFiles) {
    failures.push('未归属文件数未按去重闭合')
  }
  if (result.unassigned.bytes !== result.unassigned.uniqueBytes + result.unassigned.duplicateBytes) {
    failures.push('未归属字节数未按去重闭合')
  }
  if (previewFiles + result.unassigned.files !== result.space.includedFiles) {
    failures.push('预览与未归属文件总数不等于纳入文件数')
  }
  if (previewBytes + result.unassigned.bytes !== result.space.includedBytes) {
    failures.push('预览与未归属字节总数不等于纳入字节数')
  }
  if (previewUniqueFiles + result.unassigned.uniqueFiles !== result.space.estimatedObjectFiles) {
    failures.push('按案去重文件数未闭合')
  }
  if (previewUniqueBytes + result.unassigned.uniqueBytes !== result.space.estimatedObjectBytes) {
    failures.push('按案去重字节数未闭合')
  }
  if (previewDuplicateFiles + result.unassigned.duplicateFiles !== result.space.duplicateFiles) {
    failures.push('重复文件数未闭合')
  }
  if (previewDuplicateBytes + result.unassigned.duplicateBytes !== result.space.duplicateBytes) {
    failures.push('重复字节数未闭合')
  }
  if (result.space.estimatedObjectBytes !== result.space.workspaceUniqueBytes + result.space.crossCaseDuplicateBytes) {
    failures.push('跨案重复字节口径未闭合')
  }
  let excludedDirectories = 0
  let excludedFiles = 0
  let excludedBytes = 0
  for (const reason of ADOPTION_EXCLUSION_REASONS) {
    const counts = result.exclusions.reasons[reason]
    excludedDirectories += counts.directories
    excludedFiles += counts.files
    excludedBytes += counts.bytes
  }
  if (excludedDirectories !== result.exclusions.directories) {
    failures.push('排除目录总数未闭合')
  }
  if (excludedFiles !== result.exclusions.files) {
    failures.push('排除文件总数未闭合')
  }
  if (excludedBytes !== result.exclusions.bytes) {
    failures.push('排除字节总数未闭合')
  }
  return { passed: failures.length === 0, failures }
}
