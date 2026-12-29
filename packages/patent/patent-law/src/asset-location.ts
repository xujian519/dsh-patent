/**
 * Locate the packaged law-baseline assets.
 *
 * The index ships inside the package (`assets/law/`) and resolves relative to
 * this module, so both the source tree and the built `lib/` bundle read the same
 * directory. An explicit directory replaces the packaged one and must mirror its
 * layout.
 * @module @deepseek-ai/dsh-patent-law/asset-location
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listIndexYamlFiles, resolveIndexAssetDir } from '@deepseek-ai/dsh-index-asset'

const ASSETS_LAW_URL = new URL('../assets/law/', import.meta.url)
const ASSETS_LINEAGE_URL = new URL('../assets/lineage/', import.meta.url)

/** Packaged law-index file names, one per law document. */
export const LAW_FILE_NAMES = [
  'cn-patent-law.yaml',
  'cn-implementing-regulations.yaml',
  'cn-examination-guidelines.yaml',
] as const

/** Packaged statute-lineage snapshot file name. */
export const LAW_LINEAGE_FILE_NAME = 'cn-patent-law-lineage.yaml'

/**
 * Directory holding the law-index assets: the explicit override when given
 * (resolved against the process working directory), otherwise the packaged one.
 * @param baselineDir - optional directory override.
 * @returns the absolute law-index directory path.
 */
export function lawBaselineDir(baselineDir?: string): string {
  return resolveIndexAssetDir(baselineDir, ASSETS_LAW_URL)
}

/**
 * List the law-index files in a directory, sorted for a deterministic load
 * order.
 * @param dir - the law-index directory.
 * @returns the absolute file paths ending in `.yaml`.
 */
export function listLawFiles(dir: string): string[] {
  return listIndexYamlFiles(dir)
}

/**
 * Path of the statute-lineage snapshot: the explicit override when given
 * (resolved against the process working directory), otherwise the packaged
 * asset.
 * @param lineageDir - optional directory override holding the snapshot file.
 * @returns the absolute snapshot path.
 */
export function lawLineageFile(lineageDir?: string): string {
  const dir = lineageDir !== undefined && lineageDir.trim() !== ''
    ? resolve(lineageDir)
    : fileURLToPath(ASSETS_LINEAGE_URL)
  return resolve(dir, LAW_LINEAGE_FILE_NAME)
}
