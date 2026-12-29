/**
 * `preview_patent_figure` tool: 把已生成或已交付的 SVG 说明书附图经既有 Inkscape
 * 导出端口栅格化为预览 PNG；当前会话模型声明 `image` 输入模态时把 PNG 作为图片
 * 内容块返回，否则降级为路径与指引而不失败。
 *
 * 预览写到源 SVG 同目录 `<stem>.preview.png`（或显式 `png_path`），不修改源 SVG；
 * 临时 PNG 建在目标同目录、成功后才原子 rename 到目标，取消与失败不留下半成品。
 * 顶层像素尺寸与字节数描述实际 PNG 文件，`image` 原样携带附件服务返回的规范化
 * 引用。
 * @module @deepseek-ai/dsh-patent-tools/tool/preview-patent-figure
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId, ImageAttachmentRef, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, ModelModality } from '@deepseek-ai/dsh-llm'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { scanMarkup } from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { PatentToolError } from '../error.ts'
import { checkImageCapability } from '../figure/image-capability.ts'
import { inkscapePreviewInstallMessage } from '../figure/inkscape-renderer.ts'
import type { ExportFigurePort } from '../figure/inkscape-renderer.ts'
import { DEFAULT_SVG_MAX_BYTES, assertSafeSvg } from '../figure/svg-annotate.ts'
import { resolveSvgViewport } from '../figure/svg-viewport.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { SVG_PATH_PARAM, readSvgInput } from './internal/svg-input.ts'
import { WARNINGS_SCHEMA, warningSection } from './internal/tool-output.ts'

const TOOL = 'preview_patent_figure'
const DEFAULT_WIDTH_PX = 1200
const MIN_WIDTH_PX = 200
const MAX_WIDTH_PX = 4000
/** 预览栅格高度上限（像素）：A4 在 4000 px 宽时约 5657 px，留出常见页面比例余量。 */
const MAX_PREVIEW_HEIGHT_PX = 8192
/** 预览栅格总像素上限：允许 A4 在 4000 px 宽下约 2260 万像素，拦住极端长图。 */
const MAX_PREVIEW_PIXELS = 32_000_000
/** 导出 PNG 读入内存的字节上限，避免把超大产物整份读入。 */
const MAX_PREVIEW_BYTES = 32 * 1024 * 1024
const IMAGE_GUIDANCE = '可用 analyze_patent_figure 读图，或让有图像模态的模型查看该 PNG。'
/** PNG 文件签名（8 字节）。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Input for the preview_patent_figure tool. */
export type PreviewPatentFigureInput = {
  /** SVG 图片路径（工作区相对或绝对路径）。 */
  svg_path: string
  /**
   * 可选输出 PNG 路径：必须以 `.png` 结尾；相对路径按当前工作目录解析并限制在
   * 工作区内；不得与源 SVG 指向同一文件；缺省写到源 SVG 同目录 `<stem>.preview.png`
   * （源 SVG 在工作区外时须显式给出工作区内路径）。
   */
  png_path?: string
  /** 预览像素宽（整数，200–4000，默认 1200）；由源 SVG 的画布宽高（折算为毫米）换算 dpi。 */
  width?: number
  /** 当前会话模型声明图片输入时附带预览图片内容块（默认 true）。 */
  include_image?: boolean
}

/** Injected dependencies for preview_patent_figure. */
export type PreviewPatentFigureDeps = {
  /** 相对路径基准；装配层通常用 resolveCwd 逐调用解析。 */
  cwd?: string
  /** 按调用解析会话工作目录。 */
  resolveCwd?: ToolCwdResolver
  /** 工作区根；给出时默认与显式输出路径都必须留在其中。 */
  workspaceRoot?: string
  /** 格式导出端口（Inkscape）；缺省或返回 not_installed 时报 setup_required。 */
  exportFigure?: ExportFigurePort | undefined
  /** 把预览 PNG 保存为附件（ctx.get('attachments').saveImage 的闭包）；失败按降级处理。 */
  saveImage?: (input: SaveImageAttachment) => Promise<ImageAttachmentRef>
  /** 查询 provider/model 声明的输入模态；缺省按无法确认图像能力降级。 */
  resolveImageInputModalities?: ((provider: string, model: string) => Promise<readonly ModelModality[] | undefined>) | undefined
}

/** Canonical result of preview_patent_figure. */
export type PreviewPatentFigureOutput = {
  /** 预览 PNG 的工作目录相对路径。 */
  png_path: string
  /** 源 SVG 的工作目录相对路径。 */
  source_svg: string
  /** 实际导出 PNG 的像素宽（读自 PNG IHDR）。 */
  width_px: number
  /** 实际导出 PNG 的像素高（读自 PNG IHDR）。 */
  height_px: number
  /** 实际导出 PNG 的字节数（读自文件 stat）。 */
  bytes: number
  /** 传给导出端口的 dpi：width * 25.4 / 源 SVG 毫米宽。 */
  dpi: number
  /** 警告（未附带图片内容块的原因与查看指引等）。 */
  warnings: string[]
  /** 附件服务返回的规范化图片引用；仅图片能力满足且保存成功时出现。 */
  image?: ImageAttachmentRef
}

/**
 * Resolve and validate the preview pixel width.
 * @param value - requested width; undefined selects the 1200 px default.
 * @returns the validated integer width.
 * @throws PatentToolError('invalid_tool_input') when the value is not an integer in 200..4000.
 */
export function resolvePreviewWidth(value: number | undefined): number {
  const width = value ?? DEFAULT_WIDTH_PX
  if (!Number.isInteger(width) || width < MIN_WIDTH_PX || width > MAX_WIDTH_PX) {
    throw new PatentToolError(
      'invalid_tool_input',
      `width 必须是 ${String(MIN_WIDTH_PX)}–${String(MAX_WIDTH_PX)} 之间的整数（收到 ${String(width)}）`,
      { tool: TOOL },
    )
  }
  return width
}

/**
 * 取真实根元素的开始标签。
 * @param svg - SVG 文本。
 * @returns 第一个元素的开始标签原文；第一个元素不是 `svg` 或文本里没有元素时为空串。
 */
function rootOpenTag(svg: string): string {
  for (const token of scanMarkup(svg)) {
    if (token.kind !== 'start' && token.kind !== 'empty') continue
    return token.name.toLowerCase() === 'svg' ? svg.slice(token.start, token.end) : ''
  }
  return ''
}

/**
 * Convert the SVG root's physical width to the raster resolution for a requested pixel width.
 *
 * The root open tag is located lexically: comments, declarations and processing instructions before it
 * are skipped, and a `>` inside a quoted attribute value does not end the tag.
 * @param svg - source SVG text.
 * @param widthPx - requested preview pixel width.
 * @returns dpi = widthPx * 25.4 / widthMm.
 * @throws PatentToolError('invalid_tool_input') when the root width/height are absent,
 *   unparsable, non-positive, or the derived raster exceeds the preview height or pixel cap.
 */
export function resolvePreviewDpi(svg: string, widthPx: number): number {
  const openTag = rootOpenTag(svg)
  const viewport = resolveSvgViewport(openTag)
  const widthMm = viewport.widthMm
  const heightMm = viewport.heightMm
  if (widthMm === undefined || heightMm === undefined || widthMm <= 0 || heightMm <= 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'SVG 缺少可解析且为正的 width/height 物理尺寸，无法换算预览 dpi；请传入已落版 SVG（根元素声明毫米等绝对画布尺寸）后再预览。',
      { tool: TOOL },
    )
  }
  const heightPx = (widthPx * heightMm) / widthMm
  if (heightPx > MAX_PREVIEW_HEIGHT_PX || widthPx * heightPx > MAX_PREVIEW_PIXELS) {
    throw new PatentToolError(
      'invalid_tool_input',
      `预览栅格尺寸 ${String(widthPx)}×${String(Math.round(heightPx))} px 超过上限（高 ${String(MAX_PREVIEW_HEIGHT_PX)} px 或总像素 ${String(MAX_PREVIEW_PIXELS)}）；请降低 width 或改用画布比例正常的已落版 SVG。`,
      { tool: TOOL },
    )
  }
  return (widthPx * 25.4) / widthMm
}

/**
 * Resolve a model-facing input error for this tool.
 * @param message - model-visible refusal text.
 * @returns the patent tool error carrying this tool's name.
 */
function previewInputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 判断两个路径当前是否指向同一个已存在文件：`stat` 跟随符号链接，并按设备号 +
 * inode 识别大小写不敏感文件系统上的同文件别名。
 * @param left - first path.
 * @param right - second path.
 * @returns true when both paths exist and share one underlying file.
 */
async function sameExistingFile(left: string, right: string): Promise<boolean> {
  try {
    const [leftInfo, rightInfo] = await Promise.all([stat(left), stat(right)])
    return leftInfo.dev === rightInfo.dev && leftInfo.ino === rightInfo.ino
  } catch (_targetMissing) {
    // 目标通常尚未创建；不存在的条目不可能与已存在的源 SVG 是同一文件。
    return false
  }
}

/**
 * 解析并约束预览 PNG 目标路径：默认同目录 `<stem>.preview.png`，显式路径相对 cwd
 * 解析后仍须留在工作区根内且不得指向源 SVG。
 * @param args - 工具入参。
 * @param sourceAbsolutePath - 源 SVG 的绝对路径。
 * @param cwd - 相对路径基准。
 * @param root - 工作区根。
 * @returns 目标 PNG 的绝对路径。
 * @throws PatentToolError('invalid_tool_input') 路径越界、非 .png 或指向源 SVG 时。
 */
async function resolvePreviewPngPath(
  args: PreviewPatentFigureInput,
  sourceAbsolutePath: string,
  cwd: string,
  root: string,
): Promise<string> {
  if (args.png_path === undefined) {
    const stem = basename(sourceAbsolutePath, extname(sourceAbsolutePath))
    const candidate = join(dirname(sourceAbsolutePath), `${stem}.preview.png`)
    try {
      return resolveConfinedPath(candidate, root, 'png_path', previewInputError)
    } catch (error) {
      /* v8 ignore next -- resolveConfinedPath only throws through previewInputError */
      if (!(error instanceof PatentToolError)) throw error
      throw previewInputError(
        `源 SVG 不在工作区内（${sourceAbsolutePath}），默认预览路径越出工作区；请用 png_path 显式指定工作区内的输出路径。`,
      )
    }
  }
  if (!args.png_path.toLowerCase().endsWith('.png')) {
    throw previewInputError(`png_path 必须以 .png 结尾：${args.png_path}`)
  }
  const fromCwd = resolve(cwd, args.png_path)
  const target = resolveConfinedPath(fromCwd, root, 'png_path', () => previewInputError(
    `png_path 越出工作区：${args.png_path}（解析为 ${fromCwd}，工作区根 ${root}）`,
  ))
  if (target === resolve(sourceAbsolutePath) || await sameExistingFile(target, sourceAbsolutePath)) {
    throw previewInputError(`png_path 不得与源 SVG 指向同一文件：${args.png_path}`)
  }
  return target
}

/** 实际导出的 PNG 文件信息。 */
type PreviewPng = {
  readonly data: Buffer
  readonly widthPx: number
  readonly heightPx: number
  readonly bytes: number
}

/**
 * 读取导出后的 PNG 文件：先检查字节上限再读入内存，解析 PNG 签名与 IHDR 宽高，
 * 并从 stat 取字节数。
 * @param pngPath - PNG 绝对路径。
 * @returns 文件字节、像素宽高与字节数。
 * @throws PatentToolError('tool_execution_failed') 文件超过预览字节上限，或缺少 PNG 签名/IHDR 头时。
 */
async function readPreviewPng(pngPath: string): Promise<PreviewPng> {
  const info = await stat(pngPath)
  if (info.size > MAX_PREVIEW_BYTES) {
    throw new PatentToolError(
      'tool_execution_failed',
      `预览导出的 PNG 超过大小上限 ${String(MAX_PREVIEW_BYTES)} 字节（实际 ${String(info.size)} 字节）：${pngPath}`,
      { tool: TOOL },
    )
  }
  const data = await readFile(pngPath)
  if (data.length < 24) throw invalidPng(pngPath)
  if (!data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) throw invalidPng(pngPath)
  if (data.subarray(12, 16).toString('latin1') !== 'IHDR') throw invalidPng(pngPath)
  return { data, widthPx: data.readUInt32BE(16), heightPx: data.readUInt32BE(20), bytes: info.size }
}

/**
 * Build the invalid-PNG failure.
 * @param pngPath - the exported file path.
 * @returns a tool_execution_failed error naming the path.
 */
function invalidPng(pngPath: string): PatentToolError {
  return new PatentToolError(
    'tool_execution_failed',
    `预览导出的 PNG 文件无效（缺少 PNG 签名或 IHDR 头）：${pngPath}`,
    { tool: TOOL },
  )
}

/** 当前调用的 provider/model 路由。 */
type PreviewRoute = {
  readonly provider: string
  readonly model: string
}

/**
 * Resolve the current session model route: latest request header config first, then
 * the Agent's live options (same source order as the image-read tool).
 * @param exec - tool execution context carrying the calling Agent.
 * @returns the route, or undefined when no provider/model pair is resolvable.
 */
function currentRoute(exec: ToolRunContext): PreviewRoute | undefined {
  const routed = exec.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? exec.agent?.options.provider
  const model = routed?.model ?? exec.agent?.options.model
  if (provider === undefined || provider === '' || model === undefined || model === '') return undefined
  return { provider, model }
}

/** 附件附带的尝试结果：拿到引用或给出降级原因。 */
type PreviewImageOutcome = {
  readonly image?: ImageAttachmentRef
  readonly warning?: string
}

/**
 * 把未附带图片的降级原因整理成一条带查看指引的警告。
 * @param reason - why the image block was omitted.
 * @returns the warning text.
 */
function skippedImage(reason: string): { readonly warning: string } {
  return { warning: `未附带预览图片内容块：${reason}。${IMAGE_GUIDANCE}` }
}

/**
 * 按当前会话模型声明的输入模态决定是否把预览 PNG 保存为附件，任何不可用情形
 * 都降级为警告而不是失败。
 * @param args - tool arguments (include_image).
 * @param deps - attachment and modality dependencies.
 * @param exec - execution context carrying the calling Agent.
 * @param png - the exported PNG bytes.
 * @param pngPath - the target PNG absolute path (names the attachment).
 * @returns the normalized attachment ref or a degradation warning.
 */
async function attachPreviewImage(
  args: PreviewPatentFigureInput,
  deps: PreviewPatentFigureDeps,
  exec: ToolRunContext,
  png: PreviewPng,
  pngPath: string,
): Promise<PreviewImageOutcome> {
  if (args.include_image === false) return {}
  if (deps.saveImage === undefined) {
    return skippedImage('当前部署未注入附件保存端口（saveImage）')
  }
  const route = currentRoute(exec)
  if (route === undefined) {
    return skippedImage('当前调用没有可解析的模型路由（缺少 Agent 或 provider/model）')
  }
  if (deps.resolveImageInputModalities === undefined) {
    return skippedImage('当前部署未提供模型输入模态查询（resolveImageInputModalities）')
  }
  let modalities: readonly ModelModality[] | undefined
  try {
    modalities = await deps.resolveImageInputModalities(route.provider, route.model)
  } catch (error) {
    return skippedImage(`查询当前模型输入模态失败（${errorMessage(error)}）`)
  }
  const decision = checkImageCapability(modalities, `${route.provider}/${route.model}`)
  if (!decision.allowed) {
    return skippedImage(`当前模型 ${route.provider}/${route.model} 未声明 image 输入模态：${decision.reason}`)
  }
  try {
    const ref = await deps.saveImage({ data: png.data, mediaType: 'image/png', name: basename(pngPath) })
    return { image: ref }
  } catch (error) {
    return skippedImage(`附件保存失败或附件服务不可用（${errorMessage(error)}）`)
  }
}

/** 导出取消失败。 */
function previewAborted(): PatentToolError {
  return new PatentToolError('tool_aborted', `${TOOL} aborted`, { tool: TOOL })
}

const DESCRIPTION = [
  '把已生成或已交付的 SVG 说明书附图经本机 Inkscape 栅格化为预览 PNG，供目检图面：默认写到源 SVG 同目录 <stem>.preview.png，不修改源 SVG，写到目标同目录的临时文件成功后再原子替换。当前会话模型声明图片输入时，预览 PNG 作为图片内容块随结果返回；模型不支持图像、无模型路由或附件服务不可用时仍成功产出 PNG，并在 warnings 与文本中写明原因与替代查看方式。',
  '',
  'width 是预览像素宽（整数，200–4000，默认 1200），按根元素声明的画布宽高（像素、点、厘米等折算为毫米）换算 dpi；源 SVG 缺可解析且为正的画布尺寸时请改用已落版 SVG（落版或拼版产物）。预览栅格超过上限（高 8192 px 或总像素 3200 万）时拒绝，导出 PNG 超过 32 MiB 时按工具执行失败处理。png_path 可选，必须以 .png 结尾、留在工作区内且不得指向源 SVG 本身；源 SVG 在工作区外时必须显式给出工作区内的 png_path。',
  '',
  '顶层 width_px/height_px/bytes 来自实际导出的 PNG 文件；image 是附件服务规范化后的引用，可能与源文件编码或尺寸不同。本工具不替代 verify_patent_figure 的渲染复核：预览目检后仍按 verify_patent_figure 处理 finding。',
].join('\n')

/** 规范化图片引用的像素尺寸字段 schema。 */
const IMAGE_DIMENSIONS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
  },
} as const

/** 预览 PNG 中规范化图片引用字段的 JSON schema。 */
const IMAGE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    attachmentId: { type: 'string', required: true },
    name: { type: 'string' },
    originalDimensions: IMAGE_DIMENSIONS_SCHEMA,
  },
} as const

/**
 * Build the `preview_patent_figure` tool over the injected export port and attachment seams.
 * @param deps - export port, attachment admission, workspace root, and modality resolver.
 * @returns a registry-ready tool definition.
 */
export function createPreviewPatentFigureTool(deps: PreviewPatentFigureDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: DESCRIPTION,
    parameters: {
      svg_path: SVG_PATH_PARAM,
      png_path: {
        type: 'string',
        description: '预览 PNG 输出路径（可选）：必须以 .png 结尾；相对路径按当前工作目录解析并留在工作区内；不得与源 SVG 同一文件；缺省写到源 SVG 同目录 <stem>.preview.png（源在工作区外时须显式给出工作区内路径）',
      },
      width: {
        type: 'integer',
        minimum: MIN_WIDTH_PX,
        maximum: MAX_WIDTH_PX,
        description: '预览像素宽（整数，200–4000，默认 1200）；由源 SVG 根元素声明的画布宽高（折算为毫米）换算 Inkscape 的 dpi',
      },
      include_image: {
        type: 'boolean',
        description: '当前会话模型声明 image 输入模态时把预览 PNG 作为图片内容块返回（默认 true）；false 只落盘 PNG 与路径',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          png_path: { type: 'string', required: true },
          source_svg: { type: 'string', required: true },
          width_px: { type: 'integer', required: true },
          height_px: { type: 'integer', required: true },
          bytes: { type: 'integer', required: true },
          dpi: { type: 'number', required: true },
          warnings: WARNINGS_SCHEMA,
          image: IMAGE_REF_SCHEMA,
        },
      },
      render: (args, value) => {
        const lines = [
          `附图预览：${value.source_svg} → ${value.png_path}`,
          `像素尺寸：${String(value.width_px)}×${String(value.height_px)} px；${String(value.bytes)} 字节；dpi ${String(value.dpi)}`,
        ]
        if (value.image === undefined) {
          lines.push(args.include_image === false
            ? '未附带图片内容块（include_image=false）。'
            : '未附带图片内容块；原因与查看指引见下方警告。')
        } else {
          lines.push('预览图片已作为图片内容块附带。')
        }
        lines.push(...warningSection(value.warnings))
        const blocks: ContentBlock[] = [{ type: 'text', text: lines.join('\n') }]
        if (value.image !== undefined) {
          const { attachmentId, ...rest } = value.image
          blocks.push({
            type: 'image',
            attachment: { attachmentId: brandString<AttachmentId>(attachmentId), ...rest },
          })
        }
        return blocks
      },
    },
    async execute(args, exec) {
      const cwd = await callCwd(deps, exec)
      const root = deps.workspaceRoot ?? cwd
      const width = resolvePreviewWidth(args.width)
      const source = await readSvgInput(args.svg_path, cwd, TOOL)
      try {
        assertSafeSvg(source.svg, DEFAULT_SVG_MAX_BYTES)
      } catch (error) {
        throw previewInputError(`SVG 预览被拒：${errorMessage(error)}`)
      }
      const dpi = resolvePreviewDpi(source.svg, width)
      const pngAbs = await resolvePreviewPngPath(args, source.absolutePath, cwd, root)
      const exportFigure = deps.exportFigure
      if (exportFigure === undefined) {
        throw new PatentToolError('setup_required', inkscapePreviewInstallMessage(), { tool: TOOL })
      }
      const parent = dirname(pngAbs)
      const tempPath = join(parent, `.${basename(pngAbs)}.${randomUUID()}.tmp.png`)
      let renamed = false
      let png: PreviewPng
      try {
        exec.signal.throwIfAborted()
        await mkdir(parent, { recursive: true })
        const outcome = await exportFigure({
          path: source.absolutePath,
          outcomePath: tempPath,
          format: 'png',
          dpi,
          signal: exec.signal,
        })
        if (!outcome.ok) {
          if (outcome.code === 'aborted') throw previewAborted()
          if (exec.signal.aborted) throw previewAborted()
          if (outcome.code === 'not_installed') {
            throw new PatentToolError('setup_required', inkscapePreviewInstallMessage(), { tool: TOOL })
          }
          throw new PatentToolError('tool_execution_failed', `预览导出失败：${outcome.error}`, { tool: TOOL })
        }
        exec.signal.throwIfAborted()
        png = await readPreviewPng(tempPath)
        await rename(tempPath, pngAbs)
        renamed = true
      } catch (error) {
        if (error instanceof PatentToolError) throw error
        if (exec.signal.aborted) throw previewAborted()
        throw new PatentToolError('tool_execution_failed', `预览导出失败：${errorMessage(error)}`, { tool: TOOL })
      } finally {
        if (!renamed) {
          try {
            await rm(tempPath, { force: true })
          } catch (_cleanupFailure) {
            // 清理失败只会在目标目录留下临时文件，不能顶掉已经分类的导出结果。
          }
        }
      }
      const attached = await attachPreviewImage(args, deps, exec, png, pngAbs)
      return {
        png_path: relative(cwd, pngAbs),
        source_svg: source.path,
        width_px: png.widthPx,
        height_px: png.heightPx,
        bytes: png.bytes,
        dpi,
        warnings: attached.warning === undefined ? [] : [attached.warning],
        ...(attached.image === undefined ? {} : { image: attached.image }),
      }
    },
  })
}
