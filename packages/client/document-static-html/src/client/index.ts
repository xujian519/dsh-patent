/** Browser static HTML preparation service shared by previews and printing. */
import type { Context } from '@deepseek-ai/cordis'
import { createStaticHtmlDocument } from './sanitize.ts'
import type { DocumentStaticHtmlService } from '../types.ts'

export type { DocumentStaticHtmlService } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Static HTML preparation for untrusted browser previews and print popups. */
    documentStaticHtml: DocumentStaticHtmlService
  }
}

/**
 * Provide the browser static HTML preparation service for the plugin's lifetime.
 * @param ctx - browser context receiving the service.
 */
export function apply(ctx: Context): void {
  ctx.provide('documentStaticHtml', { sanitize: createStaticHtmlDocument } satisfies DocumentStaticHtmlService)
}
