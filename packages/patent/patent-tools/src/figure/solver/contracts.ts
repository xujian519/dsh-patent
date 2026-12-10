/**
 * 布局求解器的输入与输出合同。
 *
 * Solver 是 PDIR-G 的唯一写入者：图型插件只提供 {@link FigureLayout} 的候选
 * 毫米几何与锚点，`solveFigure()` 校验归属、视图与重复后封装为
 * {@link PdirGeometry}。渲染器消费 PDIR-G 并只负责序列化。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/contracts
 */

import type {
  DrawingTypeId,
  Geometry,
  GeometryAnchor,
  PdirDocument,
  PdirFigure,
} from '@deepseek-ai/dsh-patent-core'
import type { TerminalFinding } from './terminal.ts'

/** 图型布局请求：一张 PDIR-S 图及其案件级文档。 */
export type FigureLayoutRequest = {
  /** 待求解的图；`anchorHintMm` 是标注补丁写入的文字原点，剖视布局按标号文本采用它。 */
  readonly figure: PdirFigure
  /** 案件级文档；部件、关系、视图与标注的归属来源。 */
  readonly document: PdirDocument
}

/**
 * 图型插件给出的候选布局。
 *
 * 全部坐标与尺寸以毫米计。元素按图面顺序排列；同一 `id` 在图内唯一。
 * `anchors` 按视图记录部件锚点，可为空。
 */
export type FigureLayout = {
  /** 画布宽（毫米）。 */
  readonly widthMm: number
  /** 画布高（毫米）。 */
  readonly heightMm: number
  readonly elements: readonly Geometry[]
  readonly anchors: readonly GeometryAnchor[]
  /** 端子检查失败项；不进入几何，由求解方转成交付诊断。 */
  readonly terminalFindings?: readonly TerminalFinding[]
}

/** 一个图型的布局提供方；按规范 `typeId` 与图匹配。 */
export type FigureLayoutProvider = {
  readonly typeId: DrawingTypeId
  /**
   * 从 PDIR-S 求出候选布局；必须是纯函数，不读盘、不写回 PDIR-S。
   * @param request - 图与案件级文档。
   * @returns 毫米几何与逐视图锚点。
   */
  readonly layout: (request: FigureLayoutRequest) => FigureLayout
}

/**
 * 求解失败类别。
 *
 * `renderer-not-installed` 表示部署缺少 Graphviz 布局渲染能力（可安装或接线后重试）；
 * `render-failed` 表示渲染器执行失败；`aborted` 表示调用方取消。
 */
export type FigureSolverErrorCode =
  | 'figure-missing'
  | 'layout-invalid'
  | 'renderer-not-installed'
  | 'render-failed'
  | 'aborted'

/**
 * Graphviz 布局渲染器的分类失败。
 *
 * 布局渲染器是注入端口；调用方（求解器）需要区分「没装」「渲染失败」与「取消」，
 * 才能给出可操作的恢复路径，而不是一律当作布局非法。
 */
export class GraphvizLayoutRenderError extends Error {
  /** 渲染失败的稳定类别。 */
  readonly code: 'not-installed' | 'render-failed' | 'aborted'

  /**
   * @param code - 渲染失败的稳定类别。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: 'not-installed' | 'render-failed' | 'aborted', message: string) {
    super(message)
    this.name = 'GraphvizLayoutRenderError'
    this.code = code
  }
}

/** 附图布局求解失败。 */
export class FigureSolverError extends Error {
  /** 稳定失败类别。 */
  readonly code: FigureSolverErrorCode

  /**
   * @param code - 稳定失败类别。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigureSolverErrorCode, message: string) {
    super(message)
    this.name = 'FigureSolverError'
    this.code = code
  }
}
