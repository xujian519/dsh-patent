import { describe, expect, it } from 'vitest'
import { PatentFilingError, createSavePatentFilingDraftTool } from '@deepseek-ai/dsh-patent-filing'
import type {
  ManagedFilingDraftSaveRequest,
  ManagedFilingDraftSaveResult,
  PatentFilingManagedHost,
} from '@deepseek-ai/dsh-patent-filing'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { canonicalJson, validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import {
  MANAGED_FILING_DRAFT_DOMAIN_TYPE,
  MANAGED_FILING_DRAFT_MEDIA_TYPE,
  parseManagedFilingDraft,
  serializeManagedFilingDraft,
} from '../src/filing/managed-draft.ts'
import { parseSavePatentFilingDraftRequest } from '../src/managed-declarations.ts'

function draftFixture(figureFiles: string[] = []): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles,
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: figureFiles.length === 0
        ? []
        : [{ kind: 'list', items: ['整体结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

const resultFixture: ManagedFilingDraftSaveResult = {
  status: 'committed',
  candidateId: 'candidate_11111111111111111111111111111111',
  candidateRecordId: `sha256:${'1'.repeat(64)}`,
  commitId: `sha256:${'2'.repeat(64)}`,
  resourceId: 'resource_11111111111111111111111111111111',
  revisionId: 'revision_11111111111111111111111111111111',
  snapshotDigest: `sha256:${'3'.repeat(64)}`,
  byteLength: 128,
}

describe('managed filing draft serialization', () => {
  it('validates and canonicalizes drafts, then parses the exact stored bytes', () => {
    const raw = draftFixture()
    const serialized = serializeManagedFilingDraft(raw)
    expect(MANAGED_FILING_DRAFT_MEDIA_TYPE).toBe('application/json')
    expect(new TextDecoder().decode(serialized.bytes)).toBe(canonicalJson(validateSpecDraft(raw)))
    expect(parseManagedFilingDraft(serialized.bytes)).toEqual(serialized.draft)

    const figureRef = `drawing_artifact@${'a'.repeat(64)}`
    expect(serializeManagedFilingDraft(draftFixture([figureRef])).draft.figureFiles).toEqual([figureRef])
  })

  it('rejects invalid drafts, local figure paths, and non-JSON stored bytes', () => {
    expect(() => serializeManagedFilingDraft({ ...draftFixture(), meta: {} }))
      .toThrow(PatentFilingError)
    expect(() => serializeManagedFilingDraft(draftFixture(['figure.svg'])))
      .toThrow(/figureFiles\[0\] 必须引用 drawing_artifact/)
    expect(() => parseManagedFilingDraft(new TextEncoder().encode('{bad')))
      .toThrow(/不是有效 JSON/)
  })
})

describe('save_patent_filing_draft tool', () => {
  it('validates paired draft ids, forwards managed requests, and renders the committed revision', async () => {
    const seen: ManagedFilingDraftSaveRequest[] = []
    const host: PatentFilingManagedHost = {
      async resolveManagedFilingScope() {
        return undefined
      },
      async saveManagedFilingDraft(_exec, request) {
        seen.push(request)
        return { ...resultFixture }
      },
    }
    const tool = createSavePatentFilingDraftTool({ managedHost: () => host })
    const draft = draftFixture()
    const result = await tool.execute({
      draft,
      draft_resource_id: resultFixture.resourceId,
      draft_revision_id: resultFixture.revisionId,
      caseId: 'case-1',
    }, { signal: new AbortController().signal } as never)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      caseId: 'case-1',
      draftResourceId: resultFixture.resourceId,
      draftRevisionId: resultFixture.revisionId,
      draft,
      request: {
        draft_resource_id: resultFixture.resourceId,
        draft_revision_id: resultFixture.revisionId,
      },
    })
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    const rendered = tool.output.render({}, result as never)
      .map(block => block.type === 'text' ? block.text : '')
      .join('\n')
    expect(rendered).toContain(`已提交受管专利成文草案：资源 ${resultFixture.resourceId}，版本 ${resultFixture.revisionId}`)
    expect(rendered).toContain(`草案快照摘要：${resultFixture.snapshotDigest}（128 字节）`)
    expect(rendered).toContain(`draft_resource_id="${resultFixture.resourceId}"`)
  })

  it('rejects unmatched ids, missing host bridges, and unmanaged sessions', async () => {
    const signal = new AbortController().signal
    const draft = draftFixture()
    const tool = createSavePatentFilingDraftTool()
    await expect(tool.execute({ draft, draft_resource_id: 'resource_1' }, { signal } as never))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ draft, draft_revision_id: 'revision_1' }, { signal } as never))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({ draft }, { signal } as never))
      .rejects.toMatchObject({ code: 'setup_required' })

    const unmanaged = createSavePatentFilingDraftTool({
      managedHost: () => ({
        async resolveManagedFilingScope() {
          return undefined
        },
        async saveManagedFilingDraft() {
          return undefined
        },
      }),
    })
    await expect(unmanaged.execute({ draft }, { signal } as never))
      .rejects.toMatchObject({ code: 'setup_required' })
  })

  it('renders replayed results with the saved resource and revision identifiers', async () => {
    const tool = createSavePatentFilingDraftTool({
      managedHost: () => ({
        async resolveManagedFilingScope() {
          return undefined
        },
        async saveManagedFilingDraft() {
          return { ...resultFixture, status: 'replayed' }
        },
      }),
    })
    const result = await tool.execute({ draft: draftFixture() }, { signal: new AbortController().signal } as never)
    const rendered = tool.output.render({}, result as never)
      .map(block => block.type === 'text' ? block.text : '')
      .join('\n')
    expect(rendered).toContain(`已重放受管专利成文草案：资源 ${resultFixture.resourceId}，版本 ${resultFixture.revisionId}`)
  })
})

describe('save_patent_filing_draft managed declaration', () => {
  it('declares new resources for creation and an explicit base for updates', () => {
    expect(parseSavePatentFilingDraftRequest(null)).toBeUndefined()
    expect(parseSavePatentFilingDraftRequest({ draft: {} })).toEqual({
      kind: 'managed-operation',
      action: 'filing.draft.save',
      newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }],
    })
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      caseId: 'matter_0123456789abcdef0123456789abcdef',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.draft.save',
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }],
    })
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.draft.save',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      baseRevisions: [{ resourceId: 'resource_1', revisionId: 'revision_1' }],
    })
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
      caseId: 'matter_0123456789abcdef0123456789abcdef',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.draft.save',
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      baseRevisions: [{ resourceId: 'resource_1', revisionId: 'revision_1' }],
    })
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      draft_resource_id: 'resource_1',
    })).toBeUndefined()
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      draft_revision_id: 'revision_1',
    })).toBeUndefined()
    expect(parseSavePatentFilingDraftRequest({
      draft: {},
      draft_resource_id: 'resource_1',
      draft_revision_id: ' ',
    })).toBeUndefined()
  })
})
