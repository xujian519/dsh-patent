/** Formatting toolbar matching the reference layout with real active states. */
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import {
  Bold, Code, Heading1, Heading2, Heading3, Heading4, Heading5, Image as ImageIcon, Italic,
  Link as LinkIcon, List, ListOrdered, ListTodo, Minus, MoreHorizontal, Pilcrow, Quote, Save, Table2,
  Strikethrough,
} from 'lucide-react'
import clsx from 'clsx'
import { MenuSurface, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import css from './RichMarkdown.module.css'

/** Composed inputs for the Rich editor formatting toolbar. */
export interface ToolbarProps {
  readonly editor: Editor | null
  readonly t: TranslateNS<'sidebarRichMarkdown'>
  readonly saving: boolean
  readonly onToggleLink: () => void
  readonly onImagePick: () => void
  readonly onSave: () => void
}

interface ActiveState {
  readonly h1: boolean
  readonly h2: boolean
  readonly h3: boolean
  readonly bold: boolean
  readonly italic: boolean
  readonly strike: boolean
  readonly bulletList: boolean
  readonly orderedList: boolean
  readonly taskList: boolean
  readonly blockquote: boolean
  readonly link: boolean
}

const INACTIVE: ActiveState = {
  h1: false, h2: false, h3: false, bold: false, italic: false, strike: false,
  bulletList: false, orderedList: false, taskList: false, blockquote: false, link: false,
}

function ToolbarButton({ active, label, onClick, children, testId }: {
  readonly active: boolean
  readonly label: string
  readonly onClick: () => void
  readonly children: ReactNode
  readonly testId?: string
}): ReactNode {
  return (
    <Tooltip label={label} side="bottom">
      <button
        type="button"
        className={clsx(css.toolbarButton, active && css.toolbarButtonActive)}
        aria-label={label}
        aria-pressed={active}
        data-rich-toolbar={testId}
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={onClick}
      >
        {children}
      </button>
    </Tooltip>
  )
}

function Separator(): ReactNode {
  return <span className={css.toolbarSeparator} aria-hidden="true" />
}

/**
 * Render formatting controls in the reference order and a save action.
 * @param props - editor, localized labels, saving flag, and toolbar callbacks.
 * @returns the toolbar row.
 */
export function Toolbar({ editor, t, saving, onToggleLink, onImagePick, onSave }: ToolbarProps): ReactNode {
  const active = useEditorState({
    editor,
    selector: (snapshot): ActiveState => {
      const ed = snapshot.editor
      if (ed === null) return INACTIVE
      return {
        h1: ed.isActive('heading', { level: 1 }),
        h2: ed.isActive('heading', { level: 2 }),
        h3: ed.isActive('heading', { level: 3 }),
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        strike: ed.isActive('strike'),
        bulletList: ed.isActive('bulletList'),
        orderedList: ed.isActive('orderedList'),
        taskList: ed.isActive('taskList'),
        blockquote: ed.isActive('blockquote'),
        link: ed.isActive('link'),
      }
    },
  }) ?? INACTIVE
  const [moreOpen, setMoreOpen] = useState(false)
  const run = useCallback((action: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>): void => {
    if (editor === null) return
    action(editor.chain().focus()).run()
  }, [editor])
  const handlers = useMemo(() => ({
    paragraph: () => { run(chain => chain.setParagraph()) },
    h1: () => { run(chain => chain.toggleHeading({ level: 1 })) },
    h2: () => { run(chain => chain.toggleHeading({ level: 2 })) },
    h3: () => { run(chain => chain.toggleHeading({ level: 3 })) },
    bold: () => { run(chain => chain.toggleBold()) },
    italic: () => { run(chain => chain.toggleItalic()) },
    strike: () => { run(chain => chain.toggleStrike()) },
    bulletList: () => { run(chain => chain.toggleBulletList()) },
    orderedList: () => { run(chain => chain.toggleOrderedList()) },
    taskList: () => { run(chain => chain.toggleTaskList()) },
    quote: () => { run(chain => chain.toggleBlockquote()) },
  }), [run])
  const overflow = (
    id: string,
    label: string,
    icon: ReactNode,
    action: () => void,
  ): ReactNode => (
    <button
      key={id}
      type="button"
      role="menuitem"
      className={css.toolbarMenuItem}
      onMouseDown={(event) => { event.preventDefault() }}
      onClick={() => { setMoreOpen(false); action() }}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
  return (
    <div className={css.toolbar} role="toolbar" aria-label={t('viewer.label')}>
      <ToolbarButton active={false} label={t('toolbar.body')} testId="body"
        onClick={handlers.paragraph}>
        <Pilcrow className="size-3.5" size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.h1} label={t('toolbar.h1')} testId="h1"
        onClick={handlers.h1}>
        <Heading1 size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.h2} label={t('toolbar.h2')} testId="h2"
        onClick={handlers.h2}>
        <Heading2 size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.h3} label={t('toolbar.h3')} testId="h3"
        onClick={handlers.h3}>
        <Heading3 size={14} />
      </ToolbarButton>
      <Separator />
      <ToolbarButton active={active.bold} label={t('toolbar.bold')} testId="bold"
        onClick={handlers.bold}>
        <Bold size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.italic} label={t('toolbar.italic')} testId="italic"
        onClick={handlers.italic}>
        <Italic size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.strike} label={t('toolbar.strike')} testId="strike"
        onClick={handlers.strike}>
        <Strikethrough size={14} />
      </ToolbarButton>
      <Separator />
      <ToolbarButton active={active.bulletList} label={t('toolbar.bulletList')} testId="bullet-list"
        onClick={handlers.bulletList}>
        <List size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.orderedList} label={t('toolbar.orderedList')} testId="ordered-list"
        onClick={handlers.orderedList}>
        <ListOrdered size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.taskList} label={t('toolbar.taskList')} testId="task-list"
        onClick={handlers.taskList}>
        <ListTodo size={14} />
      </ToolbarButton>
      <Separator />
      <ToolbarButton active={active.blockquote} label={t('toolbar.quote')} testId="quote"
        onClick={handlers.quote}>
        <Quote size={14} />
      </ToolbarButton>
      <ToolbarButton active={active.link} label={t('toolbar.link')} testId="link" onClick={onToggleLink}>
        <LinkIcon size={14} />
      </ToolbarButton>
      <ToolbarButton active={false} label={t('toolbar.image')} testId="image" onClick={onImagePick}>
        <ImageIcon size={14} />
      </ToolbarButton>
      <span className={css.toolbarMore}>
        <button
          type="button"
          className={css.toolbarButton}
          aria-label={t('toolbar.more')}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          data-rich-toolbar="more"
          onMouseDown={(event) => { event.preventDefault() }}
          onClick={() => { setMoreOpen(open => !open) }}
        >
          <MoreHorizontal size={14} />
        </button>
        {moreOpen ? (
          <MenuSurface className={css.toolbarMenu} role="menu" aria-label={t('toolbar.more')}>
            {overflow('h4', t('toolbar.h4'), <Heading4 size={14} />, () => { run(chain => chain.toggleHeading({ level: 4 })) })}
            {overflow('h5', t('toolbar.h5'), <Heading5 size={14} />, () => { run(chain => chain.toggleHeading({ level: 5 })) })}
            {overflow('code', t('toolbar.codeBlock'), <Code size={14} />, () => { run(chain => chain.toggleCodeBlock()) })}
            {overflow('table', t('toolbar.table'), <Table2 size={14} />, () => {
              run(chain => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))
            })}
            {overflow('divider', t('toolbar.divider'), <Minus size={14} />, () => { run(chain => chain.setHorizontalRule()) })}
          </MenuSurface>
        ) : null}
      </span>
      <span className={css.toolbarSpacer} />
      <Tooltip label={t('toolbar.save')} side="bottom">
        <button
          type="button"
          className={css.toolbarButton}
          aria-label={t('toolbar.save')}
          disabled={saving}
          data-rich-toolbar="save"
          onMouseDown={(event) => { event.preventDefault() }}
          onClick={onSave}
        >
          <Save size={14} />
        </button>
      </Tooltip>
    </div>
  )
}
