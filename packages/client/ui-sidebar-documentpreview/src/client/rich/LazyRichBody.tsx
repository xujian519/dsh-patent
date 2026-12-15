/** Load the Tiptap-backed Rich Markdown editor only when its body mounts. */
import { Component, lazy, Suspense, useCallback, useMemo, useState, type ReactNode } from 'react'
import type { RichBodyProps } from './RichBody.tsx'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import css from './RichMarkdown.module.css'

interface BoundaryProps {
  readonly t: RichBodyProps['t']
  readonly onRetry: () => void
  readonly children: ReactNode
}

interface BoundaryState {
  readonly failed: boolean
}

/** Contain chunk-load and render failures so other viewers stay usable. */
class RichLoadBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true }
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className={css.panel} role="alert" data-rich-load-failed>
        <span>{this.props.t('loadFailed')}</span>
        <button type="button" className={css.primaryButton} onClick={this.props.onRetry}>
          {this.props.t('retry')}
        </button>
      </div>
    )
  }
}

/**
 * Suspend while the package-local Rich chunk arrives, with a retryable failure UI.
 * @param props - Rich body props supplied by the document slot.
 * @returns the deferred Rich editor.
 */
export function LazyRichBody(props: RichBodyProps): ReactNode {
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => { setAttempt(value => value + 1) }, [])
  const Loaded = useMemo(
    () => lazy(async () => ({ default: (await import('./RichBody.tsx')).RichBody })),
    [attempt],
  )
  return (
    <RichLoadBoundary key={attempt} t={props.t} onRetry={retry}>
      <Suspense fallback={(
        <div className={css.panel}>
          <LoadingIndicator label={props.t('loading')} />
        </div>
      )}
      >
        <Loaded {...props} />
      </Suspense>
    </RichLoadBoundary>
  )
}
