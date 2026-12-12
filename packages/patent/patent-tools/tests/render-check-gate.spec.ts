import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { gateRenderedSvg, paperLabelGapMeasurements, recordCheckedSvg } from '../src/figure/render-check-gate.ts'
import type { CheckedSvgRecord } from '../src/figure/render-check-gate.ts'

/**
 * 生成时复核门禁的边界：净距 0 只关净距、不关穿字；strict 只在有阻断级发现时失败；
 * 读不回的路径只记警告。
 */

const HEAD = '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40"><g fill="none" stroke="#000000">'
const TAIL = '</g></svg>'

/** 跨组线穿过文字：阻断级发现。 */
const CROSSED = `${HEAD}<line x1="60" y1="5" x2="60" y2="35" stroke-width="0.25"/><text x="60" y="22" text-anchor="middle">条件</text>${TAIL}`
/** 线离文字框上边约 1 毫米：净距不足，但不穿字。 */
const NEAR_MISS = `${HEAD}<line x1="40" y1="9" x2="80" y2="9" stroke-width="0.25"/><text x="60" y="22" text-anchor="middle">条件</text>${TAIL}`
/** 干净图：一条线与一个相距很远的文字。 */
const CLEAN = `${HEAD}<line x1="10" y1="35" x2="40" y2="35" stroke-width="0.25"/><text x="90" y="12" text-anchor="middle">条件</text>${TAIL}`
/** 含样式表：CSS 类规则决定的图面事实未量测。 */
const UNMEASURED = '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40"><style>.label { stroke: #000000; }</style><g fill="none" stroke="#000000"><line x1="10" y1="35" x2="40" y2="35" stroke-width="0.25"/><text x="90" y="12" text-anchor="middle">条件</text></g></svg>'
/** 两条交叉的引线：阻断级发现。 */
const CROSSED_LEADERS = `${HEAD}<line x1="20" y1="10" x2="40" y2="30" stroke-width="0.25" data-dsh-role="leader"/><line x1="20" y1="30" x2="40" y2="10" stroke-width="0.25" data-dsh-role="leader"/>${TAIL}`
/** 引线非部件端到标号文字框边 1 毫米：纸面值换算的干净夹具。 */
const LEADER_GAP_1MM = '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80"><g fill="none" stroke="#000000"><line x1="50" y1="40" x2="50" y2="60" stroke-width="0.25" data-dsh-role="leader" data-annotation-id="g1"/></g><text data-annotation-id="g1" x="50" y="64" font-size="4">1</text></svg>'

async function withSvg(content: string, run: (path: string, warnings: string[]) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gate-'))
  const path = join(dir, 'fig1.svg')
  writeFileSync(path, content)
  try {
    await run(path, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('gateRenderedSvg', () => {
  it('净距为 0 时只判穿字，不报贴靠', () => withSvg(NEAR_MISS, async (path, warnings) => {
    await gateRenderedSvg({ path, warnings, clearanceMm: 0, failOnFindings: false, tool: 'generate_patent_figure' })
    expect(warnings).toEqual([])

    await gateRenderedSvg({ path, warnings, clearanceMm: 1.5, failOnFindings: false, tool: 'generate_patent_figure' })
    expect(warnings.some(warning => warning.includes('不足 1.5 毫米净距'))).toBe(true)
  }))

  it('完成复核时返回报告与落版 SVG 哈希', () => withSvg(CLEAN, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path, warnings, clearanceMm: 1.5, failOnFindings: false, tool: 'generate_patent_figure',
    })
    expect(checked.report?.findings).toEqual([])
    expect(checked.status).toBe('passed')
    expect(checked.checkedSvgSha256).toBe(sha256Hex(CLEAN))
    const again = await gateRenderedSvg({
      path, warnings, clearanceMm: 1.5, failOnFindings: false, tool: 'generate_patent_figure',
    })
    expect(again.checkedSvgSha256).toBe(checked.checkedSvgSha256)
  }))

  it('strict 且无阻断级发现时不失败', () => withSvg(CLEAN, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    })
    expect(checked.checkedSvgSha256).toBe(sha256Hex(CLEAN))
  }))

  it('not-measured 在 strict 下按未评估拒绝，非 strict 不冒充已复核哈希', () => withSvg(UNMEASURED, async (path, warnings) => {
    // 无法量测不等于通过：strict 下存在未量测结构就拒绝交付。
    await expect(gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
    const lenient = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 1.5,
      failOnFindings: false,
      tool: 'generate_patent_figure',
    })
    expect(lenient.status).toBe('not_assessed')
    expect(lenient.report?.findings.some(finding => finding.check === 'not-measured')).toBe(true)
    expect(lenient.checkedSvgSha256).toBeUndefined()
  }))

  it('strict 命中时抛错，label 与路径都写进错误', () => withSvg(CROSSED, async (path, warnings) => {
    const failure = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_structure_figure',
      label: '图2 ',
    }).catch((caught: unknown) => caught)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('渲染复核未通过')
    expect((failure as Error).message).toContain('图2 ')
    expect((failure as Error).message).toContain(path)
  }))

  it('strict 下引线交叉阻断生成', () => withSvg(CROSSED_LEADERS, async (path, warnings) => {
    await expect(gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 0,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    })).rejects.toThrow(/引线交叉/)
  }))

  it('非 strict 时引线交叉只进警告，四态结论仍为失败', () => withSvg(CROSSED_LEADERS, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path, warnings, clearanceMm: 0, failOnFindings: false, tool: 'generate_patent_figure',
    })
    expect(checked.status).toBe('failed')
    expect(warnings.some(warning => warning.includes('引线交叉'))).toBe(true)
  }))

  it('读不到的路径只记警告，不把已完成的生成判成失败', async () => {
    const warnings: string[] = []
    const checked = await gateRenderedSvg({
      path: join(tmpdir(), 'dsh-gate-does-not-exist', 'fig1.svg'),
      warnings,
      clearanceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    })
    expect(checked).toEqual({ report: undefined, status: undefined, checkedSvgSha256: undefined })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('渲染复核被跳过')
  })

  it('安全检查拒绝时只记警告，不返回未复核的哈希', () => withSvg(
    `${HEAD}<!ENTITY example "value">${TAIL}`,
    async (path, warnings) => {
      const checked = await gateRenderedSvg({
        path, warnings, clearanceMm: 1.5, failOnFindings: true, tool: 'generate_patent_figure',
      })
      expect(checked).toEqual({ report: undefined, status: undefined, checkedSvgSha256: undefined })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('不安全结构')
    },
  ))
})

describe('recordCheckedSvg', () => {
  it('完成复核时追加路径与哈希', () => {
    const sink: { checkedSvgs?: CheckedSvgRecord[] } = {}
    recordCheckedSvg(sink, '/tmp/a.svg', {
      report: undefined, status: undefined, checkedSvgSha256: 'a'.repeat(64),
    })
    recordCheckedSvg(sink, '/tmp/b.svg', {
      report: undefined, status: undefined, checkedSvgSha256: 'b'.repeat(64),
    })
    expect(sink.checkedSvgs).toEqual([
      { path: '/tmp/a.svg', checkedSvgSha256: 'a'.repeat(64) },
      { path: '/tmp/b.svg', checkedSvgSha256: 'b'.repeat(64) },
    ])
  })

  it('未完成复核时不写记录', () => {
    const sink: { checkedSvgs?: CheckedSvgRecord[] } = {}
    recordCheckedSvg(sink, '/tmp/a.svg', { report: undefined, status: undefined, checkedSvgSha256: undefined })
    expect(sink.checkedSvgs).toBeUndefined()
  })
})

describe('gateRenderedSvg 版面利用率', () => {
  it('提示级发现不阻断 strict，只进警告', () => withSvg(CLEAN, async (path, warnings) => {
    // 干净图但内容只占画布约三分之一：strict 门禁仍须放行——撑不满纸面不是画错。
    const checked = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_structure_figure',
      minSheetFillRatio: 0.9,
    })
    expect(checked.checkedSvgSha256).toBe(sha256Hex(CLEAN))
    expect(warnings.some(warning => warning.includes('撑不满纸面'))).toBe(true)
  }))

  it('不给下限时完全不判', () => withSvg(CLEAN, async (path, warnings) => {
    await gateRenderedSvg({
      path, warnings, clearanceMm: 1.5, failOnFindings: true, tool: 'generate_structure_figure',
    })
    expect(warnings).toEqual([])
  }))
})

describe('gateRenderedSvg 标号净距判定', () => {
  it('配置净距后按容差判定，strict 命中即失败并写明偏离', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    const failure = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 0,
      labelGapMm: 2,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    }).catch((caught: unknown) => caught)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('渲染复核未通过')
    expect((failure as Error).message).toContain('标号「1」的引线非部件端距文字框边 1 毫米')
    expect((failure as Error).message).toContain('超出源图净距 2 ± 0.2 毫米')
    expect(warnings.some(warning => warning.includes('超出源图净距 2 ± 0.2 毫米'))).toBe(true)
  }))

  it('配置净距落在容差内时不报，容差按配置放宽', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    const exact = await gateRenderedSvg({
      path, warnings, clearanceMm: 0, labelGapMm: 1, failOnFindings: true, tool: 'generate_patent_figure',
    })
    expect(exact.report?.findings.filter(finding => finding.check === 'label-gap')).toEqual([])

    const relaxed = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 0,
      labelGapMm: 2,
      labelGapToleranceMm: 1.5,
      failOnFindings: true,
      tool: 'generate_patent_figure',
    })
    expect(relaxed.report?.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    // 该夹具的竖直引线另有「与轴线夹角过小」的提示级发现；净距项本身不报。
    expect(warnings.some(warning => warning.includes('超出源图净距'))).toBe(false)
  }))

  it('未配置净距时只量测不判定，strict 也不失败', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path, warnings, clearanceMm: 0, labelGapToleranceMm: 0.01, failOnFindings: true, tool: 'generate_patent_figure',
    })
    expect(checked.report?.labelGaps).toEqual([{ text: '1', gapMm: 1, annotationId: 'g1' }])
    expect(checked.report?.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(warnings.some(warning => warning.includes('超出源图净距'))).toBe(false)
  }))
})

describe('gateRenderedSvg 纸面净距报告', () => {
  it('给出 pageScale 时按源图量测换算纸面值，只报告不阻断', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path,
      warnings,
      clearanceMm: 0,
      failOnFindings: true,
      tool: 'generate_patent_figure',
      pageScale: 1.5,
    })
    expect(warnings.some(warning => warning.includes('标号净距'))).toBe(false)
    expect(checked.paperLabelGaps).toEqual([
      { text: '1', sourceMm: 1, pageScale: 1.5, paperMm: 1.5 },
    ])
  }))

  it('未给 pageScale 时不报告纸面值', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    const checked = await gateRenderedSvg({
      path, warnings, clearanceMm: 0, failOnFindings: false, tool: 'generate_patent_figure',
    })
    expect(checked.report?.labelGaps).toEqual([{ text: '1', gapMm: 1, annotationId: 'g1' }])
    expect(checked.paperLabelGaps).toBeUndefined()
  }))

  it('pageScale 非正或非有限时退化为不报告', () => withSvg(LEADER_GAP_1MM, async (path, warnings) => {
    for (const pageScale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const checked = await gateRenderedSvg({
        path, warnings, clearanceMm: 0, failOnFindings: false, tool: 'generate_patent_figure', pageScale,
      })
      expect(checked.paperLabelGaps).toBeUndefined()
    }
  }))
})

describe('paperLabelGapMeasurements', () => {
  it('逐条把源图净距乘上落版比例，保持输入顺序', () => {
    expect(paperLabelGapMeasurements([
      { text: '1', gapMm: 1, annotationId: 'g1' },
      { text: '10', gapMm: 0.75, annotationId: 'g10' },
    ], 2)).toEqual([
      { text: '1', sourceMm: 1, pageScale: 2, paperMm: 2 },
      { text: '10', sourceMm: 0.75, pageScale: 2, paperMm: 1.5 },
    ])
    expect(paperLabelGapMeasurements([], 3)).toEqual([])
  })
})
