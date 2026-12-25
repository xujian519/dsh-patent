/**
 * 剖视图布局提供方：从 PDIR-S 的剖视载荷重建图型输入，交给
 * {@link layoutSectionDiagram} 计算毫米图元，再映射为 PDIR-G。
 *
 * 载荷保存了切出的轮廓、孔、剖面线与全部标注输入；来源模型字段不参与布局。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/section
 */

import type { Annotation } from '@deepseek-ai/dsh-patent-core'
import type { FigureLayoutProvider } from '../contracts.ts'
import { FigureSolverError } from '../contracts.ts'
import { componentIndex, requireComponent } from '../../pdir/shared.ts'
import type { SectionHatch, SectionPayload } from '../../pdir/payload-electrical-mechanical.ts'
import { layoutSectionDiagram } from '../../primitives/section-layout.ts'
import type { SectionDiagramInput } from '../../primitives/section-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'

/** 剖视图规范图型 id。 */
export const SECTION_TYPE_ID = 'mechanical.section'

/** 把剖视载荷 hatch 映射为布局提供方输入。 */
function layoutHatch(hatch: SectionHatch): NonNullable<SectionDiagramInput['parts'][number]['hatch']> {
  if (hatch === 'none' || hatch === 'solid') return hatch
  return {
    angleDeg: hatch.angleDeg,
    spacingMm: hatch.spacingMm,
    direction: hatch.direction,
  }
}

/** 按 kind 与文本取尚未配对的标注；标注被删除时不返回。 */
function takeAnnotation(
  annotations: readonly Annotation[],
  used: Set<Annotation>,
  kind: Annotation['kind'],
  text: string,
): Annotation | undefined {
  const annotation = annotations.find(candidate =>
    !used.has(candidate) && candidate.kind === kind && candidate.text === text)
  if (annotation !== undefined) used.add(annotation)
  return annotation
}

/** 剖视图布局提供方。 */
export const SECTION_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: SECTION_TYPE_ID,
  layout({ figure, document, style }) {
    const payload = figure.payload as SectionPayload
    const section = payload.cross_section
    const components = componentIndex(document)
    const used = new Set<Annotation>()
    // 标注按 kind 与文本对齐到载荷条目，不按声明顺序：标注补丁可重排或删除标注。
    const labelEntries = section.labels.flatMap((label) => {
      const annotation = takeAnnotation(figure.annotations, used, 'numeral', label.text)
      return annotation === undefined ? [] : [{ label, annotation }]
    })
    const markEntries = section.cuttingMarks.flatMap((mark) => {
      const annotation = takeAnnotation(figure.annotations, used, 'text', mark.id)
      return annotation === undefined ? [] : [{ mark, annotation }]
    })
    const input: SectionDiagramInput = {
      ...(section.outline === undefined ? {} : { outline: section.outline }),      parts: section.parts.map((part, index) => {
        if (part.outline === undefined) {
          throw new FigureSolverError('layout-invalid', `剖视图 ${String(figure.id)} 的零件 #${String(index + 1)} 没有轮廓`)
        }
        const component = requireComponent(components, part.componentId, SECTION_TYPE_ID)
        const label = component.name.trim()
        return {
          ...(label === '' ? {} : { label }),
          ...(part.partGroup === undefined ? {} : { partGroup: part.partGroup }),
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
          hatch: layoutHatch(part.hatch),
          ...(part.strokeWidthMm === undefined ? {} : { strokeWidthMm: part.strokeWidthMm }),
        }
      }),
      labels: labelEntries.map(({ label }) => ({
        text: label.text,
        at: label.at,
        ...(label.from === undefined ? {} : { from: label.from }),
      })),
      centerlines: section.centerlines.map(line => ({ from: line.from, to: line.to })),
      cuttingMarks: markEntries.map(({ mark }) => ({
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
        ...labelEntries.map(({ annotation }) => annotation.id),
        ...markEntries.map(({ annotation }) => annotation.id),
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
