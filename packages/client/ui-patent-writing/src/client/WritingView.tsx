/**
 * Managed patent-writing conversation view.
 *
 * The view lists authorized cases, committed projects and documents, and PDF
 * materials through the injected API. Selection and load ordering are
 * keyed by stable identities; all copy comes from the `patentWriting` locale
 * namespace.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/WritingView
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, Dispatch, ReactNode, SetStateAction } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AdoptedDocumentResult, WritingCaseDetail, WritingDocumentInfo } from '@deepseek-ai/dsh-patent-writing/types'
import { PaneDivider } from './PaneDivider.tsx'
import { DocumentPanel, type DocumentPanelProps } from './WritingDocumentPanel.tsx'
import { WritingNavigationPanel } from './WritingNavigationPanel.tsx'
import { MaterialPanel } from './WritingPanels.tsx'
import {
  useWritingCase,
  useWritingDocument,
  useWritingDocuments,
  useWritingMaterial,
  useWritingMaterials,
  useWritingMatters,
  type WritingLoadState,
  type WritingResourceSelection,
} from './useWritingData.ts'
import type { WritingApi, WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/** Injected dependencies of the writing view. */
export type WritingViewInjected = {
  readonly api: WritingApi
}

/** Props of the writing conversation view; the slot runtime supplies locale and responsive seats. */
export type WritingViewProps = PropsLocale<'patentWriting'>
  & WritingViewInjected
  & {
    readonly useMediaQuery: (query: string) => boolean
  }

type NarrowPanel = 'navigation' | 'document' | 'material'

type WritingLayoutStyle = CSSProperties & {
  '--dsh-writing-nav-width': string
  '--dsh-writing-material-width': string
}

const MIN_PANE_WIDTH = 180
const MAX_PANE_WIDTH = 320
const DEFAULT_NAV_WIDTH = 240
const DEFAULT_MATERIAL_WIDTH = 280
const MIN_DOCUMENT_WIDTH = 240
// Two 12px layout paddings and two 12px divider columns.
const LAYOUT_CHROME_WIDTH = 48

interface PaneGeometry {
  readonly navigation: number
  readonly material: number
  readonly maxNavigation: number
  readonly maxMaterial: number
}

function resolvePaneGeometry(
  layoutWidth: number | undefined,
  navigationPreference: number,
  materialPreference: number,
): PaneGeometry {
  const navigation = Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, navigationPreference))
  const material = Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, materialPreference))
  if (layoutWidth === undefined) {
    return { navigation, material, maxNavigation: MAX_PANE_WIDTH, maxMaterial: MAX_PANE_WIDTH }
  }
  const sideBudget = Math.max(
    2 * MIN_PANE_WIDTH,
    Math.floor(layoutWidth - LAYOUT_CHROME_WIDTH - MIN_DOCUMENT_WIDTH),
  )
  const resolvedMaterial = Math.min(material, Math.max(MIN_PANE_WIDTH, sideBudget - navigation))
  const resolvedNavigation = Math.min(navigation, Math.max(MIN_PANE_WIDTH, sideBudget - resolvedMaterial))
  return {
    navigation: resolvedNavigation,
    material: resolvedMaterial,
    maxNavigation: Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, sideBudget - resolvedMaterial)),
    maxMaterial: Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, sideBudget - resolvedNavigation)),
  }
}

function sameSelection(
  current: WritingResourceSelection | undefined,
  next: WritingResourceSelection,
): boolean {
  return current?.resourceId === next.resourceId && current.revisionId === next.revisionId
}

function usePaneWidths(narrow: boolean) {
  const [navigationPreference, setNavigation] = useState(DEFAULT_NAV_WIDTH)
  const [materialPreference, setMaterial] = useState(DEFAULT_MATERIAL_WIDTH)
  const [layoutWidth, setLayoutWidth] = useState<number>()
  const layoutRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = layoutRef.current
    if (element === null) return
    const measure = () => {
      const width = element.getBoundingClientRect().width
      if (width > 0) setLayoutWidth(width)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [narrow])
  const geometry = resolvePaneGeometry(layoutWidth, navigationPreference, materialPreference)
  const style = useMemo<WritingLayoutStyle>(() => ({
    '--dsh-writing-nav-width': `${geometry.navigation}px`,
    '--dsh-writing-material-width': `${geometry.material}px`,
  }), [geometry.navigation, geometry.material])
  return { style, layoutRef, geometry, setNavigation, setMaterial }
}

function useDocumentSelection(
  documents: WritingLoadState<readonly WritingDocumentInfo[]>,
): readonly [WritingResourceSelection | undefined, Dispatch<SetStateAction<WritingResourceSelection | undefined>>] {
  const [selectedDocument, setSelectedDocument] = useState<WritingResourceSelection>()
  useEffect(() => {
    const list = documents.value
    if (list === undefined) return
    setSelectedDocument((current) => {
      if (current !== undefined) {
        const existing = list.find(item => String(item.resourceId) === current.resourceId)
        if (existing !== undefined) {
          const next = { resourceId: String(existing.resourceId), revisionId: String(existing.currentRevision) }
          return sameSelection(current, next) ? current : next
        }
      }
      const first = list[0]
      return first === undefined
        ? undefined
        : { resourceId: String(first.resourceId), revisionId: String(first.currentRevision) }
    })
  }, [documents.value])
  return [selectedDocument, setSelectedDocument]
}

function useSelectedMatter(matters: WritingLoadState<readonly string[]>) {
  const [selectedMatterId, setSelectedMatterId] = useState<string>()
  useEffect(() => {
    if (matters.value === undefined) return
    setSelectedMatterId(matters.value[0])
  }, [matters.value])
  return [selectedMatterId, setSelectedMatterId] as const
}

function useSelectedProject(caseState: WritingLoadState<WritingCaseDetail>) {
  const [selectedProjectId, setSelectedProjectId] = useState<string>()
  useEffect(() => {
    const first = caseState.value?.projects[0]
    setSelectedProjectId(first === undefined ? undefined : String(first.projectId))
  }, [caseState.value])
  return [selectedProjectId, setSelectedProjectId] as const
}

/**
 * Render the managed writing workbench with case, project, document, and material navigation.
 * @param props - Injected API, media-query seat, and locale translate function.
 * @returns The writing view.
 */
export function WritingView({ api, useMediaQuery, t }: WritingViewProps): ReactNode {
  const narrow = useMediaQuery('(max-width: 767px)')
  const [narrowPanel, setNarrowPanel] = useState<NarrowPanel>('navigation')
  const {
    style: layoutStyle, layoutRef, geometry, setNavigation: setNavigationWidth, setMaterial: setMaterialWidth,
  } = usePaneWidths(narrow)
  const matters = useWritingMatters(api)
  const [selectedMatterId, setSelectedMatterId] = useSelectedMatter(matters)
  const caseState = useWritingCase(api, selectedMatterId)
  const projects = caseState.value?.projects ?? []
  const [selectedProjectId, setSelectedProjectId] = useSelectedProject(caseState)
  const documents = useWritingDocuments(api, selectedMatterId, selectedProjectId)
  const [selectedDocument, setSelectedDocument] = useDocumentSelection(documents)
  const documentState = useWritingDocument(api, selectedMatterId, selectedDocument)
  const materials = useWritingMaterials(api, selectedMatterId)
  const [selectedMaterial, setSelectedMaterial] = useState<WritingResourceSelection>()
  const [newDocument, setNewDocument] = useState<{ readonly matterId: string; readonly projectId: string }>()
  const [commitNotice, setCommitNotice] = useState<AdoptedDocumentResult>()
  useEffect(() => {
    setSelectedMaterial(undefined)
  }, [selectedMatterId])

  const materialState = useWritingMaterial(api, selectedMatterId, selectedMaterial)
  const selectMatter = useCallback((matterId: string) => {
    if (matterId === selectedMatterId) return
    setSelectedMatterId(matterId)
    setSelectedProjectId(undefined)
    setSelectedDocument(undefined)
    setSelectedMaterial(undefined)
    setNewDocument(undefined)
    setCommitNotice(undefined)
  }, [selectedMatterId])
  const selectProject = useCallback((projectId: string) => {
    if (projectId === selectedProjectId) return
    setSelectedProjectId(projectId)
    setSelectedDocument(undefined)
    setNewDocument(undefined)
    setCommitNotice(undefined)
  }, [selectedProjectId])
  const selectDocument = useCallback((selection: WritingResourceSelection) => {
    setSelectedDocument(current => sameSelection(current, selection) ? current : selection)
    setNewDocument(undefined)
    setCommitNotice(undefined)
    setNarrowPanel('document')
  }, [])
  const selectMaterial = useCallback((selection: WritingResourceSelection) => {
    setSelectedMaterial(current => sameSelection(current, selection) ? current : selection)
    setNarrowPanel('material')
  }, [])
  const handleCommitted = useCallback((result: AdoptedDocumentResult) => {
    setCommitNotice(result)
    setNewDocument(undefined)
    setSelectedDocument({
      resourceId: String(result.resourceId),
      revisionId: String(result.revisionId),
    })
    setNarrowPanel('document')
    documents.retry()
  }, [documents.retry])
  const startNewDocument = useMemo(() => selectedMatterId !== undefined && selectedProjectId !== undefined
    ? () => {
      setNewDocument({ matterId: selectedMatterId, projectId: selectedProjectId })
      setCommitNotice(undefined)
      setNarrowPanel('document')
    }
    : undefined, [selectedMatterId, selectedProjectId])
  const cancelNewDocument = useCallback(() => { setNewDocument(undefined) }, [])
  const dismissCommitNotice = useCallback(() => { setCommitNotice(undefined) }, [])

  const navigationPanel = (
    <WritingNavigationPanel
      matters={matters}
      caseState={caseState}
      projects={projects}
      selectedMatterId={selectedMatterId}
      selectedProjectId={selectedProjectId}
      documents={documents}
      selectedDocument={selectedDocument}
      materials={materials}
      selectedMaterial={selectedMaterial}
      onSelectMatter={selectMatter}
      onSelectProject={selectProject}
      onSelectDocument={selectDocument}
      onSelectMaterial={selectMaterial}
      onNew={startNewDocument}
      t={t}
    />
  )

  const documentPanel = (
    <WritingDocumentSlot
      api={api}
      matterId={selectedMatterId}
      selection={selectedDocument}
      state={documentState}
      newDocument={newDocument}
      onCancelNew={cancelNewDocument}
      onCommitted={handleCommitted}
      commitNotice={commitNotice}
      onDismissNotice={dismissCommitNotice}
      t={t}
    />
  )
  const materialPanel = <MaterialPanel selection={selectedMaterial} state={materialState} t={t} />
  let narrowContent: ReactNode
  if (narrowPanel === 'navigation') {
    narrowContent = navigationPanel
  } else if (narrowPanel === 'document') {
    narrowContent = documentPanel
  } else {
    narrowContent = materialPanel
  }

  return (
    <div className={css.root} data-testid="writing-view">
      {narrow ? <WritingMobileTabs active={narrowPanel} onSelect={setNarrowPanel} t={t} /> : null}
      {narrow
        ? <div className={css.layoutNarrow}>{narrowContent}</div>
        : (
          <div className={css.layout} style={layoutStyle} ref={layoutRef}>
            {navigationPanel}
            <PaneDivider
              label={t('layout.resizeNavigation')}
              value={geometry.navigation}
              min={MIN_PANE_WIDTH}
              max={geometry.maxNavigation}
              direction={1}
              onChange={setNavigationWidth}
            />
            {documentPanel}
            <PaneDivider
              label={t('layout.resizeMaterial')}
              value={geometry.material}
              min={MIN_PANE_WIDTH}
              max={geometry.maxMaterial}
              direction={-1}
              onChange={setMaterialWidth}
            />
            {materialPanel}
          </div>
        )}
    </div>
  )
}

function WritingDocumentSlot({
  api, matterId, selection, state, newDocument, onCancelNew, onCommitted,
  commitNotice, onDismissNotice, t,
}: Omit<DocumentPanelProps, 'matterId'> & { readonly matterId: string | undefined }): ReactNode {
  if (matterId === undefined) {
    return (
      <section className={css.panel} aria-label={t('panel.document')}>
        <h2 className={css.panelTitle}>{t('panel.document')}</h2>
        <p className={css.muted}>{t('document.selectHint')}</p>
      </section>
    )
  }
  return (
    <DocumentPanel
      key={selection === undefined ? 'no-document' : `${selection.resourceId}:${selection.revisionId}`}
      api={api}
      matterId={matterId}
      selection={selection}
      state={state}
      newDocument={newDocument}
      onCancelNew={onCancelNew}
      onCommitted={onCommitted}
      commitNotice={commitNotice}
      onDismissNotice={onDismissNotice}
      t={t}
    />
  )
}

const MOBILE_TAB_LABEL_KEYS = {
  navigation: 'panel.navigation',
  document: 'panel.document',
  material: 'panel.material',
} as const

function WritingMobileTabs({
  active, onSelect, t,
}: {
  readonly active: NarrowPanel
  readonly onSelect: (panel: NarrowPanel) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.mobileNav} role="tablist" aria-label={t('view.writing')}>
      {(['navigation', 'document', 'material'] as const).map(panel => (
        <button
          key={panel}
          type="button"
          role="tab"
          aria-selected={active === panel}
          className={active === panel ? css.mobileTabActive : css.mobileTab}
          onClick={() => { onSelect(panel) }}
        >
          {t(MOBILE_TAB_LABEL_KEYS[panel])}
        </button>
      ))}
    </div>
  )
}
