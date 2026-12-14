// @vitest-environment jsdom
/** Toolbar falls back to inactive state when the editor state hook returns null. */
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return { ...actual, useEditorState: () => null }
})

const { Toolbar } = await import('../src/client/rich/Toolbar.tsx')
const { en } = await import('../src/client/rich/locales.ts')
const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof Toolbar>[0]['t']

describe('Rich toolbar inactive fallback', () => {
  it('renders inactive controls when editor state is unavailable', () => {
    const view = render(
      <Toolbar editor={null} t={t} saving={false} onToggleLink={vi.fn()} onImagePick={vi.fn()} onSave={vi.fn()} />,
    )
    expect(view.container.querySelector('[data-rich-toolbar="bold"]')?.getAttribute('aria-pressed')).toBe('false')
    view.unmount()
  })
})
