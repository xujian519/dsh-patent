/**
 * 电路图布局提供方：从 PDIR-S 的电路载荷与案件级组件名重建图型输入，交给
 * {@link layoutCircuitDiagram} 计算毫米图元，再映射为 PDIR-G。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/circuit
 */

import type { PdirDocument, PdirFigure } from '@deepseek-ai/dsh-patent-core'
import type { FigureLayoutProvider } from '../contracts.ts'
import { FigureSolverError } from '../contracts.ts'
import { componentIndex, requireComponent } from '../../pdir/shared.ts'
import type { CircuitPayload } from '../../pdir/payload-electrical-mechanical.ts'
import { layoutCircuitDiagram } from '../../primitives/circuit-layout.ts'
import type { CircuitDiagramInput } from '../../primitives/circuit-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'
import type { LayoutRefs } from './common.ts'

/** 电路图规范图型 id。 */
export const CIRCUIT_TYPE_ID = 'electrical.circuit'

/** 从 PDIR 重建电路图输入。 */
function circuitInput(figure: PdirFigure, document: PdirDocument): CircuitDiagramInput {
  const payload = figure.payload as CircuitPayload
  const components = componentIndex(document)
  const elements = payload.circuit.components.map((entry) => {
    const component = requireComponent(components, entry.componentId, CIRCUIT_TYPE_ID)
    const label = component.name.trim()
    return {
      id: String(entry.componentId),
      kind: entry.kind,
      ...(label === '' ? {} : { label }),
      col: entry.col,
      row: entry.row,
    }
  })
  const relations = new Map(document.relations.map(relation => [relation.id, relation]))
  const connections = figure.relations.map((id) => {
    const relation = relations.get(id)
    if (relation === undefined) {
      throw new FigureSolverError('layout-invalid', `电路图 ${String(figure.id)} 引用了案件文档中不存在的关系 ${String(id)}`)
    }
    return {
      from: String(relation.source),
      to: String(relation.target),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
  return {
    components: elements,
    connections,
    ...(payload.circuit.cellWidthMm === undefined ? {} : { cellWidthMm: payload.circuit.cellWidthMm }),
    ...(payload.circuit.cellHeightMm === undefined ? {} : { cellHeightMm: payload.circuit.cellHeightMm }),
  }
}

/** 电路图布局提供方。 */
export const CIRCUIT_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: CIRCUIT_TYPE_ID,
  layout({ figure, document, style }) {
    const payload = figure.payload as CircuitPayload
    const refs: LayoutRefs = {
      figure,
      viewId: primaryViewId(figure),
      componentIds: payload.circuit.components.map(entry => entry.componentId),
      relationIds: figure.relations,
      annotationIds: [],
    }
    return toFigureLayout(
      layoutCircuitDiagram(circuitInput(figure, document), {
        viewId: refs.viewId,
        figureId: figure.id,
        componentIds: refs.componentIds,
        relationIds: refs.relationIds,
      }, style),
      refs,
    )
  },
}
