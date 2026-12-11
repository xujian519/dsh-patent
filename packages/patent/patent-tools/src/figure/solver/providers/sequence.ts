/**
 * 时序图布局提供方：从 PDIR-S 的参与者、消息关系与载荷重建图型输入，交给
 * {@link layoutSequenceDiagram} 计算毫米图元，再映射为 PDIR-G。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/sequence
 */

import type { FigureLayoutProvider } from '../contracts.ts'
import { FigureSolverError } from '../contracts.ts'
import { componentIndex, relationIndex } from '../../pdir/shared.ts'
import type { SequenceDiagramPayload } from '../../pdir/payload.ts'
import { layoutSequenceDiagram } from '../../primitives/sequence-layout.ts'
import type { SequenceDiagramInput } from '../../primitives/sequence-layout.ts'
import { primaryViewId, toFigureLayout } from './common.ts'

/** 时序图规范图型 id。 */
export const SEQUENCE_TYPE_ID = 'software.sequence'

/** 时序图布局提供方。 */
export const SEQUENCE_LAYOUT_PROVIDER: FigureLayoutProvider = {
  typeId: SEQUENCE_TYPE_ID,
  layout({ figure, document, style }) {
    const payload = figure.payload as SequenceDiagramPayload
    const components = componentIndex(document)
    const relations = relationIndex(document)
    const messageKind = new Map(payload.sequence.messages.map(message => [message.relationId, message]))
    const input: SequenceDiagramInput = {
      participants: figure.components.map((id) => {
        const component = components.get(id)
        if (component === undefined) {
          throw new FigureSolverError('layout-invalid', `时序图 ${String(figure.id)} 的参与者 ${String(id)} 不在案件文档中`)
        }
        return { id: String(id), label: component.name }
      }),
      messages: figure.relations.map((id) => {
        const relation = relations.get(id)
        const message = messageKind.get(id)
        if (relation === undefined || message === undefined) {
          throw new FigureSolverError('layout-invalid', `时序图 ${String(figure.id)} 的消息 ${String(id)} 缺少关系或载荷`)
        }
        if (relation.label === undefined || relation.label.trim() === '') {
          throw new FigureSolverError('layout-invalid', `时序图 ${String(figure.id)} 的消息 ${String(id)} 没有文字`)
        }
        return {
          from: String(relation.source),
          to: String(relation.target),
          label: relation.label,
          kind: message.kind,
          activate: message.activate,
        }
      }),
      ...(payload.sequence.boxWidthMm === undefined ? {} : { boxWidthMm: payload.sequence.boxWidthMm }),
      ...(payload.sequence.messageSpacingMm === undefined ? {} : { messageSpacingMm: payload.sequence.messageSpacingMm }),
    }
    const viewId = primaryViewId(figure)
    const refs = {
      figure,
      viewId,
      componentIds: figure.components,
      relationIds: figure.relations,
      annotationIds: [],
    }
    return toFigureLayout(
      layoutSequenceDiagram(input, {
        viewId,
        figureId: figure.id,
        componentIds: refs.componentIds,
        relationIds: refs.relationIds,
      }, style),
      refs,
    )
  },
}
