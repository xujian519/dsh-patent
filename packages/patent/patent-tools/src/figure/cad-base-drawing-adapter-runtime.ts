/**
 * DWG/DXF 底图适配器运行时：经 `OpenCADStudio --serve` 的 JSON 行协议打开底图、
 * 读取绘图范围、按 `cad-base-drawing-adapter` 的默认配置出图并做后置校验（纯文本 SVG 校验，
 * PDF 校验文件头），个别文件打不开时经 `--export` 导临时 DXF 回退。
 *
 * 协议顺序（与 OpenCADStudio 2026.53 实测一致；上游 automation 文档描述同一协议）：
 * 1. 首行就绪横幅 `{ok:true, ready:true, version}`；
 * 2. `{op:"open", path}` → 失败且源为 `.dwg`/`.dwt` 时先 `--export` 到临时 `.dxf` 再 open；
 * 3. `{op:"audit"}` 取 `bounds.min/max` 与 `document_id`；
 * 4. 按默认配置构造 `plot` 协议请求（`area:"window"` + 外扩窗口 + `monochrome.ctb` + SVG 转曲）；
 * 5. 关闭会话、清理临时目录，再读产物做后置校验。
 *
 * `--serve` 打开个别 AC1032 文件时会报 `Parse error: Ignored a record of unused DWG object type ...`
 * 而同一文件 `--export` 可正常导出（实测 `复合绝缘子/说明书附图_recover.dwg` 两步均成立），
 * 故回退只对 `.dwg`/`.dwt` 生效；回退导出同样不带 `--allow-lossy`，有损转换仍会明确失败。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-base-drawing-adapter-runtime
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { startSpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import type { SpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import {
  buildCadBaseDrawingPlotRequest,
  inspectCadBaseDrawingPlotPdf,
  inspectCadBaseDrawingPlotSvg,
  resolveCadBaseDrawingPlotConfig,
} from './cad-base-drawing-adapter.ts'
import type {
  CadBaseDrawingPlotCheck,
  CadBaseDrawingPlotConfig,
  OpenCadStudioPlotRequest,
  PlotBounds,
} from './cad-base-drawing-adapter.ts'
import { describeRenderThrow, findExecutable, quietStdio, renderStderr } from './subprocess-render.ts'
import type { SubprocessSpawner } from './subprocess-render.ts'

/** 各平台常见 OpenCADStudio 可执行路径。 */
export const OPEN_CAD_STUDIO_CANDIDATES: readonly string[] = [
  '/Applications/OpenCADStudio.app/Contents/MacOS/OpenCADStudio',
  '/usr/local/bin/OpenCADStudio',
  '/usr/bin/OpenCADStudio',
  '/opt/homebrew/bin/OpenCADStudio',
  'C:\\Program Files\\OpenCADStudio\\OpenCADStudio.exe',
  'C:\\Program Files (x86)\\OpenCADStudio\\OpenCADStudio.exe',
]

/** 环境变量名：覆盖 OpenCADStudio 可执行文件路径。 */
const OPEN_CAD_STUDIO_ENV = 'DSH_OPEN_CAD_STUDIO'

/** 默认单次适配超时（毫秒）：覆盖整个 `--serve` 会话与回退导出。 */
export const DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS = 120_000

/** 子进程 SIGTERM → SIGKILL 宽限（与 subprocess-render 一致）。 */
const SPAWN_GRACE_MS = 3_000

/** 单流输出收集上限（字节）。 */
const STREAM_MAX_BYTES = 100_000

/** 适配器运行时错误码。 */
export type CadBaseDrawingAdapterErrorCode = 'not_installed' | 'render_failed' | 'aborted' | 'output_invalid'

/** 底图适配请求。 */
export type CadBaseDrawingRenderSpec = {
  /** 客户底图绝对路径（DWG/DXF）。 */
  readonly sourcePath: string
  /** 输出路径，扩展名须为 `.svg` 或 `.pdf`。 */
  readonly outputPath: string
  /** 覆盖默认出图配置的字段。 */
  readonly config?: Partial<CadBaseDrawingPlotConfig>
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
}

/** 底图适配的部署级选项。 */
export type CadBaseDrawingRenderOptions = {
  /** OpenCADStudio 可执行路径覆盖；缺省自动探测。 */
  readonly executable?: string
  /** 单次适配超时（毫秒），覆盖整个 `--serve` 会话与回退导出。 */
  readonly renderTimeoutMs: number
}

/** 适配成功的产物信息与后置校验结果。 */
export type CadBaseDrawingRenderSuccess = {
  /** 成功标记。 */
  readonly ok: true
  /** 输出文件路径。 */
  readonly path: string
  /** plot 报告的页数（`result.pages`；缺失时为 0）。 */
  readonly pages: number
  /** 每页纸张尺寸（毫米，`result.page_sizes`）。 */
  readonly pageSizesMm: readonly (readonly [number, number])[]
  /** `--serve` 就绪横幅报告的版本号。 */
  readonly serverVersion: string
  /** 是否经 `--export` 导临时 DXF 回退后出图。 */
  readonly usedDxfFallback: boolean
  /** audit 报告的绘图范围（未外扩）。 */
  readonly bounds: PlotBounds
  /** 实际提交给 plot 的外扩窗口。 */
  readonly window: PlotBounds
  /** 后置校验逐项结果。 */
  readonly checks: readonly CadBaseDrawingPlotCheck[]
}

/** 适配结果：成功产物或分类错误。 */
export type CadBaseDrawingRenderOutcome =
  | CadBaseDrawingRenderSuccess
  | { readonly ok: false; readonly code: CadBaseDrawingAdapterErrorCode; readonly error: string }

/** JSON 行协议的对象消息。 */
type JsonObject = Record<string, unknown>

/**
 * 解析 OpenCADStudio 可执行文件：覆盖路径 → 环境变量 `DSH_OPEN_CAD_STUDIO` → 平台候选 → PATH。
 * @param override - 显式覆盖路径；提供但不存在时视为未找到，不回落自动探测。
 * @returns 可执行文件绝对路径，或 undefined。
 */
export function findOpenCadStudio(override?: string): string | undefined {
  return findExecutable({
    ...(override === undefined ? {} : { override }),
    envVar: OPEN_CAD_STUDIO_ENV,
    candidates: OPEN_CAD_STUDIO_CANDIDATES,
    names: ['OpenCADStudio', 'opencadstudio', 'OpenCADStudio.exe'],
  })
}

function failure(code: CadBaseDrawingAdapterErrorCode, error: string): CadBaseDrawingRenderOutcome {
  return { ok: false, code, error }
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numericPair(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined
  const first: unknown = value[0]
  const second: unknown = value[1]
  if (typeof first !== 'number' || typeof second !== 'number') return undefined
  if (!Number.isFinite(first) || !Number.isFinite(second)) return undefined
  return [first, second]
}

/** 按行读取子进程 stdout；遇到结束、错误或期限中止时返回 null。 */
type LineReader = {
  next(): Promise<string | null>
  dispose(): void
}

function createLineReader(stream: Readable, signal: AbortSignal): LineReader {
  let buffer = ''
  let ended = false
  const queued: string[] = []
  const waiters: Array<(line: string | null) => void> = []
  const deliver = (line: string): void => {
    const waiter = waiters.shift()
    if (waiter !== undefined) waiter(line)
    else queued.push(line)
  }
  const end = (): void => {
    if (ended) return
    ended = true
    if (buffer.trim() !== '') {
      const last = buffer.trim()
      buffer = ''
      deliver(last)
    }
    for (let waiter = waiters.shift(); waiter !== undefined; waiter = waiters.shift()) waiter(null)
  }
  const onData = (chunk: string): void => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, '')
      buffer = buffer.slice(newline + 1)
      if (line !== '') deliver(line)
      newline = buffer.indexOf('\n')
    }
  }
  stream.setEncoding('utf8')
  stream.on('data', onData)
  stream.on('end', end)
  stream.on('close', end)
  stream.on('error', end)
  if (signal.aborted) end()
  else signal.addEventListener('abort', end, { once: true })
  return {
    next(): Promise<string | null> {
      const line = queued.shift()
      if (line !== undefined) return Promise.resolve(line)
      if (ended) return Promise.resolve(null)
      return new Promise((resolve) => { waiters.push(resolve) })
    },
    dispose(): void {
      signal.removeEventListener('abort', end)
      stream.off('data', onData)
      stream.off('end', end)
      stream.off('close', end)
      stream.off('error', end)
    },
  }
}

function writeJsonLine(stdin: Writable, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    stdin.write(`${JSON.stringify(payload)}\n`, (error?: Error | null) => {
      if (error === undefined || error === null) resolve()
      else reject(error)
    })
  })
}

type ResponseRead =
  | { readonly kind: 'object'; readonly value: JsonObject }
  | { readonly kind: 'ended' }
  | { readonly kind: 'invalid'; readonly raw: string }

async function readResponse(reader: LineReader): Promise<ResponseRead> {
  const line = await reader.next()
  if (line === null) return { kind: 'ended' }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch (error) {
    void error
    return { kind: 'invalid', raw: line }
  }
  return isJsonObject(parsed) ? { kind: 'object', value: parsed } : { kind: 'invalid', raw: line }
}

/** 一次请求的结果：JSON 对象或已分类失败。 */
type Asked = { readonly value: JsonObject } | { readonly failure: CadBaseDrawingRenderOutcome }

/** 就绪横幅之后的行协议会话：`ask` 发一行请求并读一行响应。 */
type ServeProtocol = {
  readonly ask: (payload: unknown, step: string) => Promise<Asked>
  readonly ended: (step: string) => CadBaseDrawingRenderOutcome
}

function createServeProtocol(
  server: SubprocessHandle,
  stdin: Writable,
  reader: LineReader,
  deadline: SpawnDeadline,
  signal: AbortSignal | undefined,
): ServeProtocol {
  const ended = (step: string): CadBaseDrawingRenderOutcome => {
    if (deadline.timedOut()) return failure('render_failed', `OpenCADStudio --serve 在${step}超时`)
    if (signal?.aborted === true) return failure('aborted', 'OpenCADStudio 底图适配被调用方取消')
    const stderr = renderStderr(server)
    const suffix = stderr === '' ? '' : `：${stderr.slice(-400)}`
    return failure('render_failed', `OpenCADStudio --serve 在${step}意外结束${suffix}`)
  }
  const ask = async (payload: unknown, step: string): Promise<Asked> => {
    await writeJsonLine(stdin, payload)
    const response = await readResponse(reader)
    if (response.kind === 'ended') return { failure: ended(step) }
    if (response.kind === 'invalid') {
      return { failure: failure('render_failed', `OpenCADStudio --serve 在${step}返回了非 JSON 行：${response.raw.slice(0, 200)}`) }
    }
    return { value: response.value }
  }
  return { ask, ended }
}

/**
 * 从 audit 响应取出 document_id 与绘图范围；个别回退 DXF 的 audit 会以 ok:false 回报但数据仍有效。
 * @param audit - audit 响应对象。
 * @returns 有效数据，或失败说明。
 */
function parseAudit(audit: JsonObject): { readonly documentId: number; readonly bounds: PlotBounds } | { readonly error: string } {
  const documentId = audit['document_id']
  const boundsRaw = audit['bounds']
  const min = isJsonObject(boundsRaw) ? numericPair(boundsRaw['min']) : undefined
  const max = isJsonObject(boundsRaw) ? numericPair(boundsRaw['max']) : undefined
  if (typeof documentId !== 'number' || !Number.isInteger(documentId) || documentId < 1
    || min === undefined || max === undefined) {
    const missing = typeof documentId !== 'number' || !Number.isInteger(documentId) || documentId < 1
      ? 'document_id'
      : 'bounds'
    const detail = typeof audit['error'] === 'string'
      ? audit['error']
      : typeof audit['status'] === 'string' ? audit['status'] : '未知错误'
    return { error: `OpenCADStudio 审计失败（缺少有效的 ${missing}）：${detail}` }
  }
  return { documentId, bounds: [min[0], min[1], max[0], max[1]] }
}

/** 从 plot 响应取页数与纸张尺寸；字段缺失或畸形时按空值降级。 */
function parsePlotResult(value: JsonObject): { readonly pages: number; readonly pageSizesMm: readonly (readonly [number, number])[] } {
  const result = value['result']
  const pages = isJsonObject(result) && typeof result['pages'] === 'number' ? result['pages'] : 0
  const pageSizesMm: Array<readonly [number, number]> = []
  if (isJsonObject(result) && Array.isArray(result['page_sizes'])) {
    for (const entry of result['page_sizes']) {
      const pair = numericPair(entry)
      if (pair !== undefined) pageSizesMm.push(pair)
    }
  }
  return { pages, pageSizesMm }
}

type ConfirmPlotOutput =
  | { readonly ok: true; readonly checks: readonly CadBaseDrawingPlotCheck[] }
  | { readonly ok: false; readonly error: CadBaseDrawingRenderOutcome }

/** 校验出图产物存在、非空并通过后置校验。 */
async function confirmPlotOutput(path: string): Promise<ConfirmPlotOutput> {
  try {
    const info = await stat(path)
    if (info.size === 0) return { ok: false, error: failure('render_failed', `OpenCADStudio 生成的输出文件为空：${path}`) }
  } catch (error) {
    return { ok: false, error: failure('render_failed', `OpenCADStudio 未生成输出文件 ${path}：${error instanceof Error ? error.message : /* v8 ignore next -- fs stat 抛出的均为 Error */ String(error)}`) }
  }
  const inspection = await inspectOutputFile(path)
  if (!inspection.ok) {
    const failed = inspection.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join('；')
    return { ok: false, error: failure('output_invalid', `OpenCADStudio 出图后置校验未通过：${failed}`) }
  }
  return { ok: true, checks: inspection.checks }
}

async function exportDxfFallback(
  subprocess: SubprocessSpawner,
  executable: string,
  sourcePath: string,
  dxfPath: string,
  deadline: SpawnDeadline,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly detail: string }> {
  const handle = subprocess.spawn({
    argv: [executable, '--export', sourcePath, dxfPath],
    cwd: dirname(executable),
    stdio: quietStdio(),
    graceMs: SPAWN_GRACE_MS,
    signal: deadline.signal,
  })
  const outcome = await handle.done
  if (outcome.exitCode !== 0) {
    const stderr = renderStderr(handle)
    const detail = stderr === '' ? `--export 退出码 ${String(outcome.exitCode)}` : `--export：${stderr.slice(-300)}`
    return { ok: false, detail }
  }
  try {
    const info = await stat(dxfPath)
    if (info.size > 0) return { ok: true }
    return { ok: false, detail: '--export 未写出非空 DXF' }
  } catch (error) {
    return { ok: false, detail: `--export 产物不可读：${error instanceof Error ? error.message : /* v8 ignore next -- fs stat 抛出的均为 Error */ String(error)}` }
  }
}

async function inspectOutputFile(path: string): Promise<{ readonly ok: boolean; readonly checks: readonly CadBaseDrawingPlotCheck[] }> {
  if (/\.svg$/i.test(path)) {
    return inspectCadBaseDrawingPlotSvg(await readFile(path, 'utf8'))
  }
  return inspectCadBaseDrawingPlotPdf(await readFile(path))
}

/**
 * 执行一次 DWG/DXF 底图适配：打开 → 审计绘图范围 → plot → 后置校验。
 *
 * 默认出图配置来自 `DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG`（见 `cad-base-drawing-adapter.ts`）；
 * 失败按 `not_installed` / `render_failed` / `aborted` / `output_invalid` 分类返回，
 * 不向调用方抛出。子进程、临时目录在返回前清理。
 * @param subprocess - 注入的 subprocess 服务（本模块只用 `spawn`）。
 * @param spec - 源底图、输出路径、配置覆盖与取消信号。
 * @param options - 可执行路径覆盖与单次超时。
 * @returns 成功产物信息和后置校验结果，或分类错误。
 */
export async function renderCadBaseDrawingPlot(
  subprocess: SubprocessSpawner,
  spec: CadBaseDrawingRenderSpec,
  options: CadBaseDrawingRenderOptions,
): Promise<CadBaseDrawingRenderOutcome> {
  if (spec.signal?.aborted === true) return failure('aborted', 'OpenCADStudio 底图适配被调用方取消')
  const executable = findOpenCadStudio(options.executable)
  if (executable === undefined) {
    return failure(
      'not_installed',
      '未找到 OpenCADStudio 可执行文件。请安装 OpenCADStudio（https://www.opencadstudio.com），或通过 DSH_OPEN_CAD_STUDIO / executable 指定可执行文件路径。',
    )
  }
  const deadline = startSpawnDeadline(options.renderTimeoutMs, spec.signal)
  let serve: SubprocessHandle | undefined
  let reader: LineReader | undefined
  let tempDir: string | undefined
  try {
    resolveCadBaseDrawingPlotConfig(spec.config)
    if (!/\.(?:svg|pdf)$/i.test(spec.outputPath)) {
      return failure('render_failed', `输出路径必须以 .svg 或 .pdf 结尾：${spec.outputPath}`)
    }
    const server = subprocess.spawn({
      argv: [executable, '--serve'],
      cwd: dirname(executable),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: STREAM_MAX_BYTES } },
      graceMs: SPAWN_GRACE_MS,
      signal: deadline.signal,
    })
    serve = server
    const stdin = server.stdin
    const stdout = server.stdout
    if (stdin === undefined || stdout === undefined) {
      return failure('render_failed', 'OpenCADStudio --serve 未提供可用 stdin/stdout 管道')
    }
    // 对端退出后写入会异步报错；真正原因由随后读到的流结束统一归类，这里只避免未处理的 error 事件。
    stdin.on('error', (error: Error) => { void error })
    const lineReader = createLineReader(stdout, deadline.signal)
    reader = lineReader

    const { ask, ended } = createServeProtocol(server, stdin, lineReader, deadline, spec.signal)

    const bannerRead = await readResponse(lineReader)
    if (bannerRead.kind === 'ended') return ended('等待就绪横幅时')
    if (bannerRead.kind === 'invalid') {
      return failure('render_failed', `OpenCADStudio --serve 就绪横幅不是 JSON：${bannerRead.raw.slice(0, 200)}`)
    }
    const banner = bannerRead.value
    if (banner['ok'] !== true || banner['ready'] !== true) {
      return failure('render_failed', 'OpenCADStudio --serve 未返回就绪横幅')
    }
    const serverVersion = typeof banner['version'] === 'string' ? banner['version'] : 'unknown'

    const opened = await ask({ op: 'open', path: spec.sourcePath }, '打开源文件阶段')
    if ('failure' in opened) return opened.failure
    if (opened.value['ok'] !== true) {
      const firstError = typeof opened.value['error'] === 'string' ? opened.value['error'] : '未知错误'
      if (!/\.(?:dwg|dwt)$/i.test(spec.sourcePath)) {
        return failure('render_failed', `OpenCADStudio 无法打开 ${spec.sourcePath}：${firstError}`)
      }
      tempDir = await mkdtemp(join(tmpdir(), 'dsh-cad-base-'))
      const dxfPath = join(tempDir, 'source.dxf')
      const exported = await exportDxfFallback(subprocess, executable, spec.sourcePath, dxfPath, deadline)
      if (!exported.ok) {
        return failure('render_failed', `OpenCADStudio 无法打开 ${spec.sourcePath}（${firstError}），DXF 回退导出也失败（${exported.detail}）`)
      }
      const retried = await ask({ op: 'open', path: dxfPath }, '打开 DXF 回退文件阶段')
      if ('failure' in retried) return retried.failure
      if (retried.value['ok'] !== true) {
        const secondError = typeof retried.value['error'] === 'string' ? retried.value['error'] : '未知错误'
        return failure('render_failed', `OpenCADStudio 无法打开 ${spec.sourcePath}（${firstError}）；DXF 回退文件也无法打开：${secondError}`)
      }
    }
    const usedDxfFallback = tempDir !== undefined

    const audited = await ask({ op: 'audit' }, '审计绘图范围阶段')
    if ('failure' in audited) return audited.failure
    // audit 只用于读取 document_id 与绘图范围：个别回退出来的 DXF 带有无效 handle 图告警，
    // audit 会以 ok:false / status:"failed" 回报但 bounds 仍然有效；只要两项数据齐全即可继续。
    const audit = parseAudit(audited.value)
    if ('error' in audit) return failure('render_failed', audit.error)
    const { documentId, bounds } = audit
    let plotRequest: OpenCadStudioPlotRequest
    try {
      plotRequest = buildCadBaseDrawingPlotRequest({
        documentId,
        requestId: 'cad-base-plot-1',
        outputPath: spec.outputPath,
        bounds,
        ...(spec.config === undefined ? {} : { config: spec.config }),
      })
    } catch (error) {
      return failure('render_failed', error instanceof Error ? error.message : /* v8 ignore next -- buildCadBaseDrawingPlotRequest 只抛 PatentToolError */ String(error))
    }

    const plotted = await ask(plotRequest, '出图阶段')
    if ('failure' in plotted) return plotted.failure
    if (plotted.value['ok'] !== true) {
      const detail = typeof plotted.value['error'] === 'string' ? plotted.value['error'] : '未知错误'
      return failure('render_failed', `OpenCADStudio plot 失败：${detail}`)
    }
    const { pages, pageSizesMm } = parsePlotResult(plotted.value)
    const confirmed = await confirmPlotOutput(spec.outputPath)
    if (!confirmed.ok) return confirmed.error
    return {
      ok: true,
      path: spec.outputPath,
      pages,
      pageSizesMm,
      serverVersion,
      usedDxfFallback,
      bounds,
      window: plotRequest.window,
      checks: confirmed.checks,
    }
  } catch (error) {
    if (deadline.timedOut()) return failure('render_failed', 'OpenCADStudio 底图适配超时')
    const classified = describeRenderThrow('OpenCADStudio 底图适配', error, spec.signal)
    return failure(classified.code, classified.error)
  } finally {
    reader?.dispose()
    if (serve !== undefined) {
      serve.terminate()
      // 子进程可能已被期限信号终止；这里只等待收尾，失败原因已由上一步分类。
      await serve.done.catch(() => undefined)
    }
    /* v8 ignore next -- 临时目录清理失败只来自宿主异常，不能把已分类的适配结果顶掉。 */
    if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    deadline.dispose()
  }
}
