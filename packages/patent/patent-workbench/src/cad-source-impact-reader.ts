/**
 * 受管项目的 CAD 变更影响读取适配器。
 *
 * 枚举只从显式 `ProjectRef` 的案件概要与项目快照读取，写报告则使用调用方提供的
 * 同作用域内容寻址写入端口；适配器自身不修改图指针或审批。
 * @module @deepseek-ai/dsh-patent-workbench/cad-source-impact-reader
 */

import type {
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { ProjectRef } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type {
  CadSourceImpactCurrentArtifact,
  CadSourceImpactReader,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { ManagedWorkbenchProjectReader } from './project-workbench-reader.ts'

type ProjectImpactReads = Pick<
  ManagedWorkbenchProjectReader,
  'readProjectCaseSummary' | 'readProjectFigureSnapshot'
>

/** 为单个受管项目创建影响报告读写端口。 */
export class ManagedCadSourceImpactReader implements CadSourceImpactReader {
  readonly scope: Extract<CadSourceScope, { readonly scopeType: 'project' }>
  private readonly reader: ProjectImpactReads
  private readonly project: ProjectRef
  private readonly write: (canonicalReport: string) => Promise<SourceContentRef>

  /**
   * @param options - 项目读取器、显式项目身份与同作用域 CAS 写入函数。
   */
  constructor(options: {
    readonly reader: ProjectImpactReads
    readonly project: ProjectRef
    readonly writeReport: (canonicalReport: string) => Promise<SourceContentRef>
  }) {
    this.reader = options.reader
    this.project = options.project
    this.write = options.writeReport
    this.scope = {
      scopeType: 'project',
      matterId: String(options.project.matterId),
      projectId: String(options.project.projectId),
    }
  }

  /**
   * 读取所选项目的当前图快照；不查询其它项目或共享兼容投影。
   * @returns 带显式项目作用域的当前制品列表。
   */
  async listCurrentArtifacts(): Promise<readonly CadSourceImpactCurrentArtifact[]> {
    const summary = await this.reader.readProjectCaseSummary(this.project)
    const artifacts: CadSourceImpactCurrentArtifact[] = []
    for (const version of summary.currentVersions) {
      const snapshot = await this.reader.readProjectFigureSnapshot(this.project, String(version.figureId))
      artifacts.push({
        scope: this.scope,
        figureId: snapshot.figureId,
        figureNumber: snapshot.figureNumber,
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        pdir: snapshot.pdir.semantic,
      })
    }
    return artifacts
  }

  /**
   * 调用方提供的项目作用域写入端口保存 canonical 报告。
   * @param canonicalReport - 影响报告 canonical JSON。
   * @returns 内容寻址报告引用。
   */
  writeReport(canonicalReport: string): Promise<SourceContentRef> {
    return this.write(canonicalReport)
  }
}
