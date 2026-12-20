/**
 * 渲染复核发现的共用类型与码表。
 *
 * `verify_patent_figure` 是图面发现的唯一报告源；`generate_patent_figure` 与
 * `generate_structure_figure` 只在 strict 开关下用同一份发现做 fail-fast。
 * 本模块把三个产源（SVG 量测、构造层级、交付复核）的类别收在一张表里，并记录
 * 每一类在生成侧的行为，避免出现「generate 通过、verify 失败」却查不到原因。
 * @module @deepseek-ai/dsh-patent-tools/figure/render-finding
 */

/** SVG 量测与构造层级产出的类别；`not-measured` 表示该结构未进入量测。 */
export const RENDER_CHECK_FINDING_CODES = [
  'text-crossed-by-line',
  'text-clearance',
  'centerline-covered',
  'centerline-crosses-leader',
  'centerline-overlap',
  'hatch-orientation-collision',
  'element-overlap',
  'figure-hierarchy',
  'leader-crossing',
  'leader-angle',
  'leader-over-hatch',
  'label-gap',
  'font-below-minimum',
  'ink-outside-canvas',
  'sheet-underfill',
  'not-measured',
] as const

/** 交付复核产出的类别；只在 `verify_patent_figure` 的 `delivery_review` 下出现。 */
export const DELIVERY_FINDING_CODES = [
  'figure-photo',
  'figure-raster-container',
  'figure-orientation',
  'figure-frame',
  'figure-wording',
] as const

/** 全部图面发现类别。新增类别必须同时补 {@link FIGURE_FINDING_GENERATE_GATE}。 */
export const FIGURE_FINDING_CODES = [
  ...RENDER_CHECK_FINDING_CODES,
  ...DELIVERY_FINDING_CODES,
] as const

/** SVG 量测发现类别。 */
export type RenderCheckFindingCode = (typeof RENDER_CHECK_FINDING_CODES)[number]

/** 交付复核发现类别。 */
export type DeliveryFindingCode = (typeof DELIVERY_FINDING_CODES)[number]

/** 全部图面发现类别。 */
export type FigureFindingCode = (typeof FIGURE_FINDING_CODES)[number]

/** 一条图面发现；`advisory` 缺省表示阻断级。 */
export type FigureFinding = {
  /** 稳定类别。 */
  readonly check: FigureFindingCode
  /** 模型可见的一句话结论。 */
  readonly message: string
  /** 提示级：报告但不阻断交付。 */
  readonly advisory?: boolean
  /** 未评估：需人工确认；既不当作通过也不当作失败。 */
  readonly notAssessed?: boolean
}

/** 生成侧对同一类别的处理方式。 */
export type GenerateFindingGate = 'fail-fast' | 'report-only'

/**
 * 每个类别在生成侧的行为与原因。
 *
 * 生成工具只跑 SVG 量测：阻断级发现和 `not-measured` 在 strict 下失败，
 * 提示级发现不失败。构造层级与交付复核需要 verify 的额外输入（`hierarchy` +
 * `claims`、`delivery_review`），生成侧没有这些输入，因此只由 verify 报告。
 */
export const FIGURE_FINDING_GENERATE_GATE: Readonly<Record<FigureFindingCode, {
  readonly gate: GenerateFindingGate
  readonly reason: string
}>> = {
  'text-crossed-by-line': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'text-clearance': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'centerline-covered': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'centerline-crosses-leader': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'centerline-overlap': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'hatch-orientation-collision': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'element-overlap': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'figure-hierarchy': { gate: 'report-only', reason: 'verify pairs the declared hierarchy with claims; generation has hierarchy for one type but no claims text.' },
  'leader-crossing': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'leader-angle': { gate: 'report-only', reason: 'the finding is advisory, so strict mode keeps the generated file.' },
  'leader-over-hatch': { gate: 'report-only', reason: 'the finding is advisory, so strict mode keeps the generated file.' },
  'label-gap': { gate: 'fail-fast', reason: 'generate applies the configured label gap; an out-of-tolerance gap fails strict mode.' },
  'font-below-minimum': { gate: 'report-only', reason: 'verify requests the configured font floor; generation does not measure against it.' },
  'ink-outside-canvas': { gate: 'fail-fast', reason: 'generate runs the same SVG measurement; a blocking finding fails strict mode.' },
  'sheet-underfill': { gate: 'report-only', reason: 'the finding is advisory, so strict mode keeps the generated file.' },
  'not-measured': { gate: 'fail-fast', reason: 'strict mode treats an unmeasured structure as not assessed and refuses delivery.' },
  'figure-photo': { gate: 'report-only', reason: 'delivery review runs only in verify; generate never enables it.' },
  'figure-raster-container': { gate: 'report-only', reason: 'delivery review runs only in verify; generate never enables it.' },
  'figure-orientation': { gate: 'report-only', reason: 'delivery review runs only in verify; generate never enables it.' },
  'figure-frame': { gate: 'report-only', reason: 'delivery review runs only in verify; generate never enables it.' },
  'figure-wording': { gate: 'report-only', reason: 'delivery review runs only in verify; generate never enables it.' },
}
