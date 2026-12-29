/**
 * 部署工作区根与输出路径解析，供组合入口与各能力域共用。
 * @module @deepseek-ai/dsh-patent-tools/wiring/paths
 */

import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { PatentToolError } from '../error.ts'
import type { Config } from '../config.ts'

/**
 * Absolute workspace root published by the deployment on `ctx.sandboxPolicy`.
 * The service's own cwd fallback is a deployment choice (`workspaceRoot` in
 * cordis.yml). This package does not read `process.cwd()` when that value is absent.
 * @param ctx - registrant context.
 * @returns the absolute root, or `undefined` when the service did not publish one.
 * @throws PatentToolError `setup_required` when the published root is not absolute.
 */
export function deploymentWorkspaceRoot(ctx: Context): string | undefined {
  // sandbox-policy is outside this package's project references, so the key stays a string.
  const key: string = 'sandboxPolicy'
  const policy = ctx.get(key) as { readonly workspaceRoot?: string } | undefined
  const root = policy?.workspaceRoot
  if (typeof root !== 'string' || root === '') return undefined
  if (!isAbsolute(root)) {
    throw new PatentToolError(
      'setup_required',
      '工作区根必须是绝对路径（sandboxPolicy.workspaceRoot）。不会改用进程目录。',
      { workspaceRoot: root },
    )
  }
  return root
}

/**
 * Resolve one patent output path.
 * An absolute Config value is used as given. A relative value, and the default
 * when Config omits the field, join the deployment workspace root.
 * @param configured - Config value, when the deployment set one.
 * @param relative - path used when Config omits the field.
 * @param root - absolute workspace root, when the deployment published one.
 * @param label - Config field name named in the load error.
 * @returns the absolute output path.
 * @throws PatentToolError `setup_required` when the path is not absolute and no workspace root is published.
 */
export function resolveOutputPath(
  configured: string | undefined,
  relative: string,
  root: string | undefined,
  label: string,
): string {
  // 空白值按未配置处理：`resolve(root, '')` 会得到工作区根，把索引与产物写到
  // 根目录而不是各自的默认子目录。
  const value = configured?.trim() === '' ? undefined : configured
  if (value !== undefined && isAbsolute(value)) return value
  if (root === undefined) {
    throw new PatentToolError(
      'setup_required',
      `未配置 ${label} 的绝对路径，且部署没有工作区根（sandboxPolicy.workspaceRoot）。不会写入进程目录。`,
      { path: label },
    )
  }
  return resolve(root, value ?? relative)
}

/**
 * True when any of the five output paths still needs the deployment workspace root.
 * @param config - plugin config.
 * @returns true when at least one output path is unset or relative.
 */
export function outputPathsNeedWorkspace(config: Config): boolean {
  const pending = [config.noteDir, config.figureIndexFile, config.figureNumeralsFile, config.chemistryIndexFile]
  if (config.figureOutputDir !== undefined) pending.push(config.figureOutputDir)
  return pending.some(value => value === undefined || !isAbsolute(value))
}
