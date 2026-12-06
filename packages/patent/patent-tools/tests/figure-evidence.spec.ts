import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  approvalCaseId,
  evidenceDigest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceipt,
  CaseId,
  Component,
  ComponentId,
  EvidenceRef,
  PdirSemantic,
  Relation,
  RelationId,
} from '@deepseek-ai/dsh-patent-core'
import {
  createApprovalReceiptVerifier,
  putApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { extractFigureSemantics } from '../src/figure/semantics/extract.ts'
import { buildEvidenceCheck } from '../src/figure/evidence/check.ts'
import { enforceFigureEvidence } from '../src/figure/evidence/enforce.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import {
  approveSemanticPdir,
  assertSemanticApproved,
  SemanticApprovalError,
  findSemanticApprovalProblem,
} from '../src/figure/semantics/approval.ts'

/** M2-9：真实原文、逐条证据回执与语义审批的跨模块用例。 */

const TRUSTED_ISSUERS = ['dsh-host']

const SPEC = `# 具体实施方式
壳体1与底座2固定连接。
电机3驱动转轴4旋转。
`
const SPEC_DIGEST = sha256Hex(SPEC)
const EXTRACTED = extractFigureSemantics({ specification: SPEC })

/** 按端点取抽取出的关系。 */
function relationOf(source: string, target: string): Relation {
  const relation = EXTRACTED.relations.find(candidate =>
    candidate.source === source && candidate.target === target)
  if (relation === undefined) throw new Error(`fixture 缺少关系 ${source} -> ${target}`)
  return relation
}

/** 只含案件级对象的 PDIR，附图留给后续阶段。 */
function pdirOf(caseId: CaseId, relations: readonly Relation[]): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId,
      applicationType: 'invention',
      components: EXTRACTED.components,
      relations,
      sources: [{ ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' }],
    },
    figures: [],
  }
}

/** 一份绑定给定案件语义摘要的 figure-semantic receipt。 */
function semanticReceipt(caseId: CaseId, semanticDigest: string): ApprovalReceipt {
  return {
    version: 1,
    caseId,
    scope: 'figure-semantic',
    decision: 'approved',
    reviewer: '代理师',
    reviewedAt: '2026-12-05T00:00:00.000Z',
    issuer: 'dsh-host',
    semanticDigest,
  }
}

/** 在临时案件目录中执行；结束时清理。 */
async function withCase(run: (caseDir: string) => Promise<void>): Promise<void> {
  const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-evidence-'))
  try {
    await run(caseDir)
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
}

describe('真实原文与语义审批', () => {
  it('原文挂到错误关系时来源仍通过、语义审批过期并阻断出图', async () => {
    await withCase(async (caseDir) => {
      const caseId = approvalCaseId('case-relation')
      const correctRelation = relationOf('component:1', 'component:2')
      const approvedPdir = pdirOf(caseId, EXTRACTED.relations)
      const envelope = await putApprovalReceipt(
        caseDir,
        semanticReceipt(caseId, caseSemanticDigest(approvedPdir)),
      )
      const verifier = createApprovalReceiptVerifier({ trustedIssuers: TRUSTED_ISSUERS })
      const approved = await approveSemanticPdir(approvedPdir, {
        caseDir,
        receiptRef: envelope.receiptRef,
        approvals: verifier,
      })
      expect(assertSemanticApproved(approved).status).toBe('approved')

      // 同一段真实原文改挂到壳体1与电机3上：quote 与段落都真实，关系不成立。
      const wrongRelation: Relation = {
        id: brandString<RelationId>('relation:1:connects:3'),
        source: brandString<ComponentId>('component:1'),
        target: brandString<ComponentId>('component:3'),
        kind: 'connects',
        direction: 'undirected',
        evidence: correctRelation.evidence,
      }
      const confirmed = approved.document.semanticConfirmation
      if (confirmed === undefined) throw new Error('fixture 缺少语义确认')
      const mutatedBase = pdirOf(
        caseId,
        EXTRACTED.relations.map(relation =>
          relation.id === correctRelation.id ? wrongRelation : relation),
      )
      const mutated: PdirSemantic = {
        ...mutatedBase,
        document: { ...mutatedBase.document, semanticConfirmation: confirmed },
      }

      expect(findSemanticApprovalProblem(mutated)).toMatchObject({ code: 'digest-mismatch' })
      expect(() => assertSemanticApproved(mutated)).toThrow(SemanticApprovalError)

      const report = await buildEvidenceCheck({ pdir: mutated, read: () => SPEC })
      const wrongEntry = report.objects.find(entry =>
        entry.object.kind === 'relation' && entry.object.id === wrongRelation.id)
      expect(wrongEntry?.assessments[0]).toMatchObject({
        sourceIntegrity: 'passed',
        semanticSupport: 'not_assessed',
      })

      const enforcement = enforceFigureEvidence({
        planning: 'ir',
        pdir: mutated,
        evidenceCheck: report,
      })
      expect(enforcement.status).toBe('failed')
      expect(enforcement.renderable).toEqual([])
      expect(enforcement.blocked).toHaveLength(report.objects.length)
    })
  })
})

describe('user-confirmed 证据回执', () => {
  it('跨案件或跨证据摘要复用被 ApprovalReceiptVerifier 拒绝', async () => {
    await withCase(async (caseDir) => {
      const caseA = approvalCaseId('case-a')
      const caseB = approvalCaseId('case-b')
      const evidence: EvidenceRef = {
        source: 'user-confirmed',
        quote: '壳体1与底座2固定连接。',
        documentDigest: SPEC_DIGEST,
        sourceContent: { ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' },
        confirmedBy: '审查员',
        confirmedAt: '2026-12-05T00:00:00.000Z',
        basis: '客户确认装配方式',
        confirmationReceiptRef: '',
      }
      const digest = evidenceDigest(evidence)
      const envelope = await putApprovalReceipt(caseDir, {
        version: 1,
        caseId: caseA,
        scope: 'evidence-confirmation',
        decision: 'approved',
        reviewer: '审查员',
        reviewedAt: '2026-12-05T00:00:00.000Z',
        issuer: 'dsh-host',
        evidenceDigest: digest,
      })
      const bound: EvidenceRef = { ...evidence, confirmationReceiptRef: envelope.receiptRef }
      expect(evidenceDigest(bound)).toBe(digest)

      const verifier = createApprovalReceiptVerifier({ trustedIssuers: TRUSTED_ISSUERS })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId: caseA,
        expected: { scope: 'evidence-confirmation', evidenceDigest: digest },
      })).resolves.toMatchObject({ decision: 'approved' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId: caseB,
        expected: { scope: 'evidence-confirmation', evidenceDigest: digest },
      })).rejects.toMatchObject({ code: 'case-mismatch' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId: caseA,
        expected: {
          scope: 'evidence-confirmation',
          evidenceDigest: evidenceDigest({ ...bound, quote: '电机3驱动转轴4旋转。' }),
        },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })

      const component: Component = {
        id: brandString<ComponentId>('component:1'),
        name: '壳体',
        kind: 'material',
        evidence: [bound],
      }
      const report = await buildEvidenceCheck({
        pdir: {
          document: {
            version: 1,
            caseId: caseB,
            applicationType: 'invention',
            components: [component],
            relations: [],
            sources: [{ ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' }],
          },
          figures: [],
        },
        read: () => SPEC,
        assessSemantics: async (item, itemDigest) => {
          if (item.source !== 'user-confirmed') return { semanticSupport: 'not_assessed' }
          try {
            const verified = await verifier.verify({
              caseDir,
              receiptRef: item.confirmationReceiptRef,
              caseId: caseB,
              expected: { scope: 'evidence-confirmation', evidenceDigest: itemDigest },
            })
            return { semanticSupport: 'approved', approvalReceiptRef: verified.receiptRef }
          } catch (error) {
            expect(error).toMatchObject({ code: 'case-mismatch' })
            return { semanticSupport: 'rejected' }
          }
        },
      })
      expect(report.status).toBe('failed')
      expect(report.objects[0]?.assessments[0]).toMatchObject({
        sourceIntegrity: 'passed',
        semanticSupport: 'rejected',
      })
      expect(report.findings.some(finding => finding.check === 'evidence-semantic')).toBe(true)
    })
  })
})
