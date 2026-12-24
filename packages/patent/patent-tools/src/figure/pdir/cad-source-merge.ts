/**
 * 把离线验证过的 CAD 来源合并进案件级 PDIR-S。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-source-merge
 */

import type {
  FigureId,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { VerifiedCadSource } from './cad-source-store.ts'
import { PdirCompileError, addSourceRef } from './shared.ts'

/**
 * 把来源清单、导出模型引用和单模型视图关联写入 PDIR-S。
 *
 * 多模型装配的每个模型都进入 `document.sources`；`DrawingView.sourceContent`
 * 只能保存一个引用，因此仅在恰好一个导出模型时建立视图关联。清单自身摘要
 * 覆盖全部导出文件摘要，单图来源摘要绑定清单。
 * @param pdir - 已编译的 PDIR-S。
 * @param figureId - 要绑定的机械图。
 * @param verified - 从不可变存储重新验证的来源。
 * @param additionalSources - 同一来源链上的登记、映射与解析快照引用。
 * @returns 带来源引用的新 PDIR-S。
 * @throws PdirCompileError 图不存在、引用冲突或既有视图关联不一致时。
 */
export function mergeCadSourceIntoPdir(
  pdir: PdirSemantic,
  figureId: FigureId,
  verified: VerifiedCadSource,
  additionalSources: readonly SourceContentRef[] = [],
): PdirSemantic {
  const target = pdir.figures.find(figure => figure.id === figureId)
  if (target === undefined) throw new PdirCompileError('invalid-input', `PDIR 中没有图 ${figureId}`)
  const sources = new Map<string, SourceContentRef>()
  const add = (source: SourceContentRef): void => {
    addSourceRef(sources, source, 'invalid-pdir')
  }
  for (const existing of pdir.document.sources) add(existing)
  add(verified.bundleRef)
  for (const file of verified.exportFiles) add(file.source)
  for (const source of additionalSources) add(source)
  const onlyExport = verified.exportFiles.length === 1 ? verified.exportFiles[0]?.source : undefined
  let views = target.views
  if (onlyExport !== undefined) {
    views = target.views.map((view) => {
      if (view.sourceContent !== undefined && (view.sourceContent.ref !== onlyExport.ref
        || view.sourceContent.sha256 !== onlyExport.sha256
        || view.sourceContent.mediaType !== onlyExport.mediaType)) {
        throw new PdirCompileError('invalid-pdir', `图 ${figureId} 的视图 ${view.id} 已有不同来源内容`)
      }
      return { ...view, sourceContent: onlyExport }
    })
  }
  const boundTarget = { ...target, views }
  return {
    ...pdir,
    document: { ...pdir.document, sources: [...sources.values()] },
    figures: pdir.figures.map(figure => figure.id === figureId ? boundTarget : figure),
  }
}
