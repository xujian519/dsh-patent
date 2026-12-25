/**
 * Static HTML document preparation shared by the sidebar preview and the print
 * fallback. Cleanup runs before any policy element and the result is parsed
 * again, so source markup cannot navigate, submit, frame or request network
 * resources when the browser renders the document.
 */
import DOMPurify from 'dompurify'

/** Policy that permits only inline styles and data: fonts, media and images to render. */
export const STATIC_HTML_POLICY =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

/** Active documents, external loaders, forms, frames, media and inert templates removed before parsing. */
const FORBIDDEN_TAGS = [
  'noscript', 'base', 'link', 'meta', 'template',
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'fieldset', 'legend', 'label', 'output', 'datalist',
  'audio', 'video', 'source', 'track',
  'set', 'animate', 'animateMotion', 'animateTransform',
]

/**
 * Prepare untrusted HTML as a standalone static document.
 * @param source - complete HTML text from a produced file or preview read.
 * @returns a document whose head starts with the restrictive CSP and whose
 *   markup keeps only inert presentational content, inline styles, and data: images.
 */
export function createStaticHtmlDocument(source: string): string {
  const clean = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: ['href', 'xlink:href', 'srcset'],
  })
  const parsed = new DOMParser().parseFromString(clean, 'text/html')
  // Network-loading attributes survive DOMPurify when they hold a URL; keep
  // only data: resources (and # fragments for local references). Inline CSS
  // keeps data:/fragment references and drops external ones before a browser
  // can even attempt the request.
  for (const element of parsed.querySelectorAll('*')) {
    for (const name of ['src', 'poster', 'data', 'action', 'formaction', 'ping', 'background']) {
      const value = element.getAttribute(name)
      if (value !== null && !/^data:/i.test(value.trim())) element.removeAttribute(name)
    }
    for (const name of ['cite', 'longdesc', 'usemap']) {
      const value = element.getAttribute(name)
      if (value !== null && !/^#/.test(value.trim())) element.removeAttribute(name)
    }
    const style = element.getAttribute('style')
    if (style !== null) element.setAttribute('style', keepLocalCssResources(style))
    for (const name of ['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end', 'marker', 'cursor']) {
      const value = element.getAttribute(name)
      if (value !== null && /url\s*\(/i.test(value)) element.setAttribute(name, keepLocalCssResources(value))
    }
    if (element.localName === 'style') element.textContent = keepLocalCssResources(element.textContent)
  }
  const policy = parsed.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', STATIC_HTML_POLICY)
  parsed.head.prepend(policy)
  return `<!doctype html>${parsed.documentElement.outerHTML}`
}

/** Remove CSS imports and replace every non-local url() resource with `none`. */
function keepLocalCssResources(css: string): string {
  return css
    .replace(/@import[^;]*(?:;|$)/gi, '')
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _quote: string, target: string) => {
      const trimmed = target.trim()
      return /^data:/i.test(trimmed) || trimmed.startsWith('#') ? match : 'none'
    })
}
