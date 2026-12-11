/**
 * 剖视图布局提供方：从 PDIR-S 的剖视载荷重建图型输入，交给
 * {@link layoutSectionDiagram} 计算毫米图元，再映射为 PDIR-G。
 *
 * 载荷保存了切出的轮廓、孔、剖面线与全部标注输入；来源模型字段不参与布局。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/section
 */

import type { FigureLayoutProvider } from '../contracts.ts'
import { FigureSolverError } from '../contracts.ts'
import { componentIndex, requireComponent } from '../../pdir/shared.ts'
import type { SectionPayload } from '../../pdir/payload-electrical-mechanical.ts'
import { layoutSectionDiagram } from '../../primitives/section-layout.ts'
import type { SectionDiagramInput } from '../../primitives/section-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'

/** 剖视图规范图型 id。 */
export const SECTION_TYPE_ID = 'mechanical.section'

/** 剖视图布局提供方。 */
export const SECTION_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: SECTION_TYPE_ID,
  layout({ figure, document, style }) {
    const payload = figure.payload as SectionPayload
    const section = payload.cross_section
    const components = componentIndex(document)
    // 按标号文本对齐，不按数组下标：标注补丁可以删除或重排 numeral 标注。
    const numeralHints = new Map<string, { readonly xMm: number; readonly yMm: number }>()
    for (const annotation of figure.annotations) {
      if (annotation.kind !== 'numeral' || annotation.text === undefined || annotation.anchorHintMm === undefined) continue
      numeralHints.set(annotation.text, annotation.anchorHintMm)
    }
    const input: SectionDiagramInput = {
      ...(section.outline === undefined ? {} : { outline: section.outline }),      parts: section.parts.map((part, index) => {
        if (part.outline === undefined) {
          throw new FigureSolverError('layout-invalid', `剖视图 ${String(figure.id)} 的零件 #${String(index + 1)} 没有轮廓`)
        }
        const component = requireComponent(components, part.componentId, SECTION_TYPE_ID)
        const label = component.name.trim()
        return {
          ...(label === '' ? {} : { label }),
          outline: part.outline,
          ...(part.holes === undefined ? {} : { holes: part.holes }),
          ...(part.hatchSegments === undefined
            ? {}
            : {
              hatchSegments: part.hatchSegments.map(segment => ({
                from: segment.from,
                to: segment.to,
              })),
            }),
          hatch: part.hatch === 'none'
            ? 'none' as const
            : {
              angleDeg: part.hatch.angleDeg,
              spacingMm: part.hatch.spacingMm,
              direction: part.hatch.direction,
            },
          ...(part.strokeWidthMm === undefined ? {} : { strokeWidthMm: part.strokeWidthMm }),
        }
      }),
      labels: section.labels.map((label) => {
        const hint = numeralHints.get(label.text)
        return {
          text: label.text,
          at: label.at,
          ...(hint === undefined ? {} : { anchorHintMm: [hint.xMm, hint.yMm] as const }),
          ...(label.from === undefined ? {} : { from: label.from }),
        }
      }),
      centerlines: section.centerlines.map(line => ({ from: line.from, to: line.to })),
      cuttingMarks: section.cuttingMarks.map(mark => ({
        id: mark.id,
        from: mark.from,
        to: mark.to,
        arrow: mark.arrow,
      })),
      breakLines: section.breakLines.map(line => ({
        from: line.from,
        to: line.to,
        ...(line.style === undefined ? {} : { style: line.style }),
        ...(line.amplitudeMm === undefined ? {} : { amplitudeMm: line.amplitudeMm }),
        ...(line.teeth === undefined ? {} : { teeth: line.teeth }),
      })),
      ...(section.labelFontSizeMm === undefined ? {} : { labelFontSizeMm: section.labelFontSizeMm }),
      strokeWidthMm: section.strokeWidthMm,
      thinStrokeWidthMm: section.thinStrokeWidthMm,
    }
    const viewId = primaryViewId(figure)
    const refs = {
      figure,
      viewId,
      componentIds: section.parts.map(part => part.componentId),
      relationIds: [],
      annotationIds: [
        ...figure.annotations.filter(annotation => annotation.kind === 'numeral').map(annotation => annotation.id),
        ...figure.annotations.filter(annotation => annotation.kind === 'text').map(annotation => annotation.id),
      ],
    }
    return toFigureLayout(
      layoutSectionDiagram(input, {
        viewId,
        figureId: figure.id,
        componentIds: refs.componentIds,
        annotationIds: refs.annotationIds,
      }, style),
      refs,
    )
  },
}
