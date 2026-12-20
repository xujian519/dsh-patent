/**
 * Host-only controlled write capability for trusted professional adapters.
 * Remote clients and model-facing tools must not receive this subpath's writer.
 * @module @deepseek-ai/dsh-patent-case/host
 */

export { createCaseHostWriter } from './host-writer.ts'
export type { CaseHostWriter } from './host-writer.ts'
export { CaseInitializationLock } from './case-lock.ts'
