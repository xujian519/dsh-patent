/** Builtin VibeOffice (Quire) read-only DOCX preview metadata and keyed body registration. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '../index.ts'
import type { VibeOfficePreviewLimits } from '../../types.ts'
import type { DocumentPreviewDefinition } from '../contract/registry.ts'
import { VibeOfficeBody, type VibeOfficeBodyInjected } from './VibeOfficeBody.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** VibeOffice implementation identity, shared by metadata and the keyed slot. */
export const VIBEOFFICE_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/vibeoffice'

/** WordprocessingML suffix served by the read-only Quire preview. */
export const VIBEOFFICE_EXTENSIONS = ['docx'] as const

/**
 * Describe the builtin VibeOffice read-only renderer independently from its keyed body slot.
 * @param title - locale-owned implementation name.
 * @returns metadata for complete DOCX documents rendered through Quire.
 */
export function vibeOfficeBodyDefinition(title: () => string): DocumentPreviewDefinition {
  return {
    id: VIBEOFFICE_BODY_ID,
    extensions: VIBEOFFICE_EXTENSIONS,
    binaryExtensions: VIBEOFFICE_EXTENSIONS,
    priority: 'builtin',
    title,
    loading: 'bytes-complete',
    wrap: false,
  }
}

/**
 * Register the VibeOffice dictionary, metadata, and body with reversible effects.
 * Register before the Office renderer so `.docx` defaults to this preview.
 * @param ctx - owning plugin context.
 * @param limits - deployment switch and render watchdog passed to the body.
 */
export function apply(ctx: Context, limits: VibeOfficePreviewLimits): void {
  const t = ctx.locale.bind('sidebarVibeOffice')
  ctx.effect(() => ctx.locale.register('sidebarVibeOffice', { zh, en, ja, es, fr, de, ru, pt }), 'document-vibeoffice: dictionaries')
  ctx.effect(() => ctx.documentPreviews.register(vibeOfficeBodyDefinition(() => t('title'))), 'document-vibeoffice: metadata')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: VIBEOFFICE_BODY_ID, locale: 'sidebarVibeOffice',
    inject: (): VibeOfficeBodyInjected => ({ timeoutMs: limits.timeoutMs }),
  }, VibeOfficeBody)), 'document-vibeoffice: body')
}
