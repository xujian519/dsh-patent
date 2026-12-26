/**
 * Path, identity, and digest validation shared by the workbench reader and writer.
 *
 * Case ids are single confined directory segments, figure ids and artifact refs
 * reject path syntax, and digests must be complete lowercase SHA-256 values.
 * @module @deepseek-ai/dsh-patent-workbench/validation
 */

import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type { WorkbenchCapability } from '@deepseek-ai/dsh-patent-core'
import { WorkbenchReadError } from './errors.ts'

/**
 * Validate a case id as one safe directory segment with no traversal.
 * @param caseId - Candidate case directory name.
 * @throws WorkbenchReadError with INVALID_CASE_ID when the value is not one safe segment.
 */
export function assertCaseId(caseId: string): void {
  const safe = typeof caseId === 'string'
    && caseId.length > 0
    && caseId.length <= 200
    && caseId.trim() === caseId
    && /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(caseId)
    && !caseId.includes('..')
  if (!safe) {
    throw new WorkbenchReadError(
      'INVALID_CASE_ID',
      `案号不合法：${JSON.stringify(caseId)}；只接受单段案卷目录名`,
    )
  }
}

/**
 * Validate a figure id as one safe identifier and reject path forms.
 * @param figureId - Candidate figure id.
 * @throws WorkbenchReadError with PATH_NOT_ALLOWED or INVALID_FIGURE_ID.
 */
export function assertFigureId(figureId: string): void {
  if (/[\\/]/.test(figureId) || figureId.includes('..') || figureId.includes('\0')) {
    throw new WorkbenchReadError('PATH_NOT_ALLOWED', `图 id 不允许包含路径片段：${JSON.stringify(figureId)}`)
  }
  if (typeof figureId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(figureId)) {
    throw new WorkbenchReadError('INVALID_FIGURE_ID', `图 id 不合法：${JSON.stringify(figureId)}`)
  }
}

/**
 * Validate an immutable drawing artifact reference.
 * @param ref - Candidate `drawing_artifact@<sha256>` reference.
 * @throws WorkbenchReadError with PATH_NOT_ALLOWED or INVALID_INPUT.
 */
export function assertArtifactRef(ref: string): void {
  if (/[\\/]/.test(ref) || ref.includes('..') || ref.includes('\0')) {
    throw new WorkbenchReadError('PATH_NOT_ALLOWED', `制品引用不允许包含路径片段：${JSON.stringify(ref)}`)
  }
  if (!/^drawing_artifact@[0-9a-f]{64}$/.test(ref)) {
    throw new WorkbenchReadError('INVALID_INPUT', `制品引用不合法：${JSON.stringify(ref)}`)
  }
}

/**
 * Validate a complete lowercase SHA-256 digest field.
 * @param value - Candidate digest.
 * @param label - Field name for diagnostics.
 * @throws WorkbenchReadError with INVALID_INPUT when the digest is malformed.
 */
export function assertSha256(value: string, label: string): void {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new WorkbenchReadError('INVALID_INPUT', `${label} 必须是 64 位小写十六进制摘要`)
  }
}

/**
 * Resolve a relative path inside one case directory.
 * @param path - Relative path to resolve.
 * @param caseDir - Confined case directory.
 * @param label - Field label for diagnostics.
 * @returns Absolute path inside `caseDir`.
 * @throws WorkbenchReadError with PATH_NOT_ALLOWED when the path escapes `caseDir`.
 */
export function confinedPath(path: string, caseDir: string, label: string): string {
  return resolveConfinedPath(path, caseDir, label, () => new WorkbenchReadError('PATH_NOT_ALLOWED', `${label} 越出案件目录`))
}

/**
 * Convert an unknown caught value to a message.
 * @param error - Caught value.
 * @returns Message text.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether a filesystem error means the path is absent.
 * @param error - Caught value.
 * @returns True for ENOENT errors.
 */
export function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/** Deployment-level feature flags exposed as workbench capabilities. */
export type WorkbenchCapabilityOptions = {
  /** Whether the D4 coverage-matrix endpoint is enabled. */
  readonly coverageMatrix?: boolean
  /** Whether formal mechanical structure solving is configured. */
  readonly mechanicalStructure?: boolean
  /** Whether formal mechanical assembly solving is configured. */
  readonly mechanicalAssembly?: boolean
}

/**
 * Build the capability list for one deployment; unavailable capabilities always carry a reason.
 * @param restrictedEdit - Whether restricted editing and revision approval are enabled.
 * @param options - Optional D4/formal mechanical deployment flags.
 * @returns Capability rows in stable display order.
 */
export function capabilitiesFor(
  restrictedEdit: boolean,
  options: WorkbenchCapabilityOptions = {},
): readonly WorkbenchCapability[] {
  return [
    { name: 'read-only', available: true },
    { name: 'cad-source-review-threads', available: true },
    restrictedEdit
      ? { name: 'restricted-edit', available: true }
      : { name: 'restricted-edit', available: false, reason: '受限标注编辑尚未启用' },
    { name: 'b3-reduced-copy-review', available: false, reason: '缩印预览仅作视觉辅助，工作台尚未接入正式缩印复核' },
    { name: 'b4-finished-document-review', available: false, reason: '尚未对照成品 DOCX 复核' },
    options.coverageMatrix === true
      ? { name: 'd4-coverage-matrix', available: true }
      : { name: 'd4-coverage-matrix', available: false, reason: '部署未启用技术特征覆盖矩阵' },
    options.mechanicalStructure === true
      ? { name: 'mechanical-structure', available: true }
      : { name: 'mechanical-structure', available: false, reason: '结构线稿正式图未在部署中启用' },
    options.mechanicalAssembly === true
      ? { name: 'mechanical-assembly', available: true }
      : { name: 'mechanical-assembly', available: false, reason: '装配图正式图未在部署中启用' },
    { name: 'electronic-delivery', available: false, reason: '工作台尚未接入电子交付核对' },
    { name: 'native-xml-delivery', available: false, reason: '原生 XML 输出尚未实现' },
  ]
}

/**
 * Derive human-readable limitation lines from unavailable capabilities.
 * @param capabilities - Capability rows.
 * @returns One line per unavailable capability with a reason.
 */
export function limitationsFor(capabilities: readonly WorkbenchCapability[]): readonly string[] {
  return capabilities.flatMap(capability =>
    capability.available || capability.reason === undefined ? [] : [capability.reason])
}
