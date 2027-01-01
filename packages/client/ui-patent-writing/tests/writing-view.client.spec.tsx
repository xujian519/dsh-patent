// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AdoptedDocumentResult,
  CreatedDocumentSnapshotResult,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  ExportedDocumentResult,
  WriteRecoveryDraftResult,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingRecoveryDraft,
} from '@deepseek-ai/dsh-patent-writing/types'
import { WritingCompareSection } from '../src/client/WritingCompareSection.tsx'
import { WritingView } from '../src/client/WritingView.tsx'
import { zh } from '../src/client/locales.ts'
import type { WritingApi, WritingApiResult, WritingClientError } from '../src/client/writing-model.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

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

const CANDIDATE_ID = `candidate_${'6'.repeat(32)}` as DocumentCandidateResult['candidateId']
const REVISION_TWO = `revision_${'7'.repeat(32)}` as WritingDocumentInfo['currentRevision']
const REVISION_LATEST = `revision_${'c'.repeat(32)}` as WritingDocumentInfo['currentRevision']
const SNAPSHOT_RECORD = `sha256:${'c'.repeat(64)}` as WritingDocumentSnapshotInfo['recordId']

function analysisResult(): DocumentAnalysisResult {
  return {
    ...documentInfo(),
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    sections: [
      { kind: 'description', heading: '说明书', level: 1, start: 0, end: 5, text: '说明书正文' },
      { kind: 'abstract', start: 5, end: 5, text: '' },
    ],
    claims: [
      { number: 1, start: 0, end: 2, text: '一种撰写工作台', type: 'independent', references: [] },
      { number: 2, start: 2, end: 5, text: '根据权利要求1所述', type: 'dependent', references: [1] },
    ],
    numberingIssues: [
      { kind: 'duplicate', target: 'claim', value: '1', offset: 0, message: 'duplicate' },
      { kind: 'out-of-order', target: 'paragraph', value: '[2]', offset: 1, message: 'order' },
      { kind: 'gap', target: 'paragraph', value: '[4]', offset: 2, message: 'gap' },
      { kind: 'malformed', target: 'claim', value: '一', offset: 3, message: 'bad' },
    ],
    referenceIssues: [],
  }
}

function candidateResult(baseRevisionId: string | null = REVISION_ID): DocumentCandidateResult {
  return {
    status: 'recorded',
    candidateId: CANDIDATE_ID,
    candidateRecordId: `sha256:${'d'.repeat(64)}` as DocumentCandidateResult['candidateRecordId'],
    operationId: `operation_${'e'.repeat(32)}` as DocumentCandidateResult['operationId'],
    resourceId: DOCUMENT_ID,
    baseRevisionId: baseRevisionId as DocumentCandidateResult['baseRevisionId'],
    contentDigest: `sha256:${'f'.repeat(64)}` as DocumentCandidateResult['contentDigest'],
    metadataRecordId: `sha256:${'9'.repeat(64)}` as DocumentCandidateResult['metadataRecordId'],
  }
}

function adoptedResult(): AdoptedDocumentResult {
  return {
    status: 'committed',
    candidateId: CANDIDATE_ID,
    commitId: `sha256:${'8'.repeat(64)}` as AdoptedDocumentResult['commitId'],
    resourceId: DOCUMENT_ID,
    revisionId: REVISION_TWO,
    contentDigest: `sha256:${'f'.repeat(64)}` as AdoptedDocumentResult['contentDigest'],
    relativePath: '04-撰写/说明书.md',
    materializedRelativePath: 'managed/04-撰写/说明书.md',
    materializationStatus: 'written',
  }
}

function recoveryDraft(content = '恢复稿正文', editSequence = 2): WritingRecoveryDraft {
  return {
    matterId: MATTER_ID,
    projectId: PROJECT_ID,
    resourceId: DOCUMENT_ID,
    baseRevisionId: REVISION_ID,
    profileId: 'default',
    editorInstanceId: 'editor_1',
    editSequence,
    content,
    contentDigest: `sha256:${'7'.repeat(64)}` as WritingRecoveryDraft['contentDigest'],
    updatedAt: '2026-12-22T00:01:00.000Z',
  }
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
  const versions: readonly WritingDocumentVersion[] = [{
    revisionId: REVISION_ID,
    parentRevisionIds: [],
    contentDigest: documentContent().contentDigest,
    mediaType: 'text/markdown',
    byteLength: 15,
    createdAt: '2026-12-22T00:00:00.000Z',
    isCurrent: true,
  }]
  const snapshots: readonly WritingDocumentSnapshotInfo[] = [{
    recordId: SNAPSHOT_RECORD,
    snapshotId: 'snapshot-1',
    name: '初稿快照',
    resourceId: DOCUMENT_ID,
    projectId: PROJECT_ID,
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    byteLength: 15,
    mediaType: 'text/markdown',
    relativePath: '04-撰写/说明书.md',
    createdAt: '2026-12-22T00:00:00.000Z',
  }]
  const draft: WritingRecoveryDraft = {
    matterId: MATTER_ID,
    projectId: PROJECT_ID,
    resourceId: DOCUMENT_ID,
    baseRevisionId: REVISION_ID,
    profileId: 'default',
    editorInstanceId: 'editor_1',
    editSequence: 2,
    content: '恢复稿正文',
    contentDigest: `sha256:${'7'.repeat(64)}` as WritingRecoveryDraft['contentDigest'],
    updatedAt: '2026-12-22T00:01:00.000Z',
  }
  const docx: WritingDocxContent = {
    matterId: MATTER_ID,
    resourceId: DOCUMENT_ID,
    revisionId: REVISION_ID,
    relativePath: '04-撰写/说明书.docx',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    contentDigest: `sha256:${'5'.repeat(64)}` as WritingDocxContent['contentDigest'],
    byteLength: 100,
    text: 'DOCX 正文',
    sections: [{ text: 'DOCX 正文', headingLevel: null }],
    problems: [{ code: 'no-text', detail: 'empty' }],
  }
  const snapshotResult: CreatedDocumentSnapshotResult = {
    status: 'recorded',
    snapshot: snapshots[0]!,
    commitId: `sha256:${'4'.repeat(64)}` as CreatedDocumentSnapshotResult['commitId'],
  }
  const exported: ExportedDocumentResult = {
    resourceId: DOCUMENT_ID,
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    format: 'txt',
    relativePath: 'exports/说明书.txt',
    byteLength: 15,
  }
  const writeDraft = (request: Parameters<WritingApi['writeRecoveryDraft']>[1]): WriteRecoveryDraftResult => ({
    status: 'applied',
    draft: { ...draft, editSequence: request.editSequence, content: request.content },
  })
  const listMaterials = vi.fn(async (_matterId: string, _signal?: AbortSignal) =>
    ok<WritingMaterialListResult>({ materials: [materialInfo()], total: 1, truncated: false }))
  return {
    listAuthorizedMatters: vi.fn(async (_signal?: AbortSignal) => ok<readonly string[]>([String(MATTER_ID)])),
    openCase: vi.fn(async (_matterId: string, _signal?: AbortSignal) => ok(detail)),
    listDocuments: vi.fn(async (_matterId: string, _projectId: string, _signal?: AbortSignal) =>
      ok<readonly WritingDocumentInfo[]>([documentInfo()])),
    readDocument: vi.fn(async (_matterId: string, _resourceId: string, _revisionId: string | null, _signal?: AbortSignal) =>
      ok(documentContent())),
    analyzeDocument: vi.fn(async () => ok(analysisResult())),
    listMaterials,
    openMaterial: vi.fn(async (_matterId: string, _resourceId: string, _revisionId: string | null, _signal?: AbortSignal) =>
      ok(materialContent())),
    createDocumentCandidate: vi.fn(async () => ok(candidateResult(null))),
    saveDocumentCandidate: vi.fn(async () => ok(candidateResult())),
    renameDocumentCandidate: vi.fn(async () => ok(candidateResult())),
    restoreDocumentCandidate: vi.fn(async () => ok(candidateResult())),
    adoptDocumentCandidate: vi.fn(async () => ok(adoptedResult())),
    readRecoveryDraft: vi.fn(async () => ok<WritingRecoveryDraft | null>(null)),
    writeRecoveryDraft: vi.fn(async (_matterId: string, request: Parameters<WritingApi['writeRecoveryDraft']>[1]) =>
      ok(writeDraft(request))),
    clearRecoveryDraft: vi.fn(async () => ok({ cleared: true })),
    listDocumentVersions: vi.fn(async () => ok(versions)),
    listDocumentSnapshots: vi.fn(async () => ok(snapshots)),
    createDocumentSnapshot: vi.fn(async () => ok(snapshotResult)),
    restoreDocumentSnapshotCandidate: vi.fn(async () => ok(candidateResult())),
    exportDocument: vi.fn(async () => ok(exported)),
    extractDocxDocument: vi.fn(async () => ok(docx)),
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

  it('edits a document, locates analysis sources, searches, and adopts a save candidate', async () => {
    const api = makeApi()
    let listCalls = 0
    api.listDocuments.mockImplementation(async () => {
      listCalls += 1
      return ok<readonly WritingDocumentInfo[]>([{
        ...documentInfo(),
        currentRevision: listCalls === 1 ? REVISION_ID : REVISION_LATEST,
      }])
    })
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    await screen.findByText('文稿分析')
    fireEvent.click(await screen.findByRole('button', { name: /说明书 · 说明书/ }))
    const editor = await screen.findByLabelText('文稿编辑区') as HTMLTextAreaElement
    expect(editor.value).toBe('说明书正文')
    await waitFor(() => {
      expect(editor.selectionStart).toBe(0)
      expect(editor.selectionEnd).toBe(5)
    })
    fireEvent.click(screen.getByRole('button', { name: /权利要求 2 · 从属权利要求 · 引用 1/ }))
    expect(editor.selectionStart).toBe(2)
    expect(editor.selectionEnd).toBe(5)
    expect(screen.getByText('权项 · 重复编号：1（偏移 0）')).toBeTruthy()
    expect(screen.getByText('段落 · 编号顺序异常：[2]（偏移 1）')).toBeTruthy()
    expect(screen.getByText('段落 · 编号缺号：[4]（偏移 2）')).toBeTruthy()
    expect(screen.getByText('权项 · 编号格式异常：一（偏移 3）')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('查找'), { target: { value: '正文' } })
    expect(await screen.findByText('1/1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一个' }))
    expect(editor.selectionStart).toBe(3)
    expect(editor.selectionEnd).toBe(5)
    fireEvent.click(screen.getByRole('button', { name: '上一个' }))
    expect(editor.selectionStart).toBe(3)
    fireEvent.change(screen.getByLabelText('查找'), { target: { value: '不存在' } })
    expect(await screen.findByText('无匹配')).toBeTruthy()
    expect(screen.getByRole('button', { name: '下一个' }).hasAttribute('disabled')).toBe(true)

    fireEvent.change(editor, { target: { value: '修订正文' } })
    expect(await screen.findByText('当前草稿已修改；章节与权项定位仅适用于已提交版本。')).toBeTruthy()
    expect(screen.getByRole('button', { name: /说明书 · 说明书/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '暂存保存候选' }))
    await screen.findByText('保存文稿')
    expect(screen.queryByText('当前草稿已修改；章节与权项定位仅适用于已提交版本。')).toBeNull()
    const saveRequest = api.saveDocumentCandidate.mock.calls[0]?.[1]
    expect(saveRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(saveRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      content: '修订正文',
    })
    expect(api.saveDocumentCandidate.mock.calls[0]?.[0]).toBe(String(MATTER_ID))
    fireEvent.click(screen.getByRole('button', { name: '采纳并提交' }))
    expect(await screen.findByRole('group', { name: '采纳并提交' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group', { name: '采纳并提交' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '采纳并提交' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认采纳' }))
    expect(await screen.findByText('已提交 04-撰写/说明书.md（可读文件：managed/04-撰写/说明书.md）')).toBeTruthy()
    const adoptRequest = api.adoptDocumentCandidate.mock.calls[0]?.[1]
    expect(adoptRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(adoptRequest?.candidateId).toBe(String(CANDIDATE_ID))
    const clearScope = api.clearRecoveryDraft.mock.calls[0]?.[1]
    expect(clearScope).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
    })
    expect(clearScope?.editorInstanceId).toMatch(/^editor_[0-9a-f]{32}$/u)
    expect(api.clearRecoveryDraft.mock.calls[0]?.[0]).toBe(String(MATTER_ID))
    await waitFor(() => { expect(api.listDocuments).toHaveBeenCalledTimes(2) })
    await waitFor(() => {
      expect(api.readDocument).toHaveBeenCalledWith(
        String(MATTER_ID), String(DOCUMENT_ID), String(REVISION_LATEST), expect.any(AbortSignal),
      )
    })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByText('已提交 04-撰写/说明书.md（可读文件：managed/04-撰写/说明书.md）')).toBeNull()
  })

  it('recovers drafts, debounces recovery saves, and reports save states', async () => {
    const api = makeApi()
    api.readRecoveryDraft.mockResolvedValueOnce(ok(recoveryDraft()))
    const view = renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    expect(await screen.findByText('发现未提交的恢复稿')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '载入恢复稿' }))
    const editor = screen.getByLabelText('文稿编辑区') as HTMLTextAreaElement
    expect(editor.value).toBe('恢复稿正文')
    expect(screen.queryByText('发现未提交的恢复稿')).toBeNull()

    vi.useFakeTimers()
    fireEvent.change(editor, { target: { value: '草稿二' } })
    fireEvent.change(editor, { target: { value: '草稿三' } })
    expect(api.writeRecoveryDraft).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(api.writeRecoveryDraft).toHaveBeenCalledTimes(1)
    const firstDraftRequest = api.writeRecoveryDraft.mock.calls[0]?.[1]
    expect(firstDraftRequest?.editorInstanceId).toMatch(/^editor_[0-9a-f]{32}$/u)
    expect(firstDraftRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      editSequence: 4,
      content: '草稿三',
    })
    expect(api.writeRecoveryDraft.mock.calls[0]?.[0]).toBe(String(MATTER_ID))
    expect(screen.getByText('恢复稿已保存')).toBeTruthy()

    api.writeRecoveryDraft.mockResolvedValueOnce(ok({ status: 'ignored', draft: recoveryDraft('草稿三', 4) }))
    fireEvent.change(editor, { target: { value: '草稿四' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(screen.getByText('已保留更新的恢复稿')).toBeTruthy()

    api.writeRecoveryDraft.mockResolvedValueOnce(fail({
      code: 'writing/document-conflict',
      message: 'conflict',
    }))
    fireEvent.change(editor, { target: { value: '草稿五' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(screen.getByText('文稿写入冲突，请刷新后重试')).toBeTruthy()

    const saves = api.writeRecoveryDraft.mock.calls.length
    fireEvent.change(editor, { target: { value: '未保存' } })
    view.unmount()
    expect(api.writeRecoveryDraft).toHaveBeenCalledTimes(saves + 1)
    const flushed = api.writeRecoveryDraft.mock.calls.at(-1)?.[1]
    expect(flushed).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      editSequence: 7,
      content: '未保存',
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(api.writeRecoveryDraft).toHaveBeenCalledTimes(saves + 1)
  })

  it('discards drafts, handles read errors, and honors newer stored edit sequences', async () => {
    const api = makeApi()
    api.readRecoveryDraft.mockResolvedValueOnce(ok(recoveryDraft()))
    const pendingDiscard = deferred<WritingApiResult<{ cleared: boolean }>>()
    api.clearRecoveryDraft.mockReturnValueOnce(pendingDiscard.promise)
    const view = renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    expect(await screen.findByText('发现未提交的恢复稿')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '清除恢复稿' }))
    expect(screen.getAllByText('正在加载…').length).toBeGreaterThan(0)
    await act(async () => {
      pendingDiscard.resolve(ok({ cleared: true }))
      await pendingDiscard.promise
    })
    await waitFor(() => { expect(screen.queryByText('发现未提交的恢复稿')).toBeNull() })

    fireEvent.click(screen.getByRole('button', { name: '退出编辑' }))
    api.readRecoveryDraft.mockResolvedValueOnce(ok(recoveryDraft()))
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    expect(await screen.findByText('发现未提交的恢复稿')).toBeTruthy()
    api.clearRecoveryDraft.mockResolvedValueOnce(fail({
      code: 'writing/material-not-found',
      message: 'missing',
    }))
    fireEvent.click(screen.getByRole('button', { name: '清除恢复稿' }))
    expect(await screen.findByText('材料未找到，请刷新列表后重试')).toBeTruthy()
    expect(screen.getByText('发现未提交的恢复稿')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '退出编辑' }))

    api.readRecoveryDraft.mockResolvedValueOnce(fail({
      code: 'writing/document-unreadable',
      message: 'bad',
    }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    expect(await screen.findByText('文稿内容无法读取，请联系管理员')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '退出编辑' }))

    api.readRecoveryDraft.mockResolvedValueOnce(ok(recoveryDraft('说明书正文', 5)))
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    await waitFor(() => { expect(api.readRecoveryDraft).toHaveBeenCalledTimes(4) })
    expect(screen.queryByText('发现未提交的恢复稿')).toBeNull()
    vi.useFakeTimers()
    const editor = screen.getByLabelText('文稿编辑区') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '新内容' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    const latestDraftRequest = api.writeRecoveryDraft.mock.calls[0]?.[1]
    expect(latestDraftRequest?.editorInstanceId).toMatch(/^editor_[0-9a-f]{32}$/u)
    expect(latestDraftRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      editSequence: 6,
      content: '新内容',
    })
    view.unmount()
  })

  it('retries failed save and adopt operations with their idempotency keys', async () => {
    const api = makeApi()
    api.saveDocumentCandidate.mockResolvedValueOnce(fail({
      code: 'writing/document-conflict',
      message: 'conflict',
    }))
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    const editor = await screen.findByLabelText('文稿编辑区') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '保存失败重试' } })
    fireEvent.click(screen.getByRole('button', { name: '暂存保存候选' }))
    expect(await screen.findByText('文稿写入冲突，请刷新后重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '暂存保存候选' }))
    expect(await screen.findByText('保存文稿')).toBeTruthy()
    expect(api.saveDocumentCandidate).toHaveBeenCalledTimes(2)
    expect(api.saveDocumentCandidate.mock.calls[0]?.[1].operationId)
      .toBe(api.saveDocumentCandidate.mock.calls[1]?.[1].operationId)

    const firstAdopt = deferred<WritingApiResult<AdoptedDocumentResult>>()
    api.adoptDocumentCandidate.mockReturnValueOnce(firstAdopt.promise)
    fireEvent.click(screen.getByRole('button', { name: '采纳并提交' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认采纳' }))
    expect(await screen.findByText('正在采纳…')).toBeTruthy()
    await act(async () => {
      firstAdopt.resolve(fail({
        code: 'writing/operation-outcome-unknown',
        message: 'unknown',
      }))
      await firstAdopt.promise
    })
    expect(await screen.findByText('无法确认操作结果，请核对案件状态后重试')).toBeTruthy()
    api.adoptDocumentCandidate.mockResolvedValueOnce(ok(adoptedResult()))
    fireEvent.click(screen.getByRole('button', { name: '确认采纳' }))
    expect(await screen.findByText('已提交 04-撰写/说明书.md（可读文件：managed/04-撰写/说明书.md）')).toBeTruthy()
    expect(api.adoptDocumentCandidate).toHaveBeenCalledTimes(2)
    expect(api.adoptDocumentCandidate.mock.calls[0]?.[1].operationId)
      .toBe(api.adoptDocumentCandidate.mock.calls[1]?.[1].operationId)
  })

  it('stages rename candidates, dismisses candidates, and reports recovery-clear failures', async () => {
    const api = makeApi()
    const refreshedList = deferred<WritingApiResult<readonly WritingDocumentInfo[]>>()
    api.listDocuments
      .mockResolvedValueOnce(ok<readonly WritingDocumentInfo[]>([documentInfo()]))
      .mockReturnValueOnce(refreshedList.promise)
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    await screen.findByLabelText('文稿编辑区')
    fireEvent.change(screen.getByLabelText('新路径'), { target: { value: '04-撰写/新名称.md' } })
    fireEvent.click(screen.getByRole('button', { name: '暂存重命名候选' }))
    expect(await screen.findByText('重命名文稿')).toBeTruthy()
    const renameRequest = api.renameDocumentCandidate.mock.calls[0]?.[1]
    expect(renameRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(renameRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      relativePath: '04-撰写/新名称.md',
    })
    fireEvent.click(screen.getByRole('button', { name: '放弃候选' }))
    expect(screen.queryByText('重命名文稿')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    await screen.findByLabelText('文稿编辑区')
    fireEvent.click(screen.getByRole('button', { name: '暂存重命名候选' }))
    expect(await screen.findByText('重命名文稿')).toBeTruthy()
    api.adoptDocumentCandidate.mockResolvedValueOnce(ok({
      ...adoptedResult(),
      revisionId: REVISION_ID,
    }))
    api.clearRecoveryDraft.mockResolvedValueOnce(fail({
      code: 'writing/document-unreadable',
      message: 'bad',
    }))
    fireEvent.click(screen.getByRole('button', { name: '采纳并提交' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认采纳' }))
    expect(await screen.findByText('文稿内容无法读取，请联系管理员')).toBeTruthy()
    await waitFor(() => { expect(api.listDocuments).toHaveBeenCalledTimes(2) })
    await act(async () => {
      refreshedList.resolve(ok<readonly WritingDocumentInfo[]>([
        { ...documentInfo(), relativePath: '04-撰写/新名称.md' },
      ]))
      await refreshedList.promise
    })
    const refreshed = await screen.findByTitle('04-撰写/新名称.md')
    expect(refreshed.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('说明书正文')).toBeTruthy()
  })

  it('creates and adopts a new document candidate with retry and cancellation', async () => {
    const api = makeApi()
    api.createDocumentCandidate.mockResolvedValueOnce(fail({
      code: 'writing/invalid-input',
      message: 'bad',
    }))
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建文稿' }))
    expect(await screen.findByText('新建文稿候选')).toBeTruthy()
    const stageButton = screen.getByRole('button', { name: '暂存新建候选' }) as HTMLButtonElement
    expect(stageButton.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('项目相对路径'), { target: { value: '04-撰写/新文稿.md' } })
    fireEvent.change(screen.getByLabelText('文稿类型'), { target: { value: 'claims' } })
    fireEvent.change(screen.getByLabelText('初始正文'), { target: { value: '新文稿正文' } })
    expect(stageButton.disabled).toBe(false)
    fireEvent.click(stageButton)
    expect(await screen.findByText('请求无效，请检查所选内容后重试')).toBeTruthy()
    fireEvent.click(stageButton)
    expect(await screen.findByText('新建文稿')).toBeTruthy()
    expect(api.createDocumentCandidate).toHaveBeenCalledTimes(2)
    expect(api.createDocumentCandidate.mock.calls[0]?.[1].operationId)
      .toBe(api.createDocumentCandidate.mock.calls[1]?.[1].operationId)
    const createRequest = api.createDocumentCandidate.mock.calls[1]?.[1]
    expect(createRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(createRequest).toMatchObject({
      projectId: String(PROJECT_ID),
      relativePath: '04-撰写/新文稿.md',
      documentType: 'claims',
      content: '新文稿正文',
    })
    expect(api.createDocumentCandidate.mock.calls[1]?.[0]).toBe(String(MATTER_ID))
    fireEvent.click(screen.getByRole('button', { name: '采纳并提交' }))
    api.adoptDocumentCandidate.mockResolvedValueOnce(ok({
      ...adoptedResult(),
      resourceId: `resource_${'b'.repeat(32)}` as WritingDocumentInfo['resourceId'],
      relativePath: '04-撰写/新文稿.md',
      materializedRelativePath: 'managed/04-撰写/新文稿.md',
    }))
    fireEvent.click(await screen.findByRole('button', { name: '确认采纳' }))
    expect(await screen.findByText('已提交 04-撰写/新文稿.md（可读文件：managed/04-撰写/新文稿.md）')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '新建文稿' }))
    expect(await screen.findByText('新建文稿候选')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByText('新建文稿候选')).toBeNull()
  })

  it('restores versions and snapshots as candidates and creates named snapshots', async () => {
    const api = makeApi()
    const oldRevision = `revision_${'0'.repeat(32)}` as WritingDocumentVersion['revisionId']
    const currentVersion: WritingDocumentVersion = {
      revisionId: REVISION_ID,
      parentRevisionIds: [oldRevision],
      contentDigest: documentContent().contentDigest,
      mediaType: 'text/markdown',
      byteLength: 15,
      createdAt: '2026-12-22T00:00:00.000Z',
      isCurrent: true,
    }
    const oldVersion: WritingDocumentVersion = {
      ...currentVersion,
      revisionId: oldRevision,
      parentRevisionIds: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      isCurrent: false,
    }
    api.listDocumentVersions.mockResolvedValue(ok([oldVersion, currentVersion]))
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    expect(await screen.findByText('当前版本')).toBeTruthy()
    const restoreVersion = await screen.findByRole('button', { name: '恢复为候选' })
    api.restoreDocumentCandidate.mockResolvedValueOnce(fail({
      code: 'writing/revision-stale',
      message: 'stale',
    }))
    fireEvent.click(restoreVersion)
    expect(await screen.findByText('文稿版本已变化，请刷新后重试')).toBeTruthy()
    fireEvent.click(restoreVersion)
    expect(await screen.findByText('恢复旧版本')).toBeTruthy()
    expect(api.restoreDocumentCandidate).toHaveBeenCalledTimes(2)
    expect(api.restoreDocumentCandidate.mock.calls[0]?.[1].operationId)
      .toBe(api.restoreDocumentCandidate.mock.calls[1]?.[1].operationId)
    const restoreRequest = api.restoreDocumentCandidate.mock.calls[1]?.[1]
    expect(restoreRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(restoreRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      sourceRevisionId: String(oldRevision),
    })
    expect(api.restoreDocumentCandidate.mock.calls[1]?.[0]).toBe(String(MATTER_ID))
    fireEvent.click(screen.getByRole('button', { name: '放弃候选' }))
    expect(screen.queryByText('恢复旧版本')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '从快照恢复为候选' }))
    expect(await screen.findByText('从快照恢复')).toBeTruthy()
    const snapshotRestoreRequest = api.restoreDocumentSnapshotCandidate.mock.calls[0]?.[1]
    expect(snapshotRestoreRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(snapshotRestoreRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      baseRevisionId: String(REVISION_ID),
      snapshotRecordId: String(SNAPSHOT_RECORD),
    })
    expect(api.restoreDocumentSnapshotCandidate.mock.calls[0]?.[0]).toBe(String(MATTER_ID))
    fireEvent.click(screen.getByRole('button', { name: '放弃候选' }))

    const createSnapshotButton = screen.getByRole('button', { name: '创建快照' }) as HTMLButtonElement
    expect(createSnapshotButton.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('快照名称'), { target: { value: '发布快照' } })
    expect(createSnapshotButton.disabled).toBe(false)
    api.createDocumentSnapshot.mockResolvedValueOnce(fail({
      code: 'writing/document-conflict',
      message: 'conflict',
    }))
    fireEvent.click(createSnapshotButton)
    expect(await screen.findByText('文稿写入冲突，请刷新后重试')).toBeTruthy()
    fireEvent.click(createSnapshotButton)
    expect(await screen.findByText('已创建快照 初稿快照')).toBeTruthy()
    expect(api.createDocumentSnapshot).toHaveBeenCalledTimes(2)
    expect(api.createDocumentSnapshot.mock.calls[0]?.[1].operationId)
      .toBe(api.createDocumentSnapshot.mock.calls[1]?.[1].operationId)
    const snapshotRequest = api.createDocumentSnapshot.mock.calls[1]?.[1]
    expect(snapshotRequest?.operationId).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(snapshotRequest).toMatchObject({
      resourceId: String(DOCUMENT_ID),
      revisionId: String(REVISION_ID),
      name: '发布快照',
    })
    expect(api.createDocumentSnapshot.mock.calls[1]?.[0]).toBe(String(MATTER_ID))
    await waitFor(() => { expect(api.listDocumentSnapshots).toHaveBeenCalledTimes(2) })
  })

  it('renders empty, loading, and retryable history and analysis states', async () => {
    const api = makeApi()
    const slowVersions = deferred<WritingApiResult<readonly WritingDocumentVersion[]>>()
    const slowSnapshots = deferred<WritingApiResult<readonly WritingDocumentSnapshotInfo[]>>()
    api.listDocumentVersions.mockReturnValueOnce(slowVersions.promise).mockResolvedValue(ok([]))
    api.listDocumentSnapshots.mockReturnValueOnce(slowSnapshots.promise).mockResolvedValue(ok([]))
    const slowAnalysis = deferred<WritingApiResult<DocumentAnalysisResult>>()
    api.analyzeDocument.mockReturnValueOnce(slowAnalysis.promise).mockResolvedValueOnce(ok({
      ...analysisResult(),
      sections: [],
      claims: [],
      numberingIssues: [],
      referenceIssues: [],
    }))
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getAllByRole('status', { name: '正在加载…' }).length).toBeGreaterThanOrEqual(3)
    })
    await act(async () => {
      slowVersions.resolve(fail({ code: 'writing/case-unreadable', message: 'bad' }))
      slowSnapshots.resolve(fail({ code: 'writing/case-unreadable', message: 'bad' }))
      slowAnalysis.resolve(fail({ code: 'writing/case-unreadable', message: 'bad' }))
      await Promise.all([slowVersions.promise, slowSnapshots.promise, slowAnalysis.promise])
    })
    expect(await screen.findAllByText('案件状态无法读取，请确认应用版本与案件完整性')).toHaveLength(3)
    for (const button of screen.getAllByRole('button', { name: '重试' })) fireEvent.click(button)
    await waitFor(() => {
      expect(api.listDocumentVersions).toHaveBeenCalledTimes(2)
      expect(api.listDocumentSnapshots).toHaveBeenCalledTimes(2)
      expect(api.analyzeDocument).toHaveBeenCalledTimes(2)
    })
    expect(await screen.findByText('未识别到权利要求')).toBeTruthy()
    expect(screen.getByText('未发现编号问题')).toBeTruthy()
    expect(screen.getByText('暂无已提交版本')).toBeTruthy()
    expect(screen.getByText('暂无命名快照')).toBeTruthy()
  })

  it('exports revisions and extracts DOCX text with busy and error states', async () => {
    const api = makeApi()
    const exported: ExportedDocumentResult = {
      resourceId: DOCUMENT_ID,
      revisionId: REVISION_ID,
      contentDigest: documentContent().contentDigest,
      format: 'markdown',
      relativePath: 'exports/说明书.md',
      byteLength: 15,
    }
    const slowExport = deferred<WritingApiResult<ExportedDocumentResult>>()
    api.exportDocument.mockReturnValueOnce(slowExport.promise).mockResolvedValueOnce(ok(exported))
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    const exportButton = await screen.findByRole('button', { name: '导出' }) as HTMLButtonElement
    expect(exportButton.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('目标路径'), { target: { value: 'exports/说明书.md' } })
    fireEvent.change(screen.getByLabelText('导出格式'), { target: { value: 'markdown' } })
    expect(exportButton.disabled).toBe(false)
    fireEvent.click(exportButton)
    expect(await screen.findByRole('button', { name: '正在导出…' })).toBeTruthy()
    await act(async () => {
      slowExport.resolve(fail({ code: 'writing/operation-not-allowed', message: 'denied' }))
      await slowExport.promise
    })
    expect(await screen.findByText('没有该操作的权限，请确认案件授权或限制后重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '导出' }))
    expect(await screen.findByText('已导出 exports/说明书.md（15 字节）')).toBeTruthy()
    expect(api.exportDocument).toHaveBeenLastCalledWith(String(MATTER_ID), {
      resourceId: String(DOCUMENT_ID),
      revisionId: String(REVISION_ID),
      format: 'markdown',
      relativePath: 'exports/说明书.md',
    })
    fireEvent.change(screen.getByLabelText('目标路径'), { target: { value: 'exports/新.md' } })
    expect(screen.queryByText('已导出 exports/说明书.md（15 字节）')).toBeNull()
    fireEvent.change(screen.getByLabelText('导出格式'), { target: { value: 'txt' } })

    fireEvent.click(screen.getByRole('button', { name: '提取文本' }))
    expect(await screen.findByText('DOCX 正文')).toBeTruthy()
    expect(screen.getByText('no-text：empty')).toBeTruthy()
    expect(api.extractDocxDocument).toHaveBeenCalledWith(
      String(MATTER_ID),
      String(DOCUMENT_ID),
      null,
    )
    const docxInput = screen.getByLabelText('资源标识')
    fireEvent.change(docxInput, { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: '提取文本' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(docxInput, { target: { value: String(MATERIAL_ID) } })
    const slowDocx = deferred<WritingApiResult<WritingDocxContent>>()
    api.extractDocxDocument.mockReturnValueOnce(slowDocx.promise).mockResolvedValueOnce(ok({
      matterId: MATTER_ID,
      resourceId: MATERIAL_ID,
      revisionId: REVISION_ID,
      relativePath: '01-检索/空.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      contentDigest: `sha256:${'5'.repeat(64)}` as WritingDocxContent['contentDigest'],
      byteLength: 10,
      text: '   ',
      sections: [],
      problems: [],
    }))
    fireEvent.click(screen.getByRole('button', { name: '提取文本' }))
    expect(await screen.findByRole('button', { name: '正在提取…' })).toBeTruthy()
    await act(async () => {
      slowDocx.resolve(fail({ code: 'writing/invalid-input', message: 'bad' }))
      await slowDocx.promise
    })
    expect(await screen.findByText('请求无效，请检查所选内容后重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '提取文本' }))
    expect(await screen.findByText('未报告问题')).toBeTruthy()
    expect(screen.getByText('DOCX 未包含可显示文本。')).toBeTruthy()
  })

  it('disables editing controls while checking the recovery draft', async () => {
    const api = makeApi()
    const pendingRead = deferred<WritingApiResult<WritingRecoveryDraft | null>>()
    api.readRecoveryDraft.mockReturnValueOnce(pendingRead.promise)
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    const editor = await screen.findByLabelText('文稿编辑区') as HTMLTextAreaElement
    expect(editor.disabled).toBe(true)
    expect(screen.getByLabelText('查找').hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '暂存保存候选' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByLabelText('新路径').hasAttribute('disabled')).toBe(true)
    await act(async () => {
      pendingRead.resolve(ok(null))
      await pendingRead.promise
    })
    await waitFor(() => { expect(editor.disabled).toBe(false) })
    expect(screen.getByLabelText('查找').hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: '暂存保存候选' }).hasAttribute('disabled')).toBe(false)
  })

  it('navigates multiple find matches starting from the first match', async () => {
    const api = makeApi()
    api.readDocument.mockResolvedValue(ok(documentContent('甲一甲二甲')))
    renderView(api)
    expect(await screen.findByText('甲一甲二甲')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑文稿' }))
    const editor = await screen.findByLabelText('文稿编辑区') as HTMLTextAreaElement
    await waitFor(() => { expect(api.readRecoveryDraft).toHaveBeenCalledTimes(1) })
    const find = screen.getByLabelText('查找')
    fireEvent.change(find, { target: { value: '甲' } })
    expect(await screen.findByText('1/3')).toBeTruthy()
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 1])
    fireEvent.click(screen.getByRole('button', { name: '下一个' }))
    expect(await screen.findByText('2/3')).toBeTruthy()
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([2, 3])
    fireEvent.click(screen.getByRole('button', { name: '上一个' }))
    expect(await screen.findByText('1/3')).toBeTruthy()
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 1])
    fireEvent.click(screen.getByRole('button', { name: '上一个' }))
    expect(await screen.findByText('3/3')).toBeTruthy()
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([4, 5])
    fireEvent.change(find, { target: { value: '' } })
    expect(screen.queryByText('3/3')).toBeNull()
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 0])
  })

  it('filters materials by name and path with localized empty feedback', async () => {
    const api = makeApi()
    const secondMaterial = {
      ...materialInfo(),
      resourceId: `resource_${'a'.repeat(32)}` as WritingDocumentInfo['resourceId'],
      revisionId: `revision_${'b'.repeat(32)}` as WritingMaterialListResult['materials'][number]['revisionId'],
      relativePath: '01-检索/检索报告.pdf',
      fileName: '检索报告.pdf',
    }
    api.listMaterials.mockResolvedValue(ok<WritingMaterialListResult>({
      materials: [materialInfo(), secondMaterial],
      total: 2,
      truncated: false,
    }))
    renderView(api)
    expect(await screen.findByRole('button', { name: /附图材料\.pdf/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /检索报告\.pdf/ })).toBeTruthy()
    const filter = screen.getByLabelText('筛选材料名称或路径')
    fireEvent.change(filter, { target: { value: '报告' } })
    expect(screen.queryByRole('button', { name: /附图材料\.pdf/ })).toBeNull()
    expect(screen.getByRole('button', { name: /检索报告\.pdf/ })).toBeTruthy()
    fireEvent.change(filter, { target: { value: '01-检索/附图' } })
    expect(screen.getByRole('button', { name: /附图材料\.pdf/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /检索报告\.pdf/ })).toBeNull()
    fireEvent.change(filter, { target: { value: '不存在的材料' } })
    expect(await screen.findByText('没有匹配的材料。')).toBeTruthy()
    fireEvent.change(filter, { target: { value: '' } })
    expect(screen.getByRole('button', { name: /附图材料\.pdf/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /检索报告\.pdf/ })).toBeTruthy()
  })

  it('resets the material filter when the selected case changes', async () => {
    const api = makeApi()
    const secondMatter = `matter_${'9'.repeat(32)}` as WritingCaseDetail['matterId']
    api.listAuthorizedMatters.mockResolvedValue(ok<readonly string[]>([String(MATTER_ID), String(secondMatter)]))
    api.openCase.mockImplementation(async (matterId: string) => matterId === String(MATTER_ID)
      ? ok({
        matterId: MATTER_ID,
        projects: [{
          projectId: PROJECT_ID,
          title: '示例项目',
          documents: [documentInfo()],
        }],
      })
      : ok({ matterId: secondMatter, projects: [] }))
    renderView(api)
    const filter = await screen.findByLabelText<HTMLInputElement>('筛选材料名称或路径')
    fireEvent.change(filter, { target: { value: '不存在的材料' } })
    expect(await screen.findByText('没有匹配的材料。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: String(secondMatter) }))
    expect(await screen.findByRole('button', { name: /附图材料\.pdf/ })).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('筛选材料名称或路径').value).toBe('')
    expect(screen.queryByText('没有匹配的材料。')).toBeNull()
  })

  it('compares exact committed revisions and reports same or different content', async () => {
    const api = makeApi()
    const oldRevision = `revision_${'0'.repeat(32)}` as WritingDocumentVersion['revisionId']
    const currentVersion: WritingDocumentVersion = {
      revisionId: REVISION_ID,
      parentRevisionIds: [oldRevision],
      contentDigest: documentContent().contentDigest,
      mediaType: 'text/markdown',
      byteLength: 15,
      createdAt: '2026-12-22T00:00:00.000Z',
      isCurrent: true,
    }
    const oldVersion: WritingDocumentVersion = {
      ...currentVersion,
      revisionId: oldRevision,
      parentRevisionIds: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      isCurrent: false,
    }
    api.listDocumentVersions.mockResolvedValue(ok([oldVersion, currentVersion]))
    api.readDocument.mockImplementation(async (_matterId: string, _resourceId: string, revisionId: string | null) => {
      const versionId = revisionId === String(oldRevision) ? oldRevision : REVISION_ID
      return ok({
        ...documentContent(revisionId === String(oldRevision) ? '旧版正文' : '新版正文'),
        revisionId: versionId,
      })
    })
    renderView(api)
    const heading = await screen.findByRole('heading', { name: '版本对照' })
    const compare = heading.parentElement as HTMLElement
    const leftSelect = within(compare).getByLabelText('版本 A') as HTMLSelectElement
    const rightSelect = within(compare).getByLabelText('版本 B') as HTMLSelectElement
    expect(leftSelect.value).toBe(String(REVISION_ID))
    expect(rightSelect.value).toBe(String(oldRevision))
    expect(await within(compare).findByText('两个版本文稿内容不同。')).toBeTruthy()
    expect(within(compare).getByText('新版正文')).toBeTruthy()
    expect(within(compare).getByText('旧版正文')).toBeTruthy()
    expect(api.readDocument).toHaveBeenCalledWith(
      String(MATTER_ID), String(DOCUMENT_ID), String(oldRevision), expect.any(AbortSignal),
    )

    fireEvent.change(leftSelect, { target: { value: String(oldRevision) } })
    expect(await within(compare).findByText('两个版本文稿内容一致。')).toBeTruthy()
    fireEvent.change(rightSelect, { target: { value: String(REVISION_ID) } })
    expect(await within(compare).findByText('两个版本文稿内容不同。')).toBeTruthy()
  })

  it('defaults comparison to the current revision and drops stale choices', () => {
    const api = makeApi()
    const otherRevision = `revision_${'d'.repeat(32)}` as WritingDocumentVersion['revisionId']
    const current: WritingDocumentVersion = {
      revisionId: REVISION_ID,
      parentRevisionIds: [],
      contentDigest: documentContent().contentDigest,
      mediaType: 'text/markdown',
      byteLength: 15,
      createdAt: '2026-12-22T00:00:00.000Z',
      isCurrent: true,
    }
    const older: WritingDocumentVersion = {
      ...current,
      revisionId: `revision_${'0'.repeat(32)}` as WritingDocumentVersion['revisionId'],
      createdAt: '2026-12-21T00:00:00.000Z',
      isCurrent: false,
    }
    const other: WritingDocumentVersion = { ...older, revisionId: otherRevision }
    api.readDocument.mockResolvedValue(ok(documentContent()))
    const view = render(
      <WritingCompareSection
        api={api}
        matterId={String(MATTER_ID)}
        resourceId={String(DOCUMENT_ID)}
        versions={{ value: [current, older], loading: false, retry: vi.fn() }}
        t={makeTranslate(zh)}
      />,
    )
    const leftSelect = screen.getByLabelText('版本 A') as HTMLSelectElement
    const rightSelect = screen.getByLabelText('版本 B') as HTMLSelectElement
    expect(leftSelect.value).toBe(String(REVISION_ID))
    expect(rightSelect.value).toBe(String(older.revisionId))
    fireEvent.change(leftSelect, { target: { value: String(older.revisionId) } })
    expect(leftSelect.value).toBe(String(older.revisionId))
    view.rerender(
      <WritingCompareSection
        api={api}
        matterId={String(MATTER_ID)}
        resourceId={String(DOCUMENT_ID)}
        versions={{ value: [current, other], loading: false, retry: vi.fn() }}
        t={makeTranslate(zh)}
      />,
    )
    expect(screen.getByLabelText<HTMLSelectElement>('版本 A').value).toBe(String(REVISION_ID))
  })

  it('retries a failed revision read inside version comparison', async () => {
    const api = makeApi()
    const oldRevision = `revision_${'0'.repeat(32)}` as WritingDocumentVersion['revisionId']
    const currentVersion: WritingDocumentVersion = {
      revisionId: REVISION_ID,
      parentRevisionIds: [oldRevision],
      contentDigest: documentContent().contentDigest,
      mediaType: 'text/markdown',
      byteLength: 15,
      createdAt: '2026-12-22T00:00:00.000Z',
      isCurrent: true,
    }
    const oldVersion: WritingDocumentVersion = {
      ...currentVersion,
      revisionId: oldRevision,
      parentRevisionIds: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      isCurrent: false,
    }
    api.listDocumentVersions.mockResolvedValue(ok([oldVersion, currentVersion]))
    const slowOld = deferred<WritingApiResult<WritingDocumentContent>>()
    let oldCalls = 0
    api.readDocument.mockImplementation(async (_matterId: string, _resourceId: string, revisionId: string | null) => {
      if (revisionId === String(oldRevision)) {
        oldCalls += 1
        if (oldCalls === 1) return slowOld.promise
        return ok({ ...documentContent('旧版正文'), revisionId: oldRevision })
      }
      return ok(documentContent('新版正文'))
    })
    renderView(api)
    const heading = await screen.findByRole('heading', { name: '版本对照' })
    const compare = heading.parentElement as HTMLElement
    await waitFor(() => {
      expect(within(compare).getAllByRole('status', { name: '正在加载…' }).length).toBeGreaterThan(0)
    })
    await act(async () => {
      slowOld.resolve(fail({ code: 'writing/document-unreadable', message: 'bad' }))
      await slowOld.promise
    })
    expect(await within(compare).findByText('文稿内容无法读取，请联系管理员')).toBeTruthy()
    const alert = within(compare).getByText('文稿内容无法读取，请联系管理员').closest('[role="alert"]') as HTMLElement
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await within(compare).findByText('两个版本文稿内容不同。')).toBeTruthy()
    expect(oldCalls).toBe(2)
  })

  it('resizes desktop panes with keyboard and pointer dividers', async () => {
    const api = makeApi()
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrame = 0
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      nextFrame += 1
      frames.set(nextFrame, callback)
      return nextFrame
    })
    const cancelFrame = vi.fn((id: number) => { frames.delete(id) })
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    const flushFrames = () => {
      const callbacks = [...frames.values()]
      frames.clear()
      for (const callback of callbacks) callback(0)
    }
    const view = renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    const navigation = screen.getByRole('separator', { name: '调整导航栏宽度' })
    const material = screen.getByRole('separator', { name: '调整材料栏宽度' })
    const layout = navigation.parentElement as HTMLElement
    expect(layout.style.getPropertyValue('--dsh-writing-nav-width')).toBe('240px')
    expect(layout.style.getPropertyValue('--dsh-writing-material-width')).toBe('280px')
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    expect(material.getAttribute('aria-valuenow')).toBe('280')

    fireEvent.keyDown(navigation, { key: 'ArrowRight' })
    expect(navigation.getAttribute('aria-valuenow')).toBe('256')
    expect(layout.style.getPropertyValue('--dsh-writing-nav-width')).toBe('256px')
    fireEvent.keyDown(navigation, { key: 'ArrowLeft' })
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.keyDown(navigation, { key: 'Enter' })
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.keyDown(material, { key: 'ArrowLeft' })
    expect(material.getAttribute('aria-valuenow')).toBe('296')
    expect(layout.style.getPropertyValue('--dsh-writing-material-width')).toBe('296px')
    fireEvent.keyDown(material, { key: 'ArrowRight' })
    expect(material.getAttribute('aria-valuenow')).toBe('280')

    const setCapture = vi.fn()
    const releaseCapture = vi.fn()
    Object.defineProperty(navigation, 'setPointerCapture', { configurable: true, value: setCapture })
    Object.defineProperty(navigation, 'releasePointerCapture', { configurable: true, value: releaseCapture })
    fireEvent.pointerDown(navigation, { button: 2, pointerId: 1, clientX: 100 })
    expect(setCapture).not.toHaveBeenCalled()
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 130 })
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.pointerDown(navigation, { button: 0, pointerId: 1, clientX: 100 })
    expect(setCapture).toHaveBeenCalledWith(1)
    fireEvent.pointerMove(navigation, { pointerId: 2, clientX: 130 })
    expect(requestFrame).not.toHaveBeenCalled()
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 130 })
    expect(requestFrame).toHaveBeenCalledTimes(1)
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    act(() => { flushFrames() })
    expect(navigation.getAttribute('aria-valuenow')).toBe('270')
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 1000 })
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 0 })
    expect(requestFrame).toHaveBeenCalledTimes(2)
    act(() => { flushFrames() })
    expect(navigation.getAttribute('aria-valuenow')).toBe('180')
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 120 })
    expect(requestFrame).toHaveBeenCalledTimes(3)
    fireEvent.pointerUp(navigation, { pointerId: 2 })
    expect(releaseCapture).not.toHaveBeenCalled()
    fireEvent.pointerUp(navigation, { pointerId: 1, clientX: 120 })
    expect(cancelFrame).toHaveBeenCalledWith(3)
    expect(releaseCapture).toHaveBeenCalledWith(1)
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')
    act(() => { flushFrames() })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')
    fireEvent.pointerUp(navigation, { pointerId: 1 })
    fireEvent.pointerMove(navigation, { pointerId: 1, clientX: 140 })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')

    fireEvent.lostPointerCapture(navigation, { pointerId: 1 })
    fireEvent.pointerDown(navigation, { button: 0, pointerId: 5, clientX: 100 })
    fireEvent.lostPointerCapture(navigation, { pointerId: 6 })
    fireEvent.pointerMove(navigation, { pointerId: 5, clientX: 120 })
    expect(requestFrame).toHaveBeenCalledTimes(4)
    fireEvent.lostPointerCapture(navigation, { pointerId: 5 })
    expect(cancelFrame).toHaveBeenCalledWith(4)
    act(() => { flushFrames() })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')
    fireEvent.pointerMove(navigation, { pointerId: 5, clientX: 140 })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')

    fireEvent.pointerDown(navigation, { button: 0, pointerId: 7, clientX: 100 })
    fireEvent.pointerUp(navigation, { pointerId: 7, clientX: 100 })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')
    fireEvent.pointerDown(navigation, { button: 0, pointerId: 8, clientX: 100 })
    fireEvent.pointerCancel(navigation, { pointerId: 8 })
    fireEvent.pointerMove(navigation, { pointerId: 8, clientX: 120 })
    expect(navigation.getAttribute('aria-valuenow')).toBe('260')
    fireEvent.pointerDown(navigation, { button: 0, pointerId: 9, clientX: 100 })
    fireEvent.pointerMove(navigation, { pointerId: 9, clientX: 120 })
    const pendingFrame = nextFrame
    view.unmount()
    expect(cancelFrame).toHaveBeenCalledWith(pendingFrame)
  })

  it('keeps default pane widths when ResizeObserver is unavailable', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const api = makeApi()
    renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    expect(screen.getByRole('separator', { name: '调整导航栏宽度' }).getAttribute('aria-valuenow')).toBe('240')
    expect(screen.getByRole('separator', { name: '调整材料栏宽度' }).getAttribute('aria-valuenow')).toBe('280')
  })

  it('clamps pane widths to the measured layout width and keeps the document pane usable', async () => {
    const api = makeApi()
    const observers: Array<{
      readonly target: Element
      readonly trigger: () => void
      readonly disconnect: Mock<() => void>
    }> = []
    class StubResizeObserver implements ResizeObserver {
      readonly disconnect = vi.fn<() => void>()
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        observers.push({
          target,
          disconnect: this.disconnect,
          trigger: () => { this.callback([], this) },
        })
      }
      unobserve(): void {}
      takeRecords(): ResizeObserverEntry[] { return [] }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const view = renderView(api)
    expect(await screen.findByText('说明书正文')).toBeTruthy()
    const navigation = screen.getByRole('separator', { name: '调整导航栏宽度' })
    const material = screen.getByRole('separator', { name: '调整材料栏宽度' })
    const layout = navigation.parentElement as HTMLElement
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    expect(material.getAttribute('aria-valuenow')).toBe('280')
    const observer = observers.find(candidate => candidate.target === layout)
    if (observer === undefined) throw new Error('writing layout observer missing')
    let layoutWidth = 724
    vi.spyOn(layout, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, layoutWidth, 700))
    act(() => { observer.trigger() })
    expect(layout.style.getPropertyValue('--dsh-writing-nav-width')).toBe('240px')
    expect(layout.style.getPropertyValue('--dsh-writing-material-width')).toBe('196px')
    expect(navigation.getAttribute('aria-valuemax')).toBe('240')
    expect(material.getAttribute('aria-valuemax')).toBe('196')
    fireEvent.keyDown(navigation, { key: 'ArrowRight' })
    expect(navigation.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.keyDown(material, { key: 'ArrowLeft' })
    expect(material.getAttribute('aria-valuenow')).toBe('196')
    fireEvent.keyDown(material, { key: 'ArrowRight' })
    expect(material.getAttribute('aria-valuenow')).toBe('180')
    expect(navigation.getAttribute('aria-valuemax')).toBe('256')
    fireEvent.keyDown(navigation, { key: 'ArrowRight' })
    expect(navigation.getAttribute('aria-valuenow')).toBe('256')
    expect(material.getAttribute('aria-valuenow')).toBe('180')
    layoutWidth = 900
    act(() => { observer.trigger() })
    expect(navigation.getAttribute('aria-valuemax')).toBe('320')
    expect(material.getAttribute('aria-valuemax')).toBe('320')
    view.unmount()
    expect(observer.disconnect).toHaveBeenCalled()
  })
})
