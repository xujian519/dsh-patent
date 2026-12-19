import { describe, expect, it } from 'vitest'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { EvidenceRef, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { extractFigureSemantics } from '../src/figure/semantics/extract.ts'
import { resolveSpecificationParagraph, verifyEvidenceSource } from '../src/figure/evidence/source-integrity.ts'

/** M2-2：逐条证据的来源完整性复核。 */

const SPEC = `# 技术领域
本发明涉及一种传动装置。

# 发明内容
本发明提供一种壳体1，包括底座2。

# 附图说明
图1为传动装置的结构示意图。

# 具体实施方式
如图1所示，壳体1的顶部与底座2固定连接。

所述壳体1内设有电机3，电机3驱动所述转轴4旋转。
`

const SPEC_DIGEST = sha256Hex(SPEC)
const SPEC_CONTENT: SourceContentRef = { ref: 'case:specification', sha256: SPEC_DIGEST, mediaType: 'text/plain' }

/** 可覆盖的说明书证据字段。 */
type TextEvidencePatch = {
  readonly quote?: string
  readonly documentDigest?: string
  readonly paragraph?: string
  readonly sourceContent?: SourceContentRef
}

/** 说明书证据；`patch` 覆盖任一字段。 */
function textEvidence(patch: TextEvidencePatch = {}): EvidenceRef {
  return {
    source: 'specification',
    quote: '壳体1的顶部与底座2固定连接。',
    documentDigest: SPEC_DIGEST,
    paragraph: '具体实施方式#1',
    sourceContent: SPEC_CONTENT,
    ...patch,
  }
}

/** 以给定内容为来源的说明书证据。 */
function evidenceIn(content: string, patch: TextEvidencePatch = {}): EvidenceRef {
  return textEvidence({
    documentDigest: sha256Hex(content),
    sourceContent: { ref: 'case:specification', sha256: sha256Hex(content), mediaType: 'text/plain' },
    ...patch,
  })
}

/** 始终返回同一段内容的读取器。 */
function readerOf(content: string): (source: SourceContentRef) => string {
  return () => content
}

/** 结论中的诊断代码。 */
function codesOf(report: ReturnType<typeof verifyEvidenceSource>): string[] {
  return report.findings.map(finding => finding.code)
}

describe('来源完整性', () => {
  it('抽取出的说明书证据全部通过复核', () => {
    const extraction = extractFigureSemantics({ specification: SPEC })
    expect(extraction.components.length).toBeGreaterThan(0)
    for (const component of extraction.components) {
      for (const evidence of component.evidence) {
        const report = verifyEvidenceSource(evidence, readerOf(SPEC))
        expect(report.sourceIntegrity).toBe('passed')
        expect(report.contentDigest).toBe(SPEC_DIGEST)
      }
    }
  })

  it('重读内容与两项声明摘要都不符时分别报出', () => {
    const changed = SPEC.replace('传动装置', '传动机构')
    const report = verifyEvidenceSource(textEvidence(), readerOf(changed))
    expect(report.sourceIntegrity).toBe('failed')
    expect(codesOf(report)).toEqual(['content-digest-mismatch', 'document-digest-mismatch'])
    expect(report.contentDigest).toBe(sha256Hex(changed))
  })

  it('只有 sourceContent.sha256 不符时失败', () => {
    const report = verifyEvidenceSource(
      textEvidence({ sourceContent: { ...SPEC_CONTENT, sha256: '0'.repeat(64) } }),
      readerOf(SPEC),
    )
    expect(codesOf(report)).toEqual(['content-digest-mismatch'])
  })

  it('只有 documentDigest 不符时失败', () => {
    const report = verifyEvidenceSource(textEvidence({ documentDigest: '1'.repeat(64) }), readerOf(SPEC))
    expect(codesOf(report)).toEqual(['document-digest-mismatch'])
  })

  it('原文片段不在内容中时失败', () => {
    const report = verifyEvidenceSource(textEvidence({ quote: '壳体1的顶部与底座9固定连接。' }), readerOf(SPEC))
    expect(codesOf(report)).toEqual(['quote-missing'])
  })

  it('空片段不参与逐字核对并失败', () => {
    const report = verifyEvidenceSource(textEvidence({ quote: '   ' }), readerOf(SPEC))
    expect(codesOf(report)).toEqual(['quote-missing'])
  })

  it('片段在内容中但不在所声明段落时失败', () => {
    const report = verifyEvidenceSource(textEvidence({ paragraph: '技术领域#1' }), readerOf(SPEC))
    expect(codesOf(report)).toEqual(['quote-outside-paragraph'])
  })

  it.each([
    ['不存在的标题', '背景技术#1'],
    ['越界的节内序号', '具体实施方式#9'],
    ['空序号', '具体实施方式#0'],
    ['缺少分隔符', '具体实施方式'],
  ])('%s 无法定位', (_label, paragraph) => {
    const report = verifyEvidenceSource(textEvidence({ paragraph }), readerOf(SPEC))
    expect(codesOf(report)).toEqual(['paragraph-unresolved'])
  })

  it('括号编号段落可定位', () => {
    const content = '[0011] 本发明涉及一种传动装置。\n[0012] 壳体1的顶部与底座2固定连接。\n'
    const report = verifyEvidenceSource(evidenceIn(content, { paragraph: '[0012]' }), readerOf(content))
    expect(report.sourceIntegrity).toBe('passed')
  })

  it('括号编号段落止于下一条编号', () => {
    const content = '[0011] 本发明涉及一种传动装置。\n[0012] 壳体1的顶部与底座2固定连接。\n[0013] 电机3驱动转轴4。\n'
    const report = verifyEvidenceSource(evidenceIn(content, { paragraph: '[0011]' }), readerOf(content))
    expect(codesOf(report)).toEqual(['quote-outside-paragraph'])
  })

  it('括号编号不存在或段落为空时无法定位', () => {
    const absent = verifyEvidenceSource(evidenceIn(SPEC, { paragraph: '[0099]' }), readerOf(SPEC))
    expect(codesOf(absent)).toEqual(['paragraph-unresolved'])
    const emptyContent = '壳体1的顶部与底座2固定连接。\n[0012]\n'
    const empty = verifyEvidenceSource(evidenceIn(emptyContent, { paragraph: '[0012]' }), readerOf(emptyContent))
    expect(codesOf(empty)).toEqual(['paragraph-unresolved'])
  })

  it('标题下多余空行不改变块序号', () => {
    const content = '# 具体实施方式\n\n壳体1的顶部与底座2固定连接。\n\n\n'
    const report = verifyEvidenceSource(evidenceIn(content, { paragraph: '具体实施方式#1' }), readerOf(content))
    expect(report.sourceIntegrity).toBe('passed')
    const beyond = verifyEvidenceSource(evidenceIn(content, { paragraph: '具体实施方式#2' }), readerOf(content))
    expect(codesOf(beyond)).toEqual(['paragraph-unresolved'])
  })

  it('没有读取器时只记录未评估', () => {
    const report = verifyEvidenceSource(textEvidence())
    expect(report.sourceIntegrity).toBe('not_assessed')
    expect(codesOf(report)).toEqual(['reader-absent'])
    expect(report.contentDigest).toBeUndefined()
  })

  it('读取器找不到声明内容时失败', () => {
    const report = verifyEvidenceSource(textEvidence(), () => undefined)
    expect(report.sourceIntegrity).toBe('failed')
    expect(codesOf(report)).toEqual(['content-unreadable'])
  })

  it('参考图的 locator 必须在内容中逐字出现', () => {
    const content = '<svg><g id="housing-1"><title>壳体1</title></g></svg>'
    const evidence: EvidenceRef = {
      source: 'drawing',
      quote: '壳体1',
      locator: 'housing-1',
      documentDigest: sha256Hex(content),
      sourceContent: { ref: 'drawing:figure-1', sha256: sha256Hex(content), mediaType: 'image/svg+xml' },
    }
    expect(verifyEvidenceSource(evidence, readerOf(content)).sourceIntegrity).toBe('passed')
    expect(codesOf(verifyEvidenceSource({ ...evidence, locator: 'housing-2' }, readerOf(content))))
      .toEqual(['locator-unresolved'])
    expect(codesOf(verifyEvidenceSource({ ...evidence, locator: '' }, readerOf(content))))
      .toEqual(['locator-unresolved'])
  })

  it('exposes specification paragraph resolution for callers', () => {
    expect(resolveSpecificationParagraph(SPEC, '具体实施方式#1')).toContain('壳体1的顶部与底座2固定连接。')
    expect(resolveSpecificationParagraph(SPEC, 'missing#1')).toBeUndefined()
  })

  it('用户确认依据只核对内容与片段', () => {
    const content = '用户确认壳体1为金属。'
    const evidence: EvidenceRef = {
      source: 'user-confirmed',
      quote: '壳体1为金属',
      documentDigest: sha256Hex(content),
      sourceContent: { ref: 'confirmation:1', sha256: sha256Hex(content), mediaType: 'text/plain' },
      confirmedBy: '审查员',
      confirmedAt: '2026-12-05T00:00:00.000Z',
      basis: '材料说明',
      confirmationReceiptRef: 'figure_review@' + 'a'.repeat(64),
    }
    expect(verifyEvidenceSource(evidence, readerOf(content)).sourceIntegrity).toBe('passed')
  })
})
