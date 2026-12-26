/**
 * `verify_patent_electronic_delivery` 工具：只验证官方 XML 转换结果并生成电子交付报告，
 * 不执行任何提交。
 * @module @deepseek-ai/dsh-patent-filing/tool/verify-patent-electronic-delivery
 */

import {
  SPEC_DRAFT_SCHEMA,
  validateSpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { callCwd, type ToolCwdResolver } from '../cwd.ts'
import { PatentFilingError } from '../types.ts'
import type {
  ElectronicDeliveryReport,
  ElectronicDeliveryReportInput,
  SubprocessSpawner,
} from '../types.ts'
import { buildElectronicDeliveryReport, renderElectronicDeliveryReport } from '../filing/electronic/delivery-report.ts'
import { createPythonImageComparator } from '../filing/electronic/python-image-compare.ts'

const DESCRIPTION = [
  '只核对官方 WORD 转 XML 编辑器输出的案卷包并生成电子交付报告，不执行提交。',
  '报告绑定官方数据标准、转换工具、正式成文 DOCX 与交付记录、案卷包摘要、逐图映射、官方核对视图和人工结论，分别给出「正式成文完成」「电子文件核对通过」「待人工提交」三阶段；只有给出官方系统真实回执时才记录已提交。',
  '回读按已确认版本 1.0 解析 100001 权利要求书、100002 说明书、100003 说明书附图、100004 说明书摘要，以及 110101/120101 请求书中的摘要附图图号；与草案逐项对照并定位到文件、XML 节点和行。',
  '官方转换件图片按 JPG/TIF 与 165×245 mm、30 MiB 上限核对；标准档案记录官方 72–300 dpi、TIF Group 4 与图号位于图片外的要求；与本系统成文里的 PNG 参考图比较时，由随包 Pillow 脚本按容差判定重编码内容。缺少官方回读证据、人工结论或核对视图时不会标记电子文件核对通过。',
  '官方编辑器案卷包不包含请求书；人工结论可给出 review_abstract_figure_number 核对摘要附图指定，只有人工结论接受且绑定当前案卷包时生效。',
  '重新转换后案卷包摘要变化会要求重新复核；人工结论必须绑定当前案卷包摘要。',
].join(' ')

/** 输出问题 schema。 */
const ISSUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    code: { type: 'string', required: true },
    message: { type: 'string', required: true },
    blocking: { type: 'boolean', required: true },
    file: { type: 'string' },
    node: { type: 'string' },
    line: { type: 'number' },
  },
} as const

/** 逐图映射 schema。 */
const FIGURE_MAPPING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figureNumber: { type: 'number', required: true },
    sourceFigure: { type: 'string' },
    docxMediaName: { type: 'string' },
    docxMediaSha256: { type: 'string' },
    docxWidthMm: { type: 'number' },
    docxHeightMm: { type: 'number' },
    officialFile: { type: 'string' },
    officialFormat: { type: 'string' },
    officialWidthMm: { type: 'number' },
    officialHeightMm: { type: 'number' },
    officialSha256: { type: 'string' },
    contentStatus: { type: 'string', required: true, enum: ['same', 'different', 'unmeasured', 'missing'] },
    contentReason: { type: 'string' },
  },
} as const

/** 回执 schema。 */
const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    receiptId: { type: 'string', required: true },
    receivedAt: { type: 'string', required: true },
    source: { type: 'string', required: true, enum: ['official-system'] },
    digest: { type: 'string' },
    ref: { type: 'string' },
  },
} as const

/** 电子交付报告 schema。 */
const REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reportVersion: { type: 'number', required: true, enum: [1] },
    standard: {
      type: 'object',
      additionalProperties: false,
      required: true,
      properties: {
        id: { type: 'string', required: true },
        version: { type: 'string' },
        dtd: { type: 'string', required: true },
        dataStandardName: { type: 'string', required: true },
        noticePublishedAt: { type: 'string', required: true },
        effectiveAt: { type: 'string', required: true },
      },
    },
    stages: {
      type: 'object',
      additionalProperties: false,
      required: true,
      properties: {
        formalDocument: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            label: { type: 'string', required: true, enum: ['正式成文完成'] },
            status: { type: 'string', required: true, enum: ['complete', 'incomplete'] },
            deliveryProfile: { type: 'string' },
            docxSha256: { type: 'string' },
            manifestSha256: { type: 'string' },
            issues: { type: 'array', required: true, items: ISSUE_SCHEMA },
          },
        },
        electronicCheck: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            label: { type: 'string', required: true, enum: ['电子文件核对通过'] },
            status: { type: 'string', required: true, enum: ['passed', 'failed', 'not_assessed'] },
            packageDigest: { type: 'string' },
            issues: { type: 'array', required: true, items: ISSUE_SCHEMA },
          },
        },
        manualSubmission: {
          type: 'object',
          additionalProperties: false,
          required: true,
          properties: {
            label: { type: 'string', required: true, enum: ['待人工提交'] },
            status: { type: 'string', required: true, enum: ['awaiting_manual_submission', 'submitted'] },
            receipt: RECEIPT_SCHEMA,
          },
        },
      },
    },
    conversion: {
      type: 'object',
      additionalProperties: false,
      required: true,
      properties: {
        tool: { type: 'string', required: true },
        version: { type: 'string', required: true },
        platform: { type: 'string' },
        convertedAt: { type: 'string' },
        inputDocxSha256: { type: 'string' },
        inputManifestSha256: { type: 'string' },
        packageDigest: { type: 'string', required: true },
      },
    },
    figureMappings: { type: 'array', required: true, items: FIGURE_MAPPING_SCHEMA },
    allowedDifferences: { type: 'array', required: true, items: { type: 'string' } },
    verificationView: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', required: true },
        sha256: { type: 'string', required: true },
        toolVersion: { type: 'string', required: true },
        kind: { type: 'string', required: true },
        ref: { type: 'string' },
      },
    },
    manualReview: {
      type: 'object',
      additionalProperties: false,
      properties: {
        reviewer: { type: 'string', required: true },
        decision: { type: 'string', required: true, enum: ['pending', 'accepted', 'rejected'] },
        packageDigest: { type: 'string', required: true },
        abstractFigureNumber: { type: 'number' },
        note: { type: 'string' },
        reviewedAt: { type: 'string' },
        boundToCurrentPackage: { type: 'boolean', required: true },
      },
    },
    issues: { type: 'array', required: true, items: ISSUE_SCHEMA },
    electronicReady: { type: 'boolean', required: true },
  },
} as const

/** 把报告转成工具 schema 推导出的可变数组结构。 */
function toToolReport(report: ElectronicDeliveryReport) {
  const copyIssue = (item: ElectronicDeliveryReport['issues'][number]) => ({ ...item })
  return {
    reportVersion: report.reportVersion,
    standard: { ...report.standard },
    stages: {
      formalDocument: {
        ...report.stages.formalDocument,
        issues: report.stages.formalDocument.issues.map(copyIssue),
      },
      electronicCheck: {
        ...report.stages.electronicCheck,
        issues: report.stages.electronicCheck.issues.map(copyIssue),
      },
      manualSubmission: { ...report.stages.manualSubmission },
    },
    conversion: { ...report.conversion },
    figureMappings: report.figureMappings.map(item => ({ ...item })),
    allowedDifferences: [...report.allowedDifferences],
    ...(report.verificationView === undefined ? {} : { verificationView: { ...report.verificationView } }),
    ...(report.manualReview === undefined ? {} : { manualReview: { ...report.manualReview } }),
    issues: report.issues.map(copyIssue),
    electronicReady: report.electronicReady,
  }
}

/** 工具工厂依赖。 */
export interface VerifyPatentElectronicDeliveryToolOptions {
  /** 注入的 subprocess 能力（用于图片内容比较）。 */
  readonly subprocess: SubprocessSpawner
  /** 可选的 Python 解释器路径覆盖。 */
  readonly pythonPath?: string
  /** 单次图片比较超时（毫秒）。 */
  readonly timeoutMs?: number
  /** 按调用解析会话工作目录。 */
  readonly resolveCwd?: ToolCwdResolver
}

/**
 * 构造 `verify_patent_electronic_delivery` 工具。
 * @param options - subprocess、解释器与工作目录解析。
 * @returns 可注册的工具定义。
 */
export function createVerifyPatentElectronicDeliveryTool(
  options: VerifyPatentElectronicDeliveryToolOptions,
): ToolDefinition {
  return defineTool({
    name: 'verify_patent_electronic_delivery',
    description: DESCRIPTION,
    parameters: {
      draft: { ...SPEC_DRAFT_SCHEMA, required: true, description: '已批准的申请文件受控草案（SpecDraft）。' },
      docx: { type: 'string', required: true, description: '正式成文申请文件 .docx 路径。' },
      package: { type: 'string', required: true, description: '官方 WORD 转 XML 编辑器输出的案卷包目录或 zip 路径。' },
      conversion_tool: { type: 'string', required: true, description: '官方转换工具名称，如 WORD转XML编辑器。' },
      conversion_version: { type: 'string', required: true, description: '官方转换工具版本，如 V4.3_2_20261125。' },
      conversion_platform: { type: 'string', description: '转换平台说明。' },
      conversion_at: { type: 'string', description: '转换时间（调用方记录）。' },
      verification_view: { type: 'string', description: '官方 XML 检查或预览核对视图文件路径。' },
      verification_view_tool_version: { type: 'string', description: '生成核对视图的工具版本；缺省用 conversion_version。' },
      verification_view_kind: {
        type: 'string',
        enum: ['official-xml-check', 'official-preview'] as const,
        description: '核对视图类型；缺省 official-xml-check。',
      },
      reviewer: { type: 'string', description: '人工复核人。' },
      review_decision: {
        type: 'string',
        enum: ['pending', 'accepted', 'rejected'] as const,
        description: '人工结论；accepted 需要同时给出 review_package_digest。',
      },
      review_package_digest: { type: 'string', description: '人工结论核对过的案卷包摘要。' },
      review_abstract_figure_number: { type: 'number', description: '人工在官方请求书或预览中核对到的摘要附图图号（1 起）；用于补足编辑器案卷包不含请求书时的摘要附图指定。' },
      review_note: { type: 'string', description: '人工复核说明。' },
      reviewed_at: { type: 'string', description: '人工复核时间（调用方记录）。' },
      submission_receipt_id: { type: 'string', description: '官方系统真实提交回执编号；没有回执时不要传。' },
      submission_receipt_received_at: { type: 'string', description: '收到提交回执的时间。' },
      submission_receipt_source: {
        type: 'string',
        enum: ['official-system'] as const,
        description: '回执来源；只接受 official-system。',
      },
      expected_package_digest: { type: 'string', description: '期望案卷包摘要；用于识别重新转换后的变化。' },
    },
    output: {
      schema: REPORT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderElectronicDeliveryReport(value as ElectronicDeliveryReport) }],
    },
    async execute(args, exec) {
      const draft = validateSpecDraft(args.draft)
      const cwd = await callCwd(options, exec)
      const docxPath = resolveConfinedPath(args.docx, cwd, '成品 DOCX', message => new PatentFilingError(message, 'invalid_tool_input'))
      const packagePath = resolveConfinedPath(args.package, cwd, '案卷包', message => new PatentFilingError(message, 'invalid_tool_input'))
      const resolveViewPath = (value: string): string => resolveConfinedPath(value, cwd, '核对视图', message => new PatentFilingError(message, 'invalid_tool_input'))
      const hasReview = args.reviewer !== undefined
        || args.review_decision !== undefined
        || args.review_package_digest !== undefined
        || args.review_abstract_figure_number !== undefined
      let manualReview: ElectronicDeliveryReportInput['manualReview']
      if (hasReview) {
        if (args.reviewer === undefined || args.review_decision === undefined || args.review_package_digest === undefined) {
          throw new PatentFilingError('人工结论需要同时给出 reviewer、review_decision 与 review_package_digest', 'invalid_tool_input')
        }
        manualReview = {
          reviewer: args.reviewer,
          decision: args.review_decision,
          packageDigest: args.review_package_digest,
          ...(args.review_abstract_figure_number === undefined ? {} : { abstractFigureNumber: args.review_abstract_figure_number }),
          ...(args.review_note === undefined ? {} : { note: args.review_note }),
          ...(args.reviewed_at === undefined ? {} : { reviewedAt: args.reviewed_at }),
        }
      }
      const hasReceipt = args.submission_receipt_id !== undefined
        || args.submission_receipt_received_at !== undefined
        || args.submission_receipt_source !== undefined
      let submissionReceipt: ElectronicDeliveryReportInput['submissionReceipt']
      if (hasReceipt) {
        if (
          args.submission_receipt_id === undefined
          || args.submission_receipt_received_at === undefined
          || args.submission_receipt_source === undefined
        ) {
          throw new PatentFilingError('提交回执需要同时给出 submission_receipt_id、submission_receipt_received_at 与 submission_receipt_source', 'invalid_tool_input')
        }
        submissionReceipt = {
          receiptId: args.submission_receipt_id,
          receivedAt: args.submission_receipt_received_at,
          source: args.submission_receipt_source,
        }
      }
      let verificationView: ElectronicDeliveryReportInput['verificationView']
      if (args.verification_view !== undefined) {
        verificationView = {
          path: resolveViewPath(args.verification_view),
          toolVersion: args.verification_view_tool_version ?? args.conversion_version,
          ...(args.verification_view_kind === undefined ? {} : { kind: args.verification_view_kind }),
        }
      }
      const report = await buildElectronicDeliveryReport({
        draft,
        docxPath,
        packagePath,
        cwd,
        conversion: {
          tool: args.conversion_tool,
          version: args.conversion_version,
          ...(args.conversion_platform === undefined ? {} : { platform: args.conversion_platform }),
          ...(args.conversion_at === undefined ? {} : { convertedAt: args.conversion_at }),
        },
        ...(verificationView === undefined ? {} : { verificationView }),
        ...(manualReview === undefined ? {} : { manualReview }),
        ...(submissionReceipt === undefined ? {} : { submissionReceipt }),
        ...(args.expected_package_digest === undefined ? {} : { expectedPackageDigest: args.expected_package_digest }),
        imageComparator: createPythonImageComparator({
          subprocess: options.subprocess,
          ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          cwd,
          signal: exec.signal,
        }),
      }, exec.signal)
      return toToolReport(report)
    },
  })
}
