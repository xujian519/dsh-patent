/** Static HTML preview with no scripts, network resources, forms or nested frames. */
import { createStaticHtmlDocument } from '@deepseek-ai/dsh-util-static-html'
import { decodeText } from './bytes.ts'

/**
 * Prepare static content before the browser can load any document resources.
 * @param data - complete UTF-8 HTML bytes.
 * @returns document with the restrictive CSP first in its head.
 */
export function createBasicHtmlDocument(data: Uint8Array<ArrayBuffer>): string {
  return createStaticHtmlDocument(decodeText(data))
}
