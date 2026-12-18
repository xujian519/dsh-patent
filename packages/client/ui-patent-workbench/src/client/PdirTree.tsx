/** PDIR-S parts and relations tree for the selected figure. */
import type { ReactNode } from 'react'
import type { FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  pdirComponentTree,
  pdirFigureRelations,
  relationLabel,
  type PdirTreeNode,
  type WorkbenchTranslate,
} from './workbench-model.ts'
import css from './WorkbenchView.module.css'

/** Props of the PDIR tree section. */
export type PdirTreeProps = {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selectedComponentId?: string | undefined
  readonly expanded: boolean
  readonly onToggle: () => void
  readonly onSelectComponent: (componentId: string) => void
  readonly t: WorkbenchTranslate
}

/** Render one component node recursively. */
function PdirNode({ node, depth, selectedComponentId, onSelectComponent, t }: {
  readonly node: PdirTreeNode
  readonly depth: number
  readonly selectedComponentId?: string | undefined
  readonly onSelectComponent: (componentId: string) => void
  readonly t: WorkbenchTranslate
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className={selectedComponentId === String(node.component.id) ? css.treeRowSelected : css.treeRow}
        style={{ paddingLeft: `${String(8 + depth * 14)}px` }}
        onClick={() => { onSelectComponent(String(node.component.id)) }}
        data-testid={`pdir-component-${String(node.component.id)}`}
        data-component-id={String(node.component.id)}
        aria-pressed={selectedComponentId === String(node.component.id)}
      >
        <span className={css.numeral}>{node.component.numeral ?? '—'}</span>
        <span className={css.treeName}>{node.component.name}</span>
        {node.component.kind === 'structure' ? null : <span className={css.kindBadge}>{node.component.kind}</span>}
      </button>
      {node.children.length === 0 ? null : (
        <ul className={css.treeList}>
          {node.children.map(child => (
            <PdirNode
              key={String(child.component.id)}
              node={child}
              depth={depth + 1}
              selectedComponentId={selectedComponentId}
              onSelectComponent={onSelectComponent}
              t={t}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * Render PDIR-S components and relations for one figure snapshot.
 * @param props - Snapshot, selection, expansion, and callback inputs.
 * @returns The PDIR tree section.
 */
export function PdirTree({
  snapshot,
  selectedComponentId,
  expanded,
  onToggle,
  onSelectComponent,
  t,
}: PdirTreeProps): ReactNode {
  const tree = snapshot === undefined ? [] : pdirComponentTree(snapshot)
  const relations = snapshot === undefined ? [] : pdirFigureRelations(snapshot)
  return (
    <section className={css.section} aria-label={t('pdir.heading')}>
      <div className={css.sectionHeader}>
        <h3 className={css.sectionTitle}>{t('pdir.heading')}</h3>
        <button
          type="button"
          className={css.smallButton}
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={expanded ? t('pdir.collapse') : t('pdir.expand')}
          data-testid="pdir-tree-expand"
        >
          {expanded ? '▾' : '▸'}
        </button>
      </div>
      {expanded && snapshot !== undefined ? (
        <>
          <h4 className={css.subHeading}>{t('pdir.parts')}</h4>
          <ul className={css.treeList} data-testid="pdir-parts">
            {tree.map(node => (
              <PdirNode
                key={String(node.component.id)}
                node={node}
                depth={0}
                selectedComponentId={selectedComponentId}
                onSelectComponent={onSelectComponent}
                t={t}
              />
            ))}
          </ul>
          <h4 className={css.subHeading}>{t('pdir.relations')}</h4>
          <ul className={css.relationList} data-testid="pdir-relations">
            {relations.map(relation => (
              <li key={String(relation.id)} className={css.relationRow}>{relationLabel(snapshot, relation)}</li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}
