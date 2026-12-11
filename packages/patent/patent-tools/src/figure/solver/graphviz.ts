/**
 * Graphviz 图型的求解入口：PDIR-S → DOT → 渲染器布局 → PDIR-G。
 *
 * Graphviz 自己决定坐标，因此求解分成两步：本模块把 DOT 交给注入的渲染函数，
 * 再把渲染器返回的 `json` 布局交给对应图型的来源回写；审批、归属与结构校验
 * 仍由 `solveFigure()` 统一执行。渲染器只返回文本，不产生第二套坐标。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/graphviz
 */

import type { FigureId, PdirGeometry, PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import { GraphvizLayoutError, parseGraphvizLayout } from '../primitives/graphviz-layout.ts'
import { assertSemanticApproved } from '../semantics/approval.ts'
import { FigureSolverError, GraphvizLayoutRenderError } from './contracts.ts'
import type { FigureLayoutProvider } from './contracts.ts'
import { graphvizLayoutSourceFor } from './providers/graphviz.ts'
import type { GraphvizFigureOptions } from './providers/graphviz-dot.ts'
import type { ResolvedStyle } from '../primitives/drawing-style.ts'
import { resolveDrawingStyle } from '../style.ts'
import { requireFigure, solveFigure } from './solve.ts'

/**
 * 把一个 DOT 渲染为 Graphviz `json` 布局文本的部署能力。
 *
 * WASM 内置引擎可直接 `renderString(dot, { format: 'json' })`；CLI 通路用
 * `dot -Tjson`。实现不得改写 DOT 或补画图元。
 */
export type GraphvizLayoutRenderer = (dot: string) => Promise<string>

/** 取渲染失败的原因文本。 */
function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 渲染器分类 → 求解失败类别。 */
function renderFailureCode(code: 'not-installed' | 'render-failed' | 'aborted'): 'renderer-not-installed' | 'render-failed' | 'aborted' {
  return code === 'not-installed' ? 'renderer-not-installed' : code
}

/**
 * 求解一张 Graphviz 图型的 PDIR-G。
 *
 * 先确认图存在、图型已登记布局来源并通过语义审批，再由来源重建 DOT、调用
 * 渲染器、解析布局并回写。任何一步失败都不产生部分几何。
 * @param pdir - 案件级 PDIR-S；只读取，不修改。
 * @param figureId - 待求解的图 id。
 * @param options - DOT 的字体族与字号（来自解析后的体例）。
 * @param render - 把 DOT 渲染为 `json` 布局文本的函数。
 * @param style - 解析后的体例；缺省按图型的内置基线解析，仅用于直接库调用。
 * @returns 可直接交给渲染器的 PDIR-G。
 * @throws FigureSolverError 图不存在、图型没有 Graphviz 布局来源、渲染或布局解析失败、
 * 图元归属不符，或布局未覆盖全部关系时；渲染失败按 `renderer-not-installed`、
 * `render-failed`、`aborted` 分类。
 * @throws SemanticApprovalError PDIR 缺少语义确认或确认已过期时。
 */
export async function solveGraphvizFigure(
  pdir: PdirSemantic,
  figureId: FigureId,
  options: GraphvizFigureOptions,
  render: GraphvizLayoutRenderer,
  style?: ResolvedStyle,
): Promise<PdirGeometry> {
  const figure = requireFigure(pdir, figureId)
  const resolvedStyle = style ?? resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId })
  const source = graphvizLayoutSourceFor(figure.typeId)
  if (source === undefined) {
    throw new FigureSolverError(
      'layout-invalid',
      `图型 ${figure.typeId} 没有 Graphviz 布局来源（模板与原始 DOT 保持不透明通路）`,
    )
  }
  assertSemanticApproved(pdir)
  const dot = source.dot({ figure, document: pdir.document }, options)
  let rendered: string
  try {
    rendered = await render(dot)
  } catch (error) {
    if (error instanceof GraphvizLayoutRenderError) {
      throw new FigureSolverError(renderFailureCode(error.code), `Graphviz 布局渲染失败：${error.message}`)
    }
    throw new FigureSolverError('render-failed', `Graphviz 布局渲染失败：${failureText(error)}`)
  }
  let layout
  try {
    layout = parseGraphvizLayout(rendered)
  } catch (error) {
    /* v8 ignore next -- parseGraphvizLayout 的失败都是 GraphvizLayoutError；其余属于内部不变量漂移 */
    if (!(error instanceof GraphvizLayoutError)) throw error
    throw new FigureSolverError('layout-invalid', error.message)
  }
  const provider: FigureLayoutProvider = {
    typeId: source.typeId,
    layout: request => source.capture(request, layout),
  }
  // Graphviz 图型没有端子检查；只取几何，诊断由各自的布局来源负责。
  return solveFigure(pdir, figureId, provider, resolvedStyle).geometry
}
