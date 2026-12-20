import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { describe, expect, it, afterEach } from 'vitest'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { StructureRenderOutcome, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import { STRUCTURE_MANIFEST_FILENAME } from '../src/figure/freecad-structure-script.ts'
import { createGenerateStructureFigureTool, STRUCTURE_FIGURE_MODEL_USED } from '../src/tool/generate-structure-figure.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { RENDER_REUSE_VERSION, STRUCTURE_REUSE_WARNING, renderKeyPath, renderReuseKey } from '../src/figure/render-reuse.ts'
import { structureAssembly } from '../src/tool/structure-render.ts'
import type { GenerateStructureFigureInput } from '../src/tool/generate-structure-figure.ts'
import type { FigureIndexEntry } from '../src/figure/index-store.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/**
 * generate_structure_figure 工具规格：mock 渲染器（不依赖 FreeCAD），验证门禁、
 * 单模型/批量目录、件号 wording 告警、产物安全校验与索引持久化。
 */

const signal = new AbortController().signal
const exec = { signal } as never

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  for (const t of tools) ctx.tools.register(t)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-structool-'))
}

/** 写一个占位模型文件（内容由 mock 渲染器忽略）。 */
function writeModel(dir: string, name: string): string {
  const path = join(dir, name)
  writeFileSync(path, 'ISO-10303-21;\nplaceholder\nEND-ISO-10303-21;')
  return path
}

type RenderOpts = {
  unsafe?: boolean
  emptyViews?: boolean
  svg?: string
  omitParts?: boolean
  /** 逐零件几何事实的覆盖值：喂出 manifest 读回的每条 fail-loud 分支。 */
  partsOverride?: unknown
  /** 视图级 warnings 的覆盖值：脚本的标号降级说明，或畸形类型。 */
  viewWarnings?: unknown
  /** 锚点逐视图可见性的覆盖值：合法的三态，或读回时应拒绝的非法值。 */
  anchorVisibility?: unknown
  /** 视图级圆柱识别数据；undefined 时 manifest 不带 cylinders 字段（模拟旧录制产物）。 */
  cylinders?: unknown
  /** 顶层模型预检说明；undefined 时 manifest 不带该字段（有效模型/旧录制产物）。 */
  modelWarnings?: unknown
}

type MockRenderer = { render: (spec: StructureRenderSpec) => Promise<StructureRenderOutcome>; calls: StructureRenderSpec[] }

/** mock 渲染器：在 outputDir 写出各视图 SVG 与 manifest.json，返回 manifest 路径。 */
function okRenderer(opts: RenderOpts = {}): MockRenderer {
  const calls: StructureRenderSpec[] = []
  return {
    calls,
    render: (spec) => {
      calls.push(spec)
      mkdirSync(spec.outputDir, { recursive: true })
      const svg = opts.svg ?? (opts.unsafe
        ? '<!ENTITY x SYSTEM "file:///etc/passwd"><svg xmlns="http://www.w3.org/2000/svg"></svg>'
        : '<svg xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>')
      // 脚本按模型列表逐零件量出投影占位；mock 与之一致（每个零件一个单位方框）。
      const parts = opts.omitParts === true
        ? undefined
        : opts.partsOverride === undefined
          ? spec.modelPaths.map((_, index) => ({
            index,
            bbox3d: [0, 0, 0, 10, 10, 10],
            volume: 1000,
            bounds: [0, 0, 10, 10],
          }))
          : opts.partsOverride
      const views = spec.views.map((name, order) => {
        const path = join(spec.outputDir, `fig${spec.figureNumber}_${name}.svg`)
        writeFileSync(path, svg)
        return {
          name,
          kind: 'view' as const,
          order,
          path,
          bbox: [0, 0, 10, 10],
          anchors: spec.callouts.map(c => ({
            numeral: c.numeral,
            label: c.label ?? '',
            model: c.model ?? null,
            modelPath: c.model === undefined ? null : (spec.modelPaths[c.model] ?? null),
            point3d: c.point3d === undefined ? [] : [...c.point3d],
            point2d: [0, 0],
            ...(opts.anchorVisibility === undefined ? {} : { visibility: opts.anchorVisibility }),
          })),
          // undefined 在 JSON.stringify 时被丢弃，正好模拟没有该字段的旧版 manifest。
          parts,
          ...(opts.cylinders === undefined ? {} : { cylinders: opts.cylinders }),
          warnings: opts.viewWarnings,
        }
      })
      // 放大视图：脚本产出的一等视图条目（kind='detail' + 窗口元数据）。
      const details = (spec.details ?? []).map((detail, index) => {
        const name = `detail${index + 1}`
        const path = join(spec.outputDir, `fig${spec.figureNumber}_${name}.svg`)
        writeFileSync(path, svg)
        return {
          name,
          kind: 'detail' as const,
          order: views.length + index,
          path,
          bbox: [0, 0, 10, 10],
          anchors: [],
          parts: [],
          base: detail.base,
          center3d: [...detail.center],
          radiusMm: detail.radiusMm,
          scale: detail.scale,
          reference: detail.reference,
        }
      })
      const manifest = {
        figureNumber: spec.figureNumber,
        modelPaths: spec.modelPaths,
        scale: spec.scale,
        showHidden: spec.showHidden,
        generator: 'freecad-structure',
        ...(opts.modelWarnings === undefined ? {} : { modelWarnings: opts.modelWarnings }),
        views: opts.emptyViews ? [] : [...views, ...details],
      }
      const manifestPath = join(spec.outputDir, STRUCTURE_MANIFEST_FILENAME)
      writeFileSync(manifestPath, JSON.stringify(manifest))
      return Promise.resolve({ ok: true, manifestPath })
    },
  }
}

const twoCallouts = [
  { numeral: '100', point3d: [0, 0, 24] as [number, number, number], label: '立柱' },
  { numeral: '102', point3d: [20, -12, 8] as [number, number, number], label: '底板' },
]

describe('generate_structure_figure gate', () => {
  it('默认关闭时 fail-loud 为 setup_required（不静默降级）', async () => {
    const dir = tempDir()
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: writeModel(dir, 'a.step') }, exec)).rejects.toMatchObject({ code: 'setup_required' })
      // enabled:false 同样门禁
      const off = createGenerateStructureFigureTool({ render, enabled: false, outputDir: dir, cwd: dir })
      await expect(off.execute({ model_path: join(dir, 'a.step') }, exec)).rejects.toMatchObject({ code: 'setup_required' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('结构线稿描边取解析体例的 outline', async () => {
    const dir = tempDir()
    try {
      const renderer = okRenderer()
      const style = resolveDrawingStyle({
        office: 'cnipa',
        typeId: 'mechanical.structure',
        officeLayer: {
          file: 'test-office.yml',
          value: {
            id: 'test-office',
            version: 1,
            basis: 'test',
            office: 'cnipa',
            types: { 'mechanical.structure': { lineWidthsMm: { outline: 0.6 } } },
          },
        },
      })
      const tool = createGenerateStructureFigureTool({
        render: renderer.render,
        enabled: true,
        outputDir: dir,
        cwd: dir,
        resolveStyle: async () => style,
      })
      await tool.execute({ model_path: writeModel(dir, 'a.step'), persist_index: false }, exec)
      expect(renderer.calls[0]?.strokeWidth).toBe(0.6)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('装配体（model_paths）按 mechanical.assembly 取体例', async () => {
    const dir = tempDir()
    try {
      const renderer = okRenderer()
      const requested: string[] = []
      const tool = createGenerateStructureFigureTool({
        render: renderer.render,
        enabled: true,
        outputDir: dir,
        cwd: dir,
        resolveStyle: async (args) => {
          requested.push(args.typeId)
          return resolveDrawingStyle({ office: 'cnipa', typeId: args.typeId })
        },
      })
      await tool.execute({
        model_paths: [writeModel(dir, 'a.step'), writeModel(dir, 'b.step')],
        persist_index: false,
      }, exec)
      expect(requested).toEqual(['mechanical.assembly'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('开启后 jpg 在读盘前拒绝且不投影；关闭时仍先报 setup_required', async () => {
    const dir = tempDir()
    try {
      let calls = 0
      const { render } = okRenderer()
      const counting = (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
        calls += 1
        return render(spec)
      }
      const tool = createGenerateStructureFigureTool({ render: counting, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: 'photo.jpg' }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(tool.execute({ model_path: 'photo.jpg' }, exec)).rejects.toThrow(/analyze_patent_figure/)
      expect(calls).toBe(0)
      const off = createGenerateStructureFigureTool({ render: counting, outputDir: dir, cwd: dir })
      await expect(off.execute({ model_path: 'photo.jpg' }, exec)).rejects.toMatchObject({ code: 'setup_required' })
      expect(calls).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('记录每个视图完成复核的落版 SVG 哈希', async () => {
    const dir = tempDir()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200pt" height="150pt" viewBox="0 0 200 150"><line x1="0" y1="0" x2="10" y2="0" stroke="#000" fill="none"/></svg>'
    const { render } = okRenderer({ svg })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const value = await tool.execute({
        model_path: writeModel(dir, 'a.step'),
        views: ['iso', 'front'],
        target_office: 'none',
        persist_index: false,
      }, exec) as { paths: string[]; checkedSvgs?: { path: string; checkedSvgSha256: string }[] }
      expect(value.checkedSvgs).toHaveLength(value.paths.length)
      value.checkedSvgs?.forEach((record, index) => {
        expect(record.path).toBe(resolve(dir, value.paths[index] ?? ''))
        expect(record.checkedSvgSha256).toBe(sha256Hex(svg))
        expect(sha256Hex(readFileSync(record.path, 'utf8'))).toBe(record.checkedSvgSha256)
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('export_dxf 为每个视图写 DXF，返回的主路径仍是 SVG', async () => {
    const dir = tempDir()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200pt" height="150pt" viewBox="0 0 200 150"><line x1="0" y1="0" x2="10" y2="0" stroke="#000" fill="none"/></svg>'
    const { render } = okRenderer({ svg })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const value = await tool.execute({
        model_path: writeModel(dir, 'a.step'),
        views: ['iso'],
        export_dxf: true,
        persist_index: false,
      }, exec) as { paths: string[]; dxfPaths?: string[] }
      expect(value.paths[0]).toMatch(/\.svg$/)
      expect(value.dxfPaths).toHaveLength(1)
      const dxf = value.dxfPaths?.[0] ?? ''
      expect(existsSync(dxf)).toBe(true)
      expect(readFileSync(dxf, 'utf8')).toContain('LINE')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 落版', () => {
  it('多视图落版逐视图返回，不只剩最后一个', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir, targetOffice: 'cnipa' })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso', 'front'],
      }, 's-multi') as { isError: boolean; value: { layouts?: { path: string; office: string }[] } }
      expect(result.isError).toBe(false)
      expect(result.value.layouts?.map(item => item.path)).toEqual([
        join('figs', 'fig1', 'fig1_iso.svg'),
        join('figs', 'fig1', 'fig1_front.svg'),
      ])
      expect(result.value.layouts?.every(item => item.office === 'cnipa')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未传 target_office 时按部署默认 cnipa 落版，单幅也写图号', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir, targetOffice: 'cnipa' })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
      }, 's-default') as { isError: boolean; value: { layouts?: { office: string; caption?: string; sheetNumber: string; charHeightMm?: number }[] } }
      expect(result.isError).toBe(false)
      expect(result.value.layouts?.[0]?.office).toBe('cnipa')
      expect(result.value.layouts?.[0]?.caption).toBe('图1')
      expect(result.value.layouts?.[0]?.sheetNumber).toBe('')
      // 件号字号（6）进入落版核算：结构线稿同样给出字高指标。
      expect(result.value.layouts?.[0]?.charHeightMm).toBeGreaterThan(0)
      expect(readFileSync(join(outDir, 'fig1', 'fig1_iso.svg'), 'utf8')).toContain('>图1</text>')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('生成结构线稿：target_office none 退出默认落版', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir, targetOffice: 'cnipa' })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        target_office: 'none',
      }, 's-none') as { isError: boolean; value: { layouts?: unknown } }
      expect(result.isError).toBe(false)
      expect(result.value.layouts).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('给定 target_office 时把每个视图 SVG 落版为 A4 附图页并返回尺寸', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    // 带物理尺寸与 viewBox 的片段，供落版解析（相当于 freecad 脚本产出的视图 SVG）。
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        figure_number: 3,
        figure_count: 3,
        target_office: 'cnipa',
        sheet_index: 1,
        sheet_total: 2,
      }, 's-layout') as { isError: boolean; value: { layouts?: { office: string; sheetNumber: string; pageScale: number }[]; warnings: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.layouts?.[0]?.office).toBe('cnipa')
      expect(result.value.layouts?.[0]?.sheetNumber).toBe('')
      expect(result.value.warnings.join('\n')).toContain('页码已由文档层承载')
      expect(result.value.layouts?.[0]?.pageScale).toBeGreaterThan(0)
      const written = readFileSync(join(outDir, 'fig3', 'fig3_iso.svg'), 'utf8')
      expect(written).toContain('width="210mm" height="297mm"')
      expect(written).not.toContain('sheet-number')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rotate_deg=270 时视图绕绘图区中心逆时针立起，宽高互换', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir, targetOffice: 'cnipa' })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        rotate_deg: 270,
      }, 's-rotate') as { isError: boolean; value: { layouts?: { placedWidthMm: number; placedHeightMm: number }[]; warnings: string[] } }
      expect(result.isError).toBe(false)
      const layout = result.value.layouts?.[0]
      expect(layout?.placedWidthMm).toBeLessThan(layout?.placedHeightMm ?? 0)
      expect(result.value.warnings.join('\n')).not.toContain('倒置')
      expect(readFileSync(join(outDir, 'fig1', 'fig1_iso.svg'), 'utf8')).toContain('rotate(270)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rotate_deg=90 时给出「图顶朝右、改用 270」的落版警告', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const { render } = okRenderer({ svg: '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>' })
    try {
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir, targetOffice: 'cnipa' })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        rotate_deg: 90,
      }, 's-rotate-warn') as { isError: boolean; value: { warnings: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.warnings.join('\n')).toContain('图顶朝右')
      expect(result.value.warnings.join('\n')).toContain('落版：')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('配置缩印线宽下限时，细线视图在落版前量测并警告', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const thin = '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10" stroke-width="0.1"/></g></svg>'
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: thin }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        minStrokeWidthMm: 0.2,
      })
      const value = await tool.execute({ model_path: model, views: ['iso'], target_office: 'cnipa' }, exec) as { warnings: string[] }
      expect(value.warnings.join('\n')).toContain('最细线条')
      expect(value.warnings.join('\n')).toContain('2/3')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('配置落版字高下限时，小字视图在落版后警告', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const small = '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10" stroke-width="0.5"/></g><text x="20" y="20" font-size="1">A</text></svg>'
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: small }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        minCharHeightMm: 3,
      })
      const value = await tool.execute({ model_path: model, views: ['iso'], target_office: 'cnipa' }, exec) as { warnings: string[] }
      expect(value.warnings.join('\n')).toContain('低于部署设定的 3 毫米')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('同一视图的下限低于实测字高时不报警告', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const small = '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10" stroke-width="0.5"/></g><text x="20" y="20" font-size="1">A</text></svg>'
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: small }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        minCharHeightMm: 0.01,
      })
      const value = await tool.execute({ model_path: model, views: ['iso'], target_office: 'cnipa' }, exec) as { warnings: string[] }
      expect(value.warnings.join('\n')).not.toContain('字高')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('无编号法域的自定义图号报 invalid_tool_input，空图号视为未给', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    try {
      const sized = '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10" stroke-width="0.5"/></g></svg>'
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: sized }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
      })
      await expect(tool.execute({
        model_path: model,
        views: ['iso'],
        target_office: 'uspto',
        caption: 'FIG. 1',
      }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      const value = await tool.execute({
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        caption: '',
      }, exec) as { layouts?: { caption?: string }[] }
      expect(value.layouts?.[0]?.caption).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('合法自定义图号写入落版页，粗线不触发线宽警告', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const thick = '<svg width="200pt" height="150pt" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10" stroke-width="0.5"/></g></svg>'
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: thick }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        minStrokeWidthMm: 0.2,
      })
      const value = await tool.execute({ model_path: model, views: ['iso'], target_office: 'cnipa', caption: '图1' }, exec) as { warnings: string[] }
      expect(value.warnings.join('\n')).not.toContain('最细线条')
      expect(readFileSync(join(outDir, 'fig1', 'fig1_iso.svg'), 'utf8')).toContain('>图1</text>')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('自定义图号不符合法域写法时报 invalid_tool_input', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    try {
      const tool = createGenerateStructureFigureTool({ render: okRenderer().render, enabled: true, outputDir: outDir, cwd: dir })
      await expect(tool.execute({
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        caption: '图9',
      }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 文字转路径', () => {
  it('注入端口时逐视图转换：路径是视图文件的绝对路径，顺序与输出一致', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const outlined: string[] = []
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer().render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        outlineText: (spec) => {
          outlined.push(spec.path)
          return Promise.resolve({ ok: true })
        },
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso', 'front'] }, 's-outline') as {
        isError: boolean
        value: { paths: string[] }
      }
      expect(result.isError).toBe(false)
      expect(outlined.every(path => isAbsolute(path))).toBe(true)
      expect(outlined.map(path => relative(dir, path))).toEqual(result.value.paths)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('转换失败按失败码映射：not_installed → setup_required，其余 → tool_execution_failed', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    try {
      const missing = createGenerateStructureFigureTool({
        render: okRenderer().render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        outlineText: () => Promise.resolve({ ok: false, code: 'not_installed', error: '未找到 Inkscape。' }),
      })
      await expect(missing.execute({ model_path: model, views: ['iso'] }, exec))
        .rejects.toMatchObject({ code: 'setup_required' })
      const failed = createGenerateStructureFigureTool({
        render: okRenderer().render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        outlineText: () => Promise.resolve({ ok: false, code: 'render_failed', error: 'Inkscape 文字转路径失败' }),
      })
      await expect(failed.execute({ model_path: model, views: ['iso'] }, exec))
        .rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure success', () => {
  it('单模型：路径/标号表/组件/附图说明/索引闭环', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, '_matter-log.md'), '')
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const upserted: FigureIndexEntry[] = []
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({
        render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        upsertIndex: async entry => void upserted.push(entry),
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso', 'front'],
        callouts: twoCallouts,
        figure_number: 1,
        invention_name: '一种支架',
        persist_index: true,
      }, 's1') as { isError: boolean; value: { paths: string[]; figures: unknown[]; figureDescription: string; numeralMap: { numeral: string; label: string; figure: number }[]; components: { refNumber: string; name: string; kind: string }[]; warnings: string[]; indexed: boolean } }
      expect(result.isError).toBe(false)
      const value = result.value
      expect(value.paths).toEqual(['figs/fig1/fig1_iso.svg', 'figs/fig1/fig1_front.svg'])
      expect(value.figures).toHaveLength(1)
      expect(value.figureDescription).toBe('图1是一种支架的结构示意图；图中：100-立柱，102-底板。')
      expect(value.numeralMap).toEqual([
        { componentId: '100', label: '立柱', numeral: '100', figure: 1 },
        { componentId: '102', label: '底板', numeral: '102', figure: 1 },
      ])
      expect(value.components[0]).toEqual({ refNumber: '100', name: '立柱', description: '立柱', kind: 'mechanical' })
      expect(value.indexed).toBe(true)
      // 生成方式告警
      expect(value.warnings.some(w => w.includes('FreeCAD TechDraw'))).toBe(true)
      // 渲染 spec 传递
      expect(calls[0]?.views).toEqual(['iso', 'front'])
      expect(calls[0]?.figureNumber).toBe(1)
      expect(calls[0]?.outputDir).toBe(join(outDir, 'fig1'))
      // 索引条目
      expect(upserted).toHaveLength(1)
      expect(upserted[0]?.caseDir).toBe(dir)
      expect(upserted[0]?.analysis.figureType).toBe('structure')
      expect(upserted[0]?.analysis.modelUsed).toBe(STRUCTURE_FIGURE_MODEL_USED)
      expect(upserted[0]?.analysis.confidence).toBe(1)
      expect(upserted[0]?.analysis.usable).toBe(true)
      expect(upserted[0]?.imagePath).toBe('figs/fig1/fig1_iso.svg')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('省略 point3d：单模型可省 model，锚点交给脚本自动选', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        // 不给坐标、也不给归属：单模型的唯一零件就是默认归属，锚点由脚本在顶点里选。
        callouts: [{ numeral: '1', label: '底板' }],
      }, 'a1') as { isError: boolean }
      expect(result.isError).toBe(false)
      expect(calls[0]?.callouts).toHaveLength(1)
      expect(calls[0]?.callouts[0]?.point3d).toBeUndefined()
      expect(calls[0]?.callouts[0]?.label).toBe('底板')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('批量目录：每个模型一图，图号自 base 递增', async () => {
    const dir = tempDir()
    const modelDir = join(dir, 'models')
    mkdirSync(modelDir, { recursive: true })
    writeModel(modelDir, 'a.step')
    writeModel(modelDir, 'b.step')
    writeFileSync(join(modelDir, 'notes.txt'), 'ignored')
    const outDir = join(dir, 'figs')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: modelDir,
        views: ['iso'],
        figure_number: 3,
      }, 's2') as { isError: boolean; value: { paths: string[]; figures: { figureNumber: number }[]; figureDescription: string; assembly?: unknown } }
      expect(result.isError).toBe(false)
      // 摘要只描述一张图，多图时给出会让调用方以为它覆盖全部，故不给。
      expect(result.value.assembly).toBeUndefined()
      expect(result.value.figures.map(f => f.figureNumber)).toEqual([3, 4])
      expect(calls.map(c => c.figureNumber)).toEqual([3, 4])
      expect(result.value.paths).toEqual(['figs/fig3/fig3_iso.svg', 'figs/fig4/fig4_iso.svg'])
      expect(result.value.figureDescription).toBe('图3是结构示意图；图4是结构示意图。')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('批量目录拒绝 centerlines', async () => {
    const dir = tempDir()
    const modelDir = join(dir, 'models')
    mkdirSync(modelDir, { recursive: true })
    writeModel(modelDir, 'a.step')
    writeModel(modelDir, 'b.step')
    try {
      const tool = createGenerateStructureFigureTool({ render: okRenderer().render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: modelDir,
        views: ['iso'],
        centerlines: [{ view: 'iso', from: [0, 0], to: [10, 0] }],
      }, 's2c') as { isError: boolean; content: unknown }
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('不支持 centerlines')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persist_index=false 时不写索引', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    const upserted: FigureIndexEntry[] = []
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({
        render, enabled: true, outputDir: dir, cwd: dir, upsertIndex: async e => void upserted.push(e),
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'], persist_index: false }, 's3') as { value: { indexed: boolean } }
      expect(result.value.indexed).toBe(false)
      expect(upserted).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('无 callouts 时为纯几何线稿，标号表/组件为空', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['front'] }, 's4') as { value: { numeralMap: unknown[]; components: unknown[]; figureDescription: string } }
      expect(result.value.numeralMap).toEqual([])
      expect(result.value.components).toEqual([])
      expect(result.value.figureDescription).toBe('图1是结构示意图。')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure wording & validation', () => {
  it('非阿拉伯数字标号触发图面用语告警', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        callouts: [{ numeral: 'A1', point3d: [0, 0, 0], label: '部件' }],
      }, 's5') as { value: { warnings: string[] } }
      expect(result.value.warnings.some(w => w.includes('阿拉伯数字'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('不支持的视图名在 schema 层被拒（enum 门禁先于 execute）', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['bogus'] }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('不支持的模型格式报 invalid_tool_input', async () => {
    const dir = tempDir()
    const bad = join(dir, 'model.obj')
    writeFileSync(bad, 'x')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: bad }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('模型路径不存在报 file_not_found', async () => {
    const dir = tempDir()
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: join(dir, 'missing.step') }, exec)).rejects.toMatchObject({ code: 'file_not_found' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('callouts 的 point3d 不是三个有限数时报字段级错误', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({
        model_path: model,
        views: ['iso'],
        callouts: [{ numeral: '1', point3d: [0, 0] }],
      }, exec)).rejects.toThrow('point3d 必须是恰好三个有限数')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('缺省视图列表为空时报 invalid_tool_input', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir, defaultViews: [] })
      await expect(tool.execute({ model_path: model }, exec)).rejects.toThrow('视图列表不能为空')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('model_path 指向非文件非目录时报 invalid_tool_input', async () => {
    const dir = tempDir()
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: '/dev/null' }, exec)).rejects.toThrow('既不是文件也不是目录')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('渲染器返回的 manifest 读不到时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const render = async (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => ({
        ok: true,
        manifestPath: join(spec.outputDir, 'missing-manifest.json'),
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'] }, exec))
        .rejects.toThrow('读取 manifest 失败')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 指向的视图文件缺失时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const render = async (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
        mkdirSync(spec.outputDir, { recursive: true })
        const manifestPath = join(spec.outputDir, STRUCTURE_MANIFEST_FILENAME)
        writeFileSync(manifestPath, JSON.stringify({
          figureNumber: spec.figureNumber,
          modelPaths: spec.modelPaths,
          scale: spec.scale,
          showHidden: spec.showHidden,
          generator: 'freecad-structure',
          views: [{ name: 'iso', kind: 'view', order: 0, path: join(spec.outputDir, 'missing.svg'), bbox: [0, 0, 1, 1], anchors: [] }],
        }))
        return { ok: true, manifestPath }
      }
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'] }, exec))
        .rejects.toThrow('读取视图 iso SVG 失败')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未注入 cwd 时以 process.cwd 为基准解析相对模型路径', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir })
      const value = await tool.execute({ model_path: model, views: ['iso'] }, exec) as { paths: string[] }
      expect(value.paths).toHaveLength(1)
      expect(isAbsolute(value.paths[0] ?? '')).toBe(false)
      expect(existsSync(resolve(process.cwd(), value.paths[0] ?? ''))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('落版使用缺省页序与图号，并带出字高与图号', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({
        svg: '<svg width="100mm" height="50mm" viewBox="0 0 100 50" xmlns="http://www.w3.org/2000/svg"><g stroke="#000000" stroke-width="0.35"><path d="M0 0 L10 10"/><text x="20" y="20" font-size="10">1</text></g></svg>',
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const value = await tool.execute({
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        caption: '图1',
        fit_to_page: false,
        persist_index: false,
      }, exec) as { layouts?: { sheetNumber: string; caption?: string }[] }
      expect(value.layouts?.[0]?.sheetNumber).toBe('')
      expect(value.layouts?.[0]?.caption).toBe('图1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sheet_number false 只给出弃用 warning，回执页码为空', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({
        svg: '<svg width="100mm" height="50mm" viewBox="0 0 100 50" xmlns="http://www.w3.org/2000/svg"><g stroke="#000000" stroke-width="0.35"><path d="M0 0 L10 10"/></g></svg>',
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        sheet_number: false,
        persist_index: false,
      }, 's-no-sheet') as { isError: boolean; value: { layouts?: { sheetNumber: string }[]; warnings: string[] }; content: { type: string; text?: string }[] }
      expect(result.isError).toBe(false)
      expect(result.value.layouts?.[0]?.sheetNumber).toBe('')
      expect(result.value.warnings.join('\n')).toContain('页码已由文档层承载')
      expect(text(result)).toContain('## 落版')
      expect(text(result)).toContain('（cnipa）')
      expect(text(result)).not.toContain('- 页码')
      const written = readFileSync(join(dir, 'fig1', 'fig1_iso.svg'), 'utf8')
      expect(written).not.toContain('data-dsh-role="sheet-number"')
      expect(written).not.toContain('第1页')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('页序参数越界不再校验，落版仍完成并给出弃用 warning', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({
        svg: '<svg width="100mm" height="50mm" viewBox="0 0 100 50" xmlns="http://www.w3.org/2000/svg"><g stroke="#000000" stroke-width="0.35"><path d="M0 0 L10 10"/></g></svg>',
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        target_office: 'cnipa',
        sheet_index: 3,
        sheet_total: 2,
      }, exec) as { isError: boolean; value: { layouts?: { sheetNumber: string }[]; warnings: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.layouts?.[0]?.sheetNumber).toBe('')
      expect(result.value.warnings.join('\n')).toContain('页码已由文档层承载')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('极小图形落版时把放大限制记成警告', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ svg: '<svg width="1mm" height="1mm" viewBox="0 0 1 1" xmlns="http://www.w3.org/2000/svg"><g/></svg>' })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const value = await tool.execute({ model_path: model, views: ['iso'], target_office: 'cnipa' }, exec) as { warnings: string[] }
      expect(value.warnings.some(warning => warning.startsWith('落版：'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('目录内无受支持模型报 invalid_tool_input', async () => {
    const dir = tempDir()
    const empty = join(dir, 'empty')
    mkdirSync(empty, { recursive: true })
    writeFileSync(join(empty, 'readme.txt'), 'x')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: empty }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('批量目录与 callouts 同用报 invalid_tool_input，且不落到渲染器', async () => {
    const dir = tempDir()
    const modelDir = join(dir, 'models')
    mkdirSync(modelDir, { recursive: true })
    writeModel(modelDir, 'a.step')
    writeModel(modelDir, 'b.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: modelDir, views: ['iso'], callouts: twoCallouts }, exec))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('批量目录与 details 同用报 invalid_tool_input（放大窗口也是模型专属坐标）', async () => {
    const dir = tempDir()
    const modelDir = join(dir, 'models')
    mkdirSync(modelDir, { recursive: true })
    writeModel(modelDir, 'a.step')
    writeModel(modelDir, 'b.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: modelDir, views: ['iso'], details: [{ base: 'iso', center: [0, 0, 0], radius_mm: 5 }] }, exec))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('scale 非正数报 invalid_tool_input', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'], scale: 0 }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(tool.execute({ model_path: model, views: ['iso'], scale: -2 }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('figure_number 非正整数报 invalid_tool_input', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'], figure_number: 0 }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(tool.execute({ model_path: model, views: ['iso'], figure_number: -1 }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure render outcome mapping', () => {
  function fixed(outcome: StructureRenderOutcome) {
    return { render: () => Promise.resolve(outcome) }
  }

  it('not_installed→setup_required / aborted→tool_aborted / render_failed→tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const notInstalled = createGenerateStructureFigureTool({ ...fixed({ ok: false, code: 'not_installed', error: '未找到 FreeCAD' }), enabled: true, outputDir: dir, cwd: dir })
      const aborted = createGenerateStructureFigureTool({ ...fixed({ ok: false, code: 'aborted', error: '取消' }), enabled: true, outputDir: dir, cwd: dir })
      const failed = createGenerateStructureFigureTool({ ...fixed({ ok: false, code: 'render_failed', error: '退出码 1' }), enabled: true, outputDir: dir, cwd: dir })
      await expect(notInstalled.execute({ model_path: model, views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'setup_required' })
      await expect(aborted.execute({ model_path: model, views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'tool_aborted' })
      await expect(failed.execute({ model_path: model, views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 无视图时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ emptyViews: true })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 缺 modelPaths 或视图条目非法时报 tool_execution_failed，不是裸 TypeError', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    const view = { name: 'iso', kind: 'view', order: 0, path: 'x.svg', bbox: [0, 0, 1, 1], anchors: [] }
    const cases: readonly (readonly [string, unknown])[] = [
      ['缺 modelPaths', { figureNumber: 1, views: [view] }],
      ['modelPaths 元素不是字符串', { figureNumber: 1, modelPaths: [1], views: [view] }],
      ['视图为 null', { figureNumber: 1, modelPaths: [model], views: [null] }],
      ['视图缺 name/path', { figureNumber: 1, modelPaths: [model], views: [{ ...view, name: undefined }] }],
    ]
    try {
      for (const [label, manifest] of cases) {
        const render = (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
          mkdirSync(spec.outputDir, { recursive: true })
          const manifestPath = join(spec.outputDir, STRUCTURE_MANIFEST_FILENAME)
          writeFileSync(manifestPath, JSON.stringify(manifest))
          return Promise.resolve({ ok: true, manifestPath })
        }
        const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
        await expect(tool.execute({ model_path: model, views: ['iso'] }, exec), label)
          .rejects.toMatchObject({ code: 'tool_execution_failed' })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 的逐零件几何事实非法时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    const good = { index: 0, bbox3d: [0, 0, 0, 10, 10, 10], volume: 1000, bounds: [0, 0, 10, 10] }
    // 这些值都会让下游把件号或占位算到错误位置，故在读回 manifest 处 fail-loud。
    const cases: readonly (readonly [string, unknown])[] = [
      ['parts 不是数组', 'not-an-array'],
      ['index 不是整数', [{ ...good, index: 1.5 }]],
      ['index 为负', [{ ...good, index: -1 }]],
      ['index 越界', [{ ...good, index: 99 }]],
      ['bbox3d 不是数组', [{ ...good, bbox3d: 6 }]],
      ['bbox3d 长度不是六', [{ ...good, bbox3d: [0, 0, 0] }]],
      ['bbox3d 含非有限数', [{ ...good, bbox3d: [0, 0, 0, 10, 10, Number.POSITIVE_INFINITY] }]],
      ['volume 不是有限数', [{ ...good, volume: Number.NaN }]],
      ['bounds 不是数组', [{ ...good, bounds: 4 }]],
      ['bounds 长度不是四', [{ ...good, bounds: [0, 0, 0] }]],
      ['bounds 含非有限数', [{ ...good, bounds: [0, 0, Number.NaN, 10] }]],
    ]
    try {
      for (const [label, parts] of cases) {
        const { render } = okRenderer({ partsOverride: parts })
        const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
        await expect(tool.execute({ model_path: model, views: ['iso'] }, exec), label)
          .rejects.toMatchObject({ code: 'tool_execution_failed' })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('零件在该朝向看不见时 bounds 为 null，摘要原样带出', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({
        partsOverride: [{ index: 0, bbox3d: [0, 0, 0, 10, 10, 10], volume: 1000, bounds: null }],
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'] }, 'n1') as {
        isError: boolean
        value: { assembly?: { viewBounds: Record<string, (number[] | null)[]> } }
      }
      expect(result.isError).toBe(false)
      // null 表示该朝向看不见这个零件，与零面积框不是一回事。
      expect(result.value.assembly?.viewBounds.iso).toEqual([null])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 视图的 warnings 不是字符串数组时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ viewWarnings: 'not-an-array' })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'] }, exec))
        .rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 顶层 modelWarnings 不是字符串数组时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      for (const modelWarnings of ['not-an-array', [1], ['ok', null]]) {
        const { render } = okRenderer({ modelWarnings })
        const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
        await expect(tool.execute({ model_path: model, views: ['iso'] }, exec), JSON.stringify(modelWarnings))
          .rejects.toMatchObject({ code: 'tool_execution_failed' })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('顶层模型预检说明并入工具警告，注明图号与模型来源', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({
        modelWarnings: ['模型 a.step 含 1 个未闭合壳，投影结果可能不完整'],
      })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const result = await tool.execute({ model_path: model, views: ['iso'] }, exec) as { warnings: string[] }
      expect(result.warnings).toContain('图1 模型：模型 a.step 含 1 个未闭合壳，投影结果可能不完整')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('manifest 锚点的可见性不是三态之一时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ anchorVisibility: 'maybe' })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'], callouts: [{ numeral: '1', point3d: [0, 0, 0] }] }, exec))
        .rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('视图级标号降级说明并入工具警告，注明哪张图的哪个视图', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ viewWarnings: ['件号 1 找不到不压盖标号的位置'] })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'] }, 'n2') as {
        isError: boolean
        value: { warnings: string[] }
      }
      expect(result.isError).toBe(false)
      // 标号还在图上、但位置是退路：这句话必须到调用方手上，否则「有标号」会被当成「位置合规」。
      expect(result.value.warnings).toContain('图1 iso：件号 1 找不到不压盖标号的位置')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('版面利用率下限开启时提示级发现进警告而不阻断交付', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    // 内容只占 A4 幅面一小角：低于下限，但图本身没有画错。
    const sparse = '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297">'
      + '<g fill="none" stroke="#000000"><rect x="20" y="20" width="10" height="10" stroke-width="0.35"/></g></svg>'
    try {
      const { render } = okRenderer({ svg: sparse })
      const tool = createGenerateStructureFigureTool({
        render, enabled: true, outputDir: dir, cwd: dir, minSheetFillRatio: 0.5, failOnRenderFindings: true,
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'] }, 'n3') as {
        isError: boolean
        value: { warnings: string[] }
      }
      expect(result.isError).toBe(false)
      expect(result.value.warnings.some(warning => warning.includes('撑不满纸面'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('视图 SVG 含不安全结构时报 tool_execution_failed', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer({ unsafe: true })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'tool_execution_failed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('索引写入失败降级为告警且不阻断（indexed=false）', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({
        render,
        enabled: true,
        outputDir: dir,
        cwd: dir,
        upsertIndex: async () => { throw new Error('disk full') },
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'], callouts: twoCallouts }, 's6') as { isError: boolean; value: { indexed: boolean; warnings: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.indexed).toBe(false)
      expect(result.value.warnings.some(w => w.includes('附图索引写入失败') && w.includes('disk full'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 局部放大视图（details）', () => {
  /** 一个最小窗口请求：正视图中以模型 (0,0,8)（立圆柱与底板交界）为圆心、半径 8 毫米。 */
  const window8 = { base: 'front', center: [0, 0, 8] as [number, number, number], radius_mm: 8 }

  it('归一窗口后交给渲染器：缺省 2 倍放大、标号取序号，放大视图进 paths 与 manifest', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir })
      const ctx = await ctxWith(tool)
      type ManifestView = {
        name: string
        kind: string
        base?: string
        center3d?: number[]
        radiusMm?: number
        scale?: number
        reference?: string
      }
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['front'],
        details: [window8],
      }, 'detail1') as {
        isError: boolean
        value: { paths: string[]; figures: { manifest: { views: ManifestView[] } }[] }
      }
      expect(result.isError).toBe(false)
      expect(calls[0]!.details).toEqual([{ base: 'front', center: [0, 0, 8], radiusMm: 8, scale: 2, reference: '1' }])
      // 基视图与放大视图都在产物路径里；放大视图带窗口元数据（kind/base/圆心/半径/倍数/标号）。
      expect(result.value.paths).toEqual(['figs/fig1/fig1_front.svg', 'figs/fig1/fig1_detail1.svg'])
      const views = result.value.figures[0]!.manifest.views
      expect(views.map(view => [view.name, view.kind])).toEqual([['front', 'view'], ['detail1', 'detail']])
      expect(views[1]).toMatchObject({ base: 'front', center3d: [0, 0, 8], radiusMm: 8, scale: 2, reference: '1' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('显式 scale 与 reference 原样透传', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['front'],
        details: [{ ...window8, scale: 5, reference: 'Ⅰ' }],
      }, 'detail2') as { isError: boolean }
      expect(result.isError).toBe(false)
      expect(calls[0]!.details).toEqual([{ base: 'front', center: [0, 0, 8], radiusMm: 8, scale: 5, reference: 'Ⅰ' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('base 不在本次 views 里报 invalid_tool_input（窗口没有落脚处）', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const error = await tool.execute({ model_path: model, views: ['iso'], details: [window8] }, exec).catch((thrown: unknown) => thrown)
      expect(error).toMatchObject({ code: 'invalid_tool_input' })
      // 报错点名是哪个字段：模型要能据此自己改对（并把可用视图列出来）。
      expect((error as Error).message).toContain('details[0].base')
      expect((error as Error).message).toContain('iso')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('半径与倍数非正各报 invalid_tool_input', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      const views = ['front']
      for (const details of [
        [{ ...window8, radius_mm: 0 }],
        [{ ...window8, radius_mm: -3 }],
        [{ ...window8, scale: 0 }],
        [{ ...window8, scale: -2 }],
      ]) {
        await expect(tool.execute({ model_path: model, views, details }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      }
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('圆心长度不是 3 报 invalid_tool_input（schema 只把 center 约束为 number[]）', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'bracket.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
      // 非有限数进不到这里的复核分支：JSON 里 Infinity/NaN 会序列化成 null，被 schema
      // 挡在门外；长度那半支面向的是绕过 schema 的调用方（同 point3d），故按 JSON 边界构造。
      const args = JSON.parse(JSON.stringify({
        model_path: model,
        views: ['front'],
        details: [{ ...window8, center: [0, 0] }],
      })) as GenerateStructureFigureInput
      await expect(tool.execute(args, exec))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 线宽与线型', () => {
  /** FreeCAD 1.1.3 实测的投影片段形态：可见线一组 0.7、隐藏线一组 0.35，无 dasharray。 */
  const FREECAD_SHAPED_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -30 60 60" width="60mm" height="60mm">',
    '<g transform="scale(1,-1)">',
    '<g fill="none" stroke="#000000" stroke-width="0.7"><path d=" M -20 12 L 20 12 " /></g>',
    '<g fill="none" stroke="#000000" stroke-width="0.35"><path d=" M -20 -12 L 20 -12 " /></g>',
    '</g></svg>',
  ].join('')

  async function renderWith(style: Record<string, unknown>): Promise<string> {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const tool = createGenerateStructureFigureTool({
      render: okRenderer({ svg: FREECAD_SHAPED_SVG }).render,
      enabled: true,
      outputDir: outDir,
      cwd: dir,
    })
    const ctx = await ctxWith(tool)
    try {
      const result = await execute(ctx, 'generate_structure_figure', { model_path: model, views: ['iso'], ...style }, 's-style') as {
        isError: boolean
        value: { warnings: string[] }
      }
      expect(result.isError).toBe(false)
      return readFileSync(join(outDir, 'fig1', 'fig1_iso.svg'), 'utf8')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('不传参数时视图文件与渲染产物逐字节一致', async () => {
    expect(await renderWith({})).toBe(FREECAD_SHAPED_SVG)
    expect(await renderWith({ hidden_line_style: 'solid' })).toBe(FREECAD_SHAPED_SVG)
  })

  it('line_width_mm 与 hidden_line_style 落到交付文件', async () => {
    const styled = await renderWith({ line_width_mm: 1, hidden_line_style: 'dashed' })
    const tags = [...styled.matchAll(/<g\b[^>]*>/g)].map(match => match[0])
    expect(tags.some(tag => tag.includes('stroke-width="1"') && !tag.includes('stroke-dasharray'))).toBe(true)
    expect(tags.some(tag => tag.includes('stroke-width="0.35"') && tag.includes('stroke-dasharray="4.2 1.05"'))).toBe(true)
  })

  it('line_width_mm 非 GB/T 4457.4 线宽系列时被 schema 拒绝', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    try {
      const tool = createGenerateStructureFigureTool({ render: okRenderer().render, enabled: true, outputDir: dir, cwd: dir })
      await expect(tool.execute({ model_path: model, views: ['iso'], line_width_mm: 0.6 }, exec))
        .rejects.toMatchObject({ code: 'INVALID_ARGS' })
      await expect(tool.execute({ model_path: model, views: ['iso'], hidden_line_style: 'dotted' }, exec))
        .rejects.toMatchObject({ code: 'INVALID_ARGS' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('无隐藏线组时告警带视图路径，且不阻断交付', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    const model = writeModel(dir, 'bracket.step')
    const singleGroup = '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="60mm"><g stroke="#000000" stroke-width="0.7"><path d="M0 0 L10 10"/></g></svg>'
    try {
      const tool = createGenerateStructureFigureTool({
        render: okRenderer({ svg: singleGroup }).render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
      })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        hidden_line_style: 'dashed',
      }, 's-dash') as { isError: boolean; value: { warnings: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.warnings.join('\n')).toContain('figs/fig1/fig1_iso.svg 未发现比可见线更细的线组')
      expect(readFileSync(join(outDir, 'fig1', 'fig1_iso.svg'), 'utf8')).toBe(singleGroup)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 中心线与部署线型', () => {
  const SHAPED_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -30 60 60" width="60mm" height="60mm">',
    '<g fill="none" stroke="#000000" stroke-width="0.7"><path d=" M -20 12 L 20 12 " /></g>',
    '<g fill="none" stroke="#000000" stroke-width="0.35"><path d=" M -20 -12 L 20 -12 " /></g>',
    '</svg>',
  ].join('')

  async function generate(dir: string, args: Record<string, unknown>, deps: { defaultHiddenLineStyle?: 'solid' | 'dashed' } = {}) {
    const outDir = join(dir, 'figs')
    const tool = createGenerateStructureFigureTool({
      render: okRenderer({ svg: SHAPED_SVG }).render,
      enabled: true,
      outputDir: outDir,
      cwd: dir,
      ...deps,
    })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'generate_structure_figure', args, 's-style') as {
      isError: boolean
      value: { warnings: string[]; paths: string[] }
    }
    return { result, outDir }
  }

  it('centerlines 只画进指定视图，其余视图逐字节不变', async () => {
    const dir = tempDir()
    try {
      const { result, outDir } = await generate(dir, {
        model_path: writeModel(dir, 'bracket.step'),
        views: ['front', 'right'],
        persist_index: false,
        centerlines: [{ view: 'front', from: [0, 0], to: [10, 10] }],
      })
      expect(result.isError).toBe(false)
      const front = readFileSync(join(outDir, 'fig1', 'fig1_front.svg'), 'utf8')
      const right = readFileSync(join(outDir, 'fig1', 'fig1_right.svg'), 'utf8')
      expect(front).toContain('<g data-dsh-role="centerline" fill="none" stroke="#000000" stroke-width="0.13">')
      expect(front).toContain('<line x1="0" y1="0" x2="5.657" y2="5.657"/>')
      expect(right).toBe(SHAPED_SVG)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('centerlines 的视图、端点长度与重合端点都 fail loud', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'bracket.step')
    const tool = createGenerateStructureFigureTool({ render: okRenderer().render, enabled: true, outputDir: dir, cwd: dir })
    try {
      await expect(tool.execute({
        model_path: model,
        views: ['iso'],
        centerlines: [{ view: 'front', from: [0, 0], to: [1, 1] }],
      }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      const missingY = JSON.parse(JSON.stringify({
        model_path: model,
        views: ['iso'],
        centerlines: [{ view: 'iso', from: [0], to: [1, 1] }],
      })) as GenerateStructureFigureInput
      await expect(tool.execute(missingY, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      const missingTo = JSON.parse(JSON.stringify({
        model_path: model,
        views: ['iso'],
        centerlines: [{ view: 'iso', from: [0, 0], to: [1] }],
      })) as GenerateStructureFigureInput
      await expect(tool.execute(missingTo, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      const coincident = JSON.parse(JSON.stringify({
        model_path: model,
        views: ['iso'],
        centerlines: [{ view: 'iso', from: [2, 2], to: [2, 2] }],
      })) as GenerateStructureFigureInput
      await expect(tool.execute(coincident, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('部署默认 figureHiddenLineStyle 生效，单次调用可覆盖回 solid', async () => {
    const dir = tempDir()
    try {
      const model = writeModel(dir, 'bracket.step')
      const dashed = await generate(dir, { model_path: model, views: ['iso'], persist_index: false }, { defaultHiddenLineStyle: 'dashed' })
      const dashedSvg = readFileSync(join(dashed.outDir, 'fig1', 'fig1_iso.svg'), 'utf8')
      expect(dashedSvg).toContain('stroke-dasharray="4.2 1.05"')
      const solid = await generate(dir, {
        model_path: model,
        views: ['iso'],
        persist_index: false,
        hidden_line_style: 'solid',
      }, { defaultHiddenLineStyle: 'dashed' })
      expect(readFileSync(join(solid.outDir, 'fig1', 'fig1_iso.svg'), 'utf8')).not.toContain('stroke-dasharray')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 自动中心线', () => {
  const SHAPED_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -30 60 60" width="60mm" height="60mm">',
    '<g fill="none" stroke="#000000" stroke-width="0.7"><path d=" M -20 12 L 20 12 " /></g>',
    '</svg>',
  ].join('')
  const CYLINDER = {
    featureId: 'm0-c1',
    model: 0,
    role: 'through_hole',
    axis: [0, 0, 1],
    center3d: [0, 0, 4],
    diameter: 10,
    axialLength: 8,
    axialRange: [-4, 4],
    center2d: [0, 0],
    axis2d: null,
    centerlines: [
      { from: [-9, 0], to: [9, 0] },
      { from: [0, -9], to: [0, 9] },
    ],
    retryCenterlines: [
      { from: [-7, 0], to: [7, 0] },
      { from: [0, -7], to: [0, 7] },
    ],
    visibleInView: true,
  }
  type AutoDeps = { defaultAutoCenterlines?: boolean }

  async function run(
    dir: string,
    args: Record<string, unknown>,
    options: { deps?: AutoDeps; cylinders?: unknown; svg?: string } = {},
  ) {
    const outDir = join(dir, 'figs')
    const renderer = okRenderer({
      svg: options.svg ?? SHAPED_SVG,
      ...(options.cylinders === undefined ? {} : { cylinders: options.cylinders }),
    })
    const tool = createGenerateStructureFigureTool({
      render: renderer.render,
      enabled: true,
      outputDir: outDir,
      cwd: dir,
      ...(options.deps ?? {}),
    })
    const ctx = await ctxWith(tool)
    const result = await execute(ctx, 'generate_structure_figure', args, 's-auto') as {
      isError: boolean
      content: { type: string; text?: string }[]
      value: {
        warnings: string[]
        cylinderSummary?: {
          autoCenterlines: boolean
          throughHoles: number
          blindHoles: number
          shafts: number
          diameters: number[]
          drawn: number
          skipped: number
          retried: number
        }
        paths: string[]
      }
    }
    return { result, outDir, calls: renderer.calls }
  }

  it('默认开启：传参透传、画自动中心线、摘要与渲染文本齐全', async () => {
    const dir = tempDir()
    try {
      const { result, outDir, calls } = await run(dir, {
        model_path: writeModel(dir, 'plate.step'),
        views: ['top'],
        persist_index: false,
      }, { cylinders: [CYLINDER] })
      expect(result.isError).toBe(false)
      expect(calls[0]?.autoCenterlines).toBe(true)
      expect(calls[0]?.detectCylinders).toBe(true)
      expect(readFileSync(join(outDir, 'fig1', 'fig1_top.svg'), 'utf8')).toContain('data-dsh-role="centerline"')
      expect(result.value.cylinderSummary).toEqual({
        autoCenterlines: true,
        throughHoles: 1,
        blindHoles: 0,
        shafts: 0,
        diameters: [10],
        drawn: 1,
        retried: 0,
        skipped: 0,
      })
      const rendered = result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
      expect(rendered).toContain('通孔 1')
      expect(rendered).toContain('直径 Ø10')
      expect(rendered).toContain('自动中心线：绘制 1 组')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('部署默认关闭与单次覆盖：关闭时不出自动线但仍返回识别摘要并提示未开启', async () => {
    const dir = tempDir()
    try {
      const model = writeModel(dir, 'plate.step')
      const disabled = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        reuse: false,
      }, { deps: { defaultAutoCenterlines: false }, cylinders: [CYLINDER] })
      expect(disabled.calls[0]?.autoCenterlines).toBe(false)
      const disabledSvg = readFileSync(join(disabled.outDir, 'fig1', 'fig1_top.svg'), 'utf8')
      expect(disabledSvg).not.toContain('data-dsh-role="centerline"')
      expect(disabled.result.value.cylinderSummary).toMatchObject({ autoCenterlines: false, throughHoles: 1, drawn: 0 })
      const disabledText = disabled.result.content.map(block => block.text ?? '').join('')
      expect(disabledText).toContain('检测到 1 个圆柱特征，未开启自动中心线')

      const override = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        auto_centerlines: true,
      }, { deps: { defaultAutoCenterlines: false }, cylinders: [CYLINDER], svg: SHAPED_SVG })
      expect(override.calls[0]?.autoCenterlines).toBe(true)
      expect(readFileSync(join(override.outDir, 'fig1', 'fig1_top.svg'), 'utf8')).toContain('data-dsh-role="centerline"')

      const explicitOff = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        auto_centerlines: false,
      }, { deps: { defaultAutoCenterlines: true }, cylinders: [CYLINDER], svg: SHAPED_SVG })
      expect(explicitOff.calls[0]?.autoCenterlines).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('旧 manifest 无 cylinders：不产出摘要、不写自动线、不加新告警', async () => {
    const dir = tempDir()
    try {
      const { result, outDir } = await run(dir, {
        model_path: writeModel(dir, 'old.step'),
        views: ['top'],
        persist_index: false,
      })
      expect(result.value.cylinderSummary).toBeUndefined()
      const svg = readFileSync(join(outDir, 'fig1', 'fig1_top.svg'), 'utf8')
      expect(svg).not.toContain('data-dsh-role="centerline"')
      expect(result.content.map(block => block.text ?? '').join('')).not.toContain('自动中心线')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('跨视图同一物理特征只计一次', async () => {
    const dir = tempDir()
    try {
      const { result } = await run(dir, {
        model_path: writeModel(dir, 'plate.step'),
        views: ['front', 'top'],
        persist_index: false,
      }, { cylinders: [CYLINDER] })
      expect(result.value.cylinderSummary).toMatchObject({ throughHoles: 1, diameters: [10] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['cylinders 非数组', 'bad', 'cylinders 不是数组'],
    ['条目非对象', [null], '必须是对象'],
    ['featureId 非字符串', [{ ...CYLINDER, featureId: 1 }], 'featureId 必须是非空字符串'],
    ['featureId 空白', [{ ...CYLINDER, featureId: '  ' }], 'featureId 必须是非空字符串'],
    ['model 非整数', [{ ...CYLINDER, model: 0.5 }], 'model 下标非法'],
    ['model 负数', [{ ...CYLINDER, model: -1 }], 'model 下标非法'],
    ['model 越界', [{ ...CYLINDER, model: 1 }], 'model 下标非法'],
    ['role 非法', [{ ...CYLINDER, role: 'cone' }], 'role 非法'],
    ['axis 非数组', [{ ...CYLINDER, axis: 'x' }], 'axis 必须是三个有限数'],
    ['axis 长度错误', [{ ...CYLINDER, axis: [0, 0] }], 'axis 必须是三个有限数'],
    ['axis 含非有限数', [{ ...CYLINDER, axis: [0, 0, 'x'] }], 'axis 必须是三个有限数'],
    ['center3d 非数组', [{ ...CYLINDER, center3d: 'x' }], 'center3d 必须是三个有限数'],
    ['center3d 长度错误', [{ ...CYLINDER, center3d: [0, 0] }], 'center3d 必须是三个有限数'],
    ['center3d 含非有限数', [{ ...CYLINDER, center3d: [0, 0, 'x'] }], 'center3d 必须是三个有限数'],
    ['diameter 非数', [{ ...CYLINDER, diameter: 'x' }], 'diameter 必须是正有限数'],
    ['diameter 非正', [{ ...CYLINDER, diameter: 0 }], 'diameter 必须是正有限数'],
    ['axialLength 非数', [{ ...CYLINDER, axialLength: 'x' }], 'axialLength 必须是正有限数'],
    ['axialLength 非正', [{ ...CYLINDER, axialLength: 0 }], 'axialLength 必须是正有限数'],
    ['axialRange 非数组', [{ ...CYLINDER, axialRange: 'x' }], 'axialRange 必须是两个有限数'],
    ['axialRange 长度错误', [{ ...CYLINDER, axialRange: [0] }], 'axialRange 必须是两个有限数'],
    ['axialRange 含非有限数', [{ ...CYLINDER, axialRange: [0, 'x'] }], 'axialRange 必须是两个有限数'],
    ['center2d 非数组', [{ ...CYLINDER, center2d: 'x' }], 'center2d 必须是 null 或两个有限数'],
    ['center2d 长度错误', [{ ...CYLINDER, center2d: [0] }], 'center2d 必须是 null 或两个有限数'],
    ['center2d 含非有限数', [{ ...CYLINDER, center2d: [0, 'x'] }], 'center2d 必须是 null 或两个有限数'],
    ['axis2d 非数组', [{ ...CYLINDER, axis2d: 'x' }], 'axis2d 必须是 null 或两个有限数'],
    ['axis2d 长度错误', [{ ...CYLINDER, axis2d: [0] }], 'axis2d 必须是 null 或两个有限数'],
    ['axis2d 含非有限数', [{ ...CYLINDER, axis2d: [0, 'x'] }], 'axis2d 必须是 null 或两个有限数'],
    ['centerlines 非数组', [{ ...CYLINDER, centerlines: 'x' }], 'centerlines 必须是数组'],
    ['retryCenterlines 非数组', [{ ...CYLINDER, retryCenterlines: 'x' }], 'retryCenterlines 必须是数组'],
    ['centerline 起点非有限数组', [{ ...CYLINDER, centerlines: [{ from: [0, 'x'], to: [0, 0] }] }], 'from/to 必须是两个有限数'],
    ['centerline 起点长度错误', [{ ...CYLINDER, centerlines: [{ from: [0], to: [0, 0] }] }], 'from/to 必须是两个有限数'],
    ['centerline 终点非有限数组', [{ ...CYLINDER, centerlines: [{ from: [0, 0], to: ['x', 0] }] }], 'from/to 必须是两个有限数'],
    ['centerline 终点长度错误', [{ ...CYLINDER, centerlines: [{ from: [0, 0], to: [0] }] }], 'from/to 必须是两个有限数'],
    ['visibleInView 非布尔', [{ ...CYLINDER, visibleInView: 'yes' }], 'visibleInView 必须是布尔值'],
  ])('manifest cylinders 非法字段 fail loud：%s', async (_label, cylinders, needle) => {
    const dir = tempDir()
    try {
      const { result } = await run(dir, {
        model_path: writeModel(dir, 'bad.step'),
        views: ['top'],
        persist_index: false,
      }, { cylinders })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain(needle)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('合法边界：null model/center2d、数组 axis2d 与缺省 visibleInView 均接受并汇总多直径', async () => {
    const dir = tempDir()
    try {
      const noVisible = {
        featureId: 'm0-c2',
        model: null,
        role: 'shaft',
        axis: [0, 0, -1],
        center3d: [-20, 0, 4],
        diameter: 12,
        axialLength: 8,
        axialRange: [-4, 4],
        center2d: null,
        axis2d: [1, 0],
        centerlines: [{ from: [-29, 0], to: [-11, 0] }],
        retryCenterlines: [],
      }
      const { result } = await run(dir, {
        model_path: writeModel(dir, 'boundary.step'),
        views: ['top'],
        persist_index: false,
      }, { cylinders: [CYLINDER, noVisible] })
      expect(result.isError).toBe(false)
      expect(result.value.cylinderSummary).toMatchObject({
        throughHoles: 1,
        shafts: 1,
        diameters: [10, 12],
        drawn: 2,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('零圆柱摘要与关闭自动中心线文案', async () => {
    const dir = tempDir()
    try {
      const model = writeModel(dir, 'empty.step')
      const emptyOn = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        reuse: false,
      }, { cylinders: [] })
      expect(emptyOn.result.isError).toBe(false)
      expect(emptyOn.result.value.cylinderSummary).toMatchObject({
        autoCenterlines: true,
        throughHoles: 0,
        blindHoles: 0,
        shafts: 0,
        diameters: [],
        drawn: 0,
      })
      expect(text(emptyOn.result)).toContain('未识别到圆柱特征。')
      expect(text(emptyOn.result)).toContain('自动中心线：绘制 0 组')
      const emptyOff = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        reuse: false,
        auto_centerlines: false,
      }, { cylinders: [] })
      expect(text(emptyOff.result)).toContain('未识别到圆柱特征。')
      expect(text(emptyOff.result)).not.toContain('未开启自动中心线')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('部署默认 autoCenterlines 非布尔值时 fail loud', async () => {
    const dir = tempDir()
    try {
      const { result } = await run(dir, {
        model_path: writeModel(dir, 'bad-default.step'),
        views: ['top'],
        persist_index: false,
      }, {
        deps: { defaultAutoCenterlines: 'yes' as never },
        cylinders: [CYLINDER],
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('auto_centerlines 必须是布尔值')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('落版缩放换算自动中心线冲突阈值（有图号与不编号两种法域）', async () => {
    const dir = tempDir()
    try {
      const model = writeModel(dir, 'layout.step')
      const cnipa = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        target_office: 'cnipa',
      }, { cylinders: [CYLINDER] })
      expect(cnipa.result.isError).toBe(false)
      expect(cnipa.result.value.cylinderSummary).toMatchObject({ drawn: 1 })
      const pct = await run(dir, {
        model_path: model,
        views: ['top'],
        persist_index: false,
        target_office: 'pct',
        figure_count: 1,
      }, { cylinders: [CYLINDER] })
      expect(pct.result.isError).toBe(false)
      expect(pct.result.value.cylinderSummary).toMatchObject({ drawn: 1 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('复用键区分解析后的 autoCenterlines，切换开关不会命中旧收据', async () => {
    const dir = tempDir()
    try {
      const model = writeModel(dir, 'reuse.step')
      const renderer = okRenderer({ svg: SHAPED_SVG, cylinders: [CYLINDER] })
      const tool = createGenerateStructureFigureTool({
        render: renderer.render,
        enabled: true,
        outputDir: join(dir, 'figs'),
        cwd: dir,
      })
      await tool.execute({ model_path: model, views: ['top'], persist_index: false, auto_centerlines: true }, exec)
      await tool.execute({ model_path: model, views: ['top'], persist_index: false, auto_centerlines: false }, exec)
      expect(renderer.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 隐藏线描述', () => {
  it('描述里的线型与实测一致：细实线，不是虚线', async () => {
    // FreeCAD 1.1.3 实测：viewPartAsSvg 开隐藏线后输出两组描边（可见 0.7 毫米、隐藏
    // 0.35 毫米），全篇无 stroke-dasharray。描述写「虚线」会让模型误判交付物线型。
    const tool = createGenerateStructureFigureTool({ render: okRenderer().render, enabled: true })
    const ctx = await ctxWith(tool)
    const registered = ctx.tools.get('generate_structure_figure')
    const properties = (registered?.parameters as { properties: Record<string, { description: string }> }).properties
    expect(properties['show_hidden']?.description).toContain('细实线')
    // 明写反例而非略过：制图惯例里隐藏线是虚线，模型会默认成虚线，必须说清不是。
    expect(properties['show_hidden']?.description).toContain('不是虚线')
    expect(registered?.description).toContain('细实线')
    expect(registered?.description).toContain('不是虚线')
    expect(registered?.description).not.toContain('隐藏线（虚线）')
  })
})

describe('generate_structure_figure 装配体（model_paths）', () => {
  it('多文件投影成一张图：一次渲染调用带齐全部模型，件号随归属下发', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_paths: [plate, pin],
        views: ['iso'],
        figure_number: 2,
        callouts: [
          { numeral: '100', point3d: [0, 0, 24], label: '立销', model: 1 },
          { numeral: '102', point3d: [20, -12, 8], label: '底板', model: 0 },
        ],
      }, 'a1') as { isError: boolean; value: { figures: { figureNumber: number; modelPaths: string[]; manifest: { views: { anchors: { numeral: string; model: number | null; modelPath: string | null }[] }[] } }[]; paths: string[] } }
      expect(result.isError).toBe(false)
      // 目录批量是「一模型一图」，装配体是「多模型一图」：后者只渲一次。
      expect(calls).toHaveLength(1)
      expect(calls[0]?.modelPaths).toEqual([plate, pin])
      expect(calls[0]?.figureNumber).toBe(2)
      expect(result.value.figures).toHaveLength(1)
      expect(result.value.figures[0]?.modelPaths).toEqual([plate, pin])
      expect(result.value.paths).toEqual(['figs/fig2/fig2_iso.svg'])
      // 归属随 manifest 返回：件号 → 下标 + 该零件的绝对路径。
      expect(result.value.figures[0]?.manifest.views[0]?.anchors).toEqual([
        expect.objectContaining({ numeral: '100', model: 1, modelPath: pin }),
        expect.objectContaining({ numeral: '102', model: 0, modelPath: plate }),
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('输出装配体几何事实：每零件 3D 尺寸与各视图投影占位', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_paths: [plate, pin],
        views: ['iso', 'front'],
      }, 'a1') as {
        isError: boolean
        value: {
          assembly?: {
            modelPaths: string[]
            parts: { index: number; path: string; bbox3d: number[]; volume: number }[]
            viewBounds: Record<string, (number[] | null)[]>
          }
        }
      }
      expect(result.isError).toBe(false)
      // 几何事实按 modelPaths 顺序给出，path 与下标一一对应（调用方据此把件号绑到零件）。
      expect(result.value.assembly?.modelPaths).toEqual([plate, pin])
      expect(result.value.assembly?.parts).toEqual([
        { index: 0, path: plate, bbox3d: [0, 0, 0, 10, 10, 10], volume: 1000 },
        { index: 1, path: pin, bbox3d: [0, 0, 0, 10, 10, 10], volume: 1000 },
      ])
      // 投影占位按视图分开：同一零件在不同朝向下的占位不同，不能共用一个框。
      expect(Object.keys(result.value.assembly?.viewBounds ?? {})).toEqual(['iso', 'front'])
      expect(result.value.assembly?.viewBounds.iso).toEqual([[0, 0, 10, 10], [0, 0, 10, 10]])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('旧版 manifest 无 parts 字段：不给出 assembly，图仍照常产出', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    try {
      const { render } = okRenderer({ omitParts: true })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: plate,
        views: ['iso'],
      }, 'a1') as { isError: boolean; value: { assembly?: unknown; paths: string[] } }
      expect(result.isError).toBe(false)
      expect(result.value.assembly).toBeUndefined()
      expect(result.value.paths).toEqual(['figs/fig1/fig1_iso.svg'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('分解图把 exploded 交给渲染器；单模型与 details 同时给都当场拒绝', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      // 装配体 + exploded：标记原样下发，渲染器据此走逐件投影路径。
      await execute(await ctxWith(tool), 'generate_structure_figure', {
        model_paths: [plate, pin],
        views: ['front'],
        exploded: true,
      }, 'a1')
      expect(calls[0]?.exploded).toBe(true)
      // 单模型没有可分解的装配关系。
      await expect(tool.execute({ model_path: plate, views: ['front'], exploded: true }, exec))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
      // 放大窗口挂在单一基视图上，而分解图每个零件各有一个视图。
      await expect(tool.execute({
        model_paths: [plate, pin],
        views: ['front'],
        exploded: true,
        details: [{ base: 'front', center: [0, 0, 10], radius_mm: 5 }],
      }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('装配体下件号必须写明归属：缺 model 报错且不落到渲染器', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const failure = await tool.execute({
        model_paths: [plate, pin],
        views: ['iso'],
        callouts: [{ numeral: '100', point3d: [0, 0, 24] }],
      }, exec).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'invalid_tool_input' })
      expect((failure as Error).message).toContain('callouts[0].model')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('model 下标越界报 invalid_tool_input 并指明字段与取值范围', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const failure = await tool.execute({
        model_paths: [plate, pin],
        views: ['iso'],
        callouts: [{ numeral: '100', point3d: [0, 0, 24], model: 2 }],
      }, exec).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'invalid_tool_input' })
      expect((failure as Error).message).toContain('callouts[0].model 必须是 0 到 1 之间的整数')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('单模型也接受归属声明（下标只能是 0），目录批量仍不支持 callouts', async () => {
    const dir = tempDir()
    const model = writeModel(dir, 'a.step')
    const modelDir = join(dir, 'models')
    mkdirSync(modelDir, { recursive: true })
    writeModel(modelDir, 'a.step')
    writeModel(modelDir, 'b.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const ctx = await ctxWith(tool)
      // 单模型下 model 只能是 0：归属明确时同样核对锚点是否落在该零件上。
      const ok = await execute(ctx, 'generate_structure_figure', {
        model_path: model,
        views: ['iso'],
        callouts: [{ numeral: '1', point3d: [0, 0, 0], model: 0 }],
      }, 'a4') as { isError: boolean }
      expect(ok.isError).toBe(false)
      expect(calls[0]?.callouts[0]?.model).toBe(0)
      await expect(tool.execute({ model_path: modelDir, views: ['iso'], callouts: twoCallouts }, exec))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('model_path 与 model_paths 二选一：同给与都不给都报错，且不落到渲染器', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const pin = writeModel(dir, 'pin.step')
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      const both = await tool.execute({ model_path: plate, model_paths: [plate, pin], views: ['iso'] }, exec).catch((error: unknown) => error)
      expect((both as Error).message).toContain('二选一')
      const neither = await tool.execute({ views: ['iso'] }, exec).catch((error: unknown) => error)
      expect(neither).toMatchObject({ code: 'invalid_tool_input' })
      expect((neither as Error).message).toContain('model_path')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('model_paths 的少于两个模型、重复路径、目录与非文件各报错并指明下标', async () => {
    const dir = tempDir()
    const plate = writeModel(dir, 'plate.step')
    const sub = join(dir, 'sub')
    mkdirSync(sub, { recursive: true })
    try {
      const { render, calls } = okRenderer()
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: join(dir, 'figs'), cwd: dir })
      await expect(tool.execute({ model_paths: [], views: ['iso'] }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(tool.execute({ model_paths: [plate], views: ['iso'] }, exec))
        .rejects.toThrow(/至少需要两个模型文件/u)
      const duplicate = await tool.execute({ model_paths: [plate, plate], views: ['iso'] }, exec).catch((error: unknown) => error)
      expect((duplicate as Error).message).toContain('model_paths[1] 与前面的模型重复')
      const directory = await tool.execute({ model_paths: [plate, sub], views: ['iso'] }, exec).catch((error: unknown) => error)
      expect((directory as Error).message).toContain('model_paths[1] 不是文件')
      const missing = await tool.execute({ model_paths: [plate, join(dir, 'gone.step')], views: ['iso'] }, exec).catch((error: unknown) => error)
      expect(missing).toMatchObject({ code: 'file_not_found' })
      expect((missing as Error).message).toContain('model_paths[1] 不存在')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 渲染复核门禁', () => {
  /** 跨组线穿过文字：真实缺陷。 */
  const CROSSED = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40">',
    '  <g fill="none" stroke="#000000">',
    '    <g class="node"><polygon points="10,10 40,10 40,30 10,30"/></g>',
    '    <line x1="60" y1="5" x2="60" y2="35" stroke-width="0.25"/>',
    '    <text x="60" y="22" text-anchor="middle">条件</text>',
    '  </g>',
    '</svg>',
  ].join('\n')

  it('strict 命中阻断级发现时抛错，已写入的视图保留', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    try {
      const { render } = okRenderer({ svg: CROSSED })
      const tool = createGenerateStructureFigureTool({
        render,
        enabled: true,
        outputDir: outDir,
        cwd: dir,
        failOnRenderFindings: true,
      })
      const error = await tool.execute({ model_path: writeModel(dir, 'a.step'), views: ['iso'] }, exec)
        .catch((caught: unknown) => caught)
      expect((error as Error).message).toContain('渲染复核未通过')
      expect((error as Error).message).toContain('图面文字「条件」被线条贯穿')
      expect((error as Error).message).toContain('fig1_iso.svg')
      expect(existsSync(join(outDir, 'fig1', 'fig1_iso.svg'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('默认模式只记警告，不阻断', async () => {
    const dir = tempDir()
    const outDir = join(dir, 'figs')
    try {
      const { render } = okRenderer({ svg: CROSSED })
      const tool = createGenerateStructureFigureTool({ render, enabled: true, outputDir: outDir, cwd: dir })
      const ctx = await ctxWith(tool)
      const result = await execute(ctx, 'generate_structure_figure', {
        model_path: writeModel(dir, 'a.step'),
        views: ['iso'],
      }, 'gate1')
      expect(result.isError).toBe(false)
      const warnings = (result as never as { value: { warnings: string[] } }).value.warnings
      expect(warnings.some(warning => warning.includes('渲染复核：图面文字「条件」被线条贯穿'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_structure_figure 复用', () => {
  function toolIn(dir: string, render: MockRenderer['render']) {
    return createGenerateStructureFigureTool({ render, enabled: true, outputDir: dir, cwd: dir })
  }

  it('相同模型与参数第二次不投影，并提示复用', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const args = { model_path: writeModel(dir, 'a.step'), views: ['iso'] as const, persist_index: false }
      const first = await tool.execute(args, exec) as { paths: string[]; warnings: string[] }
      const second = await tool.execute(args, exec) as { paths: string[]; warnings: string[] }
      expect(calls).toHaveLength(1)
      expect(second.paths).toEqual(first.paths)
      expect(second.warnings).toContain(STRUCTURE_REUSE_WARNING)
      expect(first.warnings).not.toContain(STRUCTURE_REUSE_WARNING)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('改中心线或部署隐藏线线型都会重新投影', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const model = writeModel(dir, 'a.step')
      const args = { model_path: model, views: ['iso'] as const, persist_index: false }
      await tool.execute({ ...args, centerlines: [{ view: 'iso', from: [0, 0], to: [5, 5] }] }, exec)
      await tool.execute({ ...args, centerlines: [{ view: 'iso', from: [0, 0], to: [6, 6] }] }, exec)
      expect(calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('改图号总数或旋转角都会重新投影', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const model = writeModel(dir, 'a.step')
      const args = { model_path: model, views: ['iso'] as const, persist_index: false }
      await tool.execute({ ...args, figure_count: 1 }, exec)
      await tool.execute({ ...args, figure_count: 2 }, exec)
      await tool.execute({ ...args, figure_count: 2, rotate_deg: 90 }, exec)
      expect(calls).toHaveLength(3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('改模型字节、改比例、或把 SVG 改到键文件之后，都会重新投影', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const model = writeModel(dir, 'a.step')
      const args = { model_path: model, views: ['iso'] as const, persist_index: false }
      const first = await tool.execute(args, exec) as { paths: string[] }
      writeFileSync(model, 'ISO-10303-21;\none-byte\n')
      await tool.execute(args, exec)
      await tool.execute({ ...args, scale: 2 }, exec)
      const svg = resolve(dir, first.paths[0] ?? '')
      await utimes(svg, new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'))
      await tool.execute({ ...args, scale: 2 }, exec)
      expect(calls).toHaveLength(4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuse false 删除键并重新投影；export_dxf 的 DXF 被删掉后也不复用', async () => {
    const dir = tempDir()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200pt" height="150pt" viewBox="0 0 200 150"><line x1="0" y1="0" x2="10" y2="0" stroke="#000" fill="none"/></svg>'
    try {
      const { render, calls } = okRenderer({ svg })
      const tool = toolIn(dir, render)
      const model = writeModel(dir, 'a.step')
      await tool.execute({ model_path: model, views: ['iso'], persist_index: false, reuse: false }, exec)
      await tool.execute({ model_path: model, views: ['iso'], persist_index: false, reuse: false }, exec)
      expect(calls).toHaveLength(2)
      const drawn = await tool.execute({
        model_path: model,
        views: ['iso'],
        persist_index: false,
        export_dxf: true,
      }, exec) as { dxfPaths?: string[] }
      expect(calls).toHaveLength(3)
      const dxf = drawn.dxfPaths?.[0] ?? ''
      rmSync(dxf)
      await tool.execute({
        model_path: model,
        views: ['iso'],
        persist_index: false,
        export_dxf: true,
      }, exec)
      expect(calls).toHaveLength(4)
      await tool.execute({
        model_path: model,
        views: ['iso'],
        persist_index: false,
        export_dxf: true,
      }, exec)
      expect(calls).toHaveLength(4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('投影失败或抛错后不写复用键；门禁关闭时不读模型也不写收据', async () => {
    const dir = tempDir()
    try {
      const failed = toolIn(dir, async () => ({ ok: false, code: 'render_failed', error: '投影失败' }))
      const model = writeModel(dir, 'a.step')
      await expect(failed.execute({ model_path: model, views: ['iso'], persist_index: false }, exec)).rejects.toThrow('投影失败')
      expect(existsSync(join(dir, 'structure-reuse.json'))).toBe(false)
      const thrown = toolIn(dir, async () => {
        throw new Error('freecad down')
      })
      await expect(thrown.execute({ model_path: model, views: ['iso'], persist_index: false }, exec)).rejects.toThrow('freecad down')
      expect(existsSync(join(dir, 'structure-reuse.json'))).toBe(false)
      const { render, calls } = okRenderer()
      const off = createGenerateStructureFigureTool({ render, outputDir: dir, cwd: dir })
      await expect(off.execute({ model_path: join(dir, 'missing.step') }, exec)).rejects.toMatchObject({ code: 'setup_required' })
      expect(calls).toHaveLength(0)
      expect(existsSync(join(dir, 'structure-reuse.json'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('收据损坏、键版本不同、或结果缺字段时重新投影', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const args = { model_path: writeModel(dir, 'a.step'), views: ['iso'] as const, persist_index: false }
      const first = await tool.execute(args, exec) as {
        paths: string[]
        warnings: string[]
        figureDescription: string
        indexed: boolean
        figures: unknown[]
        numeralMap: unknown[]
        components: unknown[]
      }
      const receiptPath = join(dir, 'structure-reuse.json')
      const stored = JSON.parse(readFileSync(receiptPath, 'utf8')) as { key: string; result: Record<string, unknown> }
      const good = stored.result
      const deepInvalid = JSON.parse(JSON.stringify(good)) as { figures: Array<{ manifest: { views: unknown[] } }> }
      deepInvalid.figures[0]!.manifest.views = [{}]
      const invalidBounds = JSON.parse(JSON.stringify(good)) as { assembly: { viewBounds: Record<string, unknown> } }
      invalidBounds.assembly.viewBounds.iso = 'corrupt'
      const invalidBoundItem = JSON.parse(JSON.stringify(good)) as { assembly: { viewBounds: Record<string, unknown> } }
      invalidBoundItem.assembly.viewBounds.iso = ['bad']
      const invalidBoundNumber = JSON.parse(JSON.stringify(good)) as { assembly: { viewBounds: Record<string, unknown> } }
      invalidBoundNumber.assembly.viewBounds.iso = [[1, 'bad']]
      const invalidFigurePaths = JSON.parse(JSON.stringify(good)) as { figures: Array<{ paths: string[] }> }
      invalidFigurePaths.figures[0]!.paths.push('missing.svg')
      const bump = renderReuseKey({
        tool: 'structure',
        request: { probe: true },
        modelHashes: [],
        version: RENDER_REUSE_VERSION + 1,
      })
      const bodies = [
        '{',
        JSON.stringify({ key: bump, paths: first.paths, result: good }),
        JSON.stringify({ key: stored.key, paths: [], result: good }),
        JSON.stringify({ key: stored.key, paths: [1], result: good }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: [] }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, paths: [1] } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, warnings: [1] } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, figureDescription: 1 } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, indexed: 'yes' } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, figures: 'no' } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, dxfPaths: [1] } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: deepInvalid }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: invalidBounds }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: invalidBoundItem }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: invalidBoundNumber }),
        JSON.stringify({ key: stored.key, paths: [...first.paths, 'missing.svg'], result: good }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: { ...good, paths: [...first.paths, 'missing.svg'] } }),
        JSON.stringify({ key: stored.key, paths: first.paths, result: invalidFigurePaths }),
      ]
      for (const body of bodies) {
        writeFileSync(receiptPath, body)
        const before = calls.length
        await tool.execute(args, exec)
        expect(calls.length).toBe(before + 1)
      }
      const svg = resolve(dir, first.paths[0] ?? '')
      expect(existsSync(renderKeyPath(svg))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('复用缺省 assembly 的合法收据', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const args = { model_path: writeModel(dir, 'a.step'), views: ['iso'] as const, persist_index: false }
      await tool.execute(args, exec)
      const receiptPath = join(dir, 'structure-reuse.json')
      const stored = JSON.parse(readFileSync(receiptPath, 'utf8')) as { key: string; paths: string[]; result: Record<string, unknown> }
      delete stored.result.assembly
      writeFileSync(receiptPath, JSON.stringify(stored))
      const again = await tool.execute(args, exec) as { assembly?: unknown }
      expect(calls).toHaveLength(1)
      expect(again.assembly).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('文字转路径端口有无不同时不复用同一张线稿', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const model = writeModel(dir, 'a.step')
      const args = { model_path: model, views: ['iso'] as const, persist_index: false }
      const outlined = createGenerateStructureFigureTool({
        render,
        enabled: true,
        outputDir: dir,
        cwd: dir,
        outlineText: () => Promise.resolve({ ok: true }),
      })
      const plain = createGenerateStructureFigureTool({
        render,
        enabled: true,
        outputDir: dir,
        cwd: dir,
      })
      await outlined.execute(args, exec)
      const again = await outlined.execute(args, exec) as { warnings: string[] }
      expect(calls).toHaveLength(1)
      expect(again.warnings).toContain(STRUCTURE_REUSE_WARNING)
      const without = await plain.execute(args, exec) as { warnings: string[] }
      expect(calls).toHaveLength(2)
      expect(without.warnings).not.toContain(STRUCTURE_REUSE_WARNING)
      const withoutAgain = await plain.execute(args, exec) as { warnings: string[] }
      expect(calls).toHaveLength(2)
      expect(withoutAgain.warnings).toContain(STRUCTURE_REUSE_WARNING)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuse false 遇到损坏收据仍重新投影', async () => {
    const dir = tempDir()
    try {
      const { render, calls } = okRenderer()
      const tool = toolIn(dir, render)
      const args = { model_path: writeModel(dir, 'a.step'), views: ['iso'] as const, persist_index: false }
      await tool.execute(args, exec)
      writeFileSync(join(dir, 'structure-reuse.json'), JSON.stringify({ key: 'x', paths: [1] }))
      await tool.execute({ ...args, reuse: false }, exec)
      expect(calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('structureAssembly', () => {
  it('没有图时不给摘要', () => {
    // 空输入只有一个出口：摘要无从描述任何零件。
    expect(structureAssembly([])).toBeUndefined()
  })
})
