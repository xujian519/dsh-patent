/** Slash command catalog, unified search filtering, and anchored menu rendering. */
import type { ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { MenuSurface } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import clsx from 'clsx'
import type {} from './locales.ts'
import css from './RichMarkdown.module.css'

/** One actionable slash command. */
export interface SlashCommand {
  readonly id: string
  readonly label: string
  readonly englishTerm: string
  readonly aliases: readonly string[]
  readonly group: 'headings' | 'blocks' | 'media'
  readonly run: (editor: Editor) => void
}

/** Position and query of an active slash menu. */
export interface SlashState {
  readonly query: string
  readonly from: number
  readonly to: number
  readonly left: number
  readonly top: number
}

/**
 * Build the localized slash command catalog for the MVP schema.
 * @param t - Rich locale translator.
 * @param onImagePick - prompt-driven image insertion.
 * @returns commands in display order.
 */
export function buildSlashCommands(t: TranslateNS<'sidebarRichMarkdown'>, onImagePick: () => void): SlashCommand[] {
  return [
    { id: 'paragraph', label: t('slash.paragraph'), englishTerm: 'Paragraph', aliases: ['text', 'plain'], group: 'blocks', run: (editor) => { editor.chain().focus().setParagraph().run() } },
    { id: 'h1', label: t('toolbar.h1'), englishTerm: 'Heading 1', aliases: ['h1', 'title'], group: 'headings', run: (editor) => { editor.chain().focus().toggleHeading({ level: 1 }).run() } },
    { id: 'h2', label: t('toolbar.h2'), englishTerm: 'Heading 2', aliases: ['h2'], group: 'headings', run: (editor) => { editor.chain().focus().toggleHeading({ level: 2 }).run() } },
    { id: 'h3', label: t('toolbar.h3'), englishTerm: 'Heading 3', aliases: ['h3'], group: 'headings', run: (editor) => { editor.chain().focus().toggleHeading({ level: 3 }).run() } },
    { id: 'quote', label: t('slash.quote'), englishTerm: 'Quote', aliases: ['blockquote'], group: 'blocks', run: (editor) => { editor.chain().focus().toggleBlockquote().run() } },
    { id: 'bullet-list', label: t('slash.bulletList'), englishTerm: 'Bullet list', aliases: ['ul', 'unordered'], group: 'blocks', run: (editor) => { editor.chain().focus().toggleBulletList().run() } },
    { id: 'ordered-list', label: t('slash.orderedList'), englishTerm: 'Numbered list', aliases: ['ol', 'ordered'], group: 'blocks', run: (editor) => { editor.chain().focus().toggleOrderedList().run() } },
    { id: 'task-list', label: t('slash.taskList'), englishTerm: 'Checklist', aliases: ['todo', 'task'], group: 'blocks', run: (editor) => { editor.chain().focus().toggleTaskList().run() } },
    { id: 'code-block', label: t('slash.codeBlock'), englishTerm: 'Code block', aliases: ['code', 'fence'], group: 'blocks', run: (editor) => { editor.chain().focus().toggleCodeBlock().run() } },
    { id: 'table', label: t('slash.table'), englishTerm: 'Table', aliases: ['grid'], group: 'blocks', run: (editor) => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() } },
    { id: 'divider', label: t('slash.divider'), englishTerm: 'Divider', aliases: ['hr', 'rule'], group: 'blocks', run: (editor) => { editor.chain().focus().setHorizontalRule().run() } },
    { id: 'image', label: t('slash.image'), englishTerm: 'Image', aliases: ['img', 'picture'], group: 'media', run: () => { onImagePick() } },
  ]
}

const commandIndex = new WeakMap<readonly SlashCommand[], TextSearchIndex<SlashCommand>>()

/**
 * Filter slash commands through the shared multilingual search index.
 * @param commands - full catalog.
 * @param query - typed text after `/`.
 * @returns matching commands ranked by the shared index.
 */
export function filterSlashCommands(commands: readonly SlashCommand[], query: string): readonly SlashCommand[] {
  let index = commandIndex.get(commands)
  if (index === undefined) {
    index = new TextSearchIndex(commands, command => ({
      fuzzy: [command.label, command.englishTerm, ...command.aliases],
    }))
    commandIndex.set(commands, index)
  }
  return index.search(query)
}

/** Props of the anchored slash menu. */
export interface SlashMenuProps {
  readonly commands: readonly SlashCommand[]
  readonly selectedIndex: number
  readonly state: SlashState
  readonly t: TranslateNS<'sidebarRichMarkdown'>
  readonly onSelect: (command: SlashCommand) => void
  readonly onHover: (index: number) => void
}

/**
 * Render the slash command menu at the caret's document position.
 * @param props - filtered commands, selection, position, and callbacks.
 * @returns the menu element.
 */
export function SlashMenu({ commands, selectedIndex, state, t, onSelect, onHover }: SlashMenuProps): ReactNode {
  const groupLabel = (group: SlashCommand['group']): string => {
    if (group === 'headings') return t('slash.headings')
    if (group === 'blocks') return t('slash.blocks')
    return t('slash.media')
  }
  let previousGroup: SlashCommand['group'] | null = null
  return (
    <MenuSurface
      className={css.slashMenu}
      role="listbox"
      aria-label={t('slash.filterPlaceholder')}
      data-rich-slash-menu
      style={{ left: state.left, top: state.top }}
    >
      {commands.length === 0 ? (
        <div className={css.slashEmpty}>{t('slash.empty')}</div>
      ) : commands.map((command, index) => {
        const showGroup = command.group !== previousGroup
        previousGroup = command.group
        return (
          <div key={command.id}>
            {showGroup ? <div className={css.slashGroup}>{groupLabel(command.group)}</div> : null}
            <button
              type="button"
              role="option"
              aria-selected={index === selectedIndex}
              className={clsx(css.slashItem, index === selectedIndex && css.slashItemSelected)}
              data-rich-slash-command={command.id}
              onMouseEnter={() => { onHover(index) }}
              onMouseDown={(event) => { event.preventDefault() }}
              onClick={() => { onSelect(command) }}
            >
              {command.label}
            </button>
          </div>
        )
      })}
    </MenuSurface>
  )
}
