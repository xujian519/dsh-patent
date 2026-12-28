/**
 * PDF 取回与兜底下载：把 Google Patents 给出的地址或 PatSnap 返回的地址落盘，
 * 校验状态码、Content-Type 与 PDF 魔数；首次下载失败的篇目在这里交给兜底通道。
 *
 * 与工具主模块分开，是因为这里只处理「一个地址 → 一个文件」和「一批失败 → 兜底
 * 地址」；通道选择、预算与结果编排留在 `patent-pdf-download.ts`。
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-pdf-download-transfer
 */

import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { inspectPdfBody, isHtmlContentType, type PdfBodyFault } from '@deepseek-ai/dsh-patent-core'
import {
  isRetryableNetworkCode, networkFetch, NetworkFetchError, normalizeNetworkError, parseRetryAfterHeader,
  resolveNetworkRetryDelay, shouldRetryNetworkStatus, type NetworkRetryOptions,
} from '@deepseek-ai/dsh-patent-core'
import { waitForRetryDelay } from './internal/bounded-retry.ts'
import { GOOGLE_PATENTS_CHANNEL } from './internal/upstream-channel.ts'
import type { FallbackLink, PatentDownloadItem, PatentPdfDownloadDeps } from './patent-pdf-download.ts'

/** Default retry count for the fallback download; the policy and the budget split read the same value. */
const DEFAULT_FALLBACK_RETRIES = 2

/** fetch 兜底重试策略：吸收瞬时失败与限流（429/503），按 Retry-After 退避，上限 30s。 */
export const DEFAULT_FETCH_FALLBACK_RETRY: NetworkRetryOptions = {
  maxRetries: DEFAULT_FALLBACK_RETRIES,
  baseDelayMs: 250,
  maxDelayMs: 30_000,
}

/**
 * Google Patents CDN（patentimages.storage.googleapis.com）对非浏览器 UA 返回
 * 403，因此 fetch 兜底刻意使用浏览器 UA。
 */
const PATENT_DOWNLOAD_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
/** 限流重试提示（模型可见，用于替代盲 sleep）。 */
function rateLimitHint(retryAfterMs: number): string {
  return `，等待约 ${Math.max(1, Math.round(retryAfterMs / 1000))}s 后重试`
}

/** 三检失败文案（专利工具的措辞：魔数失配时带上实际前缀）。 */
function pdfBodyFaultMessage(fault: PdfBodyFault): string {
  return fault.code === 'magic'
    ? `invalid PDF magic: ${JSON.stringify(fault.prefix)}`
    : `response too small (${fault.bytes} bytes), likely an error page`
}

/**
 * 读取响应体，并在与请求相同的期限内完成。
 *
 * `res.arrayBuffer()` 没有期限：响应头返回后 body 挂起会把整次下载拖住。这里逐块读取，
 * 超时或调用方取消都立即停止并取消流。
 * @param res - 已通过状态码与 Content-Type 检查的响应。
 * @param timeoutMs - 本次尝试的期限（毫秒）。
 * @param signal - 调用方取消信号。
 * @returns 完整的 PDF 字节。
 */
async function readPdfBody(
  res: Response,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  // 事件监听只能捕获之后发生的取消；先检查已经中止的信号。
  if (signal?.aborted === true) {
    throw new NetworkFetchError('network_abort', 'PDF 下载被调用方取消')
  }
  // 测试桩与非流式实现可能没有 body；这类响应退回整块读取。
  const body = res.body
  if (typeof body?.getReader !== 'function') return Buffer.from(await res.arrayBuffer())
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let rejectInterrupted: (error: Error) => void
  const onAbort = (): void => {
    rejectInterrupted(new NetworkFetchError('network_abort', 'PDF 下载被调用方取消'))
  }
  const interrupted = new Promise<never>((_, reject) => {
    rejectInterrupted = reject
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  const timer = setTimeout(() => {
    rejectInterrupted(new NetworkFetchError('network_timeout', `PDF 响应体读取超时（${String(timeoutMs)} 毫秒）`))
  }, timeoutMs)
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), interrupted])
      if (done) break
      chunks.push(value)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    /* v8 ignore next -- networkFetch's body wrapper absorbs source cancel errors, so this handler never runs */
    void reader.cancel().catch(() => {
      // 流已结束或已出错时取消会失败，不影响结果。
    })
  }
  return Buffer.concat(chunks)
}

/** 一次 PDF 取回的结果；失败携带网络层分类与限流建议等待时长。 */
export type DownloadAttempt =
  | { ok: true; path: string; durationMs: number }
  | { ok: false; error: string; networkErrorCode?: string; retryAfterMs?: number; durationMs: number }

/** Wait for one retry delay only while the shared deadline still has time left. */
async function waitForRetryWindow(delayMs: number, deadline: number, signal?: AbortSignal): Promise<boolean> {
  const left = deadline - Date.now()
  if (left <= 0) return false
  await waitForRetryDelay(Math.min(delayMs, left), signal)
  return true
}

/** Timeout result that names both the leg budget and the per-attempt allocation. */
function downloadTimeoutResult(
  budgetMs: number,
  attemptMs: number | undefined,
  startedAt: number,
  detail?: string,
): DownloadAttempt {
  const allocation = attemptMs === undefined ? '' : `，实际分配 ${String(attemptMs)}ms/次`
  const message = detail ?? 'PDF 下载超时'
  return {
    ok: false,
    error: `${message}（单腿预算 ${String(budgetMs)}ms${allocation}）`,
    networkErrorCode: 'network_timeout',
    durationMs: Date.now() - startedAt,
  }
}

/**
 * 从 URL 取回一个 PDF 并落盘，校验状态码、Content-Type 与 PDF 魔数。
 * 单腿预算按剩余墙钟时间在每次尝试间分配，重试退避与响应体读取都受同一截止期约束。
 * @param url - PDF 地址（Google CDN 或 PatSnap 签名/公开地址）。
 * @param target - 落盘路径。
 * @param options - 取消信号、单腿预算/绝对截止期、fetch 注入与重试策略。
 * @returns 成功时的路径与耗时，或失败原因与网络层分类。
 */
export async function downloadPdfFromUrl(
  url: string,
  target: string,
  options: { signal?: AbortSignal; timeoutMs?: number; deadline?: number; fetchImpl?: typeof fetch; fetchRetry?: NetworkRetryOptions },
): Promise<DownloadAttempt> {
  const start = Date.now()
  const budgetMs = options.timeoutMs ?? Math.max(1, (options.deadline ?? start) - start)
  const deadline = options.deadline ?? (start + budgetMs)
  const retry = options.fetchRetry ?? DEFAULT_FETCH_FALLBACK_RETRY
  const maxRetries = Math.max(0, retry.maxRetries ?? 0)
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    return { ok: false, error: 'no fetch implementation available', durationMs: Date.now() - start }
  }
  let attemptMs: number | undefined
  for (let attempt = 0; ; attempt += 1) {
    if (options.signal?.aborted === true) {
      return { ok: false, error: 'PDF 下载被调用方取消', networkErrorCode: 'network_abort', durationMs: Date.now() - start }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return downloadTimeoutResult(budgetMs, attemptMs, start)
    const attemptsLeft = maxRetries - attempt + 1
    attemptMs = Math.max(1, Math.floor(remaining / attemptsLeft))
    const attemptEnd = Date.now() + attemptMs
    try {
      const res = await networkFetch(
        url,
        { headers: { 'User-Agent': PATENT_DOWNLOAD_USER_AGENT, Accept: 'application/pdf' } },
        {
          /* v8 ignore next -- tool execute always passes the caller signal through. */
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          timeoutMs: attemptMs,
          fetchImpl: fetchFn,
          retry: { ...retry, maxRetries: 0 },
        },
      )
      if (!res.ok) {
        if (shouldRetryNetworkStatus(res.status, retry.retryStatuses) && attempt < maxRetries) {
          await res.body?.cancel()
          const delay = resolveNetworkRetryDelay(attempt, retry, res.headers.get('retry-after'))
          if (!(await waitForRetryWindow(delay, deadline, options.signal))) {
            return downloadTimeoutResult(budgetMs, attemptMs, start)
          }
          continue
        }
        if (res.status === 429) {
          const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'))
          return {
            ok: false,
            error: `HTTP 429 (rate limited)${retryAfterMs === undefined ? '' : rateLimitHint(retryAfterMs)}`,
            networkErrorCode: 'network_rate_limited',
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
            durationMs: Date.now() - start,
          }
        }
        return { ok: false, error: `HTTP ${res.status} ${res.statusText}`, durationMs: Date.now() - start }
      }
      const contentType = res.headers.get('content-type') ?? ''
      if (isHtmlContentType(contentType)) {
        await res.body?.cancel()
        return { ok: false, error: `unexpected Content-Type: ${contentType}`, durationMs: Date.now() - start }
      }
      const bodyRemaining = Math.max(1, Math.min(deadline, attemptEnd) - Date.now())
      let buf: Buffer
      try {
        buf = await readPdfBody(res, bodyRemaining, options.signal)
      } catch (error) {
        if (error instanceof NetworkFetchError && error.code === 'network_timeout') {
          return downloadTimeoutResult(budgetMs, attemptMs, start, error.message)
        }
        throw error
      }
      const fault = inspectPdfBody(buf)
      if (fault !== undefined) return { ok: false, error: pdfBodyFaultMessage(fault), durationMs: Date.now() - start }
      await writeFileAtomic(target, buf, { mode: 0o644 })
      return { ok: true, path: target, durationMs: Date.now() - start }
    } catch (fetchErr) {
      const normalized = fetchErr instanceof NetworkFetchError ? fetchErr : normalizeNetworkError(fetchErr, undefined, options.signal)
      if (normalized.code === 'network_abort') {
        return { ok: false, error: normalized.message, networkErrorCode: 'network_abort', durationMs: Date.now() - start }
      }
      if (attempt < maxRetries && isRetryableNetworkCode(normalized.code)) {
        const delay = resolveNetworkRetryDelay(attempt, retry)
        if (!(await waitForRetryWindow(delay, deadline, options.signal))) {
          return downloadTimeoutResult(budgetMs, attemptMs, start, normalized.message)
        }
        continue
      }
      if (normalized.code === 'network_timeout') {
        return downloadTimeoutResult(budgetMs, attemptMs, start, normalized.message)
      }
      return {
        ok: false,
        error: normalized.message,
        networkErrorCode: normalized.code,
        durationMs: Date.now() - start,
      }
    }
  }
}

/** 兜底通道失败时保留首次失败原因，并把兜底原因接在后面。 */
function withFallbackFailure(failure: PatentDownloadItem, reason: string): PatentDownloadItem {
  return { ...failure, error: `${failure.error ?? '未取到 PDF'}；${reason}` }
}

/**
 * 把首次下载失败的篇目交给兜底通道（生产：PatSnap），并下载它给出的地址。
 *
 * 兜底只在 Google 腿已经交付不了该篇时启动：没有 URL、HTTP 失败、返回页不是 PDF、
 * 或整条腿抛错。通道级失败（缺 Key、余额不足、限流）进 `warnings`，这些篇保持原失败；
 * 单篇失败把兜底原因接在原原因后面，报告能看出两个通道都试过。
 * @param failures - 首次下载失败的篇目（保持请求顺序）。
 * @param deps - 工具依赖（`resolveFallback` 缺省时不做任何事）。
 * @param outputDir - PDF 落盘目录。
 * @param options - 取消信号、单篇期限与 fetch 注入。
 * @returns 兜底成功的篇目与模型可见的告警。
 */
export async function runFallback(
  failures: readonly PatentDownloadItem[],
  deps: PatentPdfDownloadDeps,
  outputDir: string,
  options: { signal?: AbortSignal; timeoutMs: number; fetchImpl?: typeof fetch; fetchRetry?: NetworkRetryOptions },
): Promise<{ items: PatentDownloadItem[]; warnings: string[] }> {
  if (deps.resolveFallback === undefined || failures.length === 0) return { items: [], warnings: [] }
  const deadline = Date.now() + options.timeoutMs
  let links: readonly FallbackLink[]
  try {
    links = await deps.resolveFallback(
      failures.map(failure => ({ patent: failure.patent, reason: failure.error ?? '未取到 PDF' })),
      { timeoutMs: Math.max(1, deadline - Date.now()), ...(options.signal === undefined ? {} : { signal: options.signal }) },
    )
  } catch (error) {
    const detail = errorMessage(error)
    return { items: [], warnings: [`兜底通道不可用（${detail}），${failures.length} 篇保持失败`] }
  }
  if (deadline - Date.now() <= 0) {
    return {
      items: failures.map(failure => withFallbackFailure(
        failure,
        `兜底通道解析链接已耗尽 ${String(options.timeoutMs)}ms 单腿预算，未启动下载`,
      )),
      warnings: [`兜底通道解析链接已耗尽 ${String(options.timeoutMs)}ms 单腿预算，${failures.length} 篇未下载`],
    }
  }

  const byPatent = new Map(links.map(link => [link.patent, link]))
  const downloadOptions = { ...options, deadline }
  const outcomes = await Promise.all(failures.map(async (failure): Promise<{
    item: PatentDownloadItem
    warning?: string
  }> => {
    const link = byPatent.get(failure.patent)
    if (link === undefined) return { item: withFallbackFailure(failure, '兜底通道未返回该号') }
    if (link.pdfUrl === undefined) return { item: withFallbackFailure(failure, link.error ?? '兜底通道未给出 PDF') }
    const attempt = await downloadPdfFromUrl(link.pdfUrl, join(outputDir, `${failure.patent}.pdf`), downloadOptions)
    if (!attempt.ok) return { item: withFallbackFailure(failure, `${link.channel}下载失败：${attempt.error}`) }
    return {
      item: {
        patent: failure.patent,
        status: 'ok',
        path: attempt.path,
        method: 'http',
        channel: link.channel,
        // 兜底通道的地址可能带签名与有效期：落盘即可，不把签名写进会话结果与 MANIFEST。
        ...(link.resolvedNumber === undefined || link.resolvedNumber === failure.patent
          ? {}
          : { resolvedNumber: link.resolvedNumber }),
        durationMs: attempt.durationMs,
      },
      warning: `${GOOGLE_PATENTS_CHANNEL} 未取到 ${failure.patent}（${failure.error ?? '无 PDF'}），改由 ${link.channel} 提供`,
    }
  }))
  return {
    items: outcomes.map(outcome => outcome.item),
    warnings: outcomes.flatMap(outcome => outcome.warning === undefined ? [] : [outcome.warning]),
  }
}
