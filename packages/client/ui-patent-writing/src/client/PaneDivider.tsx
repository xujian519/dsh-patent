/** Keyboard- and pointer-resizable divider between adjacent desktop panes. */
import { useCallback, useRef } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import css from './WritingView.module.css'

const RESIZE_STEP = 16

function clampWidth(next: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, next))
}

/**
 * Render a vertical divider that reports clamped pane-width changes.
 * @param props - Localized label, current width, bounds, drag direction, and change callback.
 * @returns Focusable separator handle.
 */
export function PaneDivider({
  label, value, min, max, direction, onChange,
}: {
  readonly label: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly direction: 1 | -1
  readonly onChange: (value: number) => void
}): ReactNode {
  const drag = useRef<{ pointerId: number; startX: number; startValue: number } | undefined>(undefined)
  const onPointerDown = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startValue: value }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [value])
  const onPointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    onChange(clampWidth(active.startValue + (event.clientX - active.startX) * direction, min, max))
  }, [direction, max, min, onChange])
  const onPointerUp = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    drag.current = undefined
    event.currentTarget.releasePointerCapture(event.pointerId)
  }, [])
  const onLostPointerCapture = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = undefined
  }, [])
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    let delta: number
    if (event.key === 'ArrowLeft') delta = -RESIZE_STEP
    else if (event.key === 'ArrowRight') delta = RESIZE_STEP
    else return
    event.preventDefault()
    onChange(clampWidth(value + delta * direction, min, max))
  }, [direction, max, min, onChange, value])
  return (
    <button
      type="button"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className={css.paneDivider}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onLostPointerCapture}
      onLostPointerCapture={onLostPointerCapture}
      onKeyDown={onKeyDown}
    >
      <span className={css.paneDividerLine} aria-hidden="true" />
    </button>
  )
}
