/**
 * 技术特征覆盖矩阵的客户端安全输入。
 * @module @deepseek-ai/dsh-patent-core/workbench/feature-coverage
 */

import type { SourceContentRef } from '../figure/pdir.ts'

/** 一个权项特征及其可选的图面、几何事实声明。 */
export type FeatureCoverageFeature = {
  /** 权利要求标识（如 `claim_1`）。 */
  readonly claimId: string
  /** 技术特征原文。 */
  readonly feature: string
  /** 是否必须由图面表达；`false` 表示无需图示。 */
  readonly figureNeeded?: boolean
  /** 显式声明的附图标记号。 */
  readonly refNumbers?: readonly string[]
  /** 显式声明的图面关系。 */
  readonly relation?: {
    readonly source: string
    readonly target: string
    readonly kind?: string
    readonly direction?: 'directed' | 'undirected'
  }
  /** 可选的不可变几何事实引用。 */
  readonly geometryFactRefs?: readonly SourceContentRef[]
}
