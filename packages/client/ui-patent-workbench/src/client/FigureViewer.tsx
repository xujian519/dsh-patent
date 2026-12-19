/** Middle column: immutable figure media preview, modes, zoom, and highlight overlay. */
import type { ReactNode } from 'react'
import type { PatentWorkbenchKey } from './locales.ts'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
} from '@deepseek-ai/dsh-patent-workbench/types'
import {
  errorCopyKey,
  isSnapshotAwaitingApproval,
  svgDataUrl,
  type HighlightBox,
  type WorkbenchClientError,
  type WorkbenchTranslate,
} from './workbench-model.ts'
import css from './WorkbenchView.module.css'

/** Preview modes offered for the selected immutable version. */
export type FigureMode = 'original' | 'abstract' | 'reduced'

/** Props of the figure preview column. */
export type FigureViewerProps = {
  readonly summary?: CaseSummary | undefined
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly snapshotLoading: boolean
  readonly snapshotError?: WorkbenchClientError | undefined
  readonly media?: WorkbenchFigureMediaPayload | undefined
  readonly mediaLoading: boolean
  readonly mediaError?: WorkbenchClientError | undefined
  readonly versions: readonly WorkbenchFigureVersion[]
  readonly selectedArtifactRef?: string | undefined
  readonly onSelectVersion: (artifactRef: string | undefined) => void
  readonly comparedArtifactRef?: string | undefined
  readonly onSelectCompareVersion: (artifactRef: string | undefined) => void
  readonly comparedSnapshot?: FigureCaseSnapshot | undefined
  readonly comparedMedia?: WorkbenchFigureMediaPayload | undefined
  readonly comparedLoading: boolean
  readonly comparedError?: WorkbenchClientError | undefined
  readonly mode: FigureMode
  readonly onChangeMode: (mode: FigureMode) => void
  readonly zoom: number
  readonly onChangeZoom: (zoom: number) => void
  readonly highlight?: HighlightBox | undefined
  readonly highlightedComponentId?: string | undefined
  readonly highlightLabel?: string | undefined
  readonly activeIssue?: FigureIssue | undefined
  readonly onGoAbstract: () => void
  readonly onRetry: () => void
  readonly t: WorkbenchTranslate
}

/** Locate one preview mode label key without nested conditionals. */
function modeLabelKey(mode: FigureMode): PatentWorkbenchKey {
  if (mode === 'original') return 'figure.mode.original'
  if (mode === 'abstract') return 'figure.mode.abstract'
  return 'figure.mode.reduced'
}

/** Rendered SVG plus optional highlight overlay in geometry-relative coordinates. */
function HighlightedImage({ media, zoom, alt, highlight, highlightedComponentId, highlightLabel }: {
  readonly media: WorkbenchFigureMediaPayload
  readonly zoom: number
  readonly alt: string
  readonly highlight?: HighlightBox | undefined
  readonly highlightedComponentId?: string | undefined
  readonly highlightLabel?: string | undefined
}): ReactNode {
  return (
    <div className={css.canvasInner} style={{ width: `${String(zoom)}%` }} data-zoom={zoom}>
      <img className={css.figureImage} src={svgDataUrl(media.svgText)} alt={alt} draggable={false} />
      {highlight !== undefined && (
        <div
          className={css.highlight}
          style={{
            left: `${String(highlight.leftPercent)}%`,
            top: `${String(highlight.topPercent)}%`,
            width: `${String(highlight.widthPercent)}%`,
            height: `${String(highlight.heightPercent)}%`,
          }}
          data-testid="highlighted-part"
          data-component-id={highlightedComponentId}
        >
          {highlightLabel !== undefined && <span className={css.highlightLabel}>{highlightLabel}</span>}
        </div>
      )}
    </div>
  )
}

/** Toolbar with version selection, preview mode buttons, and zoom controls. */
function FigureToolbar({
  snapshot,
  versions,
  selectedArtifactRef,
  onSelectVersion,
  comparedArtifactRef,
  onSelectCompareVersion,
  mode,
  onChangeMode,
  zoom,
  onChangeZoom,
  t,
}: Pick<FigureViewerProps,
  'snapshot' | 'versions' | 'selectedArtifactRef' | 'onSelectVersion'
  | 'comparedArtifactRef' | 'onSelectCompareVersion'
  | 'mode' | 'onChangeMode' | 'zoom' | 'onChangeZoom' | 't'>): ReactNode {
  const currentRef = versions.find(version => version.current)?.artifactRef ?? snapshot?.artifactRef
  const selectedRef = selectedArtifactRef ?? currentRef ?? ''
  const historicalVersions = versions.filter(version => !version.current)
  let approvalBadge: ReactNode = null
  if (snapshot !== undefined) {
    const pending = isSnapshotAwaitingApproval(snapshot)
    approvalBadge = (
      <span
        className={pending ? css.pendingBadge : css.badge}
        data-testid="approval-badge"
        data-state={pending ? 'pending' : 'approved'}
      >
        {t(pending ? 'figure.approvalPendingBadge' : 'figure.approvalApprovedBadge')}
      </span>
    )
  }
  return (
    <>
      <div className={css.viewerHeader}>
        <h2 className={css.panelTitle}>
          {snapshot === undefined ? t('figure.heading') : t('figure.label', { number: snapshot.figureNumber })}
        </h2>
        {snapshot?.abstractFigure === true ? <span className={css.badge}>{t('figure.abstractBadge')}</span> : null}
        {approvalBadge}
        {snapshot === undefined ? null : (
          <span
            className={css.digest}
            data-testid="artifact-digest"
            title={`${t('figure.digestLabel')}: ${snapshot.artifactDigest}`}
          >
            {snapshot.artifactDigest.slice(0, 12)}
          </span>
        )}
        {versions.length === 0 ? null : (
          <label className={css.versionField}>
            <span>{t('figure.versionLabel')}</span>
            <select
              className={css.select}
              value={selectedRef}
              aria-label={t('figure.versionLabel')}
              data-testid="version-select"
              onChange={(event) => {
                const next = event.target.value
                onSelectVersion(next === currentRef ? undefined : next)
              }}
            >
              {versions.map(version => (
                <option key={version.artifactRef} value={version.artifactRef}>
                  {version.current ? `${t('figure.currentVersion')} · ` : ''}{version.artifactDigest.slice(0, 12)}
                </option>
              ))}
            </select>
          </label>
        )}
        {historicalVersions.length === 0 ? null : (
          <label className={css.versionField}>
            <span>{t('figure.compareLabel')}</span>
            <select
              className={css.select}
              value={comparedArtifactRef ?? ''}
              aria-label={t('figure.compareLabel')}
              data-testid="compare-version-select"
              onChange={(event) => {
                const next = event.target.value
                onSelectCompareVersion(next === '' ? undefined : next)
              }}
            >
              <option value="">{t('figure.compareNone')}</option>
              {historicalVersions.map(version => (
                <option key={version.artifactRef} value={version.artifactRef}>
                  {version.artifactDigest.slice(0, 12)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className={css.toolbar}>
        <div className={css.modeGroup} role="group" aria-label={t('figure.heading')}>
          {(['original', 'abstract', 'reduced'] as const).map(candidate => (
            <button
              key={candidate}
              type="button"
              className={mode === candidate ? css.modeButtonActive : css.modeButton}
              aria-pressed={mode === candidate}
              data-testid={`figure-mode-${candidate}`}
              onClick={() => { onChangeMode(candidate) }}
            >
              {t(modeLabelKey(candidate))}
            </button>
          ))}
        </div>
        <div className={css.zoomGroup} role="group" aria-label={t('figure.heading')}>
          <button
            type="button"
            className={css.smallButton}
            onClick={() => { onChangeZoom(Math.max(50, zoom - 25)) }}
            aria-label={t('figure.zoomOut')}
            data-testid="zoom-out"
          >
            −
          </button>
          <span className={css.zoomValue} data-testid="zoom-value">{t('figure.zoomValue', { value: zoom })}</span>
          <button
            type="button"
            className={css.smallButton}
            onClick={() => { onChangeZoom(Math.min(200, zoom + 25)) }}
            aria-label={t('figure.zoomIn')}
            data-testid="zoom-in"
          >
            +
          </button>
          <button
            type="button"
            className={css.smallButton}
            onClick={() => { onChangeZoom(100) }}
            aria-label={t('figure.zoomReset')}
            data-testid="zoom-reset"
          >
            100%
          </button>
        </div>
      </div>
    </>
  )
}

/** Compare frame for one historical immutable version read alongside the selected version. */
function CompareFrame({ snapshot, media, t }: {
  readonly snapshot: FigureCaseSnapshot
  readonly media: WorkbenchFigureMediaPayload
  readonly t: WorkbenchTranslate
}): ReactNode {
  const label = t('figure.compareFrameLabel', { number: snapshot.figureNumber })
  return (
    <figure className={css.compareFrame} aria-label={label} data-testid="compare-frame">
      <figcaption className={css.frameCaption}>
        {t('figure.compareDigest', { digest: snapshot.artifactDigest.slice(0, 12) })}
      </figcaption>
      <div className={css.canvas} data-testid="compare-preview">
        <img className={css.figureImage} src={svgDataUrl(media.svgText)} alt={label} draggable={false} />
      </div>
    </figure>
  )
}

/** Framed preview for original, abstract, and reduced modes. */
function FigureFrame({
  snapshot,
  media,
  mode,
  zoom,
  highlight,
  highlightedComponentId,
  highlightLabel,
  t,
}: Pick<FigureViewerProps, 'mode' | 'zoom' | 'highlight' | 'highlightedComponentId' | 'highlightLabel' | 't'> & {
  readonly snapshot: FigureCaseSnapshot
  readonly media: WorkbenchFigureMediaPayload
}): ReactNode {
  const label = t('figure.label', { number: snapshot.figureNumber })
  const image = (
    <HighlightedImage
      media={media}
      zoom={zoom}
      alt={label}
      highlight={highlight}
      highlightedComponentId={highlightedComponentId}
      highlightLabel={highlightLabel}
    />
  )
  if (mode === 'reduced') {
    return (
      <figure className={css.figureFrame} aria-label={label} data-testid="figure-frame">
        <div className={css.previewFrame} data-testid="reduced-preview">
          <figcaption className={css.frameCaption}>{t('figure.reducedBox')}</figcaption>
          <div className={css.reducedCanvas}>{image}</div>
          <p className={css.notice}>{t('figure.reducedNotice')}</p>
        </div>
      </figure>
    )
  }
  if (mode === 'abstract') {
    return (
      <figure className={css.figureFrame} aria-label={label} data-testid="figure-frame">
        <div className={css.previewFrame} data-testid="abstract-preview">
          <figcaption className={css.frameCaption}>{t('abstract.assigned', { number: snapshot.figureNumber })}</figcaption>
          <div className={css.abstractCanvas}>{image}</div>
        </div>
      </figure>
    )
  }
  return (
    <figure className={css.figureFrame} aria-label={label} data-testid="figure-frame">
      <div className={css.canvas}>{image}</div>
    </figure>
  )
}

/** Build the localized media error text without a nested conditional expression. */
function mediaErrorMessage(error: WorkbenchClientError, t: WorkbenchTranslate): string {
  if (error.code === 'ARTIFACT_UNREADABLE' && error.message !== '') {
    return `${t('error.artifactCorrupt')} (${t('figure.missingMedia')})`
  }
  return t(errorCopyKey(error))
}

/**
 * Render the preview toolbar and figure canvas.
 * @param props - Snapshot, media, mode, zoom, highlight, and callback inputs.
 * @returns The middle column.
 */
export function FigureViewer({
  summary,
  snapshot,
  snapshotLoading,
  snapshotError,
  media,
  mediaLoading,
  mediaError,
  versions,
  selectedArtifactRef,
  onSelectVersion,
  comparedArtifactRef,
  onSelectCompareVersion,
  comparedSnapshot,
  comparedMedia,
  comparedLoading,
  comparedError,
  mode,
  onChangeMode,
  zoom,
  onChangeZoom,
  highlight,
  highlightedComponentId,
  highlightLabel,
  activeIssue,
  onGoAbstract,
  onRetry,
  t,
}: FigureViewerProps): ReactNode {
  const abstractVersion = summary?.currentVersions.find(version =>
    version.figureNumber === summary.abstractFigureNumber)
  const showMedia = snapshot !== undefined && snapshotError === undefined && mediaError === undefined
    && !mediaLoading && media !== undefined && !(mode === 'abstract' && !snapshot.abstractFigure)
  const showCompare = comparedSnapshot !== undefined && comparedMedia !== undefined
    && comparedError === undefined && !comparedLoading
  const compareGridClass = showCompare ? css.compareGrid : undefined
  let compareFrame: ReactNode = null
  if (comparedSnapshot !== undefined && comparedMedia !== undefined && showCompare) {
    compareFrame = <CompareFrame snapshot={comparedSnapshot} media={comparedMedia} t={t} />
  }
  return (
    <div className={css.panel} data-testid="panel-figure">
      <FigureToolbar
        snapshot={snapshot}
        versions={versions}
        selectedArtifactRef={selectedArtifactRef}
        onSelectVersion={onSelectVersion}
        comparedArtifactRef={comparedArtifactRef}
        onSelectCompareVersion={onSelectCompareVersion}
        mode={mode}
        onChangeMode={onChangeMode}
        zoom={zoom}
        onChangeZoom={onChangeZoom}
        t={t}
      />
      {snapshot?.pdir.geometry === undefined && snapshot !== undefined && !snapshotLoading
        ? <p className={css.notice} data-testid="geometry-missing">{t('figure.geometryMissing')}</p>
        : null}
      <div className={css.canvasArea} data-testid="figure-canvas-area">
        {snapshotLoading ? <p className={css.muted}>{t('figure.loading')}</p> : null}
        {snapshotError !== undefined ? (
          <div className={css.errorBox} role="alert" data-testid="figure-error">
            <p className={css.errorText}>{t(errorCopyKey(snapshotError))}</p>
            <button type="button" className={css.smallButton} onClick={onRetry}>{t('common.retry')}</button>
          </div>
        ) : null}
        {!snapshotLoading && snapshotError === undefined && snapshot === undefined
          ? <p className={css.muted}>{t('figure.heading')}</p>
          : null}
        {snapshot !== undefined && snapshotError === undefined && mode === 'abstract' && !snapshot.abstractFigure ? (
          <div className={css.noticeBox} data-testid="abstract-not-current">
            <p>{t('figure.abstractNotCurrent', { number: summary?.abstractFigureNumber ?? snapshot.figureNumber })}</p>
            {abstractVersion !== undefined && (
              <button type="button" className={css.smallButton} onClick={onGoAbstract}>{t('figure.goAbstract')}</button>
            )}
          </div>
        ) : null}
        {snapshot !== undefined && snapshotError === undefined && mediaLoading
          ? <p className={css.muted}>{t('figure.loading')}</p>
          : null}
        {mediaError !== undefined ? (
          <div className={css.errorBox} role="alert" data-testid="figure-media-error">
            <p className={css.errorText}>{mediaErrorMessage(mediaError, t)}</p>
            <button type="button" className={css.smallButton} onClick={onRetry}>{t('common.retry')}</button>
          </div>
        ) : null}
        {comparedError !== undefined ? (
          <div className={css.errorBox} role="alert" data-testid="compare-error">
            <p className={css.errorText}>{t(errorCopyKey(comparedError))}</p>
          </div>
        ) : null}
        {comparedLoading ? <p className={css.muted}>{t('common.loading')}</p> : null}
        {showMedia ? (
          <div className={compareGridClass} data-testid="figure-compare-grid">
            <FigureFrame
              snapshot={snapshot}
              media={media}
              mode={mode}
              zoom={zoom}
              highlight={highlight}
              highlightedComponentId={highlightedComponentId}
              highlightLabel={highlightLabel}
              t={t}
            />
            {compareFrame}
          </div>
        ) : null}
        {activeIssue?.locatable === true && highlight === undefined && snapshot !== undefined && mode === 'original'
          ? <p className={css.notice} data-testid="figure-only-location">{t('issues.onlyFigure')}</p>
          : null}
      </div>
    </div>
  )
}
