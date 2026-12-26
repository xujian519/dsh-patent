/**
 * CAD 来源或映射变更的只读影响报告。
 *
 * legacy 反查扫描当前指针再按 artifactRef 读取制品，不依赖可能缺项的索引；受管
 * 路径由显式项目读取器只枚举所选 `ProjectRef`。报告只写入内容寻址资源，不改图
 * 指针，也不签发或迁移审批回执。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-source-impact
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  canonicalJson,
  parseDrawingArtifactJson,
  readDrawingArtifactVersion,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type {
  ApprovalScope,
  CadSourceScope,
  DrawingArtifact,
  FigureId,
  PdirSemantic,
  SourceContentRef,
  SpecLinkFinding,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact, putCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'
import { findSpecLinkFindings } from './annotation/spec-link.ts'
import { caseSemanticDigest, figureSourceDigest } from './pdir/expectation.ts'
import { readCurrentFigurePointerFile } from './pdir/source-store.ts'

const TOOL = 'cad_source_impact'
const SHA256 = /^[0-9a-f]{64}$/u

/** 一次来源/映射替换及可选几何解释。几何指纹只解释变化，不延续审批。 */
export type CadSourceImpactChange = {
  readonly oldSourceRef: SourceContentRef
  readonly newSourceRef: SourceContentRef
  readonly oldMappingRef?: SourceContentRef
  readonly newMappingRef?: SourceContentRef
  readonly geometryFingerprint?: { readonly old: string; readonly new: string }
  readonly specification?: string
}

/** 从当前指针或项目当前修订得到的只读图快照。 */
export type CadSourceImpactCurrentArtifact = {
  readonly scope: CadSourceScope
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly pdir: PdirSemantic
}

/** legacy 或受管项目实现的影响报告读写端口。 */
export type CadSourceImpactReader = {
  readonly scope: CadSourceScope
  /** 只返回本作用域的当前图；实现不得回落到全局制品索引。 */
  listCurrentArtifacts(): Promise<readonly CadSourceImpactCurrentArtifact[]>
  /** 把 canonical 报告写入本作用域 CAS。 */
  writeReport(canonicalReport: string): Promise<SourceContentRef>
}

/** 单张受影响图的旧/预期摘要与必须重做的审批。 */
export type CadSourceImpactFigure = {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly old: {
    readonly semanticDigest: string
    readonly figureSourceDigest: string
  }
  readonly expected: {
    readonly semanticDigest: string
    readonly figureSourceDigest: string
  }
  readonly referencedOldRefs: readonly string[]
  readonly newArtifactIdentityRequired: true
  readonly approvalContinuity: false
  readonly invalidatedApprovalScopes: readonly ApprovalScope[]
  readonly requiresProfessionalReview: true
  readonly specLinkFindings: readonly SpecLinkFinding[]
}

/** 可 canonical 持久化的 CAD 变更影响报告。 */
export type CadSourceImpactReport = {
  readonly schemaVersion: 1
  readonly scope: CadSourceScope
  readonly change: {
    readonly oldSourceRef: SourceContentRef
    readonly newSourceRef: SourceContentRef
    readonly oldMappingRef?: SourceContentRef
    readonly newMappingRef?: SourceContentRef
    readonly geometryFingerprintChanged: boolean
  }
  readonly affectedFigures: readonly CadSourceImpactFigure[]
  readonly summary: {
    readonly affectedCount: number
    readonly approvalsAutomaticallyMigrated: false
    readonly pointersModified: false
  }
}

/** 生成结果；报告已写入 CAS，引用可离线重读。 */
export type GeneratedCadSourceImpactReport = {
  readonly report: CadSourceImpactReport
  readonly ref: SourceContentRef
}

function fail(code: 'invalid_tool_input' | 'file_conflict' | 'tool_execution_failed', message: string): never {
  throw new PatentToolError(code, message, { tool: TOOL })
}

function assertContentRef(value: SourceContentRef, label: string, kind: 'source' | 'mapping'): void {
  if (!SHA256.test(value.sha256) || value.mediaType !== 'application/json') {
    fail('invalid_tool_input', `${label} 必须是带完整摘要的 application/json 引用`)
  }
  if (kind === 'source') {
    if (value.ref !== `cad_source_bundle@${value.sha256}`) {
      fail('invalid_tool_input', `${label} 必须是 cad_source_bundle@<摘要>`)
    }
    return
  }
  const prefix = value.ref.slice(0, value.ref.indexOf('@'))
  if ((prefix !== 'cad_mapping_resolution' && prefix !== 'cad_binding_table')
    || value.ref !== `${prefix}@${value.sha256}`) {
    fail('invalid_tool_input', `${label} 必须是 cad_mapping_resolution 或 cad_binding_table 的完整引用`)
  }
}

function validateChange(change: CadSourceImpactChange): void {
  assertContentRef(change.oldSourceRef, 'oldSourceRef', 'source')
  assertContentRef(change.newSourceRef, 'newSourceRef', 'source')
  if ((change.oldMappingRef === undefined) !== (change.newMappingRef === undefined)) {
    fail('invalid_tool_input', 'oldMappingRef 与 newMappingRef 必须同时给出或同时省略')
  }
  if (change.oldMappingRef !== undefined && change.newMappingRef !== undefined) {
    assertContentRef(change.oldMappingRef, 'oldMappingRef', 'mapping')
    assertContentRef(change.newMappingRef, 'newMappingRef', 'mapping')
    const oldPrefix = change.oldMappingRef.ref.split('@')[0]
    const newPrefix = change.newMappingRef.ref.split('@')[0]
    if (oldPrefix !== newPrefix) fail('invalid_tool_input', '新旧映射引用必须属于同一资源种类')
  }
}

function replaceRefs(pdir: PdirSemantic, change: CadSourceImpactChange): PdirSemantic {
  const replacements = new Map<string, SourceContentRef>([[change.oldSourceRef.ref, change.newSourceRef]])
  if (change.oldMappingRef !== undefined && change.newMappingRef !== undefined) {
    replacements.set(change.oldMappingRef.ref, change.newMappingRef)
  }
  const sources = new Map<string, SourceContentRef>()
  for (const source of pdir.document.sources) {
    sources.set(source.ref, replacements.get(source.ref) ?? source)
  }
  return {
    ...pdir,
    document: { ...pdir.document, sources: [...sources.values()] },
  }
}

function affectedFigure(
  artifact: CadSourceImpactCurrentArtifact,
  change: CadSourceImpactChange,
  geometryChanged: boolean,
): CadSourceImpactFigure | undefined {
  const oldRefs = [
    ...(change.oldSourceRef.ref === change.newSourceRef.ref ? [] : [change.oldSourceRef.ref]),
    ...(change.oldMappingRef !== undefined && change.newMappingRef !== undefined
      && change.oldMappingRef.ref !== change.newMappingRef.ref ? [change.oldMappingRef.ref] : []),
  ]
  const referencedOldRefs = oldRefs.filter(ref => artifact.pdir.document.sources.some(source => source.ref === ref))
  if (referencedOldRefs.length === 0 && !geometryChanged) return undefined
  if (geometryChanged && referencedOldRefs.length === 0
    && !artifact.pdir.document.sources.some(source => source.ref === change.oldSourceRef.ref)) return undefined
  const replaced = replaceRefs(artifact.pdir, change)
  const figure = replaced.figures.find(candidate => candidate.id === artifact.figureId)
  if (figure === undefined) fail('file_conflict', `制品 ${artifact.artifactRef} 中缺少图 ${artifact.figureId}`)
  return {
    figureId: artifact.figureId,
    figureNumber: artifact.figureNumber,
    artifactRef: artifact.artifactRef,
    artifactDigest: artifact.artifactDigest,
    old: {
      semanticDigest: caseSemanticDigest(artifact.pdir),
      figureSourceDigest: figureSourceDigest(artifact.pdir, figure),
    },
    expected: {
      semanticDigest: caseSemanticDigest(replaced),
      figureSourceDigest: figureSourceDigest(replaced, figure),
    },
    referencedOldRefs,
    newArtifactIdentityRequired: true,
    approvalContinuity: false,
    invalidatedApprovalScopes: ['figure-semantic', 'figure-delivery'],
    requiresProfessionalReview: true,
    specLinkFindings: change.specification === undefined
      ? []
      : findSpecLinkFindings({ specification: change.specification, pdir: artifact.pdir, figureId: artifact.figureId }),
  }
}

/**
 * 按已枚举的当前图构造报告正文；本函数不读写任何材料。
 * @param scope - 报告所属案件或项目作用域。
 * @param artifacts - 读取器返回的当前图；其他作用域会被过滤。
 * @param change - 来源/映射替换与可选几何解释。
 * @returns canonical 可序列化的影响报告。
 */
export function buildCadSourceImpactReport(
  scope: CadSourceScope,
  artifacts: readonly CadSourceImpactCurrentArtifact[],
  change: CadSourceImpactChange,
): CadSourceImpactReport {
  validateChange(change)
  const geometryChanged = change.geometryFingerprint !== undefined
    && change.geometryFingerprint.old !== change.geometryFingerprint.new
  const scopeKey = canonicalJson(scope)
  const affectedFigures = artifacts
    .filter(artifact => canonicalJson(artifact.scope) === scopeKey)
    .flatMap((artifact) => {
      const affected = affectedFigure(artifact, change, geometryChanged)
      return affected === undefined ? [] : [affected]
    })
    .sort((left, right) => left.figureNumber - right.figureNumber
      || left.figureId.localeCompare(right.figureId, 'en'))
  return {
    schemaVersion: 1,
    scope,
    change: {
      oldSourceRef: change.oldSourceRef,
      newSourceRef: change.newSourceRef,
      ...(change.oldMappingRef === undefined ? {} : { oldMappingRef: change.oldMappingRef }),
      ...(change.newMappingRef === undefined ? {} : { newMappingRef: change.newMappingRef }),
      geometryFingerprintChanged: geometryChanged,
    },
    affectedFigures,
    summary: {
      affectedCount: affectedFigures.length,
      approvalsAutomaticallyMigrated: false,
      pointersModified: false,
    },
  }
}

/**
 * 从读取器枚举当前图、生成报告并把 canonical JSON 写入该作用域 CAS。
 * @param reader - legacy 当前指针读取器或受管项目只读端口。
 * @param change - 来源/映射替换。
 * @returns 报告和可重读的 CAS 引用。
 */
export async function generateCadSourceImpactReport(
  reader: CadSourceImpactReader,
  change: CadSourceImpactChange,
): Promise<GeneratedCadSourceImpactReport> {
  const artifacts = await reader.listCurrentArtifacts()
  const report = buildCadSourceImpactReport(reader.scope, artifacts, change)
  const text = canonicalJson(report)
  const ref = await reader.writeReport(text)
  if (ref.mediaType !== 'application/json' || ref.ref !== `cad_source_impact@${ref.sha256}`
    || ref.sha256 !== sha256Hex(text)) {
    fail('file_conflict', `影响报告写入回执 ${ref.ref} 与 canonical 正文摘要不符`)
  }
  return { report, ref }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/**
 * 创建 legacy 案卷影响报告读取器：只扫描当前指针目录，不调用 `listArtifacts()`。
 * @param caseDir - 已授权的案卷根目录。
 * @param scope - case 作用域。
 * @returns 只读当前图和报告写入端口。
 */
export function createLegacyCadSourceImpactReader(
  caseDir: string,
  scope: Extract<CadSourceScope, { readonly scopeType: 'case' }>,
): CadSourceImpactReader {
  return {
    scope,
    async listCurrentArtifacts() {
      const root = resolveConfinedPath('figure-sources/current', caseDir, '附图当前指针目录', message =>
        new PatentToolError('path_not_allowed', message, { tool: TOOL }))
      let entries
      try {
        entries = await readdir(root, { withFileTypes: true })
      } catch (error) {
        if (isMissing(error)) return []
        fail('tool_execution_failed', `当前指针目录不可读：${error instanceof Error ? error.message : String(error)}`)
      }
      const names = entries.filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        .map(entry => entry.name)
        .sort((left, right) => left.localeCompare(right, 'en'))
      const current: CadSourceImpactCurrentArtifact[] = []
      for (const name of names) {
        const pointer = await readCurrentFigurePointerFile(join(root, name))
        if (pointer === undefined) continue
        if (pointer.caseId !== scope.caseId) {
          fail('file_conflict', `当前指针 ${name} 属于案件 ${pointer.caseId}，不是 ${scope.caseId}`)
        }
        const loaded = await getArtifact(caseDir, pointer.artifactRef)
        let artifact: DrawingArtifact
        try {
          const parsed: unknown = JSON.parse(loaded.text)
          if (readDrawingArtifactVersion(parsed as { readonly version?: unknown }) !== 2) continue
          artifact = parseDrawingArtifactJson(loaded.text)
        } catch (error) {
          fail('file_conflict', `当前指针 ${name} 指向的制品不可解析：${error instanceof Error ? error.message : String(error)}`)
        }
        if (artifact.figureId !== pointer.figureId || artifact.figureNumber !== pointer.figureNumber) {
          fail('file_conflict', `当前指针 ${name} 与制品 ${pointer.artifactRef} 的图身份不符`)
        }
        current.push({
          scope,
          figureId: pointer.figureId,
          figureNumber: pointer.figureNumber,
          artifactRef: pointer.artifactRef,
          artifactDigest: artifact.digests.artifactDigest,
          pdir: artifact.pdir,
        })
      }
      return current
    },
    async writeReport(text) {
      const meta = await putCadResource(caseDir, scope, 'cad_source_impact', text)
      return {
        ref: meta.ref,
        sha256: meta.digest,
        mediaType: 'application/json',
      }
    },
  }
}
