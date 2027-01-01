/**
 * 专利域路径约定与模型可控路径的越界防护（单一事实源）。
 *
 * 此前 worker-contract 的 `data/cases/{caseId}/outputs` 与 patentWorkflowTool 的
 * `data/cases/{caseId}/workflow-runs` 两处各自维护字面量，靠注释"对齐"——
 * 本模块统一推导，避免路径约定漂移。两个文书工具也共用这里的真实路径归一化
 * 与工作目录包含性校验，避免两处各写一份判定。真实路径归一化本身是知识库
 * 安装与各领域共用的内核，落在 `@deepseek-ai/dsh-knowledge-core`。
 */

import { existsSync, readdirSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveRealPath } from '@deepseek-ai/dsh-knowledge-core'
import { assertDeliverableName } from '@deepseek-ai/dsh-patent-core'

/** 案例根目录（相对 cwd）。 */
export const CASE_ROOT_REL = 'data/cases'

/** worker 输出子目录名。 */
export const CASE_OUTPUTS_REL = 'outputs'

/** 工作流运行记录子目录名。 */
export const CASE_WORKFLOW_RUNS_REL = 'workflow-runs'

/**
 * 案卷目录内的阶段子目录名，与 `patent-workspace-layout` 已有名字一致。
 * 本列表不新增目录名：`04-撰写/` 下的 `历史版本/`、`过程/`、`_归档/` 与案卷根下的
 * `客户反馈/` 属非阶段目录（撰写区现行稿留 `04-撰写/` 根；客户反馈原件放 `<案卷>/客户反馈/`），
 * 不进本常量，不是 `layoutDir` 的可取值，工具默认落盘不选这些目录；显式 `outputDir` 仍可传入。
 */
export const MATTER_LAYOUT_DIRS = [
  '00-交底书',
  '01-检索',
  '02-对比文件',
  '03-分析',
  '04-撰写',
  '05-答复',
  '99-知识库',
] as const

/** `patent-workspace-layout` 已有的案卷子目录名。 */
export type MatterLayoutDir = (typeof MATTER_LAYOUT_DIRS)[number]

/** 案卷目录内的事件日志文件名。工作目录已是案卷目录时，该文件在目录中。 */
export const MATTER_LOG_FILENAME = '_matter-log.md'

/**
 * 出件写入根。
 *
 * `workRoot` 是 `workbenchCaseRoot`。与案号一起时，案卷目录是 `<workRoot>/<案号>/`。
 * 未给出工作根、且 `cwd` 内已有 {@link MATTER_LOG_FILENAME} 时，`cwd` 自己就是案卷目录。
 * `outputRoot` 只在调用方没有点名案号、且案卷目录无法解析时使用。
 */
export interface PatentWriteRoot {
  /** 工作根目录（`workbenchCaseRoot`）。绝对路径原样使用，相对路径按 `cwd` 解析。 */
  readonly workRoot?: string
  /** 案卷目录内的既有布局子目录。 */
  readonly layoutDir: MatterLayoutDir
  /**
   * 显式部署覆盖。调用方未传 `outputDir`、也未点名案号，且案卷目录无法解析时使用。
   * 相对路径按 `cwd` 解析。
   */
  readonly outputRoot?: string
}

/**
 * `<root>/data/cases/<caseId>`（案卷目录约定）。
 *
 * 工作流工具把裸案号解析到这里；交付读取端按同一约定认这棵已存在的树。
 * @param caseId - 案例标识。
 * @returns 该案例的案卷目录路径。
 */
export function caseRootDir(caseId: string): string {
  return `${CASE_ROOT_REL}/${caseId}`
}

/**
 * `<root>/data/cases/<caseId>/outputs`（worker 输出目录约定，caseId 可含 {caseId} 占位）。
 * @param caseId - 案例标识。
 * @returns 该案例的 worker 输出目录路径。
 */
export function caseOutputsDir(caseId: string): string {
  return `${caseRootDir(caseId)}/${CASE_OUTPUTS_REL}`
}

/**
 * `<root>/data/cases/<caseId>/workflow-runs`（工作流运行记录目录约定）。
 * @param caseId - 案例标识。
 * @returns 该案例的工作流运行记录目录路径。
 */
export function caseWorkflowRunsDir(caseId: string): string {
  return `${caseRootDir(caseId)}/${CASE_WORKFLOW_RUNS_REL}`
}

/** 案卷目录内表明「这里确有案卷」的证据子路径：工作流运行记录、worker 输出或事件日志。 */
const CASE_EVIDENCE_RELS: readonly string[] = [CASE_WORKFLOW_RUNS_REL, CASE_OUTPUTS_REL, MATTER_LOG_FILENAME]

/** One directory carries a case's evidence. */
function hasCaseEvidence(dir: string): boolean {
  return CASE_EVIDENCE_RELS.some(rel => existsSync(join(dir, rel)))
}

/**
 * Resolve one case directory under a base: the exact directory name, or the
 * unique `<caseId>_<title>` directory the workbench naming convention creates.
 *
 * A bare case number (`2026-UM-006`) and the case directory
 * (`2026-UM-006_有机肥发酵尾气冷凝回收装置`) are the same case. Two or more
 * prefix matches are ambiguous and resolve to undefined instead of guessing.
 * @param base - directory the case directories live in.
 * @param caseId - case number, or the exact directory name.
 * @returns the case directory, or undefined when it is absent or ambiguous.
 */
function caseDirectoryIn(base: string, caseId: string): string | undefined {
  const exact = join(base, caseId)
  if (hasCaseEvidence(exact)) return exact
  /* v8 ignore next -- public callers reject a separated case id before lookup */
  if (isAbsolute(caseId) || caseId.includes('/') || caseId.includes('\\')) return undefined
  let names: string[]
  try {
    names = readdirSync(base, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
  } catch {
    return undefined
  }
  const matches = names.filter(name => name.startsWith(`${caseId}_`))
  if (matches.length !== 1) return undefined
  const candidate = join(base, matches[0] as string)
  return hasCaseEvidence(candidate) ? candidate : undefined
}

/** 案卷目录解析结果：命中路径或无法确定。 */
export type CaseRootLookup = { readonly kind: 'resolved'; readonly dir: string } | { readonly kind: 'unresolved' }

/** {@link lookupCaseRoot} 的输入。 */
export type CaseRootLookupInput = {
  /** 调用方给出的案号；缺省时直接无法确定。 */
  readonly caseId: string | undefined
  /** 部署的 `workbenchCaseRoot`；空白与缺省表示未配置。 */
  readonly workRoot: string | undefined
  /** 相对路径与约定树的解析基准。 */
  readonly cwd: string
  /** 工作根下案号不是单段目录名时，用来构造调用方自己的错误。 */
  readonly createNameError: (message: string) => Error
  /**
   * 是否允许案号携带路径形式（绝对路径或含分隔符的相对路径）；缺省 false。
   * 默认只接受单段目录名，需要绝对/相对案号的部署显式开启。
   */
  readonly allowCasePath?: boolean
}

/**
 * 按部署约定解析案卷目录（成文与工具两处共用的唯一实现）。
 *
 * 优先 `<workRoot>/<案号>`；没有工作根时，默认只接受单段案号（绝对案号与含分隔符的
 * 相对案号在 `allowCasePath` 开启时才接受，配置工作根时同样有效）；其次在案卷目录内
 * 调用时认当前目录；最后认工作流工具按 `data/cases/<案号>` 建出的、确实带案卷证据的树。
 * 都解析不出时返回 `unresolved`，由调用方按自己的门禁档位拒绝或记提示，不猜路径。
 * @param input - 案号、工作根、工作目录、错误构造器与路径形式开关。
 * @returns 命中的案卷目录或 `unresolved`。
 * @throws 由 `createNameError` 构造的错误（案号不是单段目录名且未允许路径形式时）。
 */
export function lookupCaseRoot(input: CaseRootLookupInput): CaseRootLookup {
  const caseId = input.caseId
  if (caseId === undefined) return { kind: 'unresolved' }
  if (input.allowCasePath === true && (isAbsolute(caseId) || caseId.includes('/') || caseId.includes('\\'))) {
    return { kind: 'resolved', dir: resolve(input.cwd, caseId) }
  }
  const root = input.workRoot?.trim()
  if (root !== undefined && root !== '') {
    assertDeliverableName(caseId, '案号', input.createNameError)
    const base = resolve(input.cwd, root)
    // A case that does not exist yet still resolves to its conventional path;
    // an existing numbered directory wins so `2026-UM-006` finds `2026-UM-006_…`.
    return { kind: 'resolved', dir: caseDirectoryIn(base, caseId) ?? resolve(base, caseId) }
  }
  assertDeliverableName(caseId, '案号', input.createNameError)
  if (caseId === basename(input.cwd) && existsSync(join(input.cwd, MATTER_LOG_FILENAME))) {
    return { kind: 'resolved', dir: input.cwd }
  }
  const direct = caseDirectoryIn(input.cwd, caseId)
  if (direct !== undefined) return { kind: 'resolved', dir: direct }
  const conventional = join(input.cwd, caseRootDir(caseId))
  return hasCaseEvidence(conventional)
    ? { kind: 'resolved', dir: conventional }
    : { kind: 'unresolved' }
}

/**
 * 解析调用方给出的路径，并要求其真实位置留在 `root` 内。
 *
 * 模型可控的目录与配置文件路径不能直接交给文件系统：`../` 串联、指向根外的
 * 绝对路径、以及根内指向根外的 symlink 都会把读写带到工作目录之外。判定先在
 * `root` 下解析，再对两侧做真实路径归一化，因为 macOS 的 `/var` 与 `/private/var`
 * 这类别名会让纯字面比较误判；尚未创建的目录按最近的已存在祖先归一化。
 * @param path - 调用方给出的路径；相对路径按 `root` 解析，绝对路径按原样解析。
 * @param root - 允许的根目录。
 * @param label - 错误消息中的字段名。
 * @param createError - 越界时构造领域错误（各包保留自己的错误类型）。
 * @returns 解析后的绝对路径。
 * @throws 当路径真实位置越出 `root` 时，抛出 `createError` 构造的错误。
 */
export function resolveConfinedPath(
  path: string,
  root: string,
  label: string,
  createError: (message: string) => Error,
): string {
  const resolved = resolve(root, path)
  const rel = relative(resolveRealPath(root), resolveRealPath(resolved))
  const escapes = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  if (escapes) {
    throw createError(`${label} 越出工作目录: ${JSON.stringify(path)} 解析为 ${resolved}，工作目录 ${root}`)
  }
  return resolved
}

/**
 * 解析调用方点名的案卷目录。
 *
 * 工作根与案号都给出时，案卷目录是 `<workRoot>/<案号>/`，可以在 `cwd` 之外。
 * 未给工作根时，仅当 `cwd` 已含案卷日志、且案号缺省或等于该目录名，才把 `cwd` 当作案卷目录。
 * @param input - 调用方给出的案号。
 * @param cwd - 本次写入的工作目录。
 * @param workRoot - `workbenchCaseRoot`；空白与缺省同等。
 * @returns 案卷目录绝对路径；无法解析时为 undefined。
 */
function resolveMatterDirectory(
  input: { readonly caseId?: string },
  cwd: string,
  workRoot: string | undefined,
): string | undefined {
  const root = workRoot?.trim()
  if (root !== undefined && root !== '' && input.caseId !== undefined) {
    const base = resolve(cwd, root)
    return caseDirectoryIn(base, input.caseId) ?? resolve(base, input.caseId)
  }
  const caseId = input.caseId
  if (existsSync(join(cwd, MATTER_LOG_FILENAME))) {
    if (caseId === undefined || caseId === basename(cwd) || basename(cwd).startsWith(`${caseId}_`)) return cwd
  }
  if (caseId !== undefined) {
    const direct = caseDirectoryIn(cwd, caseId)
    if (direct !== undefined) return direct
    const conventional = caseDirectoryIn(join(cwd, CASE_ROOT_REL), caseId)
    if (conventional !== undefined) return conventional
  }
  return undefined
}

/**
 * 解析文书与附图的产出目录。
 *
 * 显式 `outputDir` 优先，真实位置必须留在 `cwd` 内，因此旧的 `.dsh/documents` 与
 * `data/cases/<案号>/outputs` 只有被传入时才会写到。否则写入已解析案卷目录的
 * `layoutDir`。案卷目录无法解析、且调用方点了案号时失败。调用方没点案号时，
 * 显式 `outputRoot` 才可用。两条路都没有时失败，不回落到 `data/cases` 或 `.dsh/documents`。
 * @param input - 调用方给出的目录与案号。
 * @param cwd - 相对路径基准，也是「工作目录已是案卷目录」时的案卷目录。
 * @param root - 工作根、布局子目录，以及可选的显式覆盖。
 * @param createError - 校验失败、越界或无法解析时构造领域错误。
 * @returns 输出目录绝对路径。
 * @throws 当 outputDir 越出 cwd、案号不是合法交付名，或案卷目录无法解析且没有可用覆盖时，抛出 `createError` 构造的错误。
 */
export function resolvePatentOutputDir(
  input: { readonly outputDir?: string; readonly caseId?: string },
  cwd: string,
  root: PatentWriteRoot,
  createError: (message: string) => Error,
): string {
  if (input.outputDir !== undefined) {
    return resolveConfinedPath(input.outputDir, cwd, '输出目录', createError)
  }
  if (input.caseId !== undefined) {
    assertDeliverableName(input.caseId, '案卷号', createError)
  }
  const matter = resolveMatterDirectory(input, cwd, root.workRoot)
  if (matter !== undefined) return join(matter, root.layoutDir)
  const override = root.outputRoot?.trim()
  if (input.caseId === undefined && override !== undefined && override !== '') {
    return resolve(cwd, override)
  }
  throw createError('无法解析案卷目录，且未传入输出目录')
}
