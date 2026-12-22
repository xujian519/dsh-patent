/** Left column: case list, figure list, and the PDIR-S tree. */
import type { ReactNode } from 'react'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  ProjectRef,
  ProjectWorkbenchCatalog,
  ProjectWorkbenchOption,
} from '@deepseek-ai/dsh-patent-workbench/types'
import {
  applicationLabelKey, errorCopyKey, type WorkbenchClientError, type WorkbenchTranslate,
} from './workbench-model.ts'
import { PdirTree } from './PdirTree.tsx'
import css from './WorkbenchView.module.css'

/** Props of the case/figure/PDIR column. */
export type CaseListProps = {
  readonly cases: readonly CaseSummary[]
  readonly selectedCaseId?: string | undefined
  readonly summary?: CaseSummary | undefined
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selectedFigureId?: string | undefined
  readonly selectedComponentId?: string | undefined
  readonly loading: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly pdirExpanded: boolean
  readonly onTogglePdir: () => void
  readonly onSelectCase: (caseId: string) => void
  readonly projectCatalog?: ProjectWorkbenchCatalog | undefined
  readonly projectsLoading: boolean
  readonly projectsSettled?: boolean | undefined
  readonly projectsError?: WorkbenchClientError | undefined
  readonly selectedProject?: ProjectRef | undefined
  readonly onSelectProject: (project: ProjectRef) => void
  readonly onRetryProjects: () => void
  readonly onSelectFigure: (figureId: string) => void
  readonly onSelectComponent: (componentId: string) => void
  readonly onRetry: () => void
  readonly t: WorkbenchTranslate
}

/** Locate the abstract-figure summary line without nested conditionals. */
function abstractSummaryText(summary: CaseSummary, t: WorkbenchTranslate): string {
  if (summary.abstractFigureNumber === undefined) return t('abstract.none')
  return t('abstract.assigned', { number: summary.abstractFigureNumber })
}

function groupProjects(projects: readonly ProjectWorkbenchOption[]): readonly {
  readonly matterId: ProjectWorkbenchOption['ref']['matterId']
  readonly projects: readonly ProjectWorkbenchOption[]
}[] {
  const groups = new Map<string, { matterId: ProjectWorkbenchOption['ref']['matterId']; projects: ProjectWorkbenchOption[] }>()
  for (const project of projects) {
    const key = String(project.ref.matterId)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { matterId: project.ref.matterId, projects: [project] })
    else group.projects.push(project)
  }
  return [...groups.values()]
}

type ProjectChoiceProps = Pick<
  CaseListProps,
  'cases' | 'projectCatalog' | 'projectsLoading' | 'projectsSettled' | 'projectsError' | 'selectedProject' | 'onSelectProject' | 'onRetryProjects' | 't'
>

function projectMatterLabel(matterId: ProjectRef['matterId'], cases: readonly CaseSummary[]): string {
  const summary = cases.find(item => String(item.caseId) === String(matterId))
  return summary?.title ?? String(matterId)
}

function ProjectButton({ project, selected, onSelectProject, t }: {
  readonly project: ProjectWorkbenchOption
  readonly selected: boolean
  readonly onSelectProject: (project: ProjectRef) => void
  readonly t: WorkbenchTranslate
}): ReactNode {
  const className = selected ? css.itemSelected : css.item
  const title = project.title ?? String(project.ref.projectId)
  const meta = project.applicationType === undefined
    ? String(project.ref.projectId)
    : t(applicationLabelKey(project.applicationType))
  return (
    <li>
      <button
        type="button"
        className={className}
        onClick={() => { onSelectProject(project.ref) }}
        aria-pressed={selected}
        data-testid={`project-${String(project.ref.matterId)}-${String(project.ref.projectId)}`}
      >
        <span className={css.itemTitle}>{title}</span>
        <span className={css.itemMeta}>{meta}</span>
      </button>
    </li>
  )
}

function ProjectChoices({
  cases, projectCatalog, projectsLoading, projectsSettled, projectsError, selectedProject, onSelectProject, onRetryProjects, t,
}: ProjectChoiceProps): ReactNode {
  const supported = projectCatalog?.supported === true
  const retrying = projectsSettled === true && projectsLoading
  if (!supported && projectsError === undefined && !retrying) return null
  const groups = supported ? groupProjects(projectCatalog.projects) : []
  const showPrompt = selectedProject === undefined && groups.length > 0
  return (
    <section className={css.projectSection} aria-label={t('projects.heading')}>
      <h3 className={css.sectionTitle}>{t('projects.heading')}</h3>
      {projectsLoading ? <p className={css.muted}>{t('common.loading')}</p> : null}
      {projectsError !== undefined ? (
        <div className={css.errorBox} role="alert" data-testid="projects-error">
          <p className={css.errorText}>{t(errorCopyKey(projectsError))}</p>
          <button type="button" className={css.smallButton} onClick={onRetryProjects}>{t('common.retry')}</button>
        </div>
      ) : null}
      {!projectsLoading && projectsError === undefined && groups.length === 0
        ? <p className={css.muted}>{t('projects.empty')}</p>
        : null}
      {groups.length > 0 ? (
        <ul className={css.projectGroups}>
          {groups.map(group => (
            <li key={String(group.matterId)} className={css.projectGroup}>
              <span className={css.projectMatter} title={String(group.matterId)}>
                {projectMatterLabel(group.matterId, cases)}
              </span>
              <ul className={css.itemList}>
                {group.projects.map(project => (
                  <ProjectButton
                    key={String(project.ref.projectId)}
                    project={project}
                    selected={selectedProject?.matterId === project.ref.matterId
                      && selectedProject.projectId === project.ref.projectId}
                    onSelectProject={onSelectProject}
                    t={t}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {showPrompt ? <p className={css.muted}>{t('projects.selectHint')}</p> : null}
    </section>
  )
}

/**
 * Render the cases, figures, and PDIR tree panel.
 * @param props - Case, figure, tree, and callback inputs.
 * @returns The left column.
 */
export function CaseList({
  cases,
  selectedCaseId,
  summary,
  snapshot,
  selectedFigureId,
  selectedComponentId,
  loading,
  error,
  pdirExpanded,
  onTogglePdir,
  onSelectCase,
  projectCatalog,
  projectsLoading,
  projectsSettled,
  projectsError,
  selectedProject,
  onSelectProject,
  onRetryProjects,
  onSelectFigure,
  onSelectComponent,
  onRetry,
  t,
}: CaseListProps): ReactNode {
  return (
    <div className={css.panel} data-testid="panel-cases">
      <h2 className={css.panelTitle}>{t('cases.heading')}</h2>
      <ProjectChoices
        cases={cases}
        projectCatalog={projectCatalog}
        projectsLoading={projectsLoading}
        projectsSettled={projectsSettled}
        projectsError={projectsError}
        selectedProject={selectedProject}
        onSelectProject={onSelectProject}
        onRetryProjects={onRetryProjects}
        t={t}
      />
      {loading ? <p className={css.muted}>{t('common.loading')}</p> : null}
      {error !== undefined ? (
        <div className={css.errorBox} role="alert">
          <p className={css.errorText}>{t(errorCopyKey(error))}</p>
          <button type="button" className={css.smallButton} onClick={onRetry}>{t('common.retry')}</button>
        </div>
      ) : null}
      {!loading && error === undefined && cases.length === 0
        && projectCatalog?.supported !== true && !projectsLoading && projectsError === undefined ? (
          <p className={css.muted}>{t('cases.empty')}</p>
        ) : null}
      {cases.length > 0 ? (
        <ul className={css.itemList}>
          {cases.map(item => (
            <li key={String(item.caseId)}>
              <button
                type="button"
                className={selectedCaseId === String(item.caseId) ? css.itemSelected : css.item}
                onClick={() => { onSelectCase(String(item.caseId)) }}
                aria-pressed={selectedCaseId === String(item.caseId)}
                data-testid={`case-${String(item.caseId)}`}
              >
                <span className={css.itemTitle}>{item.title ?? String(item.caseId)}</span>
                <span className={css.itemMeta}>{t(applicationLabelKey(item.applicationType))}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {summary !== undefined && (
        <section className={css.section} aria-label={t('figures.heading')}>
          <h3 className={css.sectionTitle}>{t('figures.heading')}</h3>
          <p className={css.metaLine}>{abstractSummaryText(summary, t)}</p>
          {summary.currentVersions.length === 0 ? (
            <p className={css.muted}>{t('figures.empty')}</p>
          ) : (
            <ul className={css.itemList}>
              {summary.currentVersions.map((version) => {
                const isSelected = selectedFigureId === String(version.figureId)
                const isAbstract = summary.abstractFigureNumber === version.figureNumber
                return (
                  <li key={String(version.figureId)}>
                    <button
                      type="button"
                      className={isSelected ? css.itemSelected : css.item}
                      onClick={() => { onSelectFigure(String(version.figureId)) }}
                      aria-pressed={isSelected}
                      data-testid={`figure-${String(version.figureNumber)}`}
                    >
                      <span className={css.itemTitle}>{t('figure.label', { number: version.figureNumber })}</span>
                      {isAbstract ? <span className={css.badge}>{t('figure.abstractBadge')}</span> : null}
                      <span className={css.itemMeta}>{version.artifactDigest.slice(0, 10)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <PdirTree
            snapshot={snapshot}
            selectedComponentId={selectedComponentId}
            expanded={pdirExpanded}
            onToggle={onTogglePdir}
            onSelectComponent={onSelectComponent}
            t={t}
          />
        </section>
      )}
    </div>
  )
}
