/**
 * 附图布局入口：选择图型提供方、校验语义审批并通过后产出 PDIR-G。
 *
 * 本函数是 `PdirGeometry` 的唯一构造入口。渲染器拿到的是全毫米图元、五类
 * `GeometryOwner` 与逐视图 `anchors`，不再从 PDIR-S 或旧工具 JSON 推导坐标。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/solve
 */

import type {
  FigureId,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { assertSemanticApproved } from '../semantics/approval.ts'
import { FigureSolverError } from './contracts.ts'
import type { FigureLayoutProvider } from './contracts.ts'
import type { ResolvedStyle } from '../primitives/drawing-style.ts'
import { resolveDrawingStyle } from '../style.ts'
import type { TerminalFinding } from './terminal.ts'
import { assertFigureLayout } from './validate.ts'

/**
 * 取待求解的图；缺图即调用方的图 id 与 PDIR 不一致。
 * @param pdir - 案件级 PDIR-S。
 * @param figureId - 待求解的图 id。
 * @returns 图中登记的附图节点。
 * @throws FigureSolverError 图不存在时。
 */
export function requireFigure(pdir: PdirSemantic, figureId: FigureId): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  if (figure === undefined) {
    throw new FigureSolverError('figure-missing', `PDIR 中没有图 ${figureId}`)
  }
  return figure
}

/**
 * 求解一张附图的 PDIR-G。
 *
 * 先确认图存在、提供方与图型一致、PDIR 已取得 `figure-semantic` 审批，再运行
 * 提供方的纯布局并校验输出。任何一步失败都不产生部分几何。
 * @param pdir - 案件级 PDIR-S；只读取，不修改。
 * @param figureId - 待求解的图 id。
 * @param provider - 该图型的布局提供方。
 * @param style - 解析后的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 可直接交给渲染器序列化的 PDIR-G，以及布局阶段的端子诊断。
 * @throws FigureSolverError 图不存在、提供方图型不符或布局违反结构不变量时。
 * @throws SemanticApprovalError PDIR 缺少语义确认或确认已过期时。
 */
export function solveFigure(
  pdir: PdirSemantic,
  figureId: FigureId,
  provider: FigureLayoutProvider,
  style?: ResolvedStyle,
): SolvedFigure {
  const figure = requireFigure(pdir, figureId)
  if (figure.typeId !== provider.typeId) {
    throw new FigureSolverError(
      'layout-invalid',
      `布局提供方登记为 ${provider.typeId}，图 ${figure.id} 是 ${figure.typeId}`,
    )
  }
  assertSemanticApproved(pdir)
  const resolvedStyle = style ?? resolveDrawingStyle({ office: 'cnipa', typeId: provider.typeId })
  const layout = provider.layout({ figure, document: pdir.document, style: resolvedStyle })
  assertFigureLayout(figure, layout, { requirePresentation: true })
  return {
    geometry: {
      version: 2,
      figureId: figure.id,
      widthMm: layout.widthMm,
      heightMm: layout.heightMm,
      elements: layout.elements,
      anchors: layout.anchors,
    },
    terminalFindings: layout.terminalFindings ?? [],
  }
}

/** 求解结果：PDIR-G 与不进入几何的布局诊断。 */
export type SolvedFigure = {
  readonly geometry: PdirGeometry
  /** 端子检查失败项；构建方据此生成交付警告。 */
  readonly terminalFindings: readonly TerminalFinding[]
}
