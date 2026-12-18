/** Freezes the wall clock at the recorded day so the deadline report keeps its day counts on replay. */
import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name. */
export const name = 'snapshot-clock'

/** 2025-09-20 12:00 Asia/Shanghai, the day the recorded deadline report is computed against. */
const FIXED_NOW = Date.UTC(2025, 8, 20, 4, 0, 0)

const RealDate = Date

const FrozenDate = new Proxy(RealDate, {
  construct(target, args, newTarget) {
    return Reflect.construct(target, args.length === 0 ? [FIXED_NOW] : args, newTarget)
  },
  apply(): string {
    return new RealDate(FIXED_NOW).toString()
  },
  get(target, property, receiver) {
    if (property === 'now') return (): number => FIXED_NOW
    return Reflect.get(target, property, receiver)
  },
})

/**
 * Replace the global Date with the frozen clock and restore the real constructor on dispose.
 * @param ctx - plugin context owning the restore effect.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    globalThis.Date = FrozenDate
    return () => {
      globalThis.Date = RealDate
    }
  })
}
