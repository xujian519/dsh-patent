// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownText } from './markdown-test-components.tsx'
import css from '../src/client/markdown/MarkdownText.module.css'

afterEach(cleanup)

describe('document MarkdownText', () => {
  it('adds only the document variant class to the existing root', () => {
    const text = [
      '# Heading',
      '',
      'Paragraph with **strong** and `inline`.',
      '',
      '- first',
      '- second',
      '',
      '> quote',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| answer | 42 |',
    ].join('\n')
    const body = render(<MarkdownText text={text} />)
    const document = render(<MarkdownText text={text} variant="document" />)
    const bodyRoot = body.container.firstElementChild!
    const documentRoot = document.container.firstElementChild!

    expect(bodyRoot.className).toBe(css.markdown)
    expect(documentRoot.className).toBe(`${css.markdown} ${css.document}`)
    expect(documentRoot.hasAttribute('data-markdown-variant')).toBe(false)
    expect(documentRoot.innerHTML).toBe(bodyRoot.innerHTML)
  })
})
