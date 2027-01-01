import { describe, expect, it } from 'vitest'
import { Config } from '@deepseek-ai/dsh-patent-tools'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS, DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { figureCapabilityProviderOptions } from '../src/managed-filing-host.ts'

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

describe('Config 结构线稿自动中心线', () => {
  it('默认开启，显式 false 可全局关闭', () => {
    expect(Config({}).structureFigureAutoCenterlines).toBe(true)
    expect(Config({ structureFigureAutoCenterlines: false }).structureFigureAutoCenterlines).toBe(false)
    expect(Config({ structureFigureAutoCenterlines: true }).structureFigureAutoCenterlines).toBe(true)
  })
})

describe('Config CAD 来源门禁', () => {
  it('默认 off，并接受 warning/error', () => {
    expect(Config({}).cadSourceGate).toBe('off')
    expect(Config({ cadSourceGate: 'warning' }).cadSourceGate).toBe('warning')
    expect(Config({ cadSourceGate: 'error' }).cadSourceGate).toBe('error')
  })

  it('拒绝未知档位', () => {
    expect(() => Config({ cadSourceGate: 'block' } as never)).toThrow()
  })
})

describe('Config CAD 几何准入', () => {
  it('提供完整缺省值，并允许逐项覆盖阈值', () => {
    expect(Config({}).cadAdmission).toEqual({
      rulesVersion: 1,
      gate: 'off',
      requireValidShape: true,
      requireClosedShell: true,
      requireManifold: true,
      requireInterferenceCheck: true,
      maxInterferenceMm3: 0,
      requireWallThicknessCheck: true,
      minWallThicknessMm: 1,
    })
    const configured = Config({
      cadAdmission: {
        gate: 'error',
        maxInterferenceMm3: 2.5,
        minWallThicknessMm: 0.8,
        requireManifold: false,
      },
    })
    expect(configured.cadAdmission).toMatchObject({
      gate: 'error',
      maxInterferenceMm3: 2.5,
      minWallThicknessMm: 0.8,
      requireManifold: false,
      rulesVersion: 1,
    })
  })

  it('拒绝未知档位、规则版本和负阈值', () => {
    expect(() => Config({ cadAdmission: { gate: 'block' } } as never)).toThrow()
    expect(() => Config({ cadAdmission: { rulesVersion: 2 } } as never)).toThrow()
    expect(() => Config({ cadAdmission: { maxInterferenceMm3: -1 } })).toThrow()
    expect(() => Config({ cadAdmission: { minWallThicknessMm: -1 } })).toThrow()
  })
})

describe('Config CAD 豁免独立授权', () => {
  it('keeps waiver signing unset by default and accepts a dedicated issuer/key pair', () => {
    expect(Config({}).figureWaiverApprovalIssuer).toBeUndefined()
    expect(Config({}).figureWaiverApprovalKey).toBeUndefined()
    const configured = Config({
      figureApprovalIssuer: 'figure-authority',
      figureApprovalKey: 'figure-key',
      figureWaiverApprovalIssuer: 'waiver-authority',
      figureWaiverApprovalKey: 'waiver-key',
    })
    expect(configured.figureWaiverApprovalIssuer).toBe('waiver-authority')
    expect(configured.figureWaiverApprovalKey).toBe('waiver-key')
  })

  it('rejects blank, single-sided, and invalid waiver approval configs (F-PAT-165)', () => {
    for (const config of [
      { figureApprovalIssuer: ' ', figureApprovalKey: 'figure-key' },
      { figureApprovalIssuer: '\t', figureApprovalKey: 'figure-key' },
      { figureApprovalIssuer: 'figure-authority', figureApprovalKey: ' ' },
      { figureApprovalIssuer: 'figure-authority', figureApprovalKey: '\n' },
      { figureApprovalIssuer: 'figure-authority' },
      { figureApprovalKey: 'figure-key' },
    ]) {
      expect(
        () => figureCapabilityProviderOptions(Config(config)),
        JSON.stringify(config),
      ).toThrow(/Config\.figureApprovalIssuer|Config\.figureApprovalKey/)
    }
    for (const config of [
      {
        figureApprovalIssuer: 'figure-authority',
        figureApprovalKey: 'figure-key',
        figureWaiverApprovalIssuer: ' ',
        figureWaiverApprovalKey: 'waiver-key',
      },
      {
        figureApprovalIssuer: 'figure-authority',
        figureApprovalKey: 'figure-key',
        figureWaiverApprovalIssuer: 'waiver-authority',
        figureWaiverApprovalKey: ' ',
      },
      {
        figureApprovalIssuer: 'figure-authority',
        figureApprovalKey: 'figure-key',
        figureWaiverApprovalKey: 'waiver-key',
      },
    ]) {
      expect(
        () => figureCapabilityProviderOptions(Config(config)),
        JSON.stringify(config),
      ).toThrow(/Config\.figureWaiverApprovalIssuer|Config\.figureWaiverApprovalKey/)
    }
    const normalized = figureCapabilityProviderOptions(Config({
      figureApprovalIssuer: ' figure-authority ',
      figureApprovalKey: ' figure-key ',
    }))
    expect(normalized.trustedIssuers).toEqual(['figure-authority'])
    expect(normalized.signatureKey).toBe(' figure-key ')
  })

  it('does not trust a waiver issuer reused from the general figure approval identity', () => {
    const reused = figureCapabilityProviderOptions(Config({
      figureApprovalIssuer: 'shared-authority',
      figureApprovalKey: 'figure-key',
      figureWaiverApprovalIssuer: 'shared-authority',
      figureWaiverApprovalKey: 'waiver-key',
    }))
    expect(reused.trustedIssuersByScope?.['cad-admission-waiver']).toEqual([])
    const separate = figureCapabilityProviderOptions(Config({
      figureApprovalIssuer: 'figure-authority',
      figureApprovalKey: 'figure-key',
      figureWaiverApprovalIssuer: 'waiver-authority',
      figureWaiverApprovalKey: 'waiver-key',
    }))
    expect(separate.trustedIssuersByScope?.['cad-admission-waiver']).toEqual(['waiver-authority'])
    expect(separate.signatureKeysByScope?.['cad-admission-waiver']).toBe('waiver-key')
  })
})
