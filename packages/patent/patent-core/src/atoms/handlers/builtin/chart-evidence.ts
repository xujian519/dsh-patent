/**
 * claim-chart 目标正文的预读、码点切片与提示词渲染。
 *
 * 先解析源路径策略，再逐目标读取正文（同一路径只读一次、不同路径并行，内联
 * text 共用大小上限）；任一正文不可用即整体失败，在进入模型循环前中止。正文
 * 按码点均分切片，片段同时供提示词渲染与 quote/pin-cite 核对，口径一致。
 * 目标解析与派生在 chart-targets.ts，模型输出 Schema 与三关校验在 chart-validate.ts。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/chart-evidence
 */

import { type ChartTarget } from '../../../claim-chart/protocol/types.ts'
import { dataBlock } from '../../../prompt-hygiene.ts'
import {
  readChartSourceCwd,
  readChartSourceMaxBytes,
  readChartSourceRoots,
} from '../../tunables.ts'
import { type PipelineState } from '../../handler.ts'
import type { ChartSourcePolicy, ChartSourceReadResult, StageChartSourcePort } from '../../../types.ts'
import { degraded } from './llm.ts'

/** 目标及其可核对正文：来自 sourcePath 文件（优先）或内联 `text`。 */
export type SourcedTarget = {
  target: ChartTarget
  evidenceText?: string
}

/** 预读结果：任一目标正文不可用即整体失败，失败原因按路径或目标归因。 */
export type TargetSourcesResult =
  | { ok: true; sources: readonly SourcedTarget[] }
  | { ok: false; failures: readonly { path: string; reason: string }[] }

/**
 * 解析目标正文一次（重做 attempt 间复用）：同一文件路径只读一次、不同路径并行读取，
 * 内联 `text` 直接采用；两者都给时文件优先。内联正文与文件共用
 * `chart_source_max_bytes` 上限，超限在进入模型前中止。
 *
 * 任一目标正文不可用即整体失败：模型无法通过改写输出来修复读不到或超限的正文，
 * 继续生成只会静默跳过该目标的引用校验（fail-open），并让重做循环空转。调用方
 * 据此在进入模型循环前中止，把失败归因到具体路径或目标。
 */
export async function readTargetSources(
  targets: readonly ChartTarget[],
  policy: ChartSourcePolicy,
  reader: StageChartSourcePort | undefined,
): Promise<TargetSourcesResult> {
  const reads = new Map<string, Promise<ChartSourceReadResult>>()
  const entries = await Promise.all(targets.map(async (target) => {
    if (target.sourcePath === undefined) {
      if (target.text === undefined) return { target } as const
      const bytes = Buffer.byteLength(target.text, 'utf8')
      if (bytes > policy.maxBytes) {
        return {
          target,
          failure: { path: `目标 ${target.id}`, reason: `内联正文超过大小上限（${policy.maxBytes} 字节）` },
        } as const
      }
      return { target, evidenceText: target.text } as const
    }
    if (reader === undefined) {
      return {
        target,
        failure: { path: target.sourcePath, reason: '部署未提供 chart-source 读取端口' },
      } as const
    }
    let read = reads.get(target.sourcePath)
    if (read === undefined) {
      read = reader.read(target.sourcePath, policy)
      reads.set(target.sourcePath, read)
    }
    const result = await read
    return result.ok
      ? { target, evidenceText: result.text } as const
      : { target, failure: { path: target.sourcePath, reason: result.reason } } as const
  }))
  const failures = entries.flatMap(entry => 'failure' in entry ? [entry.failure] : [])
  if (failures.length > 0) return { ok: false, failures }
  return {
    ok: true,
    sources: entries.map(entry => ('evidenceText' in entry
      ? { target: entry.target, evidenceText: entry.evidenceText }
      : { target: entry.target })),
  }
}

/**
 * 目标正文读取失败的降级片段：进入模型循环前中止，避免把不可用的正文当成模型输出问题重做。
 * @param failures - 不可用的目标路径或目标与原因。
 * @param cwd - 相对路径的解析基准，写进消息供调用方修正。
 * @returns 归因为 `invalid_tool_input` 的降级状态。
 */
export function unreadableSources(
  failures: readonly { path: string; reason: string }[],
  cwd: string,
): PipelineState {
  const detail = failures.map(f => `${f.path}（${f.reason}）`).join('；')
  return degraded(
    'claim-chart',
    `目标正文不可用，已中止且未调用模型: ${detail}。`
    + `相对路径按 ${cwd} 解析；路径、扩展名、允许目录与大小上限均可修正后重试。`,
    { code: 'invalid_tool_input' },
  )
}

/**
 * 解析源文件读取策略：允许根、大小上限与相对路径基准缺一不可，任一非法即降级。
 * 根与基准同源解析，单独放宽基准不会扩大可读范围。
 * @param state - 阶段状态，含合并后的参数。
 * @returns 读取策略，或首个非法配置的降级原因。
 */
export async function resolveSourcePolicy(
  state: PipelineState,
  reader: StageChartSourcePort | undefined,
): Promise<{ ok: true; policy: ChartSourcePolicy } | { ok: false; reason: string }> {
  const rootsResult = readChartSourceRoots(state)
  if (!rootsResult.ok) return { ok: false, reason: rootsResult.reason }
  const maxBytes = readChartSourceMaxBytes(state)
  if (!maxBytes.ok) return { ok: false, reason: maxBytes.reason }
  const cwdResult = readChartSourceCwd(state)
  if (!cwdResult.ok) return { ok: false, reason: cwdResult.reason }
  if (reader === undefined) {
    return {
      ok: true,
      policy: {
        roots: rootsResult.roots ?? [cwdResult.cwd],
        maxBytes: maxBytes.value,
        cwd: cwdResult.cwd,
      },
    }
  }
  return reader.resolvePolicy(rootsResult.roots, maxBytes.value, cwdResult.cwd)
}

/** 渲染提示词中的目标清单；标注正文是否随附。 */
export function renderTargetLines(sources: readonly SourcedTarget[]): string {
  if (sources.length === 0) return '（无目标对象 —— 只拆分要素，逐行映射留待后续补充）'
  return sources
    .map(
      ({ target, evidenceText }) =>
        `- ${target.id}（${target.kind === 'prior-art' ? '对比文件' : '被控产品'}${
          target.title ? `：${target.title}` : ''
        }${evidenceText === undefined ? '，未提供正文' : '，正文随附'}）`,
    )
    .join('\n')
}

/** 提示词中一个目标的正文片段；`truncated` 标记只提供了前段正文。 */
export type EvidenceSlice = {
  id: string
  text: string
  truncated?: true
  totalChars?: number
}

/**
 * 按码点截取正文（不会切断代理对），同时返回原文总长。
 * @param text - 原文。
 * @param limit - 保留的最大字符数（码点）。
 * @returns 截取后的文本、是否截断与原文总长。
 */
function takeChars(text: string, limit: number): { text: string; truncated: boolean; totalChars: number } {
  let out = ''
  let count = 0
  for (const char of text) {
    count += 1
    if (count <= limit) out += char
  }
  return { text: out, truncated: count > limit, totalChars: count }
}

/**
 * 按码点截取每个有正文目标的片段：全部目标均分预算，超出份额的截断并标注。
 *
 * 片段同时用于提示词渲染与 quote/pin-cite 核对，保证"引用必须落在给出的片段内"
 * 与校验口径一致；`truncated`/`totalChars` 由截取确定性派生。
 * @param sources - 目标与其正文。
 * @param limit - 全部目标正文共用的字符预算。
 * @returns 每个有正文目标的片段（按目标顺序）；没有正文时为空数组。
 */
export function sliceEvidence(sources: readonly SourcedTarget[], limit: number): EvidenceSlice[] {
  const withText = sources.filter(
    (entry): entry is SourcedTarget & { evidenceText: string } => entry.evidenceText !== undefined,
  )
  const perTarget = withText.length === 0 ? 0 : Math.max(1, Math.floor(limit / withText.length))
  return withText.map(({ target, evidenceText }) => {
    const taken = takeChars(evidenceText, perTarget)
    return taken.truncated
      ? { id: target.id, text: taken.text, truncated: true, totalChars: taken.totalChars }
      : { id: target.id, text: taken.text }
  })
}

/**
 * 渲染目标正文数据块。
 * @param slices - 每个目标的正文片段。
 * @returns 数据块；没有片段时返回空串。
 */
export function renderEvidenceBlock(slices: readonly EvidenceSlice[]): string {
  return slices.length === 0 ? '' : dataBlock(slices)
}
