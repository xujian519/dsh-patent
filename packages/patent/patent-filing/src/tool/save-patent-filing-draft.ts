/**
 * `save_patent_filing_draft` tool: commit a controlled SpecDraft as a managed draft revision.
 * @module @deepseek-ai/dsh-patent-filing/tool/save-patent-filing-draft
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { SPEC_DRAFT_SCHEMA } from '@deepseek-ai/dsh-patent-core'
import type { PatentFilingManagedHost } from '../managed-host.ts'
import { PatentFilingError } from '../types.ts'

const DESCRIPTION = [
  '受管案件专用：校验一份受控申请文件草案（SpecDraft），把规范 JSON 字节保存为绑定案件的 patent.filing.draft 资源版本，供 build_patent_filing 从明确版本读取并生成 review 成文候选。',
  'draft 与 build_patent_filing 的 draft 同一份 SpecDraft；受管草案的 figureFiles 每项必须是 drawing_artifact@<64 位摘要> 引用，不能引用本地路径。',
  '草案文本字段是纯文本：不得含 LaTeX（$…$、\\frac、_/^ 上下标）、Markdown（**、反引号、# 标题）或 HTML 标签，校验会以「含原始标记」拒绝；公式用 Unicode 符号与普通文字书写。',
  '同时省略 draft_resource_id 与 draft_revision_id 创建新的草案资源；两者同时给出时，以指定已提交版本为基准提交新版本，基准已不是当前头时拒绝并要求基于最新版本重试。',
  '本工具只保存草案，不成文、不生成官方提交件、不写本地文件；不支持的旧案件会话会被拒绝。返回的 resource_id 与 revision_id 可传给 build_patent_filing 锁定本次草案版本。',
].join(' ')

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', required: true, enum: ['committed', 'replayed'] },
    candidateId: { type: 'string', required: true },
    candidateRecordId: { type: 'string', required: true },
    commitId: { type: 'string', required: true },
    resourceId: { type: 'string', required: true },
    revisionId: { type: 'string', required: true },
    snapshotDigest: { type: 'string', required: true },
    byteLength: { type: 'number', required: true },
  },
} as const

/** Tool factory options binding the managed host bridge. */
export interface SavePatentFilingDraftToolOptions {
  /** Look up the live managed filing host bridge for each call. */
  readonly managedHost?: () => PatentFilingManagedHost | undefined
}

type SaveDraftOutput = {
  readonly status: 'committed' | 'replayed'
  readonly candidateId: string
  readonly candidateRecordId: string
  readonly commitId: string
  readonly resourceId: string
  readonly revisionId: string
  readonly snapshotDigest: string
  readonly byteLength: number
}

function renderSaveDraftResult(value: SaveDraftOutput): string {
  const prefix = value.status === 'committed' ? '已提交' : '已重放'
  return [
    `${prefix}受管专利成文草案：资源 ${value.resourceId}，版本 ${value.revisionId}`,
    `草案快照摘要：${value.snapshotDigest}（${String(value.byteLength)} 字节）`,
    `候选：${value.candidateId}；提交：${value.commitId}`,
    `可将 draft_resource_id="${value.resourceId}" 与 draft_revision_id="${value.revisionId}" 传给 build_patent_filing，或基于该版本再次保存草案。`,
  ].join('\n')
}

/**
 * Construct the managed filing draft save tool.
 * @param options - Managed host lookup bound to the current plugin context.
 * @returns Tool definition registered by the patent-filing plugin.
 */
export function createSavePatentFilingDraftTool(
  options: SavePatentFilingDraftToolOptions = {},
): ToolDefinition {
  return defineTool({
    name: 'save_patent_filing_draft',
    description: DESCRIPTION,
    parameters: {
      draft: {
        ...SPEC_DRAFT_SCHEMA,
        required: true,
        description: '要保存的受控申请文件草案（SpecDraft）；figureFiles 每项须为 drawing_artifact@<64 位摘要> 引用。',
      },
      draft_resource_id: {
        type: 'string',
        description: '更新既有受管草案时给出草案资源 ID，须与 draft_revision_id 同时提供；两者都省略则创建新资源。',
      },
      draft_revision_id: {
        type: 'string',
        description: '更新既有受管草案时给出精确的已提交基准版本 ID，须与 draft_resource_id 同时提供。',
      },
      caseId: {
        type: 'string',
        description: '可选案号：用于核对会话已绑定的受管案件。',
      },
    },
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderSaveDraftResult(value) }],
    },
    async execute(args, exec) {
      const hasResource = args.draft_resource_id !== undefined
      const hasRevision = args.draft_revision_id !== undefined
      if (hasResource !== hasRevision) {
        throw new PatentFilingError(
          'draft_resource_id 与 draft_revision_id 必须同时给出，或同时省略以创建新草案',
          'invalid_tool_input',
        )
      }
      const host = options.managedHost?.()
      if (host === undefined) {
        throw new PatentFilingError(
          '保存受管草案需要 patent-tools 提供的 patentFilingManaged 宿主桥',
          'setup_required',
        )
      }
      const saved = await host.saveManagedFilingDraft(exec, {
        ...(args.caseId === undefined ? {} : { caseId: args.caseId }),
        ...(args.draft_resource_id === undefined ? {} : { draftResourceId: args.draft_resource_id }),
        ...(args.draft_revision_id === undefined ? {} : { draftRevisionId: args.draft_revision_id }),
        draft: args.draft,
        request: args,
      })
      if (saved === undefined) {
        throw new PatentFilingError(
          'save_patent_filing_draft 仅用于已绑定受管案件的会话；当前调用不是受管案件',
          'setup_required',
        )
      }
      return saved
    },
  })
}
