// @vitest-environment jsdom
/** Toolbar guards when no editor instance exists yet and mousedown selection preservation. */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { Toolbar } from '../src/client/rich/Toolbar.tsx'
import { en } from '../src/client/rich/locales.ts'

const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof Toolbar>[0]['t']

describe('Rich toolbar without an editor', () => {
  it('renders inactive controls, guards commands, and forwards callbacks', () => {
    const onToggleLink = vi.fn()
    const onImagePick = vi.fn()
    const onSave = vi.fn()
    const view = render(
      <Toolbar editor={null} t={t} saving={false} onToggleLink={onToggleLink} onImagePick={onImagePick} onSave={onSave} />,
    )
    const body = view.container.querySelector<HTMLButtonElement>('[data-rich-toolbar="body"]')!
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    body.dispatchEvent(mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)
    fireEvent.click(body)
    fireEvent.click(view.container.querySelector('[data-rich-toolbar="bold"]')!)
    fireEvent.click(view.container.querySelector('[data-rich-toolbar="link"]')!)
    fireEvent.click(view.container.querySelector('[data-rich-toolbar="image"]')!)
    fireEvent.click(view.container.querySelector('[data-rich-toolbar="save"]')!)
    expect(onToggleLink).toHaveBeenCalledTimes(1)
    expect(onImagePick).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledTimes(1)
    const save = view.container.querySelector<HTMLButtonElement>('[data-rich-toolbar="save"]')!
    const saveDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    save.dispatchEvent(saveDown)
    expect(saveDown.defaultPrevented).toBe(true)
    const more = view.container.querySelector<HTMLButtonElement>('[data-rich-toolbar="more"]')!
    const moreDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    more.dispatchEvent(moreDown)
    expect(moreDown.defaultPrevented).toBe(true)
    fireEvent.click(more)
    const item = view.container.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    const itemDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    item.dispatchEvent(itemDown)
    expect(itemDown.defaultPrevented).toBe(true)
    fireEvent.click(item)
    expect(view.container.querySelector('[role="menu"]')).toBeNull()
    view.unmount()
    const saving = render(
      <Toolbar editor={null} t={t} saving onToggleLink={onToggleLink} onImagePick={onImagePick} onSave={onSave} />,
    )
    expect(saving.container.querySelector<HTMLButtonElement>('[data-rich-toolbar="save"]')!.disabled).toBe(true)
  })
})
