/**
 * 附图合规核算（纯函数）：按目标法域规格核对落版后的物理尺寸、色彩策略与
 * 图号标注，产出结构化检查项；面向模型/用户的中文警告由这些检查项投影而来。
 *
 * 只核算工具自己产出的量（落版尺寸、字高、图号有无、色彩模式），不评价图面
 * 内容是否清楚——那是审查员的判断。依据条文：
 * - 中国：《专利审查指南》第一部分第一章 4.3（附图总数在两幅以上的应当编号并
 *   标注在相应附图的正下方；附图一般使用黑色墨水绘制，必要时可以提交彩色附图）、
 *   第一部分第二章 7.3(5)（缩小到三分之二仍能清晰分辨细节）。
 * - PCT：Rule 11.13(a)（不得着色）、11.13(c)（线性缩小到三分之二仍可辨）、
 *   11.13(h)（数字与字母高度不小于 0.32 厘米）、11.13(k)（图序编号）。
 * - USPTO：37 CFR 1.84(a)(2)（实用申请彩色附图须经呈请）、1.84(k)（缩小到
 *   三分之二复制仍不拥挤）、1.84(p)(3)（数字、字母与标记高度不小于 0.32 厘米）、
 *   1.84(u)（视图号须冠 "FIG."）。
 * @module @deepseek-ai/dsh-patent-tools/figure/compliance
 */

import type { OfficeProfile } from './office-profile.ts'
import { RENDER_CURVE_TOLERANCE_MM } from './render-check-findings.ts'
import { scanSvg } from './render-check-scan.ts'
import type { SubmissionPageMetrics } from './submission-page.ts'

/** 合规检查项标识：每个标识在评审报告中对应一条稳定 rule。 */
export const DRAWING_COMPLIANCE_CHECK_IDS = [
  'color-policy',
  'caption-missing',
  'char-height',
  'stroke-width',
  'abstract-figure-legibility',
] as const

/** 合规检查项标识。 */
export type DrawingComplianceCheckId = (typeof DRAWING_COMPLIANCE_CHECK_IDS)[number]

/**
 * 一条合规检查结果。
 *
 * 严重度面向评审报告：`error` 是法条明令禁止或内容不会被渲染的情形，`warning`
 * 需要代理师复核，`info` 只给出量测值、由人工判断。
 */
export type DrawingComplianceCheck = {
  /** 稳定标识。 */
  id: DrawingComplianceCheckId
  /** 评审严重度。 */
  severity: 'error' | 'warning' | 'info'
  /** 面向模型与代理师的中文说明（法源已写入正文）。 */
  message: string
  /** 该判据缺少判不了的输入；仅 `info` 使用。 */
  notAssessed?: boolean
}

/** 核算输入。 */
export type DrawingComplianceInput = {
  /** 目标法域规格。 */
  profile: OfficeProfile
  /** 本次生成使用的色彩策略。 */
  style: 'grayscale' | 'semantic'
  /** 本案附图总数（≥1）。 */
  figureCount: number
  /** 本次落版是否已标注图号。 */
  hasCaption: boolean
  /** 本幅是否为请求书指定的摘要附图。 */
  abstractFigure?: boolean
  /** 落版尺寸。 */
  metrics: SubmissionPageMetrics
  /**
   * 源 SVG 的最细描边（毫米，落版前量测）；缺省表示未量测。
   * 核算时乘 `metrics.pageScale` 与 2/3，落版后的量测值不要直接传入。
   */
  minStrokeWidthMm?: number
  /** 部署的缩印线宽下限（毫米，Config.figureMinStrokeWidthMm）；缺省不判。 */
  minStrokeWidthThresholdMm?: number
  /**
   * 部署的图面字高内控下限（毫米，Config.figureMinCharHeightMm）；缺省只按法域档案判定。
   *
   * 中国档案没有法定毫米数（只有缩小到三分之二仍可辨的要求），需要本所口径时由它补判；
   * 与法域档案同时存在时取较大值。
   */
  minCharHeightThresholdMm?: number
}

/** 缩小到三分之二的复制比例（审查指南第一部分第一章 4.3、PCT 实施细则 11.13(c)）。 */
export const REDUCED_COPY_SCALE = 2 / 3

/**
 * 量测源 SVG 的最细描边（毫米，落版前）。
 *
 * 剖面线（`data-dsh-hatch-group`）与虚线中心线不是内容轮廓，按分组/线型排除；
 * 图框线与普通轮廓线无法区分，一并计入，并在提示里说明该口径。
 * @param svg - 源 SVG 文本。
 * @returns 最细描边（毫米）；没有可判定的实线描边时 undefined。
 */
export function measureMinStrokeWidthMm(svg: string): number | undefined {
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })
  let minimum: number | undefined
  for (const shape of scan.shapes) {
    if (!shape.stroked || shape.strokeWidthMm <= 0) continue
    if (shape.hatchGroup !== undefined || shape.dashPatternMm !== undefined) continue
    minimum = minimum === undefined ? shape.strokeWidthMm : Math.min(minimum, shape.strokeWidthMm)
  }
  return minimum
}

/**
 * 2/3 缩小后的最细线条代理线宽（毫米）。
 * @param minStrokeWidthMm - 源 SVG 的最细描边（毫米）。
 * @param pageScale - 落版缩放比。
 * @returns 缩印后的线宽。
 */
export function reducedStrokeWidthMm(minStrokeWidthMm: number, pageScale: number): number {
  return minStrokeWidthMm * pageScale * REDUCED_COPY_SCALE
}

/**
 * 线宽低于缩印下限时的提示；未低于下限或参数缺失时 undefined。
 * @param input - 源图最细线宽、落版缩放比与部署下限（毫米）。
 * @returns 面向模型与代理师的说明。
 */
export function strokeWidthWarning(input: {
  minStrokeWidthMm: number
  pageScale: number
  thresholdMm: number
}): string | undefined {
  const reduced = reducedStrokeWidthMm(input.minStrokeWidthMm, input.pageScale)
  if (reduced >= input.thresholdMm) return undefined
  return `落版后最细线条约 ${mm(reduced)}（源图 ${mm(input.minStrokeWidthMm)} × 落版缩放 ${String(input.pageScale)} × 2/3），低于部署设定的 ${mm(input.thresholdMm)}：缩小到三分之二复制时线条可能丢失（《专利审查指南》第一部分第一章 4.3；PCT 实施细则 11.13(c)）；量测包含全部实线描边，图框线未单独排除`
}

/** 毫米数值的可读文本（两位小数，去掉尾随零）。 */
function mm(value: number): string {
  return `${String(Math.round(value * 100) / 100)} 毫米`
}

/**
 * 落版字高低于下限时的提示；字高缺失、满足下限或没有可判下限时 undefined。
 *
 * 法域档案给出法定毫米数（PCT/美国 3.2 毫米）时与部署下限取较大值；中国档案没有
 * 法定毫米数，只有部署配置才判。落版路径（含结构线稿）共用这一口径。
 * @param input - 法域规格、落版后字高（毫米）与部署下限（毫米）。
 * @returns 面向模型与代理师的说明。
 */
export function charHeightWarning(input: {
  profile: OfficeProfile
  charHeightMm?: number | undefined
  thresholdMm?: number | undefined
}): string | undefined {
  const charHeightMm = input.charHeightMm
  if (charHeightMm === undefined) return undefined
  const statutoryMinMm = input.profile.minCharHeightMm
  const configuredMinMm = input.thresholdMm
  const minCharHeightMm = statutoryMinMm === undefined
    ? configuredMinMm
    : configuredMinMm === undefined ? statutoryMinMm : Math.max(statutoryMinMm, configuredMinMm)
  if (minCharHeightMm === undefined || charHeightMm >= minCharHeightMm) return undefined
  const fromDeployment = configuredMinMm !== undefined && (statutoryMinMm === undefined || configuredMinMm >= statutoryMinMm)
  const deploymentBasis = input.profile.office === 'cnipa'
    ? '《专利审查指南》第一部分第一章 4.3 要求缩小到三分之二仍清晰可辨'
    : '该法域法定字高下限已满足，本条为本所内控口径'
  return fromDeployment
    ? `落版后图中数字与字母字高约 ${mm(charHeightMm)}，低于部署设定的 ${mm(minCharHeightMm)}（${deploymentBasis}）：请减少图面元件或调大字号后重排`
    : `落版后图中数字与字母字高约 ${mm(charHeightMm)}，低于该法域要求的 ${mm(minCharHeightMm)}（${input.profile.office === 'pct' ? 'PCT 实施细则 11.13(h)' : '37 CFR 1.84(p)(3)'}）：请减少图面元件或缩小图幅后重排`
}

/**
 * 生成合规检查项。
 * @param input - 法域规格、色彩策略、附图总数与落版尺寸。
 * @returns 检查项列表；全部满足时为空数组。
 */
export function drawingComplianceChecks(input: DrawingComplianceInput): DrawingComplianceCheck[] {
  const { profile, style, figureCount, hasCaption, metrics } = input
  const checks: DrawingComplianceCheck[] = []

  if (style === 'semantic') {
    if (profile.color === 'monochrome') {
      checks.push(profile.office === 'pct'
        ? {
          id: 'color-policy',
          severity: 'error',
          message: 'PCT 附图不得着色（PCT 实施细则 11.13(a)）：semantic 彩色图不能用于国际申请，请改用 grayscale',
        }
        : {
          id: 'color-policy',
          severity: 'warning',
          message: '美国实用申请提交彩色附图须先呈请并经准（37 CFR 1.84(a)(2)）：semantic 彩色图仅在外观设计或已获准时可用，请改用 grayscale',
        })
    } else {
      checks.push({
        id: 'color-policy',
        severity: 'warning',
        message: '《专利审查指南》第一部分第一章 4.3 规定附图一般使用黑色墨水绘制、必要时才可以提交彩色附图：彩色仅当色彩本身承载技术内容时使用，请确认必要性',
      })
    }
  }

  if (!hasCaption && figureCount >= 2) {
    const basis = profile.office === 'cnipa'
      ? '《专利审查指南》第一部分第一章 4.3'
      : profile.office === 'pct'
        ? 'PCT 实施细则 11.13(k) 与申请人指南 IP 5.141'
        : '37 CFR 1.84(u)'
    checks.push({
      id: 'caption-missing',
      severity: 'warning',
      message: `本案附图共 ${figureCount} 幅，本幅未标注图号：${basis} 要求逐幅编号，请开启图号入图或自行排版补标`,
    })
  }

  const charWarning = charHeightWarning({
    profile,
    charHeightMm: metrics.charHeightMm,
    thresholdMm: input.minCharHeightThresholdMm,
  })
  if (charWarning !== undefined) {
    checks.push({ id: 'char-height', severity: 'warning', message: charWarning })
  }

  // 摘要附图另有 40×60 毫米的缩放可辨要求（《专利审查指南》第二部分第二章 2.4）。
  // 只报告缩放后的字高，不宣称「清晰」——清晰与否仍由人工判断。
  if (input.abstractFigure === true && metrics.charHeightMm !== undefined
    && metrics.placedWidthMm > 0 && metrics.placedHeightMm > 0) {
    const scale = Math.min(40 / metrics.placedWidthMm, 60 / metrics.placedHeightMm)
    const scaled = metrics.charHeightMm * scale
    checks.push({
      id: 'abstract-figure-legibility',
      severity: 'info',
      notAssessed: true,
      message: `摘要附图缩小到 40×60 毫米时图中数字与字母字高约 ${mm(scaled)}：请人工确认各细节仍可分辨（《专利审查指南》第二部分第二章 2.4）；本工具不判定“清晰”`,
    })
  }

  const minStrokeWidthMm = input.minStrokeWidthMm
  const thresholdMm = input.minStrokeWidthThresholdMm
  if (minStrokeWidthMm !== undefined && thresholdMm !== undefined) {
    const warning = strokeWidthWarning({ minStrokeWidthMm, pageScale: metrics.pageScale, thresholdMm })
    if (warning !== undefined) checks.push({ id: 'stroke-width', severity: 'warning', message: warning })
  }

  return checks
}

/**
 * 生成合规核算警告（`drawingComplianceChecks` 的文本投影）。
 * @param input - 法域规格、色彩策略、附图总数与落版尺寸。
 * @returns 警告文本列表；全部满足时为空数组。
 */
export function drawingComplianceWarnings(input: DrawingComplianceInput): string[] {
  return drawingComplianceChecks(input).map(check => check.message)
}
