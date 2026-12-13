/**
 * 体例（DrawingStyle）的解析、逐层深合并与校验。
 *
 * 解析顺序固定为：内置法域基线 → 图型默认 → 所级体例 → 案级白名单覆盖。
 * 所级与案级文件都来自 YAML，本模块只接收已解析的 `unknown` 值，不读文件；
 * 路径解析、目录遍历与 YAML 解析在 `wiring.ts`。这样体例的数值规则可以脱离
 * 文件系统直接测试，也不会让 `figure/` 反向依赖宿主入口。
 *
 * 失败一律 fail loud，并在错误里同时给出文件与字段路径：未知字段、非法取值、
 * 跨法域继承、循环继承、案级越权覆盖、低于法域页边距或最小字高都拒绝解析。
 * 解析结果按 canonical JSON 取 SHA-256，同输入重复解析摘要不变。
 * @module @deepseek-ai/dsh-patent-tools/figure/style
 */

import { contentDigest } from '@deepseek-ai/dsh-patent-core'
import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { drawingTypeDefaults } from './drawing-type.ts'
import type { DrawingTypeDefaults } from './drawing-type.ts'
import { resolveDrawingType } from './registry.ts'
import { officeProfile, TARGET_OFFICES } from './office-profile.ts'
import type { TargetOffice } from './office-profile.ts'
import { DEFAULT_TERMINAL_METRICS } from './drawing-style.ts'
import type { DrawingStyle, ResolvedStyle, TerminalStyle } from './drawing-style.ts'
import { DEFAULT_FONTS, DEFAULT_HATCH, DEFAULT_LEADER, DEFAULT_LINE_WIDTHS_MM } from './style-defaults.ts'

/** 一份待解析的体例文件：文件路径用于报错与审计，值是 YAML 解析后的原始数据。 */
export type StyleLayer = {
  readonly file: string
  readonly value: unknown
}

/** 体例解析请求。 */
export type DrawingStyleRequest = {
  /** 目标法域；所级与案级体例的 `office` 必须与它一致。 */
  readonly office: TargetOffice
  /** 本幅图的规范图型 id；决定图型默认层。 */
  readonly typeId: DrawingTypeId
  /** 所级体例文件；缺省只用内置基线 + 图型默认。 */
  readonly officeLayer?: StyleLayer
  /** 案级白名单覆盖；缺省不用案级。 */
  readonly caseLayer?: StyleLayer
  /** `extends` 可命中的其他所级体例文件；所级文件自身可重复给出。 */
  readonly catalog?: readonly StyleLayer[]
  /** 图型默认层覆盖；仅测试或注册表注入时使用。 */
  readonly typeDefaults?: DrawingTypeDefaults
}

/** 只解析所级引线策略的请求；用于没有图型上下文的手动标注。 */
export type OfficeLeaderStyleRequest = {
  /** 目标法域；所级体例的 `office` 必须与它一致。 */
  readonly office: TargetOffice
  /** 所级体例文件；缺省只用内置基线。 */
  readonly officeLayer?: StyleLayer
  /** `extends` 可命中的其他所级体例文件；所级文件自身可重复给出。 */
  readonly catalog?: readonly StyleLayer[]
}

/** 体例解析失败的错误码。 */
export type StyleErrorCode =
  | 'style_invalid_document'
  | 'style_unknown_field'
  | 'style_invalid_value'
  | 'style_unknown_type'
  | 'style_office_mismatch'
  | 'style_extends_unknown'
  | 'style_extends_cycle'
  | 'style_override_forbidden'
  | 'style_below_office_minimum'
  | 'style_duplicate_identity'
  | 'style_invalid_combination'

/** 体例解析失败；消息带文件与字段路径。 */
export class StyleError extends Error {
  /** 机器可判的错误码。 */
  readonly code: StyleErrorCode
  /** 出错文件（内置层用 `<builtin>`）。 */
  readonly file: string
  /** 出错字段路径；文档整体出错时为 undefined。 */
  readonly field: string | undefined

  /**
   * @param code - 机器可判的错误码。
   * @param file - 出错文件。
   * @param field - 出错字段路径。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: StyleErrorCode, file: string, field: string | undefined, message: string) {
    super(`${file}${field === undefined ? '' : `: ${field}`}：${message}`)
    this.name = 'StyleError'
    this.code = code
    this.file = file
    this.field = field
  }
}

/** 所级体例的身份字段。 */
type OfficeIdentity = {
  readonly id: string
  readonly version: number
  readonly basis: string
  readonly office: TargetOffice
  readonly extends?: { readonly id: string; readonly version: number }
}

/** 一层体例的字段覆盖；所有字段可缺省，合并时只覆盖给出的项。 */
type StylePatch = {
  readonly lineWidthsMm?: Partial<DrawingStyle['lineWidthsMm']>
  readonly fonts?: Partial<DrawingStyle['fonts']>
  readonly hatch?: Partial<DrawingStyle['hatch']>
  readonly leader?: Partial<DrawingStyle['leader']>
  readonly sheet?: { readonly marginsMm?: Partial<DrawingStyle['sheet']['marginsMm']> }
  readonly floors?: Partial<DrawingStyle['floors']>
  readonly terminal?: {
    readonly fallback?: TerminalStyle
    readonly metrics?: Partial<DrawingStyle['terminal']['metrics']>
  }
  readonly types?: Readonly<Record<string, StylePatch>>
}

/** 解析后的一层所级体例。 */
type OfficeLayer = {
  readonly identity: OfficeIdentity
  readonly patch: StylePatch
  readonly file: string
}

/** 已解析的 `extends` 目标。 */
type ResolveContext = {
  readonly office: TargetOffice
  readonly typeId: DrawingTypeId
  readonly typeDefaults: DrawingTypeDefaults
  readonly catalog: ReadonlyMap<string, OfficeLayer & { readonly raw: unknown }>
  readonly stack: readonly string[]
  /** 跳过所级 `types` 的单图型覆盖；没有图型上下文时使用。 */
  readonly skipTypePatch?: boolean
}

/** 一层解析结果：合并后的体例与继承链。 */
type LayerResolution = {
  readonly style: DrawingStyle
  readonly chain: readonly { readonly id: string; readonly version: number }[]
}

const LINE_WIDTH_KEYS = ['outline', 'thin', 'medium'] as const
const FONT_KEYS = ['bodyMm', 'numeralMm', 'captionMm', 'viewNameMm', 'family'] as const
const HATCH_KEYS = ['angleDeg', 'spacingMm'] as const
const LEADER_KEYS = [
  'labelGapMm',
  'toleranceMm',
  'paperGapMinMm',
  'requireLeaderLines',
  'clearanceMm',
  'pushStepMm',
  'pushLimitMm',
  'strategy',
  'bend',
  'baseline',
] as const
const CASE_LEADER_KEYS = ['labelGapMm', 'toleranceMm', 'clearanceMm', 'pushStepMm', 'pushLimitMm'] as const
const FORBIDDEN_CASE_LEADER_KEYS = [
  'paperGapMinMm',
  'requireLeaderLines',
  'strategy',
  'bend',
  'baseline',
] as const
const MARGIN_KEYS = ['top', 'right', 'bottom', 'left'] as const
const FLOOR_KEYS = ['minFontMm', 'minCharHeightMm', 'minStrokeWidthMm', 'minSheetFillRatio'] as const
const TERMINAL_KEYS = ['fallback', 'metrics'] as const
const TERMINAL_METRIC_KEYS = ['dotDiameterMm', 'arrowLengthMm', 'arrowWidthMm'] as const
const TERMINAL_STYLES: readonly TerminalStyle[] = ['none', 'dot', 'arrow']
const LEADER_STRATEGIES = ['diagonal-first', 'orthogonal-first'] as const
const LEADER_BEND_STRATEGIES = ['none', 'single'] as const
const LEADER_BASELINE_STRATEGIES = ['none', 'column'] as const
const STYLE_KEYS = ['lineWidthsMm', 'fonts', 'hatch', 'leader', 'sheet', 'floors', 'terminal'] as const
const OFFICE_KEYS = new Set<string>(['id', 'version', 'basis', 'extends', 'office', ...STYLE_KEYS, 'types'])
const CASE_KEYS = new Set<string>(['lineWidthsMm', 'fonts', 'hatch', 'leader', 'sheet'])
const CASE_FORBIDDEN_KEYS = new Set<string>([
  'id',
  'version',
  'basis',
  'extends',
  'office',
  'floors',
  'terminal',
  'types',
])
const TYPE_KEYS = new Set<string>(STYLE_KEYS)

/**
 * 内置法域基线：只包含与法域有关的身份、页边距、字号下限与端子尺寸。
 * 线宽与字号是通用起点，随后被图型默认层覆盖。
 * @param office - 目标法域。
 * @param id - 内置体例 id。
 * @param basis - 规范条文出处。
 * @returns 内置体例。
 */
function baseline(office: TargetOffice, id: string, basis: string): DrawingStyle {
  const profile = officeProfile(office)
  return {
    id,
    version: 1,
    basis,
    office,
    lineWidthsMm: { ...DEFAULT_LINE_WIDTHS_MM },
    fonts: { ...DEFAULT_FONTS },
    hatch: { ...DEFAULT_HATCH },
    leader: { ...DEFAULT_LEADER },
    sheet: {
      marginsMm: {
        top: profile.margins.topMm,
        right: profile.margins.rightMm,
        bottom: profile.margins.bottomMm,
        left: profile.margins.leftMm,
      },
    },
    floors: profile.minCharHeightMm === undefined ? {} : { minCharHeightMm: profile.minCharHeightMm },
    terminal: {
      fallback: 'none',
      metrics: DEFAULT_TERMINAL_METRICS,
    },
  }
}

/** 三个法域的内置基线；`id` 供所级体例的 `extends` 引用。 */
const BUILTIN_STYLES: Readonly<Record<TargetOffice, DrawingStyle>> = {
  cnipa: baseline('cnipa', 'cnipa-base', '《专利审查指南》第一部分第一章 4.3；第五部分第一章 4.2/4.3'),
  pct: baseline('pct', 'pct-base', 'PCT Rule 11.5、11.6(c)、11.13(h)、11.13(c)'),
  uspto: baseline('uspto', 'uspto-base', '37 CFR 1.84(f)(g)、1.84(p)(3)、1.84(k)'),
}

/** 按 `id@version` 索引内置基线。 */
const BUILTIN_BY_ID = new Map<string, DrawingStyle>(
  Object.values(BUILTIN_STYLES).map(style => [`${style.id}@${String(style.version)}`, style]),
)

/** 解析所级层并校验成对策略；绘制与引线两条入口共用。 */
function resolveValidatedOfficeStyle(request: {
  readonly office: TargetOffice
  readonly typeId: DrawingTypeId
  readonly typeDefaults: DrawingTypeDefaults
  readonly officeLayer: StyleLayer | undefined
  readonly catalog: readonly StyleLayer[] | undefined
  readonly skipTypePatch?: boolean
}): LayerResolution {
  const catalog = buildCatalog(request.officeLayer, request.catalog ?? [])
  const officeLayer = request.officeLayer
  if (officeLayer === undefined) {
    const resolved = builtinResolution(request.office, request.typeDefaults)
    assertLeaderStrategyPair(resolved.style, '<builtin>')
    return resolved
  }
  const resolved = resolveOfficeLayer(officeLayer, {
    office: request.office,
    typeId: request.typeId,
    typeDefaults: request.typeDefaults,
    catalog,
    stack: [],
    ...(request.skipTypePatch === true ? { skipTypePatch: true } : {}),
  })
  assertLeaderStrategyPair(resolved.style, officeLayer.file)
  return resolved
}

/**
 * 解析一份体例并返回有效体例、继承链、摘要与案级覆盖项。
 *
 * 结果只含本次 `typeId` 的有效值：所级 `types` 里该图型的覆盖已经展开到顶层，
 * 其他图型的条目既不进入结果也不进入摘要。
 * @param request - 目标法域、图型、所级与案级体例。
 * @returns 合并后的体例与审计信息。
 * @throws StyleError 未知图型、未知字段、非法取值、跨法域／循环继承、案级越权或低于法域下限时。
 */
export function resolveDrawingStyle(request: DrawingStyleRequest): ResolvedStyle {
  const typeDefaults = request.typeDefaults ?? drawingTypeDefaults(request.typeId)
  if (typeDefaults === undefined) {
    throw new StyleError('style_unknown_type', '<type>', 'typeId', `没有图型默认值：${request.typeId}`)
  }
  const officeStyle = resolveValidatedOfficeStyle({
    office: request.office,
    typeId: request.typeId,
    typeDefaults,
    officeLayer: request.officeLayer,
    catalog: request.catalog,
  })
  if (request.caseLayer === undefined) {
    return {
      style: officeStyle.style,
      chain: officeStyle.chain,
      digest: contentDigest(officeStyle.style),
      overrides: [],
    }
  }
  const casePatch = parseCaseLayer(request.caseLayer)
  const style = mergePatch(officeStyle.style, casePatch)
  validateMinimums(style, request.office, request.caseLayer.file, casePatch)
  const overrides = changedPaths(officeStyle.style, style)
  return {
    style,
    chain: officeStyle.chain,
    digest: contentDigest(style),
    overrides,
  }
}

/**
 * 校验需要成对出现的体例字段：共享基准线的运行段依赖单次曲折策略。
 * @param style - 合并后的体例。
 * @param file - 报错归属的文件；内置基线为 `<builtin>`。
 * @throws StyleError `baseline: column` 与 `bend: none` 同时出现时。
 */
function assertLeaderStrategyPair(style: DrawingStyle, file: string): void {
  if (style.leader.baseline === 'column' && style.leader.bend === 'none') {
    throw new StyleError(
      'style_invalid_combination',
      file,
      'leader.bend',
      'leader.baseline: column 需要 leader.bend: single',
    )
  }
}

/**
 * 解析所级引线策略；没有图型上下文的手动标注使用。
 *
 * 所级 `types` 里的单图型覆盖会被跳过：调用方没有图型可声明，任意挑一个图型会把
 * 该图型的覆盖误当成全所策略。图型默认层只贡献线宽与字号，引线字段取自内置基线
 * 和所级文件。
 * @param request - 目标法域、所级体例文件与继承目录。
 * @returns 该法域的引线放置策略。
 * @throws StyleError 体例文件未知字段、非法取值、跨法域或循环继承时。
 */
export function resolveOfficeLeaderStyle(request: OfficeLeaderStyleRequest): DrawingStyle['leader'] {
  const typeDefaults = drawingTypeDefaults('software.flow')
  /* v8 ignore next 3 -- software.flow 是内置图型；守卫拦住注册表漂移 */
  if (typeDefaults === undefined) {
    throw new StyleError('style_unknown_type', '<type>', 'typeId', '没有图型默认值：software.flow')
  }
  const officeStyle = resolveValidatedOfficeStyle({
    office: request.office,
    typeId: 'software.flow',
    typeDefaults,
    officeLayer: request.officeLayer,
    catalog: request.catalog,
    skipTypePatch: true,
  })
  return officeStyle.style.leader
}

/** 内置基线 + 图型默认。 */
function builtinResolution(office: TargetOffice, typeDefaults: DrawingTypeDefaults): LayerResolution {
  const style = BUILTIN_STYLES[office]
  return {
    style: mergePatch(style, typeDefaultsPatch(typeDefaults)),
    chain: [{ id: style.id, version: style.version }],
  }
}

/** 图型默认层只包含线宽、字号与剖面线；端子规则由类型注册表单独持有。 */
function typeDefaultsPatch(defaults: DrawingTypeDefaults): StylePatch {
  return {
    lineWidthsMm: defaults.lineWidthsMm,
    fonts: defaults.fonts,
    ...(defaults.hatch === undefined ? {} : { hatch: defaults.hatch }),
  }
}

/**
 * 解析并合并一层所级体例，沿 `extends` 递归到内置基线或其他已知体例。
 * @param layer - 所级体例文件。
 * @param context - 目标法域、图型、目录与当前继承栈。
 * @returns 合并后的体例与继承链。
 */
function resolveOfficeLayer(layer: StyleLayer, context: ResolveContext): LayerResolution {
  const parsed = parseOfficeLayer(layer)
  if (parsed.identity.office !== context.office) {
    throw new StyleError(
      'style_office_mismatch',
      layer.file,
      'office',
      `体例法域为 ${parsed.identity.office}，本次解析目标是 ${context.office}`,
    )
  }
  const key = identityKey(parsed.identity.id, parsed.identity.version)
  if (context.stack.includes(key)) {
    throw new StyleError('style_extends_cycle', layer.file, 'extends', `继承链重复：${key}`)
  }
  const base = resolveBase(parsed, layer, context, key)
  const withTopLevel = mergePatch(base.style, parsed.patch)
  const typePatch = context.skipTypePatch === true ? undefined : parsed.patch.types?.[context.typeId]
  const style = typePatch === undefined ? withTopLevel : mergePatch(withTopLevel, typePatch)
  validateMinimums(style, context.office, layer.file, typePatch ?? parsed.patch)
  return {
    style: replaceIdentity(style, parsed.identity),
    chain: [...base.chain, { id: parsed.identity.id, version: parsed.identity.version }],
  }
}

/** 取 `extends` 目标或内置基线，并检测循环与跨法域。 */
function resolveBase(
  parsed: OfficeLayer,
  layer: StyleLayer,
  context: ResolveContext,
  key: string,
): LayerResolution {
  const parent = parsed.identity.extends
  if (parent === undefined) return builtinResolution(context.office, context.typeDefaults)
  const parentKey = identityKey(parent.id, parent.version)
  if (context.stack.includes(parentKey)) {
    throw new StyleError('style_extends_cycle', layer.file, 'extends', `继承链重复：${parentKey}`)
  }
  const builtin = BUILTIN_BY_ID.get(parentKey)
  if (builtin !== undefined) {
    if (builtin.office !== context.office) {
      throw new StyleError(
        'style_office_mismatch',
        layer.file,
        'extends',
        `继承目标 ${parentKey} 属于 ${builtin.office}，本次解析目标是 ${context.office}`,
      )
    }
    return {
      style: mergePatch(builtin, typeDefaultsPatch(context.typeDefaults)),
      chain: [{ id: builtin.id, version: builtin.version }],
    }
  }
  const target = context.catalog.get(parentKey)
  if (target === undefined) {
    throw new StyleError('style_extends_unknown', layer.file, 'extends', `找不到体例 ${parentKey}`)
  }
  return resolveOfficeLayer({ file: target.file, value: target.raw }, {
    ...context,
    stack: [...context.stack, key],
  })
}

/** 解析后的所级体例同时保留原始值，供 `extends` 递归重新解析。 */
type CatalogEntry = OfficeLayer & { readonly raw: unknown }

/** 把所级文件与目录内其他文件按 `id@version` 建索引，并拒绝重复身份。 */
function buildCatalog(officeLayer: StyleLayer | undefined, catalog: readonly StyleLayer[]): ReadonlyMap<string, CatalogEntry> {
  const unique = new Map<string, StyleLayer>()
  for (const layer of [...(officeLayer === undefined ? [] : [officeLayer]), ...catalog]) {
    unique.set(layer.file, layer)
  }
  const result = new Map<string, CatalogEntry>()
  for (const layer of unique.values()) {
    const parsed = parseOfficeLayer(layer)
    const key = identityKey(parsed.identity.id, parsed.identity.version)
    const existing = result.get(key)
    if (existing !== undefined) {
      throw new StyleError(
        'style_duplicate_identity',
        layer.file,
        'id',
        `体例 ${key} 与 ${existing.file} 重复`,
      )
    }
    if (BUILTIN_BY_ID.has(key)) {
      throw new StyleError('style_duplicate_identity', layer.file, 'id', `体例 ${key} 与内置基线重名`)
    }
    result.set(key, { ...parsed, file: layer.file, raw: layer.value })
  }
  return result
}

/** 用解析出的身份字段替换合并结果的元数据，并丢弃未选中的 `types` 汇总层。 */
function replaceIdentity(style: DrawingStyle, identity: OfficeIdentity): DrawingStyle {
  return {
    id: identity.id,
    version: identity.version,
    basis: identity.basis,
    office: identity.office,
    ...(identity.extends === undefined ? {} : { extends: identity.extends }),
    lineWidthsMm: style.lineWidthsMm,
    fonts: style.fonts,
    hatch: style.hatch,
    leader: style.leader,
    sheet: style.sheet,
    floors: style.floors,
    terminal: style.terminal,
  }
}

/** 合并一层覆盖；只替换给出的字段，嵌套对象逐项合并。 */
function mergePatch(base: DrawingStyle, patch: StylePatch): DrawingStyle {
  return {
    ...base,
    lineWidthsMm: { ...base.lineWidthsMm, ...(patch.lineWidthsMm ?? {}) },
    fonts: { ...base.fonts, ...(patch.fonts ?? {}) },
    hatch: { ...base.hatch, ...(patch.hatch ?? {}) },
    leader: { ...base.leader, ...(patch.leader ?? {}) },
    sheet: { marginsMm: { ...base.sheet.marginsMm, ...(patch.sheet?.marginsMm ?? {}) } },
    floors: { ...base.floors, ...(patch.floors ?? {}) },
    terminal: {
      fallback: patch.terminal?.fallback ?? base.terminal.fallback,
      metrics: { ...base.terminal.metrics, ...(patch.terminal?.metrics ?? {}) },
    },
  }
}

/** 校验页边距与最小字高；失败时点名当前层文件与字段。 */
function validateMinimums(style: DrawingStyle, office: TargetOffice, file: string, patch: StylePatch): void {
  const profile = officeProfile(office)
  const required = [
    ['top', profile.margins.topMm],
    ['right', profile.margins.rightMm],
    ['bottom', profile.margins.bottomMm],
    ['left', profile.margins.leftMm],
  ] as const
  for (const [side, min] of required) {
    const actual = style.sheet.marginsMm[side]
    if (actual < min) {
      throw new StyleError(
        'style_below_office_minimum',
        file,
        `sheet.marginsMm.${side}`,
        `页边距 ${String(actual)} 毫米低于 ${office} 的下限 ${String(min)} 毫米`,
      )
    }
  }
  const floor = Math.max(profile.minCharHeightMm ?? 0, style.floors.minCharHeightMm ?? 0)
  if (floor <= 0) return
  const raisedFloor = patch.floors?.minCharHeightMm !== undefined
    && patch.floors.minCharHeightMm > (profile.minCharHeightMm ?? 0)
  for (const key of ['bodyMm', 'numeralMm', 'captionMm', 'viewNameMm'] as const) {
    const actual = style.fonts[key]
    if (actual >= floor) continue
    throw new StyleError(
      'style_below_office_minimum',
      file,
      raisedFloor ? 'floors.minCharHeightMm' : `fonts.${key}`,
      `字号 ${String(actual)} 毫米低于 ${office} 的最小字高 ${String(floor)} 毫米`,
    )
  }
}

/** 计算两个体例之间实际变化的叶子字段路径，用于案级覆盖审计。 */
function changedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (isRecord(before) && isRecord(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    return [...keys]
      .flatMap(key => changedPaths(before[key], after[key], fieldPath(prefix, key)))
      .sort()
  }
  return before === after ? [] : [prefix]
}

/** 解析一份所级体例文件。 */
function parseOfficeLayer(layer: StyleLayer): OfficeLayer {
  const root = readRecord(layer.value, layer.file, '')
  assertKeys(root, layer.file, '', OFFICE_KEYS)
  const id = readString(root.id, layer.file, 'id')
  const version = readInteger(root.version, layer.file, 'version', { positive: true })
  const basis = readString(root.basis, layer.file, 'basis')
  const office = readEnum(root.office, TARGET_OFFICES, layer.file, 'office')
  const extendsValue = root.extends === undefined ? undefined : parseExtends(root.extends, layer.file, 'extends')
  const patch = parseStylePatch(root, layer.file, '', { caseLevel: false, allowTypes: true })
  return {
    identity: {
      id,
      version,
      basis,
      office,
      ...(extendsValue === undefined ? {} : { extends: extendsValue }),
    },
    patch,
    file: layer.file,
  }
}

/** 解析一份案级体例文件；只允许白名单字段。 */
function parseCaseLayer(layer: StyleLayer): StylePatch {
  const root = readRecord(layer.value, layer.file, '')
  assertKeys(root, layer.file, '', CASE_KEYS, CASE_FORBIDDEN_KEYS)
  return parseStylePatch(root, layer.file, '', { caseLevel: true, allowTypes: false })
}

/** 解析所有可覆盖字段；`caseLevel` 收紧 `leader` 的可改项。 */
function parseStylePatch(
  root: Record<string, unknown>,
  file: string,
  prefix: string,
  options: { readonly caseLevel: boolean; readonly allowTypes: boolean },
): StylePatch {
  return {
    ...(root.lineWidthsMm === undefined
      ? {}
      : { lineWidthsMm: parseLineWidths(root.lineWidthsMm, file, fieldPath(prefix, 'lineWidthsMm')) }),
    ...(root.fonts === undefined ? {} : { fonts: parseFonts(root.fonts, file, fieldPath(prefix, 'fonts')) }),
    ...(root.hatch === undefined ? {} : { hatch: parseHatch(root.hatch, file, fieldPath(prefix, 'hatch')) }),
    ...(root.leader === undefined
      ? {}
      : { leader: parseLeader(root.leader, file, fieldPath(prefix, 'leader'), options.caseLevel) }),
    ...(root.sheet === undefined ? {} : { sheet: parseSheet(root.sheet, file, fieldPath(prefix, 'sheet')) }),
    ...(root.floors === undefined
      ? {}
      : { floors: parseFloors(root.floors, file, fieldPath(prefix, 'floors')) }),
    ...(root.terminal === undefined
      ? {}
      : { terminal: parseTerminal(root.terminal, file, fieldPath(prefix, 'terminal')) }),
    ...(options.allowTypes && root.types !== undefined
      ? { types: parseTypes(root.types, file, fieldPath(prefix, 'types')) }
      : {}),
  }
}

/** 解析线宽表。 */
function parseLineWidths(value: unknown, file: string, prefix: string): NonNullable<StylePatch['lineWidthsMm']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(LINE_WIDTH_KEYS))
  return {
    ...(record.outline === undefined
      ? {}
      : { outline: readNumber(record.outline, file, fieldPath(prefix, 'outline'), { positive: true }) }),
    ...(record.thin === undefined
      ? {}
      : { thin: readNumber(record.thin, file, fieldPath(prefix, 'thin'), { positive: true }) }),
    ...(record.medium === undefined
      ? {}
      : { medium: readNumber(record.medium, file, fieldPath(prefix, 'medium'), { positive: true }) }),
  }
}

/** 解析字号与字体族。 */
function parseFonts(value: unknown, file: string, prefix: string): NonNullable<StylePatch['fonts']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(FONT_KEYS))
  return {
    ...(record.bodyMm === undefined
      ? {}
      : { bodyMm: readNumber(record.bodyMm, file, fieldPath(prefix, 'bodyMm'), { positive: true }) }),
    ...(record.numeralMm === undefined
      ? {}
      : { numeralMm: readNumber(record.numeralMm, file, fieldPath(prefix, 'numeralMm'), { positive: true }) }),
    ...(record.captionMm === undefined
      ? {}
      : { captionMm: readNumber(record.captionMm, file, fieldPath(prefix, 'captionMm'), { positive: true }) }),
    ...(record.viewNameMm === undefined
      ? {}
      : { viewNameMm: readNumber(record.viewNameMm, file, fieldPath(prefix, 'viewNameMm'), { positive: true }) }),
    ...(record.family === undefined ? {} : { family: readString(record.family, file, fieldPath(prefix, 'family')) }),
  }
}

/** 解析剖面线角度与间距。 */
function parseHatch(value: unknown, file: string, prefix: string): NonNullable<StylePatch['hatch']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(HATCH_KEYS))
  return {
    ...(record.angleDeg === undefined
      ? {}
      : { angleDeg: readNumber(record.angleDeg, file, fieldPath(prefix, 'angleDeg')) }),
    ...(record.spacingMm === undefined
      ? {}
      : { spacingMm: readNumber(record.spacingMm, file, fieldPath(prefix, 'spacingMm'), { positive: true }) }),
  }
}

/** 解析引线参数；案级只允许净距、容差、避让与推距。 */
function parseLeader(
  value: unknown,
  file: string,
  prefix: string,
  caseLevel: boolean,
): NonNullable<StylePatch['leader']> {
  const record = readRecord(value, file, prefix)
  if (caseLevel) {
    assertKeys(record, file, prefix, new Set(CASE_LEADER_KEYS), new Set(FORBIDDEN_CASE_LEADER_KEYS))
  } else {
    assertKeys(record, file, prefix, new Set(LEADER_KEYS))
  }
  return {
    ...(record.labelGapMm === undefined
      ? {}
      : { labelGapMm: readNumber(record.labelGapMm, file, fieldPath(prefix, 'labelGapMm'), { min: 0 }) }),
    ...(record.toleranceMm === undefined
      ? {}
      : { toleranceMm: readNumber(record.toleranceMm, file, fieldPath(prefix, 'toleranceMm'), { min: 0 }) }),
    ...(caseLevel || record.paperGapMinMm === undefined
      ? {}
      : { paperGapMinMm: readNumber(record.paperGapMinMm, file, fieldPath(prefix, 'paperGapMinMm'), { min: 0 }) }),
    ...(caseLevel || record.requireLeaderLines === undefined
      ? {}
      : { requireLeaderLines: readBoolean(record.requireLeaderLines, file, fieldPath(prefix, 'requireLeaderLines')) }),
    ...(record.clearanceMm === undefined
      ? {}
      : { clearanceMm: readNumber(record.clearanceMm, file, fieldPath(prefix, 'clearanceMm'), { min: 0 }) }),
    ...(record.pushStepMm === undefined
      ? {}
      : { pushStepMm: readNumber(record.pushStepMm, file, fieldPath(prefix, 'pushStepMm'), { min: 0 }) }),
    ...(record.pushLimitMm === undefined
      ? {}
      : { pushLimitMm: readNumber(record.pushLimitMm, file, fieldPath(prefix, 'pushLimitMm'), { min: 0 }) }),
    ...(caseLevel || record.strategy === undefined
      ? {}
      : { strategy: readEnum(record.strategy, LEADER_STRATEGIES, file, fieldPath(prefix, 'strategy')) }),
    ...(caseLevel || record.bend === undefined
      ? {}
      : { bend: readEnum(record.bend, LEADER_BEND_STRATEGIES, file, fieldPath(prefix, 'bend')) }),
    ...(caseLevel || record.baseline === undefined
      ? {}
      : { baseline: readEnum(record.baseline, LEADER_BASELINE_STRATEGIES, file, fieldPath(prefix, 'baseline')) }),
  }
}

/** 解析页边距。 */
function parseSheet(value: unknown, file: string, prefix: string): NonNullable<StylePatch['sheet']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(['marginsMm']))
  if (record.marginsMm === undefined) return {}
  const marginsPrefix = fieldPath(prefix, 'marginsMm')
  const margins = readRecord(record.marginsMm, file, marginsPrefix)
  assertKeys(margins, file, marginsPrefix, new Set(MARGIN_KEYS))
  return {
    marginsMm: {
      ...(margins.top === undefined
        ? {}
        : { top: readNumber(margins.top, file, fieldPath(marginsPrefix, 'top'), { min: 0 }) }),
      ...(margins.right === undefined
        ? {}
        : { right: readNumber(margins.right, file, fieldPath(marginsPrefix, 'right'), { min: 0 }) }),
      ...(margins.bottom === undefined
        ? {}
        : { bottom: readNumber(margins.bottom, file, fieldPath(marginsPrefix, 'bottom'), { min: 0 }) }),
      ...(margins.left === undefined
        ? {}
        : { left: readNumber(margins.left, file, fieldPath(marginsPrefix, 'left'), { min: 0 }) }),
    },
  }
}

/** 解析内控下限。 */
function parseFloors(value: unknown, file: string, prefix: string): NonNullable<StylePatch['floors']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(FLOOR_KEYS))
  return {
    ...(record.minFontMm === undefined
      ? {}
      : { minFontMm: readNumber(record.minFontMm, file, fieldPath(prefix, 'minFontMm'), { positive: true }) }),
    ...(record.minCharHeightMm === undefined
      ? {}
      : {
        minCharHeightMm: readNumber(record.minCharHeightMm, file, fieldPath(prefix, 'minCharHeightMm'), {
          positive: true,
        }),
      }),
    ...(record.minStrokeWidthMm === undefined
      ? {}
      : {
        minStrokeWidthMm: readNumber(record.minStrokeWidthMm, file, fieldPath(prefix, 'minStrokeWidthMm'), {
          positive: true,
        }),
      }),
    ...(record.minSheetFillRatio === undefined
      ? {}
      : {
        minSheetFillRatio: readNumber(record.minSheetFillRatio, file, fieldPath(prefix, 'minSheetFillRatio'), {
          min: 0,
          max: 1,
        }),
      }),
  }
}

/** 解析端子回退档与尺寸。 */
function parseTerminal(value: unknown, file: string, prefix: string): NonNullable<StylePatch['terminal']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(TERMINAL_KEYS))
  return {
    ...(record.fallback === undefined
      ? {}
      : { fallback: readEnum(record.fallback, TERMINAL_STYLES, file, fieldPath(prefix, 'fallback')) }),
    ...(record.metrics === undefined
      ? {}
      : { metrics: parseTerminalMetrics(record.metrics, file, fieldPath(prefix, 'metrics')) }),
  }
}

/** 解析端子尺寸。 */
function parseTerminalMetrics(
  value: unknown,
  file: string,
  prefix: string,
): NonNullable<NonNullable<StylePatch['terminal']>['metrics']> {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(TERMINAL_METRIC_KEYS))
  return {
    ...(record.dotDiameterMm === undefined
      ? {}
      : {
        dotDiameterMm: readNumber(record.dotDiameterMm, file, fieldPath(prefix, 'dotDiameterMm'), {
          positive: true,
        }),
      }),
    ...(record.arrowLengthMm === undefined
      ? {}
      : {
        arrowLengthMm: readNumber(record.arrowLengthMm, file, fieldPath(prefix, 'arrowLengthMm'), {
          positive: true,
        }),
      }),
    ...(record.arrowWidthMm === undefined
      ? {}
      : {
        arrowWidthMm: readNumber(record.arrowWidthMm, file, fieldPath(prefix, 'arrowWidthMm'), {
          positive: true,
        }),
      }),
  }
}

/** 解析所级逐图型覆盖；键必须是已登记的图型 id，否则该覆盖永远不会生效。 */
function parseTypes(value: unknown, file: string, prefix: string): NonNullable<StylePatch['types']> {
  const record = readRecord(value, file, prefix)
  const result: Record<string, StylePatch> = {}
  for (const [typeId, raw] of Object.entries(record)) {
    if (typeId.trim() === '') {
      throw new StyleError('style_invalid_value', file, prefix, '图型 id 不能为空')
    }
    const resolution = resolveDrawingType(typeId)
    if (!resolution.ok) {
      throw new StyleError(
        'style_invalid_value',
        file,
        fieldPath(prefix, typeId),
        `图型没有登记：${typeId}，该覆盖不会生效`,
      )
    }
    const typePrefix = fieldPath(prefix, typeId)
    const typeRecord = readRecord(raw, file, typePrefix)
    assertKeys(typeRecord, file, typePrefix, TYPE_KEYS)
    result[typeId] = parseStylePatch(typeRecord, file, typePrefix, { caseLevel: false, allowTypes: false })
  }
  return result
}

/** 解析 `extends` 引用。 */
function parseExtends(value: unknown, file: string, prefix: string): { readonly id: string; readonly version: number } {
  const record = readRecord(value, file, prefix)
  assertKeys(record, file, prefix, new Set(['id', 'version']))
  return {
    id: readString(record.id, file, fieldPath(prefix, 'id')),
    version: readInteger(record.version, file, fieldPath(prefix, 'version'), { positive: true }),
  }
}

/** 拒绝对象里的未知字段；案级已知但越权的字段报 `style_override_forbidden`。 */
function assertKeys(
  record: Record<string, unknown>,
  file: string,
  prefix: string,
  allowed: ReadonlySet<string>,
  forbidden?: ReadonlySet<string>,
): void {
  for (const key of Object.keys(record)) {
    if (allowed.has(key)) continue
    const field = fieldPath(prefix, key)
    if (forbidden?.has(key) === true) {
      throw new StyleError('style_override_forbidden', file, field, '案级体例不能覆盖该字段')
    }
    throw new StyleError(
      'style_unknown_field',
      file,
      field,
      `未知字段；允许的字段：${[...allowed].join('、')}`,
    )
  }
}

/** 读普通对象；数组、null 与标量都拒绝。 */
function readRecord(value: unknown, file: string, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StyleError('style_invalid_document', file, field === '' ? undefined : field, '必须是对象')
  }
  return value as Record<string, unknown>
}

/** 读非空字符串。 */
function readString(value: unknown, file: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StyleError('style_invalid_value', file, field, '必须是非空字符串')
  }
  return value
}

/** 读布尔值。 */
function readBoolean(value: unknown, file: string, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new StyleError('style_invalid_value', file, field, '必须是布尔值')
  }
  return value
}

/** 读枚举值。 */
function readEnum<T extends string>(value: unknown, allowed: readonly T[], file: string, field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new StyleError('style_invalid_value', file, field, `必须是以下之一：${allowed.join('、')}`)
  }
  return value as T
}

/** 读有限数，可要求正数、整数或落在闭区间内。 */
function readNumber(
  value: unknown,
  file: string,
  field: string,
  options: { readonly positive?: boolean; readonly min?: number; readonly max?: number } = {},
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new StyleError('style_invalid_value', file, field, '必须是有限数')
  }
  if (options.positive === true && value <= 0) {
    throw new StyleError('style_invalid_value', file, field, '必须是正数')
  }
  if (options.min !== undefined && value < options.min) {
    throw new StyleError('style_invalid_value', file, field, `不得小于 ${String(options.min)}`)
  }
  if (options.max !== undefined && value > options.max) {
    throw new StyleError('style_invalid_value', file, field, `不得大于 ${String(options.max)}`)
  }
  return value
}

/** 读正整数。 */
function readInteger(
  value: unknown,
  file: string,
  field: string,
  options: { readonly positive?: boolean } = {},
): number {
  const number = readNumber(value, file, field, options)
  if (!Number.isInteger(number)) {
    throw new StyleError('style_invalid_value', file, field, '必须是整数')
  }
  return number
}

/** 判断一个值是否可按对象递归比较。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 拼字段路径。 */
function fieldPath(prefix: string, key: string): string {
  return prefix === '' ? key : `${prefix}.${key}`
}

/** 体例身份键。 */
function identityKey(id: string, version: number): string {
  return `${id}@${String(version)}`
}
