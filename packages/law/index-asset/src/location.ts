/**
 * Shared location helpers for packaged law-index assets.
 * @module @deepseek-ai/dsh-index-asset/location
 */

import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Resolve an explicit asset directory override or fall back to the packaged directory.
 * @param override - Optional caller-provided directory; blank values use the packaged directory.
 * @param packaged - Packaged directory URL resolved relative to the calling module.
 * @returns Absolute asset directory path.
 */
export function resolveIndexAssetDir(override: string | undefined, packaged: URL): string {
  return override !== undefined && override.trim() !== ''
    ? resolve(override)
    : fileURLToPath(packaged)
}

/**
 * List a law-index directory's `.yaml` files in deterministic sorted order.
 * @param dir - Law-index directory.
 * @returns Absolute `.yaml` file paths sorted by file name.
 */
export function listIndexYamlFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter(entry => entry.endsWith('.yaml'))
    .sort()
    .map(entry => resolve(dir, entry))
}
