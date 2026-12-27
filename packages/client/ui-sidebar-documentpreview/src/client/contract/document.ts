/** Document renderer slot: the owner supplies shared file state, renderers own their presentation. */
import type { PropsRuntime, SlotHookFactory } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { DocumentFileBytes } from '../rpc.ts'

/** One loaded text window, retaining source line positions. */
export interface DocumentTextPage {
  readonly offset: number
  readonly text: string
  readonly lines: number
}

/**
 * Ordinary file contents, or a request for the selected renderer to load its content.
 * Byte arrays are transient UI input, never persisted layout or Session data.
 */
export type DocumentContent =
  | { readonly kind: 'text'; readonly text: string; readonly pages: readonly DocumentTextPage[]; readonly eof: boolean }
  | {
    readonly kind: 'bytes'
    readonly data: Uint8Array<ArrayBuffer>
    /** Opaque file version captured with these exact bytes; never replaced with live metadata. */
    readonly version: string
    /** Absolute file path captured with the same read as these bytes. */
    readonly absolutePath: string
  }
  | {
    readonly kind: 'renderer'
    /** Changes on reload or implementation replacement; retained contents belong to one revision. */
    readonly revision: number
    /** Report the displayed source version; stale revisions cannot update the owner. @param version - loaded source version. */
    readonly loaded: (version: string) => void
    /** End a failed load; a later file change can start another revision. */
    readonly failed: () => void
    /** Cancel the current load and start a new revision. */
    readonly reload: () => void
  }

/** Content and viewing inputs shared by document bodies and nested PDF presentation. */
export interface DocumentBodyOwner {
  /** Observe a file read by this renderer. @param address - complete file resource address. */
  readonly addResource: (address: string) => void
  /** Replace this renderer's dependencies. @param addresses - complete file resource addresses. */
  readonly setResources: (addresses: readonly string[]) => void
  /** Original file address, also readable through the standard useResource hook. */
  readonly resourceAddress: string
  /** Ordinary file content or a renderer-owned loading request; text accumulates until eof. */
  readonly content: DocumentContent
  /** The document toolbar's current wrapping preference. */
  readonly wrap: boolean
  /**
   * Pause or release automatic reloads for this tab while an editable draft is uncommitted.
   * @param held - true while the draft must not be overwritten by automatic refresh.
   */
  readonly setRefreshHeld: (held: boolean) => void
  /**
   * Adopt bytes and their version just written by this renderer without reloading from the Host.
   * @param file - bytes and version returned by the successful write.
   */
  readonly adoptBytes: (file: DocumentFileBytes) => void
  /** Re-read the document through the owner's normal reload path. */
  readonly reloadDocument: () => void
  /**
   * Report a renderer-owned scrollport; passing `null` restores the shared body.
   * @param scrollport - scrolling element, or null on unmount.
   * @param navigation - optional renderer-owned line reveal and scroll restoration; absent uses DOM rows and writes scrollTop directly.
   */
  readonly scrollportRef: (scrollport: HTMLElement | null, navigation?: DocumentScrollNavigation) => void
}

/** Owner inputs passed to banners that act on a document tab in any viewer. */
export interface DocumentBannerOwner {
  /** Re-read the document through the owner's normal reload path. */
  readonly reloadDocument: () => void
  /**
   * Pause or release automatic reloads for this tab.
   * @param held - true while the draft must not be overwritten.
   */
  readonly setRefreshHeld: (held: boolean) => void
  /**
   * Adopt bytes and their version just written by this renderer without reloading from the Host.
   * @param file - bytes and version returned by the successful write.
   */
  readonly adoptBytes: (file: DocumentFileBytes) => void
}

/** Navigation a virtualized renderer performs itself because the owner cannot see its unmounted rows. */
export interface DocumentScrollNavigation {
  /** Reveal and highlight a 1-based loaded line. */
  readonly revealLine: (line: number) => void
  /** Restore a vertical offset in pixels after the renderer measures its layout. */
  readonly restoreScroll: (top: number) => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Document body selected by a registered implementation id. */
    'sidebar.right.tab.document': {
      kind: 'keyed'
      scope: 'session'
      owner: DocumentBodyOwner
      hookContext: UseSidebarRightTabInfo
      inject: {
        hooks: {
          tabInfo: SlotHookFactory<'sidebar.right.tab.document', UseSidebarRightTabInfo>
        }
      }
    }
    /**
     * Header toolbar contributions acting on the previewed file, rendered
     * after the preview's own controls once the file's Host path is known.
     */
    'sidebar.right.tab.document.actions': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Absolute path in the file's execution environment; native actions must verify a Host mapping. */
        readonly absolutePath: string
        /** Non-local execution host identifier; absent for the local filesystem. */
        readonly hostId?: string
      }
    }
    /**
     * Empty-state contributions for a file this preview cannot render,
     * offered where Retry would stand once the file's Host path is known.
     */
    'sidebar.right.tab.document.unpreviewable': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Absolute path in the file's execution environment; native actions must verify a Host mapping. */
        readonly absolutePath: string
        /** Non-local execution host identifier; absent for the local filesystem. */
        readonly hostId?: string
      }
    }
    /** Renderer-specific controls before the document toolbar's reload button. */
    'sidebar.right.tab.document.action': {
      kind: 'keyed'
      scope: 'session'
      owner: { readonly content: DocumentContent }
      hookContext: UseSidebarRightTabInfo
      inject: { hooks: { tabInfo: SlotHookFactory<'sidebar.right.tab.document', UseSidebarRightTabInfo> } }
    }
    /** Document-wide banners visible under every viewer, e.g. save failures, conflicts, and close requests. */
    'sidebar.right.tab.document.banner': {
      kind: 'list'
      scope: 'session'
      owner: DocumentBannerOwner
      hookContext: UseSidebarRightTabInfo
      inject: {
        hooks: {
          tabInfo: SlotHookFactory<'sidebar.right.tab.document.banner', UseSidebarRightTabInfo>
        }
      }
    }
  }
}

/** Standard input for every document body; entry-local stores and locale props can be intersected with it. */
export type DocumentPreviewProps = PropsRuntime<'sidebar.right.tab.document'>

/**
 * Forward the framework's tab reader to the selected document body.
 * @param _standard - framework standard props.
 * @param useTabInfo - enclosing tab's bound reader.
 * @returns the same reader, without another subscription adapter.
 */
export const documentTabInfoFactory: SlotHookFactory<'sidebar.right.tab.document', UseSidebarRightTabInfo> =
  (_standard, useTabInfo) => useTabInfo

/**
 * Forward the framework's tab reader to document-wide banner entries.
 * @param _standard - framework standard props.
 * @param useTabInfo - enclosing tab's bound reader.
 * @returns the same reader, without another subscription adapter.
 */
export const documentBannerTabInfoFactory: SlotHookFactory<'sidebar.right.tab.document.banner', UseSidebarRightTabInfo> =
  (_standard, useTabInfo) => useTabInfo
