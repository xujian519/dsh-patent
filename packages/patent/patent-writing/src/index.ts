/**
 * Managed patent-writing host plugin: committed document and material reads,
 * deterministic text analysis, and staged document candidates.
 * @module @deepseek-ai/dsh-patent-writing
 */

export { default, PatentWritingService } from './service.ts'
export type { Config } from './service.ts'
export { PatentWritingError } from './errors.ts'
export { analyzeDocumentText } from './document-analysis.ts'
export { ADOPTED_FILE_DOMAIN_TYPE, WRITING_DOCUMENT_DOMAIN_TYPE } from './case-model.ts'
export type * from './types.ts'
