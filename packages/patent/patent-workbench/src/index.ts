/**
 * Read-only patent figure workbench Host plugin.
 * @module @deepseek-ai/dsh-patent-workbench
 */

export { PatentWorkbenchService } from './rpc.ts'
export type { Config } from './rpc.ts'
export { PatentWorkbenchService as default } from './rpc.ts'
export type { WorkbenchCaseSource } from './case-source.ts'
export type {
  ManagedWorkbenchArtifactFileRef,
  ManagedWorkbenchCaseReaderOptions,
  ManagedWorkbenchFigure,
  ManagedWorkbenchFileRef,
  ManagedWorkbenchProjection,
  ManagedWorkbenchSourceFileRef,
} from './managed-case-source.ts'
export type * from './types.ts'
export { ManagedCadSourceImpactReader } from './cad-source-impact-reader.ts'
