/** Message channel between the sidebar preview and the vendored VibeOffice Quire iframe. */

/** Marker carried by every message on the private preview channel. */
export const VIBEOFFICE_MESSAGE_SOURCE = 'dsh-vibeoffice'

/** Requests the preview body sends to the Quire iframe. */
export type VibeOfficeParentMessage =
  | { readonly source: typeof VIBEOFFICE_MESSAGE_SOURCE; readonly type: 'open'; readonly bytes: ArrayBuffer }
  | { readonly source: typeof VIBEOFFICE_MESSAGE_SOURCE; readonly type: 'ping' }

/** Replies the Quire iframe sends back to the preview body. */
export type VibeOfficeChildMessage =
  | { readonly source: typeof VIBEOFFICE_MESSAGE_SOURCE; readonly type: 'hello' }
  | { readonly source: typeof VIBEOFFICE_MESSAGE_SOURCE; readonly type: 'rendered'; readonly pages: number }
  | { readonly source: typeof VIBEOFFICE_MESSAGE_SOURCE; readonly type: 'failed'; readonly message: string }

/**
 * Validate one iframe reply before the preview consumes it. Failure replies keep at most their first 500 characters.
 * @param data - raw `MessageEvent.data` reported by the iframe window.
 * @returns the typed reply, or undefined for foreign or malformed messages.
 */
export function parseChildMessage(data: unknown): VibeOfficeChildMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  if (!('source' in data) || data.source !== VIBEOFFICE_MESSAGE_SOURCE) return undefined
  if (!('type' in data)) return undefined
  switch (data.type) {
    case 'hello': return { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' }
    case 'rendered': {
      if (!('pages' in data) || typeof data.pages !== 'number' || !Number.isSafeInteger(data.pages) || data.pages < 0) {
        return undefined
      }
      return { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: data.pages }
    }
    case 'failed': {
      const message = 'message' in data && typeof data.message === 'string' ? data.message.slice(0, 500) : ''
      return { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message }
    }
    default: return undefined
  }
}
