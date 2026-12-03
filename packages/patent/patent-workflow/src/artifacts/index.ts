/**
 * Case-level workflow artifact store and collector.
 *
 * The plugin entry intentionally exposes only the values the Cordis Loader
 * reads; callers import this module through the
 * `@deepseek-ai/dsh-patent-workflow/artifacts` subpath.
 * @module @deepseek-ai/dsh-patent-workflow/artifacts
 */

/** Version of the artifact subpath API; bump when its exported names or semantics change. */
export const ARTIFACT_API_VERSION = 1

export {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactDigest,
  artifactRef,
  getArtifact,
  listArtifacts,
  parseArtifactRef,
  putArtifact,
} from './store.ts'
export type {
  ArtifactErrorCode,
  ArtifactMeta,
  ArtifactName,
  ArtifactWrite,
  LoadedArtifact,
} from './store.ts'
export {
  backfillArtifacts,
  collectStageArtifacts,
  createArtifactCollector,
} from './collect.ts'
export type {
  ArtifactCollector,
  ArtifactCollectorOptions,
  BackfillArtifactsOptions,
  CollectedArtifact,
} from './collect.ts'
