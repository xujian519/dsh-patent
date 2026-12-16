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
  FilingPreflightInputs,
  FilingPreflightNumeral,
  FilingPreflightProvider,
  FilingPreflightReport,
  LegacyDrawingArtifact,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { auditFilingDraft } from '../tool/internal/filing-form-audit.ts'
import { readLegacyFigureInput } from './verification.ts'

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

/** 从 PDIR artifact 解析图面标号与登记表。 */
function derivePdirInputs(artifact: Extract<VersionedDrawingArtifact, { version: 2 }>): {
  readonly analysis: FilingPreflightFigureAnalysis
  readonly numerals: readonly FilingPreflightNumeral[]
} {
  const figure = artifact.pdir.figures.find(candidate => candidate.id === artifact.figureId)
  /* v8 ignore next -- parseDrawingArtifactJson 已校验 artifact.figureId 存在于 pdir.figures */
  if (figure === undefined) throw preflightInputError(`artifact 的 PDIR 中没有图 ${artifact.figureId}`)
  const componentById = new Map(artifact.pdir.document.components.map(component => [component.id, component]))
  const refs: { refNumber: string }[] = []
  const seen = new Set<string>()
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim() ?? ''
    if (trimmed === '' || seen.has(trimmed)) return
    seen.add(trimmed)
    refs.push({ refNumber: trimmed })
  }
  for (const componentId of figure.components) add(componentById.get(componentId)?.numeral)
  for (const annotation of figure.annotations) {
    if (annotation.kind === 'numeral') add(annotation.text)
  }
  const numerals: FilingPreflightNumeral[] = []
  const numeralSeen = new Set<string>()
  for (const component of artifact.pdir.document.components) {
    const numeral = component.numeral?.trim() ?? ''
    if (numeral === '' || numeralSeen.has(numeral)) continue
    numeralSeen.add(numeral)
    numerals.push({ numeral })
  }
  return {
    analysis: { figureNumber: artifact.figureNumber, usable: true, components: refs },
    numerals,
  }
}

/** 从 legacy artifact 的规范化输入解析标号分配；legacy 没有图面分析证据。 */
async function deriveLegacyNumerals(
  caseDir: string,
  artifact: LegacyDrawingArtifact,
): Promise<readonly FilingPreflightNumeral[]> {
  const input = await readLegacyFigureInput(caseDir, artifact)
  const numerals: FilingPreflightNumeral[] = []
  const seen = new Set<string>()
  for (const item of input.numerals ?? []) {
    const numeral = item.numeral.trim()
    if (numeral === '' || seen.has(numeral)) continue
    seen.add(numeral)
    numerals.push({ numeral })
  }
  return numerals
}

/**
 * 创建成文预检提供方。
 * @returns 可经 `patentFigureCapabilities.filingPreflight` 发布的提供方。
 */
export function createFilingPreflightProvider(): FilingPreflightProvider {
  return {
    async resolveFigureInputs(request): Promise<FilingPreflightInputs> {
      if (request.figureCount === 0) return { missing: [] }
      const caseDir = request.caseDir
      if (caseDir === undefined) {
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
      const numerals: FilingPreflightNumeral[] = []
      const numeralSeen = new Set<string>()
      const legacyFigures: number[] = []
      let caseId: CaseId | undefined
      for (const binding of bindings) {
        try {
          const stored = await getArtifact(caseDir, binding.artifactRef)
          const artifact = parseArtifact(stored.text, binding.artifactRef)
          if (artifactRef(artifact) !== binding.artifactRef) {
            throw preflightInputError(`artifact 的完整摘要与绑定 ${binding.artifactRef} 不一致`)
          }
          if (artifact.digests.artifactDigest !== binding.artifactDigest) {
            throw preflightInputError(`artifactDigest ${artifact.digests.artifactDigest} 与验收绑定 ${binding.artifactDigest} 不一致`)
          }
          if (artifact.figureNumber !== binding.figureNumber) {
            throw preflightInputError(`artifact 图号 ${String(artifact.figureNumber)} 与绑定图号 ${String(binding.figureNumber)} 不一致`)
          }
          if (caseId !== undefined && artifact.caseId !== caseId) {
            throw preflightInputError(`artifact 的 caseId ${artifact.caseId} 与同案其他 artifact ${caseId} 不一致`)
          }
          caseId = artifact.caseId
          if (artifact.version === 1) {
            legacyFigures.push(binding.figureNumber)
            for (const item of await deriveLegacyNumerals(caseDir, artifact)) {
              if (numeralSeen.has(item.numeral)) continue
              numeralSeen.add(item.numeral)
              numerals.push(item)
            }
          } else {
            const derived = derivePdirInputs(artifact)
            analyses.push(derived.analysis)
            for (const item of derived.numerals) {
              if (numeralSeen.has(item.numeral)) continue
              numeralSeen.add(item.numeral)
              numerals.push(item)
            }
          }
        } catch (error) {
          return missingInputs(
            `同案同 artifact digest 的预检输入解析失败（图 ${String(binding.figureNumber)}）：${error instanceof Error ? error.message : /* v8 ignore next -- artifact 解析与读取只抛 Error */ String(error)}`,
          )
        }
      }
      return {
        ...(analyses.length === 0 ? {} : { figureAnalysis: analyses }),
        numeralTable: numerals,
        missing: legacyFigures.length === 0
          ? []
          : [{
            id: 'figure-analysis',
            label: '图面标号一致性',
            reason: `图 ${legacyFigures.join('、')} 的 legacy v1 制品只有标号分配表，没有图面标号分析结果，无法核验图面标号一致性；请改用 v2 PDIR 制品`,
          }],
      }
    },
    auditDraft(request): FilingPreflightReport {
      return auditFilingDraft(request.draft, {
        ...(request.inputs.figureAnalysis === undefined ? {} : { figureAnalysis: request.inputs.figureAnalysis }),
        ...(request.inputs.numeralTable === undefined ? {} : { numeralTable: request.inputs.numeralTable }),
        missing: request.inputs.missing,
      })
    },
  }
}
