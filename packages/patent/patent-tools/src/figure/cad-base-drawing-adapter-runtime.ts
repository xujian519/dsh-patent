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
 * 5. 关闭会话后校验暂存产物，校验通过再原子替换到目标路径；退出时清理临时目录。
 *
 * `--serve` 打开个别 DWG 文件时会报 `Parse error: Ignored a record of unused DWG object type ...`
 * 而同一文件 `--export` 可正常导出，故回退只对 `.dwg`/`.dwt` 生效；回退导出同样不带
 * `--allow-lossy`，有损转换仍会明确失败。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-base-drawing-adapter-runtime
 */

import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import { startSpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import type { SpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import {
  buildCadBaseDrawingPlotRequest,
  inspectCadBaseDrawingPlotPdf,
  inspectCadBaseDrawingPlotSvg,
  MAX_PLOT_SVG_BYTES,
  resolveCadBaseDrawingPlotConfig,
} from './cad-base-drawing-adapter.ts'
import type {
  CadBaseDrawingPlotCheck,
  CadBaseDrawingPlotConfig,
  OpenCadStudioPlotRequest,
  PlotBounds,
} from './cad-base-drawing-adapter.ts'
import {
  OCS_PINNED_VERSION,
  OcsDrawingError,
  inspectOcsDrawingSvg,
  lowerOcsDrawing,
  ocsDrawingLayerNames,
} from './ocs-drawing-port.ts'
import type { OcsDrawingEntity, OcsDrawingSvgCheck } from './ocs-drawing-port.ts'
import {
  MAX_OUTPUT_BYTES,
  SPAWN_GRACE_MS,
  describeRenderFailure,
  describeRenderThrow,
  findExecutable,
  quietStdio,
  renderStderr,
} from './subprocess-render.ts'
import type { SubprocessSpawner } from './subprocess-render.ts'

/** 各平台常见 OpenCADStudio 可执行路径。 */
const OPEN_CAD_STUDIO_CANDIDATES: readonly string[] = [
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

/** 单行 stdout 响应上限（字节）：OpenCADStudio 的 `plot` 响应携带完整 state（实测约 2 MB）。 */
export const MAX_PLOT_RESPONSE_BYTES = 16 * 1024 * 1024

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

/** 底图适配器失败结果（成功结果不在此列）。 */
type CadBaseDrawingRenderFailure = Extract<CadBaseDrawingRenderOutcome, { readonly ok: false }>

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

function failure(code: CadBaseDrawingAdapterErrorCode, error: string): CadBaseDrawingRenderFailure {
  return { ok: false, code, error }
}

function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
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
  /** 立即结束读取并唤醒挂起调用（子进程启动/运行失败时由拒绝处理调用）。 */
  close(): void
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
    // 期限/取消中止时丢弃未以换行结束的半截行，避免把中断的响应误报为“非 JSON 行”。
    if (!signal.aborted && buffer.trim() !== '') {
      const last = buffer.trim()
      deliver(last)
    }
    buffer = ''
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
    if (buffer.length > MAX_PLOT_RESPONSE_BYTES) {
      buffer = ''
      end()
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
    close(): void { end() },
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
type Asked = { readonly value: JsonObject } | { readonly failure: CadBaseDrawingRenderFailure }

/** 子进程句柄 `done` 的结算结果：退出事实或启动/提供方失败。 */
type ServeDone = { readonly ok: true; readonly outcome: SubprocessOutcome } | { readonly ok: false; readonly error: unknown }

/** 就绪横幅之后的行协议会话：`ask` 发一行请求并读一行响应。 */
type ServeProtocol = {
  readonly ask: (payload: unknown, step: string) => Promise<Asked>
  readonly ended: (step: string) => Promise<CadBaseDrawingRenderFailure>
}

function createServeProtocol(
  server: SubprocessHandle,
  stdin: Writable,
  reader: LineReader,
  deadline: SpawnDeadline,
  signal: AbortSignal | undefined,
  serverDone: Promise<ServeDone>,
): ServeProtocol {
  const ended = async (step: string): Promise<CadBaseDrawingRenderFailure> => {
    if (deadline.timedOut()) return failure('render_failed', `OpenCADStudio --serve 在${step}超时`)
    if (signal?.aborted === true) return failure('aborted', 'OpenCADStudio 底图适配被调用方取消')
    const result = await serverDone
    if (!result.ok) {
      const reason = result.error instanceof Error
        ? result.error.message
        : /* v8 ignore next -- provider 拒绝值均为 Error */ String(result.error)
      return failure('render_failed', `OpenCADStudio --serve 启动或运行失败：${reason}`)
    }
    const stderr = renderStderr(server)
    const suffix = stderr === '' ? '' : `：${stderr.slice(-400)}`
    return failure('render_failed', `OpenCADStudio --serve 在${step}意外结束${suffix}`)
  }
  const ask = async (payload: unknown, step: string): Promise<Asked> => {
    await writeJsonLine(stdin, payload)
    const response = await readResponse(reader)
    if (response.kind === 'ended') return { failure: await ended(step) }
    if (response.kind === 'invalid') {
      return { failure: failure('render_failed', `OpenCADStudio --serve 在${step}返回了非 JSON 行：${response.raw.slice(0, 200)}`) }
    }
    return { value: response.value }
  }
  return { ask, ended }
}

/** 跨 `finally` 清理的会话句柄：启动中途失败时也保留已创建的资源。 */
type ServeSessionHandles = {
  serve?: SubprocessHandle
  reader?: LineReader
  serverDone?: Promise<ServeDone>
}

/** 就绪横幅读取结果；失败分支由调用方映射为各自的错误类型。 */
type ServeBootstrap =
  | { readonly kind: 'ready'; readonly server: SubprocessHandle; readonly done: Promise<ServeDone>; readonly protocol: ServeProtocol; readonly serverVersion: string }
  | { readonly kind: 'no-pipe' }
  | { readonly kind: 'ended'; readonly outcome: CadBaseDrawingRenderFailure }
  | { readonly kind: 'invalid-banner'; readonly raw: string }
  | { readonly kind: 'not-ready' }

/**
 * 启动 OpenCADStudio `--serve` 会话并等待就绪横幅。
 *
 * 句柄先写入 `session` 再读取响应，失败返回时调用方的 `finally` 仍可关闭子进程与读取器。
 * @param subprocess - 注入的 subprocess 服务。
 * @param executable - OpenCADStudio 可执行文件路径。
 * @param deadline - 共享子进程期限。
 * @param signal - 调用方取消信号。
 * @param session - 接收已创建句柄的会话记录。
 * @returns 就绪协议与版本，或分类失败。
 */
async function bootstrapServeSession(
  subprocess: SubprocessSpawner,
  executable: string,
  deadline: SpawnDeadline,
  signal: AbortSignal | undefined,
  session: ServeSessionHandles,
): Promise<ServeBootstrap> {
  const server = subprocess.spawn({
    argv: [executable, '--serve'],
    cwd: dirname(executable),
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: MAX_OUTPUT_BYTES } },
    graceMs: SPAWN_GRACE_MS,
    signal: deadline.signal,
  })
  session.serve = server
  const readerControl: { close?: () => void } = {}
  // `done` 契约允许在 spawn/提供方失败时拒绝；立即挂上处理，避免未处理拒绝终止宿主进程。
  const done = server.done.then(
    (outcome): ServeDone => ({ ok: true, outcome }),
    (error: unknown): ServeDone => {
      readerControl.close?.()
      return { ok: false, error }
    },
  )
  session.serverDone = done
  const stdin = server.stdin
  const stdout = server.stdout
  if (stdin === undefined || stdout === undefined) return { kind: 'no-pipe' }
  // 对端退出后写入会异步报错；真正原因由随后读到的流结束统一归类，这里只避免未处理的 error 事件。
  stdin.on('error', (error: Error) => { void error })
  const lineReader = createLineReader(stdout, deadline.signal)
  session.reader = lineReader
  readerControl.close = () => { lineReader.close() }
  const protocol = createServeProtocol(server, stdin, lineReader, deadline, signal, done)
  const bannerRead = await readResponse(lineReader)
  if (bannerRead.kind === 'ended') return { kind: 'ended', outcome: await protocol.ended('等待就绪横幅时') }
  if (bannerRead.kind === 'invalid') return { kind: 'invalid-banner', raw: bannerRead.raw }
  const banner = bannerRead.value
  if (banner['ok'] !== true || banner['ready'] !== true) return { kind: 'not-ready' }
  const serverVersion = typeof banner['version'] === 'string' ? banner['version'] : 'unknown'
  return { kind: 'ready', server, done, protocol, serverVersion }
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
    let detail = '未知错误'
    if (typeof audit['error'] === 'string') detail = audit['error']
    else if (typeof audit['status'] === 'string') detail = audit['status']
    return { error: `OpenCADStudio 审计失败（缺少有效的 ${missing}）：${detail}` }
  }
  return { documentId, bounds: [min[0], min[1], max[0], max[1]] }
}

/** 从 plot 响应取页数与纸张尺寸；字段缺失或畸形时按空值降级。 */
function parsePlotResult(value: JsonObject): { readonly pages: number; readonly pageSizesMm: readonly (readonly [number, number])[] } {
  const result = value['result']
  const rawPages = isJsonObject(result) ? result['pages'] : undefined
  const pages = typeof rawPages === 'number' && Number.isInteger(rawPages) && rawPages >= 0 ? rawPages : 0
  const pageSizesMm: Array<readonly [number, number]> = []
  if (isJsonObject(result) && Array.isArray(result['page_sizes'])) {
    for (const entry of result['page_sizes']) {
      const pair = numericPair(entry)
      if (pair !== undefined && pair[0] > 0 && pair[1] > 0) pageSizesMm.push(pair)
    }
  }
  return { pages, pageSizesMm }
}

type ConfirmPlotOutput =
  | { readonly ok: true; readonly checks: readonly CadBaseDrawingPlotCheck[] }
  | { readonly ok: false; readonly error: CadBaseDrawingRenderOutcome }

/** 校验暂存产物存在、未超大小上限、非空并通过后置校验；`label` 用于面向调用方的报错路径。 */
async function confirmPlotOutput(path: string, label: string): Promise<ConfirmPlotOutput> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    return { ok: false, error: failure('render_failed', `OpenCADStudio 未生成输出文件 ${label}：${error instanceof Error ? error.message : /* v8 ignore next -- fs stat 抛出的均为 Error */ String(error)}`) }
  }
  if (info.size === 0) return { ok: false, error: failure('render_failed', `OpenCADStudio 生成的输出文件为空：${label}`) }
  if (path.toLowerCase().endsWith('.svg') && info.size > MAX_PLOT_SVG_BYTES) {
    return { ok: false, error: failure('output_invalid', `SVG 超过大小上限 ${String(MAX_PLOT_SVG_BYTES)} 字节：${label}`) }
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
  signal: AbortSignal | undefined,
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
    const reason = describeRenderFailure(outcome, deadline.timedOut(), signal)
    const detail = stderr === '' ? `--export ${reason}` : `--export ${reason}：${stderr.slice(-300)}`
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
  if (signalAborted(spec.signal)) return failure('aborted', 'OpenCADStudio 底图适配被调用方取消')
  let config: CadBaseDrawingPlotConfig
  try {
    config = resolveCadBaseDrawingPlotConfig(spec.config)
  } catch (error) {
    return failure('render_failed', error instanceof Error ? error.message : /* v8 ignore next -- resolveCadBaseDrawingPlotConfig 只抛 PatentToolError */ String(error))
  }
  const extension = extname(spec.outputPath)
  if (!/^\.(?:svg|pdf)$/i.test(extension)) {
    return failure('render_failed', `输出路径必须以 .svg 或 .pdf 结尾：${spec.outputPath}`)
  }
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
  let serverDone: Promise<ServeDone> | undefined
  let tempDir: string | undefined
  let stagingPath: string | undefined
  let renamed = false
  try {
    try {
      await mkdir(dirname(spec.outputPath), { recursive: true })
    } catch (error) {
      return failure('render_failed', `底图出图输出目录不可用：${error instanceof Error ? error.message : /* v8 ignore next -- fs mkdir 抛出的均为 Error */ String(error)}`)
    }
    stagingPath = join(
      dirname(spec.outputPath),
      `.${basename(spec.outputPath, extension)}.${randomUUID()}.tmp${extension}`,
    )
    const session: ServeSessionHandles = {}
    const boot = await bootstrapServeSession(subprocess, executable, deadline, spec.signal, session)
    serve = session.serve
    reader = session.reader
    serverDone = session.serverDone
    if (boot.kind === 'ended') return boot.outcome
    if (boot.kind === 'no-pipe') return failure('render_failed', 'OpenCADStudio --serve 未提供可用 stdin/stdout 管道')
    if (boot.kind === 'invalid-banner') {
      return failure('render_failed', `OpenCADStudio --serve 就绪横幅不是 JSON：${boot.raw.slice(0, 200)}`)
    }
    if (boot.kind === 'not-ready') return failure('render_failed', 'OpenCADStudio --serve 未返回就绪横幅')
    const { protocol: { ask }, serverVersion, done } = boot

    const opened = await ask({ op: 'open', path: spec.sourcePath }, '打开源文件阶段')
    if ('failure' in opened) return opened.failure
    if (opened.value['ok'] !== true) {
      const firstError = typeof opened.value['error'] === 'string' ? opened.value['error'] : '未知错误'
      if (!/\.(?:dwg|dwt)$/i.test(spec.sourcePath)) {
        return failure('render_failed', `OpenCADStudio 无法打开 ${spec.sourcePath}：${firstError}`)
      }
      tempDir = await mkdtemp(join(tmpdir(), 'dsh-cad-base-'))
      const dxfPath = join(tempDir, 'source.dxf')
      const exported = await exportDxfFallback(subprocess, executable, spec.sourcePath, dxfPath, deadline, spec.signal)
      if (!exported.ok) {
        if (deadline.timedOut()) return failure('render_failed', 'OpenCADStudio 底图适配超时')
        if (signalAborted(spec.signal)) return failure('aborted', 'OpenCADStudio 底图适配被调用方取消')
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
        outputPath: stagingPath,
        bounds,
        config,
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
    // 出图响应返回后再关闭会话，确保服务端已写出暂存产物；校验与原子替换都在会话结束后进行。
    boot.server.terminate()
    await done
    const confirmed = await confirmPlotOutput(stagingPath, spec.outputPath)
    if (!confirmed.ok) return confirmed.error
    await rename(stagingPath, spec.outputPath)
    renamed = true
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
    if (serve !== undefined) serve.terminate()
    if (serverDone !== undefined) await serverDone
    /* v8 ignore next -- 暂存产物清理失败只来自宿主异常，不能把已分类的结果顶掉。 */
    if (stagingPath !== undefined && !renamed) await rm(stagingPath, { force: true }).catch(() => undefined)
    /* v8 ignore next -- 临时目录清理失败只来自宿主异常，不能把已分类的适配结果顶掉。 */
    if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    deadline.dispose()
  }
}

/** 草稿绘制请求：图元、SVG/DXF 输出路径与可选客户底图。 */
export type OcsDrawingRenderSpec = {
  /** 草稿绘制图元（≥1 项）。 */
  readonly entities: readonly OcsDrawingEntity[]
  /** 输出 SVG 路径（必须以 .svg 结尾）。 */
  readonly svgPath: string
  /** 中间 DXF 路径（必须以 .dxf 结尾）。 */
  readonly dxfPath: string
  /** 可选客户底图（DWG/DXF）：在它上面绘制，不改写底图文件与原有图层。 */
  readonly baseDrawingPath?: string
  /** 覆盖默认出图配置（纸张、打印样式、外扩比例等）。 */
  readonly config?: Partial<CadBaseDrawingPlotConfig>
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
}

/** 草稿绘制选项：可执行路径覆盖、单次超时与钉住版本。 */
export type OcsDrawingRenderOptions = {
  /** OpenCADStudio 可执行路径覆盖。 */
  readonly executable?: string
  /** 单次绘制-保存-出图超时（毫秒）；缺省 {@link DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS}。 */
  readonly renderTimeoutMs?: number
  /** 覆盖钉住的 Open CAD Studio 版本（测试用）；缺省 {@link OCS_PINNED_VERSION}。 */
  readonly pinnedVersion?: string
}

/** 草稿绘制错误码：底图适配器分类加 `version_mismatch` 与 `invalid_drawing`。 */
export type OcsDrawingAdapterErrorCode = CadBaseDrawingAdapterErrorCode | 'version_mismatch' | 'invalid_drawing'

/** 草稿绘制结果：成功给出 SVG/DXF 路径、角色图层与后置校验，失败按码分类。 */
export type OcsDrawingRenderOutcome =
  | {
    readonly ok: true
    /** 写入的 SVG 路径。 */
    readonly svgPath: string
    /** 写入的中间 DXF 路径。 */
    readonly dxfPath: string
    /** 出图页数。 */
    readonly pages: number
    /** 纸张尺寸（毫米）。 */
    readonly pageSizesMm: readonly (readonly [number, number])[]
    /** OpenCADStudio 服务版本（与钉住版本一致）。 */
    readonly serverVersion: string
    /** 本次用到的 `DSH-` 角色图层名。 */
    readonly layers: readonly string[]
    /** 后置校验逐项结果（基础五项加角色图层齐全）。 */
    readonly checks: readonly OcsDrawingSvgCheck[]
    /** 出图绘图范围。 */
    readonly bounds: PlotBounds
    /** 外扩后的绘图窗口。 */
    readonly window: PlotBounds
    /** 打开客户底图时是否经 `--export` 临时 DXF 回退。 */
    readonly usedDxfFallback: boolean
  }
  | {
    readonly ok: false
    /** 失败分类。 */
    readonly code: OcsDrawingAdapterErrorCode
    /** 面向调用方的具体原因。 */
    readonly error: string
  }

/**
 * 构造草稿绘制的失败结果。
 * @param code - 失败分类。
 * @param error - 面向调用方的具体原因。
 * @returns 失败结果。
 */
function drawingFailure(code: OcsDrawingAdapterErrorCode, error: string): OcsDrawingRenderOutcome {
  return { ok: false, code, error }
}

/**
 * 从 Open CAD Studio 响应取出错误文本。
 * @param value - 响应对象。
 * @returns 错误文本；缺失时给通用文案。
 */
function responseErrorText(value: JsonObject): string {
  const error = value['error']
  if (typeof error === 'string' && error !== '') return error
  const result = value['result']
  if (isJsonObject(result) && typeof result['error'] === 'string' && result['error'] !== '') return result['error']
  return '未知错误'
}

/**
 * 从 `new` 响应取出文档编号。
 * @param value - 响应对象。
 * @returns 文档编号；缺失时 undefined。
 */
function responseDocumentId(value: JsonObject): number | undefined {
  const state = value['state']
  if (isJsonObject(state) && typeof state['document_id'] === 'number' && Number.isInteger(state['document_id'])) {
    return state['document_id']
  }
  const result = value['result']
  if (isJsonObject(result) && typeof result['document_id'] === 'number' && Number.isInteger(result['document_id'])) {
    return result['document_id']
  }
  if (typeof value['document_id'] === 'number' && Number.isInteger(value['document_id'])) return value['document_id']
  return undefined
}

/**
 * 把底图适配器的失败结果收窄为草稿绘制失败结果。
 * @param failure - `--serve` 会话驱动返回的失败。
 * @returns 草稿绘制失败结果。
 */
function failureResult(failure: CadBaseDrawingRenderFailure): OcsDrawingRenderOutcome {
  return drawingFailure(failure.code, failure.error)
}

/**
 * 草稿附图经 Open CAD Studio 绘制：新建文档或打开客户底图 → 按角色图层 `entities_create`
 * → 保存中间 DXF → 审计绘图范围 → `plot`（文字转曲、黑白样式、`data-layer` 图层分组）→
 * 后置校验（无 `<text>`、无栅格、仅黑白、墨迹在页内且留白为正、每个 `DSH-` 角色图层齐全）。
 *
 * 协议选择 `--serve` 行式 JSONL（与底图出图适配器同一通道）：`entities_create` 每条实体可带
 * `layer`（缺层自动创建），`plot` 的 `layer_attributes` 把图层名带进 SVG 的 `data-layer` 分组，
 * 因此绘制、存 DXF、出 SVG 全程无需 MCP 客户端。钉住版本从就绪横幅核对，不一致按
 * `version_mismatch` 拒绝；绘制只写 `DSH-` 前缀图层，不改写客户底图文件与原有图层。
 * @param subprocess - 注入的 subprocess 服务（本模块只用 `spawn`）。
 * @param spec - 图元、SVG/DXF 输出路径、可选客户底图与出图配置覆盖。
 * @param options - 可执行路径覆盖、单次超时与钉住版本覆盖。
 * @returns 成功产物信息与后置校验结果，或分类错误。
 */
export async function renderOcsDrawingSvg(
  subprocess: SubprocessSpawner,
  spec: OcsDrawingRenderSpec,
  options: OcsDrawingRenderOptions = {},
): Promise<OcsDrawingRenderOutcome> {
  if (signalAborted(spec.signal)) return drawingFailure('aborted', 'OpenCADStudio 草稿绘制被调用方取消')
  let lowered: readonly Readonly<Record<string, unknown>>[]
  let layers: readonly string[]
  try {
    lowered = lowerOcsDrawing(spec.entities)
    layers = ocsDrawingLayerNames(spec.entities)
  } catch (error) {
    if (error instanceof OcsDrawingError) return drawingFailure('invalid_drawing', error.message)
    /* v8 ignore next -- lowerOcsDrawing 只抛 OcsDrawingError；其余异常原样上抛 */
    throw error
  }
  let config: CadBaseDrawingPlotConfig
  try {
    config = resolveCadBaseDrawingPlotConfig({ orientation: 'portrait', ...spec.config })
  } catch (error) {
    return drawingFailure('render_failed', error instanceof Error ? error.message : /* v8 ignore next -- resolveCadBaseDrawingPlotConfig 只抛 PatentToolError */ String(error))
  }
  if (!/\.svg$/i.test(spec.svgPath)) {
    return drawingFailure('render_failed', `草稿出图输出路径必须以 .svg 结尾：${spec.svgPath}`)
  }
  if (!/\.dxf$/i.test(spec.dxfPath)) {
    return drawingFailure('render_failed', `中间 DXF 路径必须以 .dxf 结尾：${spec.dxfPath}`)
  }
  const executable = findOpenCadStudio(options.executable)
  if (executable === undefined) {
    return drawingFailure(
      'not_installed',
      '未找到 OpenCADStudio 可执行文件。请安装 OpenCADStudio（https://www.opencadstudio.com），或通过 DSH_OPEN_CAD_STUDIO / executable 指定可执行文件路径。',
    )
  }
  const pinnedVersion = options.pinnedVersion ?? OCS_PINNED_VERSION
  const deadline = startSpawnDeadline(options.renderTimeoutMs ?? DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS, spec.signal)
  let serve: SubprocessHandle | undefined
  let reader: LineReader | undefined
  let serverDone: Promise<ServeDone> | undefined
  let tempDir: string | undefined
  const stagingSvg = join(dirname(spec.svgPath), `.${basename(spec.svgPath, '.svg')}.${randomUUID()}.tmp.svg`)
  const stagingDxf = join(dirname(spec.dxfPath), `.${basename(spec.dxfPath, '.dxf')}.${randomUUID()}.tmp.dxf`)
  let renamed = false
  try {
    try {
      await mkdir(dirname(spec.svgPath), { recursive: true })
      await mkdir(dirname(spec.dxfPath), { recursive: true })
    } catch (error) {
      return drawingFailure('render_failed', `草稿出图输出目录不可用：${error instanceof Error ? error.message : /* v8 ignore next -- fs mkdir 抛出的均为 Error */ String(error)}`)
    }
    const session: ServeSessionHandles = {}
    const boot = await bootstrapServeSession(subprocess, executable, deadline, spec.signal, session)
    serve = session.serve
    reader = session.reader
    serverDone = session.serverDone
    if (boot.kind === 'no-pipe') return drawingFailure('render_failed', 'OpenCADStudio --serve 未提供可用 stdin/stdout 管道')
    if (boot.kind === 'ended') return drawingFailure(boot.outcome.code, boot.outcome.error)
    if (boot.kind === 'invalid-banner') {
      return drawingFailure('render_failed', `OpenCADStudio --serve 就绪横幅不是 JSON：${boot.raw.slice(0, 200)}`)
    }
    if (boot.kind === 'not-ready') return drawingFailure('render_failed', 'OpenCADStudio --serve 未返回就绪横幅')
    const { protocol: { ask }, serverVersion, done } = boot
    if (serverVersion !== pinnedVersion) {
      return drawingFailure(
        'version_mismatch',
        `OpenCADStudio 版本 ${serverVersion} 与钉住的 ${pinnedVersion} 不一致；请安装 OpenCADStudio ${pinnedVersion} 或更新端口钉住的版本`,
      )
    }

    let documentId: number
    let usedDxfFallback = false
    if (spec.baseDrawingPath === undefined) {
      const created = await ask({ protocol: 1, op: 'new', request_id: 'ocs-drawing-new' }, '新建文档阶段')
      if ('failure' in created) return failureResult(created.failure)
      if (created.value['ok'] !== true) {
        return drawingFailure('render_failed', `OpenCADStudio 新建文档失败：${responseErrorText(created.value)}`)
      }
      const parsedId = responseDocumentId(created.value)
      if (parsedId === undefined || parsedId < 1) {
        return drawingFailure('render_failed', 'OpenCADStudio 新建文档后未返回 document_id')
      }
      documentId = parsedId
    } else {
      const opened = await ask({ op: 'open', path: spec.baseDrawingPath }, '打开底图阶段')
      if ('failure' in opened) return failureResult(opened.failure)
      if (opened.value['ok'] !== true) {
        const firstError = responseErrorText(opened.value)
        if (!/\.(?:dwg|dwt)$/i.test(spec.baseDrawingPath)) {
          return drawingFailure('render_failed', `OpenCADStudio 无法打开 ${spec.baseDrawingPath}：${firstError}`)
        }
        tempDir = await mkdtemp(join(tmpdir(), 'dsh-cad-drawing-'))
        const fallbackDxf = join(tempDir, 'base.dxf')
        const exported = await exportDxfFallback(subprocess, executable, spec.baseDrawingPath, fallbackDxf, deadline, spec.signal)
        if (!exported.ok) {
          if (deadline.timedOut()) return drawingFailure('render_failed', 'OpenCADStudio 草稿绘制超时')
          if (signalAborted(spec.signal)) return drawingFailure('aborted', 'OpenCADStudio 草稿绘制被调用方取消')
          return drawingFailure('render_failed', `OpenCADStudio 无法打开 ${spec.baseDrawingPath}（${firstError}），DXF 回退导出也失败（${exported.detail}）`)
        }
        const retried = await ask({ op: 'open', path: fallbackDxf }, '打开 DXF 回退文件阶段')
        if ('failure' in retried) return failureResult(retried.failure)
        if (retried.value['ok'] !== true) {
          return drawingFailure('render_failed', `OpenCADStudio 无法打开 ${spec.baseDrawingPath}（${firstError}）；DXF 回退文件也无法打开：${responseErrorText(retried.value)}`)
        }
      }
      usedDxfFallback = tempDir !== undefined
      const baseAudit = await ask({ op: 'audit' }, '审计底图阶段')
      if ('failure' in baseAudit) return failureResult(baseAudit.failure)
      const audit = parseAudit(baseAudit.value)
      if ('error' in audit) return drawingFailure('render_failed', audit.error)
      documentId = audit.documentId
    }

    const drawn = await ask({
      protocol: 1,
      op: 'entities_create',
      request_id: 'ocs-drawing-entities',
      document_id: documentId,
      entities: lowered,
    }, '绘制阶段')
    if ('failure' in drawn) return failureResult(drawn.failure)
    if (drawn.value['ok'] !== true) {
      return drawingFailure('render_failed', `OpenCADStudio 绘制失败：${responseErrorText(drawn.value)}`)
    }

    const saved = await ask({
      protocol: 1,
      op: 'save',
      request_id: 'ocs-drawing-save',
      document_id: documentId,
      path: stagingDxf,
    }, '保存 DXF 阶段')
    if ('failure' in saved) return failureResult(saved.failure)
    if (saved.value['ok'] !== true) {
      return drawingFailure('render_failed', `OpenCADStudio 保存 DXF 失败：${responseErrorText(saved.value)}`)
    }

    const audited = await ask({ op: 'audit' }, '审计绘图范围阶段')
    if ('failure' in audited) return failureResult(audited.failure)
    const audit = parseAudit(audited.value)
    if ('error' in audit) return drawingFailure('render_failed', audit.error)
    const { bounds } = audit
    let plotRequest: OpenCadStudioPlotRequest
    try {
      plotRequest = {
        ...buildCadBaseDrawingPlotRequest({
          documentId,
          requestId: 'ocs-drawing-plot',
          outputPath: stagingSvg,
          bounds,
          config,
        }),
        layer_attributes: true,
      }
    } catch (error) {
      return drawingFailure('render_failed', error instanceof Error ? error.message : /* v8 ignore next -- buildCadBaseDrawingPlotRequest 只抛 PatentToolError */ String(error))
    }
    const plotted = await ask(plotRequest, '出图阶段')
    if ('failure' in plotted) return failureResult(plotted.failure)
    if (plotted.value['ok'] !== true) {
      return drawingFailure('render_failed', `OpenCADStudio plot 失败：${responseErrorText(plotted.value)}`)
    }
    const { pages, pageSizesMm } = parsePlotResult(plotted.value)
    boot.server.terminate()
    await done

    let svgSize: number
    try {
      svgSize = (await stat(stagingSvg)).size
    } catch (error) {
      return drawingFailure('render_failed', `OpenCADStudio 未生成输出文件 ${spec.svgPath}：${error instanceof Error ? error.message : /* v8 ignore next -- fs stat 抛出的均为 Error */ String(error)}`)
    }
    if (svgSize === 0) return drawingFailure('render_failed', `OpenCADStudio 生成的输出文件为空：${spec.svgPath}`)
    if (svgSize > MAX_PLOT_SVG_BYTES) {
      return drawingFailure('output_invalid', `SVG 超过大小上限 ${String(MAX_PLOT_SVG_BYTES)} 字节：${spec.svgPath}`)
    }
    const svg = await readFile(stagingSvg, 'utf8')
    const inspection = inspectOcsDrawingSvg(svg, layers)
    if (!inspection.ok) {
      const failed = inspection.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join('；')
      return drawingFailure('output_invalid', `OpenCADStudio 草稿出图后置校验未通过：${failed}`)
    }
    let dxfSize: number
    try {
      dxfSize = (await stat(stagingDxf)).size
    } catch (error) {
      return drawingFailure('render_failed', `OpenCADStudio 未生成中间 DXF ${spec.dxfPath}：${error instanceof Error ? error.message : /* v8 ignore next -- fs stat 抛出的均为 Error */ String(error)}`)
    }
    if (dxfSize === 0) return drawingFailure('render_failed', `OpenCADStudio 保存的中间 DXF 为空：${spec.dxfPath}`)
    await rename(stagingDxf, spec.dxfPath)
    await rename(stagingSvg, spec.svgPath)
    renamed = true
    return {
      ok: true,
      svgPath: spec.svgPath,
      dxfPath: spec.dxfPath,
      pages,
      pageSizesMm,
      serverVersion,
      layers,
      checks: inspection.checks,
      bounds,
      window: plotRequest.window,
      usedDxfFallback,
    }
  } catch (error) {
    if (deadline.timedOut()) return drawingFailure('render_failed', 'OpenCADStudio 草稿绘制超时')
    const classified = describeRenderThrow('OpenCADStudio 草稿绘制', error, spec.signal)
    return drawingFailure(classified.code, classified.error)
  } finally {
    reader?.dispose()
    if (serve !== undefined) serve.terminate()
    if (serverDone !== undefined) await serverDone
    if (!renamed) {
      /* v8 ignore next -- 暂存 SVG 清理失败只来自宿主异常，不能把已分类的结果顶掉。 */
      await rm(stagingSvg, { force: true }).catch(() => undefined)
      /* v8 ignore next -- 暂存 DXF 清理失败只来自宿主异常，不能把已分类的结果顶掉。 */
      await rm(stagingDxf, { force: true }).catch(() => undefined)
    }
    /* v8 ignore next -- 临时目录清理失败只来自宿主异常，不能把已分类的结果顶掉。 */
    if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    deadline.dispose()
  }
}
