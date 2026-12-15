/** Shared tab lifecycle and metadata binding for Rich Markdown body and banner entries. */
import { useEffect } from 'react'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { RichController, RichDocumentBridge } from './controller.ts'

/**
 * Bind the document-owner callbacks, tab retention, and observed file version for one Rich tab.
 * @param controller - session Rich controller.
 * @param tab - owning tab identity and lifetime signal.
 * @param metaVersion - current file version observed from resource metadata.
 * @param bridge - document-owner callbacks adopted by the controller while mounted.
 */
export function useRichTabBinding(
  controller: RichController,
  tab: { readonly id: TabId; readonly signal: AbortSignal },
  metaVersion: string | undefined,
  bridge: RichDocumentBridge,
): void {
  const { adoptBytes, setRefreshHeld, reloadDocument } = bridge
  useEffect(() => controller.attachBridge(tab.id, { adoptBytes, setRefreshHeld, reloadDocument }),
    [controller, tab.id, adoptBytes, setRefreshHeld, reloadDocument])
  useEffect(() => { controller.retain(tab.id, tab.signal) }, [controller, tab.id, tab.signal])
  useEffect(() => { controller.observeMeta(tab.id, metaVersion) }, [controller, tab.id, metaVersion])
}
