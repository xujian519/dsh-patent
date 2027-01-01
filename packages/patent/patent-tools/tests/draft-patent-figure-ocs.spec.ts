import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, afterEach, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import type { DraftPatentFigureDeps } from '../src/tool/draft-patent-figure.ts'
import { DRAFT_RENDERERS, DraftRenderError } from '../src/tool/draft-render.ts'
import type { DraftOcsPort, DraftRenderRequest, DraftRendererEntry } from '../src/tool/draft-render.ts'
import type { OcsDrawingEntity } from '../src/figure/ocs-drawing-port.ts'
import { readFigureDraftFile } from '../src/figure/draft-store.ts'
import type { ExportFigurePort } from '../src/figure/inkscape-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/** 草稿工具接入 Open CAD Studio 渲染器：每图型下降、角色裁剪、底图改画、错误分类。 */

const signal = new AbortController().signal
const EXECUTABLE = fileURLToPath(import.meta.url)
const BOUNDS = { min: [0, 0, 0], max: [100, 60, 0] }

type ServeContext = { respond(value: unknown): void }

type FakeOcs = {
  spawner: SubprocessSpawner
  requests: Record<string, unknown>[]
}

type FakeOptions = {
  banner?: Record<string, unknown>
  layersFor?: (request: Record<string, unknown>) => readonly string[]
  plotFails?: boolean
  /** 第一次打开 .dwg 底图失败，触发 --export 临时 DXF 回退；随后重试打开 .dxf 成功。 */
  openDwgFailsOnce?: boolean
  /** 追加在出图 SVG 结尾的片段（用于制造未量测事实）。 */
  extraSvg?: string
  /** 出图路径改用虚线描边（不参与最细线宽量测）。 */
  dashedStrokes?: boolean
}

function closedHandle(outcome: SubprocessOutcome): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
    done: Promise.resolve(outcome),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

/** 内存里的 `--serve` 协议替身：按请求记录并返回标准响应，出图时写出带角色分组的版式 SVG。 */
function fakeOcs(options: FakeOptions = {}): FakeOcs {
  const requests: Record<string, unknown>[] = []
  let failedDwg = false
  const spawner: SubprocessSpawner = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      if (spec.argv.includes('--export')) {
        writeFileSync(spec.argv[3] as string, '0\nSECTION\n')
        return closedHandle({ exitCode: 0, signal: null })
      }
      const stdout = new PassThrough()
      const stdin = new PassThrough()
      let ended = false
      let settle: (outcome: SubprocessOutcome) => void = () => undefined
      const done = new Promise<SubprocessOutcome>((resolve) => { settle = resolve })
      const close = (outcome: SubprocessOutcome): void => {
        if (ended) return
        ended = true
        stdout.end()
        settle(outcome)
      }
      const ctx: ServeContext = {
        respond(value) { if (!ended) stdout.write(`${JSON.stringify(value)}\n`) },
      }
      let buffer = ''
      stdin.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          if (line !== '') {
            const request = JSON.parse(line) as Record<string, unknown>
            requests.push(request)
            handle(request, ctx)
          }
          newline = buffer.indexOf('\n')
        }
      })
      const handle = (request: Record<string, unknown>, respond: ServeContext): void => {
        const op = request['op']
        if (op === 'new') {
          respond.respond(options.banner === undefined ? { ok: true, result: {}, state: { document_id: 5 } } : { ok: false, error: 'banner overridden' })
          return
        }
        if (op === 'open') {
          if (options.openDwgFailsOnce === true && !failedDwg && String(request['path']).endsWith('.dwg')) {
            failedDwg = true
            respond.respond({ ok: false, error: 'dwg unsupported' })
            return
          }
          respond.respond({ ok: true, total: 2 })
          return
        }
        if (op === 'audit') {
          respond.respond({ ok: true, document_id: 5, bounds: BOUNDS })
          return
        }
        if (op === 'entities_create') {
          respond.respond({ ok: true, result: { created: Array.isArray(request['entities']) ? request['entities'].length : 0, handles: [] } })
          return
        }
        if (op === 'save') {
          writeFileSync(String(request['path']), '0\nSECTION\n')
          respond.respond({ ok: true, result: { saved: String(request['path']) } })
          return
        }
        if (op === 'plot') {
          if (options.plotFails === true) {
            respond.respond({ ok: false, error: 'plot exploded' })
            return
          }
          const layers = options.layersFor?.(request) ?? []
          writeFileSync(String(request['path']), pageSvg(layers, options.extraSvg, options.dashedStrokes === true))
          respond.respond({ ok: true, result: { path: String(request['path']), pages: 1, page_sizes: [[297, 210]] } })
          return
        }
        respond.respond({ ok: false, error: `unexpected op ${String(op)}` })
      }
      ctx.respond(options.banner ?? { ok: true, ready: true, version: '2026.53' })
      spec.signal?.addEventListener('abort', () => { close({ exitCode: null, signal: 'SIGTERM' }) }, { once: true })
      return {
        stdin,
        stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
        done,
        terminate() { close({ exitCode: 0, signal: null }) },
        waitForExit: () => Promise.resolve(true),
      }
    },
  }
  return { spawner, requests }
}

/** 仿 OpenCADStudio 出图的 A4 版式 SVG：白底 + 每个角色图层的 data-layer 分组。 */
function pageSvg(layers: readonly string[], extraSvg = '', dashed = false): string {
  const dash = dashed ? ' stroke-dasharray="1 1"' : ''
  const groups = layers.map((layer, index) =>
    `<g data-layer="${layer}"><path d="M ${String(30 + index * 10)} 30 L ${String(70 + index * 10)} 30" fill="none" stroke="#000000" stroke-width="0.5"${dash}/></g>`)
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
    '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>',
    ...groups,
    extraSvg,
    '</svg>',
  ].join('')
}

/** 从 entities_create 请求提取用到的图层集合（按首次出现）。 */
function requestedLayers(requests: readonly Record<string, unknown>[]): string[] {
  const create = requests.find(request => request['op'] === 'entities_create') as { entities?: { layer?: string }[] } | undefined
  const layers: string[] = []
  for (const entity of create?.entities ?? []) {
    if (typeof entity.layer === 'string' && !layers.includes(entity.layer)) layers.push(entity.layer)
  }
  return layers
}

/** 由 entities_create 请求回应生成的分层出图替身：出图 SVG 包含本次请求里的全部图层。 */
function echoLayersOcs(options: FakeOptions = {}): FakeOcs {
  let layers: string[] = []
  const base = fakeOcs({
    ...options,
    layersFor: () => layers,
  })
  const origSpawn = base.spawner.spawn.bind(base.spawner)
  base.spawner.spawn = (spec) => {
    const handle = origSpawn(spec)
    const stdin = handle.stdin
    // 记录 entities_create 的图层供随后的 plot 回写
    const onData = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        try {
          const request = JSON.parse(line) as { op?: string; entities?: { layer?: string }[] }
          if (request.op === 'entities_create') {
            const seen: string[] = []
            for (const entity of request.entities ?? []) {
              if (typeof entity.layer === 'string' && !seen.includes(entity.layer)) seen.push(entity.layer)
            }
            layers = seen
          }
        } catch (error) {
          // 非 JSON 行留给运行时读取器报错；这里只负责从合法请求回声图层。
          void error
        }
      }
    }
    stdin?.on('data', onData)
    return handle
  }
  return base
}

function stubExport(): ExportFigurePort {
  return async (spec) => {
    writeFileSync(spec.outcomePath, 'PNG')
    return { ok: true }
  }
}

type DraftResult = {
  isError?: boolean
  value?: {
    revision: number
    status: string
    svg_path: string
    preview_path: string
    svg_digest: string
    dxf_path?: string
    findings: { check: string; severity: string; message: string; notAssessed?: boolean }[]
    warnings: string[]
  }
  content: { type: string; text?: string }[]
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

async function ctxWith(deps: DraftPatentFigureDeps): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createDraftPatentFigureTool(deps))
  return ctx
}

async function runDraft(ctx: Context, argumentsValue: Record<string, unknown>, callId = 'ocs'): Promise<DraftResult> {
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name: 'draft_patent_figure',
    arguments: argumentsValue,
  })
  return result as DraftResult
}

/** 工装：建临时案卷目录与带 OCS 端口的上下文。 */
async function setup(options: { fake?: FakeOcs; noOcs?: boolean; deps?: Partial<DraftPatentFigureDeps> } = {}): Promise<{
  root: string
  caseDir: string
  fake: FakeOcs
  ctx: Context
  cleanup: () => void
}> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-draft-ocs-'))
  const caseDir = join(root, 'case-1')
  mkdirSync(caseDir, { recursive: true })
  const fake = options.fake ?? echoLayersOcs()
  const ocs: DraftOcsPort | undefined = options.noOcs === true
    ? undefined
    : { subprocess: fake.spawner, executable: EXECUTABLE, renderTimeoutMs: 5000 }
  const ctx = await ctxWith({
    cwd: root,
    workRoot: root,
    exportFigure: stubExport(),
    ...(ocs === undefined ? {} : { ocs }),
    ...options.deps,
  })
  return { root, caseDir, fake, ctx, cleanup: () => { rmSync(root, { recursive: true, force: true }) } }
}

function ocsRenderer(): DraftRendererEntry {
  const entry = DRAFT_RENDERERS.find(item => item.id === 'ocs-drawing')
  if (entry === undefined) throw new Error('missing ocs renderer')
  return entry
}

function ocsRequest(overrides: Partial<DraftRenderRequest> = {}): DraftRenderRequest {
  return {
    typeId: 'mechanical.section',
    input: { entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }] },
    caseDir: '/tmp',
    outputs: { svgPath: '/tmp/fig.svg', dxfPath: '/tmp/fig.dxf' },
    captionFontMm: 3.5,
    ...overrides,
  }
}

async function renderErrorOf(entry: DraftRendererEntry, request: DraftRenderRequest): Promise<unknown> {
  try {
    await entry.render(request)
  } catch (error) {
    return error
  }
  throw new Error('expected rejection')
}

const SECTION_ENTITIES = [
  { type: 'polyline', role: 'ink', points: [[0, 0], [100, 0], [100, 60], [0, 60]], closed: true },
  { type: 'hatch', role: 'hatch', boundary: [[10, 10], [40, 10], [40, 30], [10, 30]], pattern: 'ANSI31' },
  { type: 'line', role: 'leader', from: [10, 45], to: [30, 45] },
  { type: 'text', role: 'numeral', text: '1', at: [32, 44], heightMm: 4 },
  { type: 'line', role: 'centerline', from: [-5, 30], to: [105, 30] },
]

describe('draft_patent_figure with Open CAD Studio drawing', () => {
  it('draws a mechanical.section OCS input, writes DXF and A4 page, and reports clean findings', async () => {
    const { root, caseDir, fake, ctx, cleanup } = await setup()
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: SECTION_ENTITIES },
      })
      if (result.isError === true) throw new Error(text(result))
      const value = result.value as NonNullable<DraftResult['value']>
      expect(value.revision).toBe(1)
      expect(value.status).toBe('draft')
      expect(value.dxf_path).toBe(join('case-1', 'figure-drafts', 'fig-1.dxf'))
      expect(existsSync(join(root, value.svg_path))).toBe(true)
      expect(existsSync(join(caseDir, 'figure-drafts', 'fig-1.dxf'))).toBe(true)
      const svg = readFileSync(join(root, value.svg_path), 'utf8')
      expect(svg).not.toContain('<text')
      for (const layer of ['DSH-INK', 'DSH-HATCH', 'DSH-LEADER', 'DSH-NUMERAL', 'DSH-CENTERLINE', 'DSH-CAPTION']) {
        expect(svg).toContain(`data-layer="${layer}"`)
      }
      expect(value.findings.filter(finding => finding.severity === 'error')).toEqual([])
      expect(value.findings.filter(finding => finding.notAssessed === true)).toEqual([])
      expect(requestedLayers(fake.requests)).toEqual(['DSH-INK', 'DSH-HATCH', 'DSH-LEADER', 'DSH-NUMERAL', 'DSH-CENTERLINE', 'DSH-CAPTION'])
      const create = fake.requests.find(request => request['op'] === 'entities_create') as { entities: { type: string; value?: string; layer: string; position?: number[] }[] }
      const caption = create.entities.find(entity => entity.layer === 'DSH-CAPTION')
      expect(caption).toMatchObject({ type: 'Text', value: '图1' })
      // 图号在图形包围盒下方（WCS：y = minY - 间距 3 - 字高 4）
      expect(caption?.position?.[1]).toBeCloseTo(-7, 5)
      const stored = await readFigureDraftFile(caseDir, 1)
      expect(stored?.revision).toBe(1)
      expect(stored?.svgDigest).toBe(value.svg_digest)
      expect(stored?.input).toEqual({ entities: SECTION_ENTITIES })
    } finally {
      cleanup()
    }
  })

  it('lowers electrical.circuit and mechanical.plot with their allowed role sets', async () => {
    for (const [typeId, entities] of [
      ['electrical.circuit', [
        { type: 'polyline', role: 'ink', points: [[0, 0], [40, 0], [40, 20], [0, 20]], closed: true },
        { type: 'line', role: 'leader', from: [40, 10], to: [55, 10] },
        { type: 'text', role: 'numeral', text: '1', at: [57, 9], heightMm: 4 },
      ]],
      ['mechanical.plot', [
        { type: 'polyline', role: 'ink', points: [[0, 0], [0, 40], [60, 0]] },
        { type: 'line', role: 'leader', from: [10, 30], to: [25, 30] },
        { type: 'text', role: 'annotation', text: 'A', at: [27, 29], heightMm: 4 },
      ]],
    ] as const) {
      const { fake, ctx, cleanup } = await setup()
      try {
        const result = await runDraft(ctx, {
          case_id: 'case-1',
          figure_number: 1,
          type_id: typeId,
          figure_input: { entities },
        })
        if (result.isError === true) throw new Error(`${typeId}: ${text(result)}`)
        const value = result.value as NonNullable<DraftResult['value']>
        expect(value.revision).toBe(1)
        expect(value.findings.filter(finding => finding.severity === 'error')).toEqual([])
        expect(requestedLayers(fake.requests)).toContain('DSH-INK')
        expect(requestedLayers(fake.requests)).toContain('DSH-CAPTION')
      } finally {
        cleanup()
      }
    }
  })

  it('rejects roles outside the figure type rule table', async () => {
    const { ctx, cleanup } = await setup()
    try {
      const circuit = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'electrical.circuit',
        figure_input: { entities: [
          { type: 'polyline', role: 'ink', points: [[0, 0], [10, 0], [10, 10]], closed: true },
          { type: 'hatch', role: 'hatch', boundary: [[0, 0], [5, 0], [5, 5]] },
        ] },
      })
      expect(circuit.isError).toBe(true)
      expect(text(circuit)).toContain('不接受角色 hatch')
      const plot = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.plot',
        figure_input: { entities: [
          { type: 'polyline', role: 'ink', points: [[0, 0], [10, 0], [10, 10]], closed: true },
          { type: 'line', role: 'centerline', from: [0, 0], to: [10, 0] },
        ] },
      })
      expect(plot.isError).toBe(true)
      expect(text(plot)).toContain('不接受角色 centerline')
      const noInk = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [{ type: 'line', role: 'leader', from: [0, 0], to: [5, 5] }] },
      })
      expect(noInk.isError).toBe(true)
      expect(text(noInk)).toContain('至少需要一项 ink')
    } finally {
      cleanup()
    }
  })

  it('opens a customer base drawing in the case directory and draws over it', async () => {
    const { caseDir, fake, ctx, cleanup } = await setup()
    try {
      writeFileSync(join(caseDir, 'base.dxf'), '0\nSECTION\n')
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: {
          base_drawing_path: 'base.dxf',
          entities: [
            { type: 'line', role: 'leader', from: [10, 10], to: [30, 10] },
            { type: 'text', role: 'numeral', text: '2', at: [32, 9], heightMm: 4 },
          ],
        },
      })
      if (result.isError === true) throw new Error(text(result))
      expect(fake.requests[0]).toMatchObject({ op: 'open', path: join(caseDir, 'base.dxf') })
      expect(result.value?.dxf_path).toBe(join('case-1', 'figure-drafts', 'fig-1.dxf'))
    } finally {
      cleanup()
    }
  })

  it('rejects base drawings outside the case directory, with the wrong extension, or missing', async () => {
    const { root, caseDir, ctx, cleanup } = await setup()
    try {
      writeFileSync(join(root, 'outside.dxf'), 'DXF')
      writeFileSync(join(caseDir, 'notes.txt'), 'text')
      const entities = [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }]
      for (const base of ['../outside.dxf', 'notes.txt', 'missing.dxf']) {
        const result = await runDraft(ctx, {
          case_id: 'case-1',
          figure_number: 1,
          type_id: 'mechanical.section',
          figure_input: { base_drawing_path: base, entities },
        })
        expect(result.isError, base).toBe(true)
        expect(text(result)).toContain('base_drawing_path')
      }
    } finally {
      cleanup()
    }
  })

  it('reports setup_required when the OCS port is missing or the version is not pinned', async () => {
    const noPort = await setup({ noOcs: true })
    try {
      const result = await runDraft(noPort.ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('subprocess')
    } finally {
      noPort.cleanup()
    }
    const wrongVersion = await setup({ fake: fakeOcs({ banner: { ok: true, ready: true, version: '2025.10' } }) })
    try {
      const result = await runDraft(wrongVersion.ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('2025.10')
    } finally {
      wrongVersion.cleanup()
    }
  })

  it('reports invalid OCS input and port render failures', async () => {
    const { ctx, cleanup } = await setup()
    try {
      const notArray = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: 'nope' },
      })
      expect(notArray.isError).toBe(true)
      expect(text(notArray)).toContain('entities 数组')
      const empty = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [] },
      })
      expect(empty.isError).toBe(true)
      expect(text(empty)).toContain('至少需要一项')
    } finally {
      cleanup()
    }
    const failing = await setup({ fake: fakeOcs({ plotFails: true }) })
    try {
      const result = await runDraft(failing.ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }] },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('plot 失败')
      expect(await readFigureDraftFile(failing.caseDir, 1)).toBeUndefined()
    } finally {
      failing.cleanup()
    }
  })

  it('rejects non-string or blank base_drawing_path values', async () => {
    const { ctx, cleanup } = await setup()
    try {
      for (const base of [42, '   ']) {
        const result = await runDraft(ctx, {
          case_id: 'case-1',
          figure_number: 1,
          type_id: 'mechanical.section',
          figure_input: {
            base_drawing_path: base,
            entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }],
          },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('base_drawing_path 必须是非空路径字符串')
      }
    } finally {
      cleanup()
    }
  })

  it('reports DXF fallback warnings when a customer DWG base must be exported first', async () => {
    const { caseDir, ctx, cleanup } = await setup({ fake: echoLayersOcs({ openDwgFailsOnce: true }) })
    try {
      writeFileSync(join(caseDir, 'base.dwg'), 'DWG')
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: {
          base_drawing_path: 'base.dwg',
          entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }],
        },
      })
      if (result.isError === true) throw new Error(text(result))
      expect(result.value?.warnings).toContain('客户底图经 --export 临时 DXF 回退打开')
    } finally {
      cleanup()
    }
  })

  it('renders drafts whose strokes are excluded from width measurement', async () => {
    const { ctx, cleanup } = await setup({ fake: echoLayersOcs({ dashedStrokes: true }) })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: SECTION_ENTITIES },
      })
      if (result.isError === true) throw new Error(text(result))
      expect(result.value?.revision).toBe(1)
    } finally {
      cleanup()
    }
  })

  it('reports unmeasured facts as notAssessed info findings', async () => {
    const manyOutlines = Array.from({ length: 201 }, (_, index) =>
      `<path d="M ${String(20 + index * 0.1)} 20 L 25 20 L 25 25 Z" fill="none" stroke="#000000" stroke-width="0.5"/>`).join('')
    const { ctx, cleanup } = await setup({ fake: echoLayersOcs({ extraSvg: manyOutlines }) })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: SECTION_ENTITIES },
      })
      if (result.isError === true) throw new Error(text(result))
      const notMeasured = result.value?.findings.find(finding => finding.check === 'not-measured')
      expect(notMeasured).toMatchObject({ severity: 'info', notAssessed: true })
    } finally {
      cleanup()
    }
  })

  it('renders directly through the OCS renderer with a minimal port and classifies renderer failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-draft-ocs-direct-'))
    vi.stubEnv('DSH_OPEN_CAD_STUDIO', EXECUTABLE)
    try {
      const entry = ocsRenderer()
      const product = await entry.render(ocsRequest({
        ocs: { subprocess: echoLayersOcs().spawner },
        caseDir: dir,
        outputs: { svgPath: join(dir, 'fig.svg'), dxfPath: join(dir, 'fig.dxf') },
      }))
      expect(product.kind).toBe('page')

      const unregistered = await renderErrorOf(entry, ocsRequest({ typeId: 'software.sequence' }))
      expect(unregistered).toBeInstanceOf(DraftRenderError)
      expect((unregistered as DraftRenderError).message).toContain('尚未登记 OCS 绘制规则')

      const throwingEntity: OcsDrawingEntity = Object.defineProperty({ type: 'line', role: 'ink' }, 'role', {
        get() {
          throw new Error('entity boom')
        },
      }) as OcsDrawingEntity
      const boom = await renderErrorOf(entry, ocsRequest({ input: { entities: [throwingEntity] } }))
      expect(boom).toBeInstanceOf(Error)
      expect((boom as Error).message).toBe('entity boom')

      let typeReads = 0
      const fragile: OcsDrawingEntity = {
        role: 'ink',
        get type(): string {
          typeReads += 1
          return typeReads >= 2 ? 'spline' : 'line'
        },
        from: [0, 0],
        to: [10, 0],
      } as OcsDrawingEntity
      const fragileOutcome = await renderErrorOf(entry, ocsRequest({
        input: { entities: [fragile] },
        ocs: { subprocess: echoLayersOcs().spawner },
      }))
      expect(fragileOutcome).toBeInstanceOf(DraftRenderError)
      expect((fragileOutcome as DraftRenderError).code).toBe('invalid-input')
      expect((fragileOutcome as DraftRenderError).message).toContain('不是受支持的图元类型')

      const controller = new AbortController()
      controller.abort()
      const aborted = await renderErrorOf(entry, ocsRequest({
        ocs: {
          subprocess: {
            spawn() {
              throw new Error('must not spawn')
            },
          },
        },
        signal: controller.signal,
      }))
      expect(aborted).toBeInstanceOf(DraftRenderError)
      expect((aborted as DraftRenderError).code).toBe('aborted')
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
