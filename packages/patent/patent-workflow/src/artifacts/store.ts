/**
 * 案件级制品存储：把 workflow run 的关键中间件写成可按 `name@digest` 引用的只读制品。
 *
 * 目录布局（与 `workflow-runs/` 平级）：
 *
 * ```
 * <caseDir>/artifacts/<name>@<digest>.md   内容；同 digest 同文件，写后只读
 * <caseDir>/artifacts/index.json           { version, caseId, artifacts: ArtifactMeta[] }
 * ```
 *
 * 跨 manifest 引用只拿得到 `caseId` 与 `name@digest`，所以制品按案件聚合，不按 run
 * 分目录。旧制品保留 12 位摘要与 `.md` 正文；附图证据使用完整 64 位摘要，正文
 * 类型由制品名决定（`drawing_artifact` 与 `figure_acceptance` 为 `.json`）。
 * `getArtifact` 按 ref 直接读文件，索引损坏时仍能按已知 ref 取回内容。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/store
 */

import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'

/** 允许写入与引用的具名制品。 */
export type ArtifactName =
  | 'claims_draft'
  | 'spec_draft'
  | 'claim_strategy'
  | 'feature_table'
  | 'search_summary'
  | 'response_plan'
  | 'oa_previous_claims'
  | 'oa_previous_claim_strategy'
  | 'drawing_artifact'
  | 'figure_acceptance'
  | 'figure_review'
  | 'filing_review'
  | 'cad_review_thread'
  | 'insight_confirmation'

/** 每个制品名的正文扩展名与摘要长度。 */
type ArtifactNameSpec = {
  /** 正文文件扩展名。 */
  readonly extension: 'md' | 'json'
  /** ref 使用的 sha256 十六进制长度。 */
  readonly digestLength: 12 | 64
}

/** 12 位摘要保留给旧制品；附图证据必须使用完整 64 位摘要。 */
const ARTIFACT_SPECS: Readonly<Record<ArtifactName, ArtifactNameSpec>> = {
  claims_draft: { extension: 'md', digestLength: 12 },
  spec_draft: { extension: 'md', digestLength: 12 },
  claim_strategy: { extension: 'md', digestLength: 12 },
  feature_table: { extension: 'md', digestLength: 12 },
  search_summary: { extension: 'md', digestLength: 12 },
  response_plan: { extension: 'md', digestLength: 12 },
  oa_previous_claims: { extension: 'md', digestLength: 12 },
  oa_previous_claim_strategy: { extension: 'md', digestLength: 12 },
  drawing_artifact: { extension: 'json', digestLength: 64 },
  figure_acceptance: { extension: 'json', digestLength: 64 },
  figure_review: { extension: 'json', digestLength: 64 },
  filing_review: { extension: 'json', digestLength: 64 },
  cad_review_thread: { extension: 'json', digestLength: 64 },
  insight_confirmation: { extension: 'json', digestLength: 64 },
}

/** 全部具名制品；白名单外的名字在写入与解析时拒绝。 */
export const ARTIFACT_NAMES: readonly ArtifactName[] = Object.keys(ARTIFACT_SPECS) as ArtifactName[]

const ARTIFACT_NAME_SET: ReadonlySet<string> = new Set(ARTIFACT_NAMES)

/** 制品 ref 的语法：`<name>@<12 或 64 位小写十六进制 sha256>`。 */
const REF_PATTERN = /^([a-z][a-z0-9_]*)@([0-9a-f]{64}|[0-9a-f]{12})$/

/** 制品的可持久化元数据。 */
export type ArtifactMeta = {
  /** 具名制品名。 */
  name: ArtifactName
  /** 跨 run 引用使用的 `<name>@<digest>`。 */
  ref: string
  /** 内容 sha256 摘要：旧制品 12 位，附图证据 64 位。 */
  digest: string
  /** UTF-8 字节数。 */
  bytes: number
  /** 产出该制品的阶段 id。 */
  stageId: string
  /** 产出该制品的 manifest id。 */
  manifestId: string
  /** 产出该制品的 run id；续跑补采时是源 run id。 */
  runId: string
  /** 写入时间（ISO 8601）。 */
  createdAt: string
  /** 续跑补采用途：标明该制品由已持久化的阶段输出回填，结构化键不完整。 */
  recoveredFromRun?: string
}

/** 一次写入请求；`text` 为空时不落盘。 */
export type ArtifactWrite = {
  /** 具名制品名；必须在 {@link ARTIFACT_NAMES} 中。 */
  name: ArtifactName
  /** 制品正文。 */
  text: string
  /** 产出该制品的阶段 id。 */
  stageId: string
  /** 产出该制品的 manifest id。 */
  manifestId: string
  /** 产出该制品的 run id。 */
  runId: string
  /** 可注入的写入时间；缺省取当前时间。 */
  createdAt?: string
  /** 续跑补采的源 run id。 */
  recoveredFromRun?: string
}

/** 读取结果：正文与可选的索引元数据；索引缺失或损坏时 `meta` 缺席。 */
export type LoadedArtifact = {
  /** 制品正文。 */
  text: string
  /** 索引中的元数据；索引不可读时缺席。 */
  meta?: ArtifactMeta
}

/** 制品错误的稳定分类。 */
export type ArtifactErrorCode =
  | 'invalid-name'
  | 'invalid-ref'
  | 'empty-artifact'
  | 'missing-artifact'
  | 'digest-mismatch'
  | 'index-unreadable'
  | 'case-outside-root'

/** 制品读写失败；消息面向调用方，说明具体制品与原因。 */
export class ArtifactError extends Error {
  /** 稳定错误分类。 */
  readonly code: ArtifactErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: ArtifactErrorCode, message: string) {
    super(message)
    this.name = 'ArtifactError'
    this.code = code
  }
}

/** 索引文件形状；`version` 留作后续格式演进。 */
type ArtifactIndex = {
  version: 1
  caseId: string
  artifacts: ArtifactMeta[]
}

/** 每个案件一条索引写队列，串行化 read-modify-write。 */
const indexLocks = new Map<string, Promise<unknown>>()

/**
 * 计算旧制品 digest：内容 sha256 的前 12 位小写十六进制。
 * @param text - 制品正文。
 * @returns 12 位十六进制摘要。
 */
export function artifactDigest(text: string): string {
  return contentSha256(text).slice(0, 12)
}

/**
 * 计算制品完整 digest：内容 sha256 的 64 位小写十六进制。
 * @param text - 制品正文。
 * @returns 64 位十六进制摘要。
 */
export function artifactDigestFull(text: string): string {
  return contentSha256(text)
}

/**
 * 由制品名与正文构造 ref；摘要长度由制品名决定。
 * @param name - 具名制品名。
 * @param text - 制品正文。
 * @returns `<name>@<digest>`。
 */
export function artifactRef(name: ArtifactName, text: string): string {
  const spec = ARTIFACT_SPECS[name]
  const digest = spec.digestLength === 64 ? artifactDigestFull(text) : artifactDigest(text)
  return `${name}@${digest}`
}

/**
 * 解析并校验制品 ref。
 * @param ref - `<name>@<12 或 64 位十六进制>`。
 * @returns 制品名与 digest。
 * @throws ArtifactError ref 语法错误、名字不在白名单，或摘要长度与制品类型不符。
 */
export function parseArtifactRef(ref: string): { name: ArtifactName; digest: string } {
  const match = REF_PATTERN.exec(ref)
  if (match === null) {
    throw new ArtifactError('invalid-ref', `制品引用 "${ref}" 格式无效；应为 <name>@<12 或 64 位十六进制 digest>`)
  }
  const name = match[1] as string
  if (!ARTIFACT_NAME_SET.has(name)) {
    throw new ArtifactError('invalid-name', `制品名 "${name}" 不在白名单：${ARTIFACT_NAMES.join('、')}`)
  }
  const digest = match[2] as string
  const spec = ARTIFACT_SPECS[name as ArtifactName]
  if (digest.length !== spec.digestLength) {
    throw new ArtifactError(
      'invalid-ref',
      `制品 ${name} 的引用必须使用 ${spec.digestLength} 位十六进制 digest，收到 ${digest.length} 位`,
    )
  }
  return { name: name as ArtifactName, digest }
}

/**
 * 写入一份制品；同内容重复写入是幂等的。索引损坏或格式不符时拒绝写入，
 * 不覆盖旧索引（旧条目保留供修复）。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param write - 制品名、正文与来源元数据。
 * @returns 写入后的元数据。
 * @throws ArtifactError 名字不在白名单、正文为空、同 digest 文件内容不一致，
 *   现有索引损坏/不可读，或制品目录是符号链接。
 */
export async function putArtifact(caseDir: string, write: ArtifactWrite): Promise<ArtifactMeta> {
  return putArtifactAt(caseDir, write, undefined)
}

/** 写入实现；`rootDir` 由受限存储传入，自由函数不设根。 */
async function putArtifactAt(
  caseDir: string,
  write: ArtifactWrite,
  rootDir: string | undefined,
): Promise<ArtifactMeta> {
  if (!ARTIFACT_NAME_SET.has(write.name)) {
    throw new ArtifactError('invalid-name', `制品名 "${write.name}" 不在白名单：${ARTIFACT_NAMES.join('、')}`)
  }
  if (write.text.trim().length === 0) {
    throw new ArtifactError('empty-artifact', `制品 "${write.name}" 正文为空，未写入`)
  }
  await assertArtifactDir(caseDir, rootDir)
  const spec = ARTIFACT_SPECS[write.name]
  const digest = spec.digestLength === 64 ? artifactDigestFull(write.text) : artifactDigest(write.text)
  const ref = artifactRef(write.name, write.text)
  return withIndexLock(caseDir, async () => {
    const dir = artifactDir(caseDir)
    await mkdir(dir, { recursive: true })
    const index = await readWritableIndex(caseDir)
    const path = artifactPath(caseDir, write.name, digest)
    await ensureContent(path, ref, write.text)
    const existing = index.artifacts.find(artifact => artifact.ref === ref)
    if (existing !== undefined) return existing
    const meta: ArtifactMeta = {
      name: write.name,
      ref,
      digest,
      bytes: new TextEncoder().encode(write.text).length,
      stageId: write.stageId,
      manifestId: write.manifestId,
      runId: write.runId,
      createdAt: write.createdAt ?? new Date().toISOString(),
      ...(write.recoveredFromRun !== undefined ? { recoveredFromRun: write.recoveredFromRun } : {}),
    }
    index.artifacts.push(meta)
    await writeIndex(caseDir, index)
    return meta
  })
}

/**
 * 按内容寻址写入一份证据制品，不登记 run/stage 索引。
 *
 * 审批信封由工具在宿主审批后直接签发，没有工作流阶段来源；它只需按 ref 可读，
 * 因此不伪造 `stageId`／`manifestId`／`runId`。读取仍走 {@link getArtifact}。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param name - 白名单内的制品名。
 * @param text - 制品正文。
 * @returns 内容引用与完整摘要。
 * @throws ArtifactError 名字不在白名单、正文为空、同 digest 文件内容不一致，
 *   或制品目录是符号链接。
 */
export async function putContentAddressed(
  caseDir: string,
  name: ArtifactName,
  text: string,
): Promise<{ ref: string; digest: string }> {
  return putContentAddressedAt(caseDir, name, text, undefined)
}

/** 内容寻址写入实现；`rootDir` 由受限存储传入，自由函数不设根。 */
async function putContentAddressedAt(
  caseDir: string,
  name: ArtifactName,
  text: string,
  rootDir: string | undefined,
): Promise<{ ref: string; digest: string }> {
  if (!ARTIFACT_NAME_SET.has(name)) {
    throw new ArtifactError('invalid-name', `制品名 "${name}" 不在白名单：${ARTIFACT_NAMES.join('、')}`)
  }
  if (text.trim().length === 0) {
    throw new ArtifactError('empty-artifact', `制品 "${name}" 正文为空，未写入`)
  }
  await assertArtifactDir(caseDir, rootDir)
  const spec = ARTIFACT_SPECS[name]
  const digest = spec.digestLength === 64 ? artifactDigestFull(text) : artifactDigest(text)
  const ref = `${name}@${digest}`
  await mkdir(artifactDir(caseDir), { recursive: true })
  await ensureContent(artifactPath(caseDir, name, digest), ref, text)
  return { ref, digest }
}

/**
 * 按 ref 读取制品正文。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param ref - `<name>@<12 位十六进制>`。
 * @returns 正文与索引中的元数据（索引不可读时 `meta` 缺席）。
 * @throws ArtifactError ref 无效、文件不存在、文件内容与 ref 的 digest 不符，
 *   或制品目录是符号链接。
 */
export async function getArtifact(caseDir: string, ref: string): Promise<LoadedArtifact> {
  return getArtifactAt(caseDir, ref, undefined)
}

/** 拒绝符号链接后读取文本；文件不存在返回 undefined，其余读取错误原样抛出。 */
async function rejectSymlinkAndReadText(path: string, label: string): Promise<string | undefined> {
  await rejectSymlink(path, label)
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return undefined
    throw error
  }
}

/** 按 ref 读取实现；`rootDir` 由受限存储传入，自由函数不设根。 */
async function getArtifactAt(caseDir: string, ref: string, rootDir: string | undefined): Promise<LoadedArtifact> {
  const { name, digest } = parseArtifactRef(ref)
  await assertArtifactDir(caseDir, rootDir)
  const path = artifactPath(caseDir, name, digest)
  const text = await rejectSymlinkAndReadText(path, '制品文件')
  if (text === undefined) {
    throw new ArtifactError('missing-artifact', `制品 ${ref} 不存在于 ${artifactDir(caseDir)}`)
  }
  const actual = ARTIFACT_SPECS[name].digestLength === 64 ? artifactDigestFull(text) : artifactDigest(text)
  if (actual !== digest) {
    throw new ArtifactError('digest-mismatch', `制品 ${ref} 的内容 digest 与引用不符`)
  }
  const index = await readIndex(caseDir)
  const meta = index.artifacts.find(artifact => artifact.ref === ref)
  return { text, ...(meta !== undefined ? { meta } : {}) }
}

/**
 * 列出案件索引中的制品；索引缺失或损坏时返回空数组。
 * @param caseDir - 案件根目录（绝对路径）。
 * @returns 元数据列表。
 * @throws ArtifactError 制品目录是符号链接。
 */
export async function listArtifacts(caseDir: string): Promise<ArtifactMeta[]> {
  return listArtifactsAt(caseDir, undefined)
}

/** 列出实现；`rootDir` 由受限存储传入，自由函数不设根。 */
async function listArtifactsAt(caseDir: string, rootDir: string | undefined): Promise<ArtifactMeta[]> {
  await assertArtifactDir(caseDir, rootDir)
  return (await readIndex(caseDir)).artifacts
}

/** 制品读写入口；受限实例在每次读写前复核 `caseDir` 与 `artifactDir` 的真实位置在根内，并拒绝符号链接形式的制品目录。 */
export type ArtifactStore = {
  /**
   * 写入一份制品。
   * @param caseDir - 案件根目录；必须在构造时给出的根内。
   * @param write - 制品名、正文与来源元数据。
   * @returns 写入后的元数据。
   * @throws ArtifactError 案卷目录越界、名字不在白名单、正文为空，或同 digest 文件内容不一致。
   */
  putArtifact(caseDir: string, write: ArtifactWrite): Promise<ArtifactMeta>
  /**
   * 按内容寻址写入一份证据制品。
   * @param caseDir - 案件根目录；必须在构造时给出的根内。
   * @param name - 白名单内的制品名。
   * @param text - 制品正文。
   * @returns 内容引用与完整摘要。
   * @throws ArtifactError 案卷目录越界、名字不在白名单、正文为空，或同 digest 文件内容不一致。
   */
  putContentAddressed(caseDir: string, name: ArtifactName, text: string): Promise<{ ref: string; digest: string }>
  /**
   * 按 ref 读取制品正文。
   * @param caseDir - 案件根目录；必须在构造时给出的根内。
   * @param ref - `<name>@<12 或 64 位十六进制>`。
   * @returns 正文与索引中的元数据。
   * @throws ArtifactError 案卷目录越界、ref 无效、文件不存在，或内容与 ref 的 digest 不符。
   */
  getArtifact(caseDir: string, ref: string): Promise<LoadedArtifact>
  /**
   * 列出案件索引中的制品。
   * @param caseDir - 案件根目录；必须在构造时给出的根内。
   * @returns 元数据列表。
   * @throws ArtifactError 案卷目录越界。
   */
  listArtifacts(caseDir: string): Promise<ArtifactMeta[]>
}

/** 已绑定案件位置的制品端口；专业代码无需感知 storage 路径或 legacy 目录布局。 */
export type ScopedArtifactStore = {
  /**
   * 写入一份制品。
   * @param write - 制品名、正文与来源元数据。
   * @returns 写入后的元数据。
   * @throws ArtifactError 名字不在白名单、正文为空，或同 digest 文件内容不一致。
   */
  putArtifact(write: ArtifactWrite): Promise<ArtifactMeta>
  /**
   * 按内容寻址写入一份证据制品。
   * @param name - 白名单内的制品名。
   * @param text - 制品正文。
   * @returns 内容引用与完整摘要。
   * @throws ArtifactError 名字不在白名单、正文为空，或同 digest 文件内容不一致。
   */
  putContentAddressed(name: ArtifactName, text: string): Promise<{ ref: string; digest: string }>
  /**
   * 按 ref 读取制品正文。
   * @param ref - `<name>@<12 或 64 位十六进制>`。
   * @returns 正文与索引中的元数据。
   * @throws ArtifactError ref 无效、文件不存在，或内容与 ref 的 digest 不符。
   */
  getArtifact(ref: string): Promise<LoadedArtifact>
  /**
   * 列出当前案件的制品。
   * @returns 元数据列表。
   */
  listArtifacts(): Promise<ArtifactMeta[]>
}

/**
 * 构造绑定案卷根的制品存储。
 *
 * 调用方持有实例后，制品读写的 `caseDir` 不再被无条件信任：越出 `rootDir` 的目录
 * 在解析阶段就被拒绝；`<caseDir>/artifacts` 同样必须真实位于根内且不是符号链接，
 * 以防指向根外目录或根内另一案卷。生产调用点应持有实例；只想校验一次而不传播实例
 * 的库函数仍可用同名自由函数。相对 `caseDir` 按 `rootDir` 解析并返回绝对路径；
 * 自由函数则按进程工作目录解析。
 * @param rootDir - 允许的案卷根目录；必须是绝对路径。
 * @returns 受限存储。
 */
export function createArtifactStore(rootDir: string): ArtifactStore {
  return makeStore(rootDir, caseDir => resolveConfinedPath(
    caseDir,
    rootDir,
    '案卷目录',
    message => new ArtifactError('case-outside-root', message),
  ))
}

/**
 * 构造不做根校验的制品存储。
 *
 * 只供无法确定案卷根的调用方使用：部署显式允许路径形式案号（`allowCasePath`），
 * 或在插件加载期构造、没有会话工作目录的能力提供方。`caseDir` 的根内约束由这些
 * 调用方的入口解析器负责；符号链接检查仍然生效，案卷目录、制品目录、索引与正文
 * 路径为符号链接时照常拒绝。
 * @returns 不设根的存储。
 */
export function createUnconfinedArtifactStore(): ArtifactStore {
  return makeStore(undefined, caseDir => caseDir)
}

/**
 * 把按 `caseDir` 寻址的旧制品存储绑定到一个案件目录。
 * @param store - 旧制品存储。
 * @param caseDir - legacy 宿主已经选定的案件目录。
 * @returns 调用中不再携带路径的受限制品端口。
 */
export function bindArtifactStore(store: ArtifactStore, caseDir: string): ScopedArtifactStore {
  return {
    putArtifact: async write => store.putArtifact(caseDir, write),
    putContentAddressed: async (name, text) => store.putContentAddressed(caseDir, name, text),
    getArtifact: async ref => store.getArtifact(caseDir, ref),
    listArtifacts: async () => store.listArtifacts(caseDir),
  }
}

/** 用给定的案卷目录归一化函数装配四个读写操作。 */
function makeStore(rootDir: string | undefined, confine: (caseDir: string) => string): ArtifactStore {
  return {
    putArtifact: async (caseDir, write) => putArtifactAt(confine(caseDir), write, rootDir),
    putContentAddressed: async (caseDir, name, text) => putContentAddressedAt(confine(caseDir), name, text, rootDir),
    getArtifact: async (caseDir, ref) => getArtifactAt(confine(caseDir), ref, rootDir),
    listArtifacts: async caseDir => listArtifactsAt(confine(caseDir), rootDir),
  }
}

/** 制品目录。 */
function artifactDir(caseDir: string): string {
  return join(caseDir, 'artifacts')
}

/**
 * 校验制品目录：真实位置留在根内，且案卷目录、根内路径组件与制品目录都不是符号链接。
 *
 * 仅校验案卷目录不足以约束制品读写：`<caseDir>/artifacts` 为符号链接时，指向根外
 * 目录会写出根目录，指向根内另一案卷则会混写他案索引与正文；`<caseDir>` 本身或
 * 根内中间目录组件为符号链接时，`lstat(<caseDir>/artifacts)` 会跟随中间组件看到普通
 * 目录而放行。根内链接的规范化真实位置仍在根内，因此要用 `lstat` 逐段拒绝链接本身。
 * `rootDir` 自身及其祖先不在检查范围内，避免误拒 `/tmp` 这类系统别名；尚不存在的
 * 目录交由调用方创建。`lstat` 与随后的读写在并发篡改下仍存在 TOCTOU 窗口，这里只做
 * 逐操作前置复核。
 * @param caseDir - 案卷根目录。
 * @param rootDir - 允许的根目录；自由函数不设根时只拒绝案卷目录与制品目录的符号链接。
 * @throws ArtifactError 案卷目录或制品目录越出根目录，或任一被检查路径是符号链接时。
 */
async function assertArtifactDir(caseDir: string, rootDir: string | undefined): Promise<void> {
  const dir = artifactDir(caseDir)
  if (rootDir !== undefined) {
    resolveConfinedPath(dir, rootDir, '制品目录', message => new ArtifactError('case-outside-root', message))
    await assertConfinedPathComponents(caseDir, rootDir)
  } else {
    await rejectSymlink(caseDir, '案卷目录')
  }
  await rejectSymlink(dir, '制品目录')
}

/**
 * 逐段检查根内到案卷目录的路径组件：任意组件为符号链接即拒绝。
 * @param caseDir - 案卷根目录。
 * @param rootDir - 允许的根目录；其自身不检查。
 * @throws ArtifactError 路径组件是符号链接时。
 */
async function assertConfinedPathComponents(caseDir: string, rootDir: string): Promise<void> {
  const target = resolve(caseDir)
  await rejectSymlink(target, '案卷目录')
  const located = await locateWithinRoot(caseDir, rootDir)
  if (located === undefined) return
  let current = located.base
  for (const component of located.components) {
    current = join(current, component)
    if (current === target) continue
    if (await rejectSymlink(current, '案卷路径组件') === 'missing') return
  }
}

/**
 * 定位案卷目录相对根目录的组件列表；兼容案卷目录与根目录使用 `/var` 与
 * `/private/var` 不同字面拼写的情况，均以真实路径归一化后比较。
 * @param caseDir - 案卷根目录。
 * @param rootDir - 允许的根目录。
 * @returns 起点与组件列表；不在根内时返回 undefined。
 */
async function locateWithinRoot(
  caseDir: string,
  rootDir: string,
): Promise<{ base: string; components: string[] } | undefined> {
  const target = resolve(caseDir)
  const literalRoot = resolve(rootDir)
  const realRoot = await realPathOfExisting(literalRoot)
  const bases = realRoot === literalRoot ? [literalRoot] : [literalRoot, realRoot]
  for (const base of bases) {
    const located = componentsUnder(base, target)
    if (located !== undefined) return { base, components: located }
  }
  const realTarget = await realPathOfExisting(target)
  const located = componentsUnder(realRoot, realTarget)
  return located === undefined ? undefined : { base: realRoot, components: located }
}

/** 计算 `target` 在 `base` 下的相对组件；越出或等于 `base` 时按语义返回。 */
function componentsUnder(base: string, target: string): string[] | undefined {
  const rel = relative(base, target)
  if (rel === '') return []
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  return rel.split(sep)
}

/**
 * 解析路径中最近已存在祖先的真实路径，并接回尚未创建的尾部组件。
 * @param path - 待解析路径。
 * @returns 规范化的真实路径。
 */
async function realPathOfExisting(path: string): Promise<string> {
  const resolved = resolve(path)
  const missing: string[] = []
  let current = resolved
  for (;;) {
    try {
      const real = await realpath(current)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch (error) {
      if (!isErrno(error, 'ENOENT') && !isErrno(error, 'ENOTDIR')) {
        /* v8 ignore next -- unexpected realpath failures propagate to the caller. */
        throw error
      }
      const parent = dirname(current)
      if (parent === current) return resolved
      missing.push(basename(current))
      current = parent
    }
  }
}

/** `lstat` 结果：路径存在且不是符号链接，或路径尚不存在。 */
type SymlinkCheck = 'present' | 'missing'

/**
 * 拒绝指定路径为符号链接；路径不存在视为通过，由调用方按原有语义处理。
 * @param path - 待检查路径。
 * @param label - 错误消息中的路径角色。
 * @returns 路径存在与否。
 * @throws ArtifactError 路径是符号链接时。
 */
async function rejectSymlink(path: string, label: string): Promise<SymlinkCheck> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink()) {
      throw new ArtifactError('case-outside-root', `${label} ${path} 是符号链接，拒绝读写`)
    }
    return 'present'
  } catch (error) {
    if (error instanceof ArtifactError) throw error
    if (isErrno(error, 'ENOENT')) return 'missing'
    throw error
  }
}

/**
 * 制品正文路径：扩展名与摘要长度都由制品名决定。
 * @param caseDir - 案件根目录。
 * @param name - 具名制品名。
 * @param digest - 该制品类型的摘要。
 * @returns 正文文件绝对路径。
 */
function artifactPath(caseDir: string, name: ArtifactName, digest: string): string {
  return join(artifactDir(caseDir), `${name}@${digest}.${ARTIFACT_SPECS[name].extension}`)
}

/**
 * 计算文本的完整 sha256。
 * @param text - 制品正文。
 * @returns 64 位小写十六进制摘要。
 */
function contentSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 索引文件路径。 */
function indexFile(caseDir: string): string {
  return join(artifactDir(caseDir), 'index.json')
}

/** 空索引；`caseId` 取案件目录名，避免调用方再传一次。 */
function emptyIndex(caseDir: string): ArtifactIndex {
  return { version: 1, caseId: basename(caseDir), artifacts: [] }
}

/** 索引读取结果：usable=false 表示文件存在但 JSON 损坏或形状不符。 */
type IndexRead = { index: ArtifactIndex; usable: boolean }

/**
 * 读取索引；文件缺失返回可用空索引，JSON 损坏或形状不符返回 usable=false 的空索引。
 * 读文件本身失败（权限等）向上抛出，交由采集器记为告警。
 * @param caseDir - 案件根目录。
 * @returns 索引与是否可安全改写。
 */
async function readIndexState(caseDir: string): Promise<IndexRead> {
  const path = indexFile(caseDir)
  let text: string | undefined
  try {
    text = await rejectSymlinkAndReadText(path, '制品索引')
  } catch (error) {
    if (error instanceof ArtifactError) throw error
    throw new ArtifactError('index-unreadable', `制品索引 ${indexFile(caseDir)} 不可读: ${errorMessage(error)}`)
  }
  if (text === undefined) return { index: emptyIndex(caseDir), usable: true }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isArtifactIndex(parsed)) return { index: emptyIndex(caseDir), usable: false }
    return { index: parsed, usable: true }
  } catch {
    return { index: emptyIndex(caseDir), usable: false }
  }
}

/**
 * 读取索引供只读查询：文件缺失、JSON 损坏或形状不符时返回空索引。
 * @param caseDir - 案件根目录。
 * @returns 索引。
 */
async function readIndex(caseDir: string): Promise<ArtifactIndex> {
  return (await readIndexState(caseDir)).index
}

/**
 * 读取索引供写入：损坏或形状不符时拒绝覆盖，保留旧索引。
 * @param caseDir - 案件根目录。
 * @returns 可安全追加的索引。
 * @throws ArtifactError 索引存在但内容损坏或格式不符。
 */
async function readWritableIndex(caseDir: string): Promise<ArtifactIndex> {
  const read = await readIndexState(caseDir)
  if (!read.usable) {
    throw new ArtifactError(
      'index-unreadable',
      `制品索引 ${indexFile(caseDir)} 内容损坏或格式不符，拒绝覆盖以保留旧条目`,
    )
  }
  return read.index
}

/** 写入索引；调用方已持有案件锁。 */
async function writeIndex(caseDir: string, index: ArtifactIndex): Promise<void> {
  const path = indexFile(caseDir)
  await rejectSymlink(path, '制品索引')
  await writeFileAtomic(path, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o644 })
}

/**
 * 确保内容文件存在且与请求文本一致。
 * @param path - 内容文件路径。
 * @param ref - 面向错误的制品引用。
 * @param text - 期望正文。
 * @throws ArtifactError 同 digest 文件内容不一致。
 */
async function ensureContent(path: string, ref: string, text: string): Promise<void> {
  await rejectSymlink(path, '制品文件')
  try {
    const existing = await readFile(path, 'utf8')
    if (existing === text) return
    throw new ArtifactError('digest-mismatch', `制品 ${ref} 的文件已存在且内容不同（digest 冲突或文件损坏）`)
  } catch (error) {
    if (error instanceof ArtifactError) throw error
    if (!isErrno(error, 'ENOENT')) throw error
  }
  await writeFileAtomic(path, text, { mode: 0o644 })
  // Atomic write reopens the temp file for fsync, so read-only is applied after the rename.
  await chmod(path, 0o444)
}

/**
 * 串行化同一案件的索引 read-modify-write；不同案件互不阻塞。
 * @param caseDir - 案件根目录。
 * @param task - 持有锁执行的写入。
 * @returns 写入结果。
 */
function withIndexLock<T>(caseDir: string, task: () => Promise<T>): Promise<T> {
  const previous = indexLocks.get(caseDir) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  indexLocks.set(caseDir, next)
  return next.finally(() => {
    if (indexLocks.get(caseDir) === next) indexLocks.delete(caseDir)
  })
}

/**
 * 校验索引形状；`caseId` 允许与目录名不同（案件可搬迁），只要求是字符串。
 * @param value - 解析后的 JSON。
 * @returns 是否符合索引形状。
 */
function isArtifactIndex(value: unknown): value is ArtifactIndex {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (record['version'] !== 1 || typeof record['caseId'] !== 'string' || !Array.isArray(record['artifacts'])) {
    return false
  }
  return record['artifacts'].every(isArtifactMeta)
}

/** 校验一条元数据；损坏的索引整体按空索引处理。 */
function isArtifactMeta(value: unknown): value is ArtifactMeta {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record['name'] === 'string'
    && ARTIFACT_NAME_SET.has(record['name'])
    && typeof record['ref'] === 'string'
    && typeof record['digest'] === 'string'
    && typeof record['bytes'] === 'number'
    && typeof record['stageId'] === 'string'
    && typeof record['manifestId'] === 'string'
    && typeof record['runId'] === 'string'
    && typeof record['createdAt'] === 'string'
    && (record['recoveredFromRun'] === undefined || typeof record['recoveredFromRun'] === 'string')
}

/** 判断文件系统错误码。 */
function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code
}

/** 错误消息。 */
function errorMessage(error: unknown): string {
  /* v8 ignore next -- filesystem read errors are Error values; the String fallback guards a contract violation. */
  return error instanceof Error ? error.message : String(error)
}
