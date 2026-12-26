/**
 * Host and persistence adapters for `@deepseek-ai/dsh-patent-core`: the
 * session-cwd resolver, case-directory path lookup, JSON persistence stores,
 * file-backed graph checkpoints, claim-chart persistence, evidence-rule
 * loading, IPC standards lookup, and the file-backed claim-chart source port.
 * @module @deepseek-ai/dsh-patent-core-host
 */

import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'

export { callCwd, toolCwdResolver, type ToolCwdResolver } from './session-cwd.ts'

export {
  CASE_OUTPUTS_REL,
  CASE_ROOT_REL,
  CASE_WORKFLOW_RUNS_REL,
  MATTER_LAYOUT_DIRS,
  MATTER_LOG_FILENAME,
  caseOutputsDir,
  caseRootDir,
  caseWorkflowRunsDir,
  lookupCaseRoot,
  resolveConfinedPath,
  resolvePatentOutputDir,
} from './paths.ts'
export type { CaseRootLookup, CaseRootLookupInput, MatterLayoutDir, PatentWriteRoot } from './paths.ts'

export {
  JsonFileStore,
  SAFE_ID_PATTERN,
  StoredRecordError,
  assertSafeId,
  atomicWriteJson,
  parseStoredJsonRecord,
  writeImmutableText,
} from './persist-utils.ts'

export { JsonFileCheckpointStore } from './checkpoint-store.ts'

export { chartFileBase, claimChartStore, loadClaimChart, saveClaimChart } from './claim-chart-store.ts'

export { loadEvidenceRulesEngine } from './evidence-rule-loader.ts'

export {
  formatStandardsAsContext,
  loadIpcStandards,
  queryByArticle,
  queryIpcDetail,
  queryIpcStandards,
  searchStandards,
} from './ipc-standards-loader.ts'
export type { IpcStandardsIndex } from './ipc-standards-loader.ts'

export { chartSourcePort, readChartSource, resolveChartSourcePolicy } from './chart-source.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * 成文复核的三项能力；由宿主组合在成文插件的同一服务领域内发布。
     * 未接线时为 `undefined`，成文门禁按 `figureEvidenceGate` 报 `setup_required` 或提示。
     */
    patentFigureCapabilities?: FigureCapabilityProviders
  }
}
