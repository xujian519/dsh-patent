/**
 * Browser plugin registering the read-only patent figure workbench as a
 * `conversation.view` tab. The view reads immutable snapshots, media, version
 * history, and specification paragraphs through the generated
 * `remote.patentWorkbench` namespace; it calls no write command.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createWorkbenchApi } from './remote-api.ts'
import { WorkbenchView } from './WorkbenchView.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type PatentWorkbenchKey } from './locales.ts'

export type { PatentWorkbenchKey } from './locales.ts'
export type { WorkbenchViewProps } from './WorkbenchView.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Patent figure workbench copy. */
    patentWorkbench: PatentWorkbenchKey
  }
}

/** Required services: slots, locale, generated Remote namespace, and responsive props. */
export const inject = ['slots', 'locale', 'remote', 'remote.patentWorkbench', 'uiResponsive']

/**
 * Client plugin body: register the localized workbench view tab.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-patent-workbench: dictionaries')
  const t = ctx.locale.bind(NS)
  const api = createWorkbenchApi(ctx.remote.patentWorkbench)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'patent-workbench',
    order: 40,
    locale: NS,
    label: () => t('view.workbench'),
    inject: () => ({ api }),
  }, WorkbenchView))
}
