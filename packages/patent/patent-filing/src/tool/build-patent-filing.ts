/**
 * `build_patent_filing` 工具：把结构化内容按模板体例成文为 CNIPA 申请文件 .docx。
 * @module @deepseek-ai/dsh-patent-filing/tool/build-patent-filing
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { SPEC_DRAFT_SCHEMA, validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { FilingBuildResult, FilingVerifyResult } from '../types.ts'
import { buildFiling } from '../filing/engine.ts'
import type { BuildEngineOptions } from '../filing/engine.ts'
import { contentFromDraft } from '../filing/fromDraft.ts'
import { SECTION_TALLY_SCHEMA, VERIFY_RESULT_SCHEMA } from './schemas.ts'

const DESCRIPTION = [
  '把受控草案按本部署的申请文件模板体例成文为一件 CNIPA 专利申请文件（有附图时 5 节：说明书摘要 / 摘要附图 / 权利要求书 / 说明书 / 说明书附图；无附图发明省略摘要附图与说明书附图两节，为 3 节），并与成品一并给出体例实测与模板指纹。',
  '草案走 draft 参数（required），与 render_patent_document 的 claims-spec 同一份 SpecDraft。claims、abstract、figureFiles 和五个 sections 部分都是 JSON 数组，不要写成带 item 键的对象。权项不带项号。附图说明每幅附图一条列表条目，条数须等于 figureFiles 项数，条目只写图名与描述文字。权项项号、附图说明的「图N为……」与表题「表 N · 名称」由本工具按与 HTML 通道相同的算法生成。旧的 content 参数已删除：传 content 会被参数校验以「missing required property draft」拒绝。',
  '正文体例（字体、字号、行距、首行缩进、分节与页眉）由模板决定，调用方只提供内容，不要自己排格式。',
  '说明书是否写 `[NNNN]` 段落编号由 spec 的 numbering 声明决定：声明 paragraph 时按 spec 顺序写入，正文里已带编号的先剥后写、与段落顺序不一致会报错而不是静默覆盖；随包 spec 声明 none，说明书不写段落编号——没有法条要求它。',
  '附图按图序传入 draft.figureFiles，其中 draft.abstractFigure 指定的那张（缺省第 1 张）进「摘要附图」节，全部进「说明书附图」节且每图独占一页；`.svg` 源件先栅格化为位图再入文。无附图发明（指南第二部分第二章 2.3）传 figureFiles: []、drawingDescriptions: []，且不要给 abstractFigure。',
  '成文前核验附图图号：每张 .svg 必须带可见「图N」图号（data-dsh-role="caption"，落版页另写 data-dsh-caption）或由 captionInImage 逐图声明；位图无法核验，缺声明时给提示。verify_patent_filing 只读 .docx，看不到图片内图号，成文门禁是唯一防线。',
  'draft.patentType 声明 invention 或 utility_model：实用新型的附图必须是线稿，位图/照片在成文前直接拒绝（指南第一部分第二章 7.3(1)）；发明与未声明类型遇到位图只给提示。',
  '成品写好后立即按 verify_patent_filing 的同一套断言验收，结论在 verification 里：分节是否承载内容、页眉、编号连续性、图序这些模型看不出的静默缺陷在成文这一步就暴露。verification.passed 为 false 表示成品已在盘上但未通过断言，修正草案后重新成文，不必再单独调用 verify_patent_filing。',
].join(' ')

/** 模板反解体例的 JSON schema。 */
const TEMPLATE_STYLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sectionCount: { type: 'number', required: true },
    eastAsia: { type: 'string', required: true },
    ascii: { type: 'string', required: true },
    cs: { type: 'string', required: true },
    sizePt: { type: 'number', required: true },
    lineSpacing: { type: 'number', required: true },
    firstLineIndent: { type: 'number', required: true },
    sizesPt: { type: 'array', required: true, items: { type: 'number' } },
    lineSpacings: { type: 'array', required: true, items: { type: 'number' } },
  },
} as const

/** 输出 canonical 值的 JSON schema。 */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    docxPath: { type: 'string', required: true },
    figures: { type: 'array', required: true, items: { type: 'string' } },
    sections: { type: 'array', required: true, items: SECTION_TALLY_SCHEMA },
    numberingTotal: { type: 'number', required: true },
    upstreamNumberingSeen: { type: 'number', required: true },
    templateStyle: { ...TEMPLATE_STYLE_SCHEMA, required: true },
    templateFingerprint: { type: 'string', required: true },
    warnings: { type: 'array', required: true, items: { type: 'string' } },
    verification: { ...VERIFY_RESULT_SCHEMA, required: true },
  },
} as const

/** 受控草案参数。JSON 类型在 SPEC_DRAFT_SCHEMA；体例由 validateSpecDraft 补足。 */
const DRAFT_DESCRIPTION = '申请文件受控草案。结构以 schema 为准：claims、abstract、figureFiles 和五个 sections 部分都是 JSON 数组，不要写成带 item 键的对象。权项不带项号。附图说明只写图名与描述文字，不写「图N为」和句末标点。无附图时 figureFiles 与 drawingDescriptions 传空数组，且不要给 abstractFigure。表格只出现在 embodiment。'

/**
 * 把成文结果渲染为模型可读文本。
 * @param value - 成文结果。
 * @returns 多行路径 + 体例实测 + 分节承载量。
 */
export function renderBuildResult(value: FilingBuildResult): string {
  const style = value.templateStyle
  const lines = [
    `成品：${value.docxPath}`,
    ...renderVerification(value.verification),
    ...value.warnings.map(warning => `提示：${warning}`),
    `体例（模板反解）：${style.eastAsia} / ${style.ascii} ${style.sizePt}pt 行距 ${style.lineSpacing} 首行缩进 ${style.firstLineIndent}pt`,
    `分节：${value.sections.map(tally => `${tally.key} ${tally.paragraphs} 段/${tally.figures} 图`).join(' · ')}`,
    `段落编号：${value.numberingTotal} 条（源件已带编号 ${value.upstreamNumberingSeen} 条）`,
    `附图：${value.figures.length} 张`,
    `模板指纹：sha256 ${value.templateFingerprint.slice(0, 16)}…`,
  ]
  return lines.join('\n')
}

/**
 * 把成文后自动验收的结论渲染为模型可读行。
 *
 * 未通过时写明成品已在盘上：调用方既要知道该修正哪几条断言，也要知道盘上已有一份
 * 待替换的成品，不必把它当成成文失败。
 * @param verification - 成文后立刻跑出的验收结论。
 * @returns 一行结论，或结论加逐条未通过断言。
 */
function renderVerification(verification: FilingVerifyResult): string[] {
  const { info } = verification
  if (verification.passed) {
    return [`验收：✅ 断言全部通过（分节 ${info.sections} · 权项 ${info.claims} · 附图 ${info.figures}）`]
  }
  return [
    `验收：❌ ${verification.errors.length} 项未通过——成品已写出，修正草案后重新成文：`,
    ...verification.errors.map(error => `  - ${error}`),
  ]
}

/** 工具工厂依赖：与成文引擎的调用参数同形。 */
export type BuildPatentFilingToolOptions = BuildEngineOptions

/**
 * 构造 `build_patent_filing` 工具。
 * @param options - 工具依赖与引擎覆盖。
 * @returns 可注册的工具定义。
 */
export function createBuildPatentFilingTool(options: BuildPatentFilingToolOptions): ToolDefinition {
  return defineTool({
    name: 'build_patent_filing',
    description: DESCRIPTION,
    parameters: {
      draft: { ...SPEC_DRAFT_SCHEMA, required: true, description: DRAFT_DESCRIPTION },
      outputName: {
        type: 'string',
        required: true,
        description: '输出文件名主干（不含扩展名），如「②件_权利要求书与说明书」；不得含路径分隔符、`..` 或首尾空白',
      },
      caseId: {
        type: 'string',
        description: '案号。与插件配置 workbenchCaseRoot 一起选定案卷目录。未传 outputDir 时，成品写在该案卷目录的 04-撰写/。',
      },
      outputDir: {
        type: 'string',
        description: '可选显式输出目录（按工作目录解析；真实位置落在工作目录之外的路径会被拒绝）',
      },
      captionInImage: {
        type: 'array',
        items: { type: 'boolean' },
        description: '逐图声明该图已有图号，与 draft.figureFiles 等长；索引为 true 的图跳过图内证据检查。长度不一致会被拒绝。',
      },
    },
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderBuildResult(value) }],
    },
    async execute(args, exec) {
      // 旧 content 参数已从 schema 删除：执行器的参数校验会以防缺 draft 拒绝，到不了这里。
      const content = contentFromDraft(validateSpecDraft(args.draft))
      return buildFiling(
        {
          content,
          outputName: args.outputName,
          ...(args.caseId !== undefined ? { caseId: args.caseId } : {}),
          ...(args.outputDir !== undefined ? { outputDir: args.outputDir } : {}),
          ...(args.captionInImage !== undefined ? { captionInImage: args.captionInImage } : {}),
        },
        options,
        process.cwd(),
        exec.signal,
      )
    },
  })
}
