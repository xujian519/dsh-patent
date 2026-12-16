/**
 * 引擎调用：经 `ctx.subprocess` 运行随包 Python 脚本，并把标准输出解析成报告。
 *
 * 退出码与结果分开判读：引擎在断言不通过时以非零码结束，同时仍打印完整 JSON ——
 * 那是**成功的领域结果**（成品不合格），不是基础设施失败。只有标准输出无法解析成
 * JSON 时才抛错，并在消息里带上退出码与 stderr 尾巴。
 * @module @deepseek-ai/dsh-patent-filing/filing/engine
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import {
  assertDeliverableName,
  isJsonRecord,
  resolvePatentOutputDir,
  startSpawnDeadline,
} from '@deepseek-ai/dsh-patent-core'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  FigureCapabilityError,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureCapabilityProviders,
  FilingPreflightInputs,
  FilingPreflightReport,
  FilingReviewReport,
  PatentType,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM, PatentFilingError } from '../types.ts'
import type {
  FilingBuildResult,
  FilingContent,
  FilingVerifyResult,
  FigureCaptionGate,
  FigureDeliveryIssue,
  FigureDeliveryVerification,
  FigureEvidenceGate,
  FilingPreflightGate,
  FilingPreflightSummary,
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
import { verifyFigureDelivery } from './delivery-verification.ts'
import { resolveCaseDir } from './case-dir.ts'
import { readDocxDelivery } from './docx-media.ts'
import type { DocxDelivery } from './docx-media.ts'
import { resolveFigureEvidence } from './figure-evidence.ts'
import { requirePython } from './python.ts'
import { svgHasCaptionEvidence } from './svg-caption.ts'
import { validateContent } from './content.ts'
import { filingTextsFromDraft } from './fromDraft.ts'
import { parseFigureMetrics } from './figure-metrics.ts'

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
  /** 摘要附图纸面字号部署阈值（毫米）；缺省 1.0。 */
  figureAbstractMinFontSizeMm?: number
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
}

/** 一次成文请求。 */
export interface BuildFilingInput {
  /** 结构化内容模型。 */
  content: FilingContent
  /** 输出文件名主干（不含扩展名）。 */
  outputName: string
  /**
   * 案号。与 `workRoot` 一起选定案卷目录。未传 `outputDir` 时，成品写在该案卷目录的 `04-撰写/`。
   */
  caseId?: string
  /** 显式输出目录。优先于案卷目录；真实位置必须留在工作目录内。 */
  outputDir?: string
  /**
   * 逐图声明该图已有图号，与 `content.figures` 等长；`true` 表示跳过图内证据检查。
   * 位图无法核验，缺声明时只给提示；`.svg` 缺证据时按 `captionGate` 提示或拒绝。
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
  return {
    ...base,
    template: {
      sections: num(templateNode, 'sections', 'info.template'),
      sizes_pt: numbers(templateNode.sizes_pt ?? null, 'info.template.sizes_pt'),
      line_spacings: numbers(templateNode.line_spacings ?? null, 'info.template.line_spacings'),
    },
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
  preflightInputs: FilingPreflightInputs | undefined,
  receiptRef: string,
): Promise<FilingReviewReport> {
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
  const projection = filingDraftProjectionFromDraft(input.draft, filingTextsFromDraft(input.draft), {
    ...(preflightInputs?.figureAnalysis === undefined ? {} : { figureAnalysis: preflightInputs.figureAnalysis }),
    ...(preflightInputs?.numeralTable === undefined ? {} : { numeralTable: preflightInputs.numeralTable }),
    figureEvidenceRefs: input.acceptanceRef === undefined ? [] : [input.acceptanceRef],
  })
  try {
    return await verifier.verify({
      caseDir,
      receiptRef,
      caseId: input.caseId,
      draftDigest: filingDraftProjectionDigest(projection),
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    })
  } catch (error) {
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
  const content = validateContent(input.content)
  assertSafeOutputName(input.outputName)
  if (input.captionInImage !== undefined && input.captionInImage.length !== content.figures.length) {
    throw new PatentFilingError(
      `captionInImage 有 ${String(input.captionInImage.length)} 项，附图有 ${String(content.figures.length)} 张：两数组长度必须一致`,
      'filing_figure_caption_mismatch',
    )
  }
  const outputDir = resolveOutputDir(input, cwd, {
    ...(options.workRoot === undefined ? {} : { workRoot: options.workRoot }),
    ...(options.outputRoot === undefined ? {} : { outputRoot: options.outputRoot }),
  })
  await mkdir(outputDir, { recursive: true })
  const docxPath = join(outputDir, `${input.outputName}.docx`)
  if (input.deliveryPdf !== undefined) {
    const expectedPdf = join(outputDir, `${input.outputName}.pdf`)
    if (resolve(input.deliveryPdf) !== resolve(expectedPdf)) {
      throw new PatentFilingError(
        `同时交付的 PDF 必须与成品同目录同主干：期望 ${expectedPdf}，收到 ${input.deliveryPdf}；verify_patent_filing 只按同目录 PDF 复核`,
        'invalid_tool_input',
      )
    }
  }
  const pdfSha256 = input.deliveryPdf === undefined
    ? undefined
    : await optionalFileFingerprint(input.deliveryPdf, '同时交付的 PDF')
  const evidence = await resolveFigureEvidence(input, options, cwd, signal)
  let preflight: FilingPreflightSummary | undefined
  let preflightWarnings: string[] = []
  let preflightInputs: FilingPreflightInputs | undefined
  if (input.draft !== undefined) {
    const gate = options.filingPreflightGate ?? 'warning'
    const provider = options.figureCapabilities?.()?.filingPreflight
    if (provider === undefined) {
      if (gate === 'error') {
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
        const inputs = await provider.resolveFigureInputs({
          ...(caseDir === undefined ? {} : { caseDir }),
          figureCount: input.content.figures.length,
          bindings,
        })
        preflightInputs = inputs
        const report = provider.auditDraft({ draft: input.draft, inputs })
        preflight = {
          formalBlockingPassed: report.formalBlockingPassed,
          draftDigest: report.draftDigest,
          blockingViolations: report.violations.filter(violation => violation.blocking),
          blockingNotAssessed: report.notAssessed.filter(item => item.blocking),
        }
        if (!report.formalBlockingPassed) {
          if (gate === 'error') {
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
  } else if (options.filingPreflightGate === 'error') {
    throw new PatentFilingError('严格成文预检需要提供 draft 受控草案', 'invalid_tool_input')
  }
  const filingReview = input.filingReviewRef === undefined
    ? undefined
    : await verifyBuildFilingReview(input, options, cwd, preflightInputs, input.filingReviewRef)
  let figureDeliveryRef: string | undefined
  let figureDeliveryRefs: string[] | undefined
  let figureDeliveryManifestSha256: string | undefined

  const work = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-'))
  try {
    const prepared = await prepareFigures(content.figures, work, options, signal, input.captionInImage, content.patentType, cwd)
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
      '--out', docxPath,
      '--abstract-min-font-size-mm', String(options.figureAbstractMinFontSizeMm ?? DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM),
    ], cwd, signal), 'build 报告')
    // 给出验收引用时，写盘后重新打开实际 DOCX：引擎报告的是“打算写什么”，这里核对
    // “盘上实际有什么”，并把结果固化成交付记录供最终核验重读。
    const delivery = input.acceptanceRef === undefined
      ? undefined
      : await readBackDelivery(docxPath, prepared.figures)
    const bindings = evidence.bindings ?? []
    const firstBinding = bindings[0]
    if (delivery !== undefined && firstBinding !== undefined) {
      const figures = []
      for (const binding of bindings) {
        const preparedFigure = prepared.figures[binding.figureIndex]
        /* v8 ignore if -- 绑定存在即草案同一下标有附图，prepareFigures 按同一顺序出件；类型系统看不出这条不变量。 */
        if (preparedFigure === undefined) {
          throw new PatentFilingError(
            `成品已写出（${docxPath}），但找不到图 ${String(binding.artifact.figureNumber)} 的入文位图`,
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
        })
      }
      const manifestPath = figureDeliveryManifestPath(docxPath)
      const manifest = buildFigureDeliveryManifest({
        caseId: firstBinding.artifact.caseId,
        figures,
        delivery,
        ...(pdfSha256 === undefined ? {} : { pdfSha256 }),
      })
      const manifestText = serializeFigureDeliveryManifest(manifest)
      try {
        await writeFigureDeliveryManifest(manifestPath, manifest)
      } catch (error) {
        throw new PatentFilingError(
          `成品已写出（${docxPath}），但交付记录无法写入 ${manifestPath}：${error instanceof Error ? error.message : /* v8 ignore next -- fs 只以 Error 拒绝 */ String(error)}`,
          'filing_delivery_manifest_write_failed',
          { cause: error },
        )
      }
      const caseDir = resolveCaseDir({ caseId: input.caseId }, options.workRoot, cwd, options.allowCasePath === true)
      /* v8 ignore next -- 验收引用可读时案卷目录已经解析成功；这里只防两个入口分叉。 */
      if (caseDir === undefined) {
        throw new PatentFilingError('无法解析案卷目录，不能写入内容寻址交付引用', 'filing_delivery_manifest_write_failed')
      }
      const deliveries = options.figureCapabilities?.()?.deliveries
      if (deliveries === undefined) {
        if ((options.figureEvidenceGate ?? 'error') === 'error') {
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
              docxSha256: delivery.docxSha256,
              manifestText,
              ...(pdfSha256 === undefined ? {} : { pdfSha256 }),
            })
            refs.push(recorded.artifactRef)
            figureDeliveryManifestSha256 ??= recorded.manifestSha256
          }
          figureDeliveryRefs = refs
          figureDeliveryRef = refs[0]
        } catch (error) {
          throw new PatentFilingError(
            /* v8 ignore next -- 交付记录器只以 Error 拒绝。 */
            `成品已写出（${docxPath}），但内容寻址交付引用无法写入：${error instanceof Error ? error.message : String(error)}`,
            error instanceof FigureCapabilityError ? error.code : 'filing_delivery_manifest_write_failed',
            { cause: error },
          )
        }
      }
    }
    // 成品写好后立刻验收：分节是否承载内容、页眉、编号连续性、图序这些静默缺陷
    // 只有引擎读得出，等模型记得再调 verify_patent_filing 就会漏出。
    let verification: FilingVerifyResult
    try {
      verification = await verifyFiling({ docxPath }, options, signal, cwd)
    } catch (error) {
      // 成品已落盘；验收无法完成时调用方必须知道盘上有这份文件，否则会当成没写成。
      const reason = error instanceof Error ? error.message : String(error)
      throw new PatentFilingError(`成品已写出（${docxPath}），但验收无法完成：${reason}`, 'filing_verification_failed', { cause: error })
    }
    return {
      docxPath,
      figures: prepared.figures,
      sections: parseSections(report.sections ?? null),
      numberingTotal: num(report, 'numbering_total', 'build 报告'),
      upstreamNumberingSeen: num(report, 'upstream_numbering_seen', 'build 报告'),
      templateStyle: parseTemplateStyle(report.template_style ?? null),
      // 验收已经算过同一份模板的指纹，不再读第二遍。
      templateFingerprint: verification.templateFingerprint,
      warnings: [...prepared.warnings, ...evidence.warnings, ...preflightWarnings],
      ...(report.figure_metrics === undefined ? {} : { figureMetrics: parseFigureMetrics(report.figure_metrics) }),
      ...(preflight === undefined ? {} : { filingPreflight: preflight }),
      ...(filingReview === undefined ? {} : { filingReview }),
      ...(evidence.summary === undefined ? {} : { figureEvidence: evidence.summary }),
      ...(evidence.summaries === undefined ? {} : { figureEvidenceSummaries: [...evidence.summaries] }),
      ...(figureDeliveryRef === undefined ? {} : { figureDeliveryRef }),
      ...(figureDeliveryRefs === undefined ? {} : { figureDeliveryRefs }),
      ...(figureDeliveryManifestSha256 === undefined ? {} : { figureDeliveryManifestSha256 }),
      ...(pdfSha256 === undefined ? {} : { pdfSha256 }),
      verification,
    }
  } finally {
    await rm(work, { recursive: true, force: true })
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
async function readBackDelivery(docxPath: string, prepared: readonly string[]): Promise<DocxDelivery> {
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
  const missing: string[] = []
  for (const path of prepared) {
    if (!embedded.has(await fileFingerprint(path))) missing.push(path)
  }
  if (missing.length > 0) {
    throw new PatentFilingError(
      `成品已写出（${docxPath}），但 DOCX 内嵌媒体与准备入文的附图不一致：${missing.join('、')}`,
      'filing_docx_media_mismatch',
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
): Promise<{ figures: string[]; warnings: string[] }> {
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
  // 照片门禁早于栅格化：实用新型的附图必须是线稿，位图在入文前就拒绝。
  const warnings = photoWarnings(rasters, patentType)
  // 单幅、全位图与多幅一视同仁：缺图号在这里暴露，早于一次栅格化与成文。
  warnings.push(...await checkFigureCaptions(rasters, captionInImage, options.captionGate ?? 'warning'))
  if (svgs.length === 0) return { figures: rasters, warnings }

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
  return { figures: prepared, warnings }
}

/**
 * 实用新型的照片/位图禁令。
 *
 * 《专利审查指南》第一部分第二章 7.3(1) 要求实用新型附图表示产品的形状、构造，
 * 照片与位图表达不了结构特征。发明申请允许位图，未声明类型时只提示、不阻断——
 * 存量草案不传 `patentType`，不能因此拒收。
 * @param figures - 已解析的附图路径，按图序。
 * @param patentType - 专利类型；缺省时无法判断照片例外。
 * @returns 提示文案。
 * @throws PatentFilingError 实用新型且存在位图时。
 */
function photoWarnings(figures: readonly string[], patentType: PatentType | undefined): string[] {
  const bitmaps = figures.filter(path => RASTER_EXTENSIONS.has(extname(path).toLowerCase()))
  if (bitmaps.length === 0) return []
  if (patentType === 'utility_model') {
    throw new PatentFilingError(
      `实用新型附图不得使用照片或位图：${bitmaps.join('、')}；请提交表示产品形状、构造的线稿（《专利审查指南》第一部分第二章 7.3(1)）`,
      'filing_utility_model_photo',
    )
  }
  if (patentType === 'invention') {
    return [`附图包含位图/照片：${bitmaps.join('、')}；发明申请允许，改为实用新型时必须替换为线稿`]
  }
  return [`未声明专利类型（draft.patentType），无法判断照片例外：${bitmaps.join('、')}；实用新型不得使用位图`]
}

/** 读取一张 SVG 并判断图号证据；读取失败按成文错误报告。 */
async function readCaptionEvidence(path: string): Promise<boolean> {
  try {
    return svgHasCaptionEvidence(await readFile(path, 'utf8'))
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
 * 核验每幅附图的图号证据。
 *
 * 位图无法读取图内文字，缺逐图声明时只提示；`.svg` 缺证据时按档位提示或拒绝。
 * 声明为 `true` 的图跳过检查。
 * @param figures - 已解析的附图路径，按图序。
 * @param declared - 逐图声明，与 `figures` 等长。
 * @param gate - 核验档位。
 * @returns 提示文案。
 * @throws PatentFilingError `gate` 为 `error` 且存在缺证据的 `.svg` 时。
 */
async function checkFigureCaptions(
  figures: readonly string[],
  declared: readonly boolean[] | undefined,
  gate: FigureCaptionGate,
): Promise<string[]> {
  if (gate === 'off') return []
  const undecidable: string[] = []
  const missingEvidence: string[] = []
  for (const [index, path] of figures.entries()) {
    if (declared?.[index] === true) continue
    if (RASTER_EXTENSIONS.has(extname(path).toLowerCase())) {
      undecidable.push(path)
      continue
    }
    if (!(await readCaptionEvidence(path))) missingEvidence.push(path)
  }
  const warnings = undecidable.map(
    path => `位图无法核验图号：${path}；如该图已有图号，请用 captionInImage 逐图声明`,
  )
  if (missingEvidence.length > 0) {
    const detail = `附图缺少图号证据：${missingEvidence.join('、')}`
      + '；需在图内写入可见「图N」图号（data-dsh-role="caption"）或 data-dsh-caption，也可用 captionInImage 逐图声明'
    if (gate === 'error') throw new PatentFilingError(detail, 'filing_figure_caption_missing')
    warnings.push(detail)
  }
  return warnings
}

/**
 * 读取交付记录中的图号；记录不可读时返回 `[undefined]`，由核验报告记录问题。
 * @param docxPath - 成品路径，用于派生交付记录路径。
 * @returns 图号列表；v1 为单图，v2 为全部逐图绑定。
 */
async function deliveryFigureNumbers(docxPath: string): Promise<(number | undefined)[]> {
  try {
    const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(docxPath))
    return manifest.version === 2 ? manifest.figures.map(figure => figure.figureNumber) : [manifest.figureNumber]
  } catch {
    return [undefined]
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
  const numbers = input.figureNumber === undefined
    ? await deliveryFigureNumbers(input.docxPath)
    : [input.figureNumber]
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
  if (results.length === 1) return first
  let status: FigureDeliveryVerification['status'] = 'verified'
  if (results.some(result => result.status === 'mismatch')) {
    status = 'mismatch'
  } else if (results.some(result => result.status === 'not_assessed')) {
    status = 'not_assessed'
  }
  const grades = new Set(
    results.flatMap(result => result.evidenceGrade === undefined ? [] : [result.evidenceGrade]),
  )
  const onlyGrade = grades.size === 1 ? [...grades][0] : undefined
  return {
    status,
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
  }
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
  const report = obj(await runEngine(options, join(getEngineDir(), 'verify.py'), [
    '--spec', options.specPath,
    '--docx', docxPath,
    '--template', options.templatePath,
  ], cwd, signal), 'verify 报告')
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
