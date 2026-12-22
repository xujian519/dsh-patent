/**
 * Browser plugin registering the read-only patent-writing workbench as a
 * `conversation.view` tab. The view reads authorized cases, project documents,
 * and PDF materials through the generated `remote.patentWriting` namespace; it
 * calls no write command.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createWritingApi } from './remote-api.ts'
import { WritingView } from './WritingView.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type PatentWritingKey } from './locales.ts'

export type { PatentWritingKey } from './locales.ts'
export type { WritingViewProps } from './WritingView.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Managed patent-writing workbench copy. */
    patentWriting: PatentWritingKey
  }
}

/** Required services: slots, locale, generated Remote namespace, and responsive props. */
export const inject = ['slots', 'locale', 'remote', 'remote.patentWriting', 'uiResponsive']

/**
 * Client plugin body: register the localized reading workbench view tab.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-patent-writing: dictionaries')
  const t = ctx.locale.bind(NS)
  const api = createWritingApi(ctx.remote.patentWriting)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'patent-writing',
    order: 41,
    locale: NS,
    label: () => t('view.writing'),
    inject: () => ({ api }),
  }, WritingView))
}
