/**
 * baseline corpus 的回放与录制。
 *
 * corpus 是 M0/M1 等价性验收的唯一口径（总方案 §8）：每个用例登记输入、产物字节、
 * 诊断与文件副作用，并记录外部版本。回放只使用签入的录制 fixture，不要求在 CI
 * 宿主机上安装 FreeCAD；录制模式才调用真实的 dot / Inkscape / FreeCAD。
 * @module @deepseek-ai/dsh-patent-tools/tests/figure-baseline-harness
 */

import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { graphvizVersion } from '@viz-js/viz'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { createGeneratePatentFigureTool } from '../src/tool/generate-patent-figure.ts'
import type { GeneratePatentFigureDeps } from '../src/tool/figure-input.ts'
import { createGenerateStructureFigureTool } from '../src/tool/generate-structure-figure.ts'
import type { GenerateStructureFigureDeps } from '../src/tool/structure-types.ts'
import { renderWithVizWasm } from '../src/figure/viz-wasm-renderer.ts'
import { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS, renderWithGraphviz } from '../src/figure/graphviz-renderer.ts'
import {
  DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
  findFreeCadCmd,
  renderSectionGeometry,
  renderSectionHatch,
  renderStructureViews,
} from '../src/figure/freecad-renderer.ts'
import type {
  SectionGeometrySpec,
  SectionHatchOutcome,
  SectionHatchSpec,
  StructureRenderOutcome,
  StructureRenderSpec,
} from '../src/figure/freecad-renderer.ts'
import type { SectionGeometry } from '../src/figure/freecad-section-geometry.ts'
import type { StructureManifest } from '../src/tool/structure-types.ts'
import { DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS, findInkscape, outlineSvgText } from '../src/figure/inkscape-renderer.ts'
import type { FigureNumeralItem } from '../src/figure/numeral-store.ts'
import { stripSvgIdentityAdditions } from '../src/figure/svg-identity.ts'

/** corpus 根目录。 */
export const BASELINE_ROOT = join(import.meta.dirname, 'fixtures', 'figure-baseline')

/** 附图 fixture 目录（STEP 模型与语料共用）。 */
export const FIXTURES_ROOT = join(import.meta.dirname, 'fixtures')

/** 四类渲染入口（总方案 §2）。 */
export type BaselineEntry = 'vector' | 'dot' | 'structure' | 'section-source'

/** 每类入口必须登记的四种输入。 */
export type BaselineCoverage = 'minimal' | 'complete' | 'boundary' | 'invalid'

/** 回放依赖的宿主外部版本。 */
export type BaselineRequires = 'graphviz-cli' | 'inkscape'

/** 一个 corpus 用例的登记项。 */
export type BaselineCase = {
  /** 稳定标识，也是用例目录名。 */
  id: string
  /** 渲染入口类别。 */
  entry: BaselineEntry
  /** 输入覆盖级别。 */
  coverage: BaselineCoverage
  /** 工具名。 */
  tool: 'generate_patent_figure' | 'generate_structure_figure'
  /** DOT 渲染器；缺省为进程内 WASM。 */
  renderer?: 'graphviz-cli'
  /** 是否为剖视图安装 FreeCAD 端口。 */
  sectionSource?: boolean
  /** 是否注入文字转路径端口。 */
  outlineText?: boolean
  /** 录制 fixture 的相对目录（structure / section-source）。 */
  recorded?: string
  /** 剖切几何录制的相对目录；缺省用 `recorded`，供共用同一份几何的用例指向同一目录。 */
  sectionGeometryRecorded?: string
  /** 仅在该外部工具版本与录制一致时回放。 */
  requires?: BaselineRequires
  /** 宿主注入的跨图标号种子。 */
  seededNumerals?: readonly FigureNumeralItem[]
}

/** M3 数值容差：等价比较、端子尺寸与净距起点；修改需要显式评审。 */
export type BaselineTolerances = {
  /** 图型新旧模式的等价比较容差。 */
  equivalent: {
    /** 直绘图型：同一布局函数的浮点舍入上限（毫米）。 */
    vectorMm: number
    /** Graphviz 图型：点坐标与毫米换算的容差（点）。 */
    dotPt: number
    /** 结构线稿的件号锚点归属校验容差（毫米）。 */
    structureAnchorMm: number
    /** 剖切来源回放录制的几何容差（毫米）。 */
    sectionSourceMm: number
  }
  /** 端子尺寸（毫米）。 */
  terminal: {
    dotDiameterMm: number
    arrowLengthMm: number
    arrowWidthMm: number
    thinWallMaxMm: number
  }
  /** 净距起点（毫米）。 */
  gap: {
    /** 引线端到标号文字框边的判定容差。 */
    leaderLabelToleranceMm: number
    /** 按图型分档的净距下限。 */
    clearanceMm: Readonly<Record<string, number>>
  }
}

/** corpus 清单。 */
export type BaselineManifest = {
  version: number
  recordedAt: string
  tolerances: BaselineTolerances
  cases: BaselineCase[]
}

/** 录制时的环境版本。 */
export type BaselineEnvironment = {
  recordedAt: string
  platform: string
  node: string
  graphvizWasm: string
  graphvizCli?: string
  inkscape?: string
  freecad?: string
  font: string
}

/** 一次运行中被观察到的文件。 */
export type ObservedFile = {
  path: string
  sha256: string
  bytes: Buffer
}

/** 一次运行的可比快照。 */
export type BaselineSnapshot = {
  ok: boolean
  value?: unknown
  error?: { name: string; code: string; message: string }
  files: ObservedFile[]
  aux?: unknown
}

/** 回放或录制结果。 */
export type BaselineReplay =
  | { status: 'passed'; snapshot: BaselineSnapshot }
  | { status: 'not_applicable'; reason: string }

/**
 * 身份等价基线：剥离关联标识新增属性与身份专用包装后的产物摘要。
 *
 * 该文件首次录制后冻结；后续重录只能改动 `expected`，剥离结果必须保持不变。
 */
export type BaselineLegacy = {
  files: { path: string; sha256: string }[]
}

/**
 * 读取 corpus 清单。
 * @returns 清单对象。
 */
export function loadManifest(): BaselineManifest {
  return JSON.parse(readFileSync(join(BASELINE_ROOT, 'manifest.json'), 'utf8')) as BaselineManifest
}

/**
 * 读取录制环境。
 * @returns 环境版本。
 */
export function loadRecordedEnvironment(): BaselineEnvironment {
  return JSON.parse(readFileSync(join(BASELINE_ROOT, 'environment.json'), 'utf8')) as BaselineEnvironment
}

/**
 * 解析当前宿主的外部版本。
 * @returns 当前环境版本。
 */
export function currentEnvironment(): BaselineEnvironment {
  const environment: BaselineEnvironment = {
    recordedAt: new Date().toISOString().slice(0, 10),
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    graphvizWasm: graphvizVersion,
    font: 'Helvetica',
  }
  const graphvizCli = commandVersion('dot', ['-V'], 'stderr')
  if (graphvizCli !== undefined) environment.graphvizCli = graphvizCli
  const inkscape = commandVersion('inkscape', ['--version'])
  if (inkscape !== undefined) environment.inkscape = inkscape
  const freecad = freecadExecutable()
  const freecadVersion = freecad === undefined ? undefined : commandVersion(freecad, ['--version'])
  if (freecadVersion !== undefined) environment.freecad = freecadVersion
  return environment
}

/**
 * 判断本机能否按录制环境回放该用例。
 * @param testCase - corpus 用例。
 * @param recorded - 录制环境。
 * @param current - 当前环境。
 * @returns 不适用原因；可以回放时为 undefined。
 */
export function skipReason(
  testCase: BaselineCase,
  recorded: BaselineEnvironment,
  current: BaselineEnvironment,
): string | undefined {
  if (testCase.requires === 'graphviz-cli') {
    if (current.graphvizCli === undefined) return '宿主没有 graphviz dot'
    if (current.graphvizCli !== recorded.graphvizCli) {
      return `graphviz ${current.graphvizCli} 与录制版本 ${recorded.graphvizCli ?? '未记录'} 不同`
    }
  }
  if (testCase.requires === 'inkscape') {
    if (current.inkscape === undefined) return '宿主没有 Inkscape'
    if (current.inkscape !== recorded.inkscape) {
      return `Inkscape ${current.inkscape} 与录制版本 ${recorded.inkscape ?? '未记录'} 不同`
    }
  }
  return undefined
}

/**
 * 回放一个用例；同一快照连续运行两次，先证明本机重复运行一致，再与录制比较。
 * @param testCase - corpus 用例。
 * @param recorded - 录制环境（用于版本门禁）。
 * @returns 回放结果或跳过原因。
 */
export async function replayCase(
  testCase: BaselineCase,
  recorded: BaselineEnvironment,
): Promise<BaselineReplay> {
  const current = currentEnvironment()
  const skip = skipReason(testCase, recorded, current)
  if (skip !== undefined) return { status: 'not_applicable', reason: skip }
  const first = await runCase(testCase, false)
  const second = await runCase(testCase, false)
  assertDeterministic(testCase, first, second)
  compareExpected(testCase, second)
  return { status: 'passed', snapshot: second }
}

/**
 * 读取一个用例的输入，并把 `<fixtures>`／`<baseline>` 标记展开为绝对路径。
 * @param testCase - corpus 用例。
 * @returns 输入 JSON。
 */
export function loadCaseInput(testCase: BaselineCase): JsonValue {
  const caseDir = join(BASELINE_ROOT, 'cases', testCase.id)
  return expandTokens(JSON.parse(readFileSync(join(caseDir, 'input.json'), 'utf8'))) as JsonValue
}

/**
 * 用调用方给出的输入回放一个用例，并与录制期望逐字节比较。
 *
 * 与 {@link replayCase} 共用工具装配、确定性检查、诊断与文件副作用比较；
 * 用于 PDIR 往返后重建的旧工具输入。
 * @param testCase - corpus 用例。
 * @param recorded - 录制环境（用于版本门禁）。
 * @param input - 待回放的输入 JSON。
 * @returns 回放结果或跳过原因。
 */
export async function replayCaseWithInput(
  testCase: BaselineCase,
  recorded: BaselineEnvironment,
  input: JsonValue,
): Promise<BaselineReplay> {
  const current = currentEnvironment()
  const skip = skipReason(testCase, recorded, current)
  if (skip !== undefined) return { status: 'not_applicable', reason: skip }
  const first = await runCase(testCase, false, input)
  const second = await runCase(testCase, false, input)
  assertDeterministic(testCase, first, second)
  compareExpected(testCase, second)
  return { status: 'passed', snapshot: second }
}

/**
 * 录制一个用例：连续运行两次证明确定性，再写入 expected 与 fixture。
 * @param testCase - corpus 用例。
 */
export async function recordCase(testCase: BaselineCase): Promise<void> {
  const first = await runCase(testCase, true)
  const second = await runCase(testCase, true)
  assertDeterministic(testCase, first, second)
  writeExpected(testCase, first)
}

/**
 * 录制全部用例并写入 environment.json。
 * @param manifest - corpus 清单。
 */
export async function recordAll(manifest: BaselineManifest): Promise<void> {
  for (const testCase of manifest.cases) await recordCase(testCase)
  recordLegacyBaselines(manifest)
  writeFileSync(
    join(BASELINE_ROOT, 'environment.json'),
    `${JSON.stringify(currentEnvironment(), null, 2)}\n`,
  )
}

/**
 * 为缺少 `legacy.json` 的用例登记身份等价基线；已有文件保持冻结。
 * @param manifest - corpus 清单。
 */
export function recordLegacyBaselines(manifest: BaselineManifest): void {
  for (const testCase of manifest.cases) {
    const target = legacyPath(testCase)
    if (existsSync(target)) continue
    const files = recordedFiles(testCase)
    writeFileSync(target, `${JSON.stringify({
      files: files.map(file => ({ path: file.path, sha256: legacySha256(file) })),
    }, null, 2)}\n`)
  }
}

/**
 * 校验全部用例的录制产物剥离新增属性与包装后仍与冻结基线一致。
 * @param manifest - corpus 清单。
 * @returns 逐条不符说明；全部一致时为空数组。
 */
export function verifyLegacyBaselines(manifest: BaselineManifest): string[] {
  const failures: string[] = []
  for (const testCase of manifest.cases) {
    let legacy: BaselineLegacy
    try {
      legacy = loadLegacyBaseline(testCase)
    } catch {
      failures.push(`${testCase.id} 缺少 legacy.json`)
      continue
    }
    const files = recordedFiles(testCase)
    const expected = new Map(legacy.files.map(file => [file.path, file.sha256]))
    for (const file of files) {
      const frozen = expected.get(file.path)
      if (frozen === undefined) {
        failures.push(`${testCase.id} 的 ${file.path} 没有 legacy 摘要`)
        continue
      }
      const actual = legacySha256(file)
      if (actual !== frozen) failures.push(`${testCase.id} 的 ${file.path} 剥离后字节与 legacy 基线不同`)
      expected.delete(file.path)
    }
    for (const path of expected.keys()) failures.push(`${testCase.id} 的 legacy 摘要 ${path} 没有对应产物`)
  }
  return failures
}

/**
 * 读取一个用例的身份等价基线。
 * @param testCase - corpus 用例。
 * @returns 冻结的剥离摘要。
 */
export function loadLegacyBaseline(testCase: BaselineCase): BaselineLegacy {
  return JSON.parse(readFileSync(legacyPath(testCase), 'utf8')) as BaselineLegacy
}

/**
 * 一个用例的身份等价基线路径。
 * @param testCase - corpus 用例。
 * @returns 绝对路径。
 */
function legacyPath(testCase: BaselineCase): string {
  return join(BASELINE_ROOT, 'cases', testCase.id, 'legacy.json')
}

/**
 * 读取录制目录中登记的产物字节。
 * @param testCase - corpus 用例。
 * @returns 按路径排序的产物。
 */
function recordedFiles(testCase: BaselineCase): ObservedFile[] {
  const caseDir = join(BASELINE_ROOT, 'cases', testCase.id)
  const expected = JSON.parse(readFileSync(join(caseDir, 'expected.json'), 'utf8')) as {
    files: { path: string }[]
  }
  return expected.files.map((file) => {
    const bytes = readFileSync(join(caseDir, 'expected', 'files', file.path))
    return { path: file.path, sha256: sha256(bytes), bytes }
  })
}

/**
 * 剥离关联标识新增内容后的产物摘要；非 SVG 保持原字节。
 * @param file - 录制产物。
 * @returns 64 位摘要。
 */
function legacySha256(file: ObservedFile): string {
  if (!file.path.endsWith('.svg')) return file.sha256
  return sha256(Buffer.from(stripSvgIdentityAdditions(file.bytes.toString('utf8')), 'utf8'))
}

/**
 * 校验一次回放产物剥离新增属性与包装后仍与冻结基线一致。
 * @param testCase - corpus 用例。
 * @param files - 本次运行产物。
 */
function compareLegacy(testCase: BaselineCase, files: ObservedFile[]): void {
  const legacy = loadLegacyBaseline(testCase)
  const expected = new Map(legacy.files.map(file => [file.path, file.sha256]))
  for (const file of files) {
    const frozen = expected.get(file.path)
    if (frozen === undefined) {
      throw new Error(`baseline 用例 ${testCase.id} 的产物 ${file.path} 没有 legacy 摘要`)
    }
    const actual = legacySha256(file)
    if (actual !== frozen) {
      throw new Error(`baseline 用例 ${testCase.id} 的产物 ${file.path} 剥离关联标识后与冻结基线不同`)
    }
    expected.delete(file.path)
  }
  for (const path of expected.keys()) {
    throw new Error(`baseline 用例 ${testCase.id} 的 legacy 摘要 ${path} 本次没有产物`)
  }
}

/**
 * 断言同一用例两次运行得到同一快照。
 * @param testCase - corpus 用例。
 * @param first - 第一次快照。
 * @param second - 第二次快照。
 */
function assertDeterministic(testCase: BaselineCase, first: BaselineSnapshot, second: BaselineSnapshot): void {
  const left = comparable(first)
  const right = comparable(second)
  if (left !== right) {
    throw new Error(`baseline 用例 ${testCase.id} 两次运行结果不同：\n${left}\n---\n${right}`)
  }
}

/**
 * 把快照压成可比较的 JSON。
 * @param snapshot - 运行快照。
 * @returns 去掉文件字节后的稳定 JSON。
 */
function comparable(snapshot: BaselineSnapshot): string {
  return JSON.stringify({
    ok: snapshot.ok,
    value: snapshot.value,
    error: snapshot.error,
    aux: snapshot.aux,
    files: snapshot.files.map(file => ({ path: file.path, sha256: file.sha256 })),
  }, null, 2)
}

/**
 * 执行一个用例并收集产物、诊断与副作用。
 * @param testCase - corpus 用例。
 * @param record - 为 true 时调用真实外部渲染并写录制 fixture。
 * @returns 运行快照。
 */
async function runCase(
  testCase: BaselineCase,
  record: boolean,
  inputOverride?: JsonValue,
): Promise<BaselineSnapshot> {
  const caseDir = join(BASELINE_ROOT, 'cases', testCase.id)
  const input = inputOverride === undefined
    ? expandTokens(JSON.parse(readFileSync(join(caseDir, 'input.json'), 'utf8')))
    : expandTokens(inputOverride)
  const dir = mkdtempSync(join(tmpdir(), 'dsh-baseline-'))
  const outDir = join(dir, 'out')
  mkdirSync(outDir)
  const aux: Record<string, unknown> = {}
  try {
    const tool = buildTool(testCase, { outDir, dir, aux, record })
    try {
      const value = await tool.execute(input, { signal: new AbortController().signal } as never)
      return {
        ok: true,
        value: normalizeValue(value, dir),
        files: collectFiles(outDir, dir),
        ...(Object.keys(aux).length === 0 ? {} : { aux }),
      }
    } catch (error) {
      return {
        ok: false,
        error: normalizeError(error, dir),
        files: collectFiles(outDir, dir),
        ...(Object.keys(aux).length === 0 ? {} : { aux }),
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * 构造用例对应的工具与依赖。
 * @param testCase - corpus 用例。
 * @param context - 输出目录、工作目录、观察槽与录制开关。
 * @returns 工具定义。
 */
function buildTool(
  testCase: BaselineCase,
  context: { outDir: string; dir: string; aux: Record<string, unknown>; record: boolean },
): ToolDefinition {
  if (testCase.tool === 'generate_structure_figure') {
    return createGenerateStructureFigureTool({
      enabled: true,
      outputDir: context.outDir,
      cwd: context.dir,
      render: structureRender(testCase, context.record),
      ...(testCase.outlineText === true ? { outlineText: outlineTextPort() } : {}),
    })
  }
  const deps: GeneratePatentFigureDeps = {
    render: testCase.renderer === 'graphviz-cli'
      ? spec => renderWithGraphviz(realSubprocess(), spec, { renderTimeoutMs: DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS })
      : renderWithVizWasm,
    outputDir: context.outDir,
    cwd: context.dir,
    resolveFont: () => 'Helvetica',
    ...(testCase.outlineText === true ? { outlineText: outlineTextPort() } : {}),
    ...(testCase.sectionSource === true ? { sectionSource: sectionPorts(testCase, context.record) } : {}),
    ...(testCase.seededNumerals === undefined ? {} : {
      loadNumerals: async (): Promise<FigureNumeralItem[]> => [...(testCase.seededNumerals as readonly FigureNumeralItem[])],
      upsertNumerals: async (_scope: string, items: readonly FigureNumeralItem[]): Promise<never[]> => {
        context.aux.writtenNumerals = items
        return []
      },
    }),
  }
  return createGeneratePatentFigureTool(deps)
}

/* ------------------------------------------------------------------ *
 * structure: 真实录制一次 FreeCAD，回放时只读取签入的 manifest 与 SVG
 * ------------------------------------------------------------------ */

/**
 * 结构线稿渲染端口：录制时调用 FreeCAD，回放时复制录制 fixture。
 * @param testCase - corpus 用例。
 * @param record - 是否录制。
 * @returns 渲染端口。
 */
function structureRender(testCase: BaselineCase, record: boolean): GenerateStructureFigureDeps['render'] {
  return async (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
    if (!record) return replayStructure(testCase, spec)
    const executable = freecadExecutable()
    if (executable === undefined) throw new Error(`baseline 录制 ${testCase.id} 需要 freecadcmd`)
    const outcome = await renderStructureViews(realSubprocess(), spec, {
      executable,
      renderTimeoutMs: DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
    })
    if (outcome.ok) storeStructure(testCase, spec, outcome.manifestPath)
    return outcome
  }
}

/**
 * 把一次真实结构投影的 manifest 与视图 SVG 存为 fixture。
 * @param testCase - corpus 用例。
 * @param spec - 渲染请求（用于校验视图集合）。
 * @param manifestPath - 真实渲染写出的 manifest 路径。
 */
function storeStructure(testCase: BaselineCase, spec: StructureRenderSpec, manifestPath: string): void {
  const dir = recordedDir(testCase)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as StructureManifest
  for (const view of manifest.views) {
    const target = join(dir, basename(view.path))
    copyFileSync(view.path, target)
    view.path = basename(view.path)
    for (const anchor of view.anchors) anchor.modelPath = null
  }
  manifest.modelPaths = spec.modelPaths.map(path => normalizeString(path, '\u0000'))
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

/**
 * 用录制 fixture 回放一次结构投影。
 * @param testCase - corpus 用例。
 * @param spec - 当前渲染请求。
 * @returns 成功时写出 manifest 的结果。
 */
function replayStructure(testCase: BaselineCase, spec: StructureRenderSpec): StructureRenderOutcome {
  const dir = recordedDir(testCase)
  const manifestPath = join(dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as StructureManifest
  mkdirSync(spec.outputDir, { recursive: true })
  const requested = new Set<string>([...spec.views, ...(spec.details ?? []).map((_, index) => `detail${index + 1}`)])
  for (const view of manifest.views) {
    if (!requested.has(view.name)) {
      throw new Error(`baseline fixture ${testCase.id} 没有视图 ${view.name}；请重新录制`)
    }
    const target = join(spec.outputDir, `fig${spec.figureNumber}_${view.name}.svg`)
    copyFileSync(join(dir, basename(view.path)), target)
    view.path = target
    for (const anchor of view.anchors) {
      anchor.modelPath = anchor.model === null ? null : (spec.modelPaths[anchor.model] ?? null)
    }
  }
  manifest.modelPaths = [...spec.modelPaths]
  manifest.figureNumber = spec.figureNumber
  manifest.scale = spec.scale
  manifest.showHidden = spec.showHidden
  writeFileSync(join(spec.outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { ok: true, manifestPath: join(spec.outputDir, 'manifest.json') }
}

/* ------------------------------------------------------------------ *
 * section-source: 录制剖切几何与剖面线，回放时注入
 * ------------------------------------------------------------------ */

/**
 * 剖视图来源端口：录制时调用 FreeCAD，回放时按调用顺序读取录制结果。
 * @param testCase - corpus 用例。
 * @param record - 是否录制。
 * @returns 几何与剖面线端口。
 */
function sectionPorts(testCase: BaselineCase, record: boolean): NonNullable<GeneratePatentFigureDeps['sectionSource']> {
  let hatchCalls = 0
  return {
    sectionGeometry: async (spec: SectionGeometrySpec) => {
      if (!record) {
        const dir = sectionGeometryDir(testCase)
        const geometry = JSON.parse(readFileSync(join(dir, 'geometry.json'), 'utf8')) as SectionGeometry
        geometry.model.path = spec.modelPath
        return { ok: true, geometry }
      }
      const executable = freecadExecutable()
      if (executable === undefined) throw new Error(`baseline 录制 ${testCase.id} 需要 freecadcmd`)
      const outcome = await renderSectionGeometry(realSubprocess(), spec, {
        executable,
        renderTimeoutMs: DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
      })
      if (outcome.ok) {
        const dir = sectionGeometryDir(testCase)
        mkdirSync(dir, { recursive: true })
        const geometry = { ...outcome.geometry, model: { ...outcome.geometry.model, path: normalizeString(outcome.geometry.model.path, join(import.meta.dirname, 'fixtures')) } }
        writeFileSync(join(dir, 'geometry.json'), `${JSON.stringify(geometry, null, 2)}\n`)
      }
      return outcome
    },
    sectionHatch: async (spec: SectionHatchSpec) => {
      hatchCalls += 1
      if (!record) {
        const dir = recordedDir(testCase)
        const outcome = JSON.parse(readFileSync(join(dir, `hatch-${hatchCalls}.json`), 'utf8')) as SectionHatchOutcome
        return outcome
      }
      const executable = freecadExecutable()
      if (executable === undefined) throw new Error(`baseline 录制 ${testCase.id} 需要 freecadcmd`)
      const outcome = await renderSectionHatch(realSubprocess(), spec, {
        executable,
        renderTimeoutMs: DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
      })
      if (outcome.ok) {
        const dir = recordedDir(testCase)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `hatch-${hatchCalls}.json`), `${JSON.stringify(outcome, null, 2)}\n`)
      }
      return outcome
    },
  }
}

/* ------------------------------------------------------------------ *
 * 通用端口与文件收集
 * ------------------------------------------------------------------ */

/**
 * 文字转路径端口（真实 Inkscape）。
 * @returns Inkscape 端口。
 */
function outlineTextPort(): NonNullable<GeneratePatentFigureDeps['outlineText']> {
  const executable = findInkscape()
  return spec => outlineSvgText(realSubprocess(), spec, {
    ...(executable === undefined ? {} : { executable }),
    renderTimeoutMs: DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS,
  })
}

/** 把 node:child_process.spawn 适配为 SubprocessRuntime（同真实渲染用例的适配器）。 */
function realSubprocess(): SubprocessRuntime {
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0] as string, spec.argv.slice(1), {
        cwd: spec.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      const stdinData = spec.stdio.stdin === 'ignore' ? '' : (spec.stdio.stdin as { data: string }).data
      child.stdin.end(stdinData)
      const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolveDone) => {
        child.on('close', (code, signal) => { resolveDone({ exitCode: code, signal }) })
      })
      spec.signal?.addEventListener('abort', () => { child.kill('SIGTERM') }, { once: true })
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
        },
        done,
        terminate: () => { child.kill('SIGTERM') },
        waitForExit: () => Promise.resolve(true),
      }
    },
  } as SubprocessRuntime
}

/**
 * 收集输出目录内的文件副作用，并按路径排序。
 * @param outDir - 输出目录。
 * @param tmpDir - 本次临时目录（用于归一化）。
 * @returns 排序后的文件列表。
 */
function collectFiles(outDir: string, tmpDir: string): ObservedFile[] {
  const files: ObservedFile[] = []
  for (const absolute of walk(outDir)) {
    const name = basename(absolute)
    const relativePath = absolute.slice(outDir.length + 1).split('\\').join('/')
    // 复用收据、隐藏中间目录（FreeCAD 几何/脚本）不是交付副作用：回放不重跑 FreeCAD，
    // 它们的字节只说明录制机器的中间状态。
    if (isInternalArtifact(relativePath)) continue
    const bytes = name.endsWith('.json')
      ? Buffer.from(`${JSON.stringify(normalizeValue(JSON.parse(readFileSync(absolute, 'utf8')), tmpDir), null, 2)}\n`)
      : readFileSync(absolute)
    files.push({ path: relativePath, sha256: sha256(bytes), bytes })
  }
  return files.sort((left, right) => left.path.localeCompare(right.path))
}

/**
 * 判断文件是否为内部中间产物。
 * @param relativePath - 相对输出目录的路径（`/` 分隔）。
 * @returns 隐藏目录、复用收据或渲染键文件时为 true。
 */
function isInternalArtifact(relativePath: string): boolean {
  const segments = relativePath.split('/')
  if (segments.some(segment => segment.startsWith('.'))) return true
  const name = segments[segments.length - 1] ?? ''
  return name.endsWith('.render-key')
    || name === 'section-reuse.json'
    || name === 'structure-reuse.json'
    // 规范化输入是正式 artifact 构建的交接文件，不是图面交付物；其绝对路径随临时目录变化。
    || name.endsWith('.figure-input.json')
}

/**
 * 递归列出目录内文件。
 * @param dir - 目录。
 * @returns 文件绝对路径。
 */
function walk(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(path))
    else if (entry.isFile()) found.push(path)
  }
  return found
}

/**
 * 递归归一化字符串里的临时目录与 fixture 绝对路径。
 * @param value - 任意 JSON 值。
 * @param tmpDir - 本次临时目录。
 * @returns 归一化后的值。
 */
function normalizeValue(value: unknown, tmpDir: string): unknown {
  if (typeof value === 'string') return normalizeString(value, tmpDir)
  if (Array.isArray(value)) return value.map(item => normalizeValue(item, tmpDir))
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      // 正式 artifact 交接字段不属于图面基线；路径随临时目录变化。
      if (key.startsWith('figureInput')) continue
      result[key] = normalizeValue(item, tmpDir)
    }
    return result
  }
  return value
}

/**
 * 归一化单个字符串：临时目录与 fixture 根目录换成稳定标记。
 * @param value - 原始字符串。
 * @param tmpDir - 本次临时目录。
 * @returns 稳定字符串。
 */
function normalizeString(value: string, tmpDir: string): string {
  return value
    .split(tmpDir).join('<tmp>')
    .split(FIXTURES_ROOT).join('<fixtures>')
    .split(BASELINE_ROOT).join('<baseline>')
}

/**
 * 错误对象 → 可比记录。
 * @param error - 抛出的值。
 * @param tmpDir - 本次临时目录。
 * @returns 名称、错误码与消息。
 */
function normalizeError(error: unknown, tmpDir: string): { name: string; code: string; message: string } {
  if (error === null || typeof error !== 'object') {
    throw new Error(`baseline 用例抛出非结构化值：${String(error)}`)
  }
  const record = error as { name?: unknown; code?: unknown; message?: unknown }
  return {
    name: typeof record.name === 'string' ? record.name : 'Error',
    code: typeof record.code === 'string' ? record.code : '',
    message: typeof record.message === 'string' ? normalizeString(record.message, tmpDir) : '',
  }
}

/**
 * 递归展开输入里的 `<fixtures>` 与 `<baseline>` 标记。
 * @param value - 输入 JSON 值。
 * @returns 展开后的值。
 */
function expandTokens(value: unknown): unknown {
  if (typeof value === 'string') return value.split('<fixtures>').join(FIXTURES_ROOT).split('<baseline>').join(BASELINE_ROOT)
  if (Array.isArray(value)) return value.map(expandTokens)
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) result[key] = expandTokens(item)
    return result
  }
  return value
}

/**
 * 用例的录制 fixture 目录。
 * @param testCase - corpus 用例。
 * @returns 绝对路径。
 */
function recordedDir(testCase: BaselineCase): string {
  if (testCase.recorded === undefined) throw new Error(`baseline 用例 ${testCase.id} 没有 recorded 目录`)
  return join(BASELINE_ROOT, testCase.recorded)
}

/**
 * 用例的剖切几何录制目录。
 * @param testCase - corpus 用例。
 * @returns 绝对路径。
 */
function sectionGeometryDir(testCase: BaselineCase): string {
  const relative = testCase.sectionGeometryRecorded ?? testCase.recorded
  if (relative === undefined) throw new Error(`baseline 用例 ${testCase.id} 没有剖切几何录制目录`)
  return join(BASELINE_ROOT, relative)
}

/**
 * 解析 freecadcmd；录制时需要它。
 * @returns 可执行路径或 undefined。
 */
function freecadExecutable(): string | undefined {
  return findFreeCadCmd()
}

/**
 * 执行外部命令并解析版本。
 * @param command - 可执行文件。
 * @param args - 参数。
 * @param stream - 版本输出在 stdout 还是 stderr。
 * @returns 原始版本行或 undefined。
 */
function commandVersion(command: string, args: string[], stream: 'stdout' | 'stderr' = 'stdout'): string | undefined {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) return undefined
  const text = stream === 'stdout' ? result.stdout : result.stderr
  return text.trim().split('\n')[0]
}

/**
 * 写 expected.json 与 expected/files。
 * @param testCase - corpus 用例。
 * @param snapshot - 录制快照。
 */
function writeExpected(testCase: BaselineCase, snapshot: BaselineSnapshot): void {
  const expectedDir = join(BASELINE_ROOT, 'cases', testCase.id, 'expected')
  rmSync(expectedDir, { recursive: true, force: true })
  mkdirSync(join(expectedDir, 'files'), { recursive: true })
  for (const file of snapshot.files) {
    const target = join(expectedDir, 'files', file.path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, file.bytes)
  }
  writeFileSync(join(BASELINE_ROOT, 'cases', testCase.id, 'expected.json'), `${JSON.stringify({
    ok: snapshot.ok,
    ...(snapshot.value === undefined ? {} : { value: snapshot.value }),
    ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
    ...(snapshot.aux === undefined ? {} : { aux: snapshot.aux }),
    files: snapshot.files.map(file => ({ path: file.path, sha256: file.sha256 })),
  }, null, 2)}\n`)
}

/**
 * 与录制结果比较。
 * @param testCase - corpus 用例。
 * @param snapshot - 本次运行快照。
 */
function compareExpected(testCase: BaselineCase, snapshot: BaselineSnapshot): void {
  const caseDir = join(BASELINE_ROOT, 'cases', testCase.id)
  const expected = JSON.parse(readFileSync(join(caseDir, 'expected.json'), 'utf8')) as {
    ok: boolean
    value?: unknown
    error?: BaselineSnapshot['error']
    aux?: unknown
    files: { path: string; sha256: string }[]
  }
  const actual = {
    ok: snapshot.ok,
    ...(snapshot.value === undefined ? {} : { value: snapshot.value }),
    ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
    ...(snapshot.aux === undefined ? {} : { aux: snapshot.aux }),
    files: snapshot.files.map(file => ({ path: file.path, sha256: file.sha256 })),
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`baseline 用例 ${testCase.id} 与录制不同：\n实际 ${JSON.stringify(actual, null, 2)}\n录制 ${JSON.stringify(expected, null, 2)}`)
  }
  for (const file of snapshot.files) {
    const recorded = readFileSync(join(caseDir, 'expected', 'files', file.path))
    if (!recorded.equals(file.bytes)) {
      throw new Error(`baseline 用例 ${testCase.id} 的产物 ${file.path} 字节与录制不同`)
    }
  }
  compareLegacy(testCase, snapshot.files)
}

/**
 * 十六进制 sha256。
 * @param bytes - 内容。
 * @returns 64 位摘要。
 */
function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
