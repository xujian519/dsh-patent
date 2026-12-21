/**
 * 引擎调用：经 `ctx.subprocess` 运行随包 Python 脚本，并把标准输出解析成报告。
 *
 * 退出码与结果分开判读：引擎在断言不通过时以非零码结束，同时仍打印完整 JSON ——
 * 那是**成功的领域结果**（成品不合格），不是基础设施失败。只有标准输出无法解析成
 * JSON 时才抛错，并在消息里带上退出码与 stderr 尾巴。
 * @module @deepseek-ai/dsh-patent-filing/filing/engine
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import {
  approvalCaseId,
  assertDeliverableName,
  isJsonRecord,
  resolvePatentOutputDir,
  sha256Hex,
  startSpawnDeadline,
} from '@deepseek-ai/dsh-patent-core'
import {
  draftTextsDigest,
  FILING_DRAFT_PROJECTION_VERSION,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  FigureCapabilityError,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureContentIdentity,
  FilingPreflightInputs,
  FilingPreflightReport,
  FilingReviewReport,
  PatentType,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM, PatentFilingError } from '../types.ts'
import type {
  ContentHygieneReport,
  DeliveryProfile,
  DocumentFigureExpectations,
  FilingBuildResult,
  FilingContent,
  FilingVerifyResult,
  FigureCaptionGate,
  FigureDeliveryIssue,
  FigureDeliveryVerification,
  FigureEvidenceGate,
  FilingPreflightGate,
  FilingPreflightSummary,
  PendingBibliographicField,
  SectionTally,
  SubprocessSpawner,
  TemplateStyle,
} from '../types.ts'
import { getEngineDir } from './assets.ts'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  readFigureDeliveryManifest,
  serializeFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from './delivery-manifest.ts'
import type { FigureDeliveryManifest } from './delivery-manifest.ts'
import { documentFigureDeliveryIssues, verifyFigureDelivery } from './delivery-verification.ts'
import { resolveCaseDir } from './case-dir.ts'
import { readDocxDelivery, validateDocxFigureCaptions } from './docx-media.ts'
import type { DocxDelivery } from './docx-media.ts'
import { validateDocxFigures } from './docx-figures.ts'
import { inspectImageBytes, sameImagePixels } from './image-digest.ts'
import {
  completePlacementsFromMetrics,
  expectationsFromBuildFigures,
  expectationsFromManifest,
  unmeasuredFromMetrics,
} from './document-expectations.ts'
import { resolveFigureEvidence } from './figure-evidence.ts'
import type { FigureEvidenceOutcome } from './figure-evidence.ts'
import { requirePython } from './python.ts'
import { checkDeclaredCaptionEvidence, checkSvgCaptionEvidence } from './svg-caption.ts'
import type { SvgCaptionBinding, SvgCaptionCheckResult } from './svg-caption.ts'
import { validateContent } from './content.ts'
import { filingTextsFromDraft } from './fromDraft.ts'
import { evaluateAbstractFigureFont, figureLayoutIssues, parseFigureMetrics } from './figure-metrics.ts'
import {
  isBibliographicPlaceholder,
  resolveContentHygienePolicy,
  type ResolvedContentHygienePolicy,
} from './content-hygiene.ts'

/**
 * 历史输出目录 `.dsh/documents`。
 * 只在调用方显式传入 `outputDir` 或 `outputRoot` 时使用，不会自动成为写入根。
 */
export const DEFAULT_OUTPUT_DIR = '.dsh/documents'

/** 默认引擎超时（毫秒）。成文含 Chrome 栅格化，故与 patent-document 的打印超时同量级。 */
export const DEFAULT_ENGINE_TIMEOUT_MS = 120_000

/** SIGTERM → SIGKILL 升级宽限。 */
const GRACE_MS = 3_000

/** 单流内存输出上限（引擎诊断尾 + JSON 报告）。 */
const MAX_OUTPUT_BYTES = 4_000_000

/** 失败消息内联的诊断字符上限：完整输出可达 4 MB，不能整段塞进工具结果。 */
const MAX_ERROR_EXCERPT_CHARS = 4_000

/** 附图扩展名 → 是否需先栅格化。 */
const SVG_EXTENSIONS = new Set(['.svg'])
const RASTER_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg'])

/** 每次引擎调用都需要的东西。 */
export interface EngineInvocation {
  /** 注入的 subprocess 能力（ctx.subprocess 的 spawn）。 */
  subprocess: SubprocessSpawner
  /**
   * Python 解释器绝对路径；缺省在调用时按 {@link requirePython} 探测。
   * 调用时解析是为了让本机缺解释器只挡住这一次调用，而不是挡住建有本插件的整份组合。
   */
  pythonPath?: string
  /** 单次引擎调用超时（毫秒）。 */
  timeoutMs: number
}

/** 成文需要的引擎设置。 */
export interface BuildEngineOptions extends EngineInvocation {
  /** spec 路径（结构与断言）。 */
  specPath: string
  /** 模板路径（体例真相源）。 */
  templatePath: string
  /** `workbenchCaseRoot`。与案号一起解析案卷目录。 */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false，只接受单段目录名。 */
  allowCasePath?: boolean
  /**
   * 显式部署覆盖。案卷目录无法解析、且调用未传 outputDir、也未点名案号时使用。
   * 缺省不回落 `.dsh/documents`。
   */
  outputRoot?: string
  /** 附图栅格化倍率。 */
  figureScale: number
  /** 附图图号核验档位；缺省 `warning`。 */
  captionGate?: FigureCaptionGate
  /** Chrome 可执行文件覆盖（`.svg` 附图栅格化用）。 */
  chromePath?: string
  /**
   * 按需读取成文复核能力；每次调用都重新查服务，避免在 apply 阶段解析尚未激活的提供方。
   * 缺省表示部署未发布 `patentFigureCapabilities`。
   */
  figureCapabilities?: () => FigureCapabilityProviders | undefined
  /** 附图证据门禁档位；缺省 `warning`。 */
  figureEvidenceGate?: FigureEvidenceGate
  /** 成文预检档位；缺省 `warning`（记录阻断项并继续成文）。 */
  filingPreflightGate?: FilingPreflightGate
  /** 摘要附图纸面字号下限（毫米）；缺省 1.0。formal 档拒绝低于下限或未量测，review 档只写入 warnings。 */
  figureAbstractMinFontSizeMm?: number
  /** 已解析的内容卫生策略；缺省读随包默认清单。 */
  contentHygienePolicy?: ResolvedContentHygienePolicy
}

/** 验收需要的引擎设置。 */
export interface VerifyEngineOptions extends EngineInvocation {
  /** spec 路径（结构与断言）。 */
  specPath: string
  /** 模板路径（体例漂移核对的基准）。 */
  templatePath: string
  /** `workbenchCaseRoot`；最终交付核验解析案卷目录用。 */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /**
   * 按需读取成文复核能力；与成文同一查取方式。
   * 缺省表示部署未发布 `patentFigureCapabilities`。
   */
  figureCapabilities?: () => FigureCapabilityProviders | undefined
  /** 附图证据门禁档位；缺省 `warning`。 */
  figureEvidenceGate?: FigureEvidenceGate
  /** 已解析的内容卫生策略；缺省读随包默认清单。 */
  contentHygienePolicy?: ResolvedContentHygienePolicy
  /** 验收档位：`formal` 拒绝内部痕迹与正文占位，`review` 只记录；缺省 `formal`。 */
  deliveryProfile?: DeliveryProfile
}

/** 一次成文请求。 */
export interface BuildFilingInput {
  /** 结构化内容模型。 */
  content: FilingContent
  /** 输出文件名主干（不含扩展名）。 */
  outputName: string
  /** 交付档；缺省 `review`（待确认稿，非提交件）。 */
  deliveryProfile?: DeliveryProfile
  /**
   * 案号。与 `workRoot` 一起选定案卷目录。未传 `outputDir` 时，成品写在该案卷目录的 `04-撰写/`。
   */
  caseId?: string
  /** 显式输出目录。优先于案卷目录；真实位置必须留在工作目录内。 */
  outputDir?: string
  /**
   * 逐图来源声明：`true` 只表示图号已在图内，与 `content.figures` 等长。
   * 声明本身不能证明图号；可见图号仍按期望图号核验，位图与文字转路径图需验收绑定与
   * 最终图面复核才放行。缺声明或未评估时按 `captionGate` 提示或拒绝。
   */
  captionInImage?: readonly boolean[]
  /** `figure_acceptance@<64 位摘要>`；给出时由能力提供方重算附图证据。 */
  acceptanceRef?: string
  /** 验收文件含多图记录时选定图号；单图可省略。 */
  figureNumber?: number
  /** 同时交付的 PDF 路径；给出时其摘要进入 artifact 交付链与交付记录。 */
  deliveryPdf?: string
  /** 成文预检使用的受控草案；给出时在操作内部解析同案附图输入并执行正式阻断预检。 */
  draft?: SpecDraft
  /** `filing_review@<64 位摘要>`；给出时按引用重读 receipt 并核对当前草案摘要。 */
  filingReviewRef?: string
  /** `figure_review@<64 位摘要>`（scope=filing-formal）；formal 必填。 */
  signingReceiptRef?: string
}

/** 一次验收请求。 */
export interface VerifyFilingInput {
  /** 待验收的 .docx 路径。 */
  docxPath: string
  /** `figure_acceptance@<64 位摘要>`；给出时复核最终交付路径。 */
  acceptanceRef?: string
  /** `build_patent_filing` 返回的第一张图交付引用；单图沿用。 */
  figureDeliveryRef?: string
  /** 全部图的交付引用，按图号顺序；多图核验使用。 */
  figureDeliveryRefs?: readonly string[]
  /** 验收文件含多图记录时只核验该图号；缺省遍历交付记录中的全部图。 */
  figureNumber?: number
  /** 案号；与 `workRoot` 一起定位案卷目录。 */
  caseId?: string
  /** 成文时已知的正文附图期望；缺省时从成品旁的交付记录派生。 */
  documentFigureExpectations?: DocumentFigureExpectations
}

/**
 * 校验输出文件名主干可直接拼入路径。
 *
 * 与参数 schema 的分工：schema 只保证它是字符串；这里拒绝路径分隔符、`..`、控制字符与
 * 首尾空白，长度上限 120。中文与圈码（①–⑳）是案卷常用前缀，按原样接受。
 * @param name - 待校验的文件名主干。
 * @returns 通过校验的名字。
 */
export function assertSafeOutputName(name: string): string {
  assertDeliverableName(name, '输出文件名', message => new PatentFilingError(message))
  return name
}

/** review 档文件名标记。 */
export const REVIEW_FILENAME_MARK = '（待确认稿，非提交件）'

/**
 * 由输出名、交付档与草案摘要派生文件名主干。
 *
 * review 附「（待确认稿，非提交件）」；formal 附 `.formal-<draftDigest hex>`，
 * 不同草案得到不同文件名，不覆盖上一份 formal 成品。
 * @param outputName - 调用方给出的输出名。
 * @param profile - 交付档。
 * @param draftDigest - 当前草案版本化投影摘要；formal 必填。
 * @returns 文件名主干（不含扩展名）。
 * @throws PatentFilingError formal 缺少合法 draftDigest 时。
 */
export function filingOutputStem(
  outputName: string,
  profile: DeliveryProfile = 'review',
  draftDigest?: string,
): string {
  if (profile === 'review') return `${outputName}${REVIEW_FILENAME_MARK}`
  if (draftDigest === undefined || !/^sha256:[0-9a-f]{64}$/u.test(draftDigest)) {
    throw new PatentFilingError('formal 成文需要当前草案的版本化 draftDigest 才能派生正式文件名', 'invalid_tool_input')
  }
  return `${outputName}.formal-${draftDigest.slice('sha256:'.length)}`
}

/**
 * 解析输出目录。
 *
 * 显式 outputDir 的真实位置必须留在 cwd 内。案号与 `workRoot` 一起把成品写进案卷目录的
 * `04-撰写/`。案卷目录无法解析且没有覆盖时失败，不回落 `data/cases` 或 `.dsh/documents`。
 * @param input - 成文请求的目录相关字段。
 * @param cwd - 进程工作目录。
 * @param root - 工作根与可选的显式覆盖。
 * @returns 输出目录绝对路径。
 * @throws PatentFilingError 当 outputDir 越出 cwd、案号不可用，或案卷目录无法解析且没有可用覆盖时。
 */
export function resolveOutputDir(
  input: Pick<BuildFilingInput, 'outputDir' | 'caseId'>,
  cwd: string,
  root: { readonly workRoot?: string; readonly outputRoot?: string } = {},
): string {
  return resolvePatentOutputDir(
    input,
    cwd,
    {
      layoutDir: '04-撰写',
      ...(root.workRoot === undefined ? {} : { workRoot: root.workRoot }),
      ...(root.outputRoot === undefined ? {} : { outputRoot: root.outputRoot }),
    },
    message => new PatentFilingError(message),
  )
}

/**
 * 计算文件 sha256。
 * @param path - 目标文件路径。
 * @returns 小写十六进制 sha256。
 */
export async function fileFingerprint(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

/**
 * 读取可选交付文件的摘要；文件不可读时给出领域错误。
 * @param path - 交付文件路径。
 * @param label - 错误消息中的文件类别。
 * @returns 完整 sha256。
 * @throws PatentFilingError 文件不存在或不可读时。
 */
async function optionalFileFingerprint(path: string, label: string): Promise<string> {
  try {
    return await fileFingerprint(path)
  } catch (error) {
    throw new PatentFilingError(
      `${label}不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFile 只以 Error 拒绝 */ String(error)}`,
      'invalid_tool_input',
      { cause: error },
    )
  }
}

/**
 * 解释器缺引擎依赖时的补充提示。
 *
 * 引擎的 stderr 带着 Python 的导入错误，但它不点明处置：换一个自带 python-docx 的
 * 解释器。存在性检查看不出这一点（解释器存在、依赖缺失），所以在这里把它说清楚。
 * @param stderr - 引擎的标准错误输出。
 * @param pythonPath - 本次使用的解释器。
 * @returns 导入失败时追加的一句提示，否则空串。
 */
function missingModuleHint(stderr: string, pythonPath: string): string {
  return /\b(?:ModuleNotFoundError|ImportError)\b/.test(stderr)
    ? `；解释器 ${pythonPath} 无法加载引擎依赖，请指向一个自带 python-docx 的解释器（或让随包运行时可用）`
    : ''
}

/**
 * 运行一个引擎脚本并解析其标准输出。
 * @param options - 引擎依赖与覆盖。
 * @param script - 引擎脚本绝对路径（也是诊断里的脚本名）。
 * @param args - 传给脚本的参数。
 * @param cwd - 子进程工作目录。
 * @param signal - 调用方取消信号。
 * @returns 解析后的 JSON 值（无论退出码）。
 * @throws PatentFilingError 本机没有可用解释器，或标准输出不是 JSON 时。
 */
async function runEngine(
  options: EngineInvocation,
  script: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
): Promise<JsonValue> {
  // 已取消的调用不起进程：provider 对已中止的信号会同步抛错，那条错误既不是本包的领域
  // 错误、也不说明是哪次调用，先在这里挡住（也不再去解析解释器）。
  if (signal.aborted) {
    throw new PatentFilingError(`${script} 未启动：调用方在起进程前已取消`)
  }
  const pythonPath = options.pythonPath ?? requirePython()
  // 用函数读取取消状态，避免上面的前置判断把类型收窄成「永不为真」。
  const callerCancelled = (): boolean => signal.aborted
  const deadline = startSpawnDeadline(options.timeoutMs, signal)
  try {
    const handle = options.subprocess.spawn({
      argv: [pythonPath, script, ...args],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: MAX_OUTPUT_BYTES },
        stderr: { maxBytes: MAX_OUTPUT_BYTES },
      },
      graceMs: GRACE_MS,
      signal: deadline.signal,
    })
    const outcome = await handle.done
    const stdout = (handle.collected.stdout?.readFrom(0).text ?? '').trim()
    const stderr = (handle.collected.stderr?.readFrom(0).text ?? '').trim()
    try {
      return JSON.parse(stdout) as JsonValue
    } catch (cause) {
      const why = deadline.timedOut()
        ? '超时'
        : callerCancelled()
          ? '被调用方取消'
          : outcome.exitCode === null
            ? `被信号 ${outcome.signal ?? '未知'} 终止`
            : `退出码 ${outcome.exitCode}`
      throw new PatentFilingError(
        `${script} 未输出可解析的 JSON（${why}）：${errorExcerpt(stderr || stdout || '无输出')}`
        + missingModuleHint(stderr, pythonPath),
        'filing_engine_output_invalid',
        { cause },
      )
    }
  } finally {
    deadline.dispose()
  }
}

/** 只保留诊断尾部；完整输出仍受 {@link MAX_OUTPUT_BYTES} 约束，不随错误消息外溢。 */
function errorExcerpt(text: string): string {
  const chars = Array.from(text)
  if (chars.length <= MAX_ERROR_EXCERPT_CHARS) return text
  return `…（已省略前 ${String(chars.length - MAX_ERROR_EXCERPT_CHARS)} 个字符）\n`
    + chars.slice(-MAX_ERROR_EXCERPT_CHARS).join('')
}

/** 从 JSON 对象里按字段名取出字符串。 */
function str(source: Record<string, JsonValue>, key: string, where: string): string {
  const value = source[key]
  if (typeof value !== 'string') {
    throw new PatentFilingError(`${where} 缺少字符串字段 ${key}`)
  }
  return value
}

/** 从 JSON 对象里按字段名取出数字。 */
function num(source: Record<string, JsonValue>, key: string, where: string): number {
  const value = source[key]
  if (typeof value !== 'number') {
    throw new PatentFilingError(`${where} 缺少数字字段 ${key}`)
  }
  return value
}

/** 断言 JSON 值是对象；判定复用 patent-core 的守卫，抛错类型留在这里。 */
function obj(value: JsonValue, where: string): Record<string, JsonValue> {
  if (!isJsonRecord(value)) {
    throw new PatentFilingError(`${where} 不是 JSON 对象`)
  }
  return value
}

/** 解析 build.py 报告里的语法体例字段。 */
function parseTemplateStyle(value: JsonValue): TemplateStyle {
  const source = obj(value, 'template_style')
  const numbers = (key: string): number[] => {
    const raw = source[key]
    if (!Array.isArray(raw)) throw new PatentFilingError(`template_style.${key} 不是数组`)
    return raw.map((entry) => {
      if (typeof entry !== 'number') throw new PatentFilingError(`template_style.${key} 含非数字项`)
      return entry
    })
  }
  return {
    sectionCount: num(source, 'section_count', 'template_style'),
    eastAsia: str(source, 'eastAsia', 'template_style'),
    ascii: str(source, 'ascii', 'template_style'),
    cs: str(source, 'cs', 'template_style'),
    sizePt: num(source, 'size_pt', 'template_style'),
    lineSpacing: num(source, 'line_spacing', 'template_style'),
    firstLineIndent: num(source, 'first_line_indent', 'template_style'),
    sizesPt: numbers('sizes_pt'),
    lineSpacings: numbers('line_spacings'),
  }
}

/** 解析 build.py 报告里的各节承载量。 */
function parseSections(value: JsonValue): SectionTally[] {
  if (!Array.isArray(value)) throw new PatentFilingError('sections 不是数组')
  return value.map((entry) => {
    const source = obj(entry, 'sections 项')
    return {
      key: str(source, 'key', 'sections 项'),
      paragraphs: num(source, 'paragraphs', 'sections 项'),
      figures: num(source, 'figures', 'sections 项'),
    }
  })
}

/** 解析 verify.py 报告。 */
function parseVerifyInfo(value: JsonValue): FilingVerifyResult['info'] {
  const source = obj(value, 'info')
  const strings = (key: string): string[] => {
    const raw = source[key]
    if (!Array.isArray(raw)) throw new PatentFilingError(`info.${key} 不是数组`)
    return raw.map((entry) => {
      if (typeof entry !== 'string') throw new PatentFilingError(`info.${key} 含非字符串项`)
      return entry
    })
  }
  const numbers = (value: JsonValue, where: string): number[] => {
    if (!Array.isArray(value)) throw new PatentFilingError(`${where} 不是数组`)
    return value.map((entry) => {
      if (typeof entry !== 'number') throw new PatentFilingError(`${where} 含非数字项`)
      return entry
    })
  }
  // 引擎把各节归属报成 map；canonical 值用数组，键序即 spec 的节序。
  const layoutSource = obj(source.layout ?? null, 'info.layout')
  const layout = Object.entries(layoutSource).map(([key, entry]) => {
    const node = obj(entry, `info.layout.${key}`)
    return {
      key,
      paragraphs: num(node, 'paragraphs', `info.layout.${key}`),
      figures: num(node, 'figures', `info.layout.${key}`),
    }
  })
  const base = {
    sections: num(source, 'sections', 'info'),
    headers: strings('headers'),
    paragraphs: num(source, 'paragraphs', 'info'),
    claims: num(source, 'claims', 'info'),
    numbering: str(source, 'numbering', 'info'),
    tables: num(source, 'tables', 'info'),
    figures: num(source, 'figures', 'info'),
    layout,
  }
  const templateNode = obj(source.template ?? null, 'info.template')
  const hygieneNode = source['content_hygiene']
  const contentHygiene = hygieneNode === undefined
    ? undefined
    : parseContentHygiene(obj(hygieneNode, 'info.content_hygiene'))
  const engineVersionRaw = source['engine_version']
  let engineVersion: string | undefined
  if (engineVersionRaw !== undefined) {
    if (typeof engineVersionRaw !== 'string' || engineVersionRaw.length === 0) {
      throw new PatentFilingError('info.engine_version 必须是非空字符串')
    }
    engineVersion = engineVersionRaw
  }
  const unmeasuredRaw = source['unmeasured']
  let unmeasured: string[] | undefined
  if (unmeasuredRaw !== undefined) {
    if (!Array.isArray(unmeasuredRaw) || unmeasuredRaw.some(entry => typeof entry !== 'string')) {
      throw new PatentFilingError('info.unmeasured 必须是字符串数组')
    }
    unmeasured = unmeasuredRaw as string[]
  }
  return {
    ...base,
    template: {
      sections: num(templateNode, 'sections', 'info.template'),
      sizes_pt: numbers(templateNode.sizes_pt ?? null, 'info.template.sizes_pt'),
      line_spacings: numbers(templateNode.line_spacings ?? null, 'info.template.line_spacings'),
    },
    ...(contentHygiene === undefined ? {} : { contentHygiene }),
    ...(engineVersion === undefined ? {} : { engineVersion }),
    ...(unmeasured === undefined ? {} : { unmeasured }),
  }
}

/** 解析 verify.py 报告中的内容卫生扫描摘要。 */
function parseContentHygiene(source: Record<string, JsonValue>): ContentHygieneReport {
  const profile = source['delivery_profile']
  if (profile !== 'review' && profile !== 'formal') {
    throw new PatentFilingError('info.content_hygiene.delivery_profile 必须是 review 或 formal')
  }
  const list = (key: string): string[] => {
    const value = source[key]
    if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
      throw new PatentFilingError(`info.content_hygiene.${key} 必须是字符串数组`)
    }
    return value as string[]
  }
  return {
    deliveryProfile: profile,
    policyDigest: str(source, 'policy_digest', 'info.content_hygiene'),
    internalTraces: list('internalTraces'),
    bodyPlaceholders: list('bodyPlaceholders'),
    bibliographicPlaceholders: list('bibliographicPlaceholders'),
    effectSourceHints: list('effectSourceHints'),
  }
}

/** 把预检阻断项渲染成模型可据此修改草案的拒绝理由。 */
function renderPreflightDenial(report: FilingPreflightReport): string {
  const violations = report.violations.filter(violation => violation.blocking)
  const notAssessed = report.notAssessed.filter(item => item.blocking)
  const lines = [`申请文件正式提交预检未通过，成文已拒绝（${String(violations.length + notAssessed.length)} 项阻断）：`]
  for (const violation of violations) {
    lines.push(`- ${violation.rule}：${violation.message}`)
    if (violation.matchedSentence !== undefined) lines.push(`  命中句：${violation.matchedSentence}`)
    if (violation.suggestion !== undefined) lines.push(`  修法：${violation.suggestion}`)
  }
  for (const item of notAssessed) {
    lines.push(`- 未评估 ${item.id}：${item.label}——${item.reason}`)
  }
  lines.push('修改 draft 后重新调用；被拒绝的调用不会写出 docx。')
  return lines.join('\n')
}

/** 把预检阻断项渲染成 review 模式的提示文本。 */
function renderPreflightWarnings(report: FilingPreflightReport): string[] {
  return [
    ...report.violations
      .filter(violation => violation.blocking)
      .map(violation => `正式提交预检：${violation.rule}：${violation.message}`),
    ...report.notAssessed
      .filter(item => item.blocking)
      .map(item => `正式提交预检未评估：${item.label}——${item.reason}`),
  ]
}

/** 校验调用方给出的提交前审核 receipt 是否绑定当前草案与案卷。 */
async function verifyBuildFilingReview(
  input: BuildFilingInput,
  options: BuildEngineOptions,
  cwd: string,
  receiptRef: string,
  draftDigest: string,
): Promise<{ report: FilingReviewReport; caseDir: string }> {
  if (input.draft === undefined) {
    throw new PatentFilingError('给出 filing_review_ref 时必须同时提供 draft 受控草案', 'invalid_tool_input')
  }
  if (input.caseId === undefined) {
    throw new PatentFilingError('给出 filing_review_ref 时必须提供 caseId 才能定位案卷制品目录', 'invalid_tool_input')
  }
  const caseDir = resolveCaseDir({ caseId: input.caseId }, options.workRoot, cwd, options.allowCasePath === true)
  if (caseDir === undefined) {
    throw new PatentFilingError(
      '给出 filing_review_ref 时必须能解析案卷目录：请传 caseId 并配置 workbenchCaseRoot，或在案卷目录内调用',
      'invalid_tool_input',
    )
  }
  const providers = options.figureCapabilities?.()
  if (providers === undefined) {
    throw new PatentFilingError(
      `申请文件审核 receipt 校验：部署未发布 patentFigureCapabilities，${receiptRef} 无法重读`,
      'setup_required',
    )
  }
  const verifier = providers.filingReview
  if (verifier === undefined) {
    throw new PatentFilingError(
      `申请文件审核 receipt 校验：部署未接线 patentFigureCapabilities.filingReview，${receiptRef} 无法重读`,
      'setup_required',
    )
  }
  try {
    const report = await verifier.verify({
      caseDir,
      receiptRef,
      caseId: input.caseId,
      draftDigest,
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    })
    const bindingProblems: string[] = []
    if (report.receiptRef !== receiptRef) {
      bindingProblems.push(`receiptRef ${report.receiptRef} 与请求的 ${receiptRef} 不一致`)
    }
    if (report.receipt.caseId !== input.caseId) {
      bindingProblems.push(`caseId ${report.receipt.caseId} 与请求的 ${input.caseId} 不一致`)
    }
    if (report.receipt.draftDigest !== draftDigest) {
      bindingProblems.push(`draftDigest ${report.receipt.draftDigest} 与当前草案 ${draftDigest} 不一致`)
    }
    const projectionVersion: number = report.receipt.projectionVersion
    if (projectionVersion !== FILING_DRAFT_PROJECTION_VERSION) {
      bindingProblems.push(`projectionVersion ${String(projectionVersion)} 与当前版本 ${String(FILING_DRAFT_PROJECTION_VERSION)} 不一致`)
    }
    if (bindingProblems.length > 0) {
      throw new PatentFilingError(
        `申请文件审核 receipt 与当前请求不匹配（${receiptRef}）：${bindingProblems.join('；')}`,
        'filing_review_rejected',
      )
    }
    return { report, caseDir }
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    if (error instanceof FigureCapabilityError) {
      throw new PatentFilingError(
        `申请文件审核 receipt 校验未通过（${receiptRef}）：${error.message}`,
        error.code,
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `申请文件审核 receipt 校验失败（${receiptRef}）：${error instanceof Error ? error.message : /* v8 ignore next -- receipt verifier rejects with Error values */ String(error)}`,
      'filing_review_rejected',
      { cause: error },
    )
  }
}

/** formal 档要求审核 receipt 的全部质量门通过，而不是只要求运行完成。 */
function assertFormalFilingReview(report: FilingReviewReport): void {
  const receipt = report.receipt
  const problems: string[] = []
  if (!receipt.completed) problems.push('completed 不为 true')
  if (receipt.degradedSteps.length > 0) problems.push(`存在降级阶段 ${receipt.degradedSteps.join('、')}`)
  if (receipt.failed > 0) problems.push(`存在 ${String(receipt.failed)} 个失败门`)
  if (receipt.unassessed > 0) problems.push(`存在 ${String(receipt.unassessed)} 个未评估门`)
  if (receipt.revisionLedger.status !== 'cleared') problems.push(`修订账本状态为 ${receipt.revisionLedger.status}`)
  if (receipt.readiness !== 'checks-clear') problems.push(`readiness 为 ${receipt.readiness}`)
  if (problems.length > 0) {
    throw new PatentFilingError(
      `申请文件提交前审核未通过，不能以 formal 成文（${report.receiptRef}）：${problems.join('；')}`,
      'filing_review_rejected',
    )
  }
}

/** formal 成文的必需输入；在进入成文流程前一次性校验并收窄类型。 */
type FormalBuildInput = {
  readonly draft: SpecDraft
  readonly caseId: string
  readonly filingReviewRef: string
  readonly signingReceiptRef: string
}

/** 校验 formal 成文的四个必需输入，缺失时给出各自的处置提示。 */
function requireFormalBuildInput(input: BuildFilingInput): FormalBuildInput {
  if (input.draft === undefined) {
    throw new PatentFilingError('formal 成文必须提供 draft 受控草案', 'invalid_tool_input')
  }
  if (input.caseId === undefined) {
    throw new PatentFilingError('formal 成文必须提供 caseId 才能核验签认与审核 receipt', 'invalid_tool_input')
  }
  if (input.filingReviewRef === undefined) {
    throw new PatentFilingError('formal 成文必须提供 filing_review_ref（patent_filing_review_v1 生成的审核 receipt）', 'invalid_tool_input')
  }
  if (input.signingReceiptRef === undefined) {
    throw new PatentFilingError('formal 成文必须提供 signing_receipt_ref（record_figure_review scope=filing-formal 签发）', 'invalid_tool_input')
  }
  return {
    draft: input.draft,
    caseId: input.caseId,
    filingReviewRef: input.filingReviewRef,
    signingReceiptRef: input.signingReceiptRef,
  }
}

/** 校验 formal 签认 receipt：绑定案件、当前草案摘要与 deliveryProfile=formal。 */
async function verifyFormalSigningReceipt(
  caseId: string,
  receiptRef: string,
  caseDir: string,
  options: BuildEngineOptions,
  draftDigest: string,
): Promise<string> {
  const approvals = options.figureCapabilities?.()?.approvals
  if (approvals === undefined) {
    throw new PatentFilingError(
      `formal 签认校验：部署未发布 patentFigureCapabilities.approvals，${receiptRef} 无法重读`,
      'setup_required',
    )
  }
  try {
    const result = await approvals.verify({
      caseDir,
      receiptRef,
      caseId: approvalCaseId(caseId),
      expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest },
    })
    if (result.receiptRef !== receiptRef || result.decision !== 'approved') {
      throw new PatentFilingError(
        `formal 签认 receipt 校验结果不匹配（${receiptRef}）：receiptRef=${result.receiptRef}，decision=${result.decision}`,
        'filing_signoff_rejected',
      )
    }
    return receiptRef
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    if (error instanceof FigureCapabilityError) {
      throw new PatentFilingError(
        `formal 签认 receipt 校验未通过（${receiptRef}）：${error.message}`,
        error.code,
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `formal 签认 receipt 校验失败（${receiptRef}）：${error instanceof Error ? error.message : /* v8 ignore next -- approval verifier rejects with Error values */ String(error)}`,
      'filing_signoff_rejected',
      { cause: error },
    )
  }
}

/** 找出草案著录项中仍使用允许占位的字段。 */
function pendingBibliographicFields(
  draft: SpecDraft | undefined,
  policy: ResolvedContentHygienePolicy['policy'],
): PendingBibliographicField[] {
  if (draft === undefined) return []
  const meta = draft.meta
  const fields: readonly [string, string | undefined][] = [
    ['caseNumber', meta.caseNumber],
    ['title', meta.title],
    ['applicant', meta.applicant],
    ['inventor', meta.inventor],
    ['agent', meta.agent],
    ['date', meta.date],
  ]
  return fields.flatMap(([field, value]) => (
    value !== undefined && isBibliographicPlaceholder(value, policy) ? [{ field, value }] : []
  ))
}

/** 把 verify.py 报告按配置交付档解析；策略文件同步落盘以保持取消前的时序不变。 */
function runVerifyEngine(
  options: VerifyEngineOptions,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  expectations?: DocumentFigureExpectations,
): Promise<Record<string, JsonValue>> {
  const policy = options.contentHygienePolicy ?? resolveContentHygienePolicy()
  const profile = options.deliveryProfile ?? 'formal'
  const policyDir = mkdtempSync(join(tmpdir(), 'dsh-filing-policy-'))
  const policyPath = join(policyDir, 'content-hygiene.json')
  writeFileSync(policyPath, policy.text, 'utf8')
  let expectationsPath: string | undefined
  if (expectations !== undefined) {
    expectationsPath = join(policyDir, 'figure-expectations.json')
    writeFileSync(expectationsPath, JSON.stringify(expectations, null, 2), 'utf8')
  }
  return runEngine(options, join(getEngineDir(), 'verify.py'), [
    ...args,
    '--content-policy', policyPath,
    '--content-policy-sha256', policy.digest,
    '--delivery-profile', profile,
    ...(expectationsPath === undefined ? [] : ['--expectations', expectationsPath]),
  ], cwd, signal)
    .then(report => obj(report, 'verify 报告'))
    .finally(() => {
      rmSync(policyDir, { recursive: true, force: true })
    })
}

/** Pre-resolved inputs for the professional filing composition core; it never resolves a case root or writes an artifact index. */
export interface ComposeFilingInput {
  /** Content model with source figure paths already made available to the core. */
  readonly content: FilingContent
  /** Delivery profile selecting review or formal behavior. */
  readonly deliveryProfile: DeliveryProfile
  /** Output filename stem already derived by the case orchestrator. */
  readonly outputStem: string
  /** Staging directory where the composed DOCX is written before publication. */
  readonly stageDir: string
  /** Controlled draft used for pending bibliographic fields and application type checks. */
  readonly draft?: SpecDraft
  /** Per-figure caption declarations, same length as content figures when present. */
  readonly captionInImage?: readonly boolean[]
  /** Pre-verified companion PDF path and digest supplied by the orchestrator. */
  readonly deliveryPdf?: { readonly path: string; readonly sha256: string }
  /** Pre-resolved figure evidence bindings, summaries, and warnings. */
  readonly evidence: FigureEvidenceOutcome
  /** Versioned draft projection digest, when known. */
  readonly draftDigest?: string
  /** Verified filing review report bound to the current draft. */
  readonly filingReview?: FilingReviewReport
  /** Original filing review reference recorded in the delivery manifest. */
  readonly filingReviewRef?: string
  /** Verified formal signing receipt reference. */
  readonly signingReceiptRef?: string
  /** Bibliographic fields still using allowed placeholders. */
  readonly pendingBibliographic: readonly PendingBibliographicField[]
  /** Completed filing preflight summary, when one was requested. */
  readonly preflight?: FilingPreflightSummary
  /** Non-blocking preflight warnings retained in the result. */
  readonly preflightWarnings: readonly string[]
  /** Case label recorded in the delivery manifest. */
  readonly manifestCaseId: string
}

/** Engine dependencies and professional options for {@link composeFiling}; no case-root or output resolution fields belong here. */
export interface ComposeFilingOptions extends EngineInvocation {
  /** Structural spec path used by the verification engine. */
  specPath: string
  /** Template path serving as the formatting source of truth. */
  templatePath: string
  /** Figure rasterization scale. */
  figureScale: number
  /** Figure caption verification gate; defaults to `warning`. */
  captionGate?: FigureCaptionGate
  /** Optional browser executable for SVG rasterization. */
  chromePath?: string
  /** Minimum abstract figure font size in millimetres; defaults to 1.0. */
  figureAbstractMinFontSizeMm?: number
  /** Resolved content-hygiene policy; defaults to the packaged policy. */
  contentHygienePolicy?: ResolvedContentHygienePolicy
}

/** Output of the professional composition core: staged DOCX, delivery manifest, and result fields before publication. */
export interface ComposedFiling {
  /** DOCX written inside the supplied staging directory. */
  stagedDocxPath: string
  /** Read-back delivery facts bound to the staged DOCX. */
  stagedDelivery: DocxDelivery
  /** Delivery manifest ready for the orchestrator to publish. */
  manifest: FigureDeliveryManifest
  /** Serialized manifest text used for delivery recording. */
  manifestText: string
  /** SHA-256 of the serialized manifest text. */
  manifestSha256: string
  /** Result fields with staged verification paths; the orchestrator replaces publication paths. */
  result: Omit<FilingBuildResult, 'docxPath' | 'deliveryManifestPath' | 'figureDeliveryRef' | 'figureDeliveryRefs'>
}

async function prepareComposedDelivery(
  content: FilingContent,
  work: string,
  options: ComposeFilingOptions,
  signal: AbortSignal,
  captionInImage: readonly boolean[] | undefined,
  effectivePatentType: ReturnType<typeof resolveFilingApplicationType>,
  cwd: string,
  captionBindings: ReturnType<typeof captionBindingsFromEvidence>,
  draftDigest: string | undefined,
  profile: DeliveryProfile,
  stagedDocx: string,
) {
  const prepared = await prepareFigures(
    content.figures,
    work,
    options,
    signal,
    captionInImage,
    effectivePatentType,
    cwd,
    content.figureContents,
    captionBindings,
  )
  const contentPath = join(work, 'content.json')
  await writeFile(contentPath, JSON.stringify({
    ...content,
    figures: prepared.figures,
    source_figures: content.figures.map(path => resolve(cwd, path)),
  }, null, 2), 'utf8')
  const report = obj(await runEngine(options, join(getEngineDir(), 'build.py'), [
    '--spec', options.specPath,
    '--content', contentPath,
    '--template', options.templatePath,
    '--out', stagedDocx,
    '--abstract-min-font-size-mm', String(options.figureAbstractMinFontSizeMm ?? DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM),
    '--delivery-profile', profile,
    ...(draftDigest === undefined ? [] : ['--draft-digest', draftDigest]),
  ], cwd, signal), 'build 报告')
  const figureMetrics = report.figure_metrics === undefined ? undefined : parseFigureMetrics(report.figure_metrics)
  if (figureMetrics !== undefined) {
    const layoutIssues = figureLayoutIssues(figureMetrics)
    if (layoutIssues.length > 0) {
      throw new PatentFilingError(
        `成文落版度量不一致：${layoutIssues.join('；')}`,
        'filing_figure_layout_invalid',
      )
    }
  }
  const fontThreshold = options.figureAbstractMinFontSizeMm ?? DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM
  const fontEvaluation = evaluateAbstractFigureFont(figureMetrics, content.figures.length > 0, fontThreshold)
  if (profile === 'formal' && (fontEvaluation.status === 'below-minimum' || fontEvaluation.status === 'not-measured')) {
    throw new PatentFilingError(fontEvaluation.message, 'filing_figure_font_rejected')
  }
  const fontWarnings: string[] = []
  if (profile === 'review' && figureMetrics !== undefined
    && (fontEvaluation.status === 'below-minimum' || fontEvaluation.status === 'not-measured')) {
    fontWarnings.push(`摘要附图字号（review 待确认稿）：${fontEvaluation.message}`)
  }
  const preparedBindings = await Promise.all(prepared.figures.map(async (path, index) => ({
    figureNumber: index + 1,
    preparedRasterSha256: await fileFingerprint(path),
    preparedImage: inspectImageBytes(new Uint8Array(await readFile(path))),
  })))
  const abstractFigureNumber = content.figures.length > 0
    ? (content.abstractFigureIndex ?? 0) + 1
    : undefined
  const placements = figureMetrics === undefined
    ? undefined
    : completePlacementsFromMetrics(
      figureMetrics,
      preparedBindings.map(binding => binding.figureNumber),
      abstractFigureNumber,
    )
  const unmeasured = unmeasuredFromMetrics(figureMetrics ?? [], preparedBindings)
  const documentExpectations = expectationsFromBuildFigures({
    figures: preparedBindings,
    ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    ...(figureMetrics === undefined ? {} : { metrics: figureMetrics }),
    ...(unmeasured.length === 0 ? {} : { unmeasured }),
  })
  const stagedDelivery = await readBackDelivery(stagedDocx, prepared.figures, {
    expectedFigureNumbers: prepared.figures.map((_, index) => index + 1),
    imageCaptionFigureNumbers: prepared.captions
      .filter(caption => caption.status === 'passed')
      .map(caption => caption.figureNumber),
    precedingFigureOffset: prepared.figures.length > 0 ? 1 : 0,
    documentExpectations,
  })
  return {
    prepared,
    report,
    figureMetrics,
    fontWarnings,
    abstractFigureNumber,
    placements,
    documentExpectations,
    stagedDelivery,
  }
}

async function verifyComposedDelivery(
  stagedDocx: string,
  documentExpectations: DocumentFigureExpectations,
  options: ComposeFilingOptions,
  signal: AbortSignal,
  cwd: string,
  profile: DeliveryProfile,
  policy: ResolvedContentHygienePolicy,
  deliveryPdf: ComposeFilingInput['deliveryPdf'],
) {
  let verification: FilingVerifyResult
  const verifyOptions: VerifyEngineOptions = {
    subprocess: options.subprocess,
    ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
    specPath: options.specPath,
    templatePath: options.templatePath,
    timeoutMs: options.timeoutMs,
    deliveryProfile: profile,
    contentHygienePolicy: policy,
  }
  try {
    verification = await verifyFiling({
      docxPath: stagedDocx,
      documentFigureExpectations: documentExpectations,
    }, verifyOptions, signal, cwd)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new PatentFilingError(`成文产物验收无法完成：${reason}`, 'filing_verification_failed', { cause: error })
  }
  if (!verification.passed) {
    throw new PatentFilingError(
      `成文产物验收未通过（${verification.errors.length} 项）：${verification.errors.join('；')}`,
      'filing_verification_failed',
    )
  }
  const hygieneReport = verification.info.contentHygiene
  if (hygieneReport === undefined) {
    if (profile === 'formal') {
      throw new PatentFilingError(
        '成文产物验收报告缺少内容卫生扫描结果（info.contentHygiene），不能作为正式提交件交付',
        'filing_verification_failed',
      )
    }
  } else {
    if (hygieneReport.deliveryProfile !== profile) {
      throw new PatentFilingError(
        `成文产物验收报告的内容卫生档位为 ${hygieneReport.deliveryProfile}，与请求的 ${profile} 不一致`,
        'filing_verification_failed',
      )
    }
    if (hygieneReport.policyDigest !== policy.digest) {
      throw new PatentFilingError(
        `成文产物验收报告的内容卫生策略摘要为 ${hygieneReport.policyDigest}，与本次成文策略 ${policy.digest} 不一致`,
        'filing_verification_failed',
      )
    }
  }
  if (deliveryPdf !== undefined) {
    const currentPdfSha = await optionalFileFingerprint(deliveryPdf.path, '同时交付的 PDF')
    if (currentPdfSha !== deliveryPdf.sha256) {
      throw new PatentFilingError(
        `同时交付的 PDF 在成文期间发生变化：开始时 ${deliveryPdf.sha256}，验证时 ${currentPdfSha}`,
        'filing_verification_failed',
      )
    }
  }
  return { verification, hygieneReport }
}

async function composeManifestFigures(
  evidence: FigureEvidenceOutcome,
  preparedFigures: readonly string[],
) {
  const bindings = evidence.bindings ?? []
  const figures = []
  for (const binding of bindings) {
    const preparedFigure = preparedFigures[binding.figureIndex]
    /* v8 ignore if -- 绑定存在即草案同一下标有附图，prepareFigures 按同一顺序出件；类型系统看不出这条不变量。 */
    if (preparedFigure === undefined) {
      throw new PatentFilingError(
        `找不到图 ${String(binding.artifact.figureNumber)} 的入文位图`,
        'filing_figure_binding_failed',
      )
    }
    figures.push({
      figureNumber: binding.artifact.figureNumber,
      acceptanceRef: binding.acceptanceRef,
      artifactRef: binding.artifactRef,
      artifactDigest: binding.artifact.digests.artifactDigest,
      sourceFigureSha256: binding.sourceSha256,
      sourceFigureKind: binding.sourceKind,
      preparedRasterSha256: await fileFingerprint(preparedFigure),
      preparedImage: inspectImageBytes(new Uint8Array(await readFile(preparedFigure))),
      ...(binding.evidenceGrade === undefined ? {} : { evidenceGrade: binding.evidenceGrade }),
    })
  }
  return figures
}

/**
 * Run the professional composition and verification core with pre-resolved inputs.
 * The core accepts already available figure paths, evidence, and a staging directory;
 * it never resolves a case root, verifies case receipts, or writes the artifact index or final published paths.
 * @param input - Pre-resolved content, evidence, draft facts, and staging target.
 * @param options - Engine dependencies and professional options.
 * @param cwd - Working directory for relative figure paths and engine subprocesses.
 * @param signal - Caller cancellation signal.
 * @returns Staged DOCX, manifest, read-back facts, and result fields before publication.
 */
export async function composeFiling(
  input: ComposeFilingInput,
  options: ComposeFilingOptions,
  cwd: string,
  signal: AbortSignal,
): Promise<ComposedFiling> {
  const profile = input.deliveryProfile
  const content = validateContent(input.content)
  assertSafeOutputName(input.outputStem)
  if (input.captionInImage !== undefined && input.captionInImage.length !== content.figures.length) {
    throw new PatentFilingError(
      `captionInImage 有 ${String(input.captionInImage.length)} 项，附图有 ${String(content.figures.length)} 张：两数组长度必须一致`,
      'filing_figure_caption_mismatch',
    )
  }
  const policy = options.contentHygienePolicy ?? resolveContentHygienePolicy()
  const evidence = input.evidence
  assertEvidenceBindings(evidence)
  const effectivePatentType = resolveFilingApplicationType(input.draft, content, evidence)
  const captionBindings = captionBindingsFromEvidence(evidence)
  const draftDigest = input.draftDigest
  const filingReview = input.filingReview
  const signingReceiptRef = input.signingReceiptRef
  const pendingBibliographic = input.pendingBibliographic
  const preflight = input.preflight
  const preflightWarnings = [...input.preflightWarnings]
  const deliveryPdf = input.deliveryPdf
  const stagedDocx = join(input.stageDir, `${input.outputStem}.docx`)
  await mkdir(input.stageDir, { recursive: true })
  const work = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-'))
  try {
    const {
      prepared,
      report,
      figureMetrics,
      fontWarnings,
      abstractFigureNumber,
      placements,
      documentExpectations,
      stagedDelivery,
    } = await prepareComposedDelivery(
      content,
      work,
      options,
      signal,
      input.captionInImage,
      effectivePatentType,
      cwd,
      captionBindings,
      draftDigest,
      profile,
      stagedDocx,
    )
    // Validate the staged artifact before the orchestrator publishes it.
    const { verification, hygieneReport } = await verifyComposedDelivery(
      stagedDocx,
      documentExpectations,
      options,
      signal,
      cwd,
      profile,
      policy,
      deliveryPdf,
    )
    const figures = await composeManifestFigures(evidence, prepared.figures)
    const bindings = evidence.bindings ?? []
    let engineVersion: string | undefined
    const engineVersionRaw = report.engine_version
    if (engineVersionRaw !== undefined) {
      if (typeof engineVersionRaw !== 'string' || engineVersionRaw.length === 0) {
        throw new PatentFilingError('build 报告的 engine_version 必须是非空字符串')
      }
      engineVersion = engineVersionRaw
    }
    const allFiguresBound = bindings.length === prepared.figures.length
    const manifestsFigureNumbers = new Set(figures.map(figure => figure.figureNumber))
    const manifestAbstract = allFiguresBound && abstractFigureNumber !== undefined && manifestsFigureNumbers.has(abstractFigureNumber)
      ? abstractFigureNumber
      : undefined
    const manifestPlacements = allFiguresBound
      && placements !== undefined
      && placements.every(placement => manifestsFigureNumbers.has(placement.figureNumber))
      && manifestsFigureNumbers.size > 0
      ? placements
      : undefined
    const manifest = buildFigureDeliveryManifest({
      caseId: input.manifestCaseId,
      deliveryProfile: profile,
      figures,
      delivery: stagedDelivery,
      ...(deliveryPdf === undefined ? {} : { pdfSha256: deliveryPdf.sha256 }),
      ...(draftDigest === undefined ? {} : { draftDigest }),
      ...(input.filingReviewRef === undefined ? {} : { filingReviewRef: input.filingReviewRef }),
      ...(signingReceiptRef === undefined ? {} : { signingReceiptRef }),
      ...(pendingBibliographic.length === 0 ? {} : { pendingBibliographic }),
      ...(manifestAbstract === undefined ? {} : { abstractFigureNumber: manifestAbstract }),
      ...(manifestPlacements === undefined ? {} : { placements: manifestPlacements }),
      ...(engineVersion === undefined ? {} : { engineVersion }),
      verification: { passed: verification.passed, errors: verification.errors },
    })
    const manifestText = serializeFigureDeliveryManifest(manifest)
    const manifestSha256 = sha256Hex(manifestText)
    const hygieneWarnings: string[] = []
    if (hygieneReport !== undefined) {
      if (profile === 'review') {
        for (const term of hygieneReport.internalTraces) hygieneWarnings.push(`内容卫生（review 待确认稿）：内部痕迹未清除：${term}`)
        for (const term of hygieneReport.bodyPlaceholders) hygieneWarnings.push(`内容卫生（review 待确认稿）：正文占位未清除：${term}`)
      }
      for (const term of hygieneReport.effectSourceHints) hygieneWarnings.push(`效果来源提示：${term}`)
    }
    return {
      stagedDocxPath: stagedDocx,
      stagedDelivery,
      manifest,
      manifestText,
      manifestSha256,
      result: {
        figures: prepared.figures,
        deliveryProfile: profile,
        ...(draftDigest === undefined ? {} : { draftDigest }),
        ...(signingReceiptRef === undefined ? {} : { signingReceiptRef }),
        ...(pendingBibliographic.length === 0 ? {} : { pendingBibliographic: [...pendingBibliographic] }),
        sections: parseSections(report.sections ?? null),
        numberingTotal: num(report, 'numbering_total', 'build 报告'),
        upstreamNumberingSeen: num(report, 'upstream_numbering_seen', 'build 报告'),
        templateStyle: parseTemplateStyle(report.template_style ?? null),
        templateFingerprint: verification.templateFingerprint,
        warnings: [...prepared.warnings, ...evidence.warnings, ...preflightWarnings, ...fontWarnings, ...hygieneWarnings],
        ...(figureMetrics === undefined ? {} : { figureMetrics }),
        ...(preflight === undefined ? {} : { filingPreflight: preflight }),
        ...(filingReview === undefined ? {} : { filingReview }),
        ...(evidence.summary === undefined ? {} : { figureEvidence: evidence.summary }),
        ...(evidence.summaries === undefined ? {} : { figureEvidenceSummaries: [...evidence.summaries] }),
        ...(engineVersion === undefined ? {} : { engineVersion }),
        figureDeliveryManifestSha256: manifestSha256,
        ...(deliveryPdf === undefined ? {} : { pdfSha256: deliveryPdf.sha256 }),
        verification,
      },
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * 把内容模型成文为申请文件 .docx。
 * @param input - 成文请求。
 * @param options - 引擎依赖与覆盖。
 * @param cwd - 进程工作目录（解析相对输出目录用）。
 * @param signal - 调用方取消信号。
 * @returns 成文结果（含各节承载量、编号总数与模板指纹）。
 */
export async function buildFiling(
  input: BuildFilingInput,
  options: BuildEngineOptions,
  cwd: string,
  signal: AbortSignal,
): Promise<FilingBuildResult> {
  const profile: DeliveryProfile = input.deliveryProfile ?? 'review'
  const content = validateContent(input.content)
  assertSafeOutputName(input.outputName)
  if (input.captionInImage !== undefined && input.captionInImage.length !== content.figures.length) {
    throw new PatentFilingError(
      `captionInImage 有 ${String(input.captionInImage.length)} 项，附图有 ${String(content.figures.length)} 张：两数组长度必须一致`,
      'filing_figure_caption_mismatch',
    )
  }
  const formalInput = profile === 'formal' ? requireFormalBuildInput(input) : undefined
  const policy = options.contentHygienePolicy ?? resolveContentHygienePolicy()
  const figureGate: FigureEvidenceGate = profile === 'formal' ? 'error' : (options.figureEvidenceGate ?? 'error')
  const preflightGate: FilingPreflightGate = profile === 'formal' ? 'error' : (options.filingPreflightGate ?? 'warning')
  const evidence = await resolveFigureEvidence(input, { ...options, figureEvidenceGate: figureGate }, cwd, signal)
  assertEvidenceBindings(evidence)
  let preflight: FilingPreflightSummary | undefined
  let preflightWarnings: string[] = []
  let preflightInputs: FilingPreflightInputs | undefined
  if (input.draft !== undefined) {
    const provider = options.figureCapabilities?.()?.filingPreflight
    if (provider === undefined) {
      if (preflightGate === 'error') {
        throw new PatentFilingError(
          '正式提交预检需要 patentFigureCapabilities.filingPreflight 提供方；部署未接线。',
          'setup_required',
        )
      }
    } else {
      try {
        const caseDir = resolveCaseDir({ caseId: input.caseId }, options.workRoot, cwd, options.allowCasePath === true)
        const bindings = (evidence.bindings ?? []).map(binding => ({
          figureNumber: binding.artifact.figureNumber,
          artifactRef: binding.artifactRef,
          artifactDigest: binding.artifact.digests.artifactDigest,
        }))
        const resolved = await provider.resolveFigureInputs({
          ...(caseDir === undefined ? {} : { caseDir }),
          figureCount: input.content.figures.length,
          bindings,
        })
        const figures: readonly FigureAcceptanceRecord[] | undefined = evidence.acceptance?.figures
        const acceptanceRecord = figures?.[0]
        const acceptanceApplicationType = acceptanceRecord?.applicationType
          ?? acceptanceRecord?.reviewCriteria?.delivery?.patentType
        const inputs: FilingPreflightInputs = acceptanceApplicationType === undefined
          ? resolved
          : { ...resolved, acceptanceApplicationType }
        preflightInputs = inputs
        const report = provider.auditDraft({ draft: input.draft, inputs })
        const blockingViolations = report.violations.filter(violation => violation.blocking)
        const blockingNotAssessed = report.notAssessed.filter(item => item.blocking)
        const formalBlockingPassed = blockingViolations.length === 0 && blockingNotAssessed.length === 0
        if (report.formalBlockingPassed !== formalBlockingPassed) {
          throw new PatentFilingError(
            `成文预检报告的 formalBlockingPassed=${String(report.formalBlockingPassed)} 与逐项阻断结论（${String(blockingViolations.length + blockingNotAssessed.length)} 项）不一致`,
            'filing_preflight_failed',
          )
        }
        const texts = filingTextsFromDraft(input.draft)
        const expectedDraftDigest = draftTextsDigest({
          text: texts.text,
          claims: texts.claims,
          abstract: texts.abstract,
          title: input.draft.meta.title,
        })
        if (report.draftDigest !== expectedDraftDigest) {
          throw new PatentFilingError(
            `成文预检报告的草案摘要 ${report.draftDigest} 与当前草案文本投影 ${expectedDraftDigest} 不一致`,
            'filing_preflight_failed',
          )
        }
        preflight = {
          formalBlockingPassed,
          draftDigest: report.draftDigest,
          blockingViolations,
          blockingNotAssessed,
        }
        if (!formalBlockingPassed) {
          if (preflightGate === 'error') {
            throw new PatentFilingError(renderPreflightDenial(report), 'filing_preflight_rejected')
          }
          preflightWarnings = renderPreflightWarnings(report)
        }
      } catch (error) {
        if (error instanceof PatentFilingError) throw error
        throw new PatentFilingError(
          `成文预检失败：${error instanceof Error ? error.message : /* v8 ignore next -- 预检提供方只以 Error 拒绝 */ String(error)}`,
          'filing_preflight_failed',
          { cause: error },
        )
      }
    }
  } else if (preflightGate === 'error') {
    throw new PatentFilingError('严格成文预检需要提供 draft 受控草案', 'invalid_tool_input')
  }
  const draftDigestFor = (draft: SpecDraft): string => filingDraftProjectionDigest(
    filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), {
      ...(preflightInputs?.figureAnalysis === undefined ? {} : { figureAnalysis: preflightInputs.figureAnalysis }),
      ...(preflightInputs?.numeralTable === undefined ? {} : { numeralTable: preflightInputs.numeralTable }),
      figureEvidenceRefs: input.acceptanceRef === undefined ? [] : [input.acceptanceRef],
    }),
  )
  let draftDigest: string | undefined
  let filingReview: FilingReviewReport | undefined
  let signingReceiptRef: string | undefined
  if (formalInput !== undefined) {
    draftDigest = draftDigestFor(formalInput.draft)
    const verified = await verifyBuildFilingReview(input, options, cwd, formalInput.filingReviewRef, draftDigest)
    filingReview = verified.report
    assertFormalFilingReview(filingReview)
    signingReceiptRef = await verifyFormalSigningReceipt(
      formalInput.caseId,
      formalInput.signingReceiptRef,
      verified.caseDir,
      options,
      draftDigest,
    )
  } else {
    if (input.draft !== undefined) draftDigest = draftDigestFor(input.draft)
    if (input.filingReviewRef !== undefined) {
      filingReview = (await verifyBuildFilingReview(input, options, cwd, input.filingReviewRef, draftDigest ?? '')).report
    }
  }
  const pendingBibliographic = pendingBibliographicFields(input.draft, policy.policy)
  const outputDir = resolveOutputDir(input, cwd, {
    ...(options.workRoot === undefined ? {} : { workRoot: options.workRoot }),
    ...(options.outputRoot === undefined ? {} : { outputRoot: options.outputRoot }),
  })
  const stem = filingOutputStem(input.outputName, profile, draftDigest)
  const docxPath = join(outputDir, `${stem}.docx`)
  if (input.deliveryPdf !== undefined) {
    const expectedPdf = join(outputDir, `${stem}.pdf`)
    if (resolve(input.deliveryPdf) !== resolve(expectedPdf)) {
      throw new PatentFilingError(
        `同时交付的 PDF 必须与成品同目录同主干：期望 ${expectedPdf}，收到 ${input.deliveryPdf}；verify_patent_filing 只按同目录 PDF 复核`,
        'invalid_tool_input',
      )
    }
  }
  const deliveryPdf = input.deliveryPdf === undefined
    ? undefined
    : {
      path: input.deliveryPdf,
      sha256: await optionalFileFingerprint(input.deliveryPdf, '同时交付的 PDF'),
    }
  await mkdir(outputDir, { recursive: true })
  const stageDir = await mkdtemp(join(outputDir, '.dsh-filing-stage-'))
  try {
    const bindings = evidence.bindings ?? []
    const manifestCaseId = input.caseId ?? bindings[0]?.artifact.caseId ?? basename(outputDir)
    const composed = await composeFiling({
      content,
      deliveryProfile: profile,
      outputStem: stem,
      stageDir,
      ...(input.draft === undefined ? {} : { draft: input.draft }),
      ...(input.captionInImage === undefined ? {} : { captionInImage: input.captionInImage }),
      ...(deliveryPdf === undefined ? {} : { deliveryPdf }),
      evidence,
      ...(draftDigest === undefined ? {} : { draftDigest }),
      ...(filingReview === undefined ? {} : { filingReview }),
      ...(input.filingReviewRef === undefined ? {} : { filingReviewRef: input.filingReviewRef }),
      ...(signingReceiptRef === undefined ? {} : { signingReceiptRef }),
      pendingBibliographic,
      ...(preflight === undefined ? {} : { preflight }),
      preflightWarnings,
      manifestCaseId,
    }, {
      subprocess: options.subprocess,
      ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
      specPath: options.specPath,
      templatePath: options.templatePath,
      figureScale: options.figureScale,
      ...(options.captionGate === undefined ? {} : { captionGate: options.captionGate }),
      ...(options.chromePath === undefined ? {} : { chromePath: options.chromePath }),
      ...(options.figureAbstractMinFontSizeMm === undefined ? {} : { figureAbstractMinFontSizeMm: options.figureAbstractMinFontSizeMm }),
      timeoutMs: options.timeoutMs,
      contentHygienePolicy: policy,
    }, cwd, signal)
    let figureDeliveryRef: string | undefined
    let figureDeliveryRefs: string[] | undefined
    if (bindings.length > 0) {
      const caseDir = resolveCaseDir({ caseId: input.caseId }, options.workRoot, cwd, options.allowCasePath === true)
      /* v8 ignore next -- 绑定存在时验收引用可读，案卷目录已经解析成功；这里只防两个入口分叉。 */
      if (caseDir === undefined) {
        throw new PatentFilingError('无法解析案卷目录，不能写入内容寻址交付引用', 'filing_delivery_manifest_write_failed')
      }
      const deliveries = options.figureCapabilities?.()?.deliveries
      if (deliveries === undefined) {
        if (figureGate === 'error') {
          throw new PatentFilingError(
            '正式成文需要交付记录器来输出内容寻址交付引用；部署未接线 patentFigureCapabilities.deliveries。',
            'setup_required',
          )
        }
      } else {
        const refs: string[] = []
        try {
          for (const binding of bindings) {
            const recorded = await deliveries.record({
              caseDir,
              artifact: binding.artifact,
              docxSha256: composed.stagedDelivery.docxSha256,
              manifestText: composed.manifestText,
              ...(deliveryPdf === undefined ? {} : { pdfSha256: deliveryPdf.sha256 }),
            })
            refs.push(recorded.artifactRef)
          }
          figureDeliveryRefs = refs
          figureDeliveryRef = refs[0]
        } catch (error) {
          throw new PatentFilingError(
            /* v8 ignore next -- 交付记录器只以 Error 拒绝。 */
            `内容寻址交付引用无法写入：${error instanceof Error ? error.message : String(error)}`,
            error instanceof FigureCapabilityError ? error.code : 'filing_delivery_manifest_write_failed',
            { cause: error },
          )
        }
      }
    }
    const manifestPath = figureDeliveryManifestPath(docxPath)
    const previousDocx = existsSync(docxPath) ? await readFile(docxPath) : undefined
    await rename(composed.stagedDocxPath, docxPath)
    try {
      await writeFigureDeliveryManifest(manifestPath, composed.manifest)
    } catch (error) {
      const reason = error instanceof Error ? error.message : /* v8 ignore next -- fs 只以 Error 拒绝 */ String(error)
      try {
        if (previousDocx === undefined) {
          await rm(docxPath, { force: true })
        } else {
          await writeFileAtomic(docxPath, previousDocx, { mode: 0o644 })
        }
      } catch (restoreError) {
        throw new PatentFilingError(
          `交付记录无法写入 ${manifestPath}，且旧成品无法恢复（${docxPath}）：${reason}；恢复失败：${String(restoreError)}`,
          'filing_delivery_manifest_write_failed',
          { cause: error },
        )
      }
      throw new PatentFilingError(
        previousDocx === undefined
          ? `交付记录无法写入 ${manifestPath}，已删除本次成品（${docxPath}）：${reason}`
          : `交付记录无法写入 ${manifestPath}，已恢复旧成品（${docxPath}）：${reason}`,
        'filing_delivery_manifest_write_failed',
        { cause: error },
      )
    }
    return {
      ...composed.result,
      docxPath,
      deliveryManifestPath: manifestPath,
      ...(figureDeliveryRef === undefined ? {} : { figureDeliveryRef }),
      ...(figureDeliveryRefs === undefined ? {} : { figureDeliveryRefs }),
      verification: { ...composed.result.verification, docxPath },
    }
  } finally {
    await rm(stageDir, { recursive: true, force: true })
  }
}

/**
 * 写盘后读回 DOCX，核对每一项准备入文的位图确实嵌在文件里。
 *
 * 位图按 SHA-256 集合比对：内容相同的图可能被 DOCX 库去重，模板自带媒体也可能
 * 留下额外条目，因此只要求每张准备图都能在媒体中找到，不要求媒体数相等。
 * @param docxPath - 成品路径。
 * @param prepared - 准备入文的位图路径，按图序。
 * @returns 读回的文件摘要与媒体。
 * @throws PatentFilingError DOCX 不可读，或媒体缺少任一准备图时。
 */
async function readBackDelivery(
  docxPath: string,
  prepared: readonly string[],
  captionOptions: {
    readonly expectedFigureNumbers: readonly number[]
    readonly imageCaptionFigureNumbers: readonly number[]
    readonly precedingFigureOffset?: number
    readonly documentExpectations: DocumentFigureExpectations
  },
): Promise<DocxDelivery> {
  let delivery: DocxDelivery
  try {
    delivery = await readDocxDelivery(docxPath)
  } catch (error) {
    throw new PatentFilingError(
      `成品已写出（${docxPath}），但无法重新读取 DOCX 核对内嵌媒体：${error instanceof Error ? error.message : /* v8 ignore next -- readDocxDelivery 只抛 Error */ String(error)}`,
      'filing_docx_readback_failed',
      { cause: error },
    )
  }
  const embedded = new Set(delivery.media.map(entry => entry.sha256))
  const mediaImages = delivery.mediaImages
  const missing: string[] = []
  for (const path of prepared) {
    const digest = await fileFingerprint(path)
    if (embedded.has(digest)) continue
    const identity = inspectImageBytes(new Uint8Array(await readFile(path)))
    if (!mediaImages.some(entry => sameImagePixels(identity, entry.image))) missing.push(path)
  }
  if (missing.length > 0) {
    throw new PatentFilingError(
      `成品已写出（${docxPath}），但 DOCX 内嵌媒体与准备入文的附图不一致：${missing.join('、')}`,
      'filing_docx_media_mismatch',
    )
  }
  const captionIssues = validateDocxFigureCaptions(delivery, captionOptions)
  if (captionIssues.length > 0) {
    const duplicateDraw = captionIssues.some(issue => issue.code === 'caption-duplicate-draw')
    throw new PatentFilingError(
      `成品已写出（${docxPath}），但文档承载图号不符合要求：${captionIssues.map(issue => issue.message).join('；')}`,
      duplicateDraw ? 'filing_figure_caption_duplicate' : 'filing_figure_caption_invalid',
    )
  }
  const figureIssues = validateDocxFigures(delivery, captionOptions.documentExpectations)
  if (figureIssues.length > 0) {
    throw new PatentFilingError(
      `成品已写出（${docxPath}），但正文附图与落版期望不一致：${figureIssues.map(issue => issue.message).join('；')}`,
      'filing_docx_figures_invalid',
    )
  }
  return delivery
}

/**
 * 把附图源件准备成可入文的位图：`.svg` 先栅格化，其余按原位图使用。
 * @param figures - 内容模型里的附图路径，按图序。
 * @param work - 本次调用的临时目录。
 * @param options - 引擎依赖与覆盖。
 * @param signal - 调用方取消信号。
 * @param captionInImage - 逐图图号声明；见 {@link BuildFilingInput.captionInImage}。
 * @param patentType - 专利类型；实用新型遇位图/照片直接拒绝。
 * @returns 入文用的位图路径（顺序与输入一致）与图号核验提示。
 * @throws PatentFilingError 附图缺失、扩展名不支持、实用新型用了位图，或图号门禁在 error 档拒收时。
 */
async function prepareFigures(
  figures: readonly string[],
  work: string,
  options: BuildEngineOptions,
  signal: AbortSignal,
  captionInImage: readonly boolean[] | undefined,
  patentType: PatentType | undefined,
  cwd: string,
  figureContents?: readonly FigureContentIdentity[],
  captionBindings: ReadonlyMap<number, SvgCaptionBinding> = new Map(),
): Promise<{ figures: string[]; warnings: string[]; captions: readonly FigureCaptionEvidence[] }> {
  const rasters = figures.map(path => resolve(cwd, path))
  const missing = rasters.filter(path => !existsSync(path))
  if (missing.length > 0) {
    throw new PatentFilingError(`附图源件不存在：${missing.join('、')}`)
  }
  const svgs = rasters.filter(path => SVG_EXTENSIONS.has(extname(path).toLowerCase()))
  const unknown = rasters.filter((path) => {
    const ext = extname(path).toLowerCase()
    return !SVG_EXTENSIONS.has(ext) && !RASTER_EXTENSIONS.has(ext)
  })
  if (unknown.length > 0) {
    throw new PatentFilingError(
      `附图只接受 .svg 源件或 .png/.jpg/.jpeg 位图；无法处理：${unknown.join('、')}`,
    )
  }
  // 容器/照片门禁早于栅格化：容器不等同照片，实用新型缺线稿证据或照片例外在入文前拒绝。
  const warnings = await figureContainerWarnings(rasters, patentType, figureContents)
  // 单幅、全位图与多幅一视同仁：缺图号在这里暴露，早于一次栅格化与成文。
  const captionResult = await checkFigureCaptions(
    rasters,
    captionInImage,
    options.captionGate ?? 'warning',
    captionBindings,
  )
  warnings.push(...captionResult.warnings)
  if (svgs.length === 0) return { figures: rasters, warnings, captions: captionResult.captions }

  const outDir = join(work, 'figures')
  const argv: string[] = []
  for (const svg of svgs) argv.push('--svg-file', svg)
  argv.push('--out-dir', outDir, '--scale', String(options.figureScale))
  if (options.chromePath !== undefined) argv.push('--chrome', options.chromePath)
  const report = obj(
    await runEngine(options, join(getEngineDir(), 'render_figures.py'), argv, cwd, signal),
    'render_figures 报告',
  )
  const written = report.figures
  if (!Array.isArray(written)) throw new PatentFilingError('render_figures 报告缺少 figures')
  // 栅格化按 .svg 的出现顺序出件；把结果按原图序插回，非 .svg 的原样保留。
  let next = 0
  const prepared = rasters.map((path) => {
    if (!SVG_EXTENSIONS.has(extname(path).toLowerCase())) return path
    const replacement = written[next]
    next += 1
    if (typeof replacement !== 'string') {
      throw new PatentFilingError('render_figures 报告的 figures 少于输入的 .svg 张数')
    }
    return replacement
  })
  return { figures: prepared, warnings, captions: captionResult.captions }
}

/**
 * 解析并校验成文使用的申请类型。
 *
 * 草案、内容模型、artifact 的 PDIR 与验收记录声明的申请类型必须一致；冲突时
 * fail loud，不得静默采用较宽松的类型。全部未声明时返回 undefined（存量路径）。
 * @param input - 成文请求。
 * @param content - 已校验的内容模型。
 * @param evidence - 附图证据复核结果。
 * @returns 统一申请类型；全部来源均未声明时 undefined。
 * @throws PatentFilingError 任一来源之间申请类型冲突时。
 */
function resolveFilingApplicationType(
  draft: SpecDraft | undefined,
  content: FilingContent,
  evidence: FigureEvidenceOutcome,
): PatentType | undefined {
  const declared: { readonly origin: string; readonly type: PatentType }[] = []
  if (draft?.patentType !== undefined) declared.push({ origin: '草案 draft.patentType', type: draft.patentType })
  if (content.patentType !== undefined) declared.push({ origin: '内容模型 patentType', type: content.patentType })
  for (const binding of evidence.bindings ?? []) {
    if (binding.artifact.version === 2) {
      declared.push({
        origin: `图 ${String(binding.artifact.figureNumber)} 的 artifact PDIR applicationType`,
        type: binding.artifact.pdir.document.applicationType,
      })
    }
  }
  for (const record of evidence.acceptance?.figures ?? []) {
    if (record.applicationType !== undefined) {
      declared.push({ origin: '验收记录 applicationType', type: record.applicationType })
    }
    if (record.reviewCriteria?.delivery?.patentType !== undefined) {
      declared.push({
        origin: '验收记录 reviewCriteria.delivery.patentType',
        type: record.reviewCriteria.delivery.patentType,
      })
    }
  }
  const first = declared[0]
  if (first === undefined) return undefined
  const conflict = declared.find(entry => entry.type !== first.type)
  if (conflict !== undefined) {
    throw new PatentFilingError(
      `申请类型冲突：${first.origin}=${first.type}，${conflict.origin}=${conflict.type}；不得静默采用较宽松的类型`,
      'filing_application_type_conflict',
    )
  }
  return first.type
}

/**
 * 实用新型与发明的附图容器/照片规则。
 *
 * 分开识别容器与照片：`.png/.jpg/.jpeg` 文件或 SVG 内嵌 `<image>` 只证明位图
 * 容器，不等同照片；必须有 `figureContents` 的来源证据。`source=photo` 按申请类型
 * 处理（实用新型阻断，经确认的照片例外放行；发明只提示）；`source=line-art` 确认
 * 线稿；容器未确认时，实用新型因缺少线稿来源证据被拒，不伪称其为照片。
 * @param figures - 已解析的附图路径，按图序。
 * @param patentType - 专利类型；缺省时无法判断照片例外。
 * @param figureContents - 逐图内容、来源与用途标识。
 * @returns 提示文案。
 * @throws PatentFilingError 实用新型附图只有未确认容器或未获例外的照片时。
 */
async function figureContainerWarnings(
  figures: readonly string[],
  patentType: PatentType | undefined,
  figureContents: readonly FigureContentIdentity[] | undefined,
): Promise<string[]> {
  const warnings: string[] = []
  for (const [index, path] of figures.entries()) {
    const declaration = figureContents?.[index]
    const label = `图 ${String(index + 1)}（${path}）`
    const extension = extname(path).toLowerCase()
    const svgText = RASTER_EXTENSIONS.has(extension) ? undefined : await readFigureSvg(path)
    const container = svgText === undefined ? true : /<image\b/i.test(svgText.replace(/<!--[\s\S]*?-->/g, ''))
    if (svgText !== undefined && /<!--\s*(?:附图落版页|附图集拼版页|摘要附图：40×60 毫米版心)/.test(svgText)) {
      warnings.push(
        `附图 ${label} 是已落版页/摘要视图：成文会按模板实际版心重新嵌入，整页再缩会形成双重缩放；请传未落版的图形本体（如 target_office: "none" 的产物）`,
      )
    }
    const source = declaration?.source
    if (source === 'photo') {
      if (patentType === 'utility_model') {
        if (declaration?.photoExceptionConfirmed === true) {
          warnings.push(
            `照片例外已确认：${label}；按经确认的例外处理（《专利审查指南》第一部分第二章 7.3）`,
          )
          continue
        }
        throw new PatentFilingError(
          `实用新型附图不得使用照片：${label}；请改用表示产品形状、构造的线条图，或经确认照片例外后以 figureContents.photoExceptionConfirmed 标明（《专利审查指南》第一部分第二章 7.3(1)）`,
          'filing_utility_model_photo',
        )
      }
      if (patentType === 'invention') {
        warnings.push(`附图包含照片：${label}；发明申请允许仅在特殊情况下使用照片，请确认属于允许情形（《专利审查指南》第一部分第一章 4.3）`)
      } else {
        warnings.push(`未声明专利类型（draft.patentType），无法判断照片例外：${label}；实用新型不得使用照片`)
      }
      continue
    }
    if (!container || source === 'line-art') continue
    if (patentType === 'utility_model') {
      throw new PatentFilingError(
        `实用新型附图含位图容器：${label}；位图容器不等同照片，请补充线稿来源证据（figureContents.source=line-art/vector/cad-model）或经确认的照片例外（《专利审查指南》第一部分第二章 7.3(1)）`,
        'filing_raster_container_unverified',
      )
    }
    if (patentType === 'invention') {
      warnings.push(`附图包含位图容器：${label}；容器不等同照片，发明申请允许照片，但请确认线稿或照片适用性（《专利审查指南》第一部分第一章 4.3）`)
      continue
    }
    warnings.push(`未声明专利类型（draft.patentType），无法判断照片例外：${label}；位图容器不等同照片，实用新型不得使用照片`)
  }
  return warnings
}

/** 单幅附图的图号核验结果，带图号与期望图号。 */
type FigureCaptionEvidence = SvgCaptionCheckResult & {
  /** 期望图号。 */
  readonly figureNumber: number
  /** 期望图号文本。 */
  readonly expectedCaption: string
  /** 附图路径。 */
  readonly path: string
}

/**
 * Verify that evidence bindings match draft figure order without duplicates.
 * @param evidence - Pre-resolved figure evidence.
 * @throws PatentFilingError When a binding figure number is out of order or duplicated.
 */
function assertEvidenceBindings(evidence: FigureEvidenceOutcome): void {
  const boundIndexes = new Set<number>()
  for (const binding of evidence.bindings ?? []) {
    if (binding.artifact.figureNumber !== binding.figureIndex + 1 || boundIndexes.has(binding.figureIndex)) {
      throw new PatentFilingError(
        `附图验收绑定图号 ${String(binding.artifact.figureNumber)} 与草案图序 ${String(binding.figureIndex + 1)} 不一致`,
        'filing_figure_binding_failed',
      )
    }
    boundIndexes.add(binding.figureIndex)
  }
}

/**
 * 从附图证据复核结果构造逐图绑定与最终复核状态。
 * @param evidence - 附图证据复核结果。
 * @returns 图号到绑定状态的映射。
 */
function captionBindingsFromEvidence(evidence: FigureEvidenceOutcome): Map<number, SvgCaptionBinding> {
  const bindings = new Map<number, SvgCaptionBinding>()
  for (const summary of evidence.summaries ?? []) {
    const manualReviewVerified = summary.manualReview === 'approved'
      && !summary.issues.some(issue => issue.check === 'manual-review')
    bindings.set(summary.figureNumber, {
      figureNumber: summary.figureNumber,
      finalReviewPassed: manualReviewVerified,
      ...(summary.approvalReceiptRef === undefined ? {} : { reference: summary.approvalReceiptRef }),
    })
  }
  return bindings
}

/**
 * 读取一张 SVG 并判断图号证据；读取失败按成文错误报告。
 * @param path - SVG 路径。
 * @returns SVG 文本。
 * @throws PatentFilingError 读取失败时。
 */
async function readFigureSvg(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    /* v8 ignore next -- readFile 只以 Error 拒绝；非 Error 分支是防御性文案。 */
    const reason = error instanceof Error ? error.message : String(error)
    throw new PatentFilingError(
      `读取附图失败：${path}：${reason}`,
      'filing_figure_caption_unreadable',
      { cause: error },
    )
  }
}

/**
 * 核验每幅附图的图号证据与期望图号。
 *
 * `.svg` 检查可见图号、隐藏/裁切/重复与 metadata 转路径线索；位图与 `captionInImage` 只作
 * 来源声明，必须有绑定与最终图面复核才能放行。`captionGate` 为 `error` 时拒绝缺证据、
 * 不符或未评估的图；`warning` 记入提示；`off` 不检查。
 * @param figures - 已解析的附图路径，按图序。
 * @param declared - 逐图 `captionInImage` 来源声明。
 * @param gate - 核验档位。
 * @param bindings - 图号到验收绑定/最终复核状态的映射。
 * @returns 提示文案与逐图核验结果。
 * @throws PatentFilingError `gate` 为 `error` 且存在缺证据、不符或未评估的图时。
 */
async function checkFigureCaptions(
  figures: readonly string[],
  declared: readonly boolean[] | undefined,
  gate: FigureCaptionGate,
  bindings: ReadonlyMap<number, SvgCaptionBinding>,
): Promise<{ warnings: string[]; captions: FigureCaptionEvidence[] }> {
  if (gate === 'off') return { warnings: [], captions: [] }
  const warnings: string[] = []
  const captions: FigureCaptionEvidence[] = []
  const missingEvidence: string[] = []
  const invalid: string[] = []
  const unverified: string[] = []
  for (const [index, path] of figures.entries()) {
    const figureNumber = index + 1
    const expectedCaption = `图${String(figureNumber)}`
    const declaration = declared?.[index] === true
    const binding = bindings.get(figureNumber)
    const common = {
      expectedFigureNumber: figureNumber,
      captionInImage: declaration,
      ...(binding === undefined ? {} : { captionBinding: binding }),
    }
    let checked: SvgCaptionCheckResult
    if (RASTER_EXTENSIONS.has(extname(path).toLowerCase())) {
      checked = checkDeclaredCaptionEvidence(common)
    } else {
      checked = checkSvgCaptionEvidence(await readFigureSvg(path), common)
    }
    const evidence: FigureCaptionEvidence = { ...checked, figureNumber, expectedCaption, path }
    captions.push(evidence)
    if (checked.status === 'passed') continue
    const detail = checked.issues.map(issue => issue.message).join('；')
    if (checked.status === 'failed') {
      if (checked.issues.some(issue => issue.code === 'caption-missing')) {
        missingEvidence.push(path)
        warnings.push(`附图缺少图号证据（期望「${expectedCaption}」）：${path}；需在图内写入可见「${expectedCaption}」图号（data-dsh-role="caption"）并满足期望图号`)
      } else {
        invalid.push(`图 ${String(figureNumber)}（${path}）：${detail}`)
        warnings.push(`附图图号不符合要求（图 ${String(figureNumber)}）：${path}：${detail}`)
      }
      continue
    }
    const line = checked.issues.some(issue => issue.code === 'caption-declaration-missing')
      ? `位图无法核验图号：${path}；captionInImage 只表达来源声明，仍需绑定与最终图面复核确认期望图号「${expectedCaption}」`
      : `无法核验附图图号（图 ${String(figureNumber)}）：${path}：${detail}`
    unverified.push(line)
    warnings.push(line)
  }
  if (gate === 'error') {
    if (missingEvidence.length > 0) {
      throw new PatentFilingError(
        `附图缺少图号证据：${missingEvidence.join('、')}；需在图内写入可见「图N」图号（data-dsh-role="caption"）并满足期望图号，或由绑定与最终图面复核确认`,
        'filing_figure_caption_missing',
      )
    }
    if (invalid.length > 0) {
      throw new PatentFilingError(`附图图号不符合要求：${invalid.join('；')}`, 'filing_figure_caption_invalid')
    }
    if (unverified.length > 0) {
      throw new PatentFilingError(`附图图号未评估：${unverified.join('；')}`, 'filing_figure_caption_unverified')
    }
  }
  return { warnings, captions }
}

/**
 * 读取交付记录中的图号；记录不可读时返回 `[undefined]`，由核验报告记录问题。
 * @param docxPath - 成品路径，用于派生交付记录路径。
 * @returns 图号列表；v1 为单图，v2 为全部逐图绑定。
 */
async function deliveryFigureNumbers(docxPath: string): Promise<readonly number[] | undefined> {
  try {
    const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(docxPath))
    return manifest.version === 1
      ? [manifest.figureNumber]
      : manifest.figures.map(figure => figure.figureNumber)
  } catch {
    return undefined
  }
}

/**
 * 逐图核验交付路径并合并结论。
 * @param input - 验收输入。
 * @param options - 引擎设置与门禁。
 * @param cwd - 解析相对路径所用的基准目录。
 * @param signal - 调用方取消信号。
 * @returns 合并后的三态结论与逐条问题。
 * @throws PatentFilingError 门禁为 `error` 且任一图存在阻断问题时。
 */
async function verifyFigureDeliveries(
  input: VerifyFilingInput,
  options: VerifyEngineOptions,
  cwd: string,
  signal: AbortSignal,
): Promise<FigureDeliveryVerification> {
  const rawNumbers = input.figureNumber === undefined
    ? await deliveryFigureNumbers(input.docxPath)
    : [input.figureNumber]
  const numbers: readonly (number | undefined)[] = rawNumbers === undefined
    ? [undefined]
    : [...rawNumbers].sort((left, right) => left - right)
  const refs = input.figureDeliveryRefs ?? (input.figureDeliveryRef === undefined ? [] : [input.figureDeliveryRef])
  const results: FigureDeliveryVerification[] = []
  for (const [index, figureNumber] of numbers.entries()) {
    try {
      results.push(await verifyFigureDelivery({
        docxPath: input.docxPath,
        acceptanceRef: input.acceptanceRef as string,
        ...(refs[index] === undefined ? {} : { expectedDeliveryRef: refs[index] }),
        ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
        ...(figureNumber === undefined ? {} : { figureNumber }),
        cwd,
        ...(options.workRoot === undefined ? {} : { workRoot: options.workRoot }),
        gate: options.figureEvidenceGate ?? 'error',
        ...(options.figureCapabilities === undefined ? {} : { figureCapabilities: options.figureCapabilities }),
        ...(numbers.length > 1 ? { skipDocumentFigures: true } : {}),
      }, signal))
    } catch (error) {
      if (error instanceof PatentFilingError && figureNumber !== undefined) {
        throw new PatentFilingError(`图 ${String(figureNumber)}：${error.message}`, error.code, { cause: error })
      }
      throw error
    }
  }
  const first = results[0]
  /* v8 ignore if -- v2 记录要求非空 figures、v1 恒一项、显式图号恒一项，results 至少一项。 */
  if (first === undefined) {
    return { status: 'mismatch', acceptanceRef: input.acceptanceRef as string, issues: [{ code: 'reference-missing', message: '交付记录没有可核验的图' }] }
  }
  let merged: FigureDeliveryVerification = results.length === 1
    ? first
    : (() => {
      let mergedStatus: FigureDeliveryVerification['status'] = 'verified'
      if (results.some(result => result.status === 'mismatch')) {
        mergedStatus = 'mismatch'
      } else if (results.some(result => result.status === 'not_assessed')) {
        mergedStatus = 'not_assessed'
      }
      const grades = new Set(
        results.flatMap(result => result.evidenceGrade === undefined ? [] : [result.evidenceGrade]),
      )
      const onlyGrade = grades.size === 1 ? [...grades][0] : undefined
      return {
        status: mergedStatus,
        acceptanceRef: first.acceptanceRef,
        ...(onlyGrade === undefined ? {} : { evidenceGrade: onlyGrade }),
        ...(first.artifactRef === undefined ? {} : { artifactRef: first.artifactRef }),
        ...(first.docxSha256 === undefined ? {} : { docxSha256: first.docxSha256 }),
        ...(first.mediaCount === undefined ? {} : { mediaCount: first.mediaCount }),
        ...(first.deliveryArtifactRef === undefined ? {} : { deliveryArtifactRef: first.deliveryArtifactRef }),
        ...(first.deliveryManifestSha256 === undefined ? {} : { deliveryManifestSha256: first.deliveryManifestSha256 }),
        ...(first.pdfSha256 === undefined ? {} : { pdfSha256: first.pdfSha256 }),
        figureNumbers: numbers.filter((number): number is number => number !== undefined),
        issues: results.flatMap((result, index) => result.issues.map((issue: FigureDeliveryIssue) => ({
          ...issue,
          message: `图 ${String(numbers[index])}：${issue.message}`,
        }))),
      } satisfies FigureDeliveryVerification
    })()
  if (numbers.length > 1) {
    try {
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(input.docxPath))
      const delivery = await readDocxDelivery(input.docxPath)
      const documentIssues = documentFigureDeliveryIssues(manifest, delivery)
      if (documentIssues.length > 0) {
        const blockingDocument = documentIssues.filter(issue => issue.code !== 'not-assessed')
        merged = {
          ...merged,
          status: merged.status === 'mismatch' || blockingDocument.length > 0 ? 'mismatch' : 'not_assessed',
          issues: [...merged.issues, ...documentIssues],
        }
        if ((options.figureEvidenceGate ?? 'error') === 'error' && blockingDocument.length > 0) {
          throw new PatentFilingError(
            `附图交付正文核对未通过：${blockingDocument.map(issue => issue.message).join('；')}`,
            (blockingDocument[0] as FigureDeliveryIssue).code,
          )
        }
      }
    } catch (error) {
      /* v8 ignore else -- readFigureDeliveryManifest 与 readDocxDelivery 只以 PatentFilingError 拒绝。 */
      if (error instanceof PatentFilingError) {
        throw error
      } else {
        void error
      }
    }
  }
  const caseIssues = await caseCheckIssuesForVerify({
    input,
    options,
    cwd,
    signal,
  })
  if (caseIssues.length === 0) return merged
  const blocking = caseIssues.filter(issue => issue.code !== 'not-assessed')
  const nextStatus: FigureDeliveryVerification['status'] = merged.status === 'mismatch' || blocking.length > 0
    ? 'mismatch'
    : 'not_assessed'
  return {
    ...merged,
    status: nextStatus,
    issues: [...merged.issues, ...caseIssues],
  }
}

/**
 * 重算案级三项检查并比对验收记录。
 *
 * 交付核验与成文门禁共用同一案级复核服务：按验收文件的全部图号收集事实，不按
 * 首图或单图等级跳过；`error` 门禁下任一不一致、失败或未评估都拒绝，`warning`
 * 门禁下把问题并入交付核验问题列表。
 * @param args - 验收请求、引擎设置、基准目录与取消信号。
 * @returns 案级检查问题；无问题时为空数组。
 * @throws PatentFilingError 门禁为 `error` 且存在任一问题时。
 */
async function caseCheckIssuesForVerify(args: {
  readonly input: VerifyFilingInput
  readonly options: VerifyEngineOptions
  readonly cwd: string
  readonly signal: AbortSignal
}): Promise<FigureDeliveryIssue[]> {
  const gate = args.options.figureEvidenceGate ?? 'error'
  if (gate === 'off') return []
  const caseDir = resolveCaseDir(
    { caseId: args.input.caseId },
    args.options.workRoot,
    args.cwd,
    args.options.allowCasePath === true,
  )
  if (caseDir === undefined) return []
  const providers = args.options.figureCapabilities?.()
  if (providers === undefined) return []
  args.signal.throwIfAborted()
  const verifier = providers.caseChecks
  if (verifier === undefined) {
    const message = `附图证据门禁：部署未发布 patentFigureCapabilities.caseChecks，验收 ${args.input.acceptanceRef as string} 无法重算案级检查`
    if (gate === 'error') throw new PatentFilingError(message, 'setup_required')
    return [{ code: 'setup_required', message }]
  }
  let result
  try {
    result = await verifier.verify({
      caseDir,
      acceptanceRef: args.input.acceptanceRef as string,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const issue: FigureDeliveryIssue = {
      code: error instanceof FigureCapabilityError ? error.code : 'case-check-failed',
      message: `案级检查重算失败：${message}`,
    }
    if (gate === 'error') throw new PatentFilingError(issue.message, issue.code, { cause: error })
    return [issue]
  }
  const issues: FigureDeliveryIssue[] = result.issues.map(issue => ({
    code: issue.code,
    message: `案级检查 ${issue.check}：${issue.message}`,
  }))
  const [rejection] = issues
  if (rejection !== undefined && gate === 'error') {
    throw new PatentFilingError(`附图案级检查未通过核验：${issues.map(issue => issue.message).join('；')}`, rejection.code)
  }
  return issues
}

/**
 * 对成品 .docx 跑体例与内容断言。
 * @param input - 验收请求。
 * @param options - 引擎依赖与覆盖。
 * @param signal - 调用方取消信号。
 * @param cwd - 解析相对路径与引擎工作目录所用的基准目录。
 * @returns 验收结果：`passed` 为假时 `errors` 逐条列出未通过的断言。
 */
export async function verifyFiling(
  input: VerifyFilingInput,
  options: VerifyEngineOptions,
  signal: AbortSignal,
  cwd: string = process.cwd(),
): Promise<FilingVerifyResult> {
  const docxPath = resolve(cwd, input.docxPath)
  if (!existsSync(docxPath)) {
    throw new PatentFilingError(`待验收文件不存在：${docxPath}`)
  }
  let expectations = input.documentFigureExpectations
  if (expectations === undefined) {
    const manifestPath = figureDeliveryManifestPath(docxPath)
    if (existsSync(manifestPath)) {
      try {
        expectations = expectationsFromManifest(await readFigureDeliveryManifest(manifestPath))
      } catch {
        // 交付记录不可读由交付核验报告；这里不阻止 verify.py 做其余断言。
        expectations = undefined
      }
    }
  }
  const report = await runVerifyEngine(options, [
    '--spec', options.specPath,
    '--docx', docxPath,
    '--template', options.templatePath,
  ], cwd, signal, expectations)
  const errors = report.errors
  if (!Array.isArray(errors) || errors.some(entry => typeof entry !== 'string')) {
    throw new PatentFilingError('verify 报告的 errors 不是字符串数组')
  }
  const figureDelivery = input.acceptanceRef === undefined
    ? undefined
    : await verifyFigureDeliveries(input, options, cwd, signal)
  return {
    passed: report.passed === true,
    errors: errors as string[],
    docxPath,
    templateFingerprint: await fileFingerprint(options.templatePath),
    info: parseVerifyInfo(report.info ?? null),
    ...(figureDelivery === undefined ? {} : { figureDelivery }),
  }
}
