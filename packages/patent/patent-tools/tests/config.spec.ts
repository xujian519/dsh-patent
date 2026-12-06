import { describe, expect, it } from 'vitest'
import { Config } from '@deepseek-ai/dsh-patent-tools'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS, DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from '@deepseek-ai/dsh-patent-tools/figure'

describe('Config 检索覆盖度', () => {
  it('缺省关闭：单轮、不判定覆盖度、不覆盖单轮条数', () => {
    const config = Config({})
    expect(config.maxSearchRounds).toBe(1)
    expect(config.coverageThreshold).toBe(0)
    expect(config.maxResultsPerRound).toBeUndefined()
  })

  it('接受部署给出的轮次、门槛与单轮条数', () => {
    const config = Config({ maxSearchRounds: 3, coverageThreshold: 2, maxResultsPerRound: 8 })
    expect(config.maxSearchRounds).toBe(3)
    expect(config.coverageThreshold).toBe(2)
    expect(config.maxResultsPerRound).toBe(8)
  })

  it('拒绝越界的轮次、门槛与条数', () => {
    expect(() => Config({ maxSearchRounds: 0 })).toThrow()
    expect(() => Config({ maxSearchRounds: 11 })).toThrow()
    expect(() => Config({ coverageThreshold: -1 })).toThrow()
    expect(() => Config({ coverageThreshold: 5 })).toThrow()
    expect(() => Config({ maxResultsPerRound: 0 })).toThrow()
    expect(() => Config({ maxResultsPerRound: 51 })).toThrow()
  })
})

describe('Config 渲染预算', () => {
  it('缺省取渲染器导出的默认超时', () => {
    const config = Config({})
    expect(config.graphvizRenderTimeoutMs).toBe(DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS)
    expect(config.freecadRenderTimeoutMs).toBe(DEFAULT_FREECAD_RENDER_TIMEOUT_MS)
  })

  it('接受 cordis.yml 给出的显式超时', () => {
    const config = Config({ graphvizRenderTimeoutMs: 5_000, freecadRenderTimeoutMs: 300_000 })
    expect(config.graphvizRenderTimeoutMs).toBe(5_000)
    expect(config.freecadRenderTimeoutMs).toBe(300_000)
  })

  it('拒绝非正超时', () => {
    expect(() => Config({ graphvizRenderTimeoutMs: 0 })).toThrow()
    expect(() => Config({ freecadRenderTimeoutMs: -1 })).toThrow()
  })

  it('默认按 CNIPA 落版，并接受 none 退出', () => {
    expect(Config({}).figureTargetOffice).toBe('cnipa')
    expect(Config({ figureTargetOffice: 'none' }).figureTargetOffice).toBe('none')
    expect(Config({ figureTargetOffice: 'pct' }).figureTargetOffice).toBe('pct')
    expect(() => Config({ figureTargetOffice: 'epo' } as never)).toThrow()
  })

  it('缩印线宽下限缺省不设，显式值必须为正', () => {
    expect(Config({}).figureMinStrokeWidthMm).toBeUndefined()
    expect(Config({ figureMinStrokeWidthMm: 0.2 }).figureMinStrokeWidthMm).toBe(0.2)
    expect(() => Config({ figureMinStrokeWidthMm: 0 })).toThrow()
    expect(() => Config({ figureMinStrokeWidthMm: -0.1 })).toThrow()
  })

  it('字体文件列表缺省为空，显式值按原样保存', () => {
    expect(Config({}).figureFontFiles).toEqual([])
    expect(Config({ figureFontFiles: ['/fonts/a.ttf'] }).figureFontFiles).toEqual(['/fonts/a.ttf'])
  })
})

describe('Config 附图规划通路', () => {
  it('缺省 legacy，显式 ir 可切换', () => {
    expect(Config({}).figurePlanning).toBe('legacy')
    expect(Config({ figurePlanning: 'ir' }).figurePlanning).toBe('ir')
    expect(Config({ figurePlanning: 'legacy' }).figurePlanning).toBe('legacy')
  })

  it('拒绝未知通路', () => {
    expect(() => Config({ figurePlanning: 'pdir' } as never)).toThrow()
  })
})

describe('Config 引线标号净距', () => {
  it('缺省不设置：放置与复核都不判定', () => {
    const config = Config({})
    expect(config.figureLeaderLabelGapMm).toBeUndefined()
    expect(config.figureLeaderLabelGapToleranceMm).toBeUndefined()
  })

  it('接受显式净距与容差，0 是合法的精确值', () => {
    const config = Config({ figureLeaderLabelGapMm: 1, figureLeaderLabelGapToleranceMm: 0.1 })
    expect(config.figureLeaderLabelGapMm).toBe(1)
    expect(config.figureLeaderLabelGapToleranceMm).toBe(0.1)
    expect(Config({ figureLeaderLabelGapMm: 0 }).figureLeaderLabelGapMm).toBe(0)
    expect(Config({ figureLeaderLabelGapToleranceMm: 0 }).figureLeaderLabelGapToleranceMm).toBe(0)
  })

  it('拒绝负的净距与容差', () => {
    expect(() => Config({ figureLeaderLabelGapMm: -0.1 })).toThrow()
    expect(() => Config({ figureLeaderLabelGapToleranceMm: -0.1 })).toThrow()
  })
})
