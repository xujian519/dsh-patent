import { spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS, exportWithInkscape, findInkscape } from '../src/figure/inkscape-renderer.ts'
import type { ExportFigurePort, InkscapeExportSpec } from '../src/figure/inkscape-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import {
  createPreviewPatentFigureTool,
  resolvePreviewDpi,
  resolvePreviewWidth,
} from '../src/tool/preview-patent-figure.ts'
import type { PreviewPatentFigureDeps, PreviewPatentFigureOutput } from '../src/tool/preview-patent-figure.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

const signal = new AbortController().signal

const dirs: string[] = []
afterEach(async () => {
  await disposeTrackedContexts()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** 新建一个临时目录并在用例结束后删除。 */
function tempDir(prefix = 'dsh-preview-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** 最小 PNG 字节：签名 + IHDR（含宽高）+ IEND 收尾。 */
function makePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'latin1')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  const tail = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
  return Buffer.concat([header, Buffer.alloc(9), tail])
}

/** 一张带毫米画布的合法 SVG。 */
function svg(width = '66mm', height = '40mm'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 66 40"><line x1="1" y1="1" x2="20" y2="20" stroke="#000" stroke-width="0.35"/></svg>`
}

/** 记录调用并写出 PNG 的假导出端口。 */
function fakePort(width = 640, height = 480): { port: ExportFigurePort; calls: InkscapeExportSpec[] } {
  const calls: InkscapeExportSpec[] = []
  const port: ExportFigurePort = async (spec) => {
    calls.push(spec)
    writeFileSync(spec.outcomePath, makePng(width, height))
    return { ok: true }
  }
  return { port, calls }
}

type RouteFixture = {
  header?: { provider: string; model: string }
  options?: { provider?: string; model?: string }
}

/** 模型路由替身：requestHeader().config 优先、Agent.options 兜底。 */
function fakeAgent(route: RouteFixture): never {
  return {
    options: route.options ?? {},
    session: {
      requestHeader: () => route.header === undefined ? undefined : { config: route.header },
    },
  } as never
}

/** 直接调用工具 execute，返回 canonical 值。 */
async function runTool(
  deps: PreviewPatentFigureDeps,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal; agent?: unknown } = {},
): Promise<PreviewPatentFigureOutput> {
  const tool = createPreviewPatentFigureTool(deps)
  const exec = {
    signal: options.signal ?? signal,
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  } as never
  return await tool.execute(args, exec) as PreviewPatentFigureOutput
}

/** 经真实工具管线执行，返回渲染内容块与 canonical 值。 */
async function runFixture(
  deps: PreviewPatentFigureDeps,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal; agent?: unknown } = {},
): Promise<Awaited<ReturnType<typeof executeToolFixture>>> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createPreviewPatentFigureTool(deps))
  return executeToolFixture(ctx, {
    signal: options.signal ?? signal,
    callId: ToolCallId('preview-fixture'),
    name: 'preview_patent_figure',
    arguments: args,
    ...(options.agent === undefined ? {} : { agent: options.agent as never }),
  })
}

/** 取管线结果中的 canonical 值。 */
function fixtureValue(result: Awaited<ReturnType<typeof executeToolFixture>>): PreviewPatentFigureOutput {
  return (result as { value: PreviewPatentFigureOutput }).value
}

/** 取管线结果中的文本块。 */
function fixtureText(result: Awaited<ReturnType<typeof executeToolFixture>>): string {
  return result.content
    .map(block => block.type === 'text' ? block.text : '')
    .join('\n')
}

const attachmentRef: ImageAttachmentRef = {
  attachmentId: AttachmentId('sha256:normalized'),
  mediaType: 'image/jpeg',
  bytes: 999,
  width: 111,
  height: 222,
  name: 'normalized.jpg',
  originalDimensions: { width: 333, height: 444 },
}

const visionRoute: RouteFixture = { header: { provider: 'p', model: 'vision' } }

describe('resolvePreviewWidth', () => {
  it('defaults to 1200 and accepts the inclusive schema bounds', () => {
    expect(resolvePreviewWidth(undefined)).toBe(1200)
    expect(resolvePreviewWidth(200)).toBe(200)
    expect(resolvePreviewWidth(4000)).toBe(4000)
  })

  it('rejects non-integers and out-of-range values', () => {
    for (const value of [199, 4001, 200.5, Number.NaN]) {
      expect(() => resolvePreviewWidth(value)).toThrow(/200–4000/)
      try {
        resolvePreviewWidth(value)
      } catch (error) {
        expect((error as { code?: string }).code).toBe('invalid_tool_input')
      }
    }
  })
})

describe('resolvePreviewDpi', () => {
  it('converts the root width in mm to dpi, including px units', () => {
    expect(resolvePreviewDpi(svg('66mm', '40mm'), 1200)).toBeCloseTo((1200 * 25.4) / 66, 6)
    expect(resolvePreviewDpi(svg('96px', '48px'), 400)).toBeCloseTo(400, 6)
  })

  it('rejects SVGs without positive parsable width and height', () => {
    const cases = [
      '<svg xmlns="http://www.w3.org/2000/svg" height="40mm"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" width="66mm"></svg>',
      svg('-5mm', '40mm'),
      svg('66mm', '0mm'),
      '',
    ]
    for (const source of cases) {
      expect(() => resolvePreviewDpi(source, 1200)).toThrow(/已落版 SVG/)
    }
  })

  it('rejects derived raster dimensions beyond the preview height or pixel cap', () => {
    expect(resolvePreviewDpi(svg('40mm', '80mm'), 4000)).toBeCloseTo((4000 * 25.4) / 40, 6)
    expect(() => resolvePreviewDpi(svg('1mm', '42mm'), 200)).toThrow(/超过上限/)
    expect(() => resolvePreviewDpi(svg('40mm', '80.01mm'), 4000)).toThrow(/超过上限/)
    expect(() => resolvePreviewDpi(svg('1mm', '100000mm'), 4000)).toThrow(/超过上限/)
  })

  it('reads the real root element past comments, declarations and processing instructions', () => {
    const root = svg('66mm', '40mm')
    const doctype = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">'
    for (const prefix of [
      '<!-- <svg> example -->',
      '<!-- example: <svg width="1mm" height="1mm"/> -->',
      doctype,
    ]) {
      expect(resolvePreviewDpi(`${prefix}${root}`, 1200)).toBeCloseTo((1200 * 25.4) / 66, 6)
    }
  })

  it('keeps > inside quoted root attributes', () => {
    const double = '<svg xmlns="http://www.w3.org/2000/svg" data-note="a>b" width="66mm" height="40mm"></svg>'
    const single = "<svg xmlns=\"http://www.w3.org/2000/svg\" data-note='a>b' width='66mm' height='40mm'></svg>"
    expect(resolvePreviewDpi(double, 1200)).toBeCloseTo((1200 * 25.4) / 66, 6)
    expect(resolvePreviewDpi(single, 1200)).toBeCloseTo((1200 * 25.4) / 66, 6)
  })

  it('rejects documents whose first element is not an svg root', () => {
    expect(() => resolvePreviewDpi('<g><svg width="66mm" height="40mm"></svg></g>', 1200)).toThrow(/已落版 SVG/)
    expect(() => resolvePreviewDpi('<!-- <svg width="66mm" height="40mm"/> -->', 1200)).toThrow(/已落版 SVG/)
  })
})

describe('preview_patent_figure export', () => {
  it('exports by default to <stem>.preview.png, reads PNG stats, and keeps the source untouched', async () => {
    const dir = tempDir()
    const source = svg()
    const sourcePath = join(dir, 'fig1.svg')
    writeFileSync(sourcePath, source)
    const { port, calls } = fakePort(640, 480)
    const result = await runTool(
      { cwd: dir, exportFigure: port },
      { svg_path: 'fig1.svg' },
    )
    expect(result.png_path).toBe('fig1.preview.png')
    expect(result.source_svg).toBe('fig1.svg')
    expect(result.width_px).toBe(640)
    expect(result.height_px).toBe(480)
    expect(result.bytes).toBe(makePng(640, 480).length)
    expect(result.dpi).toBeCloseTo((1200 * 25.4) / 66, 6)
    expect(result.image).toBeUndefined()
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('未注入附件保存端口')
    expect(result.warnings[0]).toContain('analyze_patent_figure')
    expect(result.warnings[0]).toContain('有图像模态的模型')

    expect(calls).toHaveLength(1)
    const spec = calls[0]!
    expect(spec.path).toBe(sourcePath)
    expect(spec.format).toBe('png')
    expect(spec.dpi).toBeCloseTo(result.dpi, 6)
    expect(spec.signal).toBe(signal)
    expect(spec.outcomePath).not.toBe(join(dir, 'fig1.preview.png'))
    expect(existsSync(spec.outcomePath)).toBe(false)
    expect(readFileSync(join(dir, 'fig1.preview.png'))).toEqual(makePng(640, 480))
    expect(readFileSync(sourcePath, 'utf8')).toBe(source)
    expect(readdirSync(dir).sort()).toEqual(['fig1.preview.png', 'fig1.svg'])
  })

  it('derives the export dpi from the real root, not a commented example', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig1.svg'), `<!-- example: <svg width="1mm" height="1mm"/> -->${svg()}`)
    const { port, calls } = fakePort(640, 480)
    const result = await runTool({ cwd: dir, exportFigure: port }, { svg_path: 'fig1.svg' })
    expect(result.dpi).toBeCloseTo((1200 * 25.4) / 66, 6)
    expect(calls[0]?.dpi).toBeCloseTo((1200 * 25.4) / 66, 6)
  })

  it('creates nested parent directories, overwrites an existing target, and honours an explicit width', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    writeFileSync(join(dir, 'old.png'), 'old-preview')
    const { port, calls } = fakePort(320, 200)
    const result = await runTool(
      { cwd: dir, workspaceRoot: dir, exportFigure: port },
      { svg_path: 'fig.svg', png_path: 'nested/out/preview.png', width: 400 },
    )
    expect(result.png_path).toBe('nested/out/preview.png')
    expect(result.dpi).toBeCloseTo((400 * 25.4) / 66, 6)
    expect(readFileSync(join(dir, 'nested/out/preview.png'))).toEqual(makePng(320, 200))

    const overwrite = await runTool(
      { cwd: dir, workspaceRoot: dir, exportFigure: fakePort(100, 50).port },
      { svg_path: 'fig.svg', png_path: 'old.png' },
    )
    expect(overwrite.png_path).toBe('old.png')
    expect(overwrite.bytes).toBe(makePng(100, 50).length)
    expect(readFileSync(join(dir, 'old.png'))).toEqual(makePng(100, 50))
    expect(calls[0]?.dpi).toBeCloseTo(result.dpi, 6)
  })

  it('resolves relative png_path against cwd while confining it to workspaceRoot', async () => {
    const root = tempDir()
    const cwd = join(root, 'session')
    writeFileSync(join(root, 'fig.svg'), svg())
    mkdirSync(join(cwd), { recursive: true })
    const result = await runTool(
      { cwd, workspaceRoot: root, exportFigure: fakePort(10, 10).port },
      { svg_path: join(root, 'fig.svg'), png_path: '../out.png' },
    )
    expect(result.source_svg).toBe('../fig.svg')
    expect(result.png_path).toBe('../out.png')
    expect(existsSync(join(root, 'out.png'))).toBe(true)
  })

  it('rejects png_path outside the workspace, wrong extensions, and the source SVG itself', async () => {
    const root = tempDir()
    const outside = tempDir()
    writeFileSync(join(root, 'fig.svg'), svg())
    writeFileSync(join(root, 'source.png'), svg())
    const deps: PreviewPatentFigureDeps = { cwd: root, workspaceRoot: root, exportFigure: fakePort().port }
    await expect(runTool(deps, { svg_path: 'fig.svg', png_path: '../escape.png' }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(runTool(deps, { svg_path: 'fig.svg', png_path: join(outside, 'escape.png') }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(runTool(deps, { svg_path: 'fig.svg', png_path: 'out.svg' }))
      .rejects.toThrow(/\.png/)
    await expect(runTool(deps, { svg_path: 'fig.svg', png_path: 'out' }))
      .rejects.toThrow(/\.png/)
    await expect(runTool(deps, { svg_path: 'fig.svg', png_path: 'fig.svg' }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(runTool(deps, { svg_path: 'source.png', png_path: 'source.png' }))
      .rejects.toThrow(/不得与源 SVG 指向同一文件/)
    linkSync(join(root, 'source.png'), join(root, 'alias.png'))
    await expect(runTool(deps, { svg_path: 'source.png', png_path: 'alias.png' }))
      .rejects.toThrow(/不得与源 SVG 指向同一文件/)
  })

  it('requires an explicit in-workspace png_path when the source SVG is outside', async () => {
    const root = tempDir()
    const outside = tempDir()
    const outsideSvg = join(outside, 'fig.svg')
    writeFileSync(outsideSvg, svg())
    const deps: PreviewPatentFigureDeps = { cwd: root, workspaceRoot: root, exportFigure: fakePort(20, 10).port }
    const missingPngPath = await runTool(deps, { svg_path: outsideSvg }).catch((reason: unknown) => reason)
    expect(missingPngPath).toMatchObject({ code: 'invalid_tool_input' })
    expect((missingPngPath as Error).message).toContain('png_path')
    const result = await runTool(deps, { svg_path: outsideSvg, png_path: 'preview.png' })
    expect(result.png_path).toBe('preview.png')
    expect(existsSync(join(root, 'preview.png'))).toBe(true)
    expect(result.source_svg).toBe(relative(root, outsideSvg))
  })

  it('rejects unsafe SVGs before exporting', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'unsafe.svg'), '<!DOCTYPE svg [<!ENTITY x "y">]><svg><rect/></svg>')
    const { port, calls } = fakePort()
    const rejected = await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: port }, { svg_path: 'unsafe.svg' })
      .catch((reason: unknown) => reason)
    expect(rejected).toMatchObject({ code: 'invalid_tool_input' })
    expect((rejected as Error).message).toContain('SVG 预览被拒')
    expect(calls).toHaveLength(0)
  })

  it('reports a missing SVG file as file_not_found', async () => {
    const dir = tempDir()
    await expect(runTool({ cwd: dir, workspaceRoot: dir, exportFigure: fakePort().port }, { svg_path: 'missing.svg' }))
      .rejects.toMatchObject({ code: 'file_not_found' })
  })

  it('maps a missing export port to setup_required with preview-specific install guidance', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    let message = ''
    try {
      await runTool({ cwd: dir, workspaceRoot: dir }, { svg_path: 'fig.svg' })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('preview_patent_figure')
    expect(message).toContain('Inkscape')
    expect(message).not.toContain('figureTextToPath')
  })

  it('maps port not_installed to setup_required and passes render_failed through', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const notInstalled: ExportFigurePort = async () => ({
      ok: false,
      code: 'not_installed',
      error: '文字转路径需要 Inkscape，可把 Config.figureTextToPath 关掉',
    })
    let message = ''
    try {
      await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: notInstalled }, { svg_path: 'fig.svg' })
    } catch (error) {
      message = (error as Error).message
      expect((error as { code?: string }).code).toBe('setup_required')
    }
    expect(message).not.toContain('figureTextToPath')
    expect(message).toContain('preview_patent_figure')

    const failing: ExportFigurePort = async (spec) => {
      writeFileSync(spec.outcomePath, 'partial')
      return { ok: false, code: 'render_failed', error: 'inkscape crashed' }
    }
    const failed = await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: failing }, { svg_path: 'fig.svg' })
      .catch((reason: unknown) => reason)
    expect(failed).toMatchObject({ code: 'tool_execution_failed' })
    expect((failed as Error).message).toContain('inkscape crashed')
    expect(readdirSync(dir)).toEqual(['fig.svg'])
  })

  it('maps a throwing port to tool_execution_failed', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const throwing: ExportFigurePort = async () => {
      throw new Error('port exploded')
    }
    const exploded = await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: throwing }, { svg_path: 'fig.svg' })
      .catch((reason: unknown) => reason)
    expect(exploded).toMatchObject({ code: 'tool_execution_failed' })
    expect((exploded as Error).message).toContain('port exploded')
    expect(readdirSync(dir)).toEqual(['fig.svg'])
  })

  it('rejects malformed PNG bytes returned by the export port and cleans up', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const badPayloads = [
      Buffer.from('short'),
      Buffer.concat([Buffer.alloc(24), Buffer.from('x')]),
      (() => {
        const buffer = makePng(10, 10)
        buffer.write('XXXX', 12, 'latin1')
        return buffer
      })(),
    ]
    for (const payload of badPayloads) {
      const port: ExportFigurePort = async (spec) => {
        writeFileSync(spec.outcomePath, payload)
        return { ok: true }
      }
      const malformed = await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: port }, { svg_path: 'fig.svg' })
        .catch((reason: unknown) => reason)
      expect(malformed).toMatchObject({ code: 'tool_execution_failed' })
      expect((malformed as Error).message).toContain('PNG')
      expect(readdirSync(dir)).toEqual(['fig.svg'])
    }
  })

  it('rejects an exported PNG above the preview byte cap and cleans up', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const oversized: ExportFigurePort = async (spec) => {
      writeFileSync(spec.outcomePath, makePng(10, 10))
      truncateSync(spec.outcomePath, 32 * 1024 * 1024 + 1)
      return { ok: true }
    }
    const failed = await runTool({ cwd: dir, workspaceRoot: dir, exportFigure: oversized }, { svg_path: 'fig.svg' })
      .catch((reason: unknown) => reason)
    expect(failed).toMatchObject({ code: 'tool_execution_failed' })
    expect((failed as Error).message).toContain('大小上限')
    expect(readdirSync(dir)).toEqual(['fig.svg'])
  })
})

describe('preview_patent_figure cancellation and cleanup', () => {
  it('maps a port aborted result and an aborted signal with render_failed to tool_aborted', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const abortedPort: ExportFigurePort = async (spec) => {
      writeFileSync(spec.outcomePath, 'partial')
      return { ok: false, code: 'aborted', error: 'cancelled' }
    }
    await expect(runTool({ cwd: dir, workspaceRoot: dir, exportFigure: abortedPort }, { svg_path: 'fig.svg' }))
      .rejects.toMatchObject({ code: 'tool_aborted' })
    expect(readdirSync(dir)).toEqual(['fig.svg'])

    const controller = new AbortController()
    const failing: ExportFigurePort = async (spec) => {
      writeFileSync(spec.outcomePath, 'partial')
      controller.abort()
      return { ok: false, code: 'render_failed', error: 'inkscape crashed' }
    }
    await expect(runTool(
      { cwd: dir, workspaceRoot: dir, exportFigure: failing },
      { svg_path: 'fig.svg' },
      { signal: controller.signal },
    )).rejects.toMatchObject({ code: 'tool_aborted' })
    expect(readdirSync(dir)).toEqual(['fig.svg'])
  })

  it('does not overwrite or create the target when cancelled after export before rename, and cleans the temp file', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    writeFileSync(join(dir, 'fig.preview.png'), 'existing-preview')
    const controller = new AbortController()
    const calls: InkscapeExportSpec[] = []
    const port: ExportFigurePort = async (spec) => {
      calls.push(spec)
      expect(spec.signal).toBe(controller.signal)
      writeFileSync(spec.outcomePath, makePng(123, 45))
      controller.abort()
      return { ok: true }
    }
    await expect(runTool(
      { cwd: dir, workspaceRoot: dir, exportFigure: port },
      { svg_path: 'fig.svg' },
      { signal: controller.signal },
    )).rejects.toMatchObject({ code: 'tool_aborted' })
    expect(calls).toHaveLength(1)
    expect(existsSync(calls[0]!.outcomePath)).toBe(false)
    expect(readFileSync(join(dir, 'fig.preview.png'), 'utf8')).toBe('existing-preview')
    expect(readdirSync(dir).sort()).toEqual(['fig.preview.png', 'fig.svg'])
  })

  it('rejects a pre-aborted signal without invoking the export port', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const controller = new AbortController()
    controller.abort()
    const { port, calls } = fakePort()
    await expect(runTool(
      { cwd: dir, workspaceRoot: dir, exportFigure: port },
      { svg_path: 'fig.svg' },
      { signal: controller.signal },
    )).rejects.toMatchObject({ code: 'tool_aborted' })
    expect(calls).toHaveLength(0)
    expect(readdirSync(dir)).toEqual(['fig.svg'])
  })
})

describe('preview_patent_figure image attachment', () => {
  it('attaches the normalized saved ref and renders an image block for an image-capable model', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const bytes = makePng(500, 300)
    const saved: unknown[] = []
    const resolvedRoutes: Array<[string, string]> = []
    const deps: PreviewPatentFigureDeps = {
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(500, 300).port,
      saveImage: async (input) => {
        saved.push(input)
        return attachmentRef
      },
      resolveImageInputModalities: async (provider, model) => {
        resolvedRoutes.push([provider, model])
        return ['text', 'image']
      },
    }
    const result = await runFixture(deps, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(result.isError).toBe(false)
    expect(resolvedRoutes).toEqual([['p', 'vision']])
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ mediaType: 'image/png', name: 'fig.preview.png' })
    expect((saved[0] as { data: Buffer }).data).toEqual(bytes)

    const value = fixtureValue(result)
    expect(value.image).toEqual(attachmentRef)
    expect(value.width_px).toBe(500)
    expect(value.height_px).toBe(300)
    expect(value.bytes).toBe(bytes.length)
    expect(value.warnings).toEqual([])

    const imageBlocks = result.content.filter(block => block.type === 'image')
    expect(imageBlocks).toHaveLength(1)
    expect(imageBlocks[0]?.attachment).toEqual(attachmentRef)
    expect(fixtureText(result)).toContain('fig.preview.png')
    expect(fixtureText(result)).toContain('500×300 px')
  })

  it('falls back to Agent.options when the request header has no config', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const resolvedRoutes: Array<[string, string]> = []
    const result = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage: async () => attachmentRef,
      resolveImageInputModalities: async (provider, model) => {
        resolvedRoutes.push([provider, model])
        return ['image']
      },
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent({ options: { provider: 'opt-p', model: 'opt-m' } }) })
    expect(resolvedRoutes).toEqual([['opt-p', 'opt-m']])
    expect(result.image).toEqual(attachmentRef)
    expect(result.warnings).toEqual([])
  })

  it('skips saving when include_image is false', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    let saved = 0
    const deps: PreviewPatentFigureDeps = {
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage: async () => {
        saved += 1
        return attachmentRef
      },
      resolveImageInputModalities: async () => ['image'],
    }
    const result = await runFixture(
      deps,
      { svg_path: 'fig.svg', include_image: false },
      { agent: fakeAgent(visionRoute) },
    )
    expect(result.isError).toBe(false)
    expect(saved).toBe(0)
    expect(fixtureValue(result).image).toBeUndefined()
    expect(fixtureValue(result).warnings).toEqual([])
    expect(fixtureText(result)).toContain('include_image=false')
  })

  it('degrades to warnings when the model is text-only, has no route, or modality lookup fails', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    let saved = 0
    const saveImage = async (): Promise<ImageAttachmentRef> => {
      saved += 1
      return attachmentRef
    }
    const textOnly = await runFixture({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage,
      resolveImageInputModalities: async () => ['text'],
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(textOnly.isError).toBe(false)
    expect(saved).toBe(0)
    const textWarning = fixtureValue(textOnly).warnings[0] ?? ''
    expect(textWarning).toContain('未声明 image 输入模态')
    expect(textWarning).toContain('analyze_patent_figure')
    expect(textWarning).toContain('有图像模态的模型')
    expect(fixtureText(textOnly)).toContain('analyze_patent_figure')
    expect(fixtureText(textOnly)).toContain('未附带图片内容块')
    expect(existsSync(join(dir, 'fig.preview.png'))).toBe(true)

    const noAgent = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage,
      resolveImageInputModalities: async () => ['image'],
    }, { svg_path: 'fig.svg' })
    expect(noAgent.image).toBeUndefined()
    expect(noAgent.warnings[0]).toContain('没有可解析的模型路由')

    for (const options of [{}, { provider: 'p' }, { provider: 'p', model: '' }, { model: 'm' }, { provider: '', model: 'm' }]) {
      const noRoute = await runTool({
        cwd: dir,
        workspaceRoot: dir,
        exportFigure: fakePort(80, 40).port,
        saveImage,
        resolveImageInputModalities: async () => ['image'],
      }, { svg_path: 'fig.svg' }, { agent: fakeAgent({ options }) })
      expect(noRoute.warnings[0]).toContain('没有可解析的模型路由')
    }

    const noResolver = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage,
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(noResolver.warnings[0]).toContain('未提供模型输入模态查询')

    const lookupFails = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage,
      resolveImageInputModalities: async () => {
        throw new Error('catalog down')
      },
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(lookupFails.warnings[0]).toContain('查询当前模型输入模态失败')
    expect(lookupFails.warnings[0]).toContain('catalog down')
    expect(saved).toBe(0)
  })

  it('keeps the PNG and degrades when saveImage is missing or throws', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const missing = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      resolveImageInputModalities: async () => ['image'],
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(missing.image).toBeUndefined()
    expect(missing.warnings[0]).toContain('未注入附件保存端口')
    expect(existsSync(join(dir, 'fig.preview.png'))).toBe(true)

    const throwing = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage: async () => {
        throw new Error('disk full')
      },
      resolveImageInputModalities: async () => ['image'],
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(throwing.image).toBeUndefined()
    expect(throwing.warnings[0]).toContain('附件保存失败或附件服务不可用')
    expect(throwing.warnings[0]).toContain('disk full')
    expect(existsSync(join(dir, 'fig.preview.png'))).toBe(true)
  })

  it('keeps the PNG when a throw is a non-Error value', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const result = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: fakePort(80, 40).port,
      saveImage: async () => {
        throw 'store exploded'
      },
      resolveImageInputModalities: async () => ['image'],
    }, { svg_path: 'fig.svg' }, { agent: fakeAgent(visionRoute) })
    expect(result.warnings[0]).toContain('store exploded')
    expect(existsSync(join(dir, 'fig.preview.png'))).toBe(true)
  })
})

describe('preview_patent_figure schema and registration', () => {
  it('rejects non-integer and out-of-range widths through the tool schema', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'fig.svg'), svg())
    const tool = createPreviewPatentFigureTool({ cwd: dir, workspaceRoot: dir, exportFigure: fakePort().port })
    for (const width of [199, 4001, 1200.5]) {
      await expect(tool.execute({ svg_path: 'fig.svg', width }, { signal } as never))
        .rejects.toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    }
  })

  it('registers through ctx.tools and unregisters when its fiber disposes', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const fiber = await ctx.plugin({
      name: 'preview-tool-test',
      inject: ['tools'],
      apply: (child) => {
        child.tools.register(createPreviewPatentFigureTool({ cwd: tempDir() }))
      },
    })
    expect(ctx.tools.getAll().map(schema => schema.name)).toContain('preview_patent_figure')
    await fiber.dispose()
    expect(ctx.tools.getAll().map(schema => schema.name)).not.toContain('preview_patent_figure')
  })

  it('exposes a tool definition named preview_patent_figure with schema defaults documented', () => {
    const tool = createPreviewPatentFigureTool()
    expect(tool.name).toBe('preview_patent_figure')
    expect(tool.description).toContain('verify_patent_figure')
  })
})

const hasInkscape = findInkscape() !== undefined
const REAL_FIXTURE = join(import.meta.dirname, 'fixtures', 'figure-baseline', 'recorded', 'structure-complete', 'fig1_iso.svg')

/** 将 node:child_process.spawn 适配为注入用的 spawner（仅收集 stdout/stderr 与退出码）。 */
function realSubprocess(): SubprocessSpawner {
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0] as string, spec.argv.slice(1), { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdoutBuf = ''
      let stderrBuf = ''
      child.stdout.on('data', (chunk: Buffer) => { stdoutBuf += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString() })
      const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.on('close', (code, signal) => { resolve({ exitCode: code, signal }) })
      })
      spec.signal?.addEventListener('abort', () => { child.kill('SIGTERM') }, { once: true })
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: stdoutBuf, nextOffset: stdoutBuf.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderrBuf, nextOffset: stderrBuf.length, lossy: false }) },
        },
        done,
        terminate: () => { child.kill('SIGTERM') },
        waitForExit: () => Promise.resolve(true),
      }
    },
  }
}

describe.skipIf(!hasInkscape)('preview_patent_figure real Inkscape export', () => {
  it('rasterizes a structure line-art SVG at the requested width without cropping the page', async () => {
    const dir = tempDir('dsh-preview-real-')
    const fixtureSvg = readFileSync(REAL_FIXTURE, 'utf8')
    writeFileSync(join(dir, 'fig1.svg'), fixtureSvg)
    const result = await runTool({
      cwd: dir,
      workspaceRoot: dir,
      exportFigure: spec => exportWithInkscape(realSubprocess(), spec, { renderTimeoutMs: DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS }),
    }, { svg_path: 'fig1.svg', width: 600 })
    expect(result.png_path).toBe('fig1.preview.png')
    const png = readFileSync(join(dir, 'fig1.preview.png'))
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(result.width_px).toBe(png.readUInt32BE(16))
    expect(result.height_px).toBe(png.readUInt32BE(20))
    expect(Math.abs(result.width_px - 600)).toBeLessThanOrEqual(1)
    const widthMm = 69.122
    const heightMm = 63.253
    expect(Math.abs(result.height_px - (600 * heightMm) / widthMm)).toBeLessThanOrEqual(1)
    expect(result.bytes).toBe(png.length)
    expect(result.dpi).toBeCloseTo((600 * 25.4) / widthMm, 6)
    expect(readFileSync(join(dir, 'fig1.svg'), 'utf8')).toBe(fixtureSvg)
  })
})
