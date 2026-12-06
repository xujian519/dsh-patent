import { describe, expect, it } from 'vitest'
import type {
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  CaseId,
  FigureId,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { FigureArtifactError, FigureCapabilityError } from '@deepseek-ai/dsh-patent-core'
import {
  buildApprovedDrawingArtifactV2,
  buildDrawingArtifactV2,
  isShadowDrawingArtifact,
} from '../src/figure/artifact.ts'
import type { DrawingArtifactV2BuildInput } from '../src/figure/artifact.ts'
import { caseSemanticDigest, compilePdir } from '../src/figure/pdir/index.ts'
import {
  approveSemanticPdir,
  assertSemanticApproved,
  SemanticApprovalError,
  verifySemanticApproval,
} from '../src/figure/semantics/approval.ts'

/** M2-6：语义审批门禁、PDIR 确认写入与制品入口。 */

const CASE_ID = 'case-semantic' as CaseId
const hex = (value: string): string => value.repeat(64)
const RECEIPT = `figure_review@${hex('a')}`
const OTHER_RECEIPT = `figure_review@${hex('b')}`

const STYLE_REF = {
  id: 'cnipa',
  version: 1,
  digest: hex('c'),
  chain: [],
  overrides: [],
} as const

const ENGINE = {
  renderer: 'graphviz',
  version: '12.2.1',
  environment: { fontFiles: [], platform: 'darwin' },
} as const

const CHAIN = { checkedSvgSha256: hex('1'), deliveredSvgSha256: hex('2') }

const FLOW_STEPS = [
  { id: 'start', label: '开始', next: ['check'] },
  { id: 'check', label: '成功？', next: [{ id: 'done', label: '是' }, { id: 'start', label: '否' }] },
  { id: 'done', label: '结束', next: [] },
]

/** 编译单图流程图；不同标号产生不同案件语义摘要。 */
function flowPdir(numerals: Readonly<Record<string, string>> = { start: '100', check: '110' }): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      typeId: 'flowchart',
      input: { figure_type: 'flowchart', numerals, steps: FLOW_STEPS },
    }],
  })
}

/** 记录调用并返回 approved 的审批提供方。 */
function approvalsOf(
  answer: (request: ApprovalVerificationRequest) => ApprovalVerificationResult = request => ({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved',
  }),
): { approvals: ApprovalReceiptVerifier; calls: ApprovalVerificationRequest[] } {
  const calls: ApprovalVerificationRequest[] = []
  return {
    calls,
    approvals: {
      async verify(request) {
        calls.push(request)
        return answer(request)
      },
    },
  }
}

/** 构造 v2 制品输入。 */
function buildInput(pdir: PdirSemantic): DrawingArtifactV2BuildInput {
  return {
    pdir,
    figureId: 'fig-1' as FigureId,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: CHAIN,
  }
}

/** 断言语义审批错误分类与消息。 */
async function expectApprovalError(
  action: () => unknown,
  code: SemanticApprovalError['code'],
  fragment: string,
): Promise<void> {
  try {
    await action()
  } catch (error) {
    expect(error).toBeInstanceOf(SemanticApprovalError)
    expect((error as SemanticApprovalError).code).toBe(code)
    expect((error as SemanticApprovalError).message).toContain(fragment)
    return
  }
  throw new Error('expected SemanticApprovalError')
}

describe('figure semantic approval', () => {
  it('verifies the receipt against the case semantic digest', async () => {
    const { approvals, calls } = approvalsOf()
    const confirmation = await verifySemanticApproval(flowPdir(), {
      caseDir: '/tmp/case',
      receiptRef: RECEIPT,
      approvals,
    })
    expect(confirmation).toEqual({
      status: 'approved',
      semanticDigest: caseSemanticDigest(flowPdir()),
      approvalReceiptRef: RECEIPT,
    })
    expect(calls[0]).toEqual({
      caseDir: '/tmp/case',
      receiptRef: RECEIPT,
      caseId: CASE_ID,
      expected: { scope: 'figure-semantic', semanticDigest: caseSemanticDigest(flowPdir()) },
    })
  })

  it('attaches the confirmation without mutating the input PDIR', async () => {
    const pdir = flowPdir()
    const { approvals } = approvalsOf()
    const approved = await approveSemanticPdir(pdir, { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    expect(approved).not.toBe(pdir)
    expect(pdir.document.semanticConfirmation).toBeUndefined()
    expect(assertSemanticApproved(approved)).toEqual({
      status: 'approved',
      semanticDigest: caseSemanticDigest(pdir),
      approvalReceiptRef: RECEIPT,
    })
  })

  it('rejects malformed receipt references before asking the provider', async () => {
    const { approvals, calls } = approvalsOf()
    for (const ref of ['', 'figure_review@abc', 'review@' + hex('a'), `figure_review@${'A'.repeat(64)}`]) {
      await expectApprovalError(
        () => verifySemanticApproval(flowPdir(), { caseDir: '/tmp/case', receiptRef: ref, approvals }),
        'shape-invalid',
        'figure_review@<64 位摘要>',
      )
    }
    expect(calls).toHaveLength(0)
  })

  it('propagates a provider rejection and writes no confirmation', async () => {
    const { approvals } = approvalsOf(() => {
      throw new FigureCapabilityError('digest-mismatch', '审批 receipt 的 figure-semantic 摘要与期望不符')
    })
    await expect(
      approveSemanticPdir(flowPdir(), { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals }),
    ).rejects.toMatchObject({ name: 'FigureCapabilityError', code: 'digest-mismatch' })
  })

  it('rejects a provider that returns another receipt reference', async () => {
    const { approvals } = approvalsOf(() => ({
      receiptRef: OTHER_RECEIPT,
      issuer: 'host',
      decision: 'approved',
    }))
    await expectApprovalError(
      () => verifySemanticApproval(flowPdir(), { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals }),
      'shape-invalid',
      '与请求',
    )
  })

  it('treats the same confirmation as idempotent and refuses a different one', async () => {
    const pdir = flowPdir()
    const { approvals } = approvalsOf()
    const approved = await approveSemanticPdir(pdir, { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    const again = await approveSemanticPdir(approved, { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    expect(again).toBe(approved)

    const confirmation = approved.document.semanticConfirmation
    if (confirmation === undefined) throw new Error('fixture must carry a confirmation')
    const conflicting = {
      ...approved,
      document: {
        ...approved.document,
        semanticConfirmation: { ...confirmation, approvalReceiptRef: OTHER_RECEIPT },
      },
    }
    await expectApprovalError(
      () => approveSemanticPdir(conflicting, { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals }),
      'confirmation-conflict',
      '另一份语义确认',
    )
  })

  it('rejects rendering assertions for a missing or stale confirmation', async () => {
    await expectApprovalError(() => assertSemanticApproved(flowPdir()), 'approval-missing', '尚未取得')

    const { approvals } = approvalsOf()
    const approved = await approveSemanticPdir(flowPdir(), { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    const stale = flowPdir({ start: '101', check: '111' })
    const changed = {
      ...approved,
      document: { ...approved.document, components: stale.document.components },
      figures: stale.figures,
    }
    await expectApprovalError(() => assertSemanticApproved(changed), 'digest-mismatch', '审批已过期')
  })

  it('rejects a malformed confirmation receipt reference', async () => {
    const { approvals } = approvalsOf()
    const approved = await approveSemanticPdir(flowPdir(), { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    const confirmation = approved.document.semanticConfirmation
    if (confirmation === undefined) throw new Error('fixture must carry a confirmation')
    const malformed = {
      ...approved,
      document: {
        ...approved.document,
        semanticConfirmation: { ...confirmation, approvalReceiptRef: 'review@1' },
      },
    }
    await expectApprovalError(() => assertSemanticApproved(malformed), 'shape-invalid', 'approvalReceiptRef')
  })

  it('builds a non-shadow artifact only through the approved entry', async () => {
    const { approvals } = approvalsOf()
    const artifact = await buildApprovedDrawingArtifactV2(buildInput(flowPdir()), {
      caseDir: '/tmp/case',
      receiptRef: RECEIPT,
      approvals,
    })
    expect(isShadowDrawingArtifact(artifact)).toBe(false)
    expect(artifact.pdir.document.semanticConfirmation).toEqual({
      status: 'approved',
      semanticDigest: artifact.digests.caseSemanticDigest,
      approvalReceiptRef: RECEIPT,
    })
  })

  it('keeps the unapproved build as a shadow artifact', () => {
    const artifact = buildDrawingArtifactV2(buildInput(flowPdir()))
    expect(isShadowDrawingArtifact(artifact)).toBe(true)
  })

  it('rejects a stale or malformed confirmation in the plain builder', async () => {
    const { approvals } = approvalsOf()
    const approved = await approveSemanticPdir(flowPdir(), { caseDir: '/tmp/case', receiptRef: RECEIPT, approvals })
    const stale = flowPdir({ start: '101', check: '111' })
    const changed = {
      ...approved,
      document: { ...approved.document, components: stale.document.components },
      figures: stale.figures,
    }
    expect(() => buildDrawingArtifactV2(buildInput(changed))).toThrow(FigureArtifactError)
    expect(() => buildDrawingArtifactV2(buildInput(changed))).toThrow(/审批已过期/u)

    const confirmation = approved.document.semanticConfirmation
    if (confirmation === undefined) throw new Error('fixture must carry a confirmation')
    const malformed = {
      ...approved,
      document: {
        ...approved.document,
        semanticConfirmation: { ...confirmation, approvalReceiptRef: 'review@1' },
      },
    }
    expect(() => buildDrawingArtifactV2(buildInput(malformed))).toThrow(/approvalReceiptRef/u)
  })

  it('produces no artifact when the receipt does not verify', async () => {
    const { approvals } = approvalsOf(() => {
      throw new FigureCapabilityError('approval-rejected', '审批 receipt 的结论是 rejected')
    })
    await expect(
      buildApprovedDrawingArtifactV2(buildInput(flowPdir()), {
        caseDir: '/tmp/case',
        receiptRef: RECEIPT,
        approvals,
      }),
    ).rejects.toMatchObject({ name: 'FigureCapabilityError', code: 'approval-rejected' })
  })
})
