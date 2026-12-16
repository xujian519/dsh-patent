import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { evidenceDigest, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  EvidenceRef,
  FigureId,
  PdirFigure,
  PdirSemantic,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { extractFigureSemantics } from '../src/figure/semantics/extract.ts'
import { buildEvidenceCheck } from '../src/figure/evidence/check.ts'

/** M2-3：逐对象证据评估进入验收检查。 */

const SPEC = `# 技术领域
本发明涉及一种传动装置。

# 发明内容
本发明提供一种壳体1，包括底座2。

# 附图说明
图1为传动装置的结构示意图。

# 具体实施方式
壳体1的顶部与底座2固定连接。
`

const SPEC_DIGEST = sha256Hex(SPEC)
const EXTRACTION = extractFigureSemantics({ specification: SPEC })

/** 只含案件级部件与关系的 PDIR。 */
function pdirOf(figures: readonly PdirFigure[] = []): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: brandString<CaseId>('case:demo'),
      applicationType: 'invention',
      components: EXTRACTION.components,
      relations: EXTRACTION.relations,
      sources: [{ ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' }],
    },
    figures,
  }
}

/** 带一个视图与一个标注的附图；两者证据都由调用方给出。 */
function figureOf(number: number, viewEvidence: EvidenceRef[], annotationEvidence: EvidenceRef[]): PdirFigure {
  const viewId = brandString<ViewId>(`view:${String(number)}`)
  return {
    id: brandString<FigureId>(`figure:${String(number)}`),
    number,
    typeId: 'dot.raw',
    views: [{ id: viewId, kind: 'primary', projection: 'first-angle', evidence: viewEvidence }],
    components: EXTRACTION.components.map(component => component.id),
    relations: EXTRACTION.relations.map(relation => relation.id),
    payload: { version: 1, dot: 'digraph { a -> b }' },
    annotations: [{
      id: brandString<AnnotationId>(`annotation:${String(number)}`),
      groupId: brandString<AnnotationGroupId>(`annotation-group:${String(number)}`),
      kind: 'caption',
      target: { kind: 'view', viewId },
      evidence: annotationEvidence,
    }],
    constraints: [],
    issues: [],
  }
}

/** 第一段说明书证据。 */
function firstEvidence(): EvidenceRef {
  const component = EXTRACTION.components[0]
  if (component === undefined) throw new Error('fixture 缺少部件')
  const evidence = component.evidence[0]
  if (evidence === undefined) throw new Error('fixture 缺少证据')
  return evidence
}

/** 始终返回说明书全文的读取器。 */
const readSpec = (): string => SPEC

/** 全部证据通过的语义评估。 */
const approveAll = async (): Promise<{ semanticSupport: 'approved' }> => ({ semanticSupport: 'approved' })

describe('逐对象证据检查', () => {
  it('来源与语义全部通过时为 passed', async () => {
    const report = await buildEvidenceCheck({ pdir: pdirOf(), read: readSpec, assessSemantics: approveAll })
    const evidenceTotal = [...EXTRACTION.components, ...EXTRACTION.relations]
      .reduce((total, object) => total + object.evidence.length, 0)
    expect(report.status).toBe('passed')
    expect(report.findings).toEqual([])
    expect(report.assessmentIssues).toEqual([])
    expect(report.objects).toHaveLength(EXTRACTION.components.length + EXTRACTION.relations.length)
    const assessments = report.objects.flatMap(entry => entry.assessments)
    expect(assessments).toHaveLength(evidenceTotal)
    for (const assessment of assessments) {
      expect(assessment.sourceIntegrity).toBe('passed')
      expect(assessment.semanticSupport).toBe('approved')
      expect(assessment.evidenceDigest).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('evidenceDigest 排除确认回执并覆盖其余字段', () => {
    const base: EvidenceRef = {
      source: 'user-confirmed',
      quote: '壳体1为金属',
      documentDigest: SPEC_DIGEST,
      sourceContent: { ref: 'confirmation:1', sha256: SPEC_DIGEST, mediaType: 'text/plain' },
      confirmedBy: '审查员',
      confirmedAt: '2026-12-05T00:00:00.000Z',
      basis: '材料说明',
      confirmationReceiptRef: `figure_review@${'a'.repeat(64)}`,
    }
    expect(evidenceDigest({ ...base, confirmationReceiptRef: `figure_review@${'b'.repeat(64)}` }))
      .toBe(evidenceDigest(base))
    expect(evidenceDigest({ ...base, quote: '壳体1为塑料' })).not.toBe(evidenceDigest(base))
  })

  it('来源完整性失败产生阻断发现', async () => {
    const report = await buildEvidenceCheck({
      pdir: pdirOf(),
      read: () => SPEC.replace('传动装置', '传动机构'),
      assessSemantics: approveAll,
    })
    expect(report.status).toBe('failed')
    expect(report.findings.length).toBeGreaterThan(0)
    for (const finding of report.findings) {
      expect(finding.check).toBe('evidence-source')
      expect(finding.severity).toBe('blocking')
    }
  })

  it('语义拒绝为 failed 并保留 receipt 引用', async () => {
    const receipt = `figure_review@${'c'.repeat(64)}`
    const report = await buildEvidenceCheck({
      pdir: pdirOf(),
      read: readSpec,
      assessSemantics: async () => ({ semanticSupport: 'rejected', approvalReceiptRef: receipt }),
    })
    expect(report.status).toBe('failed')
    expect(report.findings.some(finding => finding.check === 'evidence-semantic')).toBe(true)
    for (const entry of report.objects) {
      for (const assessment of entry.assessments) {
        expect(assessment.semanticSupport).toBe('rejected')
        expect(assessment.approvalReceiptRef).toBe(receipt)
      }
    }
  })

  it('语义待定为 not_assessed', async () => {
    const report = await buildEvidenceCheck({
      pdir: pdirOf(),
      read: readSpec,
      assessSemantics: async () => ({ semanticSupport: 'pending' }),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.findings).toEqual([])
    expect(report.assessmentIssues.every(issue => issue.code === 'semantic-not-approved')).toBe(true)
    const assessment = report.objects[0]?.assessments[0]
    expect(assessment === undefined ? undefined : 'approvalReceiptRef' in assessment).toBe(false)
  })

  it('未注入语义评估时不推断通过', async () => {
    const report = await buildEvidenceCheck({ pdir: pdirOf(), read: readSpec })
    expect(report.status).toBe('not_assessed')
    for (const entry of report.objects) {
      for (const assessment of entry.assessments) {
        expect(assessment.semanticSupport).toBe('not_assessed')
      }
    }
  })

  it('无读取器时来源完整性未评估', async () => {
    const report = await buildEvidenceCheck({ pdir: pdirOf(), assessSemantics: approveAll })
    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues.every(issue => issue.code === 'source-not-assessed')).toBe(true)
  })

  it('没有证据的对象登记 missing-evidence', async () => {
    const figure = figureOf(1, [], [])
    const document: PdirSemantic = {
      document: {
        version: 1,
        caseId: brandString<CaseId>('case:demo'),
        applicationType: 'invention',
        components: [],
        relations: [],
        sources: [],
      },
      figures: [figure],
    }
    const report = await buildEvidenceCheck({ pdir: document, read: readSpec, assessSemantics: approveAll })
    expect(report.status).toBe('not_assessed')
    expect(report.objects).toHaveLength(2)
    expect(report.assessmentIssues.map(issue => issue.code)).toEqual(['missing-evidence', 'missing-evidence'])
    expect(report.objects[0]?.assessments).toEqual([])
  })

  it('空 PDIR 为 not_applicable', async () => {
    const report = await buildEvidenceCheck({
      pdir: {
        document: {
          version: 1,
          caseId: brandString<CaseId>('case:empty'),
          applicationType: 'invention',
          components: [],
          relations: [],
          sources: [],
        },
        figures: [],
      },
      read: readSpec,
      assessSemantics: approveAll,
    })
    expect(report.status).toBe('not_applicable')
    expect(report.objects).toEqual([])
    expect(report.summary).toContain('0 个对象、0 条证据')
  })

  it('图按图号排序，视图先于标注', async () => {
    const report = await buildEvidenceCheck({
      pdir: pdirOf([
        { ...figureOf(2, [firstEvidence()], []), annotations: [] },
        figureOf(1, [firstEvidence()], [firstEvidence()]),
      ]),
      read: readSpec,
      assessSemantics: approveAll,
    })
    expect(report.status).toBe('passed')
    const tail = report.objects.slice(-3)
    expect(tail.map(entry => entry.object.kind)).toEqual(['view', 'annotation', 'view'])
    expect(tail[0]?.object.id).toBe('view:1')
    expect(tail[2]?.object.id).toBe('view:2')
  })

  it('一条通过一条拒绝时整体失败且计数完整', async () => {
    let call = 0
    const report = await buildEvidenceCheck({
      pdir: pdirOf(),
      read: readSpec,
      assessSemantics: async () => {
        call += 1
        return call === 1 ? { semanticSupport: 'approved' } : { semanticSupport: 'rejected' }
      },
    })
    expect(report.status).toBe('failed')
    expect(report.summary).toContain('1 条通过')
    expect(report.summary).toContain('条失败')
  })
})
