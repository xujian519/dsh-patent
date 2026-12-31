/** Rich Markdown renderer registration: metadata, lazy body, banner, close guard, and locale. */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SyncedConfigRef } from '@deepseek-ai/dsh-client-config/types'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '../index.ts'
import type { DocumentPreviewDefinition } from '../contract/registry.ts'
import { RICH_MARKDOWN_BODY_ID } from '../contract/ids.ts'
import { TEXTPREVIEW_KIND } from '../definition.ts'
import { RICH_MARKDOWN_DEFAULTS } from '../../defaults.ts'
import type { RichMarkdownLimits } from '../../types.ts'
import { createWriteBytes, locationOf } from '../rpc.ts'
import type { RichSizeLimits } from './gate.ts'
import { RichController } from './controller.ts'
import { createRichStore, type RichStore } from './store.ts'
import { LazyRichBody } from './LazyRichBody.tsx'
import { Banner } from './Banner.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

/** Registration's synced Rich threshold access. */
export interface RichRegistrationConfig {
  readonly richMarkdown?: SyncedConfigRef<RichMarkdownLimits | undefined>
}

/** Shared face injected into the lazy body and the banner. */
export interface RichInjectedFace {
  /** Session-scoped controller owning per-tab queues and runtime state. */
  readonly controller: RichController
  /** Configured soft and hard size limits resolved at injection time, used until a live hook arrives. */
  readonly limits: RichSizeLimits
  /** Live synced limits source for mounted views. */
  readonly hooks: { readonly richConfig: HostObservable<RichSizeLimits | undefined> }
}

/** Component-side face of the Rich Markdown body and banner. */
export interface RichInjected extends Omit<RichInjectedFace, 'hooks'> {
  /** Live synced limits selector provided by the slot adapter. */
  readonly useRichConfig?: InjectFace<RichInjectedFace>['useRichConfig']
}

/**
 * Describe the builtin Rich Markdown renderer independently from its lazy body.
 * @param title - locale-owned implementation name.
 * @returns complete-byte Rich renderer metadata.
 */
export function richDefinition(title: () => string): DocumentPreviewDefinition {
  return {
    id: RICH_MARKDOWN_BODY_ID,
    extensions: ['md', 'markdown'],
    priority: 'builtin',
    title,
    loading: 'bytes-complete',
    wrap: false,
  }
}

/**
 * Register Rich Markdown locale, definition, lazy body, banner, and close guard.
 * @param ctx - owning Client plugin context.
 * @param config - synced rich size thresholds; absent values use schema defaults.
 */
export function apply(ctx: Context, config: RichRegistrationConfig = {}): void {
  ctx.effect(() => ctx.locale.register('sidebarRichMarkdown', { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-documentpreview: rich dictionaries')
  const t = ctx.locale.bind('sidebarRichMarkdown')
  ctx.effect(() => ctx.documentPreviews.register(richDefinition(() => t('viewer.label'))), 'ui-sidebar-documentpreview: rich definition')
  const richStore = createRichStore()
  const controllers = new Map<SessionId, RichController>()
  const limits = (): RichSizeLimits => {
    const configured = config.richMarkdown?.get()
    return configured === undefined
      ? { maxBytes: RICH_MARKDOWN_DEFAULTS.maxBytes, maxOverrideBytes: RICH_MARKDOWN_DEFAULTS.maxOverrideBytes }
      : { maxBytes: configured.maxBytes, maxOverrideBytes: configured.maxOverrideBytes }
  }
  let cachedRaw: RichMarkdownLimits | undefined
  let cachedLimits: RichSizeLimits | undefined
  const limitsSource: HostObservable<RichSizeLimits | undefined> = {
    getSnapshot: (): RichSizeLimits | undefined => {
      const raw = config.richMarkdown?.get()
      if (raw !== cachedRaw) {
        cachedRaw = raw
        cachedLimits = raw === undefined ? undefined : { maxBytes: raw.maxBytes, maxOverrideBytes: raw.maxOverrideBytes }
      }
      return cachedLimits
    },
    subscribe: (listener: () => void): (() => void) => config.richMarkdown?.subscribe(listener) ?? (() => {}),
  }
  const controllerFor = (sessionId: SessionId, actions: BoundActions<RichStore>): RichController => {
    let controller = controllers.get(sessionId)
    if (controller === undefined) {
      controller = new RichController({
        actions,
        write: createWriteBytes(ctx.remote),
        stat: (file, signal) => ctx.remote.workspaceFiles.stat(file.sessionId, locationOf(file), signal),
        limits,
      })
      controllers.set(sessionId, controller)
    }
    return controller
  }
  ctx.effect(() => () => {
    for (const controller of controllers.values()) controller.dispose()
    controllers.clear()
  }, 'ui-sidebar-documentpreview: rich controllers')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: RICH_MARKDOWN_BODY_ID, locale: 'sidebarRichMarkdown', store: richStore,
    inject: (sessionId: SessionId, actions: BoundActions<RichStore>): RichInjectedFace => ({
      controller: controllerFor(sessionId, actions), limits: limits(), hooks: { richConfig: limitsSource },
    }),
  }, LazyRichBody)), 'ui-sidebar-documentpreview: rich body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.banner', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.banner', id: 'rich-markdown', order: 10, locale: 'sidebarRichMarkdown', store: richStore,
    inject: (sessionId: SessionId, actions: BoundActions<RichStore>): RichInjectedFace => ({
      controller: controllerFor(sessionId, actions), limits: limits(), hooks: { richConfig: limitsSource },
    }),
  }, Banner)), 'ui-sidebar-documentpreview: rich banner')
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler(TEXTPREVIEW_KIND, (sessionId, tab) => {
    const controller = controllers.get(sessionId)
    if (controller !== undefined && !controller.requestClose(tab.id)) {
      throw new HarnessError('The Markdown document has unsaved changes or a conflict.', 'RICH_MARKDOWN_CLOSE_BLOCKED')
    }
  }), 'ui-sidebar-documentpreview: rich close guard')
}
