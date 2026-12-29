/**
 * Workspace storage-mode vocabulary shared by case services and protocol helpers.
 * @module @deepseek-ai/dsh-patent-case/workspace-mode-vocabulary
 */

/** Legacy directory-backed workspace storage mode. */
export const LEGACY_WORKSPACE_MODE = 'legacy' as const

/** Device-confirmed managed-local workspace storage mode. */
export const MANAGED_LOCAL_WORKSPACE_MODE = 'managed-local' as const

/** Storage mode selected for one authorized workspace on this device. */
export type CaseWorkspaceMode = typeof LEGACY_WORKSPACE_MODE | typeof MANAGED_LOCAL_WORKSPACE_MODE

/**
 * Whether one workspace mode keeps legacy directory storage.
 * @param mode - Stored workspace mode.
 * @returns True for the legacy mode.
 */
export function isLegacyWorkspaceMode(mode: CaseWorkspaceMode): boolean {
  return mode === LEGACY_WORKSPACE_MODE
}

/**
 * Whether one workspace mode uses managed-local case packages.
 * @param mode - Stored workspace mode.
 * @returns True for the managed-local mode.
 */
export function isManagedLocalWorkspaceMode(mode: CaseWorkspaceMode): boolean {
  return mode === MANAGED_LOCAL_WORKSPACE_MODE
}
