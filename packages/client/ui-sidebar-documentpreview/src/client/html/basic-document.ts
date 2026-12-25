/** Static HTML preview with no scripts, network resources, forms or nested frames. */
import { decodeText } from './bytes.ts'

/**
 * Prepare static content before the browser can load any document resources.
 * @param data - complete UTF-8 HTML bytes.
 * @param sanitizeHtml - shared static document preparation service.
 * @returns document with the restrictive CSP first in its head.
 */
export function createBasicHtmlDocument(
  data: Uint8Array<ArrayBuffer>,
  sanitizeHtml: (source: string) => string,
): string {
  return sanitizeHtml(decodeText(data))
}
