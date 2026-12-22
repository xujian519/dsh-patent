/**
 * 申请文件成文预检的提供方。
 *
 * `resolveFigureInputs` 按同案验收绑定的 artifactRef / artifactDigest 读取制品，
 * 从同一 artifact 解析 `figure_analysis` 与 `numeral_table`；无法取得时返回缺失项，
 * 由调用方按 strict/review 档位阻断或提示。`auditDraft` 只调用纯函数
 * `auditFilingDraft()`，不在自身读盘。
 * @module @deepseek-ai/dsh-patent-tools/figure/filing-preflight
 */

import {
  FigureCapabilityError,
  artifactRef,
  parseDrawingArtifactJson,
  parseLegacyArtifactJson,
  readDrawingArtifactVersion,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  FilingPreflightFigureAnalysis,
  FilingPreflightFigureContent,
  FilingPreflightInputs,
  FilingPreflightNumeral,
  FilingPreflightProvider,
  FilingPreflightReport,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { auditFilingDraft } from '../tool/internal/filing-form-audit.ts'
import { legacyFigureAnalysisReason, readFigureCaseFacts } from './case-facts.ts'
import type { FigureCaseFacts } from './case-facts.ts'

/** Managed source accessors replacing case-directory reads for filing preflight. */
export interface FilingPreflightSource {
  /** Read one verified artifact text by its content-addressed reference. */
  readonly readArtifact: (ref: string) => Promise<{ readonly text: string }>
  /** Read verified figure facts for an already parsed artifact. */
  readonly readFacts: (artifact: VersionedDrawingArtifact) => Promise<FigureCaseFacts>
}

/** 预检输入解析失败：由 resolveFigureInputs 捕获并转为缺失原因。 */
function preflightInputError(message: string): FigureCapabilityError {
  return new FigureCapabilityError('invalid-input', message)
}

/** 解析后的同案 artifact 输入的缺失提示。 */
function missingInputs(reason: string): FilingPreflightInputs {
  return {
    missing: [
      { id: 'figure-analysis', label: '图面标号一致性', reason },
      { id: 'numeral-table', label: '附图标记表', reason },
    ],
  }
}

/** 解析 artifact 正文；与验收读取器使用同一版本分派。 */
function parseArtifact(text: string, ref: string): VersionedDrawingArtifact {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw preflightInputError(`artifact ${ref} 不是合法 JSON`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw preflightInputError(`artifact ${ref} 必须是 JSON 对象`)
  }
  const version = readDrawingArtifactVersion(parsed)
  try {
    return version === 2 ? parseDrawingArtifactJson(text) : parseLegacyArtifactJson(text)
  } catch (error) {
    throw preflightInputError(`artifact ${ref} 校验失败：${error instanceof Error ? error.message : /* v8 ignore next -- 核心 artifact 解析器只抛 Error */ String(error)}`)
  }
}

/** 核对解析后的 artifact 与验收绑定引用的完整摘要、artifactDigest 和图号。 */
function assertArtifactMatchesBinding(
  artifact: VersionedDrawingArtifact,
  binding: {
    readonly artifactRef: string
    readonly artifactDigest: string
    readonly figureNumber: number
  },
): void {
  if (artifactRef(artifact) !== binding.artifactRef) {
    throw preflightInputError(`artifact 的完整摘要与绑定 ${binding.artifactRef} 不一致`)
  }
  if (artifact.digests.artifactDigest !== binding.artifactDigest) {
    throw preflightInputError(`artifactDigest ${artifact.digests.artifactDigest} 与验收绑定 ${binding.artifactDigest} 不一致`)
  }
  if (artifact.figureNumber !== binding.figureNumber) {
    throw preflightInputError(`artifact 图号 ${String(artifact.figureNumber)} 与绑定图号 ${String(binding.figureNumber)} 不一致`)
  }
}

/** 确认同案多份 artifact 的 caseId 一致，并返回当前 artifact 的 caseId。 */
function assertCaseConsistency(previous: CaseId | undefined, artifact: VersionedDrawingArtifact): CaseId {
  if (previous !== undefined && artifact.caseId !== previous) {
    throw preflightInputError(`artifact 的 caseId ${artifact.caseId} 与同案其他 artifact ${previous} 不一致`)
  }
  return artifact.caseId
}

/**
 * 创建成文预检提供方。
 * @param source - Managed artifact and figure-fact readers; omitted reads from the case directory.
 * @returns 可经 `patentFigureCapabilities.filingPreflight` 发布的提供方。
 */
export function createFilingPreflightProvider(source?: FilingPreflightSource): FilingPreflightProvider {
  return {
    async resolveFigureInputs(request): Promise<FilingPreflightInputs> {
      if (request.figureCount === 0) return { missing: [] }
      const caseDir = request.caseDir
      if (source === undefined && caseDir === undefined) {
        return missingInputs('未解析到案卷目录，无法读取同案同 artifact digest 的附图制品')
      }
      if (request.bindings.length === 0) {
        return missingInputs('缺少同案同 artifact digest 的验收附图制品，无法解析 figure_analysis 与 numeral_table')
      }
      const bindings = [...request.bindings].sort((left, right) => left.figureNumber - right.figureNumber)
      if (bindings.length !== request.figureCount) {
        return missingInputs(
          `验收附图绑定只有 ${String(bindings.length)} 项，草案有 ${String(request.figureCount)} 幅图；无法覆盖全部图号`,
        )
      }
      for (const [index, binding] of bindings.entries()) {
        if (binding.figureNumber !== index + 1) {
          return missingInputs(
            `验收附图绑定的图号必须恰为 1..${String(request.figureCount)} 且不重复；第 ${String(index + 1)} 项图号为 ${String(binding.figureNumber)}`,
          )
        }
      }
      const analyses: FilingPreflightFigureAnalysis[] = []
      const figureContents: FilingPreflightFigureContent[] = []
      const numerals: FilingPreflightNumeral[] = []
      const numeralSeen = new Set<string>()
      const legacyFigures: number[] = []
      let caseId: CaseId | undefined
      for (const binding of bindings) {
        try {
          const stored = source === undefined
            ? await getArtifact(caseDir as string, binding.artifactRef)
            : await source.readArtifact(binding.artifactRef)
          const artifact = parseArtifact(stored.text, binding.artifactRef)
          assertArtifactMatchesBinding(artifact, binding)
          caseId = assertCaseConsistency(caseId, artifact)
          const facts = source === undefined
            ? await readFigureCaseFacts(caseDir as string, artifact)
            : await source.readFacts(artifact)
          if (facts.status === 'unavailable') {
            legacyFigures.push(binding.figureNumber)
          } else {
            analyses.push(facts.analysis)
            figureContents.push(facts.figureContent)
          }
          for (const item of facts.numerals) {
            if (numeralSeen.has(item.numeral)) continue
            numeralSeen.add(item.numeral)
            numerals.push(item)
          }
        } catch (error) {
          return missingInputs(
            `同案同 artifact digest 的预检输入解析失败（图 ${String(binding.figureNumber)}）：${error instanceof Error ? error.message : /* v8 ignore next -- artifact 解析与读取只抛 Error */ String(error)}`,
          )
        }
      }
      return {
        ...(analyses.length === 0 ? {} : { figureAnalysis: analyses }),
        ...(figureContents.length === 0 ? {} : { figureContents }),
        numeralTable: numerals,
        missing: legacyFigures.length === 0
          ? []
          : [{
            id: 'figure-analysis',
            label: '图面标号一致性',
            reason: legacyFigureAnalysisReason(legacyFigures),
          }],
      }
    },
    auditDraft(request): FilingPreflightReport {
      const acceptanceApplicationType = request.acceptanceApplicationType ?? request.inputs.acceptanceApplicationType
      return auditFilingDraft(request.draft, {
        ...(request.inputs.figureAnalysis === undefined ? {} : { figureAnalysis: request.inputs.figureAnalysis }),
        ...(request.inputs.figureContents === undefined ? {} : { figureContents: request.inputs.figureContents }),
        ...(request.inputs.numeralTable === undefined ? {} : { numeralTable: request.inputs.numeralTable }),
        ...(acceptanceApplicationType === undefined ? {} : { acceptanceApplicationType }),
        missing: request.inputs.missing,
      })
    },
  }
}
