/**
 * 外观设计视图排布提供方：从 PDIR-S 的视图尺寸与内联矢量来源重建图型输入，
 * 交给 {@link layoutAppearanceViewSheet} 计算单元格、缩放与视图名位置，再映射
 * 为 PDIR-G。
 *
 * 视图片段是不透明外部内容，PDIR-G 只记录其落版外框；渲染器按视图
 * `sourceContent` 嵌入原片段。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/appearance
 */

import type { FigureLayoutProvider } from '../contracts.ts'
import { FigureSolverError } from '../contracts.ts'
import { readInlineSvgBody } from '../../pdir/appearance-escape.ts'
import { APPEARANCE_VIEW_NAMES, layoutAppearanceViewSheet } from '../../primitives/appearance-layout.ts'
import type { AppearanceSheetInput, AppearanceViewName } from '../../primitives/appearance-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'

/** 外观设计图型规范 id。 */
export const APPEARANCE_TYPE_ID = 'appearance.view'

/** 视图名是否为可提交的六面正投影视图名。 */
function isViewName(name: string | undefined): name is AppearanceViewName {
  return name !== undefined && (APPEARANCE_VIEW_NAMES as readonly string[]).includes(name)
}

/** 外观设计布局提供方。 */
export const APPEARANCE_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: APPEARANCE_TYPE_ID,
  layout({ figure, style }) {
    const payload = figure.payload as {
      readonly appearance: {
        readonly views: readonly { readonly widthMm: number; readonly heightMm: number }[]
        readonly extras: readonly { readonly widthMm: number; readonly heightMm: number }[]
        readonly captionFontMm?: number
      }
    }
    const basicCount = payload.appearance.views.length
    if (figure.views.length !== basicCount + payload.appearance.extras.length) {
      throw new FigureSolverError('layout-invalid', `外观设计 ${String(figure.id)} 的视图数与载荷不符`)
    }
    const cells = figure.views.map((view, index) => {
      const geometry = index < basicCount
        ? payload.appearance.views[index]
        : payload.appearance.extras[index - basicCount]
      /* v8 ignore next 3 -- 前面的视图数校验保证该索引在载荷中存在 */
      if (geometry === undefined) {
        throw new FigureSolverError('layout-invalid', `外观设计 ${String(figure.id)} 缺少视图 #${String(index + 1)} 的尺寸`)
      }
      if (view.sourceContent === undefined) {
        throw new FigureSolverError('layout-invalid', `外观设计 ${String(figure.id)} 的视图 #${String(index + 1)} 没有矢量来源`)
      }
      return {
        index,
        name: view.name,
        body: readInlineSvgBody(view.sourceContent, APPEARANCE_TYPE_ID, `视图 ${String(view.name ?? index + 1)} 的矢量来源`),
        widthMm: geometry.widthMm,
        heightMm: geometry.heightMm,
      }
    })
    const views = cells.slice(0, basicCount).map((cell) => {
      if (!isViewName(cell.name)) {
        throw new FigureSolverError('layout-invalid', `外观设计 ${String(figure.id)} 的视图名不是六面正投影视图名：${String(cell.name)}`)
      }
      return { name: cell.name, body: cell.body, widthMm: cell.widthMm, heightMm: cell.heightMm }
    })
    const extras = cells.slice(basicCount).map((cell) => {
      if (cell.name === undefined || cell.name.trim() === '') {
        throw new FigureSolverError('layout-invalid', `外观设计 ${String(figure.id)} 的附加视图缺少名称`)
      }
      return { name: cell.name, body: cell.body, widthMm: cell.widthMm, heightMm: cell.heightMm }
    })
    const input: AppearanceSheetInput = {
      views,
      extras,
      ...(payload.appearance.captionFontMm === undefined ? {} : { captionFontMm: payload.appearance.captionFontMm }),
    }
    const viewId = primaryViewId(figure)
    const refs = {
      figure,
      viewId,
      componentIds: [],
      relationIds: [],
      annotationIds: [],
    }
    const result = layoutAppearanceViewSheet(input, { viewIds: figure.views.map(view => view.id) }, style)
    return toFigureLayout(result.layout, refs)
  },
}
