import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SHIPPED_GUIDELINE_REVISION } from '@deepseek-ai/dsh-patent-workflow'
import { globalStageHandlerRegistry } from '@deepseek-ai/dsh-patent-core'
import SubprocessRuntime from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
  SubprocessTerminalEnvironment,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { PatentKnowledge } from '@deepseek-ai/dsh-patent-knowledge'
import { DEFAULT_WORKFLOW_LLM_STAGE_BUDGET } from '../src/config.ts'
import type { Config } from '../src/config.ts'
import { chemistryIndexStore, DEFAULT_CHEMISTRY_INDEX_RELATIVE_PATH } from '../src/chemistry/index-store.ts'
import { figureIndexStore, DEFAULT_FIGURE_INDEX_RELATIVE_PATH } from '../src/figure/index-store.ts'
import { registerPatentTools, resolveDotFont } from '../src/wiring.ts'
import type { PatentWorkflowRunDeps } from '../src/tool/patent-workflow-run.ts'
import type { FlexiblePlanToolDeps } from '../src/tool/patent-flexible-plan.ts'
import type { VerifyPatentFigureDeps } from '../src/tool/verify-patent-figure.ts'
import type { PreviewPatentFigureDeps } from '../src/tool/preview-patent-figure.ts'
import type { RenderCadBaseDrawingDeps } from '../src/tool/render-cad-base-drawing.ts'
import { DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { BuildPdirFigureArtifactDeps } from '../src/tool/build-pdir-figure-artifact.ts'
import type { RecordFigureReviewDeps } from '../src/tool/record-figure-review.ts'
// Type-only: makes ctx.provide('approval', …) resolve.
import type {} from '@deepseek-ai/dsh-user-approval'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { normalizeFigureAnalysis } from '../src/tool/analyze-patent-figure.ts'
import type { AnalyzePatentFigureDeps } from '../src/tool/analyze-patent-figure.ts'
import type { GeneratePatentFigureDeps } from '../src/tool/figure-input.ts'
import type { DraftPatentFigureDeps } from '../src/tool/draft-patent-figure.ts'
import type { FinalizePatentFigureDeps } from '../src/tool/finalize-patent-figure.ts'
import type { GenerateStructureFigureDeps } from '../src/tool/generate-structure-figure.ts'
import type { AddPatentFigureReferencesDeps } from '../src/tool/add-patent-figure-references.ts'
import type { AssemblePatentFiguresDeps } from '../src/tool/assemble-patent-figures.ts'
import type { ChemistryIndexEntry } from '../src/chemistry/index-store.ts'
import type { RecognizeChemicalStructureDeps } from '../src/tool/recognize-chemical-structure.ts'
import type { LawSearchDeps } from '../src/tool/law-search.ts'
import type { PatentCaseAnchorsDeps } from '../src/tool/patent-case-anchors.ts'
import type { PatentCorpusStatusDeps } from '../src/tool/patent-corpus-status.ts'
import type { PatentWikiSearchDeps } from '../src/tool/patent-wiki-search.ts'
import type { PatentLegalStatusDeps } from '../src/tool/patent-legal-status.ts'
import type { PatentMetadataDeps } from '../src/tool/patent-metadata.ts'
import type { PatentSearchDeps } from '../src/tool/patent-search.ts'
import type { PatentCaseSearchDeps } from '../src/tool/patent-case-search.ts'
import type { WorkbenchLinkPatentCaseDeps } from '../src/tool/workbench-link-patent-case.ts'
import type { FigureIndexEntry } from '../src/figure/index-store.ts'
import { createMemoryFigurePort } from './managed-scope-fixture.ts'

/**
 * 组合点（wiring）的配置矩阵：每条部署开关都要么接到工具依赖、要么缺省保持
 * 历史行为。工具工厂在这里被薄包装一层以取出 deps，直接调用依赖闭包，避免真正
 * 执行子进程或网络路径。
 */

const mock = vi.hoisted(() => ({
  search: [] as PatentSearchDeps[],
  caseSearch: [] as PatentCaseSearchDeps[],
  metadata: [] as PatentMetadataDeps[],
  legal: [] as PatentLegalStatusDeps[],
  law: [] as LawSearchDeps[],
  anchors: [] as PatentCaseAnchorsDeps[],
  corpusStatus: [] as PatentCorpusStatusDeps[],
  wiki: [] as PatentWikiSearchDeps[],
  figures: [] as GeneratePatentFigureDeps[],
  draft: [] as DraftPatentFigureDeps[],
  finalize: [] as FinalizePatentFigureDeps[],
  addReferences: [] as AddPatentFigureReferencesDeps[],
  structures: [] as GenerateStructureFigureDeps[],
  assembly: [] as AssemblePatentFiguresDeps[],
  workflowRun: [] as PatentWorkflowRunDeps[],
  flexiblePlan: [] as FlexiblePlanToolDeps[],
  verifyFigure: [] as VerifyPatentFigureDeps[],
  preview: [] as PreviewPatentFigureDeps[],
  renderCad: [] as RenderCadBaseDrawingDeps[],
  buildArtifact: [] as BuildPdirFigureArtifactDeps[],
  recordReview: [] as RecordFigureReviewDeps[],
  noteDirs: [] as string[],
  chemistry: [] as RecognizeChemicalStructureDeps[],
  analyze: [] as AnalyzePatentFigureDeps[],
  workbench: [] as WorkbenchLinkPatentCaseDeps[],
  matterLog: [] as MatterLogAppendDeps[],
}))

type MatterLogAppendDeps = NonNullable<
  Parameters<typeof import('../src/tool/matter-log-append.ts').createMatterLogAppendTool>[0]
>

vi.mock('../src/tool/patent-search.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-search.ts')>()
  return {
    ...actual,
    createPatentSearchTool: (deps: PatentSearchDeps = {}) => {
      mock.search.push(deps)
      return actual.createPatentSearchTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-legal-status.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-legal-status.ts')>()
  return {
    ...actual,
    createPatentLegalStatusTool: (deps: PatentLegalStatusDeps = {}) => {
      mock.legal.push(deps)
      return actual.createPatentLegalStatusTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-metadata.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-metadata.ts')>()
  return {
    ...actual,
    createPatentMetadataTool: (deps: PatentMetadataDeps = {}) => {
      mock.metadata.push(deps)
      return actual.createPatentMetadataTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-case-search.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-case-search.ts')>()
  return {
    ...actual,
    createPatentCaseSearchTool: (deps: PatentCaseSearchDeps) => {
      mock.caseSearch.push(deps)
      return actual.createPatentCaseSearchTool(deps)
    },
  }
})

vi.mock('../src/tool/law-search.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/law-search.ts')>()
  return {
    ...actual,
    createLawSearchTool: (deps: LawSearchDeps) => {
      mock.law.push(deps)
      return actual.createLawSearchTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-case-anchors.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-case-anchors.ts')>()
  return {
    ...actual,
    createPatentCaseAnchorsTool: (deps: PatentCaseAnchorsDeps = {}) => {
      mock.anchors.push(deps)
      return actual.createPatentCaseAnchorsTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-corpus-status.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-corpus-status.ts')>()
  return {
    ...actual,
    createPatentCorpusStatusTool: (deps: PatentCorpusStatusDeps = {}) => {
      mock.corpusStatus.push(deps)
      return actual.createPatentCorpusStatusTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-wiki-search.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-wiki-search.ts')>()
  return {
    ...actual,
    createPatentWikiSearchTool: (deps: PatentWikiSearchDeps = {}) => {
      mock.wiki.push(deps)
      return actual.createPatentWikiSearchTool(deps)
    },
  }
})

vi.mock('../src/tool/analyze-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/analyze-patent-figure.ts')>()
  return {
    ...actual,
    createAnalyzePatentFigureTool: (deps: AnalyzePatentFigureDeps = {}) => {
      mock.analyze.push(deps)
      return actual.createAnalyzePatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/generate-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/generate-patent-figure.ts')>()
  return {
    ...actual,
    createGeneratePatentFigureTool: (deps: GeneratePatentFigureDeps) => {
      mock.figures.push(deps)
      return actual.createGeneratePatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/draft-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/draft-patent-figure.ts')>()
  return {
    ...actual,
    createDraftPatentFigureTool: (deps: DraftPatentFigureDeps = {}) => {
      mock.draft.push(deps)
      return actual.createDraftPatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/finalize-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/finalize-patent-figure.ts')>()
  return {
    ...actual,
    createFinalizePatentFigureTool: (deps: FinalizePatentFigureDeps = {}) => {
      mock.finalize.push(deps)
      return actual.createFinalizePatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/generate-structure-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/generate-structure-figure.ts')>()
  return {
    ...actual,
    createGenerateStructureFigureTool: (deps: GenerateStructureFigureDeps) => {
      mock.structures.push(deps)
      return actual.createGenerateStructureFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/add-patent-figure-references.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/add-patent-figure-references.ts')>()
  return {
    ...actual,
    createAddPatentFigureReferencesTool: (deps: AddPatentFigureReferencesDeps = {}) => {
      mock.addReferences.push(deps)
      return actual.createAddPatentFigureReferencesTool(deps)
    },
  }
})

vi.mock('../src/tool/assemble-patent-figures.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/assemble-patent-figures.ts')>()
  return {
    ...actual,
    createAssemblePatentFiguresTool: (deps: AssemblePatentFiguresDeps = {}) => {
      mock.assembly.push(deps)
      return actual.createAssemblePatentFiguresTool(deps)
    },
  }
})

vi.mock('../src/tool/recognize-chemical-structure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/recognize-chemical-structure.ts')>()
  return {
    ...actual,
    createRecognizeChemicalStructureTool: (deps: RecognizeChemicalStructureDeps = {}) => {
      mock.chemistry.push(deps)
      return actual.createRecognizeChemicalStructureTool(deps)
    },
  }
})

vi.mock('../src/tool/knowledge-note-file-writer.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/knowledge-note-file-writer.ts')>()
  return {
    ...actual,
    createNoteFileWriter: (noteDir: string) => {
      mock.noteDirs.push(noteDir)
      return actual.createNoteFileWriter(noteDir)
    },
  }
})

vi.mock('../src/tool/workbench-link-patent-case.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/workbench-link-patent-case.ts')>()
  return {
    ...actual,
    createWorkbenchLinkPatentCaseTool: (deps: WorkbenchLinkPatentCaseDeps) => {
      mock.workbench.push(deps)
      return actual.createWorkbenchLinkPatentCaseTool(deps)
    },
  }
})

vi.mock('../src/tool/matter-log-append.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/matter-log-append.ts')>()
  return {
    ...actual,
    createMatterLogAppendTool: (deps: MatterLogAppendDeps) => {
      mock.matterLog.push(deps)
      return actual.createMatterLogAppendTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-workflow-run.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-workflow-run.ts')>()
  return {
    ...actual,
    createPatentWorkflowRunTool: (deps: PatentWorkflowRunDeps = {}) => {
      mock.workflowRun.push(deps)
      return actual.createPatentWorkflowRunTool(deps)
    },
  }
})

vi.mock('../src/tool/patent-flexible-plan.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/patent-flexible-plan.ts')>()
  return {
    ...actual,
    createFlexiblePlanTool: (deps: FlexiblePlanToolDeps = {}) => {
      mock.flexiblePlan.push(deps)
      return actual.createFlexiblePlanTool(deps)
    },
  }
})

vi.mock('../src/tool/verify-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/verify-patent-figure.ts')>()
  return {
    ...actual,
    createVerifyPatentFigureTool: (deps: VerifyPatentFigureDeps = {}) => {
      mock.verifyFigure.push(deps)
      return actual.createVerifyPatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/preview-patent-figure.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/preview-patent-figure.ts')>()
  return {
    ...actual,
    createPreviewPatentFigureTool: (deps: PreviewPatentFigureDeps = {}) => {
      mock.preview.push(deps)
      return actual.createPreviewPatentFigureTool(deps)
    },
  }
})

vi.mock('../src/tool/render-cad-base-drawing.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/render-cad-base-drawing.ts')>()
  return {
    ...actual,
    createRenderCadBaseDrawingTool: (deps: RenderCadBaseDrawingDeps) => {
      mock.renderCad.push(deps)
      return actual.createRenderCadBaseDrawingTool(deps)
    },
  }
})

vi.mock('../src/tool/build-pdir-figure-artifact.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/build-pdir-figure-artifact.ts')>()
  return {
    ...actual,
    createBuildPdirFigureArtifactTool: (deps: BuildPdirFigureArtifactDeps = {}) => {
      mock.buildArtifact.push(deps)
      return actual.createBuildPdirFigureArtifactTool(deps)
    },
  }
})

vi.mock('../src/tool/record-figure-review.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tool/record-figure-review.ts')>()
  return {
    ...actual,
    createRecordFigureReviewTool: (deps: RecordFigureReviewDeps = {}) => {
      mock.recordReview.push(deps)
      return actual.createRecordFigureReviewTool(deps)
    },
  }
})

/** 失败的子进程句柄（组合点闭包只需要一个可判定的结果）。 */
function handleWith(outcome: SubprocessOutcome): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: {
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      stderr: { readFrom: () => ({ text: 'fake failure', nextOffset: 0, lossy: false }) },
    },
    done: Promise.resolve(outcome),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

/** 只记录 spawn 并返回失败句柄的 subprocess 服务。 */
class FakeSubprocess extends SubprocessRuntime {
  readonly calls: SubprocessSpawnSpec[] = []

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.calls.push(spec)
    return handleWith({ exitCode: 1, signal: null })
  }

  resolveExecutable(): Promise<string> {
    return Promise.resolve('/fake/executable')
  }

  terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }

  spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return Promise.reject(new Error('terminal 不在本用例范围'))
  }
}

const cleanups: (() => Promise<void> | void)[] = []
let tempRoot: string | undefined

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
  if (tempRoot !== undefined) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
  delete process.env.DSH_INKSCAPE
  delete process.env.DSH_FREECAD_CMD
  delete process.env.DSH_GRAPHVIZ_DOT
  mock.noteDirs.length = 0
  mock.draft.length = 0
  mock.finalize.length = 0
  mock.chemistry.length = 0
  mock.workbench.length = 0
  mock.matterLog.length = 0
  vi.restoreAllMocks()
})

function workspace(): string {
  tempRoot ??= mkdtempSync(join(tmpdir(), 'dsh-wiring-'))
  return tempRoot
}

/** 写一个空的假可执行文件（existsSync 只判存在）。 */
function fakeExecutable(name: string): string {
  const path = join(workspace(), name)
  writeFileSync(path, '')
  return path
}

/** 临时知识库：kg_nodes/kg_edges 满足 KgStore 的结构探测。 */
function createKgDb(dir: string): void {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'knowledge.db'))
  db.exec(
    'CREATE TABLE kg_nodes (id TEXT, node_type TEXT, name TEXT, title TEXT, content TEXT, law_refs TEXT, source TEXT, full_ref TEXT, chapter TEXT, article_number TEXT)',
  )
  db.exec('CREATE TABLE kg_edges (source_id TEXT, target_id TEXT, relation TEXT)')
  db.close()
}

/** 直达 registerPatentTools 的安装：绕过 schema 默认值，覆盖「Config 缺省」分支。 */
async function mount(
  config: Config,
  options: {
    subprocess?: boolean
    knowledge?: boolean
    /** Creates `<knowledgeDir>/wiki` next to the fixture db. */
    wiki?: boolean
    webServerPort?: number
    patentData?: boolean
    /** `false` leaves the workspace service unpublished. */
    workspaceRoot?: string | false
    /** Leaves `workflowStageBudget` unset to exercise the repository default sentinel. */
    omitStageBudget?: boolean
  } = {},
): Promise<Context> {
  const ctx = new Context()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  if (options.workspaceRoot !== false) {
    const key: string = 'sandboxPolicy'
    ctx.provide(key, { workspaceRoot: options.workspaceRoot ?? workspace() })
  }
  if (options.subprocess === true) new FakeSubprocess(ctx)
  if (options.knowledge === true) {
    const dir = join(workspace(), 'knowledge')
    createKgDb(dir)
    if (options.wiki === true) mkdirSync(join(dir, 'wiki'), { recursive: true })
    new PatentKnowledge(ctx, { knowledgeDir: dir, sourceDbPath: join(dir, 'knowledge.db') })
  }
  // 宿主 webserver 服务不在本包的声明合并里：用非字面量键让 ctx.provide 走通用重载。
  const webServerKey: string = 'webServer'
  if (options.webServerPort !== undefined) ctx.provide(webServerKey, { port: options.webServerPort })
  // patent-data 的插件声明 inject:['subprocess']，在只注入 tools 的消费方里晚一跳激活；
  // 这里只放一个等价的通道工厂，用来证明组合点的查询闭包确实晚绑定到该服务。
  const patentDataKey: string = 'patentData'
  if (options.patentData === true) {
    ctx.provide(patentDataKey, {
      createCniprChannel: () => ({ search: async () => ({ total: 0, hits: [] }) }),
    })
  }
  const pluginConfig: Config = options.omitStageBudget === true
    ? config
    : Object.assign({ workflowStageBudget: 32 }, config)
  await ctx.use({ name: 'patent-tools-wiring-test', inject: ['tools'], apply: (child) => { registerPatentTools(child, pluginConfig) } })
  cleanups.push(() => ctx.fiber.dispose())
  return ctx
}

/** 一条满足索引结构的最小条目（analysis 由归一函数生成）。 */
function indexEntry(imagePath: string): FigureIndexEntry {
  return {
    imagePath,
    analyzedAt: new Date(0).toISOString(),
    analysis: normalizeFigureAnalysis('{}', { imagePath, figureNumber: 1, inventionName: undefined, modelUsed: 'test-model' }),
  }
}

/** 在指定平台上执行断言，结束后恢复原平台。 */
function onPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  try {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    return run()
  } finally {
    if (original !== undefined) Object.defineProperty(process, 'platform', original)
  }
}

describe('registerPatentTools 缺省配置', () => {
  it('Config 全缺省时回落到模块默认值，且未挂 subprocess 时所有渲染端口缺省', async () => {
    await mount({})
    const search = mock.search.at(-1)
    const metadata = mock.metadata.at(-1)
    const legal = mock.legal.at(-1)
    expect(search?.cnipr?.()).toBeUndefined()
    expect(metadata?.cnipr?.()).toBeUndefined()
    expect(legal?.cnipr?.()).toBeUndefined()

    const figure = mock.figures.at(-1)
    expect(figure).toBeDefined()
    expect(figure?.outlineText).toBeUndefined()
    expect(figure?.exportFigure).toBeUndefined()
    expect(figure?.sectionSource).toBeUndefined()
    expect(figure?.resolveFont?.(['R1'])).toBe('Helvetica')
    expect(figure?.leaderLabelGapMm).toBeUndefined()
    expect(figure?.leaderLabelGapToleranceMm).toBeUndefined()
    expect(mock.addReferences.at(-1)?.leaderLabelGapMm).toBeUndefined()
    expect(mock.addReferences.at(-1)?.targetOffice).toBe('cnipa')
    await expect(mock.addReferences.at(-1)?.resolveLeaderStyle?.('cnipa'))
      .resolves.toMatchObject({ bend: 'none', baseline: 'none' })

    const structure = mock.structures.at(-1)
    expect(structure).toBeDefined()
    const resolveStructureStyle = structure?.resolveStyle
    if (resolveStructureStyle === undefined) throw new Error('缺少结构体例解析端口')
    await expect(resolveStructureStyle({ office: 'cnipa', typeId: 'mechanical.section' }))
      .resolves.toMatchObject({ style: { id: 'cnipa-base' } })
    const assembly = mock.assembly.at(-1)
    expect(assembly?.defaultOffice).toBe('cnipa')
    expect(assembly?.exportFigure).toBeUndefined()
    expect(mock.preview.at(-1)?.exportFigure).toBeUndefined()
    expect(mock.preview.at(-1)?.workspaceRoot).toBe(workspace())
    expect(mock.preview.at(-1)?.resolveImageInputModalities).toBeUndefined()
    const renderCad = mock.renderCad.at(-1)
    expect(renderCad?.enabled).toBeUndefined()
    expect(renderCad?.executable).toBeUndefined()
    expect(renderCad?.renderTimeoutMs).toBe(DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS)
    expect(renderCad?.plotConfig).toEqual({})
    expect(renderCad?.workspaceRoot).toBe(workspace())
    expect(renderCad?.subprocess?.()).toBeUndefined()
    expect(assembly?.defaultOutputDir).toBeUndefined()
    expect(assembly?.minCharHeightMm).toBeUndefined()
    // 所级体例未设置纸面净距下限时，闭包按目标法域读取真实目录并返回 undefined。
    await expect(assembly?.resolvePaperGapMinMm?.('cnipa')).resolves.toBeUndefined()
    const stray = structure?.render
    if (stray === undefined) throw new Error('缺少结构投影渲染端口')
    const outcome = await stray({
      modelPaths: ['/abs/model.step'],
      views: ['iso'],
      scale: 1,
      showHidden: false,
      callouts: [],
      figureNumber: 1,
      outputDir: workspace(),
    })
    expect(outcome).toMatchObject({ ok: false, code: 'not_installed' })
  })

  it('部署配置 none 时拼版仍落在 cnipa（拼版没有「不落版」形态）', async () => {
    await mount({ figureTargetOffice: 'none' })
    expect(mock.assembly.at(-1)?.defaultOffice).toBe('cnipa')
  })

  it('注册的模型可见工具集合等于包清单，且不含 render_patent_document', async () => {
    const ctx = await mount({})
    // 与服务接线无关的分支（知识库缺席、渲染端口缺省）都必须仍注册同名工具：
    // 无知识服务时精确集合为 47 个（patent_case_anchors 随 patentKnowledge 挂载才加入）。
    const expected = [
      'add_patent_figure_references', 'analyze_patent_figure', 'assemble_patent_figures', 'build_pdir_figure_artifact',
      'check_claim_figure_coverage', 'check_patent_figure_consistency', 'claim_chart_build', 'claim_lint',
      'compare_patent_figure_analysis', 'domain_check', 'draft_claims', 'draft_patent_figure', 'draft_specification',
      'finalize_patent_figure',
      'evaluate_evidence', 'flexible_plan', 'generate_patent_figure', 'generate_structure_figure',
      'knowledge_note_save', 'law_search', 'matter_log_append', 'parse_office_action',
      'patent_analysis_report', 'patent_case_search', 'patent_corpus_status', 'patent_eval',
      'patent_kg_query', 'patent_legal_status', 'patent_metadata', 'patent_pdf_download',
      'patent_plan_task', 'patent_search', 'patent_wiki_search', 'patent_worker_validate',
      'patent_workflow_run', 'preview_patent_figure', 'recognize_chemical_structure', 'record_figure_review',
      'render_cad_base_drawing', 'response_diff',
      'review_patent_application', 'rule_check', 'search_patent_figure', 'triz_contradiction_analysis',
      'validate_specification', 'verify_patent_figure', 'workbench_link_patent_case',
    ]
    expect(expected).toHaveLength(47)
    expect(ctx.tools.getAll().map(schema => schema.name).sort()).toEqual([...expected].sort())
    expect(ctx.tools.get('render_patent_document')).toBeUndefined()
  })

  it('未挂知识服务时 law_search 走 fail-loud 依赖（查询闭包仍接线到缺省）', async () => {
    await mount({})
    const law = mock.law.at(-1)
    expect(law).toEqual({})
  })

  it('patentData 挂载后三个数据工具的 CNIPR 查询闭包都晚绑定到该服务', async () => {
    await mount({}, { patentData: true })
    expect(mock.search.at(-1)?.cnipr?.()).toBeDefined()
    expect(mock.metadata.at(-1)?.cnipr?.()).toBeDefined()
    expect(mock.legal.at(-1)?.cnipr?.()).toBeDefined()
  })

  it('草稿与定稿工具的延迟端口在调用时解析宿主服务与配置', async () => {
    await mount({})
    expect(mock.draft.at(-1)?.exportFigure).toBeUndefined()
    expect(mock.draft.at(-1)?.ocs).toBeUndefined()
    expect(mock.finalize.at(-1)?.approval?.()).toBeUndefined()

    await mount({ inkscapeExecutable: fakeExecutable('inkscape') }, { subprocess: true })
    expect(typeof mock.draft.at(-1)?.exportFigure).toBe('function')
    const defaultOcs = mock.draft.at(-1)?.ocs
    expect(defaultOcs).toBeDefined()
    expect(defaultOcs?.executable).toBeUndefined()
    expect(defaultOcs?.renderTimeoutMs).toBe(DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS)

    const openCadExecutable = fakeExecutable('OpenCADStudio')
    await mount({ openCadStudioExecutable: openCadExecutable }, { subprocess: true })
    const configuredOcs = mock.draft.at(-1)?.ocs
    expect(configuredOcs?.executable).toBe(openCadExecutable)
  })

  it('figureTextToPath 开启但缺 subprocess 时文字转路径 fail loud', async () => {
    await mount({ figureTextToPath: true })
    const figure = mock.figures.at(-1)
    const outlineText = figure?.outlineText
    if (outlineText === undefined) throw new Error('缺少文字转路径端口')
    const outcome = await outlineText({ path: join(workspace(), 'missing.svg') })
    expect(outcome).toMatchObject({ ok: false, code: 'not_installed' })
  })

  it('figureTextToPath 缺省：本机有 Inkscape 时接线，显式 false 或缺 Inkscape 时不接线', async () => {
    await mount({ inkscapeExecutable: fakeExecutable('inkscape') }, { subprocess: true })
    expect(mock.figures.at(-1)?.outlineText).toBeDefined()

    await mount({ inkscapeExecutable: join(workspace(), 'no-such-inkscape') }, { subprocess: true })
    expect(mock.figures.at(-1)?.outlineText).toBeUndefined()

    await mount({ figureTextToPath: false, inkscapeExecutable: fakeExecutable('inkscape') }, { subprocess: true })
    expect(mock.figures.at(-1)?.outlineText).toBeUndefined()
  })

  it('dotFont 为空串时按 CJK/平台选择字体（darwin）', async () => {
    await mount({ dotFont: '' })
    onPlatform('darwin', () => {
      expect(mock.figures.at(-1)?.resolveFont?.(['壳体'])).toBe('PingFang SC')
    })
  })

  it('CJK 标签在 win32 / 其他平台分别选平台字体', async () => {
    await mount({})
    const resolveFont = mock.figures.at(-1)?.resolveFont
    if (resolveFont === undefined) throw new Error('缺少字体解析端口')
    onPlatform('win32', () => {
      expect(resolveFont(['壳体'])).toBe('Microsoft YaHei')
    })
    onPlatform('linux', () => {
      expect(resolveFont(['壳体'])).toBe('Noto Sans CJK SC')
    })
    const addResolveFont = mock.addReferences.at(-1)?.resolveFont
    if (addResolveFont === undefined) throw new Error('缺少标注工具的字体解析端口')
    expect(['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC']).toContain(addResolveFont(['壳体']))
  })
})

describe('resolveDotFont', () => {
  it('Config.dotFont 显式给出时优先于平台候选', () => {
    expect(resolveDotFont({ dotFont: 'Custom Font' }, ['壳体'])).toBe('Custom Font')
    expect(resolveDotFont({ dotFont: '' }, ['壳体'], 'darwin')).toBe('PingFang SC')
  })

  it('非 CJK 文本用 Helvetica', () => {
    expect(resolveDotFont({}, ['Housing'], 'linux')).toBe('Helvetica')
  })

  it('平台候选：darwin / win32 / 其他平台', () => {
    expect(resolveDotFont({}, ['壳体'], 'darwin')).toBe('PingFang SC')
    expect(resolveDotFont({}, ['壳体'], 'win32')).toBe('Microsoft YaHei')
    expect(resolveDotFont({}, ['壳体'], 'linux')).toBe('Noto Sans CJK SC')
  })
})

describe('registerPatentTools 显式部署配置', () => {
  /** 全套显式配置：每个可选字段都给出，覆盖「显式优先于默认」分支。 */
  function explicitConfig(): Config {
    return {
      guidelineRevision: SHIPPED_GUIDELINE_REVISION,
      workflowStageBudget: 32,
      workflowLlmStageBudget: DEFAULT_WORKFLOW_LLM_STAGE_BUDGET,
      approveStageGates: true,
      graphvizRenderTimeoutMs: 12_345,
      freecadRenderTimeoutMs: 23_456,
      inkscapeRenderTimeoutMs: 3_456,
      graphvizExecutable: fakeExecutable('dot'),
      figureTextToPath: true,
      inkscapeExecutable: fakeExecutable('inkscape'),
      freecadExecutable: fakeExecutable('freecadcmd'),
      cadBaseDrawingEnabled: true,
      openCadStudioExecutable: fakeExecutable('OpenCADStudio'),
      openCadStudioRenderTimeoutMs: 4_567,
      cadBaseDrawingPaper: 'ISO_A3_(297.00_x_420.00_MM)',
      cadBaseDrawingPlotStyle: 'ocad.ctb',
      cadBaseDrawingWindowPaddingRatio: 0.1,
      figureRequireCuttingMarks: true,
      figureFailOnRenderFindings: true,
      figureFontMm: 4.23,
      figureLeaderLabelGapMm: 1,
      figureLeaderLabelGapToleranceMm: 0.1,
      figurePageSize: 'a4',
      figureOrientation: 'landscape',
      figureDpi: 300,
      figureMargin: 2.5,
      figureMinFontMm: 2,
      figureMinStrokeWidthMm: 0.2,
      figureMinSheetFillRatio: 0.3,
      figureTargetOffice: 'pct',
      structureFigureEnabled: true,
      structureFigureScale: 2,
      structureFigureViews: ['iso'],
      figureHiddenLineStyle: 'dashed',
      workbenchBaseUrl: 'http://127.0.0.1:9',
      workbenchCaseRoot: './cases',
      dotFont: 'Custom Font',
      figureOutputDir: join(workspace(), 'figures'),
      figureIndexFile: join(workspace(), 'figures-index.json'),
      chemistryIndexFile: join(workspace(), 'chemistry-index.json'),
      noteDir: join(workspace(), 'notes'),
    }
  }

  it('空白的路径配置按未配置处理，落回默认子目录', async () => {
    // `resolve(root, '')` 会得到工作区根；空白值应回落到默认子目录。
    await mount({ noteDir: '   ' })
    expect(mock.noteDirs.at(-1)).toBe(join(workspace(), '99-知识库'))
  })

  it('approveStageGates 打开时把审批门查询闭包接到本部署的 approval 服务', async () => {
    const ctx = await mount(explicitConfig())
    const deps = mock.workflowRun.at(-1)
    expect(deps?.approveStageGates).toBe(true)
    expect(mock.flexiblePlan.at(-1)?.approveStageGates).toBe(true)
    const service = { policyOf: () => 'ask', request: async () => 'allowed-once' }
    ctx.provide('approval', service as never)
    expect(deps?.approval?.()).toBe(service)
    expect(mock.flexiblePlan.at(-1)?.approval?.()).toBe(service)
  })

  it('approveStageGates 缺省时保持暂停后 approveStageIds 的契约', async () => {
    await mount({})
    expect(mock.workflowRun.at(-1)?.approveStageGates).toBe(false)
    expect(mock.flexiblePlan.at(-1)?.approveStageGates).toBe(false)
  })

  it('matter_log_append 只为 matter_ 案卷号传入 caseId，普通目录不带 caseId', async () => {
    await mount({})
    const deps = mock.matterLog.at(-1)
    const resolveManagedAccess = deps?.resolveManagedAccess
    if (resolveManagedAccess === undefined) throw new Error('缺少 matter_log_append 受管解析回调')
    const exec = {} as never
    await expect(resolveManagedAccess(exec, {
      case_dir: 'matter_11111111111111111111111111111111',
      action: '撰写',
      artifacts: [],
      changes: '留档说明。',
    })).resolves.toBeUndefined()
    await expect(resolveManagedAccess(exec, {
      case_dir: './普通案件',
      action: '撰写',
      artifacts: [],
      changes: '留档说明。',
    })).resolves.toBeUndefined()
  })

  it('受管工作流 resolver 按调用字段透传且无策略服务时退回旧路径', async () => {
    await mount({})
    const resolveManagedScope = mock.workflowRun.at(-1)?.resolveManagedScope
    if (resolveManagedScope === undefined) throw new Error('缺少工作流受管解析回调')
    const exec = { agent: undefined } as never
    await expect(resolveManagedScope(exec, {
      manifestId: 'patent_disclosure_v1',
      input: 'x',
    })).resolves.toBeUndefined()
    await expect(resolveManagedScope(exec, {
      manifestId: 'patent_filing_review_v1',
      graph: 'novelty',
      caseId: 'case-1',
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
      input: 'x',
    })).resolves.toBeUndefined()
    await expect(resolveManagedScope(exec, {
      graph: 'novelty',
      input: 'x',
    })).resolves.toBeUndefined()
  })

  it('受管附图与留档 resolver 对非法参数保持旧路径，并区分是否携带案卷号', async () => {
    await mount({})
    const resolveFigureScope = mock.verifyFigure.at(-1)?.resolveManagedScope
    if (resolveFigureScope === undefined) throw new Error('缺少 verify_patent_figure 受管解析回调')
    const resolveMatterLog = mock.matterLog.at(-1)?.resolveManagedAccess
    if (resolveMatterLog === undefined) throw new Error('缺少 matter_log_append 受管解析回调')
    const exec = { agent: undefined } as never
    await expect(resolveFigureScope(exec, null as never)).resolves.toBeUndefined()
    await expect(resolveFigureScope(exec, {} as never)).resolves.toBeUndefined()
    await expect(resolveFigureScope(exec, {
      svg_path: 'fig1.svg',
      case_id: 'matter_11111111111111111111111111111111',
    })).resolves.toBeUndefined()
    await expect(resolveMatterLog(exec, null as never)).resolves.toBeUndefined()
  })

  it('显式配置进入各渲染端口，依赖闭包按配置透传', async () => {
    await mount(explicitConfig(), { subprocess: true })
    const figure = mock.figures.at(-1)
    if (figure === undefined) throw new Error('缺少附图生成 deps')

    expect(figure.resolveFont?.(['壳体'])).toBe('Custom Font')
    expect(figure.failOnRenderFindings).toBe(true)
    expect(figure.minSheetFillRatio).toBe(0.3)
    expect(figure.minStrokeWidthMm).toBe(0.2)
    expect(figure.leaderLabelGapMm).toBe(1)
    expect(figure.leaderLabelGapToleranceMm).toBe(0.1)
    expect(mock.addReferences.at(-1)?.leaderLabelGapMm).toBe(1)
    expect(figure.targetOffice).toBe('pct')
    expect(mock.structures.at(-1)?.failOnRenderFindings).toBe(true)
    expect(mock.structures.at(-1)?.minSheetFillRatio).toBe(0.3)
    expect(mock.structures.at(-1)?.minStrokeWidthMm).toBe(0.2)
    expect(mock.structures.at(-1)?.defaultHiddenLineStyle).toBe('dashed')
    expect(mock.structures.at(-1)?.targetOffice).toBe('pct')
    const assembly = mock.assembly.at(-1)
    expect(assembly?.defaultOffice).toBe('pct')
    expect(assembly?.exportFigure).toBeDefined()
    expect(assembly?.defaultOutputDir).toBe(join(workspace(), 'figures'))
    expect(mock.preview.at(-1)?.exportFigure).toBeDefined()
    const renderCad = mock.renderCad.at(-1)
    expect(renderCad?.enabled).toBe(true)
    expect(renderCad?.executable).toBe(join(workspace(), 'OpenCADStudio'))
    expect(renderCad?.renderTimeoutMs).toBe(4_567)
    expect(renderCad?.plotConfig).toEqual({
      paper: 'ISO_A3_(297.00_x_420.00_MM)',
      plotStyle: 'ocad.ctb',
      windowPaddingRatio: 0.1,
    })
    expect(renderCad?.subprocess?.()).toBeDefined()

    const source = join(workspace(), 'fig.svg')
    writeFileSync(source, '<svg xmlns="http://www.w3.org/2000/svg"><text>图</text></svg>')

    const outline = figure.outlineText
    if (outline === undefined) throw new Error('缺少文字转路径端口')
    expect(await outline({ path: source })).toMatchObject({ ok: false })

    const exportFigure = figure.exportFigure
    if (exportFigure === undefined) throw new Error('缺少格式导出端口')
    expect(await exportFigure({ path: source, outcomePath: join(workspace(), 'fig.pdf'), format: 'pdf' }))
      .toMatchObject({ ok: false })

    const sectionSource = figure.sectionSource
    if (sectionSource === undefined) throw new Error('缺少剖切来源端口')
    expect(await sectionSource.sectionGeometry({
      modelPath: '/abs/model.step',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1] },
      outputDir: workspace(),
    })).toMatchObject({ ok: false })
    expect(await sectionSource.sectionHatch({
      regions: [{ outline: [[0, 0], [10, 0], [10, 10], [0, 10]] }],
      angleDeg: 45,
      spacingMm: 3,
      outputDir: workspace(),
    })).toMatchObject({ ok: false })

    await figure.upsertIndex?.(indexEntry('fig.svg'))
    expect(await figure.loadIndex?.()).toHaveLength(1)

    const structure = mock.structures.at(-1)
    if (structure === undefined) throw new Error('缺少结构投影 deps')
    expect(await structure.render({
      modelPaths: ['/abs/model.step'],
      views: ['iso'],
      scale: 1,
      showHidden: false,
      callouts: [],
      figureNumber: 1,
      outputDir: workspace(),
    })).toMatchObject({ ok: false })
    await structure.upsertIndex?.(indexEntry('structure.svg'))
  })

  it('subprocess 在但 Config 未给可执行路径时仍按探测器解析', async () => {
    await mount({ figureTextToPath: true }, { subprocess: true })
    const figure = mock.figures.at(-1)
    if (figure === undefined) throw new Error('缺少附图生成 deps')
    const outline = figure.outlineText
    if (outline === undefined) throw new Error('缺少文字转路径端口')

    const source = join(workspace(), 'fig2.svg')
    writeFileSync(source, '<svg xmlns="http://www.w3.org/2000/svg"><text>图</text></svg>')
    // 子进程句柄恒失败：无论宿主是否装了 Inkscape，结果都是分类失败。
    const outcome = await outline({ path: source })
    expect(outcome.ok).toBe(false)

    const sectionSource = figure.sectionSource
    if (sectionSource === undefined) throw new Error('缺少剖切来源端口')
    expect(await sectionSource.sectionGeometry({
      modelPath: '/abs/model.step',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1] },
      outputDir: workspace(),
    })).toMatchObject({ ok: false })
    expect(await sectionSource.sectionHatch({
      regions: [{ outline: [[0, 0], [10, 0], [10, 10], [0, 10]] }],
      angleDeg: 45,
      spacingMm: 3,
      outputDir: workspace(),
    })).toMatchObject({ ok: false })

    const structure = mock.structures.at(-1)
    expect(await structure?.render({
      modelPaths: ['/abs/model.step'],
      views: ['iso'],
      scale: 1,
      showHidden: false,
      callouts: [],
      figureNumber: 1,
      outputDir: workspace(),
    })).toMatchObject({ ok: false })
  })

  it('环境变量指定 Inkscape 时导出端口接线且不再带 Config 覆盖', async () => {
    process.env.DSH_INKSCAPE = fakeExecutable('inkscape-env')
    await mount({}, { subprocess: true })
    const figure = mock.figures.at(-1)
    const exportFigure = figure?.exportFigure
    if (exportFigure === undefined) throw new Error('缺少格式导出端口')
    const source = join(workspace(), 'fig3.svg')
    writeFileSync(source, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(await exportFigure({ path: source, outcomePath: join(workspace(), 'fig3.png'), format: 'png' }))
      .toMatchObject({ ok: false })
  })

  it('webServer 端口在解析时读取；显式 baseUrl 优先', async () => {
    // web 服务未挂载：基址解析为 undefined，工具执行时 fail loud。
    await mount({})
    expect(mock.workbench.at(-1)?.resolveBaseUrl?.()).toBeUndefined()
    await mount({}, { webServerPort: 4_310 })
    // 晚绑定：apply 时不采样端口，工具执行时再读服务。
    expect(mock.workbench.at(-1)?.baseUrl).toBeUndefined()
    expect(mock.workbench.at(-1)?.resolveBaseUrl?.()).toBe('http://127.0.0.1:4310')
    await mount({ workbenchBaseUrl: 'http://explicit.example' }, { webServerPort: 4_310 })
    expect(mock.workbench.at(-1)?.baseUrl).toBe('http://explicit.example')
  })
})

describe('registerPatentTools 知识服务接线', () => {
  it('law_search 的法规/指南检索闭包接到知识服务，dispose 时关闭 KG 适配器', async () => {
    const ctx = await mount({}, { knowledge: true })
    const law = mock.law.at(-1)
    if (law === undefined) throw new Error('缺少 law_search deps')
    expect(law.dbPath).toBe(join(workspace(), 'knowledge', 'knowledge.db'))
    // 夹具库只有 KG 表：检索引擎的缺表错误不影响「闭包已接到知识服务」这一事实。
    try {
      law.searchLaw?.('创造性')
    } catch (error) {
      expect(error).toBeInstanceOf(Error)
    }
    try {
      law.searchGuideline?.('创造性')
    } catch (error) {
      expect(error).toBeInstanceOf(Error)
    }
    await ctx.fiber.dispose()
  })

  it('law_search 与 patent_corpus_status 的语料读取闭包接到知识服务', async () => {
    const ctx = await mount({}, { knowledge: true })
    const law = mock.law.at(-1)
    if (law === undefined) throw new Error('缺少 law_search deps')
    const corpusStatus = mock.corpusStatus.at(-1)
    if (corpusStatus === undefined) throw new Error('缺少 patent_corpus_status deps')
    const dbPath = join(workspace(), 'knowledge', 'knowledge.db')
    const fromLaw = law.corpusInfo?.()
    const fromStatus = corpusStatus.corpusInfo?.()
    // 夹具库只有 KG 表：上游索引时间未记录，语料事实退到本机副本时间。
    expect(fromLaw?.dbPath).toBe(dbPath)
    expect(fromLaw?.lastIndexedAt).toBeUndefined()
    expect(fromStatus?.dbPath).toBe(dbPath)
    expect(fromStatus?.fileModifiedAt).toBe(fromLaw?.fileModifiedAt)
    await ctx.fiber.dispose()
  })

  it('wiki 目录缺失时不注入检索面，交给工具报 setup_required', async () => {
    const ctx = await mount({}, { knowledge: true })
    const wiki = mock.wiki.at(-1)
    if (wiki === undefined) throw new Error('缺少 patent_wiki_search deps')
    expect(wiki.searchIn).toBeUndefined()
    expect(wiki.formatAsContext).toBeUndefined()
    expect(wiki.wikiDir).toBe(join(workspace(), 'knowledge', 'wiki'))
    await ctx.fiber.dispose()
  })

  it('wiki 目录存在时把检索闭包接到知识服务', async () => {
    const ctx = await mount({}, { knowledge: true, wiki: true })
    const wiki = mock.wiki.at(-1)
    if (wiki === undefined) throw new Error('缺少 patent_wiki_search deps')
    expect(wiki.searchIn?.('', '创造性', 5)).toEqual([])
    expect(wiki.formatAsContext?.('专利实务/说明书/missing', 100)).toBe('')
    await ctx.fiber.dispose()
  })

  it('patent_case_anchors 的查询闭包接到知识服务的锚点索引', async () => {
    const ctx = await mount({}, { knowledge: true })
    const anchors = mock.anchors.at(-1)
    if (anchors === undefined) throw new Error('缺少 patent_case_anchors deps')
    const hits = anchors.search?.({ topic: '创造性', limit: 2 })
    expect(hits).toHaveLength(2)
    expect(hits?.every(hit => hit.topic === '创造性')).toBe(true)
    await expect.poll(() => ctx.tools.get('patent_case_anchors')).toBeDefined()
    const names = ctx.tools.getAll().map(schema => schema.name).sort()
    expect(names).toHaveLength(48)
    expect(names).toContain('patent_case_anchors')
    await ctx.fiber.dispose()
  })
})

describe('registerPatentTools 可选择服务晚绑定', () => {
  it('knowledge 在插件挂载后才激活时，检索工具仍解析到该服务', async () => {
    const ctx = await mount({})
    expect(mock.law.at(-1)?.dbPath).toBeUndefined()
    expect(mock.law.at(-1)?.corpusInfo).toBeUndefined()
    expect(mock.caseSearch.at(-1)?.search).toBeUndefined()
    expect(mock.caseSearch.at(-1)?.corpusInfo).toBeUndefined()
    expect(mock.corpusStatus.at(-1)?.corpusInfo).toBeUndefined()
    expect(mock.corpusStatus.at(-1)?.dbPath).toBeUndefined()
    const dir = join(workspace(), 'knowledge-late')
    createKgDb(dir)
    new PatentKnowledge(ctx, { knowledgeDir: dir, sourceDbPath: join(dir, 'knowledge.db') })
    expect(mock.law.at(-1)?.dbPath).toBe(join(dir, 'knowledge.db'))
    expect(mock.law.at(-1)?.corpusInfo?.().dbPath).toBe(join(dir, 'knowledge.db'))
    expect(mock.caseSearch.at(-1)?.search).toBeDefined()
    expect(mock.caseSearch.at(-1)?.corpusInfo?.().dbPath).toBe(join(dir, 'knowledge.db'))
    expect(mock.corpusStatus.at(-1)?.dbPath).toBe(join(dir, 'knowledge.db'))
    expect(mock.corpusStatus.at(-1)?.corpusInfo?.().dbPath).toBe(join(dir, 'knowledge.db'))
    await expect.poll(() => ctx.tools.get('patent_case_anchors')).toBeDefined()
    await ctx.fiber.dispose()
  })

  it('imageModel 与图片能力解析器在 llm 晚挂载后仍可用，且 maxTokens 随配置生效', async () => {
    const noRoute = await mount({})
    expect(mock.analyze.at(-1)?.imageModel).toBeUndefined()
    expect(mock.analyze.at(-1)?.resolveImageInputModalities).toBeUndefined()
    expect(mock.preview.at(-1)?.resolveImageInputModalities).toBeUndefined()
    await noRoute.fiber.dispose()

    const withRoute = await mount({ provider: 'p', model: 'm', maxTokens: 32 })
    expect(mock.analyze.at(-1)?.imageModel).toBeUndefined()
    const llmKey: string = 'llm'
    const seen: { provider: string; model: string; maxTokens?: number }[] = []
    withRoute.provide(llmKey, {
      stream: async function* (options: { provider: string; model: string; maxTokens?: number }) {
        seen.push({
          provider: options.provider,
          model: options.model,
          ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
        })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
      resolveModelInfo: async () => ({ inputModalities: ['image'] }),
    } as never)
    const imageModel = mock.analyze.at(-1)?.imageModel
    expect(imageModel?.route).toEqual({ provider: 'p', model: 'm' })
    expect(mock.analyze.at(-1)?.resolveImageInputModalities).toBeDefined()
    await expect(mock.analyze.at(-1)?.resolveImageInputModalities?.('p', 'm')).resolves.toEqual(['image'])
    expect(mock.preview.at(-1)?.resolveImageInputModalities).toBeDefined()
    await expect(mock.preview.at(-1)?.resolveImageInputModalities?.('p', 'm')).resolves.toEqual(['image'])
    const events: unknown[] = []
    if (imageModel === undefined) throw new Error('缺少 imageModel 端口')
    for await (const event of imageModel.stream({ messages: [{ role: 'user', content: 'ping' }] })) events.push(event)
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(seen.at(-1)).toEqual({ provider: 'p', model: 'm', maxTokens: 32 })
    await withRoute.fiber.dispose()

    const noCap = await mount({ provider: 'p', model: 'm' })
    noCap.provide(llmKey, { stream: async function* () { yield { type: 'done' } } } as never)
    expect(mock.analyze.at(-1)?.imageModel?.route).toEqual({ provider: 'p', model: 'm' })
    await noCap.fiber.dispose()
  })

  it('attachments 在插件挂载后才激活时，saveImage 闭包仍解析到该服务', async () => {
    const ctx = await mount({})
    const deps = mock.analyze.at(-1)
    await expect(deps?.saveImage?.({ data: Buffer.from('x'), mediaType: 'image/png', name: 'x.png' }))
      .rejects.toMatchObject({ code: 'setup_required' })
    const key: string = 'attachments'
    const ref = { id: 'att-late', mediaType: 'image/png', size: 1 }
    ctx.provide(key, { saveImage: async () => ref })
    await expect(deps?.saveImage?.({ data: Buffer.from('x'), mediaType: 'image/png', name: 'x.png' }))
      .resolves.toEqual(ref)
    await ctx.fiber.dispose()
  })

  it('preview 导出端口按访问时探测 Inkscape，附件保存晚绑定 dsh-attachment', async () => {
    const late = join(workspace(), 'inkscape-late')
    const ctx = await mount({ inkscapeExecutable: late }, { subprocess: true })
    const deps = mock.preview.at(-1)
    expect(deps?.exportFigure).toBeUndefined()
    writeFileSync(late, '')
    expect(deps?.exportFigure).toBeDefined()

    await expect(deps?.saveImage?.({ data: Buffer.from('x'), mediaType: 'image/png', name: 'x.png' }))
      .rejects.toMatchObject({ code: 'setup_required' })
    const key: string = 'attachments'
    const ref = { attachmentId: 'att-late', mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
    ctx.provide(key, { saveImage: async () => ref })
    await expect(deps?.saveImage?.({ data: Buffer.from('x'), mediaType: 'image/png', name: 'x.png' }))
      .resolves.toEqual(ref)
    await ctx.fiber.dispose()
  })
})

describe('输出路径锚定部署工作区根', () => {
  it('缺省路径落在工作区根下，不跟随进程目录', async () => {
    const root = workspace()
    const elsewhere = mkdtempSync(join(tmpdir(), 'dsh-wiring-cwd-'))
    const previous = process.cwd()
    try {
      process.chdir(elsewhere)
      await mount({}, { workspaceRoot: root })
    } finally {
      process.chdir(previous)
      rmSync(elsewhere, { recursive: true, force: true })
    }

    expect(mock.figures.at(-1)?.outputDir).toBeUndefined()
    expect(mock.structures.at(-1)?.outputDir).toBeUndefined()
    expect(mock.noteDirs.at(-1)).toBe(resolve(root, '99-知识库'))
    expect(mock.noteDirs.at(-1)?.startsWith(elsewhere)).toBe(false)

    const figureUpsert = vi.spyOn(figureIndexStore, 'upsert').mockResolvedValue(undefined)
    const figureLoad = vi.spyOn(figureIndexStore, 'load').mockResolvedValue({ entries: [] })
    const chemistryUpsert = vi.spyOn(chemistryIndexStore, 'upsert').mockResolvedValue(undefined)
    const figure = mock.figures.at(-1)
    await figure?.upsertIndex?.(indexEntry(join(root, 'fig.png')))
    await figure?.loadIndex?.()
    const chemistryEntry: ChemistryIndexEntry = {
      sourceKey: 'text:x',
      analyzedAt: new Date(0).toISOString(),
      analysis: {
        kind: 'formula',
        chosenIndex: 0,
        candidates: [],
        names: [],
        warnings: [],
        confidence: 0,
        needHumanReview: true,
        usable: false,
        modelUsed: 'test',
      },
    }
    await mock.chemistry.at(-1)?.upsertIndex?.(chemistryEntry)
    expect(figureUpsert).toHaveBeenCalledWith(resolve(root, DEFAULT_FIGURE_INDEX_RELATIVE_PATH), expect.anything())
    expect(figureLoad).toHaveBeenCalledWith(resolve(root, DEFAULT_FIGURE_INDEX_RELATIVE_PATH))
    expect(chemistryUpsert).toHaveBeenCalledWith(
      resolve(root, DEFAULT_CHEMISTRY_INDEX_RELATIVE_PATH),
      expect.objectContaining({ sourceKey: 'text:x' }),
    )
  })

  it('相对配置路径也相对于工作区根', async () => {
    const root = workspace()
    await mount({
      noteDir: 'notes',
      figureOutputDir: 'out',
      figureIndexFile: 'figures.json',
      chemistryIndexFile: 'chem.json',
    }, { workspaceRoot: root })
    expect(mock.noteDirs.at(-1)).toBe(resolve(root, 'notes'))
    expect(mock.figures.at(-1)?.outputDir).toBe(resolve(root, 'out'))
  })

  it('原子标号分配端口写到配置的标号表文件', async () => {
    const numerals = join(workspace(), 'figure-numerals.json')
    await mount({ figureNumeralsFile: numerals })
    const allocate = mock.figures.at(-1)?.allocateNumerals
    if (allocate === undefined) throw new Error('缺少原子标号分配端口')

    const first = await allocate('case-1', [{ componentId: 'shell', label: '壳体' }], {})
    expect(first.assignments).toEqual([{ id: 'shell', numeral: '100' }])
    const second = await allocate('case-1', [{ componentId: 'shell', label: '壳体' }], {})
    expect(second.assignments).toEqual([{ id: 'shell', numeral: '100' }])
  })

  it('五个路径都是绝对路径时输出路径不依赖工作区根', async () => {
    const root = workspace()
    await mount({
      noteDir: join(root, 'notes'),
      figureOutputDir: join(root, 'figures'),
      figureIndexFile: join(root, 'figures-index.json'),
      figureNumeralsFile: join(root, 'figure-numerals.json'),
      chemistryIndexFile: join(root, 'chemistry-index.json'),
    }, { workspaceRoot: false })
    expect(mock.noteDirs.at(-1)).toBe(join(root, 'notes'))
    expect(mock.figures.at(-1)?.outputDir).toBe(join(root, 'figures'))
  })

  it('未配置 figureOutputDir 时不把 patent/figures 当成缺省，也不因此要求工作区根', async () => {
    const root = workspace()
    await mount({
      noteDir: join(root, 'notes'),
      figureIndexFile: join(root, 'figures-index.json'),
      figureNumeralsFile: join(root, 'figure-numerals.json'),
      chemistryIndexFile: join(root, 'chemistry-index.json'),
      workbenchCaseRoot: join(root, 'matters'),
    }, { workspaceRoot: false })
    expect(mock.figures.at(-1)?.outputDir).toBeUndefined()
    expect(mock.figures.at(-1)?.workRoot).toBe(join(root, 'matters'))
    expect(mock.structures.at(-1)?.outputDir).toBeUndefined()
    expect(mock.structures.at(-1)?.workRoot).toBe(join(root, 'matters'))
    expect(mock.preview.at(-1)?.workspaceRoot).toBeUndefined()
  })

  it('未配置 workbenchCaseRoot 时不把部署工作区根当作案卷工作根', async () => {
    const root = workspace()
    await mount({
      noteDir: join(root, 'notes'),
      figureIndexFile: join(root, 'figures-index.json'),
      figureNumeralsFile: join(root, 'figure-numerals.json'),
      chemistryIndexFile: join(root, 'chemistry-index.json'),
    }, { workspaceRoot: root })
    expect(mock.figures.at(-1)?.workRoot).toBeUndefined()
    expect(mock.structures.at(-1)?.workRoot).toBeUndefined()
  })

  it('provider 与 model 只配置一个时加载失败，不静默改用宿主默认模型', async () => {
    await expect(mount({ provider: 'only-provider' })).rejects.toThrow(/必须同时配置/)
    await expect(mount({ model: 'only-model' })).rejects.toThrow(/必须同时配置/)
  })

  it('没有工作区根且路径缺省时加载失败', async () => {
    await expect(mount({}, { workspaceRoot: false })).rejects.toThrow(/不会写入进程目录/)
  })

  it('工作区根为空串时与缺席相同', async () => {
    await expect(mount({}, { workspaceRoot: '' })).rejects.toThrow(/不会写入进程目录/)
  })

  it('工作区根不是绝对路径时加载失败', async () => {
    await expect(mount({}, { workspaceRoot: 'relative-root' })).rejects.toThrow(/必须是绝对路径/)
  })

  it('相对路径在没有工作区根时加载失败', async () => {
    await expect(mount({ figureIndexFile: 'figures.json' }, { workspaceRoot: false })).rejects.toThrow(/figureIndexFile/)
  })

  it('未配置 workflowStageBudget 时回落到仓库默认哨兵 29，拒绝 30 阶段披露链', async () => {
    await expect(mount({}, { omitStageBudget: true }))
      .rejects.toThrow(/patent_disclosure_v1 的阶段数 30 超出预算 29/)
  })

  it('figure-consistency handler 读取配置的标号表，并由开关切换到不适用', async () => {
    const numeralsPath = join(workspace(), 'figure-numerals.json')
    writeFileSync(numeralsPath, JSON.stringify({
      version: 1,
      entries: [{
        scope: 'case-1',
        numerals: [{ componentId: 'housing', label: '壳体', numeral: '10' }],
      }],
    }))
    await mount({ figureNumeralsFile: numeralsPath })
    const enabled = globalStageHandlerRegistry.lookup('figure-consistency')
    if (enabled === undefined) throw new Error('figure-consistency handler 未注册')
    const assessed = await enabled.execute({
      state: { caseId: 'case-1', specification: '## 具体实施方式\n所述壳体10固定。', has_drawings: true },
    })
    expect(assessed['figure_consistency_scope']).toBe('case-1')
    expect(assessed['figure_consistency_passed']).toBe(true)

    await mount({ figureNumeralsFile: numeralsPath, figureConsistencyEnabled: false })
    const disabled = globalStageHandlerRegistry.lookup('figure-consistency')
    if (disabled === undefined) throw new Error('figure-consistency handler 未注册')
    const notApplicable = await disabled.execute({
      state: { caseId: 'case-1', specification: '## 具体实施方式\n所述壳体10固定。', drawing_count: 1 },
    })
    expect(notApplicable['figure_consistency_scope']).toBe('not_applicable')
  })

  it('spec-check handler 缺 numeral_table 时读取配置的标号表', async () => {
    const numeralsPath = join(workspace(), 'figure-numerals.json')
    writeFileSync(numeralsPath, JSON.stringify({
      version: 1,
      entries: [{
        scope: 'case-1',
        numerals: [{ componentId: 'housing', label: '壳体', numeral: '10' }],
      }],
    }))
    await mount({ figureNumeralsFile: numeralsPath })
    const handler = globalStageHandlerRegistry.lookup('spec-check')
    if (handler === undefined) throw new Error('spec-check handler 未注册')
    const checked = await handler.execute({
      state: {
        caseId: 'case-1',
        specification: '## 具体实施方式\n所述壳体10固定。',
        figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '10' }] }],
      },
    })
    expect(checked['numeral_table']).toEqual([{ numeral: '10' }])
    expect(checked['spec_check_warnings']).not.toContainEqual(expect.stringContaining('未找到与本案匹配'))
  })
})

describe('figure capability wiring', () => {
  it('reads configured font files at load and fails setup when one is missing', async () => {
    const fontPath = join(workspace(), '宋体.ttf')
    writeFileSync(fontPath, 'font-bytes')
    await mount({ figureFontFiles: [fontPath] })
    const deps = mock.buildArtifact.at(-1)
    if (deps === undefined) throw new Error('build_pdir_figure_artifact 未注册')
    expect(deps.fontFiles).toEqual([
      { family: '宋体', sha256: createHash('sha256').update('font-bytes').digest('hex') },
    ])

    await expect(mount({ figureFontFiles: [join(workspace(), 'missing.ttf')] }))
      .rejects.toThrow(/字体文件不可读/)
  })

  it('reports mechanical solver readiness from feature flags, subprocess and FreeCAD executable', async () => {
    const freecad = fakeExecutable('freecadcmd')
    await mount({
      mechanicalStructureEnabled: true,
      mechanicalAssemblyEnabled: true,
      freecadExecutable: freecad,
    }, { subprocess: true })
    const ready = mock.buildArtifact.at(-1)?.mechanicalReady
    expect(ready?.('mechanical.structure')).toBe(true)
    expect(ready?.('mechanical.assembly')).toBe(true)
    expect(ready?.('mechanical.section')).toBe(false)

    await mount({
      mechanicalStructureEnabled: true,
      mechanicalAssemblyEnabled: true,
      freecadExecutable: freecad,
    })
    expect(mock.buildArtifact.at(-1)?.mechanicalReady?.('mechanical.structure')).toBe(false)

    await mount({
      mechanicalStructureEnabled: true,
      freecadExecutable: join(workspace(), 'missing-freecad'),
    }, { subprocess: true })
    expect(mock.buildArtifact.at(-1)?.mechanicalReady?.('mechanical.structure')).toBe(false)

    await mount({ freecadExecutable: freecad }, { subprocess: true })
    expect(mock.buildArtifact.at(-1)?.mechanicalReady?.('mechanical.structure')).toBe(false)
    expect(mock.buildArtifact.at(-1)?.mechanicalReady?.('mechanical.assembly')).toBe(false)

    await mount({ mechanicalStructureEnabled: true, freecadExecutable: freecad }, { subprocess: true })
    expect(mock.buildArtifact.at(-1)?.mechanicalReady?.('mechanical.assembly')).toBe(false)
  })

  it('passes the deployment workspace root to add_patent_figure_references', async () => {
    await mount({})
    expect(mock.addReferences.at(-1)?.workspaceRoot).toBe(workspace())
  })

  it('resolves the capability and approval services lazily for the figure tools', async () => {
    const ctx = await mount({})
    const capabilitiesKey: string = 'patentFigureCapabilities'
    const verifier = { verify: async () => ({ ok: true }) }
    ctx.provide(capabilitiesKey, { approvals: verifier })
    const approvalKey: string = 'approval'
    const approval = { request: async () => ({}) }
    ctx.provide(approvalKey, approval)

    expect(mock.verifyFigure.at(-1)?.approvals?.()).toBe(verifier)
    expect(mock.verifyFigure.at(-1)?.approvalsForScope?.(
      createMemoryFigurePort().scopeFor({ action: 'figure.verify' }),
    )).toBeDefined()
    expect(mock.buildArtifact.at(-1)?.approvals?.()).toBe(verifier)
    expect(mock.assembly.at(-1)?.figureCapabilities?.()?.approvals).toBe(verifier)
    expect(mock.recordReview.at(-1)?.approval?.()).toBe(approval)
  })

  it('publishes the capability providers only when enabled, with configured issuer and key', async () => {
    const enabled = await mount({
      provideFigureCapabilities: true,
      figureApprovalIssuer: 'dsh-patent',
      figureApprovalKey: 'secret',
      figureMinFontMm: 2,
    })
    expect(enabled.get('patentFigureCapabilities')).toBeDefined()

    const defaults = await mount({ provideFigureCapabilities: true })
    expect(defaults.get('patentFigureCapabilities')).toBeDefined()

    const disabled = await mount({})
    expect(disabled.get('patentFigureCapabilities')).toBeUndefined()
  })

  it('reports deployment capability booleans without exposing the signing key', async () => {
    const fontPath = join(workspace(), '宋体.ttf')
    writeFileSync(fontPath, 'font-bytes')
    const ctx = await mount({
      provideFigureCapabilities: true,
      figureApprovalIssuer: 'dsh-patent',
      figureApprovalKey: 'top-secret-signing-key',
      figureFontFiles: [fontPath],
    })
    const approvalKey: string = 'approval'
    ctx.provide(approvalKey, { request: async () => ({}) })
    const deployment = mock.buildArtifact.at(-1)?.deployment?.()
    expect(deployment).toEqual({
      approvalVerifier: true,
      filingProviders: true,
      signingIssuer: true,
      signingKey: true,
      approvalService: true,
    })
    expect(JSON.stringify(deployment)).not.toContain('top-secret-signing-key')

    await mount({})
    expect(mock.buildArtifact.at(-1)?.deployment?.()).toEqual({
      approvalVerifier: false,
      filingProviders: false,
      signingIssuer: false,
      signingKey: false,
      approvalService: false,
    })

    await expect(mount({ provideFigureCapabilities: true, figureApprovalIssuer: 'dsh-patent' }))
      .rejects.toThrow(/Config\.figureApprovalKey/)
    await expect(mount({ figureApprovalKey: 'key-only-secret' }))
      .rejects.toThrow(/Config\.figureApprovalIssuer/)
    await expect(mount({ figureApprovalIssuer: ' ', figureApprovalKey: ' ' }))
      .rejects.toThrow(/Config\.figureApprovalIssuer|Config\.figureApprovalKey/)

    const partial = await mount({})
    const capabilitiesKey: string = 'patentFigureCapabilities'
    partial.provide(capabilitiesKey, { approvals: { verify: async () => ({}) } })
    expect(mock.buildArtifact.at(-1)?.deployment?.()).toMatchObject({
      approvalVerifier: true,
      filingProviders: false,
    })
  })
})

describe('PFIE 旁路工具开关', () => {
  it('按三个部署开关分别注册对应工具', async () => {
    const defaults = await mount({})
    expect(defaults.tools.get('pfie_relation_review')).toBeUndefined()
    expect(defaults.tools.get('pfie_core_summary')).toBeUndefined()
    expect(defaults.tools.get('pfie_explore')).toBeUndefined()

    const enabled = await mount({
      pfieRelationReviewEnabled: true,
      pfieCoreSummaryEnabled: true,
      pfieExplorationEnabled: true,
    })
    expect(enabled.tools.get('pfie_relation_review')).toBeDefined()
    expect(enabled.tools.get('pfie_core_summary')).toBeDefined()
    expect(enabled.tools.get('pfie_explore')).toBeDefined()
  })
})
