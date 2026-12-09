/**
 * 生成时渲染复核门禁：读回已写入的 SVG，把 findings 折成警告；strict 模式下把
 * 阻断级发现转成工具失败，文件保留供修正但不导出交付件。完成复核时同时返回报告
 * 与落版 SVG 哈希，供后续 artifact 链记录 `checkedSvgSha256`。
 *
 * 两个生成工具（`generate_patent_figure` / `generate_structure_figure`）共用本门禁，
 * 因此阻断口径与 warnings 文案只有一处；完成复核的落版 SVG 哈希由
 * {@link recordCheckedSvg} 记进工具结果的 `checkedSvgs`。复核位置由调用方决定：
 * 必须在落版之后、文字转路径之前——落版改写坐标与画布，转路径后图面已无 `<text>`。
 * 调用方给出源图标号净距时，门禁按容差判定 `label-gap`；未给出时只把量测值放进报告。
 * 调用方给出源图到纸面的 `pageScale` 时，门禁另按源图净距量测报告纸面值；
 * 这一项只报告，M3 之前不参与阻断。
 * @module @deepseek-ai/dsh-patent-tools/figure/render-check-gate
 */

import { readFile } from 'node:fs/promises'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckStatus } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { checkFigureRendering, renderCheckReport, type RenderCheckReport } from './render-check.ts'
import { paperLabelGapMeasurements } from './submission-sheet.ts'
import type { PaperLabelGap } from './submission-sheet.ts'
import { SvgAnnotateError } from './svg-annotate.ts'

/** 门禁参数：交付文件、净距档位、是否阻断与报告归属。 */
type RenderCheckGateArgs = {
  /** 已写入的交付 SVG 路径。 */
  path: string
  /** 追加警告的去处（调用方的 warnings 数组）。 */
  warnings: string[]
  /** 图型净距（毫米）；0 表示只判穿字。 */
  clearanceMm: number
  /**
   * 引线非部件端到标号文字框边的源图净距（毫米，Config.figureLeaderLabelGapMm）。
   * 缺省只量测并报告，不判定。
   */
  labelGapMm?: number
  /** 源图净距容差（毫米，Config.figureLeaderLabelGapToleranceMm）；缺省 0.2。 */
  labelGapToleranceMm?: number
  /** 命中阻断级发现时是否抛错（Config.figureFailOnRenderFindings）。 */
  failOnFindings: boolean
  /**
   * 源图到纸面的落版缩放比。给出时结果附 `paperLabelGaps`（源图净距 × 该值）。
   * 复核已落版的页时量测本身就是纸面值，不要再传。
   */
  pageScale?: number
  /**
   * 版面利用率下限（0–1，Config.figureMinSheetFillRatio）；缺省或 0 不判。
   * 命中只产出提示级发现，不参与 `failOnFindings` 的阻断判定。
   */
  minSheetFillRatio?: number
  /** 错误归属的工具名（PatentToolError.details.tool）。 */
  tool: 'generate_patent_figure' | 'generate_structure_figure'
  /** 报告前缀（如「面板 B 」「图2 」），用于多面板/多视图时指明是哪一个。 */
  label?: string
}

/**
 * 复核结果：报告、四态结论与本次复核所用落版 SVG 的完整哈希。
 *
 * 读失败或安全检查拒绝时三项都为 undefined；调用方不得把“无法量测”当成通过。
 */
export type RenderCheckGateResult = {
  /** 复核报告；图面未完成复核时为 undefined。 */
  readonly report: RenderCheckReport | undefined
  /**
   * 四态结论：`blocking` 为 `failed`，`not-measured` 为 `not_assessed`，
   * `advisory` 不改变状态；图面未完成复核时为 undefined。
   */
  readonly status: FigureCheckStatus | undefined
  /** 落版 SVG（文字转路径之前）的 SHA-256；图面未完成复核时为 undefined。 */
  readonly checkedSvgSha256: string | undefined
  /** 源图净距按 `pageScale` 换算的纸面值；未给比例或未完成复核时缺省。 */
  readonly paperLabelGaps?: readonly PaperLabelGap[]
}

export { paperLabelGapMeasurements } from './submission-sheet.ts'
export type { PaperLabelGap } from './submission-sheet.ts'

/**
 * 一张完成复核的落版 SVG 的哈希记录。
 *
 * `path` 是门禁读取的文件；文字转路径随后会改写同一路径，所以之后重读该路径的
 * 字节通常不再等于此哈希——这正是 `checkedSvgSha256` 与最终交付哈希分开的原因。
 */
export type CheckedSvgRecord = {
  /** 门禁读取的 SVG 路径（调用方传入的路径原样记录）。 */
  readonly path: string
  /** 该路径在复核时的完整 SHA-256（落版之后、文字转路径之前）。 */
  readonly checkedSvgSha256: string
}

/**
 * 把一次复核的落版 SVG 哈希记到输出上；未完成复核时什么都不写。
 * @param sink - 持有 `checkedSvgs` 的输出或暂存对象。
 * @param path - 门禁读取的 SVG 路径。
 * @param result - 门禁结果。
 */
export function recordCheckedSvg(
  sink: { checkedSvgs?: CheckedSvgRecord[] },
  path: string,
  result: RenderCheckGateResult,
): void {
  if (result.checkedSvgSha256 === undefined) return
  sink.checkedSvgs = [...(sink.checkedSvgs ?? []), { path, checkedSvgSha256: result.checkedSvgSha256 }]
}

/**
 * 复核一张已写入的 SVG。
 *
 * 读失败只记警告：文件刚由生成本身写入，读不回来时不该把已完成的生成判成失败。
 * 输入安全检查被拒时同样只记警告——写入路径已过同一检查，这里拒掉说明复核本身
 * 无法量测，而不是图面有缺陷。给出源图标号净距 `labelGapMm` 时按
 * `labelGapToleranceMm`（缺省 0.2 毫米）判定 `label-gap`；未给出时只量测不判定。
 * 给出 `pageScale` 时另按源图量测报告纸面净距，只报告、不参与 `failOnFindings`
 * 的阻断判定。
 * @param args - 门禁参数。
 * @returns 复核报告、四态结论、落版 SVG 哈希与可选的纸面净距；未完成复核时前三项为 undefined。
 * @throws PatentToolError 已开启 strict 且四态结论为 `failed` 时。
 */
export async function gateRenderedSvg(args: RenderCheckGateArgs): Promise<RenderCheckGateResult> {
  const where = args.label === undefined ? args.path : `${args.label}${args.path}`
  let svg: string
  try {
    svg = await readFile(args.path, 'utf8')
  } catch (error) {
    /* v8 ignore start -- the delivered file was just written; a read failure is reported without aborting */
    args.warnings.push(`渲染复核被跳过：读取 ${where} 失败（${error instanceof Error ? error.message : String(error)}）`)
    return { report: undefined, status: undefined, checkedSvgSha256: undefined }
    /* v8 ignore stop */
  }

  let report: RenderCheckReport
  let status: FigureCheckStatus
  let findings: readonly { readonly check: string; readonly message: string }[]
  try {
    report = checkFigureRendering(svg, {
      maxBytes: Buffer.byteLength(svg, 'utf8'),
      // 显式传 0：省略该参数会退回复核的 1.5 默认值，等于关不掉净距。
      textClearanceMm: args.clearanceMm,
      ...(args.labelGapMm === undefined ? {} : { labelGapMm: args.labelGapMm }),
      ...(args.labelGapToleranceMm === undefined ? {} : { labelGapToleranceMm: args.labelGapToleranceMm }),
      ...(args.minSheetFillRatio === undefined ? {} : { minSheetFillRatio: args.minSheetFillRatio }),
    })
    const assessment = renderCheckReport(report)
    status = assessment.status
    findings = assessment.findings.filter(finding => finding.severity === 'blocking')
    args.warnings.push(...report.findings.map(finding => `渲染复核：${finding.message}`))
  } catch (error) {
    /* v8 ignore start -- the rendered file already passed the same safety check during layout/write */
    if (!(error instanceof SvgAnnotateError)) throw error
    args.warnings.push(`渲染复核被跳过：${error.message}`)
    return { report: undefined, status: undefined, checkedSvgSha256: undefined }
    /* v8 ignore stop */
  }

  if (args.failOnFindings && status === 'failed') {
    throw new PatentToolError(
      'tool_execution_failed',
      `渲染复核未通过（${String(findings.length)} 项）：\n`
      + findings.map(finding => `- ${finding.message}`).join('\n')
      + `\n文件已写入 ${where}，但未导出交付件；修正后重跑。`,
      { tool: args.tool },
    )
  }
  const paperLabelGaps = args.pageScale !== undefined && Number.isFinite(args.pageScale) && args.pageScale > 0
    ? paperLabelGapMeasurements(report.labelGaps, args.pageScale)
    : undefined
  return {
    report,
    status,
    // 未评估不等于已复核：没有结论时不能记录一个「已检查」的摘要。
    checkedSvgSha256: status === 'not_assessed' ? undefined : sha256Hex(svg),
    ...(paperLabelGaps === undefined ? {} : { paperLabelGaps }),
  }
}
