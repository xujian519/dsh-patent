/**
 * 审批信封的可信存储与校验。
 *
 * 信封只由 `record_figure_review` 在宿主审批服务放行后写出；正文是 canonical
 * receipt，存储 ref 即 `receiptRef`，因此读取方可以逐字节重算。校验只接受部署
 * 配置的签发方，并要求案件、scope 与摘要全部匹配；普通 JSON 字段不能替代。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/review
 */

import {
  ApprovalReceiptError,
  FigureCapabilityError,
  approvalArtifactName,
  assertApprovalReceipt,
  assertApprovalReceiptEnvelope,
  canonicalJson,
  receiptRef,
  signApprovalReceipt,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalExpectation,
  ApprovalReceipt,
  ApprovalReceiptEnvelope,
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  ApprovalScope,
  CaseId,
  SignedApprovalReceipt,
} from '@deepseek-ai/dsh-patent-core'
import {
  ArtifactError,
  bindArtifactStore,
  createUnconfinedArtifactStore,
  parseArtifactRef,
  type ArtifactStore,
  type ScopedArtifactStore,
} from './store.ts'

/** 审批校验提供方的部署配置。 */
export type ApprovalReceiptVerifierOptions = {
  /** 可信签发方标识；不在其中的 receipt 一律拒绝。 */
  readonly trustedIssuers: readonly string[]
  /** 按 scope 覆盖可信签发方；给出空数组时该 scope 不接受任何签发方。 */
  readonly trustedIssuersByScope?: Partial<Record<ApprovalScope, readonly string[]>>
  /**
   * 部署签名密钥；给出时 receipt 必须带有效 HMAC 签名。
   *
   * 签发方字符串会写进 receipt，模型也能读到；只有部署密钥不在工作区时，签名才能
   * 阻止模型手写 `figure_review@<摘要>` 冒充审批。
   */
  readonly signatureKey?: string
  /** 按 scope 覆盖验签密钥；未给出的 scope 继续使用全局密钥。 */
  readonly signatureKeysByScope?: Partial<Record<ApprovalScope, string>>
}

/**
 * 写入一份审批 receipt，并返回以其内容摘要为 ref 的信封。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param receipt - 宿主审批服务放行后构造的 canonical receipt。
 * @param signatureKey - 部署签名密钥；给出时把签名一并写入存储。
 * @param store - 制品存储；缺省不设根。写入生产调用点应传入绑定案卷根的受限实例。
 * @param artifactName - 制品名前缀；缺省 `figure_review`，发明认知确认使用 `insight_confirmation`。
 * @returns 可按 `<artifactName>@<64 位摘要>` 读取的信封。
 * @throws ApprovalReceiptError 内容不合法。
 * @throws ArtifactError 案卷目录越界或制品写入失败。
 */
export async function putApprovalReceipt(
  caseDir: string,
  receipt: ApprovalReceipt,
  signatureKey?: string,
  store: ArtifactStore = createUnconfinedArtifactStore(),
  artifactName: 'figure_review' | 'insight_confirmation' = 'figure_review',
): Promise<ApprovalReceiptEnvelope> {
  return putApprovalReceiptInStore(bindArtifactStore(store, caseDir), receipt, signatureKey, artifactName)
}

/**
 * 写入一份审批 receipt 到受限制品端口；专业代码不接触案件路径。
 * @param artifacts - 已绑定案件的受限制品端口。
 * @param receipt - 宿主审批服务放行后构造的 canonical receipt。
 * @param signatureKey - 部署签名密钥；给出时把签名一并写入存储。
 * @param artifactName - 制品名前缀；缺省 `figure_review`，发明认知确认使用 `insight_confirmation`。
 * @returns 可按 `<artifactName>@<64 位摘要>` 读取的信封。
 */
export async function putApprovalReceiptInStore(
  artifacts: ScopedArtifactStore,
  receipt: ApprovalReceipt,
  signatureKey?: string,
  artifactName: 'figure_review' | 'insight_confirmation' = 'figure_review',
): Promise<ApprovalReceiptEnvelope> {
  const storedReceipt: SignedApprovalReceipt = signatureKey === undefined
    ? receipt
    : signApprovalReceipt(receipt, signatureKey)
  assertApprovalReceipt(storedReceipt)
  const expectedArtifactName = approvalArtifactName(storedReceipt.scope)
  if (artifactName !== expectedArtifactName) {
    throw new ApprovalReceiptError(
      'shape-invalid',
      `审批 receipt 的 scope ${storedReceipt.scope} 必须写入 ${expectedArtifactName} 制品，不能写入 ${artifactName}`,
    )
  }
  const stored = await artifacts.putContentAddressed(artifactName, canonicalJson(storedReceipt))
  const expected = receiptRef(storedReceipt, artifactName)
  /* v8 ignore if -- canonicalJson and receiptRef hash the same payload; the branch guards a storage regression */
  if (stored.ref !== expected) {
    throw new ApprovalReceiptError(
      'receipt-ref-mismatch',
      `审批 receipt 存储引用 ${stored.ref} 与内容摘要 ${expected} 不一致`,
    )
  }
  return { version: 1, receiptRef: expected, receipt: storedReceipt }
}

/**
 * 读取并校验一份审批信封。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param ref - `<artifactName>@<64 位摘要>`。
 * @param signatureKey - 部署签名密钥；给出时 receipt 必须带有效签名。
 * @param artifactName - 制品名前缀；缺省 `figure_review`，发明认知确认使用 `insight_confirmation`。
 * @returns 已校验的信封。
 * @throws ArtifactError 引用无效、文件缺失或字节被改动。
 * @throws ApprovalReceiptError 内容不是合法 receipt、与引用不符或签名无效。
 */
export async function readApprovalReceipt(
  caseDir: string,
  ref: string,
  signatureKey?: string,
  artifactName: 'figure_review' | 'insight_confirmation' = 'figure_review',
): Promise<ApprovalReceiptEnvelope> {
  return readApprovalReceiptFromStore(
    bindArtifactStore(createUnconfinedArtifactStore(), caseDir),
    ref,
    signatureKey,
    artifactName,
  )
}

/**
 * 从受限制品端口读取并校验一份审批信封。
 * @param artifacts - 已绑定案件的受限制品端口。
 * @param ref - `<artifactName>@<64 位摘要>`。
 * @param signatureKey - 部署签名密钥；给出时 receipt 必须带有效签名。
 * @param artifactName - 制品名前缀；缺省 `figure_review`，发明认知确认使用 `insight_confirmation`。
 * @returns 已校验的信封。
 */
export async function readApprovalReceiptFromStore(
  artifacts: ScopedArtifactStore,
  ref: string,
  signatureKey?: string,
  artifactName: 'figure_review' | 'insight_confirmation' = 'figure_review',
): Promise<ApprovalReceiptEnvelope> {
  const parsed = parseArtifactRef(ref)
  if (parsed.name !== artifactName) {
    throw new ArtifactError('invalid-name', `审批信封引用必须以 ${artifactName} 开头：${ref}`)
  }
  const loaded = await artifacts.getArtifact(ref)
  let receipt: unknown
  try {
    receipt = JSON.parse(loaded.text)
  } catch {
    throw new ApprovalReceiptError('shape-invalid', `审批信封 ${ref} 不是合法 JSON`)
  }
  if (typeof receipt !== 'object' || receipt === null || Array.isArray(receipt)) {
    throw new ApprovalReceiptError('shape-invalid', `审批信封 ${ref} 必须是 JSON 对象`)
  }
  const envelope: ApprovalReceiptEnvelope = {
    version: 1,
    receiptRef: ref,
    receipt: receipt as SignedApprovalReceipt,
  }
  assertApprovalReceiptEnvelope(envelope, signatureKey)
  return envelope
}

/**
 * 构造审批校验提供方。
 *
 * 校验顺序固定为：引用与内容 → 可信签发方 → 案件 → scope → 摘要 → 结论。
 * 任何一步不通过都抛 {@link FigureCapabilityError}，调用方据 `code` 拒绝成文。
 * @param options - 部署配置的可信签发方。
 * @returns 只读校验提供方。
 */
export function createApprovalReceiptVerifier(
  options: ApprovalReceiptVerifierOptions,
): ApprovalReceiptVerifier {
  return createApprovalReceiptVerifierWithReader(
    request => readApprovalReceipt(request.caseDir, request.receiptRef, options.signatureKey),
    options,
  )
}

/**
 * 构造绑定受限制品端口的审批校验提供方；请求中的 `caseDir` 不参与读取。
 * @param artifacts - 已绑定案件的受限制品端口。
 * @param options - 部署配置的可信签发方与可选签名密钥。
 * @returns 只读校验提供方。
 */
export function createScopedApprovalReceiptVerifier(
  artifacts: ScopedArtifactStore,
  options: ApprovalReceiptVerifierOptions,
): ApprovalReceiptVerifier {
  return createApprovalReceiptVerifierWithReader(
    request => readApprovalReceiptFromStore(artifacts, request.receiptRef, options.signatureKey),
    options,
  )
}

function createApprovalReceiptVerifierWithReader(
  readEnvelope: (request: ApprovalVerificationRequest) => Promise<ApprovalReceiptEnvelope>,
  options: ApprovalReceiptVerifierOptions,
): ApprovalReceiptVerifier {
  return {
    async verify(request: ApprovalVerificationRequest): Promise<ApprovalVerificationResult> {
      let envelope: ApprovalReceiptEnvelope
      try {
        envelope = await readEnvelope(request)
      } catch (error) {
        throw receiptReadFailure(request.receiptRef, error)
      }
      return verifyApprovalReceipt(options, {
        caseId: request.caseId,
        envelope,
        expected: request.expected,
      })
    },
  }
}

/** 已读取信封的校验请求；供存储读取与直接校验共用。 */
export type StoredApprovalVerification = {
  /** 调用方确认的案件身份。 */
  readonly caseId: CaseId
  /** 已读取的审批信封。 */
  readonly envelope: ApprovalReceiptEnvelope
  /** 调用方期望的 scope 与摘要。 */
  readonly expected: ApprovalExpectation
}

/**
 * 校验一份已读取的审批信封与预期摘要。
 *
 * 供需要自行持有信封的调用方使用；成文路径应通过
 * {@link createApprovalReceiptVerifier} 按引用读取，避免调用方自行信任内存对象。
 * @param options - 可信签发方。
 * @param request - 案件身份、信封与期望摘要。
 * @returns 通过校验的 receipt 元数据。
 * @throws FigureCapabilityError 引用、签发方、案件、scope、摘要或结论不匹配。
 */
export function verifyApprovalReceipt(
  options: ApprovalReceiptVerifierOptions,
  request: StoredApprovalVerification,
): ApprovalVerificationResult {
  const envelope = request.envelope
  const scopedKey = options.signatureKeysByScope?.[envelope.receipt.scope]
  const signatureKey = scopedKey ?? options.signatureKey
  try {
    assertApprovalReceiptEnvelope(envelope, signatureKey)
  } catch (error) {
    throw receiptFailure(error)
  }
  const receipt = envelope.receipt
  const trustedIssuers = options.trustedIssuersByScope?.[receipt.scope] ?? options.trustedIssuers
  if (!trustedIssuers.includes(receipt.issuer)) {
    throw new FigureCapabilityError(
      'receipt-untrusted-issuer',
      `审批 receipt 的签发方 "${receipt.issuer}" 不在可信名单内`,
    )
  }
  if (receipt.caseId !== request.caseId) {
    throw new FigureCapabilityError(
      'case-mismatch',
      `审批 receipt 属于案件 ${receipt.caseId}，不是 ${request.caseId}`,
    )
  }
  if (receipt.scope !== request.expected.scope) {
    throw new FigureCapabilityError(
      'scope-mismatch',
      `审批 receipt 的 scope 是 ${receipt.scope}，期望 ${request.expected.scope}`,
    )
  }
  if (!digestsMatch(receipt, request.expected)) {
    throw new FigureCapabilityError('digest-mismatch', `审批 receipt 的 ${receipt.scope} 摘要与期望不符`)
  }
  if (receipt.decision !== 'approved') {
    throw new FigureCapabilityError('approval-rejected', `审批 receipt 的结论是 ${receipt.decision}`)
  }
  return { receiptRef: envelope.receiptRef, issuer: receipt.issuer, decision: receipt.decision }
}

/**
 * 把存储读取失败转换成能力错误。
 * @param ref - 调用方给出的审批引用。
 * @param error - 读取抛出的异常。
 * @returns 带稳定 code 的能力错误。
 */
function receiptReadFailure(ref: string, error: unknown): FigureCapabilityError {
  if (error instanceof ApprovalReceiptError) {
    const code = error.code === 'signature-invalid' ? 'receipt-untrusted-issuer' : 'invalid-input'
    return new FigureCapabilityError(code, `审批信封 ${ref} 不可用：${error.message}`)
  }
  /* v8 ignore else -- readApprovalReceipt only throws ApprovalReceiptError or ArtifactError */
  if (error instanceof ArtifactError) {
    const code = error.code === 'digest-mismatch'
      ? 'content-mismatch'
      : error.code === 'missing-artifact' ? 'artifact-unreadable' : 'receipt-ref-mismatch'
    return new FigureCapabilityError(code, `审批信封 ${ref} 不可读：${error.message}`)
  }
  /* v8 ignore next -- unreachable by the reader's contract */
  return new FigureCapabilityError('invalid-input', String(error))
}

/**
 * 按 scope 比较 receipt 与期望摘要。
 * @param receipt - 已校验的 receipt。
 * @param expected - 调用方期望的 scope 与摘要。
 * @returns scope 与全部摘要都一致时为 true。
 */
function digestsMatch(receipt: ApprovalReceipt, expected: ApprovalExpectation): boolean {
  switch (expected.scope) {
    case 'figure-plan':
      return receipt.scope === 'figure-plan' && receipt.planDigest === expected.planDigest
    case 'figure-semantic':
      return receipt.scope === 'figure-semantic' && receipt.semanticDigest === expected.semanticDigest
    case 'figure-delivery':
      return receipt.scope === 'figure-delivery'
        && receipt.artifactDigest === expected.artifactDigest
        && receipt.semanticDigest === expected.semanticDigest
        && receipt.deliveredSvgSha256 === expected.deliveredSvgSha256
    case 'evidence-confirmation':
      return receipt.scope === 'evidence-confirmation' && receipt.evidenceDigest === expected.evidenceDigest
    case 'cad-admission-waiver':
      return receipt.scope === 'cad-admission-waiver' && receipt.waiverDigest === expected.waiverDigest
    case 'filing-formal':
      return receipt.scope === 'filing-formal'
        && receipt.draftDigest === expected.draftDigest
    case 'insight-confirmation':
      return receipt.scope === 'insight-confirmation'
        && receipt.pfeDigest === expected.pfeDigest
        && receipt.sourceDigest === expected.sourceDigest
        && canonicalJson(receipt.confirmedUnits) === canonicalJson(expected.confirmedUnits)
        && canonicalJson(receipt.acceptedCandidates) === canonicalJson(expected.acceptedCandidates)
  }
}

/**
 * 把内容校验失败转换成能力错误。
 * @param error - 校验抛出的异常。
 * @returns 带稳定 code 的能力错误。
 */
function receiptFailure(error: unknown): FigureCapabilityError {
  /* v8 ignore else -- assertApprovalReceiptEnvelope only throws ApprovalReceiptError */
  if (error instanceof ApprovalReceiptError) {
    const code = error.code === 'receipt-ref-mismatch'
      ? 'receipt-ref-mismatch'
      : error.code === 'signature-invalid' ? 'receipt-untrusted-issuer' : 'invalid-input'
    return new FigureCapabilityError(code, error.message)
  }
  /* v8 ignore next -- unreachable by the assert's contract */
  return new FigureCapabilityError('invalid-input', String(error))
}
