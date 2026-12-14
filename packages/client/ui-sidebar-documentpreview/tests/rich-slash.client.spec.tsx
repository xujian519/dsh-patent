// @vitest-environment jsdom
/** Slash command catalog filtering, grouping, and menu interactions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { buildSlashCommands, filterSlashCommands, SlashMenu } from '../src/client/rich/SlashMenu.tsx'
import { en } from '../src/client/rich/locales.ts'
import type { Editor } from '@tiptap/react'

afterEach(cleanup)

const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof buildSlashCommands>[0]

describe('slash commands', () => {
  it('builds the MVP catalog and filters by localized label, English label, and aliases', () => {
    const onImage = vi.fn()
    const commands = buildSlashCommands(t, onImage)
    expect(commands.map(command => command.id)).toEqual([
      'paragraph', 'h1', 'h2', 'h3', 'quote', 'bullet-list', 'ordered-list',
      'task-list', 'code-block', 'table', 'divider', 'image',
    ])
    expect(filterSlashCommands(commands, '')).toHaveLength(commands.length)
    expect(filterSlashCommands(commands, 'todo')[0]?.id).toBe('task-list')
    expect(filterSlashCommands(commands, 'Heading 1')[0]?.id).toBe('h1')
    expect(filterSlashCommands(commands, 'divider')[0]?.id).toBe('divider')
    expect(filterSlashCommands(commands, 'zzzz')).toEqual([])
    const runEditor = {
      chain: () => ({
        focus: () => ({
          setParagraph: () => ({ run: vi.fn() }),
          toggleHeading: () => ({ run: vi.fn() }),
          toggleBlockquote: () => ({ run: vi.fn() }),
          toggleBulletList: () => ({ run: vi.fn() }),
          toggleOrderedList: () => ({ run: vi.fn() }),
          toggleTaskList: () => ({ run: vi.fn() }),
          toggleCodeBlock: () => ({ run: vi.fn() }),
          insertTable: () => ({ run: vi.fn() }),
          setHorizontalRule: () => ({ run: vi.fn() }),
        }),
      }),
    } as never as Editor
    for (const command of commands) command.run(runEditor)
    expect(onImage).toHaveBeenCalledTimes(1)
  })

  it('renders grouped commands, selected state, hover, click, and empty state', () => {
    const commands = buildSlashCommands(t, vi.fn())
    const onSelect = vi.fn()
    const onHover = vi.fn()
    const view = render(
      <SlashMenu
        commands={commands}
        selectedIndex={1}
        state={{ query: '', from: 1, to: 2, left: 10, top: 20 }}
        t={t}
        onSelect={onSelect}
        onHover={onHover}
      />,
    )
    expect(view.container.querySelector('[data-rich-slash-menu]')?.getAttribute('style')).toContain('left: 10px')
    expect(view.getAllByRole('option').map(option => option.textContent)).toEqual(commands.map(command => command.label))
    const options = view.getAllByRole('option')
    expect(options[1]?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.textContent).toContain(en['slash.headings'])
    expect(view.container.textContent).toContain(en['slash.blocks'])
    expect(view.container.textContent).toContain(en['slash.media'])
    fireEvent.mouseEnter(options[0]!)
    fireEvent.mouseDown(options[0]!)
    expect(onHover).toHaveBeenCalledWith(0)
    fireEvent.click(options[0]!)
    expect(onSelect).toHaveBeenCalledWith(commands[0])
    view.unmount()
    const empty = render(
      <SlashMenu commands={[]} selectedIndex={0} state={{ query: 'x', from: 1, to: 2, left: 0, top: 0 }} t={t} onSelect={onSelect} onHover={onHover} />,
    )
    expect(empty.container.textContent).toBe(en['slash.empty'])
  })
})
