import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  EvidenceCheckReport,
  EvidenceObject,
  EvidenceRef,
  FigureId,
  PdirFigure,
  PdirIssue,
  PdirSemantic,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { caseSemanticDigest } from '../src/figure/pdir/index.ts'
import { buildEvidenceCheck } from '../src/figure/evidence/check.ts'
import { enforceFigureEvidence, figureInputPathway } from '../src/figure/evidence/enforce.ts'
import { extractFigureSemantics } from '../src/figure/semantics/extract.ts'

/** M2-7：旧 JSON 通路只提示，PDIR 通路逐对象阻断。 */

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
const RECEIPT = `figure_review@${'a'.repeat(64)}`
const EVIDENCE_DIGEST = 'b'.repeat(64)

/** 第一段说明书证据。 */
function firstEvidence(): EvidenceRef {
  const component = EXTRACTION.components[0]
  if (component === undefined) throw new Error('fixture 缺少部件')
  const evidence = component.evidence[0]
  if (evidence === undefined) throw new Error('fixture 缺少证据')
  return evidence
}

/** 带一个视图与一个标注的附图。 */
function figureOf(number: number): PdirFigure {
  const viewId = brandString<ViewId>(`view:${String(number)}`)
  return {
    id: brandString<FigureId>(`figure:${String(number)}`),
    number,
    typeId: 'dot.raw',
    views: [{ id: viewId, kind: 'primary', projection: 'first-angle', evidence: [firstEvidence()] }],
    components: EXTRACTION.components.map(component => component.id),
    relations: EXTRACTION.relations.map(relation => relation.id),
    payload: { version: 1, dot: 'digraph { a -> b }' },
    annotations: [{
      id: brandString<AnnotationId>(`annotation:${String(number)}`),
      groupId: brandString<AnnotationGroupId>(`annotation-group:${String(number)}`),
      kind: 'caption',
      target: { kind: 'view', viewId },
      evidence: [firstEvidence()],
    }],
    constraints: [],
    issues: [],
  }
}

/** 部件、关系都带证据的 PDIR。 */
function pdirOf(figures: readonly PdirFigure[] = [figureOf(1)]): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: brandString<CaseId>('case:enforce'),
      applicationType: 'invention',
      components: EXTRACTION.components,
      relations: EXTRACTION.relations,
      sources: [{ ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' }],
    },
    figures,
  }
}

/** 去掉全部证据，保留对象与关系。 */
function withoutEvidence(pdir: PdirSemantic): PdirSemantic {
  return {
    document: {
      ...pdir.document,
      components: pdir.document.components.map(component => ({ ...component, evidence: [] })),
      relations: pdir.document.relations.map(relation => ({ ...relation, evidence: [] })),
    },
    figures: pdir.figures.map(figure => ({
      ...figure,
      views: figure.views.map(view => ({ ...view, evidence: [] })),
      annotations: figure.annotations.map(annotation => ({ ...annotation, evidence: [] })),
    })),
  }
}

/** 只给第一个部件保留证据，其余对象留空。 */
function firstComponentOnly(pdir: PdirSemantic): PdirSemantic {
  const stripped = withoutEvidence(pdir)
  const first = pdir.document.components[0]
  if (first === undefined) throw new Error('fixture 缺少部件')
  return {
    ...stripped,
    document: {
      ...stripped.document,
      components: stripped.document.components.map((component, index) =>
        index === 0 ? { ...component, evidence: first.evidence } : component),
    },
  }
}

/** 写入与当前语义摘要一致的确认。 */
function approved(pdir: PdirSemantic): PdirSemantic {
  return {
    ...pdir,
    document: {
      ...pdir.document,
      semanticConfirmation: {
        status: 'approved',
        semanticDigest: caseSemanticDigest(pdir),
        approvalReceiptRef: RECEIPT,
      },
    },
  }
}

/** 每个对象一条指定结论的证据评估。 */
function reportOf(
  objects: readonly EvidenceObject[],
  sourceIntegrity: 'passed' | 'failed' = 'passed',
): EvidenceCheckReport {
  return {
    status: sourceIntegrity === 'passed' ? 'passed' : 'failed',
    findings: [],
    assessmentIssues: [],
    summary: 'fixture',
    objects: objects.map(object => ({
      object,
      assessments: [{ evidenceDigest: EVIDENCE_DIGEST, sourceIntegrity, semanticSupport: 'approved' }],
    })),
  }
}

/** PDIR 中各对象的稳定键，按强制结果顺序比较。 */
function keys(objects: readonly EvidenceObject[]): string[] {
  return objects.map(object => `${object.kind}:${String(object.id)}`)
}

/** 全部对象。 */
function allObjects(pdir: PdirSemantic): EvidenceObject[] {
  return [
    ...pdir.document.components.map(component => ({ kind: 'component' as const, id: component.id })),
    ...pdir.document.relations.map(relation => ({ kind: 'relation' as const, id: relation.id })),
    ...pdir.figures.flatMap(figure => [
      ...figure.views.map(view => ({ kind: 'view' as const, id: view.id })),
      ...figure.annotations.map(annotation => ({ kind: 'annotation' as const, id: annotation.id })),
    ]),
  ]
}

describe('输入通路解析', () => {
  it('ir 走 PDIR，legacy 保持旧通路', () => {
    expect(figureInputPathway('ir')).toBe('pdir')
    expect(figureInputPathway('legacy')).toBe('legacy')
  })
})

describe('旧 JSON 通路的证据强制', () => {
  it('缺证据只报 advisory，对象全部可渲染', () => {
    const pdir = withoutEvidence(pdirOf())
    const result = enforceFigureEvidence({ planning: 'legacy', pdir })
    expect(result.pathway).toBe('legacy')
    expect(result.status).toBe('passed')
    expect(result.blocked).toEqual([])
    expect(keys(result.renderable)).toEqual(keys(allObjects(pdir)))
    expect(result.findings.length).toBeGreaterThan(0)
    expect(result.findings.every(finding => finding.severity === 'advisory')).toBe(true)
  })

  it('来源失败与语义拒绝仍是 advisory，对象照常渲染', () => {
    const pdir = pdirOf()
    const result = enforceFigureEvidence({
      planning: 'legacy',
      pdir,
      evidenceCheck: reportOf(allObjects(pdir), 'failed'),
    })
    expect(result.status).toBe('passed')
    expect(result.blocked).toEqual([])
    expect(result.renderable).toHaveLength(allObjects(pdir).length)
    expect(result.findings.some(finding => finding.check === 'evidence-assessment')).toBe(true)
    expect(result.findings.every(finding => finding.severity === 'advisory')).toBe(true)
  })

  it('过期语义确认只提示，不回退成阻断', () => {
    const stale: PdirSemantic = {
      ...pdirOf(),
      document: {
        ...pdirOf().document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest: 'c'.repeat(64),
          approvalReceiptRef: RECEIPT,
        },
      },
    }
    const result = enforceFigureEvidence({ planning: 'legacy', pdir: stale })
    expect(result.status).toBe('passed')
    expect(result.findings).toContainEqual(expect.objectContaining({
      check: 'semantic-approval',
      severity: 'advisory',
    }))
    expect(result.renderable).toHaveLength(allObjects(stale).length)
  })

  it('空 PDIR 为 not_applicable', () => {
    const empty: PdirSemantic = {
      document: {
        version: 1,
        caseId: brandString<CaseId>('case:empty'),
        applicationType: 'invention',
        components: [],
        relations: [],
        sources: [],
      },
      figures: [],
    }
    const result = enforceFigureEvidence({ planning: 'legacy', pdir: empty })
    expect(result.status).toBe('not_applicable')
    expect(result.renderable).toEqual([])
  })
})

describe('PDIR 通路的证据强制', () => {
  it('语义未批整体阻断，渲染器拿不到对象', () => {
    const pdir = pdirOf()
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: reportOf(allObjects(pdir)) })
    expect(result.pathway).toBe('pdir')
    expect(result.status).toBe('failed')
    expect(result.renderable).toEqual([])
    expect(keys(result.blocked)).toEqual(keys(allObjects(pdir)))
    expect(result.findings).toContainEqual(expect.objectContaining({
      check: 'semantic-approval',
      severity: 'blocking',
    }))
  })

  it('过期语义确认阻断', () => {
    const base = approved(pdirOf())
    const stale: PdirSemantic = {
      ...base,
      document: {
        ...base.document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest: 'd'.repeat(64),
          approvalReceiptRef: RECEIPT,
        },
      },
    }
    const result = enforceFigureEvidence({ planning: 'ir', pdir: stale, evidenceCheck: reportOf(allObjects(stale)) })
    expect(result.status).toBe('failed')
    expect(result.renderable).toEqual([])
    expect(result.findings.some(finding => finding.message.includes('过期'))).toBe(true)
  })

  it('语义已批、证据与来源全部通过时全部可渲染', () => {
    const pdir = approved(pdirOf())
    const report = reportOf(allObjects(pdir))
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: report })
    expect(result.status).toBe('passed')
    expect(result.blocked).toEqual([])
    expect(keys(result.renderable)).toEqual(keys(allObjects(pdir)))
  })

  it('缺证据的对象被阻断，其余对象仍可渲染', () => {
    const pdir = approved(firstComponentOnly(pdirOf()))
    const objects = allObjects(pdir)
    const first = objects[0]
    if (first === undefined) throw new Error('fixture 缺少对象')
    const report = reportOf([first])
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: report })
    expect(result.status).toBe('failed')
    expect(result.blocked).toHaveLength(objects.length - 1)
    expect(result.renderable).toHaveLength(1)
    expect(result.findings.filter(finding => finding.check === 'evidence-missing')).toHaveLength(objects.length - 1)
  })

  it('来源失败的单个对象被阻断，同图其他对象不受影响', () => {
    const pdir = approved(pdirOf())
    const objects = allObjects(pdir)
    const component = objects[0]
    if (component?.kind !== 'component') throw new Error('fixture 缺少首个部件')
    const report: EvidenceCheckReport = {
      ...reportOf(objects),
      status: 'failed',
      objects: reportOf(objects).objects.map(entry =>
        entry.object.kind === 'component' && entry.object.id === component.id
          ? { ...entry, assessments: entry.assessments.map(assessment => ({ ...assessment, sourceIntegrity: 'failed' as const })) }
          : entry),
    }
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: report })
    expect(result.status).toBe('failed')
    expect(keys(result.blocked)).toEqual([`component:${String(component.id)}`])
    expect(result.renderable).toHaveLength(objects.length - 1)
  })

  it('缺逐对象证据检查时整体阻断', () => {
    const pdir = approved(pdirOf())
    const result = enforceFigureEvidence({ planning: 'ir', pdir })
    expect(result.status).toBe('failed')
    expect(result.renderable).toEqual([])
    expect(result.findings).toContainEqual(expect.objectContaining({
      check: 'evidence-check-missing',
      severity: 'blocking',
    }))
  })

  it('证据检查漏掉的对象被阻断', () => {
    const pdir = approved(pdirOf())
    const objects = allObjects(pdir)
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: reportOf(objects.slice(1)) })
    expect(result.status).toBe('failed')
    expect(keys(result.blocked)).toEqual(keys(objects.slice(0, 1)))
    expect(result.findings).toContainEqual(expect.objectContaining({
      check: 'evidence-assessment-missing',
      severity: 'blocking',
    }))
  })

  it('阻断事项按部件定位，其余对象仍可渲染', () => {
    const pdir = approved(pdirOf())
    const objects = allObjects(pdir)
    const component = objects[0]
    if (component?.kind !== 'component') throw new Error('fixture 缺少首个部件')
    const issue: PdirIssue = {
      code: 'unsupported',
      severity: 'blocking',
      message: '部件没有可重读依据',
      componentId: component.id,
    }
    const result = enforceFigureEvidence({
      planning: 'ir',
      pdir,
      evidenceCheck: reportOf(objects),
      issues: [issue],
    })
    expect(result.status).toBe('failed')
    expect(keys(result.blocked)).toEqual([`component:${String(component.id)}`])
    expect(result.renderable).toHaveLength(objects.length - 1)
  })

  it('阻断事项按关系定位', () => {
    const pdir = approved(pdirOf())
    const relation = EXTRACTION.relations[0]
    if (relation === undefined) throw new Error('fixture 缺少关系')
    const result = enforceFigureEvidence({
      planning: 'ir',
      pdir,
      evidenceCheck: reportOf(allObjects(pdir)),
      issues: [{ code: 'unsupported', severity: 'blocking', message: '关系没有依据', relationId: relation.id }],
    })
    expect(result.status).toBe('failed')
    expect(keys(result.blocked)).toEqual([`relation:${String(relation.id)}`])
  })

  it('阻断事项按图定位时只阻断该图的视图与标注', () => {
    const pdir = approved(pdirOf([figureOf(1), figureOf(2)]))
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('fixture 缺少附图')
    const result = enforceFigureEvidence({
      planning: 'ir',
      pdir,
      evidenceCheck: reportOf(allObjects(pdir)),
      issues: [{ code: 'unsupported', severity: 'blocking', message: '图内容不一致', figureId: figure.id }],
    })
    expect(result.status).toBe('failed')
    expect(keys(result.blocked)).toEqual(keys(allObjects(pdir).slice(-4, -2)))
  })

  it('无定位的阻断事项阻断全部对象', () => {    const pdir = approved(pdirOf())
    const result = enforceFigureEvidence({
      planning: 'ir',
      pdir,
      evidenceCheck: reportOf(allObjects(pdir)),
      issues: [{ code: 'invalid-input', severity: 'blocking', message: 'PDIR 不一致' }],
    })
    expect(result.renderable).toEqual([])
  })

  it('同一阻断事项在旧通路只提示', () => {
    const pdir = pdirOf()
    const result = enforceFigureEvidence({
      planning: 'legacy',
      pdir,
      issues: [{ code: 'unsupported', severity: 'blocking', message: '部件没有可重读依据' }],
    })
    expect(result.status).toBe('passed')
    expect(result.blocked).toEqual([])
    expect(result.findings).toContainEqual(expect.objectContaining({
      check: 'pdir-issue',
      severity: 'advisory',
    }))
  })

  it('真实证据检查与确认同时通过时可渲染', async () => {
    const pdir = approved(pdirOf())
    const report = await buildEvidenceCheck({
      pdir,
      read: () => SPEC,
      assessSemantics: async () => ({ semanticSupport: 'approved' }),
    })
    expect(report.status).toBe('passed')
    const result = enforceFigureEvidence({ planning: 'ir', pdir, evidenceCheck: report })
    expect(result.status).toBe('passed')
    expect(result.renderable).toHaveLength(allObjects(pdir).length)
  })
})
