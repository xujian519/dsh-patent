// @vitest-environment jsdom
/** Static preview decodes complete bytes and delegates preparation to the injected service. */
import { expect, it, vi } from 'vitest'
import { createBasicHtmlDocument } from '../src/client/html/basic-document.ts'

it('decodes complete bytes and delegates static preparation to the injected service', () => {
  const sanitizeHtml = vi.fn((source: string) => `<prepared>${source}</prepared>`)
  const clean = createBasicHtmlDocument(new TextEncoder().encode('<p>Static</p>'), sanitizeHtml)
  expect(sanitizeHtml).toHaveBeenCalledWith('<p>Static</p>')
  expect(clean).toBe('<prepared><p>Static</p></prepared>')
})
