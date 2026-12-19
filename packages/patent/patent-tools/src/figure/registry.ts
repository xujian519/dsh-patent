/**
 * 附图类型注册表：规范 id、旧工具名别名、稳定排序与申请类型规则裁剪。
 *
 * 规范 id 只来自 `DRAWING_TYPE_IDS`；旧工具名作为别名登记，解析结果始终是规范
 * id。`dot.raw` 与 `template.generic` 是兼容投影项，标记 `escapeHatch`，新案
 * 规划（`planning: true`）不得返回它们。
 *
 * 申请类型的附图规则差异（照片、仅曲线图、形状构造附图）也由本模块持有：
 * 调用方查询 {@link drawingRuleSet} 或 {@link figureRuleVerdict}，不再在交付复核
 * 或规划代码里散落 `patentType === 'utility_model'`。外观设计不在 `PatentType`
 * 内，另行立项。
 *
 * `resolve()` 是纯函数：不读模型、不做 I/O、不依赖调用顺序；`list()` 按 id 的
 * UTF-16 码元升序返回同一序列。注册表语义变化时递增
 * {@link DRAWING_TYPE_REGISTRY_VERSION}，该版本进入 artifact 的 `typeRef`。
 * @module @deepseek-ai/dsh-patent-tools/figure/registry
 */

import type {
  DrawingTypeId,
  FigureCheckStatus,
  FigureContentIdentity,
  FigureContentKind,
  FigureSourceKind,
  PatentType,
} from '@deepseek-ai/dsh-patent-core'
import { DRAWING_TYPE_IDS } from './drawing-type.ts'
import type { BuiltinDrawingTypeId } from './drawing-type.ts'

/**
 * 注册表版本；图型集合、别名、escape hatch 归属或申请类型规则变化时递增。
 *
 * 版本进入 `DrawingTypeRef.registryVersion` 与 `typeRef.digest`，使旧 artifact
 * 的图型解释在注册表变化后不再被静默沿用。版本 2 加入申请类型规则裁剪。
 */
export const DRAWING_TYPE_REGISTRY_VERSION = 2

/** 当前支持裁剪附图规则的申请类型；外观设计不在本期。 */
export const APPLICATION_TYPES = ['invention', 'utility_model'] as const satisfies readonly PatentType[]

/**
 * 判断一个 JSON 值是否是受支持的申请类型。
 * @param value - 待判断的值。
 * @returns 是 `invention` 或 `utility_model` 时为 true。
 */
export function isApplicationType(value: unknown): value is PatentType {
  return APPLICATION_TYPES.some(type => type === value)
}

/** 受申请类型裁剪的附图规则 id；与交付复核的 `check` 标识对齐。 */
export type FigureRuleId =
  | 'figure-photo'
  | 'figure-plot-only'
  | 'figure-shape-structure'

/** 规则结论：允许、提示级复核或阻断。 */
export type FigureRuleVerdict = 'allowed' | 'advisory' | 'blocking'

/** 一个申请类型的附图规则裁剪。 */
export type DrawingRuleSet = {
  /** 规则所属的申请类型。 */
  readonly applicationType: PatentType
  /** 每个规则在本申请类型下的结论。 */
  readonly rules: Readonly<Record<FigureRuleId, FigureRuleVerdict>>
}

/** 发明与实用新型的规则差异；键集合由 `PatentType` 约束。 */
const RULE_SETS: Readonly<Record<PatentType, DrawingRuleSet>> = {
  invention: {
    applicationType: 'invention',
    rules: {
      // 照片只在特殊情况下允许；是否属于特例由代理师复核。
      'figure-photo': 'advisory',
      // 曲线图可以表达发明要解决的技术效果。
      'figure-plot-only': 'allowed',
      // 仅在理解发明需要时必须有附图；形状构造图缺失交人工复核。
      'figure-shape-structure': 'advisory',
    },
  },
  utility_model: {
    applicationType: 'utility_model',
    rules: {
      // 实用新型附图须表示产品的形状、构造（指南第一部分第二章 7.3）。
      'figure-photo': 'blocking',
      // 不得仅有表示效果、性能的附图（7.3(10)）。
      'figure-plot-only': 'blocking',
      'figure-shape-structure': 'blocking',
    },
  },
}

/**
 * 取一个申请类型的规则裁剪。
 * @param applicationType - `invention` 或 `utility_model`。
 * @returns 该申请类型的规则集合；对象只读，调用方修改不影响注册表。
 */
export function drawingRuleSet(applicationType: PatentType): DrawingRuleSet {
  return RULE_SETS[applicationType]
}

/**
 * 查询单条规则在指定申请类型下的结论。
 * @param applicationType - `invention` 或 `utility_model`。
 * @param rule - 规则 id。
 * @returns `allowed`、`advisory` 或 `blocking`。
 */
export function figureRuleVerdict(applicationType: PatentType, rule: FigureRuleId): FigureRuleVerdict {
  return RULE_SETS[applicationType].rules[rule]
}

/** 内容类别词表；与 `FigureContentKind` 一致。 */
const FIGURE_CONTENT_KINDS: ReadonlySet<string> = new Set([
  'structure', 'circuit', 'effect', 'process', 'schematic', 'appearance', 'unknown',
])

/** 来源类别词表；与 `FigureSourceKind` 一致。 */
const FIGURE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'cad-model', 'vector', 'line-art', 'raster-container', 'photo', 'unknown',
])

/**
 * 判断值是否为受支持的内容类别。
 * @param value - 待判断的值。
 * @returns 是已登记内容类别时为 true。
 */
export function isFigureContentKind(value: unknown): value is FigureContentKind {
  return typeof value === 'string' && FIGURE_CONTENT_KINDS.has(value)
}

/**
 * 判断值是否为受支持的来源类别。
 * @param value - 待判断的值。
 * @returns 是已登记来源类别时为 true。
 */
export function isFigureSourceKind(value: unknown): value is FigureSourceKind {
  return typeof value === 'string' && FIGURE_SOURCE_KINDS.has(value)
}

/**
 * 图型到内容类别的映射；同时接受规范图型 id、注册表别名与识图旧图型名。
 *
 * `mechanical.plot` 固定归入效果/性能，名称不能把它改写成结构；`electrical.circuit`
 * 归入电路，有部件、视图与关系证据时可以表达产品的电路结构。
 */
const TYPE_CONTENT_KIND: Readonly<Record<string, FigureContentKind>> = {
  'software.flow': 'process',
  'software.state': 'process',
  'software.sequence': 'process',
  'system.block': 'schematic',
  'system.hierarchy': 'schematic',
  'electrical.circuit': 'circuit',
  'mechanical.plot': 'effect',
  'mechanical.section': 'structure',
  'mechanical.assembly': 'structure',
  'mechanical.structure': 'structure',
  'appearance.view': 'appearance',
  'template.generic': 'unknown',
  'dot.raw': 'unknown',
  // 识图工具与旧图型名。
  structure: 'structure',
  exploded_view: 'structure',
  circuit: 'circuit',
  schematic: 'schematic',
  plot: 'effect',
  cross_section: 'structure',
  appearance_view: 'appearance',
  unknown: 'unknown',
}

/**
 * 由图型 id 推导内容类别。
 * @param typeId - 规范图型 id、别名或识图图型名；缺省为未知。
 * @returns 内容类别；未登记图型按 `unknown`。
 */
export function figureContentKindForType(typeId: string | undefined): FigureContentKind {
  if (typeId === undefined || typeId.trim() === '') return 'unknown'
  const resolution = resolveDrawingType(typeId)
  const key = resolution.ok ? resolution.type.id : typeId
  return TYPE_CONTENT_KIND[key] ?? 'unknown'
}

/** 效果、性能与现有技术图名的线索；只作线索，不单独构成结论。 */
const EFFECT_PURPOSE_CLUE =
  /现有技术|对比文件|性能|效果|特性|曲线|变化图|关系图|(?:温度|湿度|压力|流量|浓度|转速)(?:变化|分布|关系|曲线|图)/

/** 流程、步骤与状态类图名的线索。 */
const PROCESS_PURPOSE_CLUE = /流程|步骤|时序|状态转换|算法|程序/

/** 结构、剖视、装配与电路图名的线索。 */
const STRUCTURE_PURPOSE_CLUE = /结构|构造|剖视|装配|爆炸|分解|主视|俯视|侧视|局部放大|电路|连接关系/

/** 图名与用途文字提供的线索。 */
export type FigurePurposeClues = {
  /** 文字提示效果、性能或现有技术。 */
  readonly effect: boolean
  /** 文字提示流程或步骤。 */
  readonly process: boolean
  /** 文字提示结构或构造。 */
  readonly structure: boolean
}

/**
 * 从图名或规划用途提取内容线索。
 *
 * 这些线索只用于触发人工复核或补充证据，不能被当作结构表达或违法的确定性结论。
 * @param purpose - 图名、附图说明条目或规划用途。
 * @returns 三类线索是否命中。
 */
export function figurePurposeClues(purpose: string | undefined): FigurePurposeClues {
  const text = purpose?.trim() ?? ''
  return {
    effect: EFFECT_PURPOSE_CLUE.test(text),
    process: PROCESS_PURPOSE_CLUE.test(text),
    structure: STRUCTURE_PURPOSE_CLUE.test(text),
  }
}

/** 图面容器类型；与照片内容分开识别。 */
export type FigureContainerKind = 'svg' | 'raster' | 'unknown'

/** 容器识别结果；内嵌位图与照片内容无关。 */
export type FigureContainerDetection = {
  /** 文件或片段容器。 */
  readonly container: FigureContainerKind
  /** 容器是否嵌入位图（SVG 内的 `<image>`）。 */
  readonly embeddedRaster: boolean
}

/** 位图扩展名。 */
const RASTER_FILE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg'])

/**
 * 识别图面容器是矢量、位图还是未知，并标记 SVG 内嵌位图。
 *
 * 本函数只判断容器，不推断照片内容：PNG/JPEG 文件和 `<image>` 都是位图容器，
 * 线稿也可以装在位图容器里。
 * @param input - 文件路径与/或 SVG 正文。
 * @returns 容器类别与是否内嵌位图。
 */
export function detectFigureContainer(input: {
  readonly path?: string
  readonly svg?: string
}): FigureContainerDetection {
  const path = input.path?.trim().toLowerCase() ?? ''
  const svg = input.svg?.replace(/<!--[\s\S]*?-->/g, '')
  const embeddedRaster = svg !== undefined && /<image\b/i.test(svg)
  if (path.endsWith('.svg') || (svg !== undefined && path === '')) {
    return { container: 'svg', embeddedRaster }
  }
  for (const extension of RASTER_FILE_EXTENSIONS) {
    if (path.endsWith(extension)) return { container: 'raster', embeddedRaster: false }
  }
  return { container: 'unknown', embeddedRaster }
}

/** 一条带定位证据的对象（部件、视图或关系）。 */
export type FigureEvidenceGroup = {
  /** 对象 id，用于组装可定位依据。 */
  readonly id: string
  /** 依据原文或来源定位；空数组表示该对象没有证据。 */
  readonly evidence: readonly {
    readonly source?: string
    readonly quote?: string
    readonly paragraph?: string
    readonly locator?: string
  }[]
}

/** 一条内容规则的评估结论。 */
export type FigureContentFinding = {
  /** 规则 id。 */
  readonly rule: FigureRuleId
  /** 该规则的结论。 */
  readonly status: FigureCheckStatus
  /** 面向模型/代理师的可读结论。 */
  readonly message: string
  /** 可定位的依据（如 `component:c1@[0012]`）。 */
  readonly basis?: readonly string[]
  /** 提示级：不阻断交付。 */
  readonly advisory?: boolean
}

/** 单图内容、来源与用途的评估输入。 */
export type FigureContentAssessmentInput = {
  /** 图号（1 起）；用于定位结论。 */
  readonly figureNumber?: number
  /** 申请类型；决定照片与结构表达规则的严格程度。 */
  readonly applicationType: PatentType
  /** 图型 id、别名或识图图型名。 */
  readonly typeId?: string
  /** 图名、附图说明条目或规划用途。 */
  readonly purpose?: string
  /** 显式内容类别；仅在由图型推不出内容时采用。 */
  readonly content?: FigureContentKind
  /** 来源；`raster-container` 只表示容器。 */
  readonly source?: FigureSourceKind
  /** 部件及其依据。 */
  readonly components?: readonly FigureEvidenceGroup[]
  /** 视图及其依据。 */
  readonly views?: readonly FigureEvidenceGroup[]
  /** 关系及其依据。 */
  readonly relations?: readonly FigureEvidenceGroup[]
  /** 照片内容证据；缺省时由来源推导。 */
  readonly photoEvidence?: 'photo' | 'line-art' | 'not_assessed'
  /** 经确认的照片例外。 */
  readonly photoExceptionConfirmed?: boolean
  /** 额外的可定位依据。 */
  readonly basis?: readonly string[]
}

/** 单图内容、来源与用途的评估结果。 */
export type FigureContentAssessment = {
  /** 图号（1 起）；调用方给出时回显。 */
  readonly figureNumber?: number
  /** 申请类型。 */
  readonly applicationType: PatentType
  /** 推导出的内容、来源与用途标识。 */
  readonly identity: FigureContentIdentity
  /** 聚合四态结论：已确定失败优先于未评估。 */
  readonly status: FigureCheckStatus
  /** 照片、仅效果图与结构表达逐规则结论。 */
  readonly findings: readonly FigureContentFinding[]
  /** 可定位的组件、视图或关系依据。 */
  readonly basis: readonly string[]
  /** 人类可读摘要。 */
  readonly reason: string
}

/**
 * 汇总组件、视图与关系的可定位依据。
 * @param kind - 对象类别。
 * @param groups - 对象证据列表。
 * @returns 去重后的依据列表。
 */
function collectStructureBasis(
  kind: 'component' | 'view' | 'relation',
  groups: readonly FigureEvidenceGroup[] | undefined,
): string[] {
  const basis: string[] = []
  for (const group of groups ?? []) {
    for (const evidence of group.evidence) {
      const location = evidence.paragraph ?? evidence.locator ?? evidence.source
      basis.push(`${kind}:${group.id}@${location}`)
    }
  }
  return basis
}

/**
 * 统一评估单图的内容、来源与用途，以及照片、仅效果图和结构表达规则。
 *
 * 实用新型中，效果/性能图与流程图由内容类别直接判失败并按规则阻断；电路图、
 * 机械结构图等能否证明形状构造取决于来源与部件、视图、关系证据，缺证记
 * `not_assessed` 转人工，不伪造确定性违法结论。位图容器不等同照片，照片须由
 * 内容证据标明或给出经确认的例外。
 * @param input - 图型、用途、来源、证据与申请类型。
 * @returns 四态结论、逐规则发现与可定位依据。
 */
export function assessFigureContent(input: FigureContentAssessmentInput): FigureContentAssessment {
  const derivedContent = figureContentKindForType(input.typeId)
  const content: FigureContentKind = derivedContent === 'unknown' && input.content !== undefined
    ? input.content
    : derivedContent
  const sourceDeclared = input.source !== undefined
  const source: FigureSourceKind = input.source ?? 'unknown'
  const purpose = input.purpose?.trim() ?? ''
  const identity: FigureContentIdentity = {
    content,
    source,
    purpose,
    ...(input.photoExceptionConfirmed === true ? { photoExceptionConfirmed: true } : {}),
  }
  const clues = figurePurposeClues(purpose)
  const basis = [...new Set([
    ...collectStructureBasis('component', input.components),
    ...collectStructureBasis('view', input.views),
    ...collectStructureBasis('relation', input.relations),
    ...(input.basis ?? []),
  ])]
  const figureLabel = input.figureNumber === undefined ? '本图' : `图 ${String(input.figureNumber)}`
  const photoEvidence = input.photoEvidence ?? defaultPhotoEvidence(source)
  const findings = [
    ...assessPhotoFindings(input, source, photoEvidence, figureLabel),
    ...assessStructureFindings(input, content, source, sourceDeclared, photoEvidence, basis, clues.effect, figureLabel),
  ]
  const decisive = findings.filter(finding => finding.advisory !== true)
  const failed = decisive.find(finding => finding.status === 'failed')
  const unassessed = decisive.find(finding => finding.status === 'not_assessed')
  let status: FigureCheckStatus
  if (failed !== undefined) status = 'failed'
  else if (unassessed !== undefined) status = 'not_assessed'
  else status = 'passed'
  let reason: string
  if (failed !== undefined) reason = failed.message
  else if (unassessed !== undefined) reason = unassessed.message
  else if (basis.length > 0) reason = `${figureLabel}内容为 ${content}，来源 ${source}，有 ${String(basis.length)} 项可定位结构依据`
  else reason = `${figureLabel}内容为 ${content}，来源 ${source}`
  return {
    ...(input.figureNumber === undefined ? {} : { figureNumber: input.figureNumber }),
    applicationType: input.applicationType,
    identity,
    status,
    findings,
    basis,
    reason,
  }
}

/**
 * 按来源推导照片内容证据：只有明确来源时才下照片/线稿结论。
 * @param source - 来源类别。
 * @returns 照片证据；位图容器与缺省来源为未评估。
 */
function defaultPhotoEvidence(source: FigureSourceKind): 'photo' | 'line-art' | 'not_assessed' {
  if (source === 'photo') return 'photo'
  if (source === 'line-art' || source === 'vector' || source === 'cad-model') return 'line-art'
  return 'not_assessed'
}

/**
 * 照片规则：容器与照片内容分开识别；未声明来源时不在本规则下推断。
 * @param input - 评估输入。
 * @param source - 来源类别。
 * @param photoEvidence - 内容证据。
 * @param figureLabel - 图号标签。
 * @returns 照片规则发现。
 */
function assessPhotoFindings(
  input: FigureContentAssessmentInput,
  source: FigureSourceKind,
  photoEvidence: 'photo' | 'line-art' | 'not_assessed',
  figureLabel: string,
): FigureContentFinding[] {
  if (photoEvidence === 'photo') {
    const blocking = figureRuleVerdict(input.applicationType, 'figure-photo') === 'blocking'
    if (blocking && input.photoExceptionConfirmed !== true) {
      return [{
        rule: 'figure-photo',
        status: 'failed',
        message: `${figureLabel}为照片：实用新型的附图应当表示产品的形状、构造，照片不表示形状构造（《专利审查指南》第一部分第二章 7.3）`,
      }]
    }
    if (blocking) {
      return [{
        rule: 'figure-photo',
        status: 'passed',
        advisory: true,
        message: `${figureLabel}为照片：已确认照片例外，按经确认的例外处理（《专利审查指南》第一部分第二章 7.3）`,
      }]
    }
    return [{
      rule: 'figure-photo',
      status: 'passed',
      advisory: true,
      message: `${figureLabel}为照片：发明申请仅在特殊情况下允许照片，请确认属于允许情形（《专利审查指南》第一部分第一章 4.3）`,
    }]
  }
  if (photoEvidence === 'not_assessed' && (source === 'raster-container' || input.photoEvidence === 'not_assessed')) {
    return [{
      rule: 'figure-photo',
      status: 'not_assessed',
      message: `${figureLabel}只有位图容器：容器不等同照片，需补充线稿来源或照片内容证据并经人工确认`,
    }]
  }
  return []
}

/**
 * 结构表达规则：按申请类型评估效果图、流程图与结构证据。
 * @param input - 评估输入。
 * @param content - 内容类别。
 * @param source - 来源类别。
 * @param sourceDeclared - 调用方是否显式给出来源。
 * @param photoEvidence - 照片证据。
 * @param basis - 可定位结构依据。
 * @param effectClue - 图名是否命中效果/性能线索。
 * @param figureLabel - 图号标签。
 * @returns 结构表达规则发现。
 */
function assessStructureFindings(
  input: FigureContentAssessmentInput,
  content: FigureContentKind,
  source: FigureSourceKind,
  sourceDeclared: boolean,
  photoEvidence: 'photo' | 'line-art' | 'not_assessed',
  basis: readonly string[],
  effectClue: boolean,
  figureLabel: string,
): FigureContentFinding[] {
  const structural = content === 'structure' || content === 'circuit' || content === 'schematic'
  if (input.applicationType === 'invention') {
    if (structural && basis.length === 0) {
      return [{
        rule: 'figure-shape-structure',
        status: 'not_assessed',
        advisory: true,
        message: `${figureLabel}缺少组件、视图或关系证据；发明仅在理解需要时要求附图，结构表达转人工复核`,
      }]
    }
    return []
  }
  if (content === 'effect') {
    return [{
      rule: 'figure-plot-only',
      status: 'failed',
      message: `${figureLabel}属于效果、性能或现有技术图（图型 ${input.typeId ?? '未知'}）：实用新型不得仅有表示效果、性能的附图，不能证明产品的形状、构造（《专利审查指南》第一部分第二章 7.3(10)）`,
    }]
  }
  if (content === 'process') {
    return [{
      rule: 'figure-shape-structure',
      status: 'failed',
      message: `${figureLabel}为流程图、状态图或时序图（图型 ${input.typeId ?? '未知'}）：不能证明产品的形状、构造（《专利审查指南》第一部分第二章 7.3）`,
    }]
  }
  if (content === 'appearance') {
    return [{
      rule: 'figure-shape-structure',
      status: 'not_assessed',
      message: `${figureLabel}为外观设计视图：是否表达实用新型的形状、构造需人工确认`,
    }]
  }
  if (content === 'unknown') {
    return [{
      rule: 'figure-shape-structure',
      status: 'not_assessed',
      message: `${figureLabel}的图型未知或不可用：无法判断是否表达产品的形状、构造`,
    }]
  }
  const photoAllowed = source === 'photo' && input.photoExceptionConfirmed === true
  if (source === 'photo' && !photoAllowed) return []
  if (photoAllowed) {
    return [{
      rule: 'figure-shape-structure',
      status: 'passed',
      advisory: true,
      message: `${figureLabel}按经确认的照片例外处理；结构表达是否足够由人工复核`,
    }]
  }
  if (basis.length === 0) {
    return [{
      rule: 'figure-shape-structure',
      status: 'not_assessed',
      message: `${figureLabel}缺少组件、视图或关系证据：不能证明表达受保护产品的形状、构造，转人工复核`,
    }]
  }
  if (sourceDeclared && (source === 'raster-container' || source === 'unknown' || photoEvidence === 'not_assessed')) {
    return [{
      rule: 'figure-shape-structure',
      status: 'not_assessed',
      message: `${figureLabel}缺少线稿来源证据（矢量、线条图或 CAD 模型）：位图容器不等同线稿，需补证或人工确认`,
    }]
  }
  if (effectClue) {
    return [{
      rule: 'figure-shape-structure',
      status: 'not_assessed',
      message: `${figureLabel}的图名或用途文字提示效果、性能图（仅作线索）：已有结构证据但需人工确认`,
      basis,
    }]
  }
  return [{
    rule: 'figure-shape-structure',
    status: 'passed',
    message: `${figureLabel}有可定位的结构表达依据（${String(basis.length)} 项）`,
    basis,
  }]
}

/** 一个已登记图型。 */
export type DrawingTypeEntry = {
  /** 规范 id。 */
  readonly id: DrawingTypeId
  /** 旧工具图型名；解析后返回 {@link id}。 */
  readonly aliases: readonly string[]
  /** 兼容投影项：保留旧通路，但不参与新案规划。 */
  readonly escapeHatch?: true
}

/** 解析选项。 */
export type DrawingTypeResolveOptions = {
  /** 新案规划；为 true 时拒绝 escape hatch 图型。 */
  readonly planning?: boolean
}

/** 解析结果；失败时给出稳定代码与可读原因。 */
export type DrawingTypeResolution =
  | { readonly ok: true; readonly type: DrawingTypeEntry }
  | { readonly ok: false; readonly code: 'unknown-type' | 'escape-hatch'; readonly message: string }

/** 每个规范 id 的别名与兼容投影标记；键集合由 {@link DRAWING_TYPE_IDS} 约束。 */
const REGISTRY: Readonly<Record<BuiltinDrawingTypeId, {
  readonly aliases: readonly string[]
  readonly escapeHatch?: true
}>> = {
  'software.flow': { aliases: ['flowchart'] },
  'software.state': { aliases: ['state_diagram'] },
  'software.sequence': { aliases: ['sequence_diagram'] },
  'system.block': { aliases: ['block_diagram'] },
  'system.hierarchy': { aliases: ['component_hierarchy'] },
  'electrical.circuit': { aliases: ['circuit'] },
  'mechanical.plot': { aliases: ['plot'] },
  'mechanical.section': { aliases: ['cross_section'] },
  'mechanical.assembly': { aliases: [] },
  'mechanical.structure': { aliases: [] },
  'appearance.view': { aliases: ['appearance_view'] },
  'template.generic': { aliases: ['template'], escapeHatch: true },
  'dot.raw': { aliases: ['raw_dot'], escapeHatch: true },
}

/** 全部已登记图型；顺序与 {@link DRAWING_TYPE_IDS} 一致。 */
const ENTRIES: readonly DrawingTypeEntry[] = DRAWING_TYPE_IDS.map(id => ({ id, ...REGISTRY[id] }))

/** 规范 id 与别名到登记的索引；别名不得覆盖规范 id。 */
const BY_NAME: ReadonlyMap<string, DrawingTypeEntry> = new Map(
  ENTRIES.flatMap(entry => [
    [entry.id, entry] as const,
    ...entry.aliases.map(alias => [alias, entry] as const),
  ]),
)

/**
 * 解析规范 id 或旧工具名。
 * @param typeId - 规范 id 或旧工具名。
 * @param options - `planning: true` 时拒绝 escape hatch 图型。
 * @returns 规范登记或带代码的失败原因。
 */
export function resolveDrawingType(typeId: string, options: DrawingTypeResolveOptions = {}): DrawingTypeResolution {
  const type = BY_NAME.get(typeId)
  if (type === undefined) {
    return { ok: false, code: 'unknown-type', message: `图型没有登记：${typeId}` }
  }
  if (options.planning === true && type.escapeHatch === true) {
    return {
      ok: false,
      code: 'escape-hatch',
      message: `图型 ${type.id} 是兼容投影（escape hatch），不参与新案规划`,
    }
  }
  return { ok: true, type }
}

/**
 * 列出已登记图型，按 id 的 UTF-16 码元升序。
 * @param options - `planning: true` 时排除 escape hatch 图型。
 * @returns 新的只读数组；调用方修改不影响注册表。
 */
export function listDrawingTypes(options: DrawingTypeResolveOptions = {}): readonly DrawingTypeEntry[] {
  const entries = options.planning === true
    ? ENTRIES.filter(entry => entry.escapeHatch !== true)
    : [...ENTRIES]
  return entries.sort((left, right) => left.id < right.id ? -1 : 1)
}
