/**
 * 三项成文复核能力的组合：本包提供检查，`patent-workflow` 提供只读制品读取，
 * 审批校验复用同一只读存储。
 *
 * 组合对象由宿主在成文插件可见的服务领域内发布为 `patentFigureCapabilities`。
 * 本模块不读 Config、不注册工具，供 `wiring.ts` 与真实 Loader 组合测试共用。
 * @module @deepseek-ai/dsh-patent-tools/figure/capabilities
 */

import { artifactRef, canonicalJson, FigureCapabilityError, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-capabilities'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  AcceptanceArtifactReader,
  ApprovalScope,
  FigureAcceptanceFile,
  FigureDeliveryRecord,
  FigureDeliveryRecordRequest,
  FigureDeliveryRecorder,
} from '@deepseek-ai/dsh-patent-core'
import {
  createAcceptanceArtifactReader,
  createApprovalReceiptVerifier,
  createFilingReviewReceiptVerifier,
  createScopedAcceptanceArtifactReader,
  createScopedApprovalReceiptVerifier,
  createScopedFilingReviewReceiptVerifier,
  putContentAddressed,
  readFigureAcceptanceFile,
  readFigureAcceptanceFileFromStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { appendArtifactChain } from './artifact.ts'
import { collectCaseReviewFiguresFromAcceptance, readFigureCaseFacts } from './case-facts.ts'
import { verifyCaseChecksForAcceptance } from './case-checks.ts'
import { createFilingPreflightProvider } from './filing-preflight.ts'
import type { FigureSourceReader } from './pdir-checks.ts'
import { readManagedFigureSource } from './scope-source.ts'
import { createFigureVerification } from './verification.ts'

/** 组合三项能力的部署配置。 */
export type FigureCapabilityProviderOptions = {
  /** 可信审批签发方；不在其中的 receipt 一律拒绝。 */
  readonly trustedIssuers: readonly string[]
  /** 按审批 scope 覆盖可信签发方。 */
  readonly trustedIssuersByScope?: Readonly<Partial<Record<ApprovalScope, readonly string[]>>>
  /** 部署签名密钥；给出时审批信封必须带有效 HMAC 签名。 */
  readonly signatureKey?: string
  /** 按审批 scope 覆盖验签密钥。 */
  readonly signatureKeysByScope?: Readonly<Partial<Record<ApprovalScope, string>>>
  /** 部署内控的字高下限（毫米）；复核必须与验收写盘使用同一判据。 */
  readonly minFontMm?: number
}

function approvalVerifierOptions(options: FigureCapabilityProviderOptions) {
  return {
    trustedIssuers: options.trustedIssuers,
    ...(options.trustedIssuersByScope === undefined
      ? {}
      : { trustedIssuersByScope: options.trustedIssuersByScope }),
    ...(options.signatureKey === undefined ? {} : { signatureKey: options.signatureKey }),
    ...(options.signatureKeysByScope === undefined
      ? {}
      : { signatureKeysByScope: options.signatureKeysByScope }),
  }
}

/**
 * 追加交付链并返回新 artifact；已有链字段必须与本次摘要一致。
 * @param request - 交付记录请求。
 * @returns 新 artifact、引用与交付记录摘要。
 * @throws FigureCapabilityError 已有交付链字段与本次摘要不一致时。
 */
function deliveredArtifact(request: FigureDeliveryRecordRequest): {
  readonly artifact: FigureDeliveryRecordRequest['artifact']
  readonly record: FigureDeliveryRecord
} {
  const requested = {
    docxSha256: request.docxSha256,
    deliveryManifestSha256: sha256Hex(request.manifestText),
    ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
  } as const
  const additions: { docxSha256?: string; deliveryManifestSha256?: string; pdfSha256?: string } = {}
  for (const [field, value] of Object.entries(requested)) {
    const key = field as keyof typeof additions
    const existing = request.artifact.chain[field as keyof typeof request.artifact.chain]
    if (existing === undefined) {
      additions[key] = value
      continue
    }
    if (existing !== value) {
      throw new FigureCapabilityError(
        'content-mismatch',
        `artifact 的交付链 ${field} 已是 ${existing}，与本次 ${value} 不一致；同一 artifact 不能绑定两次不同交付`,
      )
    }
  }
  const artifact = Object.keys(additions).length === 0
    ? request.artifact
    : appendArtifactChain(request.artifact, additions)
  return {
    artifact,
    record: {
      artifactRef: artifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      manifestSha256: requested.deliveryManifestSha256,
      ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
    },
  }
}

async function collectCaseReviewFiguresForChecks(
  caseDir: string,
  acceptanceRef: string,
  acceptance: FigureAcceptanceFile,
  artifacts: AcceptanceArtifactReader,
  readSource?: FigureSourceReader,
) {
  return collectCaseReviewFiguresFromAcceptance({
    caseDir,
    acceptanceRef,
    acceptance,
    read: readRequest => artifacts.read(readRequest),
    ...(readSource === undefined ? {} : { readSource }),
  })
}

type CollectedCaseReviewFigures = Awaited<ReturnType<typeof collectCaseReviewFiguresFromAcceptance>>
type CaseCheckVerifier = NonNullable<FigureCapabilityProviders['caseChecks']>
type CaseCheckRequest = Parameters<CaseCheckVerifier['verify']>[0]
type CaseCheckResult = Awaited<ReturnType<CaseCheckVerifier['verify']>>

async function verifyCaseChecksWith(
  request: CaseCheckRequest,
  loadAcceptance: () => Promise<FigureAcceptanceFile>,
  collect: (acceptance: FigureAcceptanceFile) => Promise<CollectedCaseReviewFigures>,
): Promise<CaseCheckResult> {
  const acceptance = request.acceptance ?? await loadAcceptance()
  const collected = await collect(acceptance)
  const result = verifyCaseChecksForAcceptance({
    acceptance,
    artifacts: [],
    figures: collected.figures,
    ...(request.claims === undefined ? {} : { claims: request.claims }),
  })
  return {
    checks: result.checks,
    consistent: result.consistent,
    issues: [...collected.issues, ...result.issues],
  }
}

/**
 * 交付记录器：把 DOCX、交付记录与可选 PDF 摘要追加到 artifact 交付链。
 *
 * 记录器在插件加载期构造，只有 `Config.workbenchCaseRoot`（可为相对路径），没有
 * 会话工作目录，无法确定受限存储的根；`caseDir` 由 `patent-filing` 的
 * `resolveCaseDir` 按同一配置解析，单段案号约束在那里成立，本提供方不做根内复核。
 * @returns 可发布为 `FigureCapabilityProviders.deliveries` 的记录器。
 */
export function createFigureDeliveryRecorder(): FigureDeliveryRecorder {
  return {
    preview(request: FigureDeliveryRecordRequest): FigureDeliveryRecord {
      return deliveredArtifact(request).record
    },
    async record(request: FigureDeliveryRecordRequest): Promise<FigureDeliveryRecord> {
      const { artifact, record } = deliveredArtifact(request)
      try {
        await putContentAddressed(request.caseDir, 'drawing_artifact', canonicalJson(artifact))
      } catch (error) {
        throw new FigureCapabilityError(
          'artifact-unreadable',
          /* v8 ignore next -- 制品存储只以 Error 拒绝。 */
          `交付引用写入失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      return record
    },
  }
}

/**
 * Create a delivery recorder bound to one managed case operation. The recorder
 * writes the updated drawing artifact through the scoped port; standalone calls
 * register one candidate, while an enclosing filing operation defers candidate
 * registration so its final candidate covers the delivery artifact and outputs.
 * @param scope - Operation-scoped artifact and candidate port.
 * @param options - Candidate registration mode for the updated drawing artifact.
 * @returns Recorder using the same delivery-chain rules as the legacy recorder.
 */
export function createScopedFigureDeliveryRecorder(
  scope: Pick<CaseToolScope, 'artifacts' | 'registerCandidate'>,
  options: { readonly deferCandidate?: boolean } = {},
): FigureDeliveryRecorder {
  return {
    preview(request: FigureDeliveryRecordRequest): FigureDeliveryRecord {
      return deliveredArtifact(request).record
    },
    async record(request: FigureDeliveryRecordRequest): Promise<FigureDeliveryRecord> {
      const { artifact, record } = deliveredArtifact(request)
      try {
        await scope.artifacts.putContentAddressed('drawing_artifact', canonicalJson(artifact))
        if (options.deferCandidate !== true) {
          await scope.registerCandidate({
            inputRefs: [
              artifactRef(request.artifact),
              request.docxSha256,
              sha256Hex(request.manifestText),
              ...(request.pdfSha256 === undefined ? [] : [request.pdfSha256]),
            ],
          })
        }
      } catch (error) {
        if (error instanceof HarnessError) throw error
        throw new FigureCapabilityError(
          'artifact-unreadable',
          `受管交付引用写入失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      return record
    },
  }
}

/**
 * 创建绑定单个受管操作的能力提供方；全部凭证、制品与案件对象读取都经 scope，不解析案卷目录。
 * @param scope - Operation-scoped artifact and case-object port.
 * @param options - 可信审批签发方与部署内控判据。
 * @returns 供受管成文流程使用的能力提供方集合。
 */
export function createScopedFigureCapabilityProviders(
  scope: CaseToolScope,
  options: FigureCapabilityProviderOptions,
): FigureCapabilityProviders {
  const readManaged = readManagedFigureSource(scope)
  const readSource: FigureSourceReader = (_ref, source) => readManaged(source)
  const approvals = createScopedApprovalReceiptVerifier(scope.artifacts, approvalVerifierOptions(options))
  const artifacts = createScopedAcceptanceArtifactReader(scope.artifacts, source => readManaged(source))
  return {
    verification: createFigureVerification({
      approvals,
      readSource,
      ...(options.minFontMm === undefined ? {} : { minFontMm: options.minFontMm }),
    }),
    artifacts,
    approvals,
    deliveries: createScopedFigureDeliveryRecorder(scope, { deferCandidate: true }),
    caseChecks: {
      verify(request) {
        return verifyCaseChecksWith(
          request,
          () => readFigureAcceptanceFileFromStore(scope.artifacts, request.acceptanceRef),
          acceptance => collectCaseReviewFiguresForChecks(
            '',
            request.acceptanceRef,
            acceptance,
            artifacts,
            readSource,
          ),
        )
      },
    },
    filingPreflight: createFilingPreflightProvider({
      readArtifact: ref => scope.artifacts.getArtifact(ref),
      readFacts: artifact => readFigureCaseFacts('', artifact, readSource),
    }),
    filingReview: createScopedFilingReviewReceiptVerifier(scope.artifacts),
  }
}

/**
 * 组合能力提供方。
 * @param options - 可信审批签发方与部署内控判据。
 * @returns 可直接发布为 `patentFigureCapabilities` 的服务值。
 */
export function createFigureCapabilityProviders(
  options: FigureCapabilityProviderOptions,
): FigureCapabilityProviders {
  const approvals = createApprovalReceiptVerifier(approvalVerifierOptions(options))
  const artifacts = createAcceptanceArtifactReader()
  return {
    verification: createFigureVerification({
      ...(options.minFontMm === undefined ? {} : { minFontMm: options.minFontMm }),
      approvals,
    }),
    artifacts,
    approvals,
    deliveries: createFigureDeliveryRecorder(),
    caseChecks: {
      verify(request) {
        return verifyCaseChecksWith(
          request,
          () => readFigureAcceptanceFile(request.caseDir, request.acceptanceRef),
          acceptance => collectCaseReviewFiguresForChecks(
            request.caseDir,
            request.acceptanceRef,
            acceptance,
            artifacts,
          ),
        )
      },
    },
    filingPreflight: createFilingPreflightProvider(),
    filingReview: createFilingReviewReceiptVerifier(),
  }
}
