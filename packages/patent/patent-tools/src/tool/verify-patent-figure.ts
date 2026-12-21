/**
 * `verify_patent_figure` tool: 在既有 SVG 上量测图面事实，报告只在渲染结果上才看得见
 * 的问题。
 *
 * 与输入侧检查（`generate_patent_figure` 的 warnings）互补：输入检查看的是「调用方
 * 声明了什么」，本工具看的是「画出来是什么样」——图面文字（标号、元件名、连线说明）
 * 是否被线条贯穿、文字与图线净距是否够、点划线是否被实线覆盖、相邻零件剖面线是否
 * 可区分、内容是否越出画布。量测在矢量源上进行（见 `figure/render-check`），不依赖
 * 系统栅格化器。
 *
 * 用途：对已交付或由外部工具生成的 SVG 附图做交付前自检，等价于人工「看一眼图」，
 * 但给出可复核的量测值。
 * @module @deepseek-ai/dsh-patent-tools/tool/verify-patent-figure
 */

import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterSchemaSpec, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import type {
  ApprovalReceiptVerifier,
  DrawingArtifact,
  FigureAcceptanceFile,
  FigureChecks,
  FigureContentIdentity,
  FigureContentKind,
  FigureReviewCriteria,
  FigureSourceKind,
  PatentType,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import {
  artifactRef,
  canonicalJson,
  FigureAcceptanceError,
  FigureAcceptanceRecordError,
  FigureCapabilityError,
  FigureArtifactError,
  figureAcceptanceRef,
  parseDrawingArtifactJson,
  parseFigureAcceptanceJson,
  readDrawingArtifactVersion,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import { ArtifactError, bindArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { ScopedArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'
import { FINDING_FIELDS, findingListSchema } from './internal/analysis-schemas.ts'
import { resolveAcceptancePath } from './internal/acceptance-path.ts'
import { buildFigureAcceptanceFile, buildFigureFormChecks, writeFigureAcceptanceFile } from '../figure/acceptance.ts'
import type { FigureFormCheckReports } from '../figure/acceptance.ts'
import { collectCaseReviewFigures } from '../figure/case-facts.ts'
import { evaluateCaseReview, splitClaimTexts } from '../figure/case-checks.ts'
import type { CaseCheckComputation } from '../figure/case-checks.ts'
import {
  LegacyArtifactError,
  parseLegacyArtifactJson,
} from '../figure/artifact.ts'
import { checkFigureDelivery } from '../figure/delivery-review.ts'
import { checkFigureHierarchy } from '../figure/hierarchy-check.ts'
import type { FigureHierarchyEdge } from '../figure/hierarchy-check.ts'
import { TARGET_OFFICES } from '../figure/office-profile.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import { buildPdirFigureChecks } from '../figure/pdir-checks.ts'
import { readManagedFigureSource } from '../figure/scope-source.ts'
import { checkFigureRendering } from '../figure/render-check.ts'
import { FIGURE_FINDING_CODES } from '../figure/render-finding.ts'
import type { FigureFinding } from '../figure/render-finding.ts'
import type { RenderCheckReport } from '../figure/render-check.ts'
import { SvgAnnotateError } from '../figure/svg-annotate.ts'
import { artifactStore, resolveCaseDir } from './internal/workflow-helpers.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { SVG_PATH_PARAM, SVG_PATH_RESULT_FIELDS, readSvgInput } from './internal/svg-input.ts'

/** 依赖注入。cwd 为路径基准，默认 process.cwd()。 */
export type VerifyPatentFigureDeps = {
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /** `workbenchCaseRoot`；与 `case_id` 一起定位案卷的 `artifacts/`。 */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /**
   * 部署内控的字高下限（毫米，Config.figureMinFontMm）；模型未传 `min_font_mm` 时按它判定。
   * 缺省不判该判据。
   */
  minFontMm?: number
  /** 引线非部件端到标号文字框边的源图净距（毫米，Config.figureLeaderLabelGapMm）；设置后超出容差报 label-gap，结果始终给出 labelGaps。 */
  labelGapMm?: number
  /** 上述标号净距的容差（毫米，Config.figureLeaderLabelGapToleranceMm）；缺省 0.2。 */
  labelGapToleranceMm?: number
  /** 验收文件 `generatedBy.version`；缺省为写出契约版本 `1`。 */
  toolVersion?: string
  /**
   * 审批校验能力；v2 验收写盘时用它校验 artifact 的 `semanticConfirmation`。
   * 缺省时证据检查保持 `not_assessed`，正式门禁据此拒绝。
   */
  approvals?: () => ApprovalReceiptVerifier | undefined
  /** Resolve one fresh call-scoped managed operation; omitted or undefined keeps legacy behavior. */
  resolveManagedScope?: (exec: ToolRunContext, args: VerifyPatentFigureInput) => Promise<CaseToolScope | undefined>
  /** Approval verifier bound to the managed artifact port; legacy approvals are not reused. */
  approvalsForScope?: (scope: CaseToolScope) => ApprovalReceiptVerifier | undefined
}

/** 输入：待复核的 SVG 路径，以及图面量测与交付复核的口径。 */
export type VerifyPatentFigureInput = {
  /** SVG 图片路径（工作区相对或绝对路径）。 */
  svg_path: string
  /** 文字与图线净距（毫米）；缺省 1.5，`0` 关闭该判据。 */
  text_clearance_mm?: number
  /**
   * 字高下限（毫米），本部署的内控口径：法条只要求「缩小到三分之二仍能清晰地分辨」，
   * 下限由部署给出。缺省不判该判据；某处文字字高低于它即报出。
   */
  min_font_mm?: number
  /** 出图时声明的图内构造层级（父标记 → 直接子标记）；给出时才判「图内层级 ↔ 权项」。 */
  hierarchy?: FigureHierarchyEdge[]
  /** 权利要求书正文；与 `hierarchy` 同时给出时才判构造层级一致性。 */
  claims?: string
  /** 交付前复核：加查图面词语、位图/照片、整幅框线与横向方向。 */
  delivery_review?: boolean
  /** 交付复核的目标法域；缺省按中国口径。 */
  target_office?: TargetOffice
  /** 交付复核的申请类型：实用新型的照片发现升为阻断级。 */
  patent_type?: PatentType
  /**
   * 单图内容、来源与用途标识；`source=photo` 表示已确认照片，`source=line-art`
   * 表示已确认线稿。缺省时 `<image>` 只报位图容器未评估，不等同照片。
   */
  figure_content?: {
    content: FigureContentKind
    source: FigureSourceKind
    purpose: string
    photoExceptionConfirmed?: boolean
  }
  /**
   * 可选的验收文件副本路径；与 `artifact_ref`、`case_id` 同时给出时才额外写盘。
   * 验收记录总会写入案卷的内容寻址存储并返回 `figure_acceptance@<64 位摘要>`。
   */
  acceptance_out?: string
  /** 已写入内容寻址存储的 `drawing_artifact@<64 位摘要>`；验收写盘时必填。 */
  artifact_ref?: string
  /** 案件 id，用于定位 `<caseDir>/artifacts/`；验收写盘时必填。 */
  case_id?: string
  /**
   * 上一版案件级验收文件的 `figure_acceptance@<64 位摘要>`；给出时把本次图记录合并进该文件：
   * 同图号写新版本，新图号追加，保留其它图记录，返回新的 `figure_acceptance@` 引用。
   */
  parent_acceptance_ref?: string
}

/** 验收文件写出回执。 */
export type FigureAcceptanceReceipt = {
  /** 内容寻址存储中的 `figure_acceptance@<64 位摘要>`；正式成文使用它。 */
  ref: string
  /** 工作区相对或绝对输出路径；只写存储时省略。 */
  path?: string
  /** 验收文件的完整 `recordDigest`。 */
  recordDigest: string
  /** 验收记录指向的完整 artifact 引用。 */
  artifactRef: string
}

/** 输出：量测值 + 发现问题（与 `figure/render-check` 的报告同形）。 */
export type VerifyPatentFigureOutput = {
  /** 复核的图片路径（工作区相对）。 */
  path: string
  /** 绝对路径（被复核文件可能不在工作区内）。 */
  absolutePath: string
  /** 画布宽（毫米）；根元素未声明时为缺省。 */
  widthMm?: number
  /** 画布高（毫米）；根元素未声明时为缺省。 */
  heightMm?: number
  /** 文字元素数。 */
  textCount: number
  /** 最小字高（毫米）；无文字时缺省。 */
  minFontMm?: number
  /** 线宽分布（毫米 → 元素数）。 */
  strokeWidthMm: { widthMm: number; count: number }[]
  /** 线段取向分布（0–180°，按线段数降序）。 */
  orientationDeg: { orientationDeg: number; count: number }[]
  /** 每条可关联引线的源图标号净距（毫米）；没有可配对标注时缺省。 */
  labelGaps?: { text: string; gapMm: number }[]
  /** 发现的问题（无问题为空数组）。 */
  findings: FigureFinding[]
  /** 写出验收文件时的回执；未写时不出现。 */
  acceptance?: FigureAcceptanceReceipt
}

const DESCRIPTION = [
  '复核已生成的 SVG 说明书附图：量测线宽、线段取向、文字元素，并报告只在渲染结果上才看得见的问题——图面文字（标号、元件名、连线说明）被线条贯穿、文字与图线净距不足、中心线（点划线）被同位置的实线覆盖、两个图元叠压（闭合轮廓包围盒部分相交）、相邻零件剖面线难以区分（方向与间距都分不清）、内容越出画布。',
  '',
  '量测在矢量源上进行（线段位置、线宽与字号即渲染输入），不需要栅格化器：根元素的画布尺寸、viewBox 与 preserveAspectRatio 先解析成用户单位到毫米的映射，元素按嵌套逐层继承变换（translate/scale/rotate/matrix）与线宽、描边、字号（含自 `<g>` 继承的 text-anchor 与行内 style），故落版页、拼版页与 px 级用户单位的导出文件同一口径量测；曲线命令按 0.05 毫米弦高折线化后参与量测。不在量测范围内的结构（CSS 类样式、`<use>`/`<image>`、嵌套 `<svg>` 内层视口、marker 端头、`<tspan>` 位移、dominant-baseline、百分比长度、无法解析的变换/路径/viewBox）各出一条「未量测」发现：没有它时才等于逐类量测过。',
  '',
  '文字与图线净距判据（text_clearance_mm，默认 1.5 毫米）来自实测：剖切面上密布剖面线时，标号或零件名贴住剖面线带、轴线便读不出。判据把文字外框外扩该净距后与图元线段求交——绘图侧标注为引线（data-dsh-role="leader"）的线段、以及落在更晚绘制的不透明白填充之下的线段不参与（前者本来就止于文字外框，后者图面上看不见）。电路图、曲线图这类「文字贴着符号放」的图型按本判据会大量播报，复核它们时传 text_clearance_mm: 0 关闭。',
  '',
  '引线标号净距（label-gap）量测引线非部件端到标号文字框边的源图距离，按标注取最小值，结果始终列在 labelGaps（毫米）；部署配置了 Config.figureLeaderLabelGapMm 时，超出 ±figureLeaderLabelGapToleranceMm 容差才报 label-gap。它与 text_clearance_mm 不同：后者看文字周边有没有图线，前者看引线是否按统一净距止于标号。',
  '',
  '叠压判据（图元×图元）取闭合轮廓的包围盒：相交区两轴都超过 0.2 毫米且任一方的包围盒不严格包含另一方才算叠压——只擦边接触（共边）与有意嵌套（型腔内画零件、模块内画子模块）不报；绘图侧标注同一材料分组（data-dsh-hatch-group 同号）的轮廓是同一零件的几段，不互相判叠压。',
  '',
  '引线交叉判据只判带 data-dsh-role="leader" 的线段：两条引线真正穿过或共线重叠即报 leader-crossing；端点相接与 T 形相接不算。少于两条引线不报。客户来图未标该角色时不在自动判定范围，引线交叉须人工复核。',
  '',
  '引线角度判据同样只判带 data-dsh-role="leader" 的线段：指向段与水平或垂直轴的夹角小于 15°，或与 3 毫米内另一条图线的方向差小于 3° 时报 leader-angle。两条都来自 GB/T 4457.2-2003 关于指引线不得与相邻图线平行、与相应图线夹角大于 15° 的要求，只作提示级，留人工复核余地。',
  '',
  '引线与剖面线判据按剖面线识别（零件内取向达到 3 条以上的那族平行线，与相邻零件剖面线判据同一口径）检查两类情形：引线穿过剖面线，或与 3 毫米内的剖面线近平行（方向差小于 3°）时报 leader-over-hatch。依据是《专利审查指南》第一部分第一章 4.3「剖面图中的剖面线不得妨碍附图标记线和主线条的清楚识别」与 GB/T 4458.2-2003 §4.4，只作提示级；剖视图生成侧已在引线走廊内剔除剖面线，本条兜住外部 SVG 与未避让的旧产物；剖面线对非引线主线条的妨碍不在自动判定范围，由交付前人工复核承担。',
  '',
  '构造层级判据只在同时给出 hierarchy（出图时声明的父标记 → 直接子标记）与 claims（权利要求书正文）时生效：权利要求写出的归属（如「恒电位控制单元31的输入端311」）必须与声明的层级一致，否则报出矛盾。两端标记都必须是声明过的节点，权利要求序号与图号因此不参与。',
  '',
  '与 generate_patent_figure 的返回值配合使用：生成后按本工具复核，把 findings 当作必须处理的图面缺陷。',
  '',
  'delivery_review=true 时加查交付前四项：图面词语（非必需注释、非中文、标号带括号）、`<image>` 位图/照片、覆盖整幅图纸的边框、横向摆放。四项只看 SVG 文本，不判图面内容是否清楚。',
  '',
  '交付复核的约束力取决于 target_office、patent_type 与 figure_content：图面 `<image>` 只证明位图容器，未声明 figure_content 时报未评估的 figure-raster-container（不等同照片）；figure_content.source=photo 时，照片在实用新型下是阻断级（附图应表示形状、构造），发明下只提示，photoExceptionConfirmed=true 时按经确认的例外放行；source=line-art 确认线稿。横向提示按目标法域给出法定依据，非中国法域只提示。findings 里 advisory=true 的条目是提示级，not_assessed=true 的条目是未评估，其余为阻断级。',
  '',
  'analyze_patent_figure 的结果不是 SVG，不能代替本工具。',
  '',
  '写验收时，还会按权项正文或沿用的权项绑定与案件全部图 artifact 计算案级三项检查（跨图一致性、权项标号引用、权项关系覆盖），写入案件汇总的 case.checks 并在给出 claims 时持久化权项绑定，供成文门禁复核；缺少 PDIR 图面事实的图不会被当作没有标号，按图号记为未评估。',
].join('\n')

/** 工具入参：图面量测的旋钮与交付复核的法域口径。 */
const PARAMETERS = {
  svg_path: SVG_PATH_PARAM,
  text_clearance_mm: {
    type: 'number',
    description: '文字与图线净距（毫米），默认 1.5，0 表示不判该判据；文字外框外扩这么多后与图元线段相交即报',
  },
  min_font_mm: {
    type: 'number',
    description: '字高下限（毫米），本部署的内控口径（法条只要求缩小到三分之二仍能分辨）：给出时，字高低于它的文字逐处报出；不给则不判',
  },
  hierarchy: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: { parent: { type: 'string', required: true }, child: { type: 'string', required: true } },
    },
    description: '出图时声明的图内构造层级（父标记 → 直接子标记），与 claims 同时给出时判「图内层级 ↔ 权项构造层级」是否一致',
  },
  claims: {
    type: 'string',
    description: '权利要求书正文：与 hierarchy 同时给出时核对其中的归属表述（如「控制单元31的输入端311」）与声明的图内层级是否一致；验收写盘时还按它推导标号与关系绑定，计算案级三项检查并持久化',
  },
  delivery_review: {
    type: 'boolean',
    description: '交付前复核（默认 false）：加查图面词语、位图/照片、整幅框线与横向方向',
  },
  target_office: {
    type: 'string',
    enum: [...TARGET_OFFICES],
    description: '交付复核的目标法域（默认 cnipa）：横向提示按该法域的法定依据给出，非中国法域降为提示级',
  },
  patent_type: {
    type: 'string',
    enum: ['invention', 'utility_model'] as const,
    description: '交付复核的申请类型（默认 invention）：实用新型下照片发现为阻断级（附图应表示形状、构造），发明下为提示级。给出 artifact_ref 时必须与 artifact 的 PDIR 申请类型一致',
  },
  figure_content: {
    type: 'object',
    additionalProperties: false,
    properties: {
      content: {
        type: 'string',
        required: true,
        enum: ['structure', 'circuit', 'effect', 'process', 'schematic', 'appearance', 'unknown'] as const,
        description: '单图内容类别',
      },
      source: {
        type: 'string',
        required: true,
        enum: ['cad-model', 'vector', 'line-art', 'raster-container', 'photo', 'unknown'] as const,
        description: '图面来源；raster-container 只表示位图容器，不等同照片',
      },
      purpose: { type: 'string', required: true, description: '表达目的或附图说明文字' },
      photoExceptionConfirmed: { type: 'boolean', description: '照片例外已经人工确认时为 true' },
    },
    description: '单图内容、来源与用途标识：photo 表示已确认照片，line-art 表示已确认线稿；缺省时图面位图容器只报未评估',
  },
  acceptance_out: {
    type: 'string',
    description: '可选的验收文件副本路径（通常为案卷输出目录的 figure-acceptance.json）：与 artifact_ref、case_id 同时给出时额外写盘；验收记录总会写入案卷的内容寻址存储并返回 figure_acceptance@ 引用',
  },
  artifact_ref: {
    type: 'string',
    description: '已写入内容寻址存储的 drawing_artifact@<64 位摘要>；验收写盘时必填，工具会重算 artifactRef 与 SVG 哈希',
  },
  case_id: {
    type: 'string',
    description: '案件 id，用于定位 <caseDir>/artifacts/；验收写盘时必填',
  },
  parent_acceptance_ref: {
    type: 'string',
    description: '上一版案件级验收文件引用 figure_acceptance@<64 位摘要>；给出时合并本次图记录（同图号替换、新图号追加、其它图保留）并返回新的 figure_acceptance@',
  },
} satisfies ParameterSchemaSpec

/**
 * Build the `verify_patent_figure` tool.
 * @param deps - optional cwd.
 * @returns a registry-ready tool definition.
 */
export function createVerifyPatentFigureTool(deps: VerifyPatentFigureDeps = {}): ToolDefinition {
  return defineTool({
    name: 'verify_patent_figure',
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...SVG_PATH_RESULT_FIELDS,
          widthMm: { type: 'number' },
          heightMm: { type: 'number' },
          textCount: { type: 'integer', required: true },
          minFontMm: { type: 'number' },
          strokeWidthMm: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { widthMm: { type: 'number', required: true }, count: { type: 'integer', required: true } },
            },
          },
          orientationDeg: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { orientationDeg: { type: 'number', required: true }, count: { type: 'integer', required: true } },
            },
          },
          findings: findingListSchema({
            ...FINDING_FIELDS,
            check: { type: 'string', required: true, enum: [...FIGURE_FINDING_CODES] },
          }),
          labelGaps: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                text: { type: 'string', required: true },
                gapMm: { type: 'number', required: true },
              },
            },
          },
          acceptance: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ref: { type: 'string', required: true },
              path: { type: 'string' },
              recordDigest: { type: 'string', required: true },
              artifactRef: { type: 'string', required: true },
            },
          },
        },
      },
      render: (_args, value) => {
        const canvas = value.widthMm === undefined || value.heightMm === undefined
          ? '根元素未声明画布尺寸'
          : `${String(value.widthMm)}×${String(value.heightMm)} 毫米`
        const lines = [
          `附图渲染复核：${value.path}`,
          `绝对路径：${value.absolutePath}`,
          '',
          '## 量测',
          `- 画布 ${canvas}`,
          `- 文字元素 ${String(value.textCount)} 个${value.minFontMm === undefined ? '' : `（最小字高 ${String(value.minFontMm)} 毫米）`}`,
          `- 线宽分布：${value.strokeWidthMm.map(entry => `${String(entry.widthMm)}mm×${String(entry.count)}`).join('、') || '无'}`,
          `- 线段取向（按线段数）：${value.orientationDeg.slice(0, 8).map(entry => `${String(entry.orientationDeg)}°×${String(entry.count)}`).join('、') || '无'}`,
          ...(value.labelGaps === undefined
            ? []
            : [`- 标号净距（${String(value.labelGaps.length)} 条，最多列 12 条）：${value.labelGaps.slice(0, 12).map(entry => `${entry.text}→${entry.gapMm.toFixed(2)}mm`).join('、')}`]),
          '',
          ...(value.findings.length === 0
            ? ['## 发现的问题', '- 未发现问题']
            : ['## 发现的问题', ...value.findings.map(finding => `- [${finding.check}] ${finding.message}${finding.advisory === true ? '（提示级：报告但不阻断交付）' : ''}${finding.not_assessed === true ? '（未评估：需补证或人工确认）' : ''}`)]),
          ...(value.acceptance === undefined
            ? []
            : [
              '',
              '## 验收文件',
              `- 引用：${value.acceptance.ref}`,
              ...(value.acceptance.path === undefined ? [] : [`- 副本：${value.acceptance.path}`]),
              `- artifact：${value.acceptance.artifactRef}`,
              `- recordDigest：${value.acceptance.recordDigest}`,
              '- 标注与语义检查为未评估：本记录只支撑草稿证据链。',
            ]),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const cwd = await callCwd(deps, exec)
      const managedScope = deps.resolveManagedScope === undefined
        ? undefined
        : await deps.resolveManagedScope(exec, args)
      return verifyFigure(args, { ...deps, cwd }, managedScope)
    },
  })
}

/**
 * 判断源图旁是否有可用的生成侧字号元数据（`figure-input.json`）。
 *
 * 元数据存在时，`textCount=0`（文字已转路径）可从中得到字号；否则字高与标号净距
 * 未量测。读取失败或字段非法按无元数据处理，不抛错。
 * @param svgPath - 被复核 SVG 的绝对路径。
 * @returns 存在有效字号元数据时 true。
 */
async function hasFigureGenerationMetadata(svgPath: string): Promise<boolean> {
  const stem = basename(svgPath).replace(/\.[^.]*$/, '')
  const sidecar = join(dirname(svgPath), `${stem}.figure-input.json`)
  try {
    const parsed: unknown = JSON.parse(await readFile(sidecar, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
    const data = parsed as Record<string, unknown>
    const candidates: unknown[] = []
    const sections = data['sections']
    if (typeof sections === 'object' && sections !== null && !Array.isArray(sections)) {
      candidates.push((sections as Record<string, unknown>)['label_font_size_mm'])
    }
    candidates.push(data['label_font_size_mm'], data['font_size_mm'])
    const generation = data['generation_metrics']
    if (typeof generation === 'object' && generation !== null && !Array.isArray(generation)) {
      candidates.push((generation as Record<string, unknown>)['font_size_mm'])
    }
    return candidates.some(value => typeof value === 'number' && Number.isFinite(value) && value > 0)
  } catch {
    // 元数据缺失或不可读：按未量测处理，不阻断交付。
    return false
  }
}

/**
 * 预读验收写盘使用的 artifact，并确定生效申请类型；声明与 artifact 冲突时拒绝。
 * @param args - 工具入参。
 * @param deps - 路径与案卷解析依赖。
 * @param cwd - 工作目录基准。
 * @returns 预读 artifact 与生效申请类型；未给出 artifact 时两者省略。
 * @throws PatentToolError artifact 不可读或申请类型冲突。
 */
async function resolveAcceptanceTarget(
  artifactRef: string,
  caseId: string,
  args: VerifyPatentFigureInput,
  deps: VerifyPatentFigureDeps,
  cwd: string,
  managedScope?: CaseToolScope,
): Promise<{ readonly artifact: VersionedDrawingArtifact; readonly applicationType?: PatentType }> {
  const storage = acceptanceStorage(caseId, deps, cwd, managedScope)
  const artifact = await readArtifactForAcceptance(storage.artifacts, artifactRef)
  if (storage.kind === 'managed' && artifact.version !== 2) {
    throw new PatentToolError(
      'invalid_tool_input',
      '受管模式只接受 PDIR v2 制品；legacy v1 制品需先迁移后再写验收记录。',
      { tool: 'verify_patent_figure', artifact: artifactRef },
    )
  }
  if (artifact.version !== 2) return { artifact, ...(args.patent_type === undefined ? {} : { applicationType: args.patent_type }) }
  const applicationType = artifact.pdir.document.applicationType
  if (args.patent_type !== undefined && args.patent_type !== applicationType) {
    throw new PatentToolError(
      'invalid_tool_input',
      `申请类型冲突：artifact 的 PDIR 为 ${applicationType}，本次声明 ${args.patent_type}；验收记录不得静默采用较宽松的规则`,
      { tool: 'verify_patent_figure', artifact: artifactRef },
    )
  }
  return { artifact, applicationType }
}

/**
 * 执行一次图面量测，并在给出验收三项参数时写出验收文件。
 * @param args - 工具入参。
 * @param deps - 路径基准、字高下限与验收文件版本。
 * @returns 量测值与可选验收回执。
 */
async function verifyFigure(
  args: VerifyPatentFigureInput,
  deps: VerifyPatentFigureDeps & { readonly cwd: string },
  managedScope?: CaseToolScope,
): Promise<VerifyPatentFigureOutput> {
  const cwd = deps.cwd
  const acceptanceOut = args.acceptance_out
  const artifactRefArg = args.artifact_ref
  const caseId = args.case_id
  const parentAcceptanceRef = args.parent_acceptance_ref
  const approvalsForScope = deps.approvalsForScope
  if (managedScope !== undefined) {
    if (caseId !== String(managedScope.matterId)) {
      throw new PatentToolError(
        'invalid_tool_input',
        `case_id ${String(caseId)} 与当前受管案件 ${String(managedScope.matterId)} 不一致`,
        { tool: 'verify_patent_figure' },
      )
    }
    if (acceptanceOut !== undefined) {
      throw new PatentToolError(
        'invalid_tool_input',
        '受管案件不能通过 acceptance_out 写可读文件；请省略路径，由公共提交后物化。',
        { tool: 'verify_patent_figure' },
      )
    }
  }
  if (acceptanceOut !== undefined || artifactRefArg !== undefined || caseId !== undefined || parentAcceptanceRef !== undefined) {
    if (artifactRefArg === undefined || caseId === undefined) {
      throw new PatentToolError(
        'invalid_tool_input',
        'artifact_ref 与 case_id 必须同时给出；缺一项就无法把验收记录绑定到唯一 artifact。acceptance_out 与 parent_acceptance_ref 只是可选的写盘与合并选项。',
        { tool: 'verify_patent_figure' },
      )
    }
  }
  const clearanceMm = args.text_clearance_mm
  // 模型未给下限时取部署内控值（Config.figureMinFontMm）：本所的字高下限只需配一次。
  const minFontMm = args.min_font_mm ?? deps.minFontMm
  if (minFontMm !== undefined && minFontMm <= 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      `min_font_mm 必须是正数（毫米）：${String(minFontMm)}`,
      { tool: 'verify_patent_figure' },
    )
  }
  if (clearanceMm !== undefined && clearanceMm < 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      `text_clearance_mm 必须是非负数（毫米），0 表示不判该判据：${String(clearanceMm)}`,
      { tool: 'verify_patent_figure' },
    )
  }
  const { absolutePath: absPath, path, svg } = await readSvgInput(args.svg_path, cwd, 'verify_patent_figure')
  let report: RenderCheckReport
  try {
    report = checkFigureRendering(svg, {
      ...(clearanceMm === undefined ? {} : { textClearanceMm: clearanceMm }),
      ...(minFontMm === undefined ? {} : { minFontMm }),
      ...(deps.labelGapMm === undefined ? {} : { labelGapMm: deps.labelGapMm }),
      ...(deps.labelGapToleranceMm === undefined ? {} : { labelGapToleranceMm: deps.labelGapToleranceMm }),
    })
  } catch (error) {
    /* v8 ignore next -- checkFigureRendering only throws SvgAnnotateError; the else arm is invariant drift */
    if (error instanceof SvgAnnotateError) {
      throw new PatentToolError('invalid_tool_input', `SVG 复核被拒：${error.message}`, { tool: 'verify_patent_figure' })
    }
    /* v8 ignore next -- checkFigureRendering 只抛 SvgAnnotateError；其余异常原样上抛 */
    throw error
  }
  // 构造层级判据要两侧同时给出：只有层级没有权利要求正文、或只有正文没有层级，
  // 都判不出「声明与表述是否一致」。
  const hierarchyFindings = args.hierarchy !== undefined && args.claims !== undefined
    ? checkFigureHierarchy(args.hierarchy, args.claims)
    : []
  const acceptanceTarget = artifactRefArg !== undefined && caseId !== undefined
    ? {
      caseId,
      artifactRef: artifactRefArg,
      ...(await resolveAcceptanceTarget(artifactRefArg, caseId, args, deps, cwd, managedScope)),
    }
    : undefined
  const acceptanceArtifact = acceptanceTarget?.artifact
  const recordedApplicationType = acceptanceTarget?.applicationType
  const effectivePatentType = recordedApplicationType ?? args.patent_type
  const artifactContent = acceptanceArtifact?.version === 2
    ? acceptanceArtifact.pdir.figures.find(figure => figure.id === acceptanceArtifact.figureId)?.content
    : undefined
  let requestedContent: FigureContentIdentity | undefined
  if (args.figure_content !== undefined) {
    requestedContent = {
      content: args.figure_content.content,
      source: args.figure_content.source,
      purpose: args.figure_content.purpose,
      ...(args.figure_content.photoExceptionConfirmed === true ? { photoExceptionConfirmed: true } : {}),
    }
  }
  if (requestedContent !== undefined && artifactContent !== undefined
    && (requestedContent.content !== artifactContent.content
      || requestedContent.source !== artifactContent.source
      || requestedContent.purpose !== artifactContent.purpose
      || (requestedContent.photoExceptionConfirmed === true) !== (artifactContent.photoExceptionConfirmed === true))) {
    throw new PatentToolError(
      'invalid_tool_input',
      '图面内容声明与 artifact 已记录的内容/来源/用途冲突；验收复核不得静默覆盖 artifact 的内容证据',
      { tool: 'verify_patent_figure' },
    )
  }
  const figureContent: FigureContentIdentity | undefined = requestedContent ?? artifactContent
  let deliveryCriteria: FigureReviewCriteria['delivery'] | undefined
  let deliveryFindings: ReturnType<typeof checkFigureDelivery> = []
  if (args.delivery_review === true) {
    deliveryCriteria = {
      ...(args.target_office === undefined ? {} : { office: args.target_office }),
      ...(effectivePatentType === undefined ? {} : { patentType: effectivePatentType }),
    }
    deliveryFindings = checkFigureDelivery(svg, {
      ...(args.target_office === undefined ? {} : { office: args.target_office }),
      ...(effectivePatentType === undefined ? {} : { patentType: effectivePatentType }),
      ...(figureContent === undefined ? {} : { figureContent }),
    })
  }
  let acceptance: FigureAcceptanceReceipt | undefined
  if (acceptanceTarget !== undefined) {
    let approvalVerifier: (() => ApprovalReceiptVerifier | undefined) | undefined
    if (managedScope === undefined) approvalVerifier = deps.approvals
    else if (approvalsForScope !== undefined) approvalVerifier = () => approvalsForScope(managedScope)
    acceptance = await writeAcceptanceRecord({
      storage: acceptanceStorage(acceptanceTarget.caseId, deps, cwd, managedScope),
      artifactRef: acceptanceTarget.artifactRef,
      artifact: acceptanceTarget.artifact,
      ...(acceptanceOut === undefined ? {} : { acceptanceOut }),
      ...(parentAcceptanceRef === undefined ? {} : { parentAcceptanceRef }),
      svg,
      report,
      toolVersion: deps.toolVersion ?? '1',
      ...(clearanceMm === undefined ? {} : { clearanceMm }),
      ...(minFontMm === undefined ? {} : { minFontMm }),
      ...(deliveryCriteria === undefined ? {} : { deliveryReview: deliveryCriteria }),
      ...(recordedApplicationType === undefined ? {} : { applicationType: recordedApplicationType }),
      ...(figureContent === undefined ? {} : { content: figureContent }),
      ...(approvalVerifier === undefined ? {} : { approvals: approvalVerifier }),
      ...(args.claims === undefined ? {} : { claims: splitClaimTexts([args.claims]) }),
      formChecks: buildFigureFormChecks(deliveryFindings, args.delivery_review === true),
    })
  }
  const unmeasuredFindings: FigureFinding[] = report.textCount === 0
    && !(await hasFigureGenerationMetadata(absPath))
    ? [{
      check: 'not-measured',
      advisory: true,
      message: '图面没有 <text> 元素（可能已转路径），且无生成侧字号元数据或路径轮廓度量：字高与标号净距未量测；本项为 Q3a shadow 提示，不阻断交付',
    }]
    : []
  return {
    path,
    absolutePath: absPath,
    ...(report.widthMm === undefined ? {} : { widthMm: report.widthMm }),
    ...(report.heightMm === undefined ? {} : { heightMm: report.heightMm }),
    textCount: report.textCount,
    ...(report.minFontMm === undefined ? {} : { minFontMm: report.minFontMm }),
    strokeWidthMm: report.strokeWidthMm.map(entry => ({ ...entry })),
    orientationDeg: report.orientationDeg.map(entry => ({ ...entry })),
    ...(report.labelGaps.length === 0
      ? {}
      : { labelGaps: report.labelGaps.map(entry => ({ text: entry.text, gapMm: entry.gapMm })) }),
    findings: [...report.findings, ...unmeasuredFindings, ...hierarchyFindings, ...deliveryFindings]
      .map(finding => ({
        check: finding.check,
        message: finding.message,
        ...(finding.advisory === true ? { advisory: true } : {}),
        ...('notAssessed' in finding && finding.notAssessed ? { not_assessed: true } : {}),
      })),
    ...(acceptance === undefined ? {} : { acceptance }),
  }
}

/** 验收写盘所需的本次复核结果。 */
type WriteAcceptanceInput = {
  readonly storage: AcceptanceStorage
  readonly artifactRef: string
  /** 可选的验收文件副本；未给出时只写内容寻址存储。 */
  readonly acceptanceOut?: string
  /** 可选的上一版案件级验收文件引用；给出时合并图记录。 */
  readonly parentAcceptanceRef?: string
  readonly svg: string
  readonly report: RenderCheckReport
  readonly toolVersion: string
  /** 本次渲染复核传入的文字净距；legacy 验收记录保存它以便 basic 重算。 */
  readonly clearanceMm?: number
  /** 与渲染复核相同的字高下限；v2 重算必须使用同一判据。 */
  readonly minFontMm?: number
  /** 本次交付复核的法域与申请类型；记录保存以便 basic 重算。 */
  readonly deliveryReview?: FigureReviewCriteria['delivery']
  /** 申请类型；v2 记录取自 artifact 的 PDIR，legacy 记录取调用方声明。 */
  readonly applicationType?: PatentType
  /** 单图内容、来源与用途标识。 */
  readonly content?: FigureContentIdentity
  /** 预先读取并校验的 artifact。 */
  readonly artifact: VersionedDrawingArtifact
  /** 审批校验能力；给出时校验 v2 的语义确认。 */
  readonly approvals?: () => ApprovalReceiptVerifier | undefined
  /** 权项正文；给出时按全案图 artifact 计算三项案级检查并持久化权项绑定。 */
  readonly claims?: readonly string[]
  /** 交付复核与形式合规结论；写盘时总要给出（未启用时是 `not_assessed`）。 */
  readonly formChecks: FigureFormCheckReports
}

type AcceptanceStorage =
  | {
    readonly kind: 'legacy'
    readonly artifacts: ScopedArtifactStore
    readonly cwd: string
    readonly caseDir: string
    readonly allowCasePath: boolean
  }
  | {
    readonly kind: 'managed'
    readonly artifacts: ScopedArtifactStore
    readonly scope: CaseToolScope
    readonly readSource: (source: SourceContentRef) => Promise<string | undefined>
  }

function acceptanceStorage(
  caseId: string,
  deps: VerifyPatentFigureDeps,
  cwd: string,
  managedScope?: CaseToolScope,
): AcceptanceStorage {
  if (managedScope !== undefined) {
    return {
      kind: 'managed',
      artifacts: managedScope.artifacts,
      scope: managedScope,
      readSource: readManagedFigureSource(managedScope),
    }
  }
  const allowCasePath = deps.allowCasePath === true
  const caseDir = resolveCaseDir(caseId, cwd, deps.workRoot, allowCasePath)
  return {
    kind: 'legacy',
    artifacts: bindArtifactStore(artifactStore(cwd, deps.workRoot, allowCasePath), caseDir),
    cwd,
    caseDir,
    allowCasePath,
  }
}

/**
 * 把案卷制品读取失败映射为工具错误。
 * @param error - `getArtifact` 的拒绝值。
 * @param ref - 读取失败的 artifact 引用。
 * @param message - 由 `ArtifactError` 生成的消息。
 */
function throwArtifactReadFailure(error: unknown, ref: string, message: (failure: ArtifactError) => string): never {
  /* v8 ignore next -- getArtifact 只抛 ArtifactError；其余异常是运行时缺陷。 */
  if (!(error instanceof ArtifactError)) throw error
  throw new PatentToolError(
    error.code === 'missing-artifact' ? 'file_not_found' : 'invalid_tool_input',
    message(error),
    { tool: 'verify_patent_figure', artifact: ref },
  )
}

/**
 * 从内容寻址存储读取并校验验收写盘使用的 artifact。
 * @param store - 已绑定案件的制品端口。
 * @param ref - artifact 引用。
 * @returns 已校验的版本化 artifact。
 * @throws PatentToolError 缺失、不可读、不可解析或引用不一致。
 */
async function readArtifactForAcceptance(
  store: ScopedArtifactStore,
  ref: string,
): Promise<VersionedDrawingArtifact> {
  let text: string
  try {
    text = (await store.getArtifact(ref)).text
  } catch (error) {
    throwArtifactReadFailure(error, ref, failure => `验收写盘读取 artifact ${ref} 失败：${failure.message}`)
  }
  const artifact = parseAcceptanceArtifact(text, ref)
  if (artifactRef(artifact) !== ref) {
    throw new PatentToolError(
      'invalid_tool_input',
      `artifact ${ref} 的完整摘要与内容不符；拒绝写出验收记录。`,
      { tool: 'verify_patent_figure', artifact: ref },
    )
  }
  return artifact
}

/**
 * 读取并校验 v1/v2 artifact，然后写出由同一组判据重算的验收文件。
 * @param input - 案件、artifact 引用、SVG 与复核结果。
 * @returns 验收文件回执。
 * @throws PatentToolError artifact 缺失、摘要不符、SVG 与 artifact 链不一致，或版本未发布。
 */
async function writeAcceptanceRecord(input: WriteAcceptanceInput): Promise<FigureAcceptanceReceipt> {
  const storage = input.storage
  const store = storage.artifacts
  const caseDir = storage.kind === 'legacy' ? storage.caseDir : ''
  const artifact = input.artifact
  const svgSha256 = sha256Hex(input.svg)
  if (
    artifact.chain.checkedSvgSha256 !== svgSha256
    && artifact.chain.deliveredSvgSha256 !== svgSha256
  ) {
    throw new PatentToolError(
      'invalid_tool_input',
      `被复核的 SVG 哈希 ${svgSha256} 与 artifact 记录的 checked/delivered SVG 都不一致；验收记录必须绑定同一份字节。`,
      { tool: 'verify_patent_figure', artifact: input.artifactRef },
    )
  }
  const reviewCriteria: FigureReviewCriteria = {
    render: {
      ...(artifact.version === 1 && input.clearanceMm !== undefined
        ? { textClearanceMm: input.clearanceMm }
        : {}),
      ...(input.minFontMm === undefined ? {} : { minFontMm: input.minFontMm }),
    },
    ...(input.deliveryReview === undefined ? {} : { delivery: input.deliveryReview }),
  }
  const parent = input.parentAcceptanceRef === undefined
    ? undefined
    : await readParentAcceptance(store, input.parentAcceptanceRef)
  const claims = input.claims
  const claimTextPresent = claims !== undefined && claims.some(text => text.trim() !== '')
  const inheritedBindings = parent?.case.claimBindings ?? []
  const artifacts = await readCaseArtifactsForChecks({
    store,
    artifact,
    artifactRef: input.artifactRef,
    ...(parent === undefined ? {} : { parent }),
  })
  const collected = await collectCaseReviewFigures(caseDir, artifacts)
  const computed = claims !== undefined && claimTextPresent
    ? evaluateCaseReview({ claims, figures: collected.figures })
    : evaluateCaseReview({ bindings: inheritedBindings, figures: collected.figures })
  const caseExtras: {
    readonly caseChecks: CaseCheckComputation['checks']
    readonly claimBindings: CaseCheckComputation['bindings']
  } = { caseChecks: computed.checks, claimBindings: computed.bindings }
  let file: FigureAcceptanceFile
  const applicationType = artifact.version === 2
    ? artifact.pdir.document.applicationType
    : input.applicationType
  const artifactFigure = artifact.version === 2
    ? artifact.pdir.figures.find(figure => figure.id === artifact.figureId)
    : undefined
  const content = input.content ?? artifactFigure?.content
  const acceptanceBase = {
    generatedBy: { tool: 'verify_patent_figure' as const, version: input.toolVersion },
    formChecks: input.formChecks,
    reviewCriteria,
    ...(applicationType === undefined ? {} : { applicationType }),
    ...(content === undefined ? {} : { content }),
    ...caseExtras,
    ...(parent === undefined ? {} : { parent }),
  }
  try {
    if (artifact.version === 1) {
      file = buildFigureAcceptanceFile({
        ...acceptanceBase,
        artifact,
        renderReport: input.report,
      })
    } else {
      file = buildFigureAcceptanceFile({
        ...acceptanceBase,
        artifact,
        checks: await buildAcceptancePdirChecks(
          caseDir,
          artifact,
          input,
          storage.kind === 'managed' ? storage.readSource : undefined,
        ),
      })
    }
  } catch (error) {
    /* v8 ignore next 2 -- buildFigureAcceptanceFile 只抛 FigureAcceptanceRecordError；其余异常是运行时缺陷。 */
    if (!(error instanceof FigureAcceptanceRecordError)) throw error
    throw new PatentToolError(
      'invalid_tool_input',
      `验收记录无法合并到上一版：${error.message}`,
      { tool: 'verify_patent_figure', artifact: input.artifactRef },
    )
  }
  const ref = figureAcceptanceRef(file)
  let stored
  try {
    stored = await store.putContentAddressed('figure_acceptance', canonicalJson(file))
  } catch (error) {
    /* v8 ignore next 5 -- 制品存储只以 Error 拒绝；失败统一归入 tool_execution_failed */
    throw new PatentToolError(
      'tool_execution_failed',
      /* v8 ignore next -- 制品存储只以 Error 拒绝。 */
      `验收记录写入内容寻址存储失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'verify_patent_figure', artifact: input.artifactRef },
    )
  }
  /* v8 ignore next -- figureAcceptanceRef 与内容寻址存储使用同一 canonical JSON 摘要。 */
  if (stored.ref !== ref) {
    throw new PatentToolError(
      'tool_execution_failed',
      `验收记录引用不一致：${ref} / ${stored.ref}`,
      { tool: 'verify_patent_figure', artifact: input.artifactRef },
    )
  }
  let target: string | undefined
  if (input.acceptanceOut !== undefined) {
    /* v8 ignore next 6 -- verifyFigure rejects managed acceptance_out before this writer runs. */
    if (storage.kind !== 'legacy') {
      throw new PatentToolError('invalid_tool_input', '受管案件不能写出验收文件副本；请由公共提交后物化。', {
        tool: 'verify_patent_figure',
        artifact: input.artifactRef,
      })
    }
    target = resolveAcceptancePath(
      input.acceptanceOut,
      storage.cwd,
      storage.caseDir,
      'verify_patent_figure',
    )
    await writeFigureAcceptanceFile(target, file)
  }
  if (storage.kind === 'managed') {
    await storage.scope.registerCandidate({
      inputRefs: [
        input.artifactRef,
        ...(input.parentAcceptanceRef === undefined ? [] : [input.parentAcceptanceRef]),
        'figure:acceptance',
      ],
    })
  }
  return {
    ref,
    ...(target === undefined ? {} : { path: target }),
    recordDigest: file.recordDigest,
    artifactRef: input.artifactRef,
  }
}

/**
 * 读取案件全部图的 artifact，用于计算案级检查。
 *
 * 当前 artifact 直接复用；上一版文件中其它图的记录按 `artifactRef` 从内容寻址存储
 * 重读并核对完整摘要。任何一张不可读或摘要不符即拒绝，不用残缺集合算案级结论。
 * @param input - 制品存储、案卷目录、当前 artifact、当前引用与可选上一版验收文件。
 * @returns 案件全部图的 artifact，按图号排序。
 * @throws PatentToolError 其它图 artifact 缺失、不可解析或摘要不符。
 */
async function readCaseArtifactsForChecks(input: {
  readonly store: ScopedArtifactStore
  readonly artifact: VersionedDrawingArtifact
  readonly artifactRef: string
  readonly parent?: FigureAcceptanceFile
}): Promise<VersionedDrawingArtifact[]> {
  const entries = new Map<number, string>()
  if (input.parent !== undefined) {
    for (const entry of input.parent.case.figures) {
      const record = input.parent.figures.find(candidate => candidate.recordDigest === entry.recordDigest)
      if (record === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          `上一版验收文件缺少图 ${String(entry.figureNumber)} 的记录（recordDigest ${entry.recordDigest}），无法计算案级检查。`,
          { tool: 'verify_patent_figure', artifact: entry.recordDigest },
        )
      }
      entries.set(entry.figureNumber, record.artifactRef)
    }
  }
  entries.set(input.artifact.figureNumber, input.artifactRef)
  const artifacts: VersionedDrawingArtifact[] = []
  for (const [figureNumber, ref] of [...entries.entries()].sort((left, right) => left[0] - right[0])) {
    if (figureNumber === input.artifact.figureNumber && ref === input.artifactRef) {
      artifacts.push(input.artifact)
      continue
    }
    let text: string
    try {
      text = (await input.store.getArtifact(ref)).text
    } catch (error) {
      throwArtifactReadFailure(error, ref, failure =>
        `案级检查读取图 ${String(figureNumber)} 的 artifact ${ref} 失败：${failure.message}`)
    }
    const parsed = parseAcceptanceArtifact(text, ref)
    /* v8 ignore next 5 -- parseAcceptanceArtifact 校验摘要；分支是运行时缺陷或存储损坏。 */
    if (artifactRef(parsed) !== ref) {
      throw new PatentToolError(
        'invalid_tool_input',
        `图 ${String(figureNumber)} 的 artifact ${ref} 完整摘要与引用不符；无法计算案级检查。`,
        { tool: 'verify_patent_figure', artifact: ref },
      )
    }
    artifacts.push(parsed)
  }
  return artifacts
}

/**
 * 读取并校验上一版案件级验收文件，供本次图记录合并。
 * @param store - 已绑定案件的制品端口。
 * @param ref - `figure_acceptance@<64 位摘要>`。
 * @returns 已校验的上一版验收文件。
 * @throws PatentToolError 读取失败或文件不可用于合并。
 */
async function readParentAcceptance(
  store: ScopedArtifactStore,
  ref: string,
): Promise<FigureAcceptanceFile> {
  let text: string
  try {
    text = (await store.getArtifact(ref)).text
  } catch (error) {
    throwArtifactReadFailure(error, ref, failure =>
      `验收写盘读取上一版验收文件 ${ref} 失败：${failure.message}`)
  }
  try {
    return parseFigureAcceptanceJson(text)
  } catch (error) {
    /* v8 ignore next 2 -- parseFigureAcceptanceJson 只抛验收记录错误；其余异常是运行时缺陷。 */
    if (!(error instanceof FigureAcceptanceRecordError) && !(error instanceof FigureAcceptanceError)) throw error
    throw new PatentToolError(
      'invalid_tool_input',
      `上一版验收文件 ${ref} 不可用于合并：${error.message}`,
      { tool: 'verify_patent_figure', artifact: ref },
    )
  }
}

/**
 * 按版本解析验收写盘读取到的 artifact。
 * @param text - artifact 正文。
 * @param ref - 面向消息的 artifact 引用。
 * @returns 已校验的版本化 artifact。
 * @throws PatentToolError JSON、形状或版本不可用。
 */
function parseAcceptanceArtifact(text: string, ref: string): VersionedDrawingArtifact {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PatentToolError('invalid_tool_input', `artifact ${ref} 不是合法 JSON`, {
      tool: 'verify_patent_figure',
      artifact: ref,
    })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PatentToolError('invalid_tool_input', `artifact ${ref} 必须是 JSON 对象`, {
      tool: 'verify_patent_figure',
      artifact: ref,
    })
  }
  try {
    const version = readDrawingArtifactVersion(parsed)
    return version === 2 ? parseDrawingArtifactJson(text) : parseLegacyArtifactJson(text)
  } catch (error) {
    /* v8 ignore next 8 -- 两个解析器只抛各自的 artifact 错误；else 分支是运行时缺陷。 */
    if (error instanceof FigureArtifactError || error instanceof LegacyArtifactError) {
      throw new PatentToolError(
        'invalid_tool_input',
        `artifact ${ref} 不可用于验收：${error.message}`,
        { tool: 'verify_patent_figure', artifact: ref },
      )
    }
    /* v8 ignore next -- 两个解析器只抛各自的 artifact 错误；其余异常是运行时缺陷。 */
    throw error
  }
}

/**
 * 为 v2 artifact 重算五项检查；渲染判据与本次量测保持一致。
 * @param caseDir - 案件根目录。
 * @param artifact - v2 artifact。
 * @param input - 验收写盘输入。
 * @returns 五项检查。
 * @throws PatentToolError 来源、PDIR-G 或摘要不成立。
 */
async function buildAcceptancePdirChecks(
  caseDir: string,
  artifact: DrawingArtifact,
  input: WriteAcceptanceInput,
  readSource?: (source: SourceContentRef) => Promise<string | undefined>,
): Promise<FigureChecks> {
  const approvals = input.approvals?.()
  try {
    return await buildPdirFigureChecks({
      caseDir,
      artifact,
      svgText: input.svg,
      ...(readSource === undefined ? {} : { readSource: (_ref, source) => readSource(source) }),
      ...(approvals === undefined ? {} : { approvals }),
      // v2 验收的渲染判据必须与成文复核同源：两者都按 artifact 的规范图型取净距，
      // 不接受本次调用的 text_clearance_mm——该值没有随 artifact 持久化，复核方
      // 无法复现，写盘侧单独换判据只会让同一份字节得到两份结论。
      renderOptions: {
        ...(input.minFontMm === undefined ? {} : { minFontMm: input.minFontMm }),
      },
    })
  } catch (error) {
    /* v8 ignore next 7 -- buildPdirFigureChecks 只抛 FigureCapabilityError；else 分支是运行时缺陷。 */
    if (error instanceof FigureCapabilityError) {
      throw new PatentToolError(
        'invalid_tool_input',
        `artifact ${input.artifactRef} 无法重算验收检查：${error.message}`,
        { tool: 'verify_patent_figure', artifact: input.artifactRef },
      )
    }
    /* v8 ignore next -- buildPdirFigureChecks 只抛 FigureCapabilityError；其余异常是运行时缺陷。 */
    throw error
  }
}
