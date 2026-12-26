/**
 * `verify_patent_filing` 工具：对成品申请文件 .docx 跑体例与内容断言。
 * @module @deepseek-ai/dsh-patent-filing/tool/verify-patent-filing
 */

import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { callCwd, type ToolCwdResolver } from '../cwd.ts'
import { PatentFilingError } from '../types.ts'
import type { FigureDeliveryVerification, FilingVerifyResult } from '../types.ts'
import { verifyFiling } from '../filing/engine.ts'
import type { VerifyEngineOptions } from '../filing/engine.ts'
import { VERIFY_RESULT_SCHEMA } from './schemas.ts'

const DESCRIPTION = [
  '对一件申请文件 .docx 跑体例与内容断言：分节数（有附图 5 节、无附图 3 节，按可选节的实际取舍核对）、各节页眉、行距、首行缩进（图片段与说明书名称行按顶格核对）、字号、是否出现非黑色文字（Word 内置标题样式会带蓝色）、说明书各部分是否齐备（无附图时「附图说明」不是必需项）、说明书名称（spec 声明 specification_title 时：首行等于权利要求 1 的主题名称、左右居中、其后空一行）、每一节是否都承载了内容（空节意味着内容没落进那一节，而分节数、页眉与编号连续性都不会报）、权利要求项数、`[NNNN]` 段落编号是否从 1 起连续（按 spec 的 numbering 声明生效，没有节声明编号时该断言无主体）、各节实际承载的段落与图片数、图片总数与各节归属一致、说明书附图每图一页与摘要附图恰一张、图号由文档承载时逐段核对图号紧随对应附图、图序一致、无重复且拒绝图1A/1B 改号、以及内部复核痕迹是否清除。',
  '同时核对成品体例与模板反解体例是否一致——模板漂移会报错。',
  '给出 acceptance_ref（附图验收引用）与 case_id 时，再沿验收引用重读 artifact、按 artifactRef 重算检查，并把成品旁的交付记录与实际 DOCX 的整份摘要、内嵌媒体逐项对照。交付记录由 build_patent_filing 写盘后生成；DOCX 或媒体被替换会在 figureDelivery 中暴露。给出 `figure_delivery_refs`（与 build_patent_filing 返回的顺序一致）时逐图核验；缺省读取交付记录中的全部图号。部署的 figureEvidenceGate 为 error 时，每张图都必须有对应的交付引用；案级三项检查（跨图一致性、权项标号引用、权项关系覆盖）按验收文件持久化的权项绑定重算，失败、未评估或与记录不一致时同样拒绝。',
  '正文读回时还解析 word/document.xml 中的独立图号段落并核对位置与图内图号是否重复绘制，并经 word/_rels/document.xml.rels 核对每个绘制对象的图片关系、实际图序、摘要指定、wp:extent 显示尺寸、a:srcRect 裁切、缺图与重图；提供落版期望时逐项比较尺寸与内容，缺少期望或无法量测的项目记入 info.unmeasured，引擎版本记入 info.engineVersion。内容卫生按部署解析的版本化共享策略扫描内部痕迹、正文占位、著录项允许占位与效果来源提示；默认按 formal 档把内部痕迹与正文占位列为错误，内容卫生结果在 info.contentHygiene 中给出。',
  '这些是模型看不出来的静默缺陷，交付前必须跑；断言不通过时 `errors` 逐条给出实测值。',
].join(' ')

/** 输出 canonical 值的 JSON schema。 */
const RESULT_SCHEMA = VERIFY_RESULT_SCHEMA

/**
 * 把验收结果渲染为模型可读文本。
 * @param value - 验收结果。
 * @returns 结论行 + 未通过断言明细，或实测摘要。
 */
export function renderVerifyResult(value: FilingVerifyResult): string {
  const { info } = value
  const lines = [value.passed
    ? `✅ 断言全部通过：${value.docxPath}`
    : `❌ ${value.errors.length} 项未通过：${value.docxPath}`]
  for (const error of value.errors) lines.push(`  - ${error}`)
  lines.push(
    `分节 ${info.sections}（${info.headers.join(' / ')}）`,
    `段落 ${info.paragraphs} · 权项 ${info.claims} · 编号 ${info.numbering} · 表格 ${info.tables} · 附图 ${info.figures}`,
    `各节归属：${info.layout.map(tally => `${tally.key} ${tally.paragraphs} 段/${tally.figures} 图`).join(' · ')}`,
    `模板指纹：sha256 ${value.templateFingerprint.slice(0, 16)}…`,
  )
  if (info.engineVersion !== undefined) lines.push(`引擎版本：${info.engineVersion}`)
  if (info.unmeasured !== undefined && info.unmeasured.length > 0) {
    lines.push(`未测项：${info.unmeasured.join('；')}`)
  }
  if (value.figureDelivery !== undefined) lines.push(...renderFigureDelivery(value.figureDelivery))
  return lines.join('\n')
}

/**
 * 把最终交付核验渲染为模型可读行。
 * @param delivery - 三态结论与逐条问题。
 * @returns 结论行与问题明细。
 */
function renderFigureDelivery(delivery: FigureDeliveryVerification): string[] {
  const headline = delivery.status === 'verified'
    ? '附图交付：✅ 验收引用、artifact、交付记录与实际 DOCX 一致'
    : delivery.status === 'mismatch'
      ? '附图交付：❌ 核验不一致'
      : '附图交付：⚠️ 未评估'
  const details: string[] = []
  if (delivery.figureNumbers !== undefined) details.push(`图号 ${delivery.figureNumbers.join('、')}`)
  if (delivery.evidenceGrade !== undefined) details.push(`证据等级 ${delivery.evidenceGrade}`)
  if (delivery.artifactRef !== undefined) details.push(delivery.artifactRef)
  if (delivery.deliveryArtifactRef !== undefined) details.push(`交付 ${delivery.deliveryArtifactRef}`)
  if (delivery.pdfSha256 !== undefined) details.push(`PDF sha256 ${delivery.pdfSha256.slice(0, 16)}…`)
  if (delivery.docxSha256 !== undefined) details.push(`DOCX sha256 ${delivery.docxSha256.slice(0, 16)}…`)
  if (delivery.mediaCount !== undefined) details.push(`媒体 ${String(delivery.mediaCount)} 项`)
  return [
    details.length === 0 ? headline : `${headline}（${details.join(' · ')}）`,
    ...delivery.issues.map(issue => `  - [${issue.code}] ${issue.message}`),
  ]
}

/** 工具工厂依赖：与验收引擎的调用参数同形，另加每次调用的路径基准。 */
export type VerifyPatentFilingToolOptions = VerifyEngineOptions & {
  /** 按调用解析会话工作目录；缺省使用进程目录（无 Agent 的库调用）。 */
  readonly resolveCwd?: ToolCwdResolver
}

/**
 * 构造 `verify_patent_filing` 工具。
 * @param options - 工具依赖与引擎覆盖。
 * @returns 可注册的工具定义。
 */
export function createVerifyPatentFilingTool(options: VerifyPatentFilingToolOptions): ToolDefinition {
  return defineTool({
    name: 'verify_patent_filing',
    description: DESCRIPTION,
    parameters: {
      docx: {
        type: 'string',
        required: true,
        description: '待验收的申请文件 .docx 路径',
      },
      acceptance_ref: {
        type: 'string',
        description: '附图验收文件引用 `figure_acceptance@<64 位摘要>`；给出时复核最终交付路径，必须与 case_id 同时给出',
      },
      figure_delivery_ref: {
        type: 'string',
        description: '`build_patent_filing` 返回的第一张图交付引用 `drawing_artifact@<64 位摘要>`；单图沿用',
      },
      figure_delivery_refs: {
        type: 'array',
        items: { type: 'string' },
        description: '全部图的交付引用，按图号顺序；多图正式核验使用，与 figure_delivery_ref 二选一或同时给出',
      },
      case_id: {
        type: 'string',
        description: '案号；与插件配置 workbenchCaseRoot 一起定位案卷目录。给出 acceptance_ref 时必填',
      },
      figure_number: {
        type: 'integer',
        description: '验收文件含多图记录时选定图号；单图可省略',
      },
    },
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderVerifyResult(value) }],
    },
    async execute(args, exec) {
      if (args.acceptance_ref !== undefined && args.case_id === undefined) {
        throw new PatentFilingError(
          '给出 acceptance_ref 时必须同时给出 case_id，否则无法定位验收文件所在的案卷目录',
          'invalid_tool_input',
        )
      }
      const cwd = await callCwd(options, exec)
      const docxPath = resolveConfinedPath(
        args.docx,
        cwd,
        '待验收文件',
        message => new PatentFilingError(message, 'invalid_tool_input'),
      )
      return verifyFiling({
        docxPath,
        ...(args.acceptance_ref === undefined ? {} : { acceptanceRef: args.acceptance_ref }),
        ...(args.figure_delivery_ref === undefined ? {} : { figureDeliveryRef: args.figure_delivery_ref }),
        ...(args.figure_delivery_refs === undefined ? {} : { figureDeliveryRefs: args.figure_delivery_refs }),
        ...(args.case_id === undefined ? {} : { caseId: args.case_id }),
        ...(args.figure_number === undefined ? {} : { figureNumber: args.figure_number }),
      }, options, exec.signal, cwd)
    },
  })
}
