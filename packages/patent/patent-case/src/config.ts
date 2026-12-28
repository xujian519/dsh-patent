import { resolve, sep } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { dshHomePath, expandHomePath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { PatentCaseProtocolError } from './error.ts'
import { resolveWorkspaceRoot, workspaceIdentityKey } from './workspace-identity.ts'

/** Explicit byte and entry budgets enforced before case-package reads allocate memory. */
export interface CasePackageLimits {
  /** Maximum bytes accepted for one immutable object. */
  readonly maxObjectBytes: number
  /** Maximum UTF-8 bytes accepted for one record file. */
  readonly maxRecordBytes: number
  /** Maximum total bytes read across one case package snapshot. */
  readonly maxSnapshotBytes: number
  /** Maximum directory entries and files observed across one snapshot. */
  readonly maxSnapshotEntries: number
}

/** Default case-package limits used when a deployment omits explicit budgets. */
export const DEFAULT_CASE_PACKAGE_LIMITS: CasePackageLimits = Object.freeze({
  maxObjectBytes: 64 * 1024 * 1024,
  maxRecordBytes: 4 * 1024 * 1024,
  maxSnapshotBytes: 256 * 1024 * 1024,
  maxSnapshotEntries: 10_000,
})

/** Deployment configuration for case-package storage and device-local operation state. */
export interface Config {
  /** Absolute or tilde-expanded application-private root shared by official hosts. */
  readonly deviceRoot?: string
  /** Authorized local workspace roots that may contain immutable case packages. */
  readonly workspaces: string[]
  /** Parent directories that may receive case and exchange exports; defaults to `workspaces` when omitted or empty. */
  readonly exportRoots?: string[]
  /** Maximum bytes accepted for one immutable object. */
  readonly maxObjectBytes?: number
  /** Maximum UTF-8 bytes accepted for one record file. */
  readonly maxRecordBytes?: number
  /** Maximum total bytes read across one case package snapshot. */
  readonly maxSnapshotBytes?: number
  /** Maximum directory entries and files observed across one snapshot. */
  readonly maxSnapshotEntries?: number
}

/** Configuration with every deployment choice resolved. */
export interface ResolvedConfig extends CasePackageLimits {
  readonly deviceRoot: string
  readonly workspaces: readonly string[]
  readonly exportRoots: readonly string[]
}

/** Validated plugin configuration. */
export const Config: z<Partial<Config>, Config> = z.object({
  deviceRoot: z.string().min(1),
  workspaces: z.array(z.string().min(1)).default([]),
  exportRoots: z.array(z.string().min(1)),
  maxObjectBytes: z.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_CASE_PACKAGE_LIMITS.maxObjectBytes),
  maxRecordBytes: z.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_CASE_PACKAGE_LIMITS.maxRecordBytes),
  maxSnapshotBytes: z.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_CASE_PACKAGE_LIMITS.maxSnapshotBytes),
  maxSnapshotEntries: z.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_CASE_PACKAGE_LIMITS.maxSnapshotEntries),
})

/**
 * Resolve the shared device root once before constructing the service.
 * @param config - Validated plugin configuration.
 * @returns Absolute device root and deduplicated canonical workspace roots.
 */
export function resolvePatentCaseConfig(config: Partial<Config> = {}): ResolvedConfig {
  if (config.deviceRoot !== undefined && config.deviceRoot.trim().length === 0) {
    throw new HarnessError('deviceRoot 不能为空或仅包含空白字符', 'INVALID_CONFIG')
  }
  const configuredWorkspaces = config.workspaces ?? []
  if (configuredWorkspaces.some(path => path.trim().length === 0)) {
    throw new HarnessError('workspaces 不能包含空白目录', 'INVALID_CONFIG')
  }
  const seen = new Set<string>()
  const workspaces: string[] = []
  for (const path of configuredWorkspaces) {
    const canonical = resolveWorkspaceRoot(path)
    const identity = workspaceIdentityKey(canonical)
    if (seen.has(identity)) continue
    seen.add(identity)
    workspaces.push(canonical)
  }
  for (const key of ['maxObjectBytes', 'maxRecordBytes', 'maxSnapshotBytes', 'maxSnapshotEntries'] as const) {
    const value = config[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
      throw new HarnessError(`${key} 必须为正整数`, 'INVALID_CONFIG')
    }
  }
  const configuredExportRoots = config.exportRoots
  if (configuredExportRoots?.some(path => path.trim().length === 0) === true) {
    throw new HarnessError('exportRoots 不能包含空白目录', 'INVALID_CONFIG')
  }
  const configuredExportList = configuredExportRoots !== undefined && configuredExportRoots.length > 0
    ? configuredExportRoots
    : workspaces
  const exportSeen = new Set<string>()
  const exportRoots: string[] = []
  for (const path of configuredExportList) {
    const canonical = resolveWorkspaceRoot(path)
    const identity = workspaceIdentityKey(canonical)
    if (exportSeen.has(identity)) continue
    exportSeen.add(identity)
    exportRoots.push(canonical)
  }
  return {
    deviceRoot: config.deviceRoot === undefined
      ? dshHomePath('patent-case', 'device')
      : resolve(expandHomePath(config.deviceRoot)),
    workspaces,
    exportRoots,
    maxObjectBytes: config.maxObjectBytes ?? DEFAULT_CASE_PACKAGE_LIMITS.maxObjectBytes,
    maxRecordBytes: config.maxRecordBytes ?? DEFAULT_CASE_PACKAGE_LIMITS.maxRecordBytes,
    maxSnapshotBytes: config.maxSnapshotBytes ?? DEFAULT_CASE_PACKAGE_LIMITS.maxSnapshotBytes,
    maxSnapshotEntries: config.maxSnapshotEntries ?? DEFAULT_CASE_PACKAGE_LIMITS.maxSnapshotEntries,
  }
}

/**
 * Resolve one caller-supplied workspace path to its physical root.
 * Symbolic-link aliases and Windows case variants collapse onto the same directory.
 * @param workspaceRoot - Absolute or tilde-expanded workspace path.
 * @returns Canonical workspace root without checking the configured whitelist.
 */
export function normalizeWorkspacePath(workspaceRoot: string): string {
  return resolveWorkspaceRoot(workspaceRoot)
}

/**
 * Verify that one local path is in the configured workspace whitelist.
 * @param config - Resolved deployment configuration.
 * @param workspaceRoot - Caller-supplied workspace path.
 * @returns Canonical configured workspace path.
 */
export function authorizeWorkspace(config: ResolvedConfig, workspaceRoot: string): string {
  const normalized = normalizeWorkspacePath(workspaceRoot)
  const identity = workspaceIdentityKey(normalized)
  const configured = config.workspaces.find(workspace => workspaceIdentityKey(workspace) === identity)
  if (configured === undefined) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `工作目录 ${normalized} 未获授权`)
  }
  return configured
}

/**
 * Resolve one export destination and require its physical path to stay inside a configured export root.
 * @param config - Resolved deployment configuration.
 * @param destinationDirectory - Caller-supplied new export directory.
 * @returns Canonical physical destination path.
 */
export function authorizeExportDestination(config: ResolvedConfig, destinationDirectory: string): string {
  if (destinationDirectory.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '导出目标目录不能为空')
  }
  const destination = resolveWorkspaceRoot(destinationDirectory)
  const destinationKey = workspaceIdentityKey(destination)
  const allowed = config.exportRoots.some((root) => {
    const rootKey = workspaceIdentityKey(root)
    return destinationKey === rootKey || destinationKey.startsWith(rootKey.endsWith(sep) ? rootKey : `${rootKey}${sep}`)
  })
  if (!allowed) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `导出目标 ${destination} 未在配置的导出根内`)
  }
  return destination
}
