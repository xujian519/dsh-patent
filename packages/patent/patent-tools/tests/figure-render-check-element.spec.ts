import { describe, expect, it } from 'vitest'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import { attr, dashPatternUser, num, styled } from '../src/figure/render-check-element.ts'
import { scanSvg } from '../src/figure/render-check-scan.ts'
import { MM_PER_USER_UNIT, parseLengthMm, parseLengthUser } from '../src/figure/svg-viewport.ts'

/** 最小 SVG 包装：根视口为 120mm×40mm 对应 120×40 用户单位。 */
function drawing(body: string, size = 'width="120mm" height="40mm" viewBox="0 0 120 40"'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${body}</svg>`
}

describe('SVG 属性读取与长度解析（F-PAT-349、F-PAT-350）', () => {
  it('reads single/double quoted attributes with case-insensitive names and exact name boundaries', () => {
    const tag = '<rect X = \'10\' y="20" width=\'4\' stroke-width="0.5" data-Note=\'a"b\' class="x \' y"/>'
    expect(attr(tag, 'x')).toBe('10')
    expect(attr(tag, 'Y')).toBe('20')
    expect(attr(tag, 'width')).toBe('4')
    expect(attr(tag, 'stroke-width')).toBe('0.5')
    expect(attr(tag, 'data-note')).toBe('a"b')
    expect(attr(tag, 'class')).toBe("x ' y")
    expect(attr(tag, 'height')).toBeUndefined()
    expect(attr('<rect border=1 width="2"/>', 'width')).toBe('2')
    expect(attr('<rect unquoted=1/>', 'unquoted')).toBeUndefined()
    expect(attr('<rect data-width="3"/>', 'width')).toBeUndefined()
  })

  it('keeps single- and double-quoted geometry equivalent', () => {
    const double = drawing('<g fill="none" stroke="#000" stroke-width="0.35"><rect x="10" y="10" width="20" height="10" data-dsh-role="leader"/></g>')
    const single = drawing('<g fill=\'none\' stroke=\'#000\' stroke-width=\'0.35\'><rect x=\'10\' y=\'10\' width=\'20\' height=\'10\' data-dsh-role=\'leader\'/></g>')
    expect(scanSvg(single)).toEqual(scanSvg(double))
    expect(checkFigureRendering(single).findings).toEqual(checkFigureRendering(double).findings)
  })

  it('parses strict lengths and physical units through the shared viewport parser', () => {
    expect(num('<rect width="20"/>', 'width')).toBe(20)
    expect(num('<rect width="20px"/>', 'width')).toBe(20)
    expect(num('<rect width="20 px"/>', 'width')).toBe(20)
    expect(num('<rect width="1e-2"/>', 'width')).toBe(0.01)
    expect(num('<rect width="20mm"/>', 'width')).toBeCloseTo(20 / MM_PER_USER_UNIT, 10)
    expect(num('<rect width="20"/>', 'height')).toBeUndefined()
    expect(num('<rect width="20" style="width:0.5"/>', 'width')).toBe(0.5)
    for (const raw of ['20abc', '1e', '20%', 'auto', 'NaN', '1e999', '']) {
      expect(num(`<rect width="${raw}"/>`, 'width'), raw).toBeUndefined()
    }
    expect(parseLengthUser('96px')).toBe(96)
    expect(parseLengthUser('12mm')).toBeCloseTo(12 / MM_PER_USER_UNIT, 10)
    expect(parseLengthUser('1e-2')).toBe(0.01)
    expect(parseLengthUser('1e')).toBeUndefined()
    expect(parseLengthUser('auto')).toBeUndefined()
    expect(parseLengthUser('20foo')).toBeUndefined()
    expect(parseLengthMm('12pc')).toBeCloseTo(50.8, 10)
    expect(parseLengthMm('1e-2')).toBeCloseTo((0.01 / 96) * 25.4, 12)
    expect(parseLengthMm('1e999')).toBeUndefined()
  })

  it('rejects invalid lengths and physical units convert without producing geometry', () => {
    const invalid = scanSvg(drawing([
      '<rect x="0" y="0" width="20abc" height="4"/>',
      '<rect x="0" y="0" width="1e" height="4"/>',
      '<rect x="0" y="0" width="4" height="4" style="width:20abc"/>',
      '<rect x="20abc" y="0" width="4" height="4"/>',
      '<rect x="0" y="20abc" width="4" height="4"/>',
      '<circle r="2" cx="20abc" cy="0"/>',
      '<circle r="2" cx="0" cy="20abc"/>',
      '<ellipse rx="2" ry="1" cx="20abc" cy="0"/>',
      '<ellipse rx="2" ry="1" cx="0" cy="20abc"/>',
    ].join('\n')))
    expect(invalid.shapes).toEqual([])
    expect(invalid.unmeasured.join('\n')).toContain('不是合法长度')
    const stroke = scanSvg(drawing('<line x1="0" y1="0" x2="4" y2="0" style="stroke-width:20abc"/>'))
    expect(stroke.shapes).toHaveLength(1)
    expect(stroke.unmeasured.join('\n')).toContain('stroke-width')

    const metric = scanSvg(drawing('<rect x="0" y="0" width="20mm" height="4" stroke-width="0.5"/>'))
    expect(metric.shapes[0]?.subpaths[0]?.points[1]?.[0]).toBeCloseTo(20 / MM_PER_USER_UNIT, 8)
    const scaled = scanSvg(drawing(
      '<rect x="0" y="0" width="20mm" height="4" stroke-width="0.5"/>',
      'width="240mm" height="80mm" viewBox="0 0 120 40"',
    ))
    expect(scaled.shapes[0]?.subpaths[0]?.points[1]?.[0]).toBeCloseTo((20 / MM_PER_USER_UNIT) * 2, 8)
  })
})

describe('transform 完整语法（F-PAT-351）', () => {
  it('rejects unclosed, trailing, repeated, and malformed transform lists', () => {
    const invalid = [
      'translate(10 20) garbage',
      'translate(10 20',
      'rotate(45) garbage',
      'translate(10,)',
      'translate(,10)',
      'translate(10,,20)',
      'translate(10 20),',
      'translate(10 20),, rotate(10)',
      ',translate(10 20)',
      'translate()',
      'translate(10-20)',
      'translate(1e 2)',
      'translate(10 20))',
      'translate(10 20) ;',
      'translate(1e999 2)',
    ]
    const body = invalid.map(transform => `<line transform="${transform}" x1="0" y1="0" x2="4" y2="0" stroke-width="0.5"/>`).join('\n')
    const scan = scanSvg(drawing(body))
    expect(scan.shapes).toEqual([])
    expect(scan.unmeasured.join('\n')).toContain('参数非法')
  })

  it('accepts complete transform lists and preserves composition', () => {
    const scan = scanSvg(drawing([
      '<line transform="translate(10 20)" x1="0" y1="0" x2="4" y2="0" stroke-width="0.5"/>',
      '<line transform="translate(10, 20), rotate(0)" x1="0" y1="0" x2="4" y2="0" stroke-width="0.5"/>',
      '<line transform="  " x1="0" y1="0" x2="4" y2="0" stroke-width="0.5"/>',
    ].join('\n')))
    expect(scan.shapes).toHaveLength(3)
    expect(scan.shapes[0]?.subpaths[0]?.points).toEqual([[10, 20], [14, 20]])
    expect(scan.shapes[1]?.subpaths[0]?.points).toEqual([[10, 20], [14, 20]])
    expect(scan.shapes[2]?.subpaths[0]?.points).toEqual([[0, 0], [4, 0]])
  })
})

describe('行内 style 后写覆盖与 CSS 关键字（F-PAT-352、F-PAT-354）', () => {
  it('lets later declarations and !important win', () => {
    expect(styled('<rect style="display:block;display:none"/>', 'display')).toBe('none')
    expect(styled('<rect style="fill:white;fill:none"/>', 'fill')).toBe('none')
    expect(styled('<rect style="stroke:black;stroke:none"/>', 'stroke')).toBe('none')
    expect(styled('<rect style="display:none !important;display:block"/>', 'display')).toBe('none')
    expect(styled('<rect style="display:block;display:none!important"/>', 'display')).toBe('none')
    expect(styled('<rect style="display:none!important;display:block!important"/>', 'display')).toBe('block')
    expect(styled('<rect style="display:;fill:;display:block"/>', 'display')).toBe('block')
    expect(styled('<rect style=";;"/>', 'display')).toBeUndefined()
    expect(styled('<rect style="STROKE:NONE"/>', 'stroke')).toBe('NONE')
  })

  it('applies effective hidden and stroke states through scanSvg', () => {
    const hidden = scanSvg(drawing('<rect x="0" y="0" width="10" height="10" stroke-width="0.5" style="display:block;display:none"/>'))
    expect(hidden.shapes).toEqual([])
    const hiddenImportant = scanSvg(drawing('<rect x="0" y="0" width="10" height="10" stroke-width="0.5" style="display:none !important;display:block"/>'))
    expect(hiddenImportant.shapes).toEqual([])
    const visibleImportant = scanSvg(drawing('<rect x="0" y="0" width="10" height="10" stroke-width="0.5" style="display:none;display:block !important"/>'))
    expect(visibleImportant.shapes).toHaveLength(1)
    const noStroke = scanSvg(drawing('<rect x="0" y="0" width="10" height="10" stroke-width="0.5" style="stroke:black;stroke:none"/>'))
    expect(noStroke.shapes[0]?.stroked).toBe(false)
  })

  it('normalizes CSS keywords by case, whitespace, comments, and !important', () => {
    const upper = scanSvg(drawing([
      '<g fill="NONE" stroke="  NONE  "><rect x="0" y="0" width="10" height="10" stroke-width="0.5"/></g>',
      '<rect x="20" y="0" width="10" height="10" stroke-width="0.5" display="NONE"/>',
      '<text x="10" y="10" text-anchor="MIDDLE">A</text>',
      '<g text-anchor="END"><text x="20" y="10">B</text></g>',
      '<text x="30" y="10" text-anchor="bogus">C</text>',
      '<rect x="40" y="0" width="10" height="10" stroke-width="0.5" fill="WHITE" fill-rule="EVENODD"/>',
      '<rect x="60" y="0" width="10" height="10" stroke-width="0.5" style="stroke:/*x*/NONE !important"/>',
      '<rect x="80" y="0" width="10" height="10" stroke-width="0.5" fill-rule="NONZERO"/>',
    ].join('\n')))
    expect(upper.shapes).toHaveLength(4)
    expect(upper.shapes[0]?.stroked).toBe(false)
    expect(upper.shapes[1]?.occludes).toBe(true)
    expect(upper.shapes[1]?.fillRule).toBe('evenodd')
    expect(upper.shapes[2]?.stroked).toBe(false)
    expect(upper.shapes[3]?.fillRule).toBeUndefined()
    expect(upper.texts.map(text => text.textAnchor)).toEqual(['middle', 'end', 'start'])
  })
})

describe('stroke-dasharray 文法（F-PAT-353）', () => {
  it('rejects empty items, stray commas, and non-finite numbers', () => {
    expect(dashPatternUser(undefined)).toBeUndefined()
    expect(dashPatternUser('none')).toBeUndefined()
    expect(dashPatternUser('None')).toBeUndefined()
    for (const raw of ['', '   ', '8,', ',8', '8,,2', '8 , , 2', ',', 'auto 2', '8 - 2', '8 2 extra', 'NaN', '1e999 2', '-1 2', '0 0']) {
      expect(dashPatternUser(raw), raw).toBeUndefined()
    }
  })

  it('accepts comma/whitespace lists and repeats odd counts', () => {
    expect(dashPatternUser('8 2')).toEqual([8, 2])
    expect(dashPatternUser('8,2')).toEqual([8, 2])
    expect(dashPatternUser(' 8 , 2 ')).toEqual([8, 2])
    expect(dashPatternUser('8\t2')).toEqual([8, 2])
    expect(dashPatternUser('8.5 2e0')).toEqual([8.5, 2])
    expect(dashPatternUser('8 2 0.4')).toEqual([8, 2, 0.4, 8, 2, 0.4])
    const scan = scanSvg(drawing([
      '<line x1="0" y1="0" x2="10" y2="0" stroke-width="0.5" stroke-dasharray="8,"/>',
      '<line x1="0" y1="4" x2="10" y2="4" stroke-width="0.5" stroke-dasharray="8 2"/>',
    ].join('\n')))
    expect(scan.shapes[0]?.dashPatternMm).toBeUndefined()
    expect(scan.shapes[1]?.dashPatternMm).toEqual([8, 2])
  })
})
