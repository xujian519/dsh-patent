/** Excel registration remains independent of the Office conversion service. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { binaryDocumentPath, DocumentPreviewRegistry } from '../src/client/contract/registry.ts'
import { EXCEL_DEFAULTS } from '../src/defaults.ts'
import type { ExcelLimits } from '../src/types.ts'
import { apply } from '../src/client/excel/index.ts'
import { LazyExcelBody } from '../src/client/excel/LazyExcelBody.tsx'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/excel/locales.ts'

/** Injected Excel face shape observed by these registration tests. */
type ExcelInjectedOptions = {
  inject: () => {
    limits: ExcelLimits
    hooks: { excelConfig: { getSnapshot: () => ExcelLimits; subscribe: (listener: () => void) => () => void } }
  }
}

it('registers CSV/TSV reads and the Office spreadsheet fallback slot', async () => {
  const ctx = new Context()
  const registry = new DocumentPreviewRegistry()
  const removeLocale = vi.fn()
  const removeBody = vi.fn()
  const registerLocale = vi.fn(() => removeLocale)
  const register = vi.fn((_options: unknown, _component: unknown) => removeBody)
  ctx.provide('documentPreviews', registry)
  ctx.provide('locale', { register: registerLocale, bind: () => makeTranslate(en) } as never)
  ctx.provide('slots', { inject: (_name: string, callback: () => () => void) => callback(), register } as never)
  const limits = EXCEL_DEFAULTS
  const fiber = ctx.use({ apply: (scope) => { apply(scope, limits) } })
  try {
    await fiber.await()
    for (const path of ['table.CSV', 'table.tsv']) {
      const candidate = registry.candidates(path)[0]!
      expect(candidate).toMatchObject({ loading: 'bytes-complete', wrap: false, binaryExtensions: [] })
      expect(candidate.title()).toBe('Spreadsheet')
      expect(binaryDocumentPath(registry.getSnapshot(), path)).toBe(false)
    }
    for (const path of ['budget.xlsx', 'legacy.xls']) expect(registry.candidates(path)).toEqual([])
    expect(registerLocale).toHaveBeenCalledWith('sidebarExcel', { zh, en, ja, es, fr, de, ru, pt })
    expect(register).toHaveBeenCalledTimes(2)
    expect(register.mock.calls[0]![1]).toBe(LazyExcelBody)
    const options = register.mock.calls[0]![0] as { inject: () => unknown }
    expect(options).toMatchObject({ locale: 'sidebarExcel' })
    expect(options.inject).toBeTypeOf('function')
    expect((options.inject() as { limits: unknown }).limits).toEqual(limits)
    const hooks = (options.inject() as { hooks: { excelConfig: { subscribe: (listener: () => void) => () => void } } }).hooks.excelConfig
    const stop = hooks.subscribe(() => {})
    expect(stop).toBeTypeOf('function')
    stop()
    const fallback = register.mock.calls[1]![0] as { inject: () => unknown }
    expect(fallback).toMatchObject({ name: 'sidebar.right.tab.document.office.spreadsheet' })
    expect((fallback.inject() as { limits: unknown }).limits).toEqual(limits)
  } finally { await fiber.dispose() }
  expect(registry.getSnapshot()).toEqual([])
  expect(removeLocale).toHaveBeenCalledOnce()
  expect(removeBody).toHaveBeenCalledTimes(2)
})

it('reports live Excel limits from a subscribed configuration source', async () => {
  const ctx = new Context()
  const registry = new DocumentPreviewRegistry()
  const register = vi.fn((_options: unknown, _component: unknown) => () => {})
  ctx.provide('documentPreviews', registry)
  ctx.provide('locale', { register: () => () => {}, bind: () => makeTranslate(en) } as never)
  ctx.provide('slots', { inject: (_name: string, callback: () => () => void) => callback(), register } as never)
  let current: ExcelLimits | undefined
  const listeners = new Set<() => void>()
  const ref = {
    get: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const fiber = ctx.use({ apply: (scope) => { apply(scope, ref) } })
  try {
    await fiber.await()
    const options = register.mock.calls[0]![0] as ExcelInjectedOptions
    expect(options.inject().limits).toEqual(EXCEL_DEFAULTS)
    expect(options.inject().hooks.excelConfig.getSnapshot()).toEqual(EXCEL_DEFAULTS)
    const stop = options.inject().hooks.excelConfig.subscribe(() => {})
    expect(stop).toBeTypeOf('function')
    stop()
    current = { ...EXCEL_DEFAULTS, maxCells: 5 }
    for (const listener of listeners) listener()
    expect(options.inject().limits.maxCells).toBe(5)
    expect(options.inject().hooks.excelConfig.getSnapshot().maxCells).toBe(5)
    current = { ...EXCEL_DEFAULTS, maxCells: 1 }
    for (const listener of listeners) listener()
    expect(options.inject().limits.maxCells).toBe(1)
    expect(options.inject().hooks.excelConfig.getSnapshot().maxCells).toBe(1)
  } finally {
    await fiber.dispose()
  }
})

it('reads live Excel limits from a function source', async () => {
  const ctx = new Context()
  const registry = new DocumentPreviewRegistry()
  const register = vi.fn((_options: unknown, _component: unknown) => () => {})
  ctx.provide('documentPreviews', registry)
  ctx.provide('locale', { register: () => () => {}, bind: () => makeTranslate(en) } as never)
  ctx.provide('slots', { inject: (_name: string, callback: () => () => void) => callback(), register } as never)
  let current = { ...EXCEL_DEFAULTS, maxCells: 9 }
  const fiber = ctx.use({ apply: (scope) => { apply(scope, () => current) } })
  try {
    await fiber.await()
    const options = register.mock.calls[0]![0] as ExcelInjectedOptions
    const hooks = options.inject().hooks.excelConfig
    expect(options.inject().limits.maxCells).toBe(9)
    expect(hooks.getSnapshot().maxCells).toBe(9)
    const stop = hooks.subscribe(() => {})
    expect(stop).toBeTypeOf('function')
    stop()
    current = { ...EXCEL_DEFAULTS, maxCells: 3 }
    expect(options.inject().limits.maxCells).toBe(3)
    expect(hooks.getSnapshot().maxCells).toBe(3)
  } finally {
    await fiber.dispose()
  }
})
