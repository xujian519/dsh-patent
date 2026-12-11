/**
 * 布局求解失败类别与错误类型。
 *
 * 端子求解与布局提供方共用这一份定义，使 `primitives/` 不反向依赖 `solver/`。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/solver-error
 */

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
