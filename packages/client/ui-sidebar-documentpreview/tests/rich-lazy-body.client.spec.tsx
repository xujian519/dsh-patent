// @vitest-environment jsdom
/** Lazy Rich body shows a retryable failure UI when its chunk fails to load. */
import type { ComponentType } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('../src/client/rich/RichBody.tsx', () => { throw new Error('chunk failed') })

const { LazyRichBody } = await import('../src/client/rich/LazyRichBody.tsx')
const Body = LazyRichBody as never as ComponentType<Record<string, unknown>>
const { en } = await import('../src/client/rich/locales.ts')

describe('LazyRichBody failure', () => {
  it('catches chunk failures and retries when requested', async () => {
    const t = ((key: keyof typeof en) => en[key]) as never
    const view = render(<Body t={t} />)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-load-failed]')).not.toBeNull() })
    expect(view.container.textContent).toContain(en.loadFailed)
    fireEvent.click(view.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(view.container.querySelector('[data-rich-load-failed]')).not.toBeNull() })
    view.unmount()
  })
})
