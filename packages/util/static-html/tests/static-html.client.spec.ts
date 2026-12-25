// @vitest-environment jsdom
/** Shared static HTML preparation: inert markup, restrictive CSP first, data images kept. */
import { describe, expect, it } from 'vitest'
import { STATIC_HTML_POLICY, createStaticHtmlDocument } from '@deepseek-ai/dsh-util-static-html'

describe('createStaticHtmlDocument', () => {
  it('removes executable, form, frame and external content while keeping inline styles and data images', () => {
    const html = createStaticHtmlDocument(`<!doctype html><html lang="zh" class="dark"><head>
      <meta http-equiv="refresh" content="0;url=https://example.invalid">
      <style>.sheet { color: rgb(7, 8, 9) }</style></head>
      <body style="margin: 0" onload="steal()"><h1>Static</h1>
      <script>steal()</script><p onclick="steal()" style="font-weight: 700">Text</p>
      <form action="https://example.invalid/post"><input value="secret"><button>Send</button></form>
      <iframe src="https://example.invalid/frame"></iframe><object data="https://example.invalid/obj"></object>
      <embed src="https://example.invalid/embed"><video poster="https://example.invalid/poster"></video>
      <img src="https://example.invalid/tracker.png" onerror="steal()">
      <img src="data:image/png;base64,AA==" alt="chart" srcset="https://example.invalid/2x.png 2x">
      <blockquote cite="#note">Quote</blockquote></body></html>`)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    expect(parsed.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(parsed.head.firstElementChild?.getAttribute('content')).toBe(STATIC_HTML_POLICY)
    expect(parsed.querySelectorAll('script, iframe, object, embed, form, input, button, video, meta[http-equiv="refresh"]')).toHaveLength(0)
    expect(parsed.querySelectorAll('[onload], [onclick], [onerror]')).toHaveLength(0)
    expect(parsed.querySelector('img[src^="https:"]')).toBeNull()
    expect(parsed.querySelector('img[alt="chart"]')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
    expect(parsed.querySelector('img[alt="chart"]')?.hasAttribute('srcset')).toBe(false)
    expect(parsed.querySelector('p')?.getAttribute('style')).toContain('font-weight: 700')
    expect(parsed.querySelector('style')?.textContent).toContain('color: rgb(7, 8, 9)')
    expect(parsed.documentElement.lang).toBe('zh')
    expect(parsed.body.getAttribute('style')).toContain('margin: 0')
    expect(parsed.querySelector('blockquote')?.getAttribute('cite')).toBe('#note')
  })

  it('drops external CSS imports and url() resources while keeping local ones', () => {
    const html = createStaticHtmlDocument(`<style>
      @import url("https://example.invalid/import.css");
      .bg { background-image: url('https://example.invalid/bg.png') }
      .inline { background-image: url("data:image/png;base64,AA==") }
    </style><p style="background: url(https://example.invalid/attr.png); color: rgb(7, 8, 9)">Text</p>`)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const style = parsed.querySelector('style')?.textContent ?? ''
    expect(style).not.toContain('example.invalid')
    expect(style).not.toContain('@import')
    expect(style).toContain('url("data:image/png;base64,AA==")')
    const inline = parsed.querySelector('p')?.getAttribute('style') ?? ''
    expect(inline).not.toContain('example.invalid')
    expect(inline).toContain('color: rgb(7, 8, 9)')
  })

  it('keeps only data: or fragment URLs on presentational resource attributes', () => {
    const html = createStaticHtmlDocument(`<blockquote cite="https://example.invalid/src">External</blockquote>
      <blockquote cite="#note">Local</blockquote><img src="data:image/png;base64,AA==">`)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    expect(parsed.querySelector('blockquote')?.hasAttribute('cite')).toBe(false)
    expect(parsed.querySelectorAll('blockquote')[1]?.getAttribute('cite')).toBe('#note')
    expect(parsed.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
  })
})
