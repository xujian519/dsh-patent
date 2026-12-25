/** Browser service preparing untrusted HTML for inert previews and printing. */
export interface DocumentStaticHtmlService {
  /**
   * Prepare one complete HTML document as standalone static HTML with a restrictive CSP.
   * @param source - complete HTML document text from a produced file or preview read.
   * @returns document with active content and external resources removed and the CSP first in head.
   */
  sanitize(source: string): string
}
