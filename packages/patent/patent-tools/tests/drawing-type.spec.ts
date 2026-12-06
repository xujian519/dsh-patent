import { describe, expect, it } from 'vitest'
import { DRAWING_TYPE_IDS, drawingTypeDefaults } from '../src/figure/drawing-type.ts'

/** 图型默认层：每个规范图型有独立线宽/字号，端子规则按图型区分。 */
describe('drawingTypeDefaults', () => {
  it('每个内置图型都有默认值，未知 id 返回 undefined', () => {
    for (const typeId of DRAWING_TYPE_IDS) {
      const defaults = drawingTypeDefaults(typeId)
      expect(defaults, typeId).toBeDefined()
      expect(defaults?.lineWidthsMm.outline).toBeGreaterThan(0)
      expect(defaults?.lineWidthsMm.thin).toBeGreaterThan(0)
      expect(defaults?.lineWidthsMm.medium).toBeGreaterThan(0)
      expect(defaults?.fonts.bodyMm).toBeGreaterThan(0)
      expect(defaults?.fonts.numeralMm).toBeGreaterThan(0)
      expect(defaults?.fonts.captionMm).toBeGreaterThan(0)
      expect(defaults?.fonts.viewNameMm).toBeGreaterThan(0)
    }
    expect(drawingTypeDefaults('mechanical.unknown')).toBeUndefined()
  })

  it('机械剖视与电路图使用不同线宽，曲线图字号独立于时序图', () => {
    expect(drawingTypeDefaults('mechanical.section')?.lineWidthsMm.outline).toBe(0.5)
    expect(drawingTypeDefaults('mechanical.assembly')?.lineWidthsMm.outline).toBe(0.5)
    expect(drawingTypeDefaults('mechanical.structure')?.lineWidthsMm.outline).toBe(0.5)
    expect(drawingTypeDefaults('electrical.circuit')?.lineWidthsMm.outline).toBe(0.35)
    expect(drawingTypeDefaults('software.flow')?.lineWidthsMm.outline).toBe(0.35)
    expect(drawingTypeDefaults('mechanical.plot')?.fonts.bodyMm).toBe(3.2)
    expect(drawingTypeDefaults('software.sequence')?.fonts.bodyMm).toBe(3.5)
    expect(drawingTypeDefaults('appearance.view')?.fonts.captionMm).toBe(3.5)
  })

  it('剖视声明剖面线默认与机械端子，流程与电路不画端子', () => {
    expect(drawingTypeDefaults('mechanical.section')?.hatch).toEqual({ angleDeg: 45, spacingMm: 3 })
    expect(drawingTypeDefaults('mechanical.section')?.terminal).toEqual({
      default: 'dot',
      thinWall: 'arrow',
      blackened: 'arrow',
      thinWallMaxMm: 3,
    })
    expect(drawingTypeDefaults('mechanical.section')?.terminal?.thinWallMaxMm).toBe(3)
    expect(drawingTypeDefaults('software.flow')?.terminal).toEqual({ default: 'none' })
    expect(drawingTypeDefaults('electrical.circuit')?.terminal).toEqual({ default: 'none' })
    expect(drawingTypeDefaults('mechanical.plot')?.terminal).toEqual({ default: 'none' })
  })

  it('规范 id 不重复', () => {
    expect(new Set(DRAWING_TYPE_IDS).size).toBe(DRAWING_TYPE_IDS.length)
  })
})
