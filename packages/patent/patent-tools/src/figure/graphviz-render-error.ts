/**
 * Graphviz 布局渲染器的分类失败。
 *
 * 渲染器只把已求解的布局序列化成 DOT/JSON 输出；失败类别让求解器区分「没装」、
 * 「渲染失败」与「取消」，从而给出可操作的恢复路径。类型放在求解器合同之外，
 * 渲染器导入它时不会依赖布局层。
 * @module @deepseek-ai/dsh-patent-tools/figure/graphviz-render-error
 */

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
