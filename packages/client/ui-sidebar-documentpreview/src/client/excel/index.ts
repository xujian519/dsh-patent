/** Excel previews use ordinary authorized file bytes without Office conversion. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '../index.ts'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ExcelLimits } from '../../types.ts'
import { EXCEL_DEFAULTS } from '../../defaults.ts'
import { LazyExcelBody } from './LazyExcelBody.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** Synced Excel limits source accepted by the registration. */
export interface ExcelConfigRef {
  get(): ExcelLimits | undefined
  subscribe(listener: () => void): () => void
}

/** Resolved limits or a live source of them. */
export type ExcelLimitsSource = ExcelLimits | (() => ExcelLimits) | ExcelConfigRef

/** Component-side inject face of the Excel viewer. */
export interface ExcelInjectedFace {
  readonly limits: ExcelLimits
  readonly hooks: { readonly excelConfig: HostObservable<ExcelLimits> }
}

/** Component-side props injected by the Excel registration. */
export type ExcelInjected = InjectFace<ExcelInjectedFace>

/**
 * Register the browser Excel viewer and its lifecycle-owned slot.
 * @param ctx - Preview and locale registries.
 * @param limits - Resolved parser limits or a live source.
 */
export function apply(ctx: Context, limits: ExcelLimitsSource): void {
  const limitsOf = (): ExcelLimits => {
    if ('maxBytes' in limits) return limits
    if (typeof limits === 'function') return limits()
    return limits.get() ?? EXCEL_DEFAULTS
  }
  const limitsSource: HostObservable<ExcelLimits> = {
    getSnapshot: limitsOf,
    subscribe: (listener: () => void): (() => void) => {
      if ('maxBytes' in limits || typeof limits === 'function') return () => {}
      return limits.subscribe(listener)
    },
  }
  const id = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel'
  ctx.effect(() => ctx.locale.register('sidebarExcel', { zh, en, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind('sidebarExcel')
  ctx.effect(() => ctx.documentPreviews.register({
    id, extensions: ['csv', 'tsv'], binaryExtensions: [], priority: 'builtin',
    title: () => t('title'), loading: 'bytes-complete', wrap: false,
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: id, locale: 'sidebarExcel',
    inject: (): ExcelInjectedFace => ({ limits: limitsOf(), hooks: { excelConfig: limitsSource } }),
  }, LazyExcelBody)))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.office.spreadsheet', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.office.spreadsheet', key: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office',
    locale: 'sidebarExcel',
    inject: (): ExcelInjectedFace => ({ limits: limitsOf(), hooks: { excelConfig: limitsSource } }),
  }, LazyExcelBody)))
}
