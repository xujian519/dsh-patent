/**
 * 曲线图布局提供方：从 PDIR-S 的曲线载荷重建图型输入，交给
 * {@link layoutPlotDiagram} 计算毫米图元，再映射为 PDIR-G。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/plot
 */

import type { FigureLayoutProvider } from '../contracts.ts'
import type { PlotPayload } from '../../pdir/payload-electrical-mechanical.ts'
import { layoutPlotDiagram } from '../../primitives/plot-layout.ts'
import type { PlotDiagramInput } from '../../primitives/plot-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'

/** 曲线图规范图型 id。 */
export const PLOT_TYPE_ID = 'mechanical.plot'

/** 曲线图布局提供方。 */
export const PLOT_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: PLOT_TYPE_ID,
  layout({ figure, style }) {
    const payload = figure.payload as PlotPayload
    const input: PlotDiagramInput = {
      series: payload.plot.series.map(series => ({
        ...(series.name === undefined ? {} : { name: series.name }),
        points: series.points.map(point => [point[0], point[1]] as const),
        marker: series.marker,
      })),
      xLabel: payload.plot.xLabel,
      yLabel: payload.plot.yLabel,
      ...(payload.plot.xUnit === undefined ? {} : { xUnit: payload.plot.xUnit }),
      ...(payload.plot.yUnit === undefined ? {} : { yUnit: payload.plot.yUnit }),
      ...(payload.plot.xRange === undefined ? {} : { xRange: payload.plot.xRange }),
      ...(payload.plot.yRange === undefined ? {} : { yRange: payload.plot.yRange }),
      ...(payload.plot.tickCount === undefined ? {} : { tickCount: payload.plot.tickCount }),
      ...(payload.plot.showGrid === undefined ? {} : { showGrid: payload.plot.showGrid }),
    }
    const viewId = primaryViewId(figure)
    const refs = {
      figure,
      viewId,
      componentIds: [],
      relationIds: [],
      annotationIds: [],
    }
    return toFigureLayout(layoutPlotDiagram(input, { viewId, figureId: figure.id }, style), refs)
  },
}
