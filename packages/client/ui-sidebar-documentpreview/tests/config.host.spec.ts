/** The Host entry declares the browser preview limits as synced Config and serves nothing itself. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as host from '../src/index.ts'
import { EXCEL_DEFAULTS, MARKDOWN_PREVIEW_DEFAULTS, OFFICE_DEFAULTS, VIBEOFFICE_DEFAULTS } from '../src/defaults.ts'

it('resolves each limit object to the shared defaults and rejects out-of-range limits', () => {
  const config = host.Config({})
  expect(config.office.get()).toEqual(OFFICE_DEFAULTS)
  expect(config.excel.get()).toEqual(EXCEL_DEFAULTS)
  expect(config.markdown.get()).toEqual(MARKDOWN_PREVIEW_DEFAULTS)
  expect(MARKDOWN_PREVIEW_DEFAULTS).toEqual({ allowRemoteImages: false })
  expect(OFFICE_DEFAULTS).toEqual({ maxCachedEntries: 8, maxCachedBytes: 64 * 1024 * 1024, maxPending: 8, maxReaders: 32,
    remoteReadTimeoutMs: 60_000 })
  expect(EXCEL_DEFAULTS).toEqual({
    maxBytes: 16 * 1024 * 1024, maxCells: 250_000, timeoutMs: 15_000,
    maxEntries: 4096, maxEntryBytes: 64 * 1024 * 1024, maxUncompressedBytes: 128 * 1024 * 1024,
  })
  expect(host.Config({ office: { maxCachedEntries: 2 } }).office.get()).toEqual({ ...OFFICE_DEFAULTS, maxCachedEntries: 2 })
  for (const key of ['maxCachedEntries', 'maxCachedBytes', 'maxPending', 'maxReaders', 'remoteReadTimeoutMs']) expect(() => host.Config({ office: { [key]: 0 } })).toThrow()
  for (const key of ['maxBytes', 'maxCells', 'timeoutMs', 'maxEntries', 'maxEntryBytes', 'maxUncompressedBytes']) expect(() => host.Config({ excel: { [key]: 0 } })).toThrow()
  expect(() => host.Config({ excel: { timeoutMs: 2_147_483_648 } })).toThrow()
  expect(() => host.Config({ office: { remoteReadTimeoutMs: 2_147_483_648 } })).toThrow()
})

it('accepts legacy newFilePreview values and keeps the old default', () => {
  expect(host.Config({}).newFilePreview.get()).toBe(false)
  for (const newFilePreview of [true, false]) expect(host.Config({ newFilePreview }).newFilePreview.get()).toBe(newFilePreview)
})

it('keeps the VibeOffice DOCX preview off by default and validates its switch and timeout', () => {
  expect(host.Config({}).vibeOfficePreview.get()).toEqual(VIBEOFFICE_DEFAULTS)
  expect(VIBEOFFICE_DEFAULTS).toEqual({ enabled: false, timeoutMs: 60_000 })
  expect(host.Config({ vibeOfficePreview: { enabled: true } }).vibeOfficePreview.get()).toEqual({ enabled: true, timeoutMs: 60_000 })
  expect(host.Config({ vibeOfficePreview: { enabled: false, timeoutMs: 5000 } }).vibeOfficePreview.get())
    .toEqual({ enabled: false, timeoutMs: 5000 })
  expect(() => host.Config({ vibeOfficePreview: { timeoutMs: 0 } })).toThrow()
  expect(() => host.Config({ vibeOfficePreview: { timeoutMs: 2_147_483_648 } })).toThrow()
})

it('activates without Host behavior', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const fiber = ctx.use(host, {})
  await fiber.await()
  await fiber.dispose()
})
