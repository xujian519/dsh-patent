import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { resolveNodeTypes } from '@deepseek-ai/dsh-patent-knowledge'
import * as tool from '../src/index.ts'
import { buildImageGateResolver } from '../src/index.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

function exec(ctx: Context, name: string, args: unknown, label: string, agent?: ToolExecutionInput['agent']) {
  return executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(label),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent },
  })
}

/** A call whose session working directory is the given case. */
function agentAt(cwd: string): ToolExecutionInput['agent'] {
  return {
    model: { current: () => undefined },
    session: { id: 'test-session', header: { cwd }, append: () => undefined },
  } as never
}

/** The catalog harness publishes a workspace root; production no longer guesses the process directory. */
function publishWorkspace(ctx: Context, workspaceRoot = process.cwd()): void {
  const key: string = 'sandboxPolicy'
  ctx.provide(key, { workspaceRoot })
}

async function mounted(
  config: Record<string, unknown>,
  workspaceRoot: string | false = process.cwd(),
): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  if (workspaceRoot !== false) publishWorkspace(ctx, workspaceRoot)
  await ctx.plugin(tool, { workflowStageBudget: 32, ...config })
  return ctx
}

/** Minimal knowledge.db satisfying the KgStore schema introspection (kg_nodes/kg_edges). */
function createKgDb(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE kg_nodes (id TEXT, node_type TEXT, name TEXT, title TEXT, content TEXT, law_refs TEXT, source TEXT, full_ref TEXT, chapter TEXT, article_number TEXT)',
  )
  db.exec('CREATE TABLE kg_edges (source_id TEXT, target_id TEXT, relation TEXT)')
  db.close()
}

let temp: string | undefined

afterEach(async () => {
  if (temp !== undefined) {
    await rm(temp, { recursive: true, force: true })
    temp = undefined
  }
})

describe('patent-tools plugin wiring', () => {
  it('resolves Config provider/model into the model port and uses it', async () => {
    // No llm service on this context: the resolved route still builds the
    // fail-loud stub port, whose stream throws setup_required on first use.
    const ctx = await mounted({ provider: 'p', model: 'm' })
    const result = await exec(ctx, 'claim_chart_build', { mode: 'invalidity', claim_text: 'c', targets: [] }, 'w-1')
    expect(result.isError).toBe(true)
  })

  it('passes Config maxTokens into the model port', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('llm', {
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { workflowStageBudget: 32, provider: 'p', model: 'm', maxTokens: 128 })
    const result = await exec(ctx, 'claim_chart_build', { mode: 'invalidity', claim_text: 'c', targets: [] }, 'w-2')
    expect(result.isError).toBe(true)
  })

  it('uses the Config imageModel override for the figure route', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-route-'))
    const ctx = await mounted({
      provider: 'p',
      model: 'm',
      imageModel: { provider: 'img-p', model: 'img-m' },
    }, temp)
    const routes: { provider: string; model: string }[] = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string }) {
        routes.push({ provider: options.provider, model: options.model })
        yield { type: 'text-delta', text: JSON.stringify({ figure_type: 'structure', overall_description: '结构', components: [{ ref_number: '1', name: '壳体', kind: 'mechanical', description: '外壳' }], connections: [], figure_description: '图1', warnings: [] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    ctx.provide('attachments', {
      saveImage: async () => ({
        attachmentId: AttachmentId('sha256:feed'),
        mediaType: 'image/png' as const,
        bytes: 10,
        width: 1,
        height: 1,
      }),
    })
    const imagePath = join(temp, 'fig1.png')
    await writeFile(imagePath, 'fake-image')
    const result = await exec(ctx, 'analyze_patent_figure', { image_path: imagePath, figure_number: 1 }, 'w-route', agentAt(temp))
    expect(result.isError).toBe(false)
    expect(routes).toEqual([{ provider: 'img-p', model: 'img-m' }])
  })

  it('rejects a half-configured imageModel at load instead of falling back to the main route', async () => {
    await expect(mounted({ imageModel: { provider: 'img-p' } })).rejects.toThrow(/imageModel/)
    await expect(mounted({ imageModel: { model: 'img-m' } })).rejects.toThrow(/imageModel/)
  })

  it('builds the image-capability resolver when the llm declares resolveModelInfo', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text'] }) })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { workflowStageBudget: 32 })
    expect(ctx.tools.getAll().map(s => s.name)).toContain('analyze_patent_figure')
  })

  it('resolves declared modalities through the built image-gate resolver', async () => {
    const ctx = trackContext(new Context())
    ctx.provide('llm', {
      resolveModelInfo: async (provider: string, model: string) => ({
        inputModalities: provider === 'p' && model === 'm' ? (['text', 'image'] as const) : ([] as const),
      }),
    })
    const resolver = buildImageGateResolver(ctx)
    expect(resolver).toBeDefined()
    await expect(resolver!('p', 'm')).resolves.toEqual(['text', 'image'])
    await expect(resolver!('p', 'other')).resolves.toEqual([])
  })

  it('returns undefined from the gate resolver without an llm capability source', () => {
    expect(buildImageGateResolver(trackContext(new Context()))).toBeUndefined()
  })

  it('wires the knowledge tools from ctx.patentKnowledge with a present db', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-kg-'))
    createKgDb(join(temp, 'query.db'))
    await mkdir(join(temp, 'wiki'))
    await writeFile(join(temp, 'wiki', 'a.md'), '卡片A')
    const queryDbPath = join(temp, 'query.db')
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const wikiCalls: string[] = []
    const kgCalls: string[] = []
    ctx.provide('patentKnowledge', {
      paths: { wikiDir: join(temp, 'wiki'), queryDbPath },
      caseLawSearch: () => [],
      corpusInfo: () => ({ dbPath: queryDbPath, fileModifiedAt: new Date(0).toISOString() }),
      wikiCardsIn: () => {
        wikiCalls.push('search')
        return [{ id: 'a', title: '卡片A', relativePath: 'a.md' }]
      },
      wikiContext: () => {
        wikiCalls.push('context')
        return '卡片A'
      },
      kgSearch: () => {
        kgCalls.push('search')
        return []
      },
      kgGetNode: (id: string) => {
        kgCalls.push(`get:${id}`)
        return { id, nodeType: 'Concept', name: '创造性' }
      },
      kgSimilarNodes: () => {
        kgCalls.push('similar')
        return []
      },
      kgNeighbors: (_id: string, relation?: string) => {
        kgCalls.push(`neighbors:${relation ?? ''}`)
        return []
      },
      kgListByType: () => {
        kgCalls.push('list')
        return []
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { workflowStageBudget: 32 })

    const caseResult = await exec(ctx, 'patent_case_search', { query: '创造性' }, 'w-3')
    expect(caseResult.isError).toBe(false)
    const wikiResult = await exec(ctx, 'patent_wiki_search', { query: 'a', include_body: true }, 'w-4')
    expect(wikiResult.isError).toBe(false)
    expect(wikiCalls).toEqual(['search', 'context'])

    // The KG tool reads the service through the wiring facade in all three modes.
    expect((await exec(ctx, 'patent_kg_query', { query: '创造性' }, 'w-5')).isError).toBe(false)
    expect(kgCalls).toEqual(['search'])
    kgCalls.length = 0

    expect((await exec(ctx, 'patent_kg_query', { id: 'kg:n1' }, 'w-6')).isError).toBe(false)
    expect(kgCalls).toEqual([
      'get:kg:n1',
      'similar',
      'neighbors:CITES',
      'neighbors:CITES_EVIDENCE',
      'neighbors:APPLIES_LAW',
      'neighbors:CITES_LAW',
      'neighbors:FREQUENTLY_CITES',
      'neighbors:REFERENCES',
    ])
    kgCalls.length = 0

    expect((await exec(ctx, 'patent_kg_query', { node_type: 'Concept' }, 'w-7')).isError).toBe(false)
    // Browse mode lists once per expanded node type; the alias table decides the count.
    expect(kgCalls).toEqual(resolveNodeTypes('Concept').map(() => 'list'))
  })

  it('keeps the kg tool dbPath-only when the knowledge db is absent', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-kg-'))
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('patentKnowledge', {
      paths: { wikiDir: join(temp, 'wiki'), queryDbPath: join(temp, 'missing.db') },
      caseLawSearch: () => [],
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { workflowStageBudget: 32 })
    const result = await exec(ctx, 'patent_kg_query', { query: 'x' }, 'w-5')
    expect(result.isError).toBe(true)
  })

  it('serves search_patent_figure from the default (absent) figure index', async () => {
    // Config.figureIndexFile is unset, so the index is <workspace>/.sati/figures-index.json.
    // This mount publishes the process directory as that workspace, and the file is absent.
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-case-'))
    await writeFile(join(temp, '_matter-log.md'), '')
    const ctx = await mounted({})
    const result = await exec(ctx, 'search_patent_figure', { query: 'x' }, 'w-6', agentAt(temp))
    expect(result.isError).toBe(false)
  })

  it('persists analyze_patent_figure results into Config.figureIndexFile', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-fig-'))
    const indexFile = join(temp, 'figures-index.json')
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('llm', {
      stream: async function* () {
        yield { type: 'text-delta', text: JSON.stringify({ figure_type: 'structure', overall_description: '结构', components: [{ ref_number: '1', name: '壳体', kind: 'mechanical', description: '外壳' }], connections: [], figure_description: '图1', warnings: [] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    ctx.provide('attachments', {
      saveImage: async () => ({
        attachmentId: AttachmentId('sha256:feed'),
        mediaType: 'image/png' as const,
        bytes: 10,
        width: 1,
        height: 1,
      }),
    })
    ctx.provide('sandboxPolicy', { workspaceRoot: temp })
    await ctx.plugin(tool, { workflowStageBudget: 32, figureIndexFile: indexFile, provider: 'p', model: 'm' })
    await writeFile(join(temp, '_matter-log.md'), '')
    const imagePath = join(temp, 'fig1.png')
    await writeFile(imagePath, 'fake-image')
    const analyzeResult = await exec(ctx, 'analyze_patent_figure', { image_path: imagePath, figure_number: 1 }, 'w-6a', agentAt(temp))
    expect(analyzeResult.isError).toBe(false)
    const searchResult = await exec(ctx, 'search_patent_figure', { query: '壳体' }, 'w-6b', agentAt(temp))
    expect(searchResult.isError).toBe(false)
    if (searchResult.isError) throw new Error('expected success')
    expect(JSON.stringify(searchResult.content)).toContain('壳体')
  })

  it('selects the two-step analysis engine from Config.figureAnalysisMode', async () => {
    // Config.figureAnalysisMode="two-step" → 组合点注入 TwoStepModelEngine：
    // 第一次调用返回结构抽取 JSON，第二次返回说明文字，最终结果反映第二步。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-2step-'))
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    let call = 0
    ctx.provide('llm', {
      stream: async function* () {
        call++
        yield {
          type: 'text-delta',
          text: call === 1
            ? JSON.stringify({
              figure_type: 'structure',
              overall_description: '整体结构',
              confidence: 0.9,
              components: [{ ref_number: '1', name: '壳体', kind: 'mechanical', description: '外壳' }],
              connections: [],
              warnings: [],
            })
            : '图1是本发明实施例提供的装置的结构示意图；图中：1-壳体；',
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    ctx.provide('attachments', {
      saveImage: async () => ({
        attachmentId: AttachmentId('sha256:feed'),
        mediaType: 'image/png' as const,
        bytes: 10,
        width: 1,
        height: 1,
      }),
    })
    ctx.provide('sandboxPolicy', { workspaceRoot: temp })
    await ctx.plugin(tool, {
      workflowStageBudget: 32,
      figureAnalysisMode: 'two-step',
      figureIndexFile: join(temp, 'figures-index.json'),
      provider: 'p',
      model: 'm',
    })
    const imagePath = join(temp, 'fig1.png')
    await writeFile(imagePath, 'fake-image')
    const result = await exec(ctx, 'analyze_patent_figure', { image_path: imagePath, figure_number: 1 }, 'w-6c')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(call).toBe(2)
    expect(JSON.stringify(result.content)).toContain('图1是本发明实施例提供的装置的结构示意图')
  })

  it('resolves Config.chemistryIndexFile against the workspace root and fails loud without one', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-chem-'))
    // 四个路径都是绝对路径，只有 chemistryIndexFile 是相对值：没有工作区根时，
    // 加载失败必须点名这个配置键；忽略该键会让插件静默加载成功。
    await expect(mounted({
      noteDir: join(temp, 'notes'),
      figureOutputDir: join(temp, 'figs'),
      figureIndexFile: join(temp, 'figures-index.json'),
      figureNumeralsFile: join(temp, 'figure-numerals.json'),
      chemistryIndexFile: 'chem-index.json',
    }, false)).rejects.toThrow(/chemistryIndexFile/)
  })

  it('keeps patent_pdf_download registered without a patent-data service', async () => {
    // The runner resolves ctx.patentData per call: a host without the service
    // continues on the browser-free scrape channel instead of failing the batch,
    // so registration no longer depends on the service being present at apply.
    const ctx = await mounted({})
    expect(ctx.tools.getAll().map(s => s.name)).toContain('patent_pdf_download')
  })

  it('wires knowledge_note_save to the file writer under Config.noteDir', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-notes-'))
    const ctx = await mounted({ noteDir: temp })
    const first = await exec(ctx, 'knowledge_note_save', { title: 't', content: 'c' }, 'w-8')
    expect(first.isError).toBe(false)
    const second = await exec(ctx, 'knowledge_note_save', { title: 't', content: 'c' }, 'w-9')
    expect(second.isError).toBe(false)
    const files = (await import('node:fs/promises')).readdir
    expect((await files(temp)).filter(f => f.endsWith('.json')).length).toBe(1)
  })

  it('wires patent_pdf_download to the ego session when patentData is provided', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-pdf-'))
    await writeFile(join(temp, 'US1A.pdf'), '%PDF-1.4 ' + 'x'.repeat(600))
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('patentData', {
      // 本部署未启用 CNIPR 段：createCniprChannel() 返回 undefined。
      createCniprChannel: () => undefined,
      createEgoSession: () => ({
        checkAvailability: () => ({ ok: true }),
        runScript: async () => ({
          output: 'EGO_DOWNLOAD:{"items":[{"patent":"US1A","status":"ok","path":"' + join(temp!, 'US1A.pdf') + '"}]}',
          exitCode: 0,
          timedOut: false,
        }),
        extractTaggedJson: (output: string, tag: string) => {
          const prefix = `EGO_${tag}:`
          const idx = output.indexOf(prefix)
          if (idx < 0) return null
          return JSON.parse(output.slice(idx + prefix.length)) as unknown
        },
      }),
    })
    publishWorkspace(ctx, temp)
    await ctx.plugin(tool, { workflowStageBudget: 32 })
    const result = await exec(ctx, 'patent_pdf_download', { patents: ['US1A'], outputDir: '.' }, 'w-10', agentAt(temp))
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(JSON.stringify(result.content)).toContain('下载完成：1/1 成功')
  })

  it('resolves the PatSnap fallback through the late-bound patentData lookup', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-pdf-fallback-'))
    let lookups = 0
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('patentData', {
      createCniprChannel: () => undefined,
      // 本部署未启用 PatSnap 段：解析器拿到 undefined 后把首次失败原样保留。
      createPatsnapChannel: () => {
        lookups += 1
        return undefined
      },
      createEgoSession: () => ({
        checkAvailability: () => ({ ok: true }),
        runScript: async () => ({
          output: 'EGO_DOWNLOAD:{"items":[{"patent":"US1A","status":"fallback","error":"页面没有 PDF 链接"}]}',
          exitCode: 0,
          timedOut: false,
        }),
        extractTaggedJson: (output: string, tag: string): unknown => {
          const prefix = `EGO_${tag}:`
          const idx = output.indexOf(prefix)
          if (idx < 0) return null
          return JSON.parse(output.slice(idx + prefix.length))
        },
      }),
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { workflowStageBudget: 32 })
    // 传 '.' 让输出目录解析为进程工作目录本身；本用例的条目最终失败，不会落盘。
    const result = await exec(ctx, 'patent_pdf_download', { patents: ['US1A'], outputDir: '.' }, 'w-10b')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(lookups).toBe(1)
    expect(JSON.stringify(result.content)).toContain('页面没有 PDF 链接')
  })

  it('renders generate_patent_figure through the bundled WASM engine without a subprocess service', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-wasm-'))
    const ctx = await mounted({
      figureOutputDir: join(temp, 'figs'),
      figureIndexFile: join(temp, 'figures-index.json'),
      figureNumeralsFile: join(temp, 'figure-numerals.json'),
    })
    const result = await exec(ctx, 'generate_patent_figure', {
      figure_type: 'flowchart',
      steps: [{ id: 's1', label: '接收输入', next: [] }],
      format: 'svg',
      persist_index: false,
    }, 'w-11')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(JSON.stringify(result.content)).toContain('已生成专利附图')
    const svg = await readFile(join(temp, 'figs', 'fig1.svg'), 'utf8')
    expect(svg).toContain('<svg')
  })

  it('wires the numeral table so a declared family continues numerals across generations', async () => {
    // figure_family 续号走真实接线：gen1 把标号写进作用域标号表，gen2 从表读回并沿用。
    // 标号表文件显式指向临时目录，否则会落到工作区根的 .sati/。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-family-'))
    const ctx = await mounted({
      figureOutputDir: join(temp, 'figs'),
      figureIndexFile: join(temp, 'figures-index.json'),
      figureNumeralsFile: join(temp, 'figure-numerals.json'),
    })
    const gen1 = await exec(ctx, 'generate_patent_figure', {
      blocks: [{ id: 'sensor', label: '温度传感器' }, { id: 'controller', label: '控制器' }],
      figure_family: 'acme',
      persist_index: true,
    }, 'w-13')
    expect(gen1.isError).toBe(false)
    const gen2 = await exec(ctx, 'generate_patent_figure', {
      figure_number: 2,
      figure_count: 2,
      blocks: [{ id: 'controller', label: '控制器' }],
      figure_family: 'acme',
      persist_index: true,
    }, 'w-14')
    expect(gen2.isError).toBe(false)
    if (gen2.isError) throw new Error('expected success')
    // gen2 的控制器沿用 gen1 分配的 102（跨图同件同号），报警器之类新组件另起本图系列。
    expect(JSON.stringify(gen2.content)).toContain('102-控制器')
  })

  it('wires the numeral table into add_patent_figure_references', async () => {
    // 带 figure_family 时标注工具先读表补全、再登记本次给出的标号，两个注入端口都要经过。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-annotate-'))
    const ctx = await mounted({
      figureOutputDir: join(temp, 'figs'),
      figureIndexFile: join(temp, 'figures-index.json'),
      figureNumeralsFile: join(temp, 'figure-numerals.json'),
    }, temp)
    const svg = join(temp, 'src.svg')
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"><text>壳体</text></svg>')
    const result = await exec(ctx, 'add_patent_figure_references', {
      svg_path: svg,
      references: [{ label: '壳体', numeral: '10' }],
      figure_family: 'acme',
    }, 'w-15')

    expect(result.isError).toBe(false)
    const stored = JSON.parse(await readFile(join(temp, 'figure-numerals.json'), 'utf8')) as {
      entries: { scope: string; numerals: { componentId: string }[] }[]
    }
    expect(stored.entries[0]?.scope).toBe('acme')
    expect(stored.entries[0]?.numerals.map(item => item.componentId)).toEqual(['壳体'])
  })

  it('wires the resolved figure style into generate_structure_figure before rendering', async () => {
    // 结构线稿的体例回调在 render 之前执行；宿主没有 subprocess 时随后以 setup_required 结束。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-structure-style-'))
    const model = join(temp, 'part.step')
    await writeFile(model, 'ISO-10303-21;')
    const ctx = await mounted({
      structureFigureEnabled: true,
      structureFigureViews: ['iso'],
      figureOutputDir: join(temp, 'figs'),
    })
    const result = await exec(ctx, 'generate_structure_figure', {
      model_path: model,
      persist_index: false,
    }, 'w-16')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('FreeCAD')
  })

  it('routes figureRenderer="cli" to the dot CLI and fails loud without the subprocess service', async () => {
    // 显式输出目录：本用例验证缺 subprocess，不走案卷目录解析。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-cli-'))
    const ctx = await mounted({ figureRenderer: 'cli', figureOutputDir: join(temp, 'figs') })
    const result = await exec(ctx, 'generate_patent_figure', {
      figure_type: 'flowchart',
      steps: [{ id: 's1', label: '接收输入', next: [] }],
      persist_index: false,
    }, 'w-12')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('subprocess 服务不可用')
  })

  it('routes png through the cli fallback and fails loud without a subprocess service', async () => {
    // 显式输出目录：本用例验证 png 回退 CLI 时缺 subprocess，不走案卷目录解析。
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-tools-png-'))
    const ctx = await mounted({ figureOutputDir: join(temp, 'figs') })
    const result = await exec(ctx, 'generate_patent_figure', {
      figure_type: 'flowchart',
      steps: [{ id: 's1', label: '接收输入', next: [] }],
      format: 'png',
      persist_index: false,
    }, 'w-13')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('subprocess 服务不可用')
  })
})
