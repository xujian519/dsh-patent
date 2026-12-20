import { resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { dshHomePath, expandHomePath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { PatentCaseProtocolError } from './error.ts'

/** Deployment configuration for case-package storage and device-local operation state. */
export interface Config {
  /** Absolute or tilde-expanded application-private root shared by official hosts. */
  readonly deviceRoot?: string
  /** Authorized local workspace roots that may contain immutable case packages. */
  readonly workspaces: string[]
}

/** Configuration with every deployment choice resolved. */
export interface ResolvedConfig {
  readonly deviceRoot: string
  readonly workspaces: readonly string[]
}

/** Validated plugin configuration. */
export const Config: z<Partial<Config>, Config> = z.object({
  deviceRoot: z.string().min(1),
  workspaces: z.array(z.string().min(1)).default([]),
})

/**
 * Resolve the shared device root once before constructing the service.
 * @param config - Validated plugin configuration.
 * @returns Absolute device root and deduplicated absolute workspace roots.
 */
export function resolvePatentCaseConfig(config: Partial<Config> = {}): ResolvedConfig {
  if (config.deviceRoot !== undefined && config.deviceRoot.trim().length === 0) {
    throw new HarnessError('deviceRoot 不能为空或仅包含空白字符', 'INVALID_CONFIG')
  }
  const configuredWorkspaces = config.workspaces ?? []
  if (configuredWorkspaces.some(path => path.trim().length === 0)) {
    throw new HarnessError('workspaces 不能包含空白目录', 'INVALID_CONFIG')
  }
  return {
    deviceRoot: config.deviceRoot === undefined
      ? dshHomePath('patent-case', 'device')
      : resolve(expandHomePath(config.deviceRoot)),
    workspaces: [...new Set(configuredWorkspaces.map(path => resolve(expandHomePath(path))))],
  }
}

/**
 * Resolve one caller-supplied workspace path to an absolute normalized path.
 * @param workspaceRoot - Absolute or tilde-expanded workspace path.
 * @returns Absolute normalized workspace path without checking the configured whitelist.
 */
export function normalizeWorkspacePath(workspaceRoot: string): string {
  return resolve(expandHomePath(workspaceRoot))
}

/**
 * Verify that one local path is in the configured workspace whitelist.
 * @param config - Resolved deployment configuration.
 * @param workspaceRoot - Caller-supplied workspace path.
 * @returns Canonical configured workspace path.
 */
export function authorizeWorkspace(config: ResolvedConfig, workspaceRoot: string): string {
  const normalized = normalizeWorkspacePath(workspaceRoot)
  if (!config.workspaces.includes(normalized)) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `工作目录 ${normalized} 未获授权`)
  }
  return normalized
}
