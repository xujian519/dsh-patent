// @vitest-environment jsdom
/** VibeOffice metadata, dictionary, keyed slot, and renderer ordering registration. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { DocumentPreviewRegistry } from '../src/client/contract/registry.ts'
import { apply, VIBEOFFICE_BODY_ID, vibeOfficeBodyDefinition } from '../src/client/vibeoffice/index.ts'
import { VibeOfficeBody } from '../src/client/vibeoffice/VibeOfficeBody.tsx'
import { VIBEOFFICE_DEFAULTS } from '../src/defaults.ts'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/vibeoffice/locales.ts'

describe('VibeOffice registration', () => {
  it('registers a builtin complete-bytes DOCX renderer, its dictionary, and its keyed body, and disposes them', async () => {
    const ctx = new Context()
    const previews = new DocumentPreviewRegistry()
    const dictionaries = new Map<string, unknown>()
    const entries: Array<{ name: string; key: string; locale: string; inject?: () => unknown; component: unknown }> = []
    const register = vi.fn((options: Omit<typeof entries[number], 'component'>, component: unknown) => {
      const recorded = { ...options, component }
      entries.push(recorded)
      return () => { entries.splice(entries.indexOf(recorded), 1) }
    })
    ctx.provide('documentPreviews', previews)
    ctx.provide('locale', {
      register: (name: string, value: unknown) => { dictionaries.set(name, value); return () => { dictionaries.delete(name) } },
      bind: () => makeTranslate(en),
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, callback: () => () => void) => callback(), register,
    } as never)
    const fiber = ctx.use({ apply }, VIBEOFFICE_DEFAULTS)
    try {
      await fiber.await()
      expect(previews.candidates('REPORT.DOCX')).toMatchObject([
        { id: VIBEOFFICE_BODY_ID, extensions: ['docx'], binaryExtensions: ['docx'], priority: 'builtin', loading: 'bytes-complete', wrap: false },
      ])
      expect(previews.candidates('report.docx')[0]!.title()).toBe('Document preview')
      expect(previews.candidates('report.ppt')).toEqual([])
      expect(dictionaries.get('sidebarVibeOffice')).toEqual({ zh, en, ja, es, fr, de, ru, pt })
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ name: 'sidebar.right.tab.document', key: VIBEOFFICE_BODY_ID, locale: 'sidebarVibeOffice', component: VibeOfficeBody })
      expect(entries[0]!.inject?.()).toEqual({ timeoutMs: VIBEOFFICE_DEFAULTS.timeoutMs })
      await fiber.dispose()
      expect(previews.getSnapshot()).toEqual([])
      expect(entries).toEqual([])
      expect(dictionaries.size).toBe(0)
    } finally {
      await fiber.dispose()
    }
  })

  it('ranks the VibeOffice definition before a later DOCX definition for the same suffix', () => {
    const first = vibeOfficeBodyDefinition(() => 'VibeOffice')
    const previews = new DocumentPreviewRegistry()
    previews.register(first)
    previews.register({ id: 'later-office', extensions: ['docx'], priority: 'builtin', title: () => 'Office', loading: 'renderer', wrap: false })
    expect(previews.candidates('claim.docx').map(candidate => candidate.id)).toEqual([VIBEOFFICE_BODY_ID, 'later-office'])
  })
})
