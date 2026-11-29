import { describe, expect, it } from 'vitest'
import { Config } from '@deepseek-ai/dsh-patent-tools'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS, DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from '@deepseek-ai/dsh-patent-tools/figure'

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
})
