/**
 * Client vocabulary for the read-only managed writing workbench: API result
 * types, stable error mapping, and localized error keys.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/writing-model
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingErrorCode,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import type { PatentWritingKey } from './locales.ts'

/** Locale translate function for the `patentWriting` namespace. */
export type WritingTranslate = PropsLocale<'patentWriting'>['t']

/** Client error vocabulary: writing domain codes plus transport/client failures. */
export type WritingClientErrorCode = WritingErrorCode | 'TIMEOUT' | 'NETWORK' | 'UNKNOWN'

/** One client-side writing workbench failure. */
export interface WritingClientError {
  readonly code: WritingClientErrorCode
  readonly message: string
  readonly patentCaseCode?: string
}

/** Plain result returned by the injected writing API. */
export type WritingApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WritingClientError }

/** Read-only managed writing API injected into the view. */
export interface WritingApi {
  listAuthorizedMatters(signal?: AbortSignal): Promise<WritingApiResult<readonly string[]>>
  openCase(matterId: string, signal?: AbortSignal): Promise<WritingApiResult<WritingCaseDetail>>
  listDocuments(
    matterId: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<readonly WritingDocumentInfo[]>>
  readDocument(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingDocumentContent>>
  listMaterials(matterId: string, signal?: AbortSignal): Promise<WritingApiResult<WritingMaterialListResult>>
  openMaterial(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingMaterialContent>>
}

const WRITING_ERROR_CODES: readonly WritingErrorCode[] = [
  'writing/invalid-input',
  'writing/project-not-found',
  'writing/document-not-found',
  'writing/document-conflict',
  'writing/document-unreadable',
  'writing/document-too-large',
  'writing/revision-stale',
  'writing/material-not-found',
  'writing/material-too-large',
  'writing/material-unreadable',
  'writing/service-unavailable',
  'writing/operation-not-allowed',
  'writing/case-not-adopted',
  'writing/restriction-changed',
  'writing/content-waiting',
  'writing/case-unreadable',
  'writing/operation-outcome-unknown',
]

/**
 * Test whether a Remote error code belongs to the writing domain vocabulary.
 * @param code - Remote failure code.
 * @returns True when the code is a declared `writing/*` failure code.
 */
export function isWritingErrorCode(code: string): code is WritingErrorCode {
  return (WRITING_ERROR_CODES as readonly string[]).includes(code)
}

/**
 * Map one client error to its localized copy key.
 * @param error - Normalized client error.
 * @returns Locale key describing the failure and recovery step.
 */
export function errorCopyKey(error: WritingClientError): PatentWritingKey {
  switch (error.code) {
    case 'TIMEOUT': return 'error.timeout'
    case 'NETWORK': return 'error.network'
    case 'writing/invalid-input': return 'error.invalidInput'
    case 'writing/project-not-found': return 'error.projectNotFound'
    case 'writing/document-not-found': return 'error.documentNotFound'
    case 'writing/document-conflict': return 'error.documentConflict'
    case 'writing/document-unreadable': return 'error.documentUnreadable'
    case 'writing/document-too-large': return 'error.documentTooLarge'
    case 'writing/revision-stale': return 'error.revisionStale'
    case 'writing/material-not-found': return 'error.materialNotFound'
    case 'writing/material-too-large': return 'error.materialTooLarge'
    case 'writing/material-unreadable': return 'error.materialUnreadable'
    case 'writing/service-unavailable': return 'error.serviceUnavailable'
    case 'writing/operation-not-allowed': return 'error.operationNotAllowed'
    case 'writing/case-not-adopted': return 'error.caseNotAdopted'
    case 'writing/restriction-changed': return 'error.restrictionChanged'
    case 'writing/content-waiting': return 'error.contentWaiting'
    case 'writing/case-unreadable': return 'error.caseUnreadable'
    case 'writing/operation-outcome-unknown': return 'error.operationOutcomeUnknown'
    case 'UNKNOWN': return 'error.generic'
  }
}

/**
 * Map a committed document category to its localized label key.
 * @param type - Document category from the Host.
 * @returns Locale key naming the document category.
 */
export function documentTypeKey(type: WritingDocumentInfo['documentType']): PatentWritingKey {
  switch (type) {
    case 'claims': return 'documentType.claims'
    case 'spec': return 'documentType.spec'
    case 'response': return 'documentType.response'
    case 'other': return 'documentType.other'
  }
}
