/**
 * 申请文件出件插件：把结构化内容按模板体例成文为 CNIPA 申请文件 .docx，并对成品跑断言。
 *
 * 体例真相源是随包的 `assets/template/申请文件模板.docx`：字体、字号、行距、首行缩进、
 * 分节与页眉都由引擎从该文件反解，`assets/spec/申请文件.json` 的 style 块只作投影核对。
 * 要改体例就改模板；换模板时 `specPath` 也要一并核对（不一致会报错，不会静默套错体例）。
 * @module @deepseek-ai/dsh-patent-filing
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  PATENT_FIGURE_CAPABILITIES_SERVICE,
  PATENT_FILING_MANAGED_SERVICE,
} from '@deepseek-ai/dsh-patent-capabilities'
import z from '@deepseek-ai/schemastery'
import { toolCwdResolver } from './cwd.ts'
import { DEFAULT_ENGINE_TIMEOUT_MS } from './filing/engine.ts'
import { defaultSpecPath, defaultTemplatePath } from './filing/assets.ts'
import { resolveContentHygienePolicy } from './filing/content-hygiene.ts'
import { findPython } from './filing/python.ts'
import { createBuildPatentFilingTool } from './tool/build-patent-filing.ts'
import { createSavePatentFilingDraftTool } from './tool/save-patent-filing-draft.ts'
import { createVerifyPatentElectronicDeliveryTool } from './tool/verify-patent-electronic-delivery.ts'
import { registerPatentFilingManagedDeclarations } from './managed-declarations.ts'
import { createVerifyPatentFilingTool } from './tool/verify-patent-filing.ts'
import { DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM } from './types.ts'
import type { FigureCaptionGate, FigureEvidenceGate, FilingPreflightGate } from './types.ts'

// Public library API: the engine runner, the tool factories, and the asset resolvers.
export { parseFilingReviewRequest } from './managed-declarations.ts'
export {
  SPEC_FILENAME,
  TEMPLATE_FILENAME,
  defaultSpecPath,
  defaultTemplatePath,
  getAssetRoot,
  getEngineDir,
  resolveAssetRoot,
  unpackedFsPath,
} from './filing/assets.ts'
export * from './filing/content.ts'
export {
  DEFAULT_ENGINE_TIMEOUT_MS,
  DEFAULT_OUTPUT_DIR,
  assertSafeOutputName,
  buildFiling,
  composeFiling,
  fileFingerprint,
  resolveOutputDir,
  verifyFiling,
} from './filing/engine.ts'
export type * from './filing/engine.ts'
export { evaluateFigureEvidence } from './filing/figure-evidence.ts'
export type {
  SvgCaptionBinding,
  SvgCaptionCheckOptions,
  SvgCaptionCheckResult,
  SvgCaptionEvidenceKind,
  SvgCaptionIssue,
  SvgCaptionIssueCode,
  SvgCaptionStatus,
} from './filing/svg-caption.ts'
export type {
  DocxDelivery,
  DocxFigureCaption,
  DocxFigureCaptionIssue,
  DocxFigureCaptionIssueCode,
  DocxFigureCaptionOptions,
  DocxFigureCaptions,
  DocxInvalidFigureCaption,
  DocxMediaEntry,
} from './filing/docx-media.ts'
export type {
  DocxDrawing,
  DocxFigureInspection,
  DocxFigureIssue,
  DocxFigureObservation,
  DocxFigurePreview,
  DocxMediaLookup,
  DocxRelationship,
  DocxStructureIssue,
  DocxStructureIssueCode,
} from './filing/docx-figures.ts'
export type { FigureEvidenceBinding, FigureEvidenceOutcome, FigureEvidenceRequest } from './filing/figure-evidence.ts'
export * from './filing/fromDraft.ts'
export {
  MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT,
  composeManagedFilingReview,
} from './filing/managed-review.ts'
export {
  MANAGED_FILING_DRAFT_DOMAIN_TYPE,
  MANAGED_FILING_DRAFT_MEDIA_TYPE,
  serializeManagedFilingDraft,
} from './filing/managed-draft.ts'
export type {
  ManagedFilingInputCheckResult,
  ManagedFilingReviewObject,
  ManagedFilingReviewOptions,
  ManagedFilingReviewRequest,
  ManagedFilingReviewResult,
} from './filing/managed-review.ts'
export * from './filing/python.ts'
export { createBuildPatentFilingTool, renderBuildResult } from './tool/build-patent-filing.ts'
export type { BuildPatentFilingToolOptions } from './tool/build-patent-filing.ts'
export { createSavePatentFilingDraftTool } from './tool/save-patent-filing-draft.ts'
export type { SavePatentFilingDraftToolOptions } from './tool/save-patent-filing-draft.ts'
export { createVerifyPatentFilingTool, renderVerifyResult } from './tool/verify-patent-filing.ts'
export type { VerifyPatentFilingToolOptions } from './tool/verify-patent-filing.ts'
export type { VerifyPatentElectronicDeliveryToolOptions } from './tool/verify-patent-electronic-delivery.ts'
export { PatentFilingError } from './types.ts'
export type * from './types.ts'
export type * from './managed-host.ts'

/** Cordis plugin name. */
export const name = 'patent-filing'

/** Services the plugin requires before registration. */
export const inject = ['tools', 'subprocess']

/** 申请文件出件插件的部署配置。 */
export interface Config {
  /** Python 解释器绝对路径；缺省按 DSH_PYTHON_PATH、随包运行时、PATH 顺序探测。 */
  pythonPath?: string
  /** Chrome 可执行文件绝对路径；`.svg` 附图栅格化用，缺省按 DSH_CHROME_PATH/CHROME_PATH/常见安装位置探测。 */
  chromePath?: string
  /** 体例真相源（模板 .docx）的绝对路径；缺省用随包模板。 */
  templatePath?: string
  /** 结构与断言定义（spec JSON）的绝对路径；缺省用随包 spec。换模板时必须一并核对。 */
  specPath?: string
  /**
   * 显式输出目录。案卷目录无法解析、调用未传 outputDir、也未点名案号时使用。
   * 缺省不回落 `.dsh/documents`。
   */
  outputRoot?: string
  /** 工作根目录（`workbenchCaseRoot`）。一个案卷是 `<根>/<案号>/`。 */
  workbenchCaseRoot?: string
  /** `.svg` 附图栅格化倍率。 */
  figureScale: number
  /**
   * 附图图号核验档位：`off` 不检查、`warning` 记入结果提示、`error` 拒绝成文。
   * 核验按图序期望「图N」检查可见图号、隐藏/裁切/重复/改号，并区分 metadata 转路径线索与
   * `captionInImage` 来源声明；无法证明的图记未评估。默认 `warning`，下一版本改为 `error`。
   */
  figureCaptionGate: FigureCaptionGate
  /**
   * 附图证据门禁档位：有附图时，`off` 不重算、`warning` 记入结果、`error` 在缺少
   * 验收引用、能力提供方或复核不一致时拒绝成文。默认 `error`；显式 `warning` 只用于
   * 试点、排障或有名有期的存量豁免，产物按降级处理。
   */
  figureEvidenceGate: FigureEvidenceGate
  /**
   * 成文预检档位：`warning`（缺省）把正式阻断项记入结果提示并继续成文；
   * `error` 在写出 DOCX 前拒绝正式提交阻断项或缺失的图面标号输入。
   */
  filingPreflightGate: FilingPreflightGate
  /**
   * 摘要附图纸面字号下限（毫米）：formal 档在写出成品前拒绝低于下限或未量测的
   * 摘要附图（含位图、无生成元数据的路径图与缺失度量）；review 档只写入提示。
   * 默认 1.0 毫米，仅作部署内控口径，不是法条结论。
   */
  figureAbstractMinFontSizeMm: number
  /**
   * 内容卫生策略覆盖：四类词表按类别完整替换随包默认清单（internalTraces / bodyPlaceholders /
   * bibliographicPlaceholders / effectSourceHints）；未知类别或空词条在插件加载时拒绝。
   */
  contentHygienePolicy?: Record<string, string[]>
  /** 单次引擎调用超时（毫秒）。 */
  timeoutMs: number
  /**
   * 是否允许案号携带路径形式（绝对路径或含分隔符的相对路径）；默认 false，只接受
   * 单段目录名。需要旧路径形式的部署显式开启。
   */
  allowCasePath: boolean
}

/** Schemastery configuration: interpreter, template identity, output location, and engine bounds. */
export const Config: z<Partial<Config>, Config> = z.object({
  pythonPath: z.string(),
  chromePath: z.string(),
  templatePath: z.string(),
  specPath: z.string(),
  outputRoot: z.string(),
  workbenchCaseRoot: z.string(),
  figureScale: z.number().step(1).min(1).default(3),
  figureCaptionGate: z.union(['off', 'warning', 'error']).default('warning'),
  figureEvidenceGate: z.union(['off', 'warning', 'error']).default('error'),
  filingPreflightGate: z.union(['warning', 'error']).default('warning'),
  figureAbstractMinFontSizeMm: z.number().min(0.001).default(DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM),
  contentHygienePolicy: z.dict(z.array(z.string())),
  timeoutMs: z.number().step(1).min(1).default(DEFAULT_ENGINE_TIMEOUT_MS),
  allowCasePath: z.boolean().default(false),
})

/**
 * Register the build and verify tools.
 *
 * The interpreter is a host capability, not a deployment setting: when none is discoverable the
 * plugin still mounts and each tool call reports the missing interpreter, so one absent runtime
 * cannot take down a composition that mounts this row. An explicitly configured path that does
 * not exist is a self-contained misconfiguration and still fails here.
 * @param ctx - registrant context carrying the tool registry and subprocess service.
 * @param config - deployment's interpreter, template identity, output location, and engine bounds.
 */
export function apply(ctx: Context, config: Config): void {
  const pythonPath = config.pythonPath !== undefined && config.pythonPath !== ''
    ? findPython(config.pythonPath)
    : undefined
  const templatePath = config.templatePath ?? defaultTemplatePath()
  const specPath = config.specPath ?? defaultSpecPath()
  const outputRoot = config.outputRoot
  const figureScale = config.figureScale
  const timeoutMs = config.timeoutMs
  const contentHygienePolicy = resolveContentHygienePolicy(config.contentHygienePolicy)
  // 两个工具共用同一查取函数：提供方行可能在本插件 apply 之后才激活。
  const figureCapabilities = () => ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE)
  const managedHost = () => ctx.get(PATENT_FILING_MANAGED_SERVICE)
  const resolveCwd = toolCwdResolver(ctx)
  // 两个工具共用同一份引擎依赖；差异只在成文侧的输出与图注参数。
  const engineOptions = {
    subprocess: ctx.subprocess,
    resolveCwd,
    ...(pythonPath !== undefined ? { pythonPath } : {}),
    specPath,
    templatePath,
    ...(config.workbenchCaseRoot === undefined ? {} : { workRoot: config.workbenchCaseRoot }),
    allowCasePath: config.allowCasePath,
    timeoutMs,
    figureEvidenceGate: config.figureEvidenceGate,
    filingPreflightGate: config.filingPreflightGate,
    figureAbstractMinFontSizeMm: config.figureAbstractMinFontSizeMm,
    contentHygienePolicy,
    figureCapabilities,
  }
  ctx.tools.register(createBuildPatentFilingTool({
    ...engineOptions,
    managedHost,
    ...(outputRoot === undefined ? {} : { outputRoot }),
    figureScale,
    captionGate: config.figureCaptionGate,
    ...(config.chromePath !== undefined ? { chromePath: config.chromePath } : {}),
  }))
  ctx.tools.register(createSavePatentFilingDraftTool({ managedHost }))
  ctx.tools.register(createVerifyPatentFilingTool({ ...engineOptions }))
  ctx.tools.register(createVerifyPatentElectronicDeliveryTool({
    subprocess: ctx.subprocess,
    resolveCwd,
    ...(pythonPath === undefined ? {} : { pythonPath }),
    timeoutMs,
  }))
  registerPatentFilingManagedDeclarations(ctx)
}
