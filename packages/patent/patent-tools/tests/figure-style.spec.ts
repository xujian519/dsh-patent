import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { contentDigest } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, DrawingStyleRef, DrawingTypeId, FigureId } from '@deepseek-ai/dsh-patent-core'
import { resolveDrawingStyle, resolveOfficeLeaderStyle, StyleError } from '../src/figure/style.ts'
import type { StyleLayer } from '../src/figure/style.ts'
import type { ResolvedStyle } from '../src/figure/drawing-style.ts'
import { drawingTypeDefaults } from '../src/figure/drawing-type.ts'
import { buildLegacyDrawingArtifact } from '../src/figure/artifact.ts'
import type { Config } from '../src/config.ts'
import { loadFigureStyleLayers, resolveConfiguredFigureStyle, resolveConfiguredPaperGapMinMm, resolveFigureStyleDir } from '../src/wiring.ts'
import { resolveConfiguredLeaderStyle } from '../src/figure/style-io.ts'

/** 体例解析、逐层合并与失败路径；IO 用临时目录单独验证。 */

const workDir = mkdtempSync(join(tmpdir(), 'dsh-figure-style-'))
afterAll(() => { rmSync(workDir, { recursive: true, force: true }) })

/** 构造一份待解析的体例层。 */
function layer(file: string, value: unknown): StyleLayer {
  return { file, value }
}

/** 所级体例的公共身份字段。 */
function office(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'firm-office', version: 2, basis: '所级基准', office: 'cnipa', ...extra }
}

/** 断言解析失败并返回错误。 */
function failure(run: () => unknown): StyleError {
  try {
    run()
  } catch (error) {
    if (error instanceof StyleError) return error
    throw error
  }
  throw new Error('预期 StyleError，实际未抛错')
}

/** 写一个文件到临时目录并返回绝对路径。 */
function write(file: string, text: string): string {
  const path = join(workDir, file)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

describe('内置基线与图型默认', () => {
  it('机械剖视取图型默认 0.5 线与 3.5 字号，端子尺寸为冻结值', () => {
    const resolved = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
    expect(resolved.style.id).toBe('cnipa-base')
    expect(resolved.style.lineWidthsMm).toEqual({ outline: 0.5, thin: 0.25, medium: 0.35 })
    expect(resolved.style.fonts.bodyMm).toBe(3.5)
    expect(resolved.style.hatch).toEqual({ angleDeg: 45, spacingMm: 3 })
    expect(resolved.style.terminal.metrics).toEqual({ dotDiameterMm: 1, arrowLengthMm: 3, arrowWidthMm: 1 })
    expect(resolved.chain).toEqual([{ id: 'cnipa-base', version: 1 }])
    expect(resolved.overrides).toEqual([])
  })

  it('电路与曲线图使用各自的图型默认', () => {
    const circuit = resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' })
    expect(circuit.style.lineWidthsMm.outline).toBe(0.35)
    expect(circuit.style.fonts.bodyMm).toBe(3)
    const plot = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.plot' })
    expect(plot.style.lineWidthsMm.thin).toBe(0.15)
    expect(plot.style.fonts.bodyMm).toBe(3.2)
  })

  it('法域基线的页边距与最小字高来自 OfficeProfile', () => {
    const cnipa = resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' })
    expect(cnipa.style.sheet.marginsMm).toEqual({ top: 25, right: 15, bottom: 15, left: 25 })
    const pct = resolveDrawingStyle({ office: 'pct', typeId: 'software.flow' })
    expect(pct.style.sheet.marginsMm).toEqual({ top: 25, right: 15, bottom: 10, left: 25 })
    expect(pct.style.floors.minCharHeightMm).toBe(3.2)
  })

  it('未知图型失败', () => {
    const error = failure(() => resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.unknown' }))
    expect(error.code).toBe('style_unknown_type')
    expect(error.field).toBe('typeId')
  })
})

describe('逐层合并', () => {
  it('所级顶层先覆盖图型默认，逐图型覆盖再覆盖顶层', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      officeLayer: layer('cnipa.yml', office({
        lineWidthsMm: { outline: 0.4 },
        fonts: { bodyMm: 3.6 },
        leader: { labelGapMm: 1.2 },
        types: {
          'mechanical.section': {
            lineWidthsMm: { outline: 0.6 },
            fonts: { numeralMm: 3.8 },
          },
        },
      })),
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.6)
    expect(resolved.style.lineWidthsMm.thin).toBe(0.25)
    expect(resolved.style.fonts.bodyMm).toBe(3.6)
    expect(resolved.style.fonts.numeralMm).toBe(3.8)
    expect(resolved.style.leader.labelGapMm).toBe(1.2)
    expect(resolved.style.leader.clearanceMm).toBe(0.5)
    expect(resolved.style.hatch).toEqual({ angleDeg: 45, spacingMm: 3 })
    expect(resolved.chain).toEqual([{ id: 'cnipa-base', version: 1 }, { id: 'firm-office', version: 2 }])
  })

  it('案级只能覆盖白名单字段，覆盖项按实际变化的叶子字段列出', () => {
    const caseLayer = layer('case.yml', {
      lineWidthsMm: { outline: 0.55 },
      fonts: { bodyMm: 3.5 },
      leader: { labelGapMm: 1.5, toleranceMm: 0.2 },
      sheet: { marginsMm: { top: 30 } },
    })
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      caseLayer,
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.55)
    expect(resolved.style.fonts.bodyMm).toBe(3.5)
    expect(resolved.style.leader.labelGapMm).toBe(1.5)
    expect(resolved.style.sheet.marginsMm.top).toBe(30)
    expect(resolved.overrides).toEqual(['leader.labelGapMm', 'lineWidthsMm.outline', 'sheet.marginsMm.top'])
  })

  it('案级给出与所级相同的值时不记覆盖', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      officeLayer: layer('cnipa.yml', office({ lineWidthsMm: { outline: 0.5 } })),
      caseLayer: layer('case.yml', { lineWidthsMm: { outline: 0.5 }, fonts: { bodyMm: 3.5 } }),
    })
    expect(resolved.overrides).toEqual([])
  })

  it('所级体例的全部字段都能解析并生效', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      officeLayer: layer('full.yml', office({
        lineWidthsMm: { outline: 0.4, thin: 0.3, medium: 0.35 },
        fonts: { bodyMm: 3.6, numeralMm: 3.6, captionMm: 4.2, viewNameMm: 3.6, family: 'FangSong' },
        hatch: { angleDeg: 30, spacingMm: 2.5 },
        leader: {
          labelGapMm: 1,
          toleranceMm: 0.25,
          paperGapMinMm: 0.8,
          requireLeaderLines: true,
          clearanceMm: 0.6,
          pushStepMm: 2.5,
          pushLimitMm: 25,
          strategy: 'orthogonal-first',
          bend: 'single',
          baseline: 'column',
        },
        sheet: { marginsMm: { top: 26, right: 16, bottom: 16, left: 26 } },
        floors: { minFontMm: 2.8, minCharHeightMm: 3.2, minStrokeWidthMm: 0.2, minSheetFillRatio: 0.3 },
        terminal: { fallback: 'dot', metrics: { dotDiameterMm: 1.1, arrowLengthMm: 3.2, arrowWidthMm: 1.1 } },
        types: { 'mechanical.section': { fonts: { bodyMm: 3.7 } } },
      })),
    })
    expect(resolved.style.fonts.family).toBe('FangSong')
    expect(resolved.style.fonts.bodyMm).toBe(3.7)
    expect(resolved.style.hatch).toEqual({ angleDeg: 30, spacingMm: 2.5 })
    expect(resolved.style.leader).toEqual({
      labelGapMm: 1,
      toleranceMm: 0.25,
      paperGapMinMm: 0.8,
      requireLeaderLines: true,
      clearanceMm: 0.6,
      pushStepMm: 2.5,
      pushLimitMm: 25,
      strategy: 'orthogonal-first',
      bend: 'single',
      baseline: 'column',
    })
    expect(resolved.style.sheet.marginsMm).toEqual({ top: 26, right: 16, bottom: 16, left: 26 })
    expect(resolved.style.floors).toEqual({
      minFontMm: 2.8,
      minCharHeightMm: 3.2,
      minStrokeWidthMm: 0.2,
      minSheetFillRatio: 0.3,
    })
    expect(resolved.style.terminal).toEqual({
      fallback: 'dot',
      metrics: { dotDiameterMm: 1.1, arrowLengthMm: 3.2, arrowWidthMm: 1.1 },
    })
  })

  it('空对象段与空图型覆盖保持所级与图型默认', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      officeLayer: layer('empty.yml', office({
        lineWidthsMm: {},
        fonts: {},
        hatch: {},
        leader: {},
        sheet: {},
        floors: {},
        terminal: { metrics: {} },
        types: { 'mechanical.section': {} },
      })),
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.5)
    expect(resolved.style.hatch).toEqual({ angleDeg: 45, spacingMm: 3 })
    expect(resolved.style.terminal.fallback).toBe('none')
  })

  it('端子只给回退档时保留尺寸默认', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('terminal.yml', office({ terminal: { fallback: 'arrow' } })),
    })
    expect(resolved.style.terminal).toEqual({
      fallback: 'arrow',
      metrics: { dotDiameterMm: 1, arrowLengthMm: 3, arrowWidthMm: 1 },
    })
  })

  it('图型默认层可由请求覆盖（注册表注入）', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      typeDefaults: {
        lineWidthsMm: { outline: 0.45, thin: 0.3, medium: 0.4 },
        fonts: { bodyMm: 4, numeralMm: 4, captionMm: 4.5, viewNameMm: 4 },
      },
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.45)
    expect(resolved.style.fonts.bodyMm).toBe(4)
  })
})

describe('extends 与身份', () => {
  const base = layer('firm-base.yml', {
    id: 'firm-base',
    version: 1,
    basis: '所级基础',
    office: 'cnipa',
    extends: { id: 'cnipa-base', version: 1 },
    fonts: { bodyMm: 3.6 },
  })
  const top = layer('cnipa.yml', office({
    extends: { id: 'firm-base', version: 1 },
    lineWidthsMm: { outline: 0.55 },
  }))

  it('按 extends 逐级继承并给出链', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'mechanical.section',
      officeLayer: top,
      catalog: [base],
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.55)
    expect(resolved.style.fonts.bodyMm).toBe(3.6)
    expect(resolved.chain).toEqual([
      { id: 'cnipa-base', version: 1 },
      { id: 'firm-base', version: 1 },
      { id: 'firm-office', version: 2 },
    ])
  })

  it('显式继承内置基线', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ extends: { id: 'cnipa-base', version: 1 } })),
    })
    expect(resolved.chain).toEqual([{ id: 'cnipa-base', version: 1 }, { id: 'firm-office', version: 2 }])
  })

  it('extends 指向未知 id 或版本时失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ extends: { id: 'missing', version: 1 } })),
    }))
    expect(error.code).toBe('style_extends_unknown')
    expect(error.field).toBe('extends')
    const versionError = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ extends: { id: 'cnipa-base', version: 9 } })),
    }))
    expect(versionError.code).toBe('style_extends_unknown')
  })

  it('跨法域继承失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ extends: { id: 'pct-base', version: 1 } })),
    }))
    expect(error.code).toBe('style_office_mismatch')
    expect(error.field).toBe('extends')
  })

  it('所级文件的 office 与请求不一致时失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('pct.yml', office({ office: 'pct' })),
    }))
    expect(error.code).toBe('style_office_mismatch')
    expect(error.field).toBe('office')
  })

  it('循环继承失败并点名 extends', () => {
    const a = layer('a.yml', {
      id: 'a',
      version: 1,
      basis: 'A',
      office: 'cnipa',
      extends: { id: 'b', version: 1 },
    })
    const b = layer('b.yml', {
      id: 'b',
      version: 1,
      basis: 'B',
      office: 'cnipa',
      extends: { id: 'a', version: 1 },
    })
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: a,
      catalog: [b],
    }))
    expect(error.code).toBe('style_extends_cycle')
    expect(error.field).toBe('extends')
  })

  it('自引用继承失败', () => {
    const self = layer('self.yml', {
      id: 'self',
      version: 1,
      basis: 'S',
      office: 'cnipa',
      extends: { id: 'self', version: 1 },
    })
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: self,
      catalog: [self],
    }))
    expect(error.code).toBe('style_extends_cycle')
  })

  it('目录内重复 id/version 失败，与内置基线重名也失败', () => {
    const duplicate = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: base,
      catalog: [layer('firm-base-copy.yml', {
        id: 'firm-base',
        version: 1,
        basis: '副本',
        office: 'cnipa',
      })],
    }))
    expect(duplicate.code).toBe('style_duplicate_identity')
    const builtin = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      catalog: [layer('cnipa-base.yml', {
        id: 'cnipa-base',
        version: 1,
        basis: '重名',
        office: 'cnipa',
      })],
    }))
    expect(builtin.code).toBe('style_duplicate_identity')
  })
})

describe('字段与取值校验', () => {
  it('未知顶层字段失败并点名文件与字段', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ extra: true })),
    }))
    expect(error.code).toBe('style_unknown_field')
    expect(error.file).toBe('cnipa.yml')
    expect(error.field).toBe('extra')
    expect(error.message).toContain('cnipa.yml')
  })

  it('未知嵌套字段失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ fonts: { bodyMm: 3.5, size: 3 } })),
    }))
    expect(error.code).toBe('style_unknown_field')
    expect(error.field).toBe('fonts.size')
  })

  it('负线宽与非有限数失败', () => {
    const negative = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ lineWidthsMm: { outline: -1 } })),
    }))
    expect(negative.code).toBe('style_invalid_value')
    expect(negative.field).toBe('lineWidthsMm.outline')
    const infinite = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ hatch: { angleDeg: Number.POSITIVE_INFINITY } })),
    }))
    expect(infinite.code).toBe('style_invalid_value')
    expect(infinite.field).toBe('hatch.angleDeg')
  })

  it('非法枚举与非整数版本失败', () => {
    const strategy = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { strategy: 'left-first' } })),
    }))
    expect(strategy.code).toBe('style_invalid_value')
    const version = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ version: 1.5 })),
    }))
    expect(version.code).toBe('style_invalid_value')
    expect(version.field).toBe('version')
  })

  it('baseline: column 必须与 bend: single 成对出现', () => {
    const unpaired = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { baseline: 'column' } })),
    }))
    expect(unpaired.code).toBe('style_invalid_combination')
    expect(unpaired.field).toBe('leader.bend')
    const paired = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { bend: 'single', baseline: 'column' } })),
    })
    expect(paired.style.leader.baseline).toBe('column')
  })

  it('案级未知字段、越权字段与越权引线项分别失败', () => {
    const unknown = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { extra: true }),
    }))
    expect(unknown.code).toBe('style_unknown_field')
    const terminal = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { terminal: { fallback: 'dot' } }),
    }))
    expect(terminal.code).toBe('style_override_forbidden')
    expect(terminal.field).toBe('terminal')
    const leader = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { leader: { strategy: 'orthogonal-first' } }),
    }))
    expect(leader.code).toBe('style_override_forbidden')
    expect(leader.field).toBe('leader.strategy')
    const bend = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { leader: { bend: 'single' } }),
    }))
    expect(bend.code).toBe('style_override_forbidden')
    expect(bend.field).toBe('leader.bend')
    const baseline = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { leader: { baseline: 'column' } }),
    }))
    expect(baseline.code).toBe('style_override_forbidden')
    expect(baseline.field).toBe('leader.baseline')
  })

  it('引线折线与基准线非法取值点名字段', () => {
    const bend = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { bend: 'zigzag' } })),
    }))
    expect(bend.code).toBe('style_invalid_value')
    expect(bend.field).toBe('leader.bend')
    const baseline = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { baseline: 'row' } })),
    }))
    expect(baseline.code).toBe('style_invalid_value')
    expect(baseline.field).toBe('leader.baseline')
  })

  it('嵌套段不是对象时点名该段', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ fonts: 3 })),
    }))
    expect(error.code).toBe('style_invalid_document')
    expect(error.field).toBe('fonts')
  })

  it('空 id、非法布尔值与越界下限各自失败', () => {
    const emptyId = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ id: '' })),
    }))
    expect(emptyId.code).toBe('style_invalid_value')
    expect(emptyId.field).toBe('id')
    const boolean = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { requireLeaderLines: 'yes' } })),
    }))
    expect(boolean.code).toBe('style_invalid_value')
    expect(boolean.field).toBe('leader.requireLeaderLines')
    const min = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ leader: { labelGapMm: -1 } })),
    }))
    expect(min.code).toBe('style_invalid_value')
    expect(min.field).toBe('leader.labelGapMm')
    const max = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ floors: { minSheetFillRatio: 1.5 } })),
    }))
    expect(max.code).toBe('style_invalid_value')
    expect(max.field).toBe('floors.minSheetFillRatio')
  })

  it('空图型 id 失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ types: { '': {} } })),
    }))
    expect(error.code).toBe('style_invalid_value')
    expect(error.field).toBe('types')
  })

  it('未登记的图型 id 失败，而不是写下一层永远不生效的覆盖', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ types: { 'mechanical.sectoin': {} } })),
    }))
    expect(error.code).toBe('style_invalid_value')
    expect(error.field).toBe('types.mechanical.sectoin')
  })

  it('非对象文档失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', []),
    }))
    expect(error.code).toBe('style_invalid_document')
  })
})

describe('法域下限', () => {
  it('所级页边距低于法域下限失败', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ sheet: { marginsMm: { top: 24 } } })),
    }))
    expect(error.code).toBe('style_below_office_minimum')
    expect(error.field).toBe('sheet.marginsMm.top')
  })

  it('案级页边距只能更严', () => {
    const pass = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { sheet: { marginsMm: { top: 30 } } }),
    })
    expect(pass.style.sheet.marginsMm.top).toBe(30)
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { sheet: { marginsMm: { bottom: 14 } } }),
    }))
    expect(error.code).toBe('style_below_office_minimum')
    expect(error.field).toBe('sheet.marginsMm.bottom')
  })

  it('PCT 最小字高约束所级与案级字号', () => {
    const officeError = failure(() => resolveDrawingStyle({
      office: 'pct',
      typeId: 'software.flow',
      officeLayer: layer('pct.yml', office({ office: 'pct', fonts: { bodyMm: 3 } })),
    }))
    expect(officeError.code).toBe('style_below_office_minimum')
    expect(officeError.field).toBe('fonts.bodyMm')
    const caseError = failure(() => resolveDrawingStyle({
      office: 'pct',
      typeId: 'software.flow',
      caseLayer: layer('case.yml', { fonts: { numeralMm: 3.1 } }),
    }))
    expect(caseError.code).toBe('style_below_office_minimum')
    expect(caseError.field).toBe('fonts.numeralMm')
  })

  it('所级提高字高下限而字号未跟上时点名 floors', () => {
    const error = failure(() => resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({ floors: { minCharHeightMm: 4 } })),
    }))
    expect(error.code).toBe('style_below_office_minimum')
    expect(error.field).toBe('floors.minCharHeightMm')
  })

  it('字号与抬高的下限同时给出才通过', () => {
    const resolved = resolveDrawingStyle({
      office: 'cnipa',
      typeId: 'software.flow',
      officeLayer: layer('cnipa.yml', office({
        floors: { minCharHeightMm: 4 },
        fonts: { bodyMm: 4, numeralMm: 4, captionMm: 4, viewNameMm: 4 },
      })),
    })
    expect(resolved.style.floors.minCharHeightMm).toBe(4)
  })
})

describe('摘要与覆盖项', () => {
  const input = (): Parameters<typeof resolveDrawingStyle>[0] => ({
    office: 'cnipa',
    typeId: 'mechanical.section',
    officeLayer: layer('cnipa.yml', office({
      lineWidthsMm: { outline: 0.55 },
      types: { 'electrical.circuit': { lineWidthsMm: { outline: 0.4 } } },
    })),
    caseLayer: layer('case.yml', { fonts: { bodyMm: 3.6 } }),
  })

  it('同一输入解析两次摘要相同', () => {
    const first = resolveDrawingStyle(input())
    const second = resolveDrawingStyle(input())
    expect(first.digest).toBe(second.digest)
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('改动生效字段会改变摘要，未选中的图型覆盖不改变摘要', () => {
    const base = resolveDrawingStyle(input())
    const changed = resolveDrawingStyle({
      ...input(),
      caseLayer: layer('case.yml', { fonts: { bodyMm: 3.7 } }),
    })
    expect(changed.digest).not.toBe(base.digest)
    const unrelated = resolveDrawingStyle({
      ...input(),
      officeLayer: layer('cnipa.yml', office({
        lineWidthsMm: { outline: 0.55 },
        types: { 'electrical.circuit': { lineWidthsMm: { outline: 0.9 } } },
      })),
    })
    expect(unrelated.digest).toBe(base.digest)
  })
})

describe('体例文件加载', () => {
  it('读取目录内 YAML 文件并按文件名排序', async () => {
    const dir = join(workDir, 'load')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'b.yml'), 'id: b\nversion: 1\nbasis: B\noffice: cnipa\n')
    writeFileSync(join(dir, 'a.yaml'), 'id: a\nversion: 1\nbasis: A\noffice: cnipa\n')
    writeFileSync(join(dir, 'notes.txt'), 'ignored')
    const layers = await loadFigureStyleLayers(dir)
    expect(layers.map(item => item.file)).toEqual([join(dir, 'a.yaml'), join(dir, 'b.yml')])
  })

  it('缺省目录不存在时返回空，显式要求时失败', async () => {
    const missing = join(workDir, 'missing')
    expect(await loadFigureStyleLayers(missing)).toEqual([])
    await expect(loadFigureStyleLayers(missing, { required: true })).rejects.toBeInstanceOf(StyleError)
  })

  it('YAML 解析失败点名文件', async () => {
    write('broken.yml', 'id: [unclosed\n')
    await expect(loadFigureStyleLayers(workDir)).rejects.toThrow(/broken\.yml/)
  })
})

describe('resolveFigureStyleDir', () => {
  it('相对目录相对工作区根，缺省目录也相对工作区根', () => {
    expect(resolveFigureStyleDir({ figureStyleDir: 'styles' }, workDir)).toBe(join(workDir, 'styles'))
    expect(resolveFigureStyleDir({}, workDir)).toBe(join(workDir, 'data/figure-styles'))
    expect(resolveFigureStyleDir({}, undefined)).toBeUndefined()
  })

  it('相对目录没有工作区根时失败，绝对目录原样使用', () => {
    expect(() => resolveFigureStyleDir({ figureStyleDir: 'styles' }, undefined)).toThrow(/figureStyleDir/)
    expect(resolveFigureStyleDir({ figureStyleDir: join(workDir, 'styles') }, undefined))
      .toBe(join(workDir, 'styles'))
  })
})

describe('resolveConfiguredPaperGapMinMm', () => {
  it('读取所级 leader 的纸面净距下限', async () => {
    const dir = join(workDir, 'paper-gap')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), [
      'id: firm-office',
      'version: 2',
      'basis: 所级基准',
      'office: cnipa',
      'leader: { paperGapMinMm: 2.5 }',
    ].join('\n'))
    await expect(resolveConfiguredPaperGapMinMm({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
    })).resolves.toBe(2.5)
  })

  it('未设置时返回 undefined', async () => {
    const dir = join(workDir, 'paper-gap-none')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), 'id: firm-office\nversion: 2\nbasis: 所级基准\noffice: cnipa\n')
    await expect(resolveConfiguredPaperGapMinMm({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
    })).resolves.toBeUndefined()
  })
})

describe('resolveConfiguredLeaderStyle', () => {
  it('读取所级引线策略并跳过单图型覆盖', async () => {
    const dir = join(workDir, 'leader-style')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), [
      'id: firm-office',
      'version: 2',
      'basis: 所级基准',
      'office: cnipa',
      'leader: { bend: single, baseline: column }',
      'types: { mechanical.section: { leader: { bend: none, baseline: none } } }',
    ].join('\n'))
    await expect(resolveConfiguredLeaderStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
    })).resolves.toMatchObject({ bend: 'single', baseline: 'column' })
    expect(resolveOfficeLeaderStyle({ office: 'cnipa' })).toMatchObject({ bend: 'none', baseline: 'none' })
  })

  it('没有体例目录时只用内置基线', async () => {
    await expect(resolveConfiguredLeaderStyle({
      config: {},
      workspaceRoot: undefined,
      office: 'cnipa',
    })).resolves.toMatchObject({ bend: 'none', baseline: 'none' })
  })

  it('所级引线取值非法时报 StyleError', async () => {
    const dir = join(workDir, 'leader-style-bad')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), 'id: a\nversion: 1\nbasis: A\noffice: cnipa\nleader: { bend: zigzag }\n')
    await expect(resolveConfiguredLeaderStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
    })).rejects.toBeInstanceOf(StyleError)
  })
})

describe('resolveConfiguredFigureStyle', () => {
  it('从所级目录与案级文件解析，按 office 选基准文件', async () => {
    const dir = join(workDir, 'configured')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), [
      'id: firm-office',
      'version: 2',
      'basis: 所级基准',
      'office: cnipa',
      'lineWidthsMm: { outline: 0.55 }',
    ].join('\n'))
    writeFileSync(join(dir, 'pct.yml'), 'id: pct-office\nversion: 1\nbasis: PCT\noffice: pct\n')
    const caseFile = write('case-configured.yml', 'fonts: { bodyMm: 3.6 }\n')
    const config: Config = { figureStyleDir: dir }
    const resolved = await resolveConfiguredFigureStyle({
      config,
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'mechanical.section',
      caseStyleFile: caseFile,
    })
    expect(resolved.style.lineWidthsMm.outline).toBe(0.55)
    expect(resolved.style.fonts.bodyMm).toBe(3.6)
    expect(resolved.overrides).toEqual(['fonts.bodyMm'])
  })

  it('同一法域同时有 .yml 与 .yaml 时失败', async () => {
    const dir = join(workDir, 'double')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cnipa.yml'), 'id: a\nversion: 1\nbasis: A\noffice: cnipa\n')
    writeFileSync(join(dir, 'cnipa.yaml'), 'id: b\nversion: 1\nbasis: B\noffice: cnipa\n')
    await expect(resolveConfiguredFigureStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'software.flow',
    })).rejects.toBeInstanceOf(StyleError)
  })

  it('案级文件不存在时失败', async () => {
    const config: Config = {}
    await expect(resolveConfiguredFigureStyle({
      config,
      workspaceRoot: workDir,
      office: 'cnipa',
      typeId: 'software.flow',
      caseStyleFile: join(workDir, 'absent.yml'),
    })).rejects.toBeInstanceOf(StyleError)
  })

  it('没有工作区根时只用内置基线', async () => {
    const resolved = await resolveConfiguredFigureStyle({
      config: {},
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'software.flow',
    })
    expect(resolved.style.id).toBe('cnipa-base')
  })
})

describe('体例身份进入 artifact', () => {
  /** 把解析结果映射为 artifact 的体例引用；生产接线在 M1 完成。 */
  function styleRefOf(resolved: ResolvedStyle): DrawingStyleRef {
    return {
      id: resolved.style.id,
      version: resolved.style.version,
      digest: resolved.digest,
      chain: resolved.chain,
      overrides: resolved.overrides,
    }
  }

  /** 用给定体例构造 legacy artifact，其余身份保持固定。 */
  function artifactWith(resolved: ResolvedStyle, typeId: DrawingTypeId) {
    const defaults = drawingTypeDefaults(typeId)
    if (defaults === undefined) throw new Error(`没有图型默认值：${typeId}`)
    return buildLegacyDrawingArtifact({
      caseId: 'case-style' as CaseId,
      figureId: 'fig-style' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'artifact://figure-input/style', sha256: 'a'.repeat(64), mediaType: 'application/json' },
      typeRef: { id: typeId, version: 1, registryVersion: 1, digest: contentDigest(defaults) },
      styleRef: styleRefOf(resolved),
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: 'd'.repeat(64),
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: '1'.repeat(64),
      deliveredSvgSha256: '2'.repeat(64),
    })
  }

  const input = (): Parameters<typeof resolveDrawingStyle>[0] => ({
    office: 'cnipa',
    typeId: 'mechanical.section',
    officeLayer: layer('cnipa.yml', office({ lineWidthsMm: { outline: 0.55 } })),
    caseLayer: layer('case.yml', { fonts: { bodyMm: 3.6 } }),
  })

  it('同一输入解析两次得到相同的体例引用与 artifact 摘要', () => {
    const first = artifactWith(resolveDrawingStyle(input()), 'mechanical.section')
    const second = artifactWith(resolveDrawingStyle(input()), 'mechanical.section')
    expect(first.styleRef).toEqual(second.styleRef)
    expect(first.digests.artifactDigest).toBe(second.digests.artifactDigest)
    expect(first.styleRef.overrides).toEqual(['fonts.bodyMm'])
    expect(first.styleRef.chain.at(-1)).toEqual({ id: 'firm-office', version: 2 })
  })

  it('案级字号变化改变体例摘要与 artifact 摘要', () => {
    const base = artifactWith(resolveDrawingStyle(input()), 'mechanical.section')
    const changed = artifactWith(resolveDrawingStyle({
      ...input(),
      caseLayer: layer('case.yml', { fonts: { bodyMm: 3.7 } }),
    }), 'mechanical.section')
    expect(changed.styleRef.digest).not.toBe(base.styleRef.digest)
    expect(changed.digests.artifactDigest).not.toBe(base.digests.artifactDigest)
  })

  it('图型定义的摘要稳定且随图型变化', () => {
    const section = drawingTypeDefaults('mechanical.section')
    const circuit = drawingTypeDefaults('electrical.circuit')
    if (section === undefined || circuit === undefined) throw new Error('缺少图型默认值')
    expect(contentDigest(section)).toBe(contentDigest(drawingTypeDefaults('mechanical.section')))
    expect(contentDigest(section)).not.toBe(contentDigest(circuit))
  })
})
