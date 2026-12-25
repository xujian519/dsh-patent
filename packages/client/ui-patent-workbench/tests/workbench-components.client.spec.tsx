// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AnnotationPatchOp,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  ProjectRef,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { CaseList } from '../src/client/CaseList.tsx'
import { EditPanel } from '../src/client/EditPanel.tsx'
import { FigureViewer, type FigureViewerProps } from '../src/client/FigureViewer.tsx'
import { IssuePanel, type IssuePanelProps } from '../src/client/IssuePanel.tsx'
import { PdirTree } from '../src/client/PdirTree.tsx'
import { WorkbenchView } from '../src/client/WorkbenchView.tsx'
import { zh } from '../src/client/locales.ts'
import {
  COMPONENT_1,
  COMPONENT_2,
  editableSummary,
  makeApi,
  makeEditableSnapshot,
  makeMedia,
  makeSnapshot,
  makeSummary,
  makeTranslator,
  VIEW_ID,
} from './workbench-test-fixtures.client.ts'

afterEach(cleanup)

const t = makeTranslator()

function withViewNames(snapshot: FigureCaseSnapshot, names: readonly (string | undefined)[]): FigureCaseSnapshot {
  return {
    ...snapshot,
    pdir: {
      ...snapshot.pdir,
      semantic: {
        ...snapshot.pdir.semantic,
        figures: snapshot.pdir.semantic.figures.map(figure => ({
          ...figure,
          views: names.map((name, index) => ({
            id: (index === 0 ? VIEW_ID : `view-${String(index + 1)}`) as typeof VIEW_ID,
            kind: 'primary' as const,
            ...(name === undefined ? {} : { name }),
            projection: 'first-angle' as const,
            evidence: [],
          })),
        })),
      },
    },
  }
}

function approved(snapshot: FigureCaseSnapshot): FigureCaseSnapshot {
  return {
    ...snapshot,
    pdir: {
      ...snapshot.pdir,
      semantic: {
        ...snapshot.pdir.semantic,
        document: {
          ...snapshot.pdir.semantic.document,
          semanticConfirmation: {
            status: 'approved',
            semanticDigest: snapshot.pdir.semanticDigest,
            approvalReceiptRef: 'receipt',
          },
        },
      },
    },
  }
}

function editableWithTwo(): FigureCaseSnapshot {
  const base = makeEditableSnapshot()
  const figure = base.pdir.semantic.figures[0]!
  const geometry = base.pdir.geometry!
  return {
    ...base,
    pdir: {
      ...base.pdir,
      semantic: {
        ...base.pdir.semantic,
        figures: [{
          ...figure,
          views: [
            figure.views[0]!,
            { id: 'view-2' as typeof VIEW_ID, kind: 'section', projection: 'first-angle', evidence: [] },
          ],
          annotations: [
            ...figure.annotations,
            {
              id: 'ann-2' as typeof figure.annotations[number]['id'],
              groupId: 'ann-group-2' as typeof figure.annotations[number]['groupId'],
              kind: 'numeral',
              target: { kind: 'component', viewId: VIEW_ID, componentId: COMPONENT_2 },
              text: '2',
              evidence: [],
            },
          ],
        }],
      },
      geometry: {
        ...geometry,
        anchors: [
          ...geometry.anchors,
          {
            id: 'anchor-2' as typeof geometry.anchors[number]['id'],
            componentId: COMPONENT_2,
            viewId: VIEW_ID,
            visibility: 'visible',
            source: 'auto',
            point: { xMm: 30, yMm: 30 },
          },
        ],
      },
    },
  }
}

function renderView(api: ReturnType<typeof makeApi>, narrow = false): void {
  render(
    <WorkbenchView
      api={api}
      useMediaQuery={() => narrow}
      t={t}
    />,
  )
}

describe('CaseList and PdirTree branches', () => {
  it('renders empty/loading/untitled/abstract-none case and figure states and fires callbacks', () => {
    const { abstractFigureNumber: _abstract, ...summaryBase } = makeSummary()
    const summary: CaseSummary = { ...summaryBase, currentVersions: [] }
    const { title: _title, ...untitledBase } = makeSummary({ caseId: 'case-no-title' as CaseSummary['caseId'] })
    const untitled: CaseSummary = untitledBase
    const onSelectCase = vi.fn()
    render(
      <CaseList
        cases={[untitled]}
        summary={summary}
        selectedCaseId={undefined}
        snapshot={undefined}
        selectedFigureId={undefined}
        selectedComponentId={undefined}
        loading={false}
        error={undefined}
        pdirExpanded={true}
        onTogglePdir={vi.fn()}
        onSelectCase={onSelectCase}
        projectCatalog={undefined}
        projectsLoading={false}
        projectsError={undefined}
        selectedProject={undefined}
        onSelectProject={vi.fn()}
        onRetryProjects={vi.fn()}
        onSelectFigure={vi.fn()}
        onSelectComponent={vi.fn()}
        onRetry={vi.fn()}
        t={t}
      />,
    )
    expect(screen.getByTestId('case-case-no-title').textContent).toContain('case-no-title')
    expect(screen.getByText(zh['abstract.none'])).toBeTruthy()
    expect(screen.getByText(zh['figures.empty'])).toBeTruthy()
    fireEvent.click(screen.getByTestId('case-case-no-title'))
    expect(onSelectCase).toHaveBeenCalledWith('case-no-title')
    cleanup()

    render(
      <CaseList
        cases={[]}
        summary={undefined}
        selectedCaseId={undefined}
        snapshot={undefined}
        selectedFigureId={undefined}
        selectedComponentId={undefined}
        loading={false}
        error={undefined}
        pdirExpanded={false}
        onTogglePdir={vi.fn()}
        onSelectCase={vi.fn()}
        projectCatalog={undefined}
        projectsLoading={false}
        projectsError={undefined}
        selectedProject={undefined}
        onSelectProject={vi.fn()}
        onRetryProjects={vi.fn()}
        onSelectFigure={vi.fn()}
        onSelectComponent={vi.fn()}
        onRetry={vi.fn()}
        t={t}
      />,
    )
    expect(screen.getByText(zh['cases.empty'])).toBeTruthy()
  })

  it('renders collapsed and non-structure PDIR nodes and forwards component selection', () => {
    const snapshot = makeSnapshot()
    const figure = snapshot.pdir.semantic.figures[0]!
    const withPlain: FigureCaseSnapshot = {
      ...snapshot,
      pdir: {
        ...snapshot.pdir,
        semantic: {
          ...snapshot.pdir.semantic,
          document: {
            ...snapshot.pdir.semantic.document,
            components: [
              ...snapshot.pdir.semantic.document.components,
              { id: 'plain' as typeof COMPONENT_1, name: '无号运动件', kind: 'moving', evidence: [] },
            ],
          },
          figures: [{
            ...figure,
            components: [...figure.components, 'plain' as typeof COMPONENT_1],
          }],
        },
      },
    }
    const onSelectComponent = vi.fn()
    const onToggle = vi.fn()
    render(
      <PdirTree
        snapshot={withPlain}
        selectedComponentId={undefined}
        expanded={true}
        onToggle={onToggle}
        onSelectComponent={onSelectComponent}
        t={t}
      />,
    )
    fireEvent.click(screen.getByTestId('pdir-component-part-1'))
    expect(onSelectComponent).toHaveBeenCalledWith('part-1')
    expect(screen.getByTestId('pdir-component-plain').textContent).toContain('—')
    expect(screen.getByTestId('pdir-component-plain').textContent).toContain('moving')
    fireEvent.click(screen.getByTestId('pdir-tree-expand'))
    expect(onToggle).toHaveBeenCalled()
    cleanup()

    render(
      <PdirTree
        snapshot={withPlain}
        selectedComponentId={undefined}
        expanded={false}
        onToggle={onToggle}
        onSelectComponent={onSelectComponent}
        t={t}
      />,
    )
    expect(screen.getByTestId('pdir-tree-expand').getAttribute('aria-label')).toBe(zh['pdir.expand'])
    expect(screen.getByTestId('pdir-tree-expand').textContent).toBe('▸')
    cleanup()

    render(
      <PdirTree
        snapshot={undefined}
        selectedComponentId={undefined}
        expanded={true}
        onToggle={onToggle}
        onSelectComponent={onSelectComponent}
        t={t}
      />,
    )
    expect(screen.queryByTestId('pdir-parts')).toBeNull()
  })

  it('renders project loading, error, empty, metadata fallback, and selection states', () => {
    const matterId = `matter_${'a'.repeat(32)}` as ProjectRef['matterId']
    const projectA: ProjectRef = { matterId, projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'] }
    const projectB: ProjectRef = { matterId, projectId: `project_${'c'.repeat(32)}` as ProjectRef['projectId'] }
    const onSelectProject = vi.fn()
    const onRetryProjects = vi.fn()
    const renderList = (overrides: Partial<ComponentProps<typeof CaseList>>) => render(
      <CaseList
        cases={[]}
        summary={undefined}
        selectedCaseId={undefined}
        snapshot={undefined}
        selectedFigureId={undefined}
        selectedComponentId={undefined}
        loading={false}
        error={undefined}
        pdirExpanded={false}
        onTogglePdir={vi.fn()}
        onSelectCase={vi.fn()}
        projectCatalog={{ supported: true, projects: [] }}
        projectsLoading={false}
        projectsError={undefined}
        selectedProject={undefined}
        onSelectProject={onSelectProject}
        onRetryProjects={onRetryProjects}
        onSelectFigure={vi.fn()}
        onSelectComponent={vi.fn()}
        onRetry={vi.fn()}
        t={t}
        {...overrides}
      />,
    )

    const view = renderList({ projectsLoading: true })
    expect(screen.getByText(zh['projects.heading'])).toBeTruthy()
    expect(screen.queryByText(zh['cases.empty'])).toBeNull()
    view.rerender(<CaseList
      cases={[]}
      summary={undefined}
      selectedCaseId={undefined}
      snapshot={undefined}
      selectedFigureId={undefined}
      selectedComponentId={undefined}
      loading={false}
      error={undefined}
      pdirExpanded={false}
      onTogglePdir={vi.fn()}
      onSelectCase={vi.fn()}
      projectCatalog={{ supported: true, projects: [] }}
      projectsLoading={false}
      projectsError={{ code: 'NETWORK', message: 'offline' }}
      selectedProject={undefined}
      onSelectProject={onSelectProject}
      onRetryProjects={onRetryProjects}
      onSelectFigure={vi.fn()}
      onSelectComponent={vi.fn()}
      onRetry={vi.fn()}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: zh['common.retry'] }))
    expect(onRetryProjects).toHaveBeenCalledTimes(1)
    view.rerender(<CaseList
      cases={[]}
      summary={undefined}
      selectedCaseId={undefined}
      snapshot={undefined}
      selectedFigureId={undefined}
      selectedComponentId={undefined}
      loading={false}
      error={undefined}
      pdirExpanded={false}
      onTogglePdir={vi.fn()}
      onSelectCase={vi.fn()}
      projectCatalog={{ supported: true, projects: [] }}
      projectsLoading={false}
      projectsError={undefined}
      selectedProject={undefined}
      onSelectProject={onSelectProject}
      onRetryProjects={onRetryProjects}
      onSelectFigure={vi.fn()}
      onSelectComponent={vi.fn()}
      onRetry={vi.fn()}
      t={t}
    />)
    expect(screen.getByText(zh['projects.empty'])).toBeTruthy()
    view.rerender(<CaseList
      cases={[]}
      summary={undefined}
      selectedCaseId={undefined}
      snapshot={undefined}
      selectedFigureId={undefined}
      selectedComponentId={undefined}
      loading={false}
      error={undefined}
      pdirExpanded={false}
      onTogglePdir={vi.fn()}
      onSelectCase={vi.fn()}
      projectCatalog={{ supported: true, projects: [
        { ref: projectA, title: '项目 A', applicationType: 'invention' },
        { ref: projectB },
      ] }}
      projectsLoading={false}
      projectsError={undefined}
      selectedProject={projectB}
      onSelectProject={onSelectProject}
      onRetryProjects={onRetryProjects}
      onSelectFigure={vi.fn()}
      onSelectComponent={vi.fn()}
      onRetry={vi.fn()}
      t={t}
    />)
    expect(screen.queryByText(zh['projects.selectHint'])).toBeNull()
    expect(screen.queryByText(zh['cases.empty'])).toBeNull()
    expect(screen.getByTestId(`project-${String(matterId)}-${String(projectB.projectId)}`).textContent)
      .toContain(String(projectB.projectId))
    fireEvent.click(screen.getByTestId(`project-${String(matterId)}-${String(projectA.projectId)}`))
    expect(onSelectProject).toHaveBeenCalledWith(projectA)
    view.unmount()

    const failed = renderList({
      projectCatalog: undefined,
      projectsError: { code: 'NETWORK', message: 'offline' },
    })
    expect(screen.getByText(zh['projects.heading'])).toBeTruthy()
    expect(failed.queryByText(zh['cases.empty'])).toBeNull()
    expect(failed.getByTestId('projects-error').textContent).toContain(zh['error.network'])
    fireEvent.click(failed.getByRole('button', { name: zh['common.retry'] }))
    expect(onRetryProjects).toHaveBeenCalledTimes(2)
    failed.unmount()

    const named = renderList({
      cases: [{ ...makeSummary(), caseId: brandString<CaseSummary['caseId']>(matterId), title: '弹簧限位申请' }],
      projectCatalog: { supported: true, projects: [{ ref: projectA, title: '项目 A' }] },
    })
    expect(screen.getByTitle(String(matterId)).textContent).toBe('弹簧限位申请')
    named.unmount()
    cleanup()
  })
})

function viewerProps(overrides: Partial<FigureViewerProps> = {}): FigureViewerProps {
  const snapshot = makeSnapshot()
  return {
    snapshot,
    snapshotLoading: false,
    media: makeMedia(snapshot),
    mediaLoading: false,
    versions: [{
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      evidenceGrade: 'pdir',
      current: true,
    }],
    onSelectVersion: vi.fn(),
    onSelectCompareVersion: vi.fn(),
    comparedLoading: false,
    mode: 'original',
    onChangeMode: vi.fn(),
    zoom: 100,
    onChangeZoom: vi.fn(),
    onGoAbstract: vi.fn(),
    onRetry: vi.fn(),
    t,
    ...overrides,
  }
}

describe('FigureViewer branches', () => {
  it('renders approved badges, selects current/empty compare, and zooms out', () => {
    const snapshot = approved(makeSnapshot())
    const oldRef = `drawing_artifact@${'9'.repeat(64)}`
    const onSelectVersion = vi.fn()
    const onSelectCompareVersion = vi.fn()
    const onChangeZoom = vi.fn()
    render(
      <FigureViewer
        {...viewerProps({
          snapshot,
          media: makeMedia(snapshot),
          onSelectVersion,
          onSelectCompareVersion,
          onChangeZoom,
          versions: [
            { artifactRef: snapshot.artifactRef, artifactDigest: snapshot.artifactDigest, evidenceGrade: 'pdir', current: true },
            { artifactRef: oldRef, artifactDigest: '8'.repeat(64), evidenceGrade: 'pdir', current: false },
          ],
          comparedArtifactRef: oldRef,
        })}
      />,
    )
    expect(screen.getByTestId('approval-badge').getAttribute('data-state')).toBe('approved')
    fireEvent.change(screen.getByTestId('version-select'), { target: { value: snapshot.artifactRef } })
    expect(onSelectVersion).toHaveBeenCalledWith(undefined)
    fireEvent.change(screen.getByTestId('compare-version-select'), { target: { value: '' } })
    expect(onSelectCompareVersion).toHaveBeenCalledWith(undefined)
    fireEvent.click(screen.getByTestId('zoom-out'))
    expect(onChangeZoom).toHaveBeenCalledWith(75)
  })

  it('renders media error variants, abstract notice fallback, compared error, and loading state', () => {
    const base = viewerProps()
    render(<FigureViewer {...base} mediaError={{ code: 'ARTIFACT_UNREADABLE', message: 'bad' }} />)
    expect(screen.getByTestId('figure-media-error').textContent).toContain(zh['error.artifactCorrupt'])
    expect(screen.getByTestId('figure-media-error').textContent).toContain(zh['figure.missingMedia'])
    cleanup()

    render(<FigureViewer {...base} mediaError={{ code: 'ARTIFACT_UNREADABLE', message: '' }} />)
    expect(screen.getByTestId('figure-media-error').textContent).toContain(zh['error.artifactCorrupt'])
    expect(screen.getByTestId('figure-media-error').textContent).not.toContain(zh['figure.missingMedia'])
    cleanup()

    render(<FigureViewer {...base} mediaError={{ code: 'NETWORK', message: 'down' }} />)
    expect(screen.getByTestId('figure-media-error').textContent).toContain(zh['error.network'])
    cleanup()

    const nonAbstract = makeSnapshot({ abstractFigure: false })
    render(
      <FigureViewer
        {...base}
        snapshot={nonAbstract}
        media={makeMedia(nonAbstract)}
        summary={undefined}
        mode="abstract"
      />,
    )
    expect(screen.getByTestId('abstract-not-current').textContent).toContain(String(nonAbstract.figureNumber))
    cleanup()

    render(
      <FigureViewer
        {...base}
        comparedError={{ code: 'NETWORK', message: 'down' }}
        comparedLoading={true}
      />,
    )
    expect(screen.getByTestId('compare-error')).toBeTruthy()
    expect(screen.getByText(zh['common.loading'])).toBeTruthy()
  })
})

function issuePanelProps(overrides: Partial<IssuePanelProps> = {}): IssuePanelProps {
  const snapshot = makeSnapshot()
  return {
    summary: makeSummary(),
    snapshot,
    snapshotLoading: false,
    snapshotError: undefined,
    selectedIssueIndex: undefined,
    activeIssue: undefined,
    onSelectIssue: vi.fn(),
    specParagraph: undefined,
    specParagraphLoading: false,
    selectedComponentId: undefined,
    editAvailable: false,
    editBusy: false,
    editError: undefined,
    editFeedback: undefined,
    onApplyEdit: vi.fn(),
    onApproveRevision: vi.fn(),
    onRetry: vi.fn(),
    t,
    ...overrides,
  }
}

describe('IssuePanel branches', () => {
  it('renders empty hints and issue details with every optional fallback', () => {
    const emptySnapshot = makeSnapshot({ issues: [] })
    render(<IssuePanel {...issuePanelProps({ snapshot: emptySnapshot, activeIssue: undefined })} />)
    expect(screen.getByTestId('issue-detail-hint').textContent).toBe(zh['issues.empty'])
    cleanup()

    const snapshot = makeSnapshot()
    const noProblemIssue: FigureIssue = {
      version: 2,
      check: 'no-problem',
      severity: 'advisory',
      status: 'not_assessed',
      message: '没有定位原因',
      location: {},
      locatable: false,
    }
    const fallbackIssue: FigureIssue = {
      version: 2,
      check: 'fallback-check',
      severity: 'blocking',
      status: 'failed',
      message: '可选字段缺省',
      measured: { value: 2 },
      ruleSource: {},
      location: { componentId: COMPONENT_1, viewId: VIEW_ID },
      locatable: true,
    }
    const twoViews = withViewNames(snapshot, [undefined, '第二视图'])
    const withIssues = { ...twoViews, issues: [noProblemIssue, fallbackIssue] }
    const { rerender } = render(
      <IssuePanel
        {...issuePanelProps({
          snapshot: withIssues,
          activeIssue: fallbackIssue,
          summary: undefined,
        })}
      />,
    )
    const detail = screen.getByTestId('issue-detail')
    expect(detail.textContent).toContain(`图 ${String(withIssues.figureNumber)}`)
    expect(detail.textContent).toContain(String(VIEW_ID))
    expect(detail.textContent).toContain(zh['issues.measured'].replace('{value}', '2').replace('{unit}', ''))
    expect(screen.getByTestId('issue-0').textContent).toContain(zh['issues.notLocatable'].replace('{reason}', ''))
    rerender(
      <IssuePanel
        {...issuePanelProps({
          snapshot: withIssues,
          activeIssue: noProblemIssue,
        })}
      />,
    )
    expect(screen.getByTestId('issue-not-locatable').textContent).toContain(zh['issues.notLocatable'].replace('{reason}', ''))
    expect(screen.getAllByText(new RegExp(zh['issues.notLocatable'].replace('{reason}', ''), 'u')).length).toBeGreaterThan(1)
  })
})

describe('EditPanel branches', () => {
  function editProps(overrides: Partial<Parameters<typeof EditPanel>[0]> = {}): Parameters<typeof EditPanel>[0] {
    return {
      snapshot: makeEditableSnapshot(),
      available: true,
      selectedComponentId: undefined,
      busy: false,
      error: undefined,
      feedback: undefined,
      onApply: vi.fn(),
      onApprove: vi.fn(),
      t,
      ...overrides,
    }
  }

  it('returns null for unavailable or missing snapshot and handles approved feedback', () => {
    const { container, rerender } = render(<EditPanel {...editProps({ available: false })} />)
    expect(container.innerHTML).toBe('')
    rerender(<EditPanel {...editProps({ available: true, snapshot: undefined })} />)
    expect(container.innerHTML).toBe('')
    cleanup()

    const current = approved(makeEditableSnapshot())
    const onApply = vi.fn()
    render(
      <EditPanel
        {...editProps({
          snapshot: current,
          feedback: { status: 'applied' },
          onApply,
        })}
      />,
    )
    expect(screen.getByTestId('approval-current')).toBeTruthy()
    expect(screen.getByTestId('edit-feedback').textContent).toBe(zh['edit.feedbackApplied'].replace('{digest}', ''))
    cleanup()

    render(
      <EditPanel
        {...editProps({
          feedback: { status: 'awaiting-approval', artifactDigest: '1234567890abcdef' },
        })}
      />,
    )
    expect(screen.getByTestId('edit-feedback').textContent).toContain('1234567890ab')
    expect(screen.getByTestId('edit-feedback').getAttribute('data-status')).toBe('awaiting-approval')
  })

  it('wires annotation, anchor, component, and view select changes plus missing anchor values', () => {
    const snapshot = editableWithTwo()
    const onApply = vi.fn()
    render(<EditPanel {...editProps({ snapshot, onApply })} />)
    const annotationSelect = screen.getByTestId<HTMLSelectElement>('edit-annotation')
    fireEvent.change(annotationSelect, { target: { value: 'ann-2' } })
    expect(annotationSelect.value).toBe('ann-2')
    const anchorSelect = screen.getByTestId<HTMLSelectElement>('edit-anchor')
    fireEvent.change(anchorSelect, { target: { value: 'anchor-2' } })
    expect(anchorSelect.value).toBe('anchor-2')
    const componentSelect = screen.getByTestId<HTMLSelectElement>('edit-component')
    fireEvent.change(componentSelect, { target: { value: String(COMPONENT_2) } })
    expect(componentSelect.value).toBe(String(COMPONENT_2))
    const viewSelect = screen.getByTestId<HTMLSelectElement>('edit-view')
    fireEvent.change(viewSelect, { target: { value: 'view-2' } })
    expect(viewSelect.value).toBe('view-2')
    expect(screen.getByTestId('edit-view').textContent).toContain('view-2')
    cleanup()

    const noAnchors = makeEditableSnapshot()
    const geometry = noAnchors.pdir.geometry!
    const withoutAnchors = {
      ...noAnchors,
      pdir: { ...noAnchors.pdir, geometry: { ...geometry, anchors: [] } },
    }
    render(<EditPanel {...editProps({ snapshot: withoutAnchors })} />)
    expect(screen.getByTestId<HTMLSelectElement>('edit-anchor').value).toBe('')
    expect(screen.getByTestId<HTMLButtonElement>('edit-move-anchor').disabled).toBe(true)
    const ops: AnnotationPatchOp[] = []
    expect(ops).toEqual([])
  })
})

describe('WorkbenchView interaction branches', () => {
  it('selects components from the PDIR tree and toggles expansion', async () => {
    const componentIssue: FigureIssue = {
      version: 2,
      check: 'component-only',
      severity: 'advisory',
      status: 'failed',
      message: '仅定位到部件',
      location: { figureNumber: 1, componentId: COMPONENT_2 },
      locatable: true,
    }
    const snapshot = makeSnapshot({ issues: [componentIssue] })
    const api = makeApi({ summary: editableSummary(), snapshot })
    renderView(api)
    await screen.findByTestId('figure-frame')
    fireEvent.click(screen.getByTestId('pdir-component-part-2'))
    await waitFor(() => { expect(screen.getByTestId('highlighted-part').getAttribute('data-component-id')).toBe('part-2') })
    expect(screen.getByTestId('issue-detail').textContent).toContain('仅定位到部件')
    fireEvent.click(screen.getByTestId('pdir-component-part-1'))
    await waitFor(() => { expect(screen.queryByTestId('issue-detail')).toBeNull() })
    fireEvent.click(screen.getByTestId('pdir-tree-expand'))
    expect(screen.queryByTestId('pdir-parts')).toBeNull()
    fireEvent.click(screen.getByTestId('pdir-tree-expand'))
    expect(screen.getByTestId('pdir-parts')).toBeTruthy()
  })
})
