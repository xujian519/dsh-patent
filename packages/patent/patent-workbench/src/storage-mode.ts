/**
 * Workbench storage-mode vocabulary and per-call effective mode resolution.
 *
 * Deployment configuration selects `legacy`, `managed`, or `device`; a call's
 * effective mode is only `legacy` or `managed`. `device` follows the durable
 * workspace confirmation (`legacy` or `managed-local`) owned by `dsh-patent-case`.
 * @module @deepseek-ai/dsh-patent-workbench/storage-mode
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { isLegacyWorkspaceMode, type CaseWorkspaceMode } from '@deepseek-ai/dsh-patent-case/protocol'

/** Deployment-configured workbench storage selector. */
export type WorkbenchConfigMode = 'legacy' | 'managed' | 'device'

/** Validated deployment storage configuration after schema resolution. */
export type WorkbenchStorageConfig =
  | { readonly mode: 'legacy' }
  | { readonly mode: 'managed'; readonly workspaceRoot: string }
  | { readonly mode: 'device'; readonly workspaceRoot: string }

/** Effective storage mode selected for one workbench call. */
export type WorkbenchEffectiveStorage =
  | { readonly mode: 'legacy' }
  | { readonly mode: 'managed'; readonly workspaceRoot: string }

/**
 * Resolve one effective storage mode from deployment configuration and device confirmation.
 * @param config - Validated deployment storage configuration.
 * @param storedWorkspaceMode - Durable workspace mode read for `device`; ignored otherwise.
 * @returns Legacy or managed effective storage for the call.
 */
export function resolveWorkbenchStorage(
  config: WorkbenchStorageConfig,
  storedWorkspaceMode?: CaseWorkspaceMode,
): WorkbenchEffectiveStorage {
  if (config.mode === 'legacy') return { mode: 'legacy' }
  if (config.mode === 'managed') return { mode: 'managed', workspaceRoot: config.workspaceRoot }
  if (storedWorkspaceMode === undefined) {
    throw new HarnessError('patent-workbench 在 device 模式下必须读取工作目录模式', 'INVALID_CONFIG')
  }
  return isLegacyWorkspaceMode(storedWorkspaceMode)
    ? { mode: 'legacy' }
    : { mode: 'managed', workspaceRoot: config.workspaceRoot }
}
