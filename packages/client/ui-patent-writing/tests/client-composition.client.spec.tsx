// @vitest-environment jsdom
/**
 * Product composition: mount the plugin with the real slot registry, locale
 * runtime, and Remote test service, then render the injected view.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { WritingView } from '../src/client/WritingView.tsx'
import { apply, inject } from '../src/client/index.ts'
import { NS, zh } from '../src/client/locales.ts'
import type { WritingApi } from '../src/client/writing-model.ts'

afterEach(cleanup)

const MATTER_ID = `matter_${'1'.repeat(32)}` as WritingCaseDetail['matterId']
const PROJECT_ID = `project_${'2'.repeat(32)}` as WritingCaseDetail['projects'][number]['projectId']
const DOCUMENT_ID = `resource_${'3'.repeat(32)}` as WritingDocumentInfo['resourceId']
const REVISION_ID = `revision_${'4'.repeat(32)}` as WritingDocumentInfo['currentRevision']

const documentInfo: WritingDocumentInfo = {
  matterId: MATTER_ID,
  projectId: PROJECT_ID,
  resourceId: DOCUMENT_ID,
  relativePath: '04-撰写/说明书.md',
  documentType: 'spec',
  currentRevision: REVISION_ID,
  createdAt: '2026-12-22T00:00:00.000Z',
}

const caseDetail: WritingCaseDetail = {
  matterId: MATTER_ID,
  projects: [{ projectId: PROJECT_ID, title: '组合案件项目', documents: [documentInfo] }],
}

const documentContent: WritingDocumentContent = {
  ...documentInfo,
  revisionId: REVISION_ID,
  parentRevisionIds: [],
  contentDigest: `sha256:${'a'.repeat(64)}` as WritingDocumentContent['contentDigest'],
  content: '组合测试正文',
}

describe('ui-patent-writing real client composition', () => {
  it('registers translations and the view through real services, maps Remote results, and disposes cleanly', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.use(SlotRegistry)
    const slots = ctx.slots
    slots.register({
      name: 'root',
      children: { 'conversation.view': { kind: 'list', scope: 'session' } },
    }, (_props: { renderSlot?: unknown }) => null)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    ctx.provide('uiResponsive', {} as never)
    locale.setLocale('zh')

    const remote = {
      listAuthorizedMatters: vi.fn(async (_signal?: AbortSignal) => ({ ok: true as const, value: [MATTER_ID] })),
      openCase: vi.fn(async (_matterId: string, _signal?: AbortSignal) => ({ ok: true as const, value: caseDetail })),
      listDocuments: vi.fn(async (_matterId: string, _projectId: string, _signal?: AbortSignal) => ({
        ok: true as const,
        value: [documentInfo],
      })),
      readDocument: vi.fn(async (
        _matterId: string,
        _resourceId: string,
        _revisionId: string | null,
        _signal?: AbortSignal,
      ) => ({ ok: true as const, value: documentContent })),
      analyzeDocument: vi.fn(async () => ({
        ok: true as const,
        value: {
          ...documentInfo,
          revisionId: REVISION_ID,
          contentDigest: documentContent.contentDigest,
          sections: [{ kind: 'description' as const, start: 0, end: 6, text: '组合测试正文' }],
          claims: [],
          numberingIssues: [],
          referenceIssues: [],
        },
      })),
      listDocumentVersions: vi.fn(async () => ({ ok: true as const, value: [] })),
      listDocumentSnapshots: vi.fn(async () => ({ ok: true as const, value: [] })),
      listMaterials: vi.fn(async (_matterId: string, _signal?: AbortSignal) => ({
        ok: true as const,
        value: { materials: [], total: 0, truncated: false } satisfies WritingMaterialListResult,
      })),
      openMaterial: vi.fn(async () => ({ ok: false as const, error: { code: 'writing/material-not-found', message: 'none', details: {} } })),
    }
    new TestRemote(ctx, { patentWriting: remote })

    const fiber = await ctx.use({ apply, inject })
    await fiber.await()
    const entry = slots.entries('conversation.view').find(item => item.options.id === 'patent-writing')
    expect(entry).toMatchObject({
      options: { id: 'patent-writing', order: 41 },
      locale: NS,
      component: WritingView,
    })
    const t = locale.bind(NS)
    expect(t('view.writing')).toBe(zh['view.writing'])

    const injected = (entry!.inject as () => { readonly api: WritingApi })()
    expect(await injected.api.listAuthorizedMatters(new AbortController().signal))
      .toEqual({ ok: true, value: [String(MATTER_ID)] })
    expect(remote.listAuthorizedMatters).toHaveBeenCalledOnce()

    render(<WritingView api={injected.api} t={t} useMediaQuery={() => false} />)
    expect(await screen.findByText('组合测试正文')).toBeTruthy()
    expect(screen.getByRole('button', { name: /组合案件项目.*project_/ })).toBeTruthy()
    expect(remote.openCase).toHaveBeenCalledWith(MATTER_ID, expect.any(AbortSignal))
    expect(remote.readDocument).toHaveBeenCalledWith(
      MATTER_ID, DOCUMENT_ID, REVISION_ID, expect.any(AbortSignal),
    )

    await fiber.dispose()
    expect(slots.entries('conversation.view')).toHaveLength(0)
    expect(locale.bind(NS)('view.writing')).toBe('view.writing')
  })
})
