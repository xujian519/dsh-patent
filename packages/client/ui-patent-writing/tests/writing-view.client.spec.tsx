// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import { WritingView } from '../src/client/WritingView.tsx'
import { zh } from '../src/client/locales.ts'
import type { WritingApi, WritingApiResult, WritingClientError } from '../src/client/writing-model.ts'

afterEach(cleanup)

const MATTER_ID = `matter_${'1'.repeat(32)}` as WritingCaseDetail['matterId']
const PROJECT_ID = `project_${'2'.repeat(32)}` as WritingCaseDetail['projects'][number]['projectId']
const DOCUMENT_ID = `resource_${'3'.repeat(32)}` as WritingDocumentInfo['resourceId']
const REVISION_ID = `revision_${'4'.repeat(32)}` as WritingDocumentInfo['currentRevision']
const MATERIAL_ID = `resource_${'5'.repeat(32)}` as WritingDocumentInfo['resourceId']

function ok<T>(value: T): WritingApiResult<T> {
  return { ok: true, value }
}

function fail<T>(error: WritingClientError): WritingApiResult<T> {
  return { ok: false, error }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => { resolve = settle })
  return { promise, resolve }
}

type WritingApiMocks = { readonly [K in keyof WritingApi]: Mock<WritingApi[K]> }

function documentInfo(): WritingDocumentInfo {
  return {
    matterId: MATTER_ID,
    projectId: PROJECT_ID,
    resourceId: DOCUMENT_ID,
    relativePath: '04-撰写/说明书.md',
    documentType: 'spec',
    currentRevision: REVISION_ID,
    createdAt: '2026-12-22T00:00:00.000Z',
  }
}

function documentContent(content = '说明书正文'): WritingDocumentContent {
  return {
    ...documentInfo(),
    revisionId: REVISION_ID,
    parentRevisionIds: [],
    contentDigest: `sha256:${'a'.repeat(64)}` as WritingDocumentContent['contentDigest'],
    content,
  }
}

function materialInfo() {
  return {
    matterId: MATTER_ID,
    resourceId: MATERIAL_ID,
    revisionId: REVISION_ID,
    relativePath: '01-检索/附图材料.pdf',
    fileName: '附图材料.pdf',
    mediaType: 'application/pdf',
    byteLength: 4,
    contentDigest: `sha256:${'b'.repeat(64)}` as WritingMaterialListResult['materials'][number]['contentDigest'],
  }
}

function materialContent(): WritingMaterialContent {
  return { ...materialInfo(), dataBase64: 'JVBERi0=' }
}

function makeApi(): WritingApiMocks {
  const detail: WritingCaseDetail = {
    matterId: MATTER_ID,
    projects: [{
      projectId: PROJECT_ID,
      title: '示例项目',
      documents: [documentInfo()],
    }],
  }
  const listMaterials = vi.fn(async (_matterId: string, _signal?: AbortSignal) =>
    ok<WritingMaterialListResult>({ materials: [materialInfo()], total: 1, truncated: false }))
  return {
    listAuthorizedMatters: vi.fn(async (_signal?: AbortSignal) => ok<readonly string[]>([String(MATTER_ID)])),
    openCase: vi.fn(async (_matterId: string, _signal?: AbortSignal) => ok(detail)),
    listDocuments: vi.fn(async (_matterId: string, _projectId: string, _signal?: AbortSignal) =>
      ok<readonly WritingDocumentInfo[]>([documentInfo()])),
    readDocument: vi.fn(async (_matterId: string, _resourceId: string, _revisionId: string | null, _signal?: AbortSignal) =>
      ok(documentContent())),
    listMaterials,
    openMaterial: vi.fn(async (_matterId: string, _resourceId: string, _revisionId: string | null, _signal?: AbortSignal) =>
      ok(materialContent())),
  }
}

function renderView(api: WritingApi, narrow = false) {
  return render(
    <WritingView
      api={api}
      t={makeTranslate(zh)}
      useMediaQuery={() => narrow}
    />,
  )
}

describe('WritingView', () => {
  it('loads cases, projects, documents, and material PDFs through the read-only API', async () => {
    const api = makeApi()
    renderView(api)
    expect(screen.getAllByRole('status', { name: '正在加载…' }).length).toBeGreaterThan(0)
    expect(await screen.findByText('示例项目')).toBeTruthy()
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    expect(api.listAuthorizedMatters).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(api.openCase).toHaveBeenCalledWith(String(MATTER_ID), expect.any(AbortSignal))
    expect(api.listDocuments).toHaveBeenCalledWith(String(MATTER_ID), String(PROJECT_ID), expect.any(AbortSignal))
    expect(api.readDocument).toHaveBeenCalledWith(
      String(MATTER_ID), String(DOCUMENT_ID), String(REVISION_ID), expect.any(AbortSignal),
    )

    expect(await screen.findByText('附图材料.pdf')).toBeTruthy()
    expect(api.openMaterial).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /附图材料\.pdf/ }))
    const frame = await screen.findByTitle('PDF 预览')
    expect(frame.getAttribute('src')).toBe('data:application/pdf;base64,JVBERi0=')
    expect(api.openMaterial).toHaveBeenCalledWith(
      String(MATTER_ID), String(MATERIAL_ID), String(REVISION_ID), expect.any(AbortSignal),
    )
    expect(screen.getByText('application/pdf')).toBeTruthy()
    expect(screen.getByText('4 字节')).toBeTruthy()
  })

  it('renders localized empty states when no cases or materials exist', async () => {
    const api = makeApi()
    api.listAuthorizedMatters.mockResolvedValueOnce(ok<readonly string[]>([]))
    renderView(api)
    expect(await screen.findByText('没有已授权的受管案件。')).toBeTruthy()
    expect(api.openCase).not.toHaveBeenCalled()
  })

  it('shows a localized permission denial and retries the case list', async () => {
    const api = makeApi()
    api.listAuthorizedMatters.mockResolvedValueOnce(fail<readonly string[]>({
      code: 'writing/operation-not-allowed',
      message: 'denied',
    })).mockResolvedValueOnce(ok<readonly string[]>([String(MATTER_ID)]))
    renderView(api)
    expect(await screen.findByText('没有该操作的权限，请确认案件授权或限制后重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('示例项目')).toBeTruthy()
    expect(api.listAuthorizedMatters).toHaveBeenCalledTimes(2)
  })

  it('keeps document and material errors visible with retry and empty-document copy', async () => {
    const api = makeApi()
    api.readDocument.mockResolvedValueOnce(fail<WritingDocumentContent>({
      code: 'writing/document-unreadable',
      message: 'bad',
    })).mockResolvedValueOnce(ok(documentContent('')))
    api.openMaterial.mockResolvedValueOnce(fail<WritingMaterialContent>({
      code: 'writing/material-not-found',
      message: 'missing',
    })).mockResolvedValueOnce(ok(materialContent()))
    renderView(api)
    const documentAlert = (await screen.findByText('文稿内容无法读取，请联系管理员'))
    fireEvent.click(within(documentAlert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('文稿正文为空。')).toBeTruthy()

    const materialButton = await screen.findByRole('button', { name: /附图材料\.pdf/ })
    fireEvent.click(materialButton)
    const materialAlert = (await screen.findByText('材料未找到，请刷新列表后重试'))
    fireEvent.click(within(materialAlert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '重试' }))
    expect(await screen.findByTitle('PDF 预览')).toBeTruthy()
  })


  it('switches projects and documents, retries list failures, and renders empty lists', async () => {
    const api = makeApi()
    const secondProject = `project_${'6'.repeat(32)}` as WritingCaseDetail['projects'][number]['projectId']
    const secondDocument = `resource_${'7'.repeat(32)}` as WritingDocumentInfo['resourceId']
    const secondRevision = `revision_${'8'.repeat(32)}` as WritingDocumentInfo['currentRevision']
    api.openCase.mockResolvedValueOnce(ok<WritingCaseDetail>({
      matterId: MATTER_ID,
      projects: [
        { projectId: PROJECT_ID, title: '项目一', documents: [documentInfo()] },
        { projectId: secondProject, documents: [] },
      ],
    }))
    let firstProjectCalls = 0
    api.listDocuments.mockImplementation(async (_matterId: string, projectId: string) => {
      if (projectId === String(PROJECT_ID)) {
        firstProjectCalls += 1
        if (firstProjectCalls === 1) {
          return fail<readonly WritingDocumentInfo[]>({
            code: 'writing/project-not-found',
            message: 'missing project',
          })
        }
        return ok<readonly WritingDocumentInfo[]>([])
      }
      return ok<readonly WritingDocumentInfo[]>([
        {
          ...documentInfo(),
          projectId: secondProject,
          resourceId: secondDocument,
          relativePath: '04-撰写/权利要求书.md',
          documentType: 'claims',
          currentRevision: secondRevision,
        },
        documentInfo(),
      ])
    })
    api.listMaterials.mockResolvedValueOnce(fail<WritingMaterialListResult>({
      code: 'writing/service-unavailable',
      message: 'offline',
    })).mockResolvedValueOnce(ok<WritingMaterialListResult>({
      materials: [],
      total: 0,
      truncated: false,
    }))
    renderView(api)
    expect(await screen.findByText('项目未找到，请刷新案件后重试')).toBeTruthy()
    const documentSection = screen.getByText('项目未找到，请刷新案件后重试').closest('[role="alert"]') as HTMLElement
    fireEvent.click(within(documentSection).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('项目一')).toBeTruthy()
    expect(await screen.findByText('所选项目没有已提交文稿。')).toBeTruthy()
    expect(await screen.findByText('撰写服务当前不可用，请确认服务已挂载后重试')).toBeTruthy()
    const materialAlert = screen.getByText('撰写服务当前不可用，请确认服务已挂载后重试')
      .closest('[role="alert"]') as HTMLElement
    fireEvent.click(within(materialAlert).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('本案没有已提交 PDF 材料。')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: new RegExp(String(secondProject)) }))
    expect(await screen.findByRole('button', { name: /权利要求书 · 04-撰写\/权利要求书\.md/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /说明书 · 04-撰写\/说明书\.md/ }))
    expect(await screen.findByText('说明书正文')).toBeTruthy()
  })

  it('renders case and project-loading failures and truncated material hints', async () => {
    const api = makeApi()
    api.openCase.mockResolvedValueOnce(fail<WritingCaseDetail>({
      code: 'writing/case-unreadable',
      message: 'bad',
    }))
    api.listMaterials.mockResolvedValueOnce(ok<WritingMaterialListResult>({
      materials: [materialInfo()],
      total: 2,
      truncated: true,
    }))
    renderView(api)
    expect(await screen.findByText('案件状态无法读取，请确认应用版本与案件完整性')).toBeTruthy()
    expect(await screen.findByText('材料列表已截断，仅显示前一部分。')).toBeTruthy()
  })

  it('switches narrow panels with tabs and keeps material selection visible', async () => {
    const api = makeApi()
    renderView(api, true)
    expect(await screen.findByText('示例项目')).toBeTruthy()
    expect(screen.queryByText('文稿内容')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '文稿' }))
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    expect(screen.getByRole('tab', { name: '文稿' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: '材料' }))
    expect(await screen.findByText('材料预览')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '导航' }))
    expect(await screen.findByRole('button', { name: /附图材料\.pdf/ })).toBeTruthy()
  })

  it('keeps the selected case, project, document, and material stable on repeated clicks', async () => {
    const api = makeApi()
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    const matterButton = await screen.findByRole('button', { name: String(MATTER_ID) })
    const projectButton = screen.getByRole('button', { name: /示例项目.*project_/ })
    const documentButton = screen.getByRole('button', { name: /说明书 · 04-撰写\/说明书\.md/ })
    const materialButton = await screen.findByRole('button', { name: /附图材料\.pdf/ })

    const caseCalls = api.openCase.mock.calls.length
    fireEvent.click(matterButton)
    expect(api.openCase).toHaveBeenCalledTimes(caseCalls)
    expect(screen.getByText('示例项目')).toBeTruthy()
    expect(screen.getByText('说明书正文')).toBeTruthy()

    const documentListCalls = api.listDocuments.mock.calls.length
    fireEvent.click(projectButton)
    expect(api.listDocuments).toHaveBeenCalledTimes(documentListCalls)
    expect(documentButton.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('说明书正文')).toBeTruthy()

    const readCalls = api.readDocument.mock.calls.length
    fireEvent.click(documentButton)
    expect(api.readDocument).toHaveBeenCalledTimes(readCalls)
    expect(documentButton.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('说明书正文')).toBeTruthy()

    fireEvent.click(materialButton)
    await screen.findByTitle('PDF 预览')
    const materialCalls = api.openMaterial.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /附图材料\.pdf/ }))
    expect(api.openMaterial).toHaveBeenCalledTimes(materialCalls)
    expect(screen.getByTitle('PDF 预览').getAttribute('src')).toBe('data:application/pdf;base64,JVBERi0=')
    expect(materialButton.getAttribute('aria-pressed')).toBe('true')
    expect(api.listMaterials).toHaveBeenCalledTimes(1)
  })

  it('ignores a late case result after switching matters', async () => {
    const api = makeApi()
    const secondMatter = `matter_${'9'.repeat(32)}` as WritingCaseDetail['matterId']
    api.listAuthorizedMatters.mockResolvedValueOnce(ok<readonly string[]>([String(MATTER_ID), String(secondMatter)]))
    const slowCase = deferred<WritingApiResult<WritingCaseDetail>>()
    api.openCase.mockImplementation((matterId: string) => {
      if (matterId === String(MATTER_ID)) return slowCase.promise
      return Promise.resolve(ok<WritingCaseDetail>({ matterId: secondMatter, projects: [] }))
    })
    renderView(api)
    const secondButton = await screen.findByRole('button', { name: String(secondMatter) })
    fireEvent.click(secondButton)
    await waitFor(() => {
      expect(api.openCase).toHaveBeenCalledWith(String(secondMatter), expect.any(AbortSignal))
    })
    expect(await screen.findByText('本案没有已提交的项目。')).toBeTruthy()
    await act(async () => {
      slowCase.resolve(ok<WritingCaseDetail>({
        matterId: MATTER_ID,
        projects: [{ projectId: PROJECT_ID, title: '旧项目', documents: [documentInfo()] }],
      }))
      await slowCase.promise
    })
    expect(screen.queryByText('旧项目')).toBeNull()
    expect(screen.getByText('本案没有已提交的项目。')).toBeTruthy()
  })

  it('ignores late project documents after switching projects', async () => {
    const api = makeApi()
    const secondProject = `project_${'6'.repeat(32)}` as WritingCaseDetail['projects'][number]['projectId']
    const secondDocument = `resource_${'7'.repeat(32)}` as WritingDocumentInfo['resourceId']
    const secondRevision = `revision_${'8'.repeat(32)}` as WritingDocumentInfo['currentRevision']
    api.openCase.mockResolvedValueOnce(ok<WritingCaseDetail>({
      matterId: MATTER_ID,
      projects: [
        { projectId: PROJECT_ID, title: '项目一', documents: [documentInfo()] },
        { projectId: secondProject, title: '项目二', documents: [] },
      ],
    }))
    const slowDocuments = deferred<WritingApiResult<readonly WritingDocumentInfo[]>>()
    api.listDocuments.mockImplementation(async (_matterId: string, projectId: string) => {
      if (projectId === String(PROJECT_ID)) return slowDocuments.promise
      return ok<readonly WritingDocumentInfo[]>([
        {
          ...documentInfo(),
          projectId: secondProject,
          resourceId: secondDocument,
          relativePath: '04-撰写/新文稿.md',
          documentType: 'claims',
          currentRevision: secondRevision,
        },
      ])
    })
    api.readDocument.mockImplementation(async (_matterId: string, resourceId: string) => {
      if (resourceId === String(DOCUMENT_ID)) return ok(documentContent('旧文稿正文'))
      return ok({
        ...documentContent('新文稿正文'),
        resourceId: secondDocument,
        relativePath: '04-撰写/新文稿.md',
        revisionId: secondRevision,
      })
    })
    renderView(api)
    const secondProjectButton = await screen.findByRole('button', { name: new RegExp(String(secondProject)) })
    fireEvent.click(secondProjectButton)
    expect(await screen.findByText('新文稿正文')).toBeTruthy()
    await act(async () => {
      slowDocuments.resolve(ok<readonly WritingDocumentInfo[]>([
        { ...documentInfo(), relativePath: '04-撰写/旧文稿.md' },
      ]))
      await slowDocuments.promise
    })
    expect(screen.queryByText(/旧文稿/)).toBeNull()
    expect(screen.getByText('新文稿正文')).toBeTruthy()
  })

  it('ignores late document text after switching documents', async () => {
    const api = makeApi()
    const secondDocument = `resource_${'7'.repeat(32)}` as WritingDocumentInfo['resourceId']
    const secondRevision = `revision_${'8'.repeat(32)}` as WritingDocumentInfo['currentRevision']
    const secondInfo: WritingDocumentInfo = {
      ...documentInfo(),
      resourceId: secondDocument,
      relativePath: '04-撰写/权利要求书.md',
      documentType: 'claims',
      currentRevision: secondRevision,
    }
    api.openCase.mockResolvedValueOnce(ok<WritingCaseDetail>({
      matterId: MATTER_ID,
      projects: [{ projectId: PROJECT_ID, title: '示例项目', documents: [documentInfo(), secondInfo] }],
    }))
    api.listDocuments.mockResolvedValue(ok<readonly WritingDocumentInfo[]>([documentInfo(), secondInfo]))
    const slowText = deferred<WritingApiResult<WritingDocumentContent>>()
    api.readDocument.mockImplementation(async (_matterId: string, resourceId: string) => {
      if (resourceId === String(DOCUMENT_ID)) return slowText.promise
      return ok({
        ...documentContent('新文稿正文'),
        resourceId: secondDocument,
        relativePath: '04-撰写/权利要求书.md',
        revisionId: secondRevision,
      })
    })
    renderView(api)
    const secondDocumentButton = await screen.findByRole('button', { name: /权利要求书 · 04-撰写\/权利要求书\.md/ })
    await waitFor(() => {
      expect(api.readDocument).toHaveBeenCalledWith(
        String(MATTER_ID), String(DOCUMENT_ID), String(REVISION_ID), expect.any(AbortSignal),
      )
    })
    fireEvent.click(secondDocumentButton)
    expect(await screen.findByText('新文稿正文')).toBeTruthy()
    await act(async () => {
      slowText.resolve(ok(documentContent('旧文稿正文')))
      await slowText.promise
    })
    expect(screen.queryByText('旧文稿正文')).toBeNull()
    expect(screen.getByText('新文稿正文')).toBeTruthy()
  })

  it('ignores a late material result after selecting another material', async () => {
    const api = makeApi()
    const secondMaterial = `resource_${'a'.repeat(32)}` as WritingDocumentInfo['resourceId']
    const secondRevision = `revision_${'b'.repeat(32)}` as WritingDocumentInfo['currentRevision']
    api.listMaterials.mockResolvedValueOnce(ok<WritingMaterialListResult>({
      materials: [
        materialInfo(),
        {
          ...materialInfo(),
          resourceId: secondMaterial,
          revisionId: secondRevision,
          relativePath: '01-检索/新材料.pdf',
          fileName: '新材料.pdf',
        },
      ],
      total: 2,
      truncated: false,
    }))
    const slowMaterial = deferred<WritingApiResult<WritingMaterialContent>>()
    api.openMaterial.mockImplementation(async (_matterId: string, resourceId: string) => {
      if (resourceId === String(MATERIAL_ID)) return slowMaterial.promise
      return ok({ ...materialContent(), resourceId: secondMaterial, revisionId: secondRevision, fileName: '新材料.pdf', dataBase64: 'TkVX' })
    })
    renderView(api)
    fireEvent.click(await screen.findByRole('button', { name: /附图材料\.pdf/ }))
    await waitFor(() => {
      expect(api.openMaterial).toHaveBeenCalledWith(
        String(MATTER_ID), String(MATERIAL_ID), String(REVISION_ID), expect.any(AbortSignal),
      )
    })
    fireEvent.click(screen.getByRole('button', { name: /新材料\.pdf/ }))
    expect((await screen.findByTitle('PDF 预览')).getAttribute('src')).toBe('data:application/pdf;base64,TkVX')
    await act(async () => {
      slowMaterial.resolve(ok({ ...materialContent(), dataBase64: 'T0xE' }))
      await slowMaterial.promise
    })
    expect(screen.getByTitle('PDF 预览').getAttribute('src')).toBe('data:application/pdf;base64,TkVX')
  })
})
