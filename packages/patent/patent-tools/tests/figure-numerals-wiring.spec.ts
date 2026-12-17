import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { GraphvizRenderOutcome, GraphvizRenderSpec } from '../src/figure/graphviz-renderer.ts'
import { DotBuildError } from '../src/figure/dot-builder.ts'
import {
  allocateNumerals,
  loadNumerals,
  mergeNumerals,
  NumeralAllocationError,
  numeralAllocationDigest,
} from '../src/figure/numeral-store.ts'
import type { FigureNumeralItem, NumeralAllocationOptions, NumeralAllocationRequest } from '../src/figure/numeral-store.ts'
import { allocateFigureNumerals } from '../src/tool/figure-run.ts'
import { resolveFamilySeeds } from '../src/tool/figure-input.ts'
import { createGeneratePatentFigureTool } from '../src/tool/generate-patent-figure.ts'
import { createAddPatentFigureReferencesTool } from '../src/tool/add-patent-figure-references.ts'
import { validateSpecification } from '../src/tool/validate-specification.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

const NUMERAL_SOURCE = pathToFileURL(fileURLToPath(new URL('../src/figure/numeral-store.ts', import.meta.url))).href
const REPOSITORY = fileURLToPath(new URL('../../../../', import.meta.url))
const TSCONFIG = join(REPOSITORY, 'tsconfig.base.json')

/**
 * 子进程只做一件事：报告就绪、等一行 stdin、原子分配自己那个部件并输出结果。
 * 两个进程同时就绪后再放行，才能保证它们的分配窗口重叠。
 */
const ALLOCATOR_SOURCE = `
import { allocateNumerals } from ${JSON.stringify(NUMERAL_SOURCE)}

const [file, scope, componentId, label] = process.argv.slice(2)
process.stdout.write('ready\\n')
await new Promise(resolve => { process.stdin.once('data', resolve) })
const result = await allocateNumerals(file, scope, [{ componentId, label }])
process.stdout.write(JSON.stringify({ assignments: result.assignments, digest: result.digest }) + '\\n')
`

const children: ChildProcessWithoutNullStreams[] = []
const scriptDirectories: string[] = []
let allocatorScript: Promise<string> | undefined

/** 写入一次子进程脚本（真实模块文件，避免内联 -e 与运行时路径差异）。 */
async function allocatorSource(): Promise<string> {
  allocatorScript ??= (async (): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-numeral-allocator-'))
    scriptDirectories.push(directory)
    const path = join(directory, 'allocator.mts')
    await writeFile(path, ALLOCATOR_SOURCE)
    return path
  })()
  return await allocatorScript
}

type Allocator = {
  /** 子进程输出的一行；进程先退出时报错并带上 stderr。 */
  nextLine: () => Promise<string>
  /** 放行分配。 */
  go: () => void
  exited: Promise<number | null>
}

/** 启动一个等待放行的分配子进程。 */
async function startAllocator(
  file: string,
  scope: string,
  componentId: string,
  label: string,
): Promise<Allocator> {
  const child = spawn(
    process.execPath,
    ['--import', import.meta.resolve('tsx/esm'), await allocatorSource(), file, scope, componentId, label],
    {
      cwd: REPOSITORY,
      env: { ...process.env, TSX_TSCONFIG_PATH: TSCONFIG },
    },
  )
  children.push(child)
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => { stderr += chunk })
  const queued: string[] = []
  const waiting: { resolve: (line: string) => void; reject: (error: Error) => void }[] = []
  let exitCode: number | null | undefined
  const failure = (): Error => new Error(`allocator ${componentId} exited with ${String(exitCode)}: ${stderr}`)
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      exitCode = code
      for (const waiter of waiting.splice(0)) waiter.reject(failure())
      resolve(code)
    })
  })
  createInterface({ input: child.stdout }).on('line', (line: string) => {
    const waiter = waiting.shift()
    if (waiter === undefined) queued.push(line)
    else waiter.resolve(line)
  })
  return {
    nextLine: () => {
      const line = queued.shift()
      if (line !== undefined) return Promise.resolve(line)
      if (exitCode !== undefined) return Promise.reject(failure())
      return new Promise<string>((resolve, reject) => { waiting.push({ resolve, reject }) })
    },
    go: () => { child.stdin.end('go\n') },
    exited,
  }
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill()
})

afterAll(async () => {
  for (const directory of scriptDirectories.splice(0)) await rm(directory, { recursive: true, force: true })
})

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  for (const tool of tools) ctx.tools.register(tool)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

/** 内存版作用域标号表：与 numeral-store 的读写端口同形，测试无需落盘。 */
function memoryNumerals() {
  const table = new Map<string, FigureNumeralItem[]>()
  return {
    table,
    loadNumerals: (scope: string): Promise<FigureNumeralItem[]> =>
      Promise.resolve((table.get(scope) ?? []).map(item => ({ ...item }))),
    upsertNumerals: (scope: string, items: readonly FigureNumeralItem[]): Promise<never[]> => {
      const merged = new Map<string, FigureNumeralItem>()
      for (const existing of table.get(scope) ?? []) merged.set(existing.componentId, { ...existing })
      for (const item of items) merged.set(item.componentId, { ...item })
      table.set(scope, [...merged.values()])
      return Promise.resolve([])
    },
  }
}

function okRenderer(dir: string): (spec: GraphvizRenderSpec) => Promise<GraphvizRenderOutcome> {
  return (spec) => {
    const out = join(spec.outputDir || dir, `${spec.filename}.${spec.format}`)
    writeFileSync(out, '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>')
    return Promise.resolve({ ok: true, path: out })
  }
}

const blocks = [
  { id: 'shell', label: '壳体' },
  { id: 'cover', label: '盖板' },
]

describe('resolveFamilySeeds 标号表优先', () => {
  it('表内有该作用域时按组件 id 沿用并保留其余号', async () => {
    const seeds = await resolveFamilySeeds('CN2024-0001', [
      { id: 'shell', label: '外壳' },
      { id: 'spring', label: '弹簧' },
    ], {
      render: () => Promise.reject(new Error('unused')),
      loadNumerals: scope => Promise.resolve(scope === 'CN2024-0001'
        ? [
          { componentId: 'shell', label: '壳体', numeral: '10' },
          { componentId: 'cover', label: '盖板', numeral: '20' },
        ]
        : []),
      loadIndex: () => Promise.resolve([]),
    })

    expect(seeds.explicit).toEqual({ shell: '10' })
    expect(seeds.reserved).toEqual(['20'])
  })

  it('表为空时不报错，返回空种子', async () => {
    const seeds = await resolveFamilySeeds('fresh-scope', blocks, {
      render: () => Promise.reject(new Error('unused')),
      loadNumerals: () => Promise.resolve([]),
    })

    expect(seeds).toEqual({ explicit: {}, reserved: [] })
  })

  it('表有数据时不再回落到附图索引', async () => {
    const seeds = await resolveFamilySeeds('CN2024-0001', blocks, {
      render: () => Promise.reject(new Error('unused')),
      loadNumerals: () => Promise.resolve([{ componentId: 'shell', label: '壳体', numeral: '10' }]),
      loadIndex: () => Promise.reject(new Error('索引不应被读取')),
    })

    expect(seeds.explicit).toEqual({ shell: '10' })
  })

  it('表为空时回落到附图索引', async () => {
    const seeds = await resolveFamilySeeds('CN2024-0001', blocks, {
      render: () => Promise.reject(new Error('unused')),
      loadNumerals: () => Promise.resolve([]),
      loadIndex: () => Promise.resolve([
        {
          imagePath: 'fig1.svg',
          analyzedAt: '2026-11-27T00:00:00.000Z',
          analysis: {
            imagePath: 'fig1.svg',
            figureNumber: 1,
            figureType: 'block_diagram',
            overallDescription: '',
            components: [{ refNumber: '100', name: '壳体', kind: 'unknown', description: '' }],
            connections: [],
            figureDescription: '',
            confidence: 1,
            warnings: [],
            usable: true,
            modelUsed: 'x',
            drawingStatus: 'drawn',
            figureFamily: 'CN2024-0001',
          },
        },
      ]),
    })

    expect(seeds.explicit).toEqual({ shell: '100' })
  })

  it('读取标号表失败时报 tool_execution_failed', async () => {
    await expect(resolveFamilySeeds('CN2024-0001', blocks, {
      render: () => Promise.reject(new Error('unused')),
      loadNumerals: () => Promise.reject(new Error('磁盘错误')),
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })

  it('读取标号表抛出非 Error 值时错误消息取字符串形式', async () => {
    await expect(resolveFamilySeeds('CN2024-0001', blocks, {
      render: () => Promise.reject(new Error('unused')),
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 刻意模拟非 Error 抛出，覆盖错误消息的 String(error) 分支
      loadNumerals: () => Promise.reject('坏掉了'),
    })).rejects.toThrow(/读取附图标记表失败：坏掉了/u)
  })

  it('两个读取端口都未注入时报 invalid_tool_input', async () => {
    await expect(resolveFamilySeeds('CN2024-0001', blocks, {
      render: () => Promise.reject(new Error('unused')),
    })).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })
})

describe('generate_patent_figure 写入标号表', () => {
  it('声明 figure_family 时把本图标号登记进表', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const store = memoryNumerals()
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: store.loadNumerals,
        upsertNumerals: store.upsertNumerals,
      }))
      await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-fig1')

      expect(store.table.get('CN2024-0001')).toEqual([
        { componentId: 'shell', label: '壳体', numeral: '100' },
        { componentId: 'cover', label: '盖板', numeral: '102' },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('第二次生成沿用表内既有标号', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const store = memoryNumerals()
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: store.loadNumerals,
        upsertNumerals: store.upsertNumerals,
      }))
      await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-fig1')
      const second = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        figure_number: 2,
        filename: 'fig2',
      }, 'gen-fig2')

      const value = (second as { value: { numeralMap: { componentId: string; numeral: string }[] } }).value
      expect(value.numeralMap.map(item => [item.componentId, item.numeral])).toEqual([
        ['shell', '100'],
        ['cover', '102'],
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('标号表写入冲突时保留旧号并告警', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: () => Promise.resolve([]),
        upsertNumerals: () => Promise.resolve([{ componentId: 'shell', kept: '10', dropped: '100' }]),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-conflict')

      expect((result as { isError: boolean }).isError).toBe(false)
      expect((result as { value: { warnings: string[] } }).value.warnings.join('\n')).toContain('已是 10')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('不同部件争用同一标号时告警指向已有归属', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: () => Promise.resolve([]),
        upsertNumerals: () => Promise.resolve([{ componentId: 'cover', kept: '10', dropped: '10' }]),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-collision')

      expect((result as { isError: boolean }).isError).toBe(false)
      expect((result as { value: { warnings: string[] } }).value.warnings.join('\n')).toContain('已属于附图标记表 CN2024-0001 中的其他部件')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('标号表写入失败不阻断生成，只告警', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: () => Promise.resolve([]),
        upsertNumerals: () => Promise.reject(new Error('磁盘错误')),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-write-fail')

      expect((result as { isError: boolean }).isError).toBe(false)
      expect((result as { value: { warnings: string[] } }).value.warnings.join('\n')).toContain('附图标记表写入失败：磁盘错误')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('写入抛出非 Error 值时告警取字符串形式', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: () => Promise.resolve([]),
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 刻意模拟非 Error 抛出，覆盖错误消息的 String(error) 分支
        upsertNumerals: () => Promise.reject('坏掉了'),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: 'CN2024-0001',
        filename: 'fig1',
      }, 'gen-write-string-fail')

      expect((result as { value: { warnings: string[] } }).value.warnings.join('\n')).toContain('附图标记表写入失败：坏掉了')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未声明 figure_family 时不写表', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const store = memoryNumerals()
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: store.loadNumerals,
        upsertNumerals: store.upsertNumerals,
      }))
      await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        filename: 'fig1',
      }, 'gen-no-family')

      expect(store.table.size).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('原子标号分配', () => {
  const scope = 'CN2024-0001'

  it('两个真实进程并行分配不同部件不撞号', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-numeral-2proc-'))
    try {
      const file = join(dir, 'figure-numerals.json')
      const [shell, cover] = await Promise.all([
        startAllocator(file, scope, 'shell', '壳体'),
        startAllocator(file, scope, 'cover', '盖板'),
      ])
      expect(await shell.nextLine()).toBe('ready')
      expect(await cover.nextLine()).toBe('ready')
      shell.go()
      cover.go()

      const shellResult = JSON.parse(await shell.nextLine()) as {
        assignments: { id: string; numeral: string }[]
        digest: string
      }
      const coverResult = JSON.parse(await cover.nextLine()) as {
        assignments: { id: string; numeral: string }[]
        digest: string
      }
      expect(await shell.exited).toBe(0)
      expect(await cover.exited).toBe(0)

      const stored = await loadNumerals(file, scope)
      expect(stored.map(item => item.componentId).sort()).toEqual(['cover', 'shell'])
      expect(new Set(stored.map(item => item.numeral)).size).toBe(2)
      for (const result of [shellResult, coverResult]) {
        const assignment = result.assignments[0] as { id: string; numeral: string }
        expect(stored.some(item => item.componentId === assignment.id && item.numeral === assignment.numeral)).toBe(true)
      }
      expect([shellResult.digest, coverResult.digest]).toContain(numeralAllocationDigest(scope, stored))
    } finally {
      children.splice(0).forEach(child => child.kill())
      await rm(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('图面使用锁内提交的标号而不是更早读到的旧种子', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    try {
      const file = join(dir, 'figure-numerals.json')
      await mergeNumerals(file, scope, [{ componentId: 'shell', label: '壳体', numeral: '20' }])
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        // 渲染前读到的种子是旧号 10；锁内分配必须覆盖它。
        loadNumerals: () => Promise.resolve([{ componentId: 'shell', label: '壳体', numeral: '10' }]),
        upsertNumerals: async (target, items) => (await mergeNumerals(file, target, items)).conflicts,
        allocateNumerals: (target, requests, options) => allocateNumerals(file, target, requests, options),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks: [{ id: 'shell', label: '壳体' }],
        figure_family: scope,
        filename: 'fig1',
      }, 'gen-stale-seed')

      const value = (result as { value: { numeralMap: { componentId: string; numeral: string }[] } }).value
      expect(value.numeralMap).toEqual([expect.objectContaining({ componentId: 'shell', numeral: '20' })])
      await expect(loadNumerals(file, scope)).resolves.toEqual([
        { componentId: 'shell', label: '壳体', numeral: '20' },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('标号表加锁失败时停止生成', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-wiring-'))
    const file = join(dir, 'figure-numerals.json')
    const lock = `${file}.lock`
    try {
      writeFileSync(lock, `${process.pid}\n`)
      const ctx = await ctxWith(createGeneratePatentFigureTool({
        render: okRenderer(dir),
        outputDir: dir,
        cwd: dir,
        loadNumerals: () => Promise.resolve([]),
        allocateNumerals: (scopeName, requests, options) => allocateNumerals(file, scopeName, requests, options),
      }))
      const result = await execute(ctx, 'generate_patent_figure', {
        figure_type: 'block_diagram',
        blocks,
        figure_family: scope,
        filename: 'fig1',
      }, 'gen-lock-fail')

      expect((result as { isError: boolean }).isError).toBe(true)
      expect(resultText(result as { content: { type: string; text?: string }[] })).toContain('本次未生成附图')
      expect(existsSync(join(dir, 'fig1.svg'))).toBe(false)
    } finally {
      rmSync(lock, { force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)
})

describe('allocateFigureNumerals 端口参数', () => {
  const components = [{ id: 'shell', label: '壳体' }]

  it('把显式标号、系列参数与占用号交给原子端口', async () => {
    let captured: {
      scope: string
      requests: readonly NumeralAllocationRequest[]
      options: NumeralAllocationOptions
    } | undefined
    const assignments = await allocateFigureNumerals({
      deps: {
        render: () => Promise.reject(new Error('unused')),
        allocateNumerals: (scope, requests, options) => {
          captured = { scope, requests, options }
          return Promise.resolve({
            assignments: [{ id: 'shell', numeral: '30' }],
            entries: [],
            digest: 'digest',
          })
        },
      },
      scope: 'CN2024-0001',
      components,
      figureNumber: 2,
      explicit: { shell: '30' },
      preferred: { other: '50' },
      numeralStart: 50,
      numeralStep: 5,
      reserved: ['50'],
    })

    expect(assignments).toEqual([{ id: 'shell', numeral: '30' }])
    expect(captured).toEqual({
      scope: 'CN2024-0001',
      requests: [{ componentId: 'shell', label: '壳体', explicit: '30' }],
      options: {
        figureNumber: 2,
        numeralStart: 50,
        numeralStep: 5,
        preferred: { other: '50' },
        reserved: ['50'],
      },
    })
  })

  it('标号冲突与非法系列转为 invalid_tool_input', async () => {
    for (const error of [
      new NumeralAllocationError('numeral_conflict', '标号冲突'),
      new DotBuildError('invalid_label', '系列非法'),
    ]) {
      await expect(allocateFigureNumerals({
        deps: {
          render: () => Promise.reject(new Error('unused')),
          allocateNumerals: () => Promise.reject(error),
        },
        scope: 'CN2024-0001',
        components,
        figureNumber: 1,
        explicit: {},
        preferred: {},
      })).rejects.toMatchObject({ code: 'invalid_tool_input' })
    }
  })

  it('加锁失败转为 tool_execution_failed 并保留原因', async () => {
    await expect(allocateFigureNumerals({
      deps: {
        render: () => Promise.reject(new Error('unused')),
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 刻意模拟非 Error 抛出，覆盖错误消息的 String(error) 分支
        allocateNumerals: () => Promise.reject('坏掉了'),
      },
      scope: 'CN2024-0001',
      components,
      figureNumber: 1,
      explicit: {},
      preferred: {},
    })).rejects.toThrow(/坏掉了；本次未生成附图/u)
  })
})

describe('add_patent_figure_references 标号表补全', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>壳体</text><text>盖板</text></svg>'

  it('给出 figure_family 时用表补全未列出的部件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-annotate-'))
    try {
      writeFileSync(join(dir, 'src.svg'), svg)
      const store = memoryNumerals()
      await store.upsertNumerals('CN2024-0001', [
        { componentId: 'shell', label: '壳体', numeral: '10' },
        { componentId: 'cover', label: '盖板', numeral: '20' },
      ])
      const ctx = await ctxWith(createAddPatentFigureReferencesTool({
        cwd: dir,
        loadNumerals: store.loadNumerals,
        upsertNumerals: store.upsertNumerals,
      }))
      const result = await execute(ctx, 'add_patent_figure_references', {
        svg_path: 'src.svg',
        references: [{ label: '壳体', numeral: '10' }],
        figure_family: 'CN2024-0001',
      }, 'annotate-table')

      // numReferences 只统计调用方请求的参考数；标号表补全的盖板仍落到图面。
      expect((result as { value: { numReferences: number; annotatedReferences: number } }).value).toMatchObject({
        numReferences: 1,
        annotatedReferences: 2,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('读表失败时退回调用方给出的标号并告警', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-annotate-'))
    try {
      writeFileSync(join(dir, 'src.svg'), svg)
      const ctx = await ctxWith(createAddPatentFigureReferencesTool({
        cwd: dir,
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 刻意模拟非 Error 抛出，覆盖错误消息的 String(error) 分支
        loadNumerals: () => Promise.reject('坏掉了'),
      }))
      const result = await execute(ctx, 'add_patent_figure_references', {
        svg_path: 'src.svg',
        references: [{ label: '壳体', numeral: '10' }],
        figure_family: 'CN2024-0001',
      }, 'annotate-load-fail')

      const value = (result as { value: { numReferences: number; warnings: string[] } }).value
      expect(value.numReferences).toBe(1)
      expect(value.warnings.join('\n')).toContain('读取附图标记表失败')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('读表抛出 Error 时告警带该错误的 message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-annotate-'))
    try {
      writeFileSync(join(dir, 'src.svg'), svg)
      const ctx = await ctxWith(createAddPatentFigureReferencesTool({
        cwd: dir,
        loadNumerals: () => Promise.reject(new Error('磁盘错误')),
      }))
      const result = await execute(ctx, 'add_patent_figure_references', {
        svg_path: 'src.svg',
        references: [{ label: '壳体', numeral: '10' }],
        figure_family: 'CN2024-0001',
      }, 'annotate-load-error')

      const value = (result as { value: { warnings: string[] } }).value
      expect(value.warnings.join('\n')).toContain('读取附图标记表失败：磁盘错误')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未给出 figure_family 时不读表', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-num-annotate-'))
    try {
      writeFileSync(join(dir, 'src.svg'), svg)
      const ctx = await ctxWith(createAddPatentFigureReferencesTool({
        cwd: dir,
        loadNumerals: () => Promise.reject(new Error('不应读取标号表')),
        upsertNumerals: () => Promise.reject(new Error('不应写入标号表')),
      }))
      const result = await execute(ctx, 'add_patent_figure_references', {
        svg_path: 'src.svg',
        references: [{ label: '壳体', numeral: '10' }],
      }, 'annotate-no-family')

      expect((result as { value: { numReferences: number } }).value.numReferences).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('validate_specification 标号表核对', () => {
  const analysis = [{
    figureNumber: 1,
    usable: true,
    components: [{ refNumber: '10' }, { refNumber: '99' }],
  }]

  it('图面标号未登记时报告 warning', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
      numeral_table: [{ numeral: '10' }],
    })

    const finding = output.violations.find(item => item.rule === 'figure_numeral_table')
    expect(finding).toMatchObject({ family: 'figures', severity: 'warning' })
    expect(finding?.message).toContain('99')
  })

  it('全部登记时不产发现', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
      numeral_table: [{ numeral: '10' }, { numeral: '99' }],
    })

    expect(output.violations.filter(item => item.rule === 'figure_numeral_table')).toEqual([])
  })

  it('未传 numeral_table 时不产发现', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
    })

    expect(output.violations.filter(item => item.rule === 'figure_numeral_table')).toEqual([])
  })

  it('空表不产发现', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
      numeral_table: [],
    })

    expect(output.violations.filter(item => item.rule === 'figure_numeral_table')).toEqual([])
  })

  it('表内空标号被跳过，其余仍参与核对', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
      numeral_table: [{ numeral: '  ' }, { numeral: '10' }],
    })

    const finding = output.violations.find(item => item.rule === 'figure_numeral_table')
    expect(finding?.message).toContain('99')
    expect(finding?.message).not.toContain('10')
  })

  it('表内没有有效标号时不产发现', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: analysis,
      numeral_table: [{ numeral: '' }],
    })

    expect(output.violations.filter(item => item.rule === 'figure_numeral_table')).toEqual([])
  })

  it('不可用图与非数字标号不参与核对', () => {
    const output = validateSpecification({
      text: '# 说明书\n\n## 附图说明\n\n图1是结构示意图。\n',
      figure_analysis: [
        { figureNumber: 1, usable: false, components: [{ refNumber: '77' }] },
        { figureNumber: 2, usable: true, components: [{ refNumber: 'U1' }] },
        { figureNumber: 3, usable: true },
      ],
      numeral_table: [{ numeral: '10' }],
    })

    expect(output.violations.filter(item => item.rule === 'figure_numeral_table')).toEqual([])
  })
})
