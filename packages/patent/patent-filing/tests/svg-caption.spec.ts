import { describe, expect, it } from 'vitest'
import {
  captionLengthValue,
  checkDeclaredCaptionEvidence,
  checkSvgCaptionEvidence,
  parseCaptionFigureNumber,
  svgHasCaptionEvidence,
} from '../src/filing/svg-caption.ts'

/** 最小 SVG 外壳：默认 100×100 用户单位视口。 */
function svg(body: string, attrs = 'width="100mm" height="100mm" viewBox="0 0 100 100"'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`
}

/** 位于画布内的可见图号文本。 */
function caption(text: string, attrs = ''): string {
  return `<text x="50" y="90" text-anchor="middle" font-size="4" data-dsh-role="caption"${attrs}>${text}</text>`
}

describe('parseCaptionFigureNumber', () => {
  it('只解析完整的整数图号', () => {
    expect(parseCaptionFigureNumber('图1')).toBe(1)
    expect(parseCaptionFigureNumber(' 图12 ')).toBe(12)
    expect(parseCaptionFigureNumber('Fig. 3')).toBe(3)
    expect(parseCaptionFigureNumber('FIG. 4')).toBe(4)
    expect(parseCaptionFigureNumber('图0')).toBeUndefined()
    expect(parseCaptionFigureNumber('图1A')).toBeUndefined()
    expect(parseCaptionFigureNumber('图1/1B')).toBeUndefined()
    expect(parseCaptionFigureNumber('图注')).toBeUndefined()
    expect(parseCaptionFigureNumber('图 1')).toBeUndefined()
  })

  it('导出长度解析辅助', () => {
    expect(captionLengthValue('2mm')).toBeCloseTo(2 * 96 / 25.4, 9)
    expect(captionLengthValue('1cm')).toBeCloseTo(96 / 2.54, 9)
    expect(captionLengthValue('1in')).toBe(96)
    expect(captionLengthValue('72pt')).toBe(96)
    expect(captionLengthValue('1pc')).toBe(16)
    expect(captionLengthValue('12px')).toBe(12)
    expect(captionLengthValue('unknown')).toBeUndefined()
  })
})

describe('checkSvgCaptionEvidence', () => {
  it('认带 caption 角色的可见图号文本，并核对期望图号', () => {
    const valid = svg(caption('图1'))
    expect(checkSvgCaptionEvidence(valid, { expectedFigureNumber: 1 })).toMatchObject({
      status: 'passed',
      evidence: 'visible-text',
      visibleCaptions: ['图1'],
      visibleFigureNumbers: [1],
      issues: [],
    })
    // 单个 caption 角色带额外 token 仍有效；tspan 文本并入图号。
    expect(checkSvgCaptionEvidence(svg(caption('<tspan>图1</tspan>').replace('data-dsh-role="caption"', 'data-dsh-role="caption leader"')), { expectedFigureNumber: 1 }).status).toBe('passed')
    expect(svgHasCaptionEvidence(svg(caption('图1')), { expectedFigureNumber: 1 })).toBe(true)
    expect(svgHasCaptionEvidence(svg(caption('图1')))).toBe(true)
    // 单引号属性、无 <svg> 根、仅 y/dx/dy 坐标与缺省字号分支。
    expect(checkSvgCaptionEvidence('<metadata data-dsh-caption=\'图1\'/><text data-dsh-role=\'caption\'>图1</text>', { expectedFigureNumber: 1 }).status).toBe('passed')
    expect(checkSvgCaptionEvidence('<metadata data-dsh-caption="图1"/>', { expectedFigureNumber: 1 }).issues.map(issue => issue.code)).toContain('caption-metadata-only')
    for (const body of [
      '<text y="90" font-size="4" data-dsh-role="caption">图1</text>',
      '<text x="50" y="90" dx="1" dy="1" data-dsh-role="caption">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" style=":x; font-size: 4">图1</text>',
      '<text x="50" y="90" font-size="4" data-dsh-role="caption" stroke="black" fill="none">图1</text>',
      '<text x="50" y="90" font-size="4" data-dsh-role="caption" fill="transparent">图1</text>',
      '<text x="50" font-size="4" data-dsh-role="caption">图1</text>',
    ]) {
      expect(checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1 }).status, body).not.toBe('not_assessed')
    }
    expect(checkSvgCaptionEvidence(svg('<text x="50" y="90" font-size="4" data-dsh-role="caption" fill="transparent">图1</text>'), { expectedFigureNumber: 1 }).status).toBe('failed')
    expect(checkSvgCaptionEvidence(svg('<text x="bad" y="50" data-dsh-role="caption">图1</text>'), { expectedFigureNumber: 1 }).status).toBe('passed')
  })

  it('多幅拼版页按可见图号范围核验，不把不同图号误判为重复', () => {
    const page = svg(`${caption('图1', ' x="25"')}${caption('图2', ' x="75"')}<metadata data-dsh-caption="图1"/><metadata data-dsh-caption="图2"/>`)
    expect(checkSvgCaptionEvidence(page)).toMatchObject({
      status: 'passed',
      visibleFigureNumbers: [1, 2],
    })
    expect(checkSvgCaptionEvidence(page, { expectedFigureNumber: 1 }).status).toBe('failed')
    expect(checkSvgCaptionEvidence(page, { expectedFigureNumbers: [1, 2] }).status).toBe('passed')
    const mismatch = checkSvgCaptionEvidence(page, { expectedFigureNumbers: [1, 3] })
    expect(mismatch.status).toBe('failed')
    expect(mismatch.issues.map(issue => issue.code)).toContain('caption-mismatch')
    const badMeta = svg(`${caption('图1')}<metadata data-dsh-caption="图2"/>`)
    expect(checkSvgCaptionEvidence(badMeta, { expectedFigureNumbers: [1] }).issues.map(issue => issue.code))
      .toContain('caption-metadata-mismatch')
    expect(checkSvgCaptionEvidence(svg(`${caption('图1')}<metadata data-dsh-caption="图2"/>`)).issues.map(issue => issue.code))
      .toContain('caption-metadata-mismatch')
    expect(() => checkSvgCaptionEvidence(page, { expectedFigureNumbers: [] })).toThrow(RangeError)
    expect(() => checkSvgCaptionEvidence(page, { expectedFigureNumbers: [0] })).toThrow(RangeError)
    // 不同文本解析为同一图号仍算重复。
    const sameNumber = svg(`${caption('图1', ' x="25"')}${caption('Fig. 1', ' x="75"')}`)
    expect(checkSvgCaptionEvidence(sameNumber).issues.map(issue => issue.code)).toContain('caption-duplicate')
  })

  it('拒绝期望图号不符（图1位置出现图99）', () => {
    const result = checkSvgCaptionEvidence(svg(caption('图99')), { expectedFigureNumber: 1 })
    expect(result.status).toBe('failed')
    expect(result.visibleFigureNumbers).toEqual([99])
    expect(result.issues.map(issue => issue.code)).toContain('caption-mismatch')
  })

  it('拒绝重复图号', () => {
    const duplicate = checkSvgCaptionEvidence(svg(`${caption('图1')}${caption('图1', ' x="30"')}`), { expectedFigureNumber: 1 })
    expect(duplicate.status).toBe('failed')
    expect(duplicate.issues.map(issue => issue.code)).toContain('caption-duplicate')
    const metadataDuplicate = checkSvgCaptionEvidence(
      svg(`<metadata data-dsh-caption="图1"/><metadata data-dsh-caption="图1"/>${caption('图1')}`),
      { expectedFigureNumber: 1 },
    )
    expect(metadataDuplicate.status).toBe('failed')
    expect(metadataDuplicate.issues.map(issue => issue.code)).toContain('caption-duplicate')
  })

  it('拒绝隐藏文字：属性、内联样式与祖先隐藏', () => {
    const hidden = [
      '<text x="50" y="90" data-dsh-role="caption" display="none">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" style="font-weight:bold; display: none !important">图1</text>',
      `<g style="visibility:hidden">${caption('图1')}</g>`,
      `<g fill="none">${caption('图1')}</g>`,
      '<g font-size="0"><text x="50" y="90" data-dsh-role="caption">图1</text></g>',
      '<text x="50" y="90" data-dsh-role="caption" opacity="0">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" fill-opacity="0.0">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" fill="none">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" font-size="0">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" font-size="0%">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" font-size="0em">图1</text>',
      '<g font-size="0"><text x="50" y="90" data-dsh-role="caption" style="font-size:inherit">图1</text></g>',
      '<text x="50" y="90" data-dsh-role="caption" transform="scale(0)">图1</text>',
      '<g transform="scale(0, 1)">' + caption('图1') + '</g>',
      '<text x="50" y="90" data-dsh-role="caption" transform="matrix(0,0,0,0,0,0)">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" transform="scale3d(0,1,1)">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" transform="matrix3d(0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1)">图1</text>',
      '<text x="50" y="90" data-dsh-role="caption" visibility="collapse">图1</text>',
    ]
    for (const body of hidden) {
      const result = checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1 })
      expect(result.status, body).toBe('failed')
      expect(result.visibleCaptions).toEqual([])
    }
    expect(checkSvgCaptionEvidence(svg('<text x="50" y="90" data-dsh-role="caption" style="display:block">图1</text>'), { expectedFigureNumber: 1 }).status).toBe('passed')
    expect(checkSvgCaptionEvidence(svg(`<g fill="none" stroke="black">${caption('图1')}</g>`), { expectedFigureNumber: 1 }).status).toBe('passed')
    expect(checkSvgCaptionEvidence(svg('<text x="50" y="90" data-dsh-role="caption" style="invalid">图1</text>'), { expectedFigureNumber: 1 }).status).toBe('passed')
  })

  it('拒绝隐藏 tspan、祖先与嵌入样式表隐藏的图号，并对复杂样式报未评估', () => {
    for (const body of [
      '<text x="50" y="90" font-size="4" data-dsh-role="caption"><tspan display="none">图1</tspan></text>',
      '<text x="50" y="90" font-size="4" data-dsh-role="caption"><tspan style="visibility:hidden">图1</tspan></text>',
      `<g display="none">${caption('图1')}</g>`,
      `<style>.hide{display:none}</style>${caption('图1', ' class="hide"')}`,
      `<style>#cap{font-size:0}</style>${caption('图1', ' id="cap"')}`,
      `<style>.cap{opacity:0}</style>${caption('图1', ' class="cap"')}`,
    ]) {
      const result = checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1 })
      expect(result.status, body).toBe('failed')
      expect(result.visibleCaptions, body).toEqual([])
    }
    const partial = checkSvgCaptionEvidence(
      svg('<text x="50" y="90" font-size="4" data-dsh-role="caption"><tspan>图</tspan><tspan display="none">1</tspan></text>'),
      { expectedFigureNumber: 1 },
    )
    expect(partial.status).toBe('failed')
    expect(partial.visibleCaptions).toEqual([])
    expect(partial.issues.map(issue => issue.code)).toContain('caption-hidden')

    const visibleStyle = checkSvgCaptionEvidence(
      svg(`<style>.cap{display:block;fill:black}</style>${caption('图1', ' class="cap"')}`),
      { expectedFigureNumber: 1 },
    )
    expect(visibleStyle).toMatchObject({ status: 'passed', visibleCaptions: ['图1'] })
    const overrideStyle = checkSvgCaptionEvidence(
      svg(`<style>.group{fill:none;visibility:hidden}text{fill:black;visibility:visible}</style><g class="group">${caption('图1')}</g>`),
      { expectedFigureNumber: 1 },
    )
    expect(overrideStyle.status).toBe('passed')

    for (const complexBody of [
      `<style>@media print{.cap{display:none}}</style>${caption('图1', ' class="cap"')}`,
      `<style>text[data-dsh-role=caption]{opacity:0}</style>${caption('图1')}`,
      '<text x="50" y="90" font-size="4" transform="scale(bad)" data-dsh-role="caption">图1</text>',
      '<text x="50" y="90" font-size="bad" data-dsh-role="caption">图1</text>',
      '<text x="50" y="90" font-size="4" transform="matrix(1,2)" data-dsh-role="caption">图1</text>',
      '<text x="50" y="90" font-size="4" transform="unknown(1)" data-dsh-role="caption">图1</text>',
      `<g transform="translate(bad)">${caption('图1')}</g>`,
    ]) {
      const complex = checkSvgCaptionEvidence(svg(complexBody), { expectedFigureNumber: 1 })
      expect(complex.status, complexBody).toBe('not_assessed')
      expect(complex.issues.map(issue => issue.code), complexBody).toContain('caption-visibility-unverified')
    }
  })

  it('不认空白、自闭合、注释与不参与渲染的定义块', () => {
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption">   </text>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption"/>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<!-- <text data-dsh-role="caption">图1</text> -->'))).toBe(false)
    for (const block of ['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker']) {
      expect(svgHasCaptionEvidence(svg(`<${block}><text data-dsh-role="caption">图1</text></${block}>`))).toBe(false)
    }
    // clipPath 块被单独取出用于裁切判定，不作为可见图号。
    expect(svgHasCaptionEvidence(svg('<clipPath id="c"><text>图1</text></clipPath>'))).toBe(false)
  })

  it('拒绝裁切图号：越出视口、clip-path 与外层变换', () => {
    const cases = [
      '<text x="-5" y="50" font-size="4" data-dsh-role="caption">图1</text>',
      '<text x="50" y="99" font-size="10" data-dsh-role="caption">图1</text>',
      '<text x="98" y="50" font-size="4" data-dsh-role="caption">图1</text>',
      '<text x="50" y="50" font-size="4" text-anchor="end" dx="60" dy="0" data-dsh-role="caption">图1</text>',
      `<clipPath id="c"><rect x="0" y="0" width="10" height="10"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`,
      `<clipPath id="c"><path d="M0 0h10v10H0z"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`,
      `<g clip-path="url(#missing)">${caption('图1')}</g>`,
      `<g transform="translate(-100,0)">${caption('图1')}</g>`,
    ]
    for (const body of cases) {
      const result = checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1 })
      expect(result.status, body).toBe('failed')
      expect(result.issues.map(issue => issue.code), body).toContain('caption-cropped')
    }
    // 完整落在裁切矩形内时通过；祖先变换在画面内也通过。
    const clipped = svg(`<clipPath id="c"><rect x="0" y="0" width="100" height="100"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`)
    expect(checkSvgCaptionEvidence(clipped, { expectedFigureNumber: 1 }).status).toBe('passed')
    const translated = svg(`<g transform="translate(5,5)">${caption('图1')}</g>`)
    expect(checkSvgCaptionEvidence(translated, { expectedFigureNumber: 1 }).status).toBe('passed')
    // 绝对长度单位按视口换算：根视口宽 100mm 等于 100 用户单位。
    const absolute = svg('<text x="50mm" y="40mm" text-anchor="middle" font-size="4mm" data-dsh-role="caption">图1</text>')
    expect(checkSvgCaptionEvidence(absolute, { expectedFigureNumber: 1 }).status).toBe('passed')
    // clip 矩形缺省 x/y 与缺宽高。
    const clipDefault = svg(`<clipPath id="c"><rect width="100" height="100"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`)
    expect(checkSvgCaptionEvidence(clipDefault, { expectedFigureNumber: 1 }).status).toBe('passed')
    const clipMissingSize = svg(`<clipPath id="c"><rect x="0" y="0"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`)
    expect(checkSvgCaptionEvidence(clipMissingSize, { expectedFigureNumber: 1 }).status).toBe('failed')
    const clipBadCoord = svg(`<clipPath id="c"><rect x="bad" y="bad" width="100" height="100"/></clipPath><g clip-path="url(#c)">${caption('图1')}</g>`)
    expect(checkSvgCaptionEvidence(clipBadCoord, { expectedFigureNumber: 1 }).status).toBe('passed')
  })

  it('覆盖视口解析与变换分支', () => {
    // 无 viewBox 时按 width/height 像素量测；超宽文本被裁切。
    const px = svg('<text x="1" y="20" font-size="4" data-dsh-role="caption">图1</text>', 'width="30px" height="30px"')
    expect(checkSvgCaptionEvidence(px, { expectedFigureNumber: 1 }).status).toBe('passed')
    // 无可用视口时跳过视口裁切，仅做结构核验。
    const unknown = svg(caption('图1'), '')
    expect(checkSvgCaptionEvidence(unknown, { expectedFigureNumber: 1 }).status).toBe('passed')
    // viewBox 非法时回落到 width/height。
    const badViewBox = svg(caption('图1'), 'width="100mm" height="100mm" viewBox="0 0 0 0"')
    expect(checkSvgCaptionEvidence(badViewBox, { expectedFigureNumber: 1 }).status).toBe('passed')
    // 矩阵、旋转、缩放与无法解析的变换项。
    const transforms = [
      `<g transform="matrix(1 0 0 1 0 0)">${caption('图1')}</g>`,
      `<g transform="rotate(0)">${caption('图1')}</g>`,
      `<g transform="scale(1)">${caption('图1')}</g>`,
      `<g transform="translate(0)">${caption('图1')}</g>`,
    ]
    for (const body of transforms) {
      expect(checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1 }).status, body).toBe('passed')
    }
    const nonFigure = '<text x="10" y="20" font-size="4">甲</text>'
    expect(checkSvgCaptionEvidence(svg(nonFigure), { expectedFigureNumber: 1 }).status).toBe('failed')
    // 无 width/height 的 viewBox、短矩阵参数、scale 双参、未知坐标单位。
    expect(checkSvgCaptionEvidence('<svg viewBox="0 0 100 100"><text x="50" y="50" data-dsh-role="caption">图1</text></svg>', { expectedFigureNumber: 1 }).status).toBe('passed')
    for (const body of [
      `<g transform="scale(1,1)">${caption('图1')}</g>`,
      `<g transform="translate(0,0)"><g></g><g/></g>${caption('图1')}`,
      `<g transform="scale(0.5)"><g clip-path="none">${caption('图1')}</g></g>`,
    ]) {
      expect(checkSvgCaptionEvidence(svg(body, 'width="100mm" height="100mm" viewBox="0 0 100 100"'), { expectedFigureNumber: 1 }).status, body).toBe('passed')
    }
    expect(checkSvgCaptionEvidence(
      svg(`<g transform="matrix(1 0 0 1)">${caption('图1')}</g>`, 'width="100mm" height="100mm" viewBox="0 0 100 100"'),
      { expectedFigureNumber: 1 },
    ).status).toBe('not_assessed')
  })

  it('拒绝非图号文字与图1A/1B 静默改号', () => {
    const nonCaption = checkSvgCaptionEvidence(svg('<text x="50" y="50" font-size="4">图1</text>'), { expectedFigureNumber: 1 })
    expect(nonCaption.status).toBe('failed')
    expect(nonCaption.issues.map(issue => issue.code)).toContain('caption-non-caption-text')
    for (const text of ['图注', '图1A', '图1B', '图1A/1B']) {
      const result = checkSvgCaptionEvidence(svg(caption(text)), { expectedFigureNumber: 1 })
      expect(result.status, text).toBe('failed')
      expect(result.issues.map(issue => issue.code), text).toContain('caption-invalid-text')
    }
    const both = checkSvgCaptionEvidence(svg(`${caption('图1')}<text x="50" y="20" font-size="4">图1</text>`), { expectedFigureNumber: 1 })
    expect(both.status).toBe('failed')
    expect(both.issues.map(issue => issue.code)).toContain('caption-non-caption-text')
  })

  it('拒绝纯 metadata；带图形证据的转路径图需绑定与最终图面复核', () => {
    const metadataOnly = checkSvgCaptionEvidence(svg('<metadata data-dsh-caption="图1"/>'), { expectedFigureNumber: 1 })
    expect(metadataOnly).toMatchObject({ status: 'failed', hasGraphicContent: false })
    expect(metadataOnly.issues.map(issue => issue.code)).toContain('caption-metadata-only')
    expect(checkSvgCaptionEvidence(svg('<metadata data-dsh-caption=""/>'), { expectedFigureNumber: 1 }).issues.map(issue => issue.code))
      .toContain('caption-missing')
    expect(checkSvgCaptionEvidence(svg('<metadata name="other"/>'), { expectedFigureNumber: 1 }).issues.map(issue => issue.code))
      .toContain('caption-missing')

    const outlined = svg('<metadata data-dsh-caption="图1"/><path d="M10 10h5v5h-5z"/>')
    expect(checkSvgCaptionEvidence(outlined, { expectedFigureNumber: 1 })).toMatchObject({
      status: 'not_assessed',
      hasGraphicContent: true,
    })
    expect(checkSvgCaptionEvidence(outlined, {
      expectedFigureNumber: 1,
      captionBinding: { figureNumber: 1, finalReviewPassed: false },
    }).status).toBe('not_assessed')
    expect(checkSvgCaptionEvidence(outlined, {
      expectedFigureNumber: 1,
      captionBinding: { figureNumber: 1, finalReviewPassed: true, reference: 'figure_review@x' },
    })).toMatchObject({ status: 'passed', evidence: 'outlined-binding' })
    expect(checkSvgCaptionEvidence(outlined, {
      expectedFigureNumber: 1,
      captionBinding: { figureNumber: 2, finalReviewPassed: true },
    }).status).toBe('failed')

    const mismatch = svg('<metadata data-dsh-caption="图9"/><path d="M10 10h5v5h-5z"/>')
    expect(checkSvgCaptionEvidence(mismatch, { expectedFigureNumber: 1 }).issues.map(issue => issue.code))
      .toContain('caption-metadata-mismatch')
    const metadataWithVisible = svg(`<metadata data-dsh-caption="图1"/>${caption('图1')}`)
    expect(checkSvgCaptionEvidence(metadataWithVisible, { expectedFigureNumber: 1 }).status).toBe('passed')
  })

  it('captionInImage 只表达来源声明，不单独放行', () => {
    const declared = checkSvgCaptionEvidence(svg('<rect width="10" height="10"/>'), {
      expectedFigureNumber: 1,
      captionInImage: true,
    })
    expect(declared.status).toBe('not_assessed')
    expect(declared.issues.map(issue => issue.code)).toContain('caption-declaration-unverified')
    expect(checkSvgCaptionEvidence(svg(caption('图1')), {
      expectedFigureNumber: 1,
      captionInImage: true,
    }).status).toBe('passed')
  })

  it('图号由文档承载时禁止图内重复绘制', () => {
    const blank = svg('<path d="M0 0h1v1H0z"/>')
    expect(checkSvgCaptionEvidence(blank, { expectedFigureNumber: 1, documentCarriesCaption: true }))
      .toMatchObject({ status: 'passed', evidence: 'document' })
    for (const body of [
      caption('图1'),
      '<metadata data-dsh-caption="图1"/><path d="M0 0h1v1H0z"/>',
      '<text x="50" y="90" data-dsh-role="caption" display="none">图1</text>',
    ]) {
      const result = checkSvgCaptionEvidence(svg(body), { expectedFigureNumber: 1, documentCarriesCaption: true })
      expect(result.status, body).toBe('failed')
      expect(result.issues.map(issue => issue.code), body).toContain('caption-document-duplicate')
    }
    expect(checkSvgCaptionEvidence(blank, {
      expectedFigureNumber: 1,
      documentCarriesCaption: true,
      captionInImage: true,
    }).status).toBe('failed')
  })

  it('期望图号必须为正整数', () => {
    expect(() => checkSvgCaptionEvidence(svg(''), { expectedFigureNumber: 0 })).toThrow(RangeError)
    expect(() => checkDeclaredCaptionEvidence({ expectedFigureNumber: 1.5 })).toThrow(RangeError)
  })
})

describe('checkDeclaredCaptionEvidence', () => {
  it('位图未声明或仅声明来源时记未评估', () => {
    expect(checkDeclaredCaptionEvidence({ expectedFigureNumber: 1 })).toMatchObject({
      status: 'not_assessed',
      issues: [{ code: 'caption-declaration-missing' }],
    })
    expect(checkDeclaredCaptionEvidence({ expectedFigureNumber: 1, captionInImage: true })).toMatchObject({
      status: 'not_assessed',
      issues: [{ code: 'caption-declaration-unverified' }],
    })
    // 期望图号文本可覆盖。
    expect(checkDeclaredCaptionEvidence({ expectedFigureNumber: 1, expectedCaption: '图1', captionInImage: true }).issues[0]?.message)
      .toContain('图1')
  })

  it('绑定图号与最终图面复核同时成立时放行', () => {
    expect(checkDeclaredCaptionEvidence({
      expectedFigureNumber: 1,
      captionInImage: true,
      captionBinding: { figureNumber: 1, finalReviewPassed: true },
    })).toMatchObject({ status: 'passed', evidence: 'declaration-binding' })
    expect(checkDeclaredCaptionEvidence({
      expectedFigureNumber: 1,
      captionBinding: { figureNumber: 2, finalReviewPassed: true },
    })).toMatchObject({ status: 'failed' })
  })

  it('文档承载图号时不接受图内声明', () => {
    expect(checkDeclaredCaptionEvidence({
      expectedFigureNumber: 1,
      documentCarriesCaption: true,
    })).toMatchObject({ status: 'passed', evidence: 'document' })
    expect(checkDeclaredCaptionEvidence({
      expectedFigureNumber: 1,
      documentCarriesCaption: true,
      captionInImage: true,
    }).issues.map(issue => issue.code)).toContain('caption-document-duplicate')
  })
})
