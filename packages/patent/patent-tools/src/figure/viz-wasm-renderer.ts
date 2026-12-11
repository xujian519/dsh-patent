/**
 * 内置 WASM Graphviz 渲染器（@viz-js/viz，无系统二进制依赖）。
 *
 * 引擎经动态 import() 惰性加载（ESM 入口约 1.2MB，WASM 内联；实例进程内
 * 缓存，加载失败不缓存以便依赖修复后重试），在内存完成渲染后写盘。WASM
 * 构建仅含文本格式插件：svg 可渲染而 png/pdf 抛 "Format not recognized"，
 * 因此这两个格式由 render-selector 路由到 CLI 兜底，本渲染器不做回退。加载失败映射
 * outcome `not_installed`（文案指明内置引擎，工具层既有映射归并为 setup_required），
 * 渲染失败 `render_failed`，调用方取消 `aborted`，与 CLI 渲染器共用
 * GraphvizRenderOutcome 契约。
 *
 * `renderString` 在调用方线程上同步执行：调用期间事件循环停摆，取消信号只在调用前与
 * 写盘前各查一次，渲染本身无法中断。输入规模因此就是该次占用的上界：SVG 通路由
 * figure/render-selector 把超限 DOT 改走 CLI 子进程，`json` 布局通路没有 CLI 回退，
 * 由 {@link createVizLayoutRenderer} 自己按同一分档拒绝超限输入。
 *
 * @module @deepseek-ai/dsh-patent-tools/figure/viz-wasm-renderer
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GraphvizRenderOutcome, GraphvizRenderSpec } from './graphviz-renderer.ts'
import { sanitizeDotFilename } from './graphviz-renderer.ts'
import { GraphvizLayoutRenderError } from './graphviz-render-error.ts'

/** 强制导向引擎：迭代求解，规模敏感度远高于分层/环形/树形引擎。 */
const FORCE_DIRECTED_ENGINES: readonly string[] = ['neato', 'fdp', 'sfdp']

/**
 * 强制导向引擎的同步渲染上限（按 DOT 文本长度计）：实测 800 个节点（36 000 长度）
 * 已需 3.4 s，远超可接受的同步占用。
 */
const FORCE_DOT_LIMIT = 20_000

/** 分层/环形/树形引擎的同步渲染上限：实测 3000 个节点约 0.4 s。 */
const HIERARCHICAL_DOT_LIMIT = 64_000

/**
 * 同步 WASM 渲染接受的 DOT 字符上限。
 * @param engine - Graphviz 布局引擎。
 * @returns 该引擎所在档位的上限；未知引擎按分层档处理。
 */
export function synchronousDotLimit(engine: string): number {
  return FORCE_DIRECTED_ENGINES.includes(engine) ? FORCE_DOT_LIMIT : HIERARCHICAL_DOT_LIMIT
}

/** viz 实例（@viz-js/viz 包）的最小接口：只声明 renderString，便于测试注入替身。 */
export type VizInstance = {
  /** 渲染 DOT 文本为字符串（仅文本格式；png/pdf 由 WASM 构建不支持而抛错）。 */
  renderString: (dot: string, options: { format: string; engine: string }) => string
}

/** 引擎加载器（默认动态 import('@viz-js/viz')；测试可注入失败/替身加载器）。 */
type VizLoader = () => Promise<VizInstance>

/** WASM 渲染器依赖。 */
type VizWasmRendererDeps = {
  /** 引擎加载器，缺省用默认动态加载（进程内缓存实例）。 */
  loadViz?: VizLoader
}

/**
 * 生成内置引擎加载失败的引导文案。
 * @param cause - 加载失败原因文本。
 * @returns 指明内置引擎与恢复路径的用户文案。
 */
export function vizLoadFailureMessage(cause: string): string {
  return [
    `内置 WASM Graphviz 渲染引擎（@viz-js/viz）加载失败：${cause}。`,
    '该引擎随依赖打包、无需系统安装；请重新安装依赖（pnpm install），或配置 figureRenderer="cli" 改用系统 Graphviz。',
  ].join('')
}

/** 进程内引擎实例缓存（Promise 形态避免并发重复加载）。 */
let engineInstance: Promise<VizInstance> | undefined

/** 默认加载器：动态 import 惰性加载并缓存实例；失败不缓存。 */
const loadVizInstance: VizLoader = async () => {
  engineInstance ??= import('@viz-js/viz').then(module => module.instance())
  try {
    return await engineInstance
  } catch (error) {
    engineInstance = undefined
    throw error
  }
}

/** 调用方取消的统一 outcome。 */
function abortedOutcome(): GraphvizRenderOutcome {
  return { ok: false, code: 'aborted', error: 'Graphviz WASM 渲染被调用方取消' }
}

/**
 * 构造内置 WASM 渲染函数（渲染前/加载后/写盘前检查取消信号）。
 * @param deps - 可选加载器覆盖（测试注入）。
 * @returns 与 renderWithGraphviz 同契约的渲染函数。
 */
export function createVizWasmRenderer(deps: VizWasmRendererDeps = {}): (spec: GraphvizRenderSpec) => Promise<GraphvizRenderOutcome> {
  const loadViz = deps.loadViz ?? loadVizInstance
  return async (spec) => {
    // 局部谓词而非内联比较：同一可选链的重复 === 比较会触发 TS2367 收窄误报。
    const callerAborted = (): boolean => spec.signal?.aborted === true
    if (callerAborted()) return abortedOutcome()
    let viz: VizInstance
    try {
      viz = await loadViz()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, code: 'not_installed', error: vizLoadFailureMessage(message) }
    }
    if (callerAborted()) return abortedOutcome()
    const outputPath = join(spec.outputDir, `${sanitizeDotFilename(spec.filename)}.${spec.format}`)
    let output: string
    try {
      output = viz.renderString(spec.dot, { format: spec.format, engine: spec.engine })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (callerAborted()) return abortedOutcome()
      return { ok: false, code: 'render_failed', error: `Graphviz WASM 渲染失败：${message}` }
    }
    if (callerAborted()) return abortedOutcome()
    try {
      await writeFile(outputPath, output, 'utf8')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, code: 'render_failed', error: `Graphviz WASM 渲染输出写盘失败：${message}` }
    }
    return { ok: true, path: outputPath }
  }
}

/**
 * 用内置 WASM 引擎渲染 DOT 为图片文件（默认加载器）。
 * @param spec - 渲染规格：DOT 文本、输出文件名、格式、布局引擎与输出目录。
 * @returns 与 CLI 渲染器同契约的渲染结果。
 */
export const renderWithVizWasm: (spec: GraphvizRenderSpec) => Promise<GraphvizRenderOutcome> = createVizWasmRenderer()

/** Graphviz `json` 布局渲染函数。 */
export type VizLayoutRenderer = (dot: string, engine: string) => Promise<string>

/**
 * 构造 Graphviz `json` 布局渲染函数；供 PDIR-G 求解使用。
 *
 * 输出是 Graphviz 的绘制指令 JSON，不写盘；调用方按同一 DOT 与引擎解析布局。
 * 该通路没有 CLI 回退，超过同步渲染上限的 DOT 直接拒绝，避免占满事件循环。
 * @param deps - 可选加载器覆盖（测试注入）。
 * @returns 把 DOT 渲染为 json 文本的函数。
 * @throws GraphvizLayoutRenderError 输入超过同步渲染上限（render-failed）、内置引擎加载失败
 * （not-installed）或渲染失败（render-failed）时；求解器据此保留失败类别。
 */
export function createVizLayoutRenderer(deps: VizWasmRendererDeps = {}): VizLayoutRenderer {
  const loadViz = deps.loadViz ?? loadVizInstance
  return async (dot, engine) => {
    const limit = synchronousDotLimit(engine)
    if (dot.length > limit) {
      throw new GraphvizLayoutRenderError(
        'render-failed',
        `Graphviz 布局输入 ${String(dot.length)} 字符，超过 ${engine} 引擎的同步渲染上限 ${String(limit)}；请拆小附图或缩小图规模后重试`,
      )
    }
    let viz: VizInstance
    try {
      viz = await loadViz()
    } catch (error) {
      throw new GraphvizLayoutRenderError(
        'not-installed',
        vizLoadFailureMessage(error instanceof Error ? error.message : String(error)),
      )
    }
    try {
      return viz.renderString(dot, { format: 'json', engine })
    } catch (error) {
      // 类别由 GraphvizLayoutRenderError 承载；求解器统一加“Graphviz 布局渲染失败”前缀。
      throw new GraphvizLayoutRenderError(
        'render-failed',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}

/** 默认 Graphviz `json` 布局渲染函数。 */
export const renderVizLayout: VizLayoutRenderer = createVizLayoutRenderer()
