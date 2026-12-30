/**
 * `render_cad_base_drawing` tool：把客户 DWG/DXF 底图经本机 OpenCADStudio 渲染为
 * 说明书附图页面（SVG 或 PDF）。
 *
 * 出图配置来自部署配置 + 适配器默认值：A4 横向、`area:"window"` 按绘图范围每边外扩
 * （默认 5%，产生页边距）、`fit`/`center`、`monochrome.ctb` 黑线白底；SVG 默认文字转曲。
 * 运行时经宿主 subprocess 服务拉起 `OpenCADStudio --serve`，后置校验不过即失败。
 * 输出路径受工作区约束；源底图按工作区相对或绝对路径读取。
 * @module @deepseek-ai/dsh-patent-tools/tool/render-cad-base-drawing
 */

import { lstat, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { PatentToolError } from '../error.ts'
import type { CadBaseDrawingPlotConfig } from '../figure/cad-base-drawing-adapter.ts'
import { renderCadBaseDrawingPlot } from '../figure/cad-base-drawing-adapter-runtime.ts'
import type { SubprocessSpawner } from '../figure/subprocess-render.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { WARNINGS_SCHEMA, warningSection } from './internal/tool-output.ts'

const TOOL = 'render_cad_base_drawing'

/** 未安装或未配置 OpenCADStudio 时的安装与配置指引。 */
const INSTALL_MESSAGE = '底图出图需要本机安装 OpenCADStudio（https://www.opencadstudio.com），或通过 Config.openCadStudioExecutable / DSH_OPEN_CAD_STUDIO 指定可执行文件路径。'

/** 宿主未挂载 subprocess 服务时的引导文案。 */
const SUBPROCESS_MESSAGE = '底图出图需要 subprocess 服务（宿主未挂载 @deepseek-ai/dsh-subprocess），无法调用 OpenCADStudio。'

/** 部署未开启底图出图时的引导文案。 */
const DISABLED_MESSAGE = '底图出图未启用：请在部署配置中设置 Config.cadBaseDrawingEnabled: true 后重试。'

/** Input for the render_cad_base_drawing tool. */
export type RenderCadBaseDrawingInput = {
  /** 客户 DWG/DXF 底图路径（.dwg 或 .dxf；工作区相对或绝对路径）。 */
  source_path: string
  /**
   * 输出页面路径（可选）：必须以 `.svg` 或 `.pdf` 结尾；相对路径按当前工作目录解析并
   * 限制在工作区内；缺省写到源文件同目录 `<stem>.figure.svg`（源在工作区外时须显式给出）。
   */
  output_path?: string
}

/** 一项出图后置校验（模型可见）。 */
export type RenderCadBaseDrawingCheckOutput = {
  /** 校验项名称（如 `svg-text-outlined`、`svg-margins`）。 */
  name: string
  /** 是否通过。 */
  ok: boolean
  /** 量测或失败说明。 */
  detail: string
}

/** Canonical result of render_cad_base_drawing. */
export type RenderCadBaseDrawingOutput = {
  /** 源底图的工作目录相对路径。 */
  source_path: string
  /** 输出页面的工作目录相对路径。 */
  output_path: string
  /** 输出版本：由 `output_path` 扩展名决定。 */
  format: 'svg' | 'pdf'
  /** plot 报告的页数。 */
  pages: number
  /** 每页纸张尺寸（毫米）。 */
  page_sizes_mm: [number, number][]
  /** `--serve` 就绪横幅报告的 OpenCADStudio 版本。 */
  server_version: string
  /** 是否经 `--export` 导临时 DXF 回退出图。 */
  used_dxf_fallback: boolean
  /** 绘图范围 `[xMin, yMin, xMax, yMax]`（未外扩）。 */
  bounds: [number, number, number, number]
  /** 实际提交给 plot 的外扩窗口 `[xMin, yMin, xMax, yMax]`。 */
  window: [number, number, number, number]
  /** 后置校验逐项结果。 */
  checks: RenderCadBaseDrawingCheckOutput[]
  /** 警告（回退说明、PDF 校验范围等）。 */
  warnings: string[]
}

/** Injected dependencies for render_cad_base_drawing. */
export type RenderCadBaseDrawingDeps = {
  /** 是否启用底图出图（Config.cadBaseDrawingEnabled）；缺省或 false 时按 setup_required 失败。 */
  enabled?: boolean
  /** 相对路径基准；装配层通常用 resolveCwd 逐调用解析。 */
  resolveCwd?: ToolCwdResolver
  /** 工作区根；给出时输出路径必须留在其中。 */
  workspaceRoot?: string
  /** OpenCADStudio 可执行路径覆盖（Config.openCadStudioExecutable）；缺省自动探测。 */
  executable?: string
  /** 单次底图出图超时（毫秒）。 */
  renderTimeoutMs: number
  /** 覆盖适配器默认出图配置的字段（Config 的纸张、打印样式、外扩比例）。 */
  plotConfig?: Partial<CadBaseDrawingPlotConfig>
  /** 按调用读取 subprocess 服务（晚挂载可见）；缺省或返回 undefined 时按 setup_required 处理。 */
  subprocess?: () => SubprocessSpawner | undefined
}

/** 模型入参错误。 */
function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/** 校验并解析源底图路径。 */
async function resolveSourcePath(sourcePath: string, cwd: string): Promise<{ absolutePath: string; path: string }> {
  const absolutePath = resolve(cwd, sourcePath)
  const extension = extname(absolutePath).toLowerCase()
  if (extension !== '.dwg' && extension !== '.dxf') {
    throw inputError(`source_path 必须是 .dwg 或 .dxf 文件：${sourcePath}`)
  }
  let info
  try {
    info = await stat(absolutePath)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : /* v8 ignore next -- fs stat 抛出的均为带 code 的 Error */ undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new PatentToolError('file_not_found', `底图文件不存在：${sourcePath}`, { tool: TOOL })
    }
    throw inputError(`底图文件不可读：${sourcePath}（${errorMessage(error)}）`)
  }
  if (!info.isFile()) throw inputError(`source_path 不是文件：${sourcePath}`)
  return { absolutePath, path: relative(cwd, absolutePath) }
}

/** 解析并约束输出页面路径：缺省同目录 `<stem>.figure.svg`，显式路径须留在工作区内。 */
function resolveOutputPath(args: RenderCadBaseDrawingInput, sourceAbsolutePath: string, cwd: string, root: string): string {
  if (args.output_path === undefined) {
    const stem = basename(sourceAbsolutePath, extname(sourceAbsolutePath))
    const candidate = join(dirname(sourceAbsolutePath), `${stem}.figure.svg`)
    try {
      return resolveConfinedPath(candidate, root, 'output_path', inputError)
    } catch (error) {
      /* v8 ignore next -- resolveConfinedPath only throws through inputError */
      if (!(error instanceof PatentToolError)) throw error
      throw inputError(
        `源文件不在工作区内（${sourceAbsolutePath}），默认输出路径越出工作区；请用 output_path 显式指定工作区内的 .svg 或 .pdf 路径。`,
      )
    }
  }
  const lower = args.output_path.toLowerCase()
  if (!lower.endsWith('.svg') && !lower.endsWith('.pdf')) {
    throw inputError(`output_path 必须以 .svg 或 .pdf 结尾：${args.output_path}`)
  }
  const fromCwd = resolve(cwd, args.output_path)
  return resolveConfinedPath(fromCwd, root, 'output_path', () => inputError(
    `output_path 越出工作区：${args.output_path}（解析为 ${fromCwd}，工作区根 ${root}）`,
  ))
}

function aborted(): PatentToolError {
  return new PatentToolError('tool_aborted', `${TOOL} aborted`, { tool: TOOL })
}

/**
 * 拒绝指向符号链接的输出目标：悬空链接会让写出穿过链接落到工作区外，`resolveConfinedPath`
 * 的 realpath 检查对不存在的最终组件无法识别。
 * @param target - 已解析并限制在工作区内的输出绝对路径。
 * @param label - 报错中的参数名。
 */
async function rejectSymlinkTarget(target: string, label: string): Promise<void> {
  let info
  try {
    info = await lstat(target)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : /* v8 ignore next -- fs lstat 抛出的均为带 code 的 Error */ undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') return
    throw inputError(`${label} 不可访问：${target}（${errorMessage(error)}）`)
  }
  if (info.isSymbolicLink()) throw inputError(`${label} 不能是符号链接：${target}`)
}

const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    ok: { type: 'boolean', required: true },
    detail: { type: 'string', required: true },
  },
} as const

const DESCRIPTION = [
  '把客户 DWG/DXF 底图经本机 OpenCADStudio 渲染为说明书附图页面（SVG 或 PDF）。默认输出到源文件同目录 <stem>.figure.svg；output_path 以 .svg 或 .pdf 结尾决定格式，相对路径按当前工作目录解析并限制在工作区内（源在工作区外时必须显式给出）。',
  '',
  '默认使用 A4 横向、绘图范围每边外扩 5% 产生页边距、居中适配与 monochrome.ctb 黑白打印样式，SVG 文字转曲；纸张、打印样式与外扩比例可由部署配置调整。出图后会校验 SVG（无 <text>、无栅格图、仅黑白、墨迹不越页且有留白）或 PDF 文件头，校验不通过按失败返回。',
  '',
  '需要启用宿主子进程能力并安装本机 OpenCADStudio；未启用或缺失时返回 setup_required 并给出配置/安装指引。底图无法直接打开时会自动转换为临时 DXF 后重试出图，并在 used_dxf_fallback 与 warnings 中说明；转换不启用有损模式。PDF 仅校验文件头，文字越页与中文完整性请用 pdftotext 复核。',
].join('\n')
/**
 * Build the `render_cad_base_drawing` tool over the injected subprocess service and adapter runtime.
 * @param deps - workspace root, subprocess accessor, OpenCADStudio executable/timeout and plot config overrides.
 * @returns a registry-ready tool definition.
 */
export function createRenderCadBaseDrawingTool(deps: RenderCadBaseDrawingDeps): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: DESCRIPTION,
    parameters: {
      source_path: {
        type: 'string',
        required: true,
        description: '客户 DWG/DXF 底图路径（.dwg 或 .dxf；工作区相对或绝对路径）',
      },
      output_path: {
        type: 'string',
        description: '输出页面路径（可选）：必须以 .svg 或 .pdf 结尾；相对路径按当前工作目录解析并留在工作区内；缺省写到源文件同目录 <stem>.figure.svg（源在工作区外时须显式给出）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source_path: { type: 'string', required: true },
          output_path: { type: 'string', required: true },
          format: { type: 'string', enum: ['svg', 'pdf'], required: true },
          pages: { type: 'integer', required: true },
          page_sizes_mm: { type: 'array', required: true, items: { type: 'array', items: { type: 'number' } } },
          server_version: { type: 'string', required: true },
          used_dxf_fallback: { type: 'boolean', required: true },
          bounds: { type: 'array', required: true, items: { type: 'number' } },
          window: { type: 'array', required: true, items: { type: 'number' } },
          checks: { type: 'array', required: true, items: CHECK_SCHEMA },
          warnings: WARNINGS_SCHEMA,
        },
      },
      render: (_args, value) => {
        const passed = value.checks.filter(check => check.ok).length
        const lines = [
          `底图出图：${value.source_path} → ${value.output_path}（${value.format}，${String(value.pages)} 页）`,
          `OpenCADStudio ${value.server_version}；绘图范围 [${value.bounds.join(', ')}]；外扩窗口 [${value.window.join(', ')}]`,
          `后置校验：${String(passed)}/${String(value.checks.length)} 项通过${value.used_dxf_fallback ? '；经 --export 临时 DXF 回退出图' : ''}`,
        ]
        lines.push(...warningSection(value.warnings))
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec: ToolRunContext) {
      if (deps.enabled !== true) {
        throw new PatentToolError('setup_required', DISABLED_MESSAGE, { tool: TOOL })
      }
      const cwd = await callCwd(deps, exec)
      const root = deps.workspaceRoot ?? cwd
      const source = await resolveSourcePath(args.source_path, cwd)
      const outputAbs = resolveOutputPath(args, source.absolutePath, cwd, root)
      await rejectSymlinkTarget(outputAbs, 'output_path')
      const subprocess = deps.subprocess?.()
      if (subprocess === undefined) {
        throw new PatentToolError('setup_required', SUBPROCESS_MESSAGE, { tool: TOOL })
      }
      const outcome = await renderCadBaseDrawingPlot(subprocess, {
        sourcePath: source.absolutePath,
        outputPath: outputAbs,
        ...(deps.plotConfig === undefined ? {} : { config: deps.plotConfig }),
        signal: exec.signal,
      }, {
        ...(deps.executable === undefined ? {} : { executable: deps.executable }),
        renderTimeoutMs: deps.renderTimeoutMs,
      })
      if (!outcome.ok) {
        if (outcome.code === 'aborted' || exec.signal.aborted) throw aborted()
        if (outcome.code === 'not_installed') {
          throw new PatentToolError('setup_required', INSTALL_MESSAGE, { tool: TOOL })
        }
        if (outcome.code === 'output_invalid') {
          throw new PatentToolError('tool_execution_failed', outcome.error, { tool: TOOL })
        }
        throw new PatentToolError('tool_execution_failed', `底图出图失败：${outcome.error}`, { tool: TOOL })
      }
      const format: 'svg' | 'pdf' = outputAbs.toLowerCase().endsWith('.pdf') ? 'pdf' : 'svg'
      const warnings: string[] = []
      if (outcome.usedDxfFallback) {
        warnings.push('OpenCADStudio --serve 无法直接打开源文件，已通过 --export 导出临时 DXF 回退出图；该临时文件不保留。')
      }
      if (format === 'pdf') {
        warnings.push('PDF 后置校验仅检查文件头；文字越页与中文完整性请用 pdftotext 复核。')
      }
      return {
        source_path: source.path,
        output_path: relative(cwd, outputAbs),
        format,
        pages: outcome.pages,
        page_sizes_mm: outcome.pageSizesMm.map(([width, height]): [number, number] => [width, height]),
        server_version: outcome.serverVersion,
        used_dxf_fallback: outcome.usedDxfFallback,
        bounds: [outcome.bounds[0], outcome.bounds[1], outcome.bounds[2], outcome.bounds[3]],
        window: [outcome.window[0], outcome.window[1], outcome.window[2], outcome.window[3]],
        checks: outcome.checks.map(check => ({ name: check.name, ok: check.ok, detail: check.detail })),
        warnings,
      }
    },
  })
}
