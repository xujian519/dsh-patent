/**
 * 对 CAS 中已核验的 CAD 导出模型运行 FreeCAD 几何预检。
 *
 * 宿主先按引用读取原始字节并重算 SHA-256，再物化到本次调用的临时目录；脚本
 * 回传的每个文件摘要必须与宿主重算值一致。失败始终抛结构化 `PatentToolError`，
 * 不会把超时、取消、坏 JSON 或缺字段当成通过。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-precheck
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startSpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import type { SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import type { CadExportFormat } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import type { SubprocessSpawner } from './subprocess-render.ts'
import {
  describeRenderFailure,
  describeRenderThrow,
  quietStdio,
  renderStderr,
  spawnRenderProcess,
} from './subprocess-render.ts'
import { findFreeCadCmd, freecadInstallMessage } from './freecad-renderer.ts'
import { PatentToolError, type PatentToolErrorCode } from '../error.ts'
import type { CadGeometryEvidence, CadGeometryEvidenceSource } from './cad-admission.ts'
import type { CadByteStore } from './pdir/cad-binary-cas.ts'
import {
  CAD_PRECHECK_ALGORITHM_NAME,
  CAD_PRECHECK_ALGORITHM_VERSION,
  CAD_PRECHECK_FILENAME,
  buildCadPrecheckScript,
} from './freecad-cad-precheck-script.ts'

const TOOL = 'cad_geometry_precheck'
const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u

/** 可预检的导出模型及其 CAS 引用。 */
export type CadPrecheckModel = {
  readonly source: SourceContentRef
  readonly format: CadExportFormat
}

/** 一次预检请求。 */
export type CadPrecheckInput = {
  /** 只读 CAS；宿主会再次核对读取到的字节摘要。 */
  readonly store: Pick<CadByteStore, 'read'>
  readonly models: readonly CadPrecheckModel[]
  readonly outputDir: string
  /** 注入的 subprocess 服务。 */
  readonly subprocess: SubprocessSpawner
  /** `Config.freecadExecutable` 对应的路径覆盖。 */
  readonly executable?: string
  /** `Config.freecadRenderTimeoutMs` 对应的执行预算。 */
  readonly timeoutMs: number
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
  /** 提供方另报的几何测量；仅用于记录双方来源与冲突，准入始终采用宿主复算。 */
  readonly providerEvidence?: readonly CadGeometryEvidence[]
}

/** 脚本报告中的单个模型事实。 */
export type CadPrecheckModelResult = {
  readonly index: number
  readonly sha256: string
  readonly shapeNull: boolean
  readonly isValid: boolean
  readonly faces: number
  readonly edges: number
  readonly closedShell: boolean
  readonly manifold: boolean
  readonly volumeMm3: number | null
  readonly boundingBoxMm: readonly [number, number, number] | null
  readonly durationMs: number
  readonly error?: string
}

/** FreeCAD 脚本写出的严格 JSON 报告。 */
export type CadPrecheckReport = {
  readonly schemaVersion: 1
  readonly algorithm: {
    readonly name: typeof CAD_PRECHECK_ALGORITHM_NAME
    readonly version: typeof CAD_PRECHECK_ALGORITHM_VERSION
  }
  readonly freecadVersion: string
  readonly durationMs: number
  readonly models: readonly CadPrecheckModelResult[]
}

/** 预检的严格报告与可直接交给准入评估器的证据。 */
export type CadPrecheckResult = {
  readonly report: CadPrecheckReport
  readonly evidence: readonly CadGeometryEvidence[]
  readonly comparisons: readonly {
    readonly modelSha256: string
    readonly sources: readonly CadGeometryEvidenceSource[]
    readonly conflicts: readonly string[]
  }[]
}

function compareProviderEvidence(
  host: CadGeometryEvidence,
  provider: CadGeometryEvidence | undefined,
): readonly string[] {
  if (provider === undefined) return []
  const conflicts: string[] = []
  const fields = [
    'shapeNull',
    'isValid',
    'faces',
    'edges',
    'closedShell',
    'manifold',
    'volumeMm3',
    'boundingBoxMm',
  ] as const
  for (const field of fields) {
    if (JSON.stringify(host[field]) !== JSON.stringify(provider[field])) {
      conflicts.push(`${field}: host=${JSON.stringify(host[field])}, provider=${JSON.stringify(provider[field])}`)
    }
  }
  return conflicts
}

const EXTENSIONS: Readonly<Record<CadExportFormat, string>> = {
  STEP: 'step',
  IGES: 'iges',
  BREP: 'brep',
}

const EXPECTED_MEDIA: Readonly<Record<CadExportFormat, SourceContentRef['mediaType']>> = {
  STEP: 'model/step',
  IGES: 'model/iges',
  BREP: 'application/octet-stream',
}

function fail(code: PatentToolErrorCode, message: string): never {
  throw new PatentToolError(code, message, { tool: TOOL })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('tool_output_schema_mismatch', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('tool_output_schema_mismatch', `${path}.${key} 不是已支持字段`)
  }
}

function requireFiniteNumber(value: unknown, path: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    fail('tool_output_schema_mismatch', `${path} 必须是大于等于 ${String(minimum)} 的有限数`)
  }
  return value
}

function requireNonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('tool_output_schema_mismatch', `${path} 必须是非负整数`)
  }
  return value
}

function requireSafeString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
    fail('tool_output_schema_mismatch', `${path} 必须是非空安全字符串`)
  }
  return value
}

function requireNullableTuple(value: unknown, path: string): readonly [number, number, number] | null {
  if (value === null) return null
  if (!Array.isArray(value) || value.length !== 3) {
    fail('tool_output_schema_mismatch', `${path} 必须是三个有限数或 null`)
  }
  return [
    requireFiniteNumber(value[0], `${path}[0]`),
    requireFiniteNumber(value[1], `${path}[1]`),
    requireFiniteNumber(value[2], `${path}[2]`),
  ]
}

function parseModel(value: unknown, index: number): CadPrecheckModelResult {
  const path = `report.models[${String(index)}]`
  if (!isRecord(value)) fail('tool_output_schema_mismatch', `${path} 必须是对象`)
  requireKeys(value, path, [
    'index', 'sha256', 'shapeNull', 'isValid', 'faces', 'edges', 'closedShell',
    'manifold', 'volumeMm3', 'boundingBoxMm', 'durationMs',
  ], ['error'])
  if (requireNonNegativeInteger(value['index'], `${path}.index`) !== index) {
    fail('tool_output_schema_mismatch', `${path}.index 必须按输入顺序从 0 递增`)
  }
  const sha256 = requireSafeString(value['sha256'], `${path}.sha256`)
  if (!SHA256.test(sha256)) fail('tool_output_schema_mismatch', `${path}.sha256 必须是完整 64 位摘要`)
  for (const field of ['shapeNull', 'isValid', 'closedShell', 'manifold'] as const) {
    if (typeof value[field] !== 'boolean') fail('tool_output_schema_mismatch', `${path}.${field} 必须是布尔值`)
  }
  const volume = value['volumeMm3']
  const volumeMm3 = volume === null ? null : requireFiniteNumber(volume, `${path}.volumeMm3`)
  const error = value['error'] === undefined ? undefined : requireSafeString(value['error'], `${path}.error`)
  return {
    index,
    sha256,
    shapeNull: value['shapeNull'] as boolean,
    isValid: value['isValid'] as boolean,
    faces: requireNonNegativeInteger(value['faces'], `${path}.faces`),
    edges: requireNonNegativeInteger(value['edges'], `${path}.edges`),
    closedShell: value['closedShell'] as boolean,
    manifold: value['manifold'] as boolean,
    volumeMm3,
    boundingBoxMm: requireNullableTuple(value['boundingBoxMm'], `${path}.boundingBoxMm`),
    durationMs: requireFiniteNumber(value['durationMs'], `${path}.durationMs`),
    ...(error === undefined ? {} : { error }),
  }
}

/**
 * 严格解析 FreeCAD 预检 JSON。
 * @param text - 脚本写出的 JSON 正文。
 * @returns 字段完整且数值有限的预检报告。
 * @throws PatentToolError JSON 非法、字段缺失、NaN 或类型不符时。
 */
export function parseCadPrecheckReportJson(text: string): CadPrecheckReport {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    fail('tool_output_schema_mismatch', 'FreeCAD 几何预检结果不是合法 JSON')
  }
  if (!isRecord(value)) fail('tool_output_schema_mismatch', 'FreeCAD 几何预检结果必须是对象')
  requireKeys(value, 'report', ['schemaVersion', 'algorithm', 'freecadVersion', 'durationMs', 'models'])
  if (value['schemaVersion'] !== 1) {
    fail('tool_output_schema_mismatch', `不支持的 CAD 预检报告版本：${String(value['schemaVersion'])}`)
  }
  if (!isRecord(value['algorithm'])) fail('tool_output_schema_mismatch', 'report.algorithm 必须是对象')
  requireKeys(value['algorithm'], 'report.algorithm', ['name', 'version'])
  if (value['algorithm']['name'] !== CAD_PRECHECK_ALGORITHM_NAME
    || value['algorithm']['version'] !== CAD_PRECHECK_ALGORITHM_VERSION) {
    fail('tool_output_schema_mismatch', 'CAD 预检算法名称或版本不受支持')
  }
  if (!Array.isArray(value['models'])) fail('tool_output_schema_mismatch', 'report.models 必须是数组')
  return {
    schemaVersion: 1,
    algorithm: { name: CAD_PRECHECK_ALGORITHM_NAME, version: CAD_PRECHECK_ALGORITHM_VERSION },
    freecadVersion: requireSafeString(value['freecadVersion'], 'report.freecadVersion'),
    durationMs: requireFiniteNumber(value['durationMs'], 'report.durationMs'),
    models: value['models'].map(parseModel),
  }
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

type MaterializedModel = {
  readonly path: string
  readonly sha256: string
}

async function materializeModels(
  input: CadPrecheckInput,
  workDir: string,
): Promise<readonly MaterializedModel[]> {
  if (input.models.length === 0) {
    fail('invalid_tool_input', 'CAD 几何预检至少需要一个已核验导出模型')
  }
  const materialized: MaterializedModel[] = []
  for (const [index, model] of input.models.entries()) {
    const { source, format } = model
    if (!SHA256.test(source.sha256) || source.mediaType !== EXPECTED_MEDIA[format]) {
      fail('invalid_tool_input', `模型 ${source.ref} 的格式、媒体类型或摘要无效`)
    }
    let bytes: Uint8Array
    try {
      bytes = await input.store.read(source.ref)
    } catch (error) {
      throw new PatentToolError('file_not_found', `无法读取 CAD 模型 ${source.ref}：${errorMessage(error)}`, { tool: TOOL })
    }
    const actual = sha256Bytes(bytes)
    if (actual !== source.sha256) {
      fail('file_conflict', `CAD 模型 ${source.ref} 的实际字节摘要 ${actual} 与引用不符`)
    }
    const path = join(workDir, `model-${String(index)}.${EXTENSIONS[format]}`)
    await writeFile(path, bytes)
    materialized.push({ path, sha256: actual })
  }
  return materialized
}

function toolErrorForRun(input: CadPrecheckInput, timedOut: boolean, exitCode: number | null, stderr: string): PatentToolError {
  if (timedOut) {
    return new PatentToolError('tool_timeout', `FreeCAD 几何预检超时（${String(input.timeoutMs)} ms）`, { tool: TOOL })
  }
  if (input.signal?.aborted === true) {
    return new PatentToolError('tool_aborted', 'FreeCAD 几何预检已被调用方取消', { tool: TOOL })
  }
  return new PatentToolError(
    'tool_execution_failed',
    `FreeCAD 几何预检失败（退出码 ${String(exitCode ?? '未知')}）：${stderr || '无 stderr 输出'}`,
    { tool: TOOL },
  )
}

/**
 * 对 CAS 模型执行 FreeCAD 预检并核对脚本回传摘要。
 * @param input - CAS、模型、临时目录、subprocess 与执行预算。
 * @returns 严格报告与可直接交给准入评估器的宿主证据。
 * @throws PatentToolError 未安装、取消、超时、非零退出、坏报告或摘要不符时。
 */
export async function precheckCadModels(input: CadPrecheckInput): Promise<CadPrecheckResult> {
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
    fail('invalid_tool_input', 'CAD 几何预检超时必须为正数')
  }
  const executable = findFreeCadCmd(input.executable)
  if (executable === undefined) fail('setup_required', freecadInstallMessage(undefined))
  await mkdir(input.outputDir, { recursive: true })
  const workDir = await mkdtemp(join(input.outputDir, '.cad-precheck-'))
  try {
    const models = await materializeModels(input, workDir)
    const script = buildCadPrecheckScript(models.map((model, index) => ({ index, path: model.path })))
    const scriptPath = join(workDir, `.cad-precheck-${randomUUID()}.py`)
    const homeDir = join(workDir, `.freecad-home-${randomUUID()}`)
    await mkdir(homeDir, { recursive: true })
    await writeFile(scriptPath, script, 'utf8')
    const deadline = startSpawnDeadline(input.timeoutMs, input.signal)
    try {
      const { handle, outcome } = await spawnRenderProcess(input.subprocess, deadline, {
        argv: [executable, scriptPath],
        cwd: workDir,
        stdio: quietStdio(),
        env: {
          HOME: homeDir,
          XDG_CONFIG_HOME: join(homeDir, '.config'),
          XDG_CACHE_HOME: join(homeDir, '.cache'),
          XDG_DATA_HOME: join(homeDir, '.local'),
          TEMP: homeDir,
          TMP: homeDir,
          TMPDIR: homeDir,
        },
      })
      if (outcome.exitCode !== 0) {
        const message = toolErrorForRun(input, deadline.timedOut(), outcome.exitCode, renderStderr(handle))
        throw new PatentToolError(message.code, `${message.message}（${describeRenderFailure(outcome, deadline.timedOut(), input.signal)}）`, { tool: TOOL })
      }
    } catch (error) {
      if (error instanceof PatentToolError) throw error
      if (deadline.timedOut()) throw new PatentToolError('tool_timeout', `FreeCAD 几何预检超时（${String(input.timeoutMs)} ms）`, { tool: TOOL })
      if (input.signal?.aborted === true) throw new PatentToolError('tool_aborted', 'FreeCAD 几何预检已被调用方取消', { tool: TOOL })
      const described = describeRenderThrow('FreeCAD 几何预检', error, input.signal)
      throw new PatentToolError('tool_execution_failed', described.error, { tool: TOOL })
    } finally {
      deadline.dispose()
    }
    let reportText: string
    try {
      reportText = await readFile(join(workDir, CAD_PRECHECK_FILENAME), 'utf8')
    } catch (error) {
      throw new PatentToolError('tool_output_schema_mismatch', `FreeCAD 几何预检未生成 ${CAD_PRECHECK_FILENAME}：${errorMessage(error)}`, { tool: TOOL })
    }
    const report = parseCadPrecheckReportJson(reportText)
    if (report.models.length !== models.length) {
      fail('file_conflict', `FreeCAD 预检回传 ${String(report.models.length)} 个模型，请求了 ${String(models.length)} 个`)
    }
    const evidence = report.models.map((model, index): CadGeometryEvidence => {
      const actual = models[index]?.sha256
      const requested = input.models[index]?.source.sha256
      if (model.sha256 !== actual || model.sha256 !== requested) {
        fail('file_conflict', `FreeCAD 预检模型 ${String(index)} 的摘要 ${model.sha256} 与宿主 CAS 字节 ${String(actual)} 不符`)
      }
      return {
        modelSha256: model.sha256,
        source: {
          kind: 'host-freecad',
          implementation: CAD_PRECHECK_ALGORITHM_NAME,
          version: report.freecadVersion,
        },
        recomputable: true,
        shapeNull: model.shapeNull,
        isValid: model.isValid,
        faces: model.faces,
        edges: model.edges,
        closedShell: model.closedShell,
        manifold: model.manifold,
        volumeMm3: model.volumeMm3,
        boundingBoxMm: model.boundingBoxMm,
        interferenceVolumeMm3: null,
        minWallThicknessMm: null,
      }
    })
    const comparisons = evidence.map((host) => {
      const provider = input.providerEvidence?.find(candidate => candidate.modelSha256 === host.modelSha256)
      return {
        modelSha256: host.modelSha256,
        sources: [host.source, ...(provider === undefined ? [] : [provider.source])],
        conflicts: compareProviderEvidence(host, provider),
      }
    })
    return { report, evidence, comparisons }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
