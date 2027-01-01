import { describe, expect, it } from 'vitest'
import { checkFigureDelivery } from '../src/figure/delivery-review.ts'
import type { DeliveryReviewOptions } from '../src/figure/delivery-review.ts'

/** 包一张最小 SVG；画布尺寸按用例给出。 */
function svg(body: string, width = '100mm', height = '100mm', viewBox = '0 0 100 100'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">${body}</svg>`
}

describe('checkFigureDelivery', () => {
  it('位图容器不直接等同照片：无内容证据时报未评估的容器发现', () => {
    const findings = checkFigureDelivery(svg('<image href="photo.png" width="10" height="10"/>'))
    expect(findings.map(finding => finding.check)).toContain('figure-raster-container')
    expect(findings.some(finding => finding.check === 'figure-photo')).toBe(false)
    expect(findings.find(finding => finding.check === 'figure-raster-container')?.notAssessed).toBe(true)
  })

  it('明确内容证据为照片时按申请类型给出 figure-photo，线稿不报', () => {
    const photoSvg = svg('<image href="photo.png" width="10" height="10"/>')
    const photo = checkFigureDelivery(photoSvg, {
      patentType: 'utility_model',
      figureContent: { content: 'structure', source: 'photo', purpose: '整体结构图' },
    }).find(finding => finding.check === 'figure-photo')
    expect(photo?.notAssessed).toBeUndefined()
    expect(photo?.advisory).toBeUndefined()
    expect(photo?.message).toContain('形状、构造')

    const lineArt = checkFigureDelivery(photoSvg, {
      patentType: 'utility_model',
      figureContent: { content: 'structure', source: 'line-art', purpose: '整体结构图' },
    })
    expect(lineArt).toEqual([])
  })

  it('横向图纸给出 figure-orientation', () => {
    const findings = checkFigureDelivery(svg('<rect x="10" y="10" width="20" height="20"/>', '120mm', '40mm', '0 0 120 40'))
    expect(findings.map(finding => finding.check)).toContain('figure-orientation')
    expect(findings.find(finding => finding.check === 'figure-orientation')?.message).toContain('竖向')
  })

  it('覆盖整幅图纸的闭合轮廓给出 figure-frame', () => {
    const findings = checkFigureDelivery(svg('<rect x="1" y="1" width="98" height="98" fill="none" stroke="#000"/>'))
    expect(findings.map(finding => finding.check)).toContain('figure-frame')
  })

  it('整幅白底填充矩形与裁剪矩形不算图框', () => {
    const findings = checkFigureDelivery([
      '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="140mm" viewBox="0 0 100 140">',
      '<rect x="0" y="0" width="100" height="140" fill="#ffffff"/>',
      '<clipPath id="plot-clip"><rect x="0" y="10" width="100" height="120"/></clipPath>',
      '<polygon points="20,20 80,20 80,80 20,80" fill="none" stroke="#000"/>',
      '</svg>',
    ].join(''))
    expect(findings.map(finding => finding.check)).not.toContain('figure-frame')
  })

  it('图面词语复用既有用词规则', () => {
    const findings = checkFigureDelivery(svg('<text x="10" y="10">controller</text>'))
    expect(findings.map(finding => finding.check)).toContain('figure-wording')
  })

  it('画布尺寸缺失时跳横向与外框判据', () => {
    expect(checkFigureDelivery('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="1" y="1" width="9" height="9"/></svg>'))
      .toEqual([])
  })

  it('竖向、无位图、无外框、纯中文标号时无发现', () => {
    expect(checkFigureDelivery(svg([
      '<polygon points="20,20 80,20 80,80 20,80" fill="none" stroke="#000"/>',
      '<text x="50" y="50">1</text>',
    ].join('')))).toEqual([])
  })

  it('图形正下方的落版图号不报 figure-wording', () => {
    const findings = checkFigureDelivery(svg([
      '<rect x="10" y="10" width="40" height="70" fill="none" stroke="#000"/>',
      '<text x="30" y="90" data-dsh-role="caption">图1</text>',
    ].join('')))
    expect(findings.filter(finding => finding.check === 'figure-wording')).toEqual([])
  })

  it('弧线弯到图号基线以下时不再豁免图号', () => {
    // 弦只看端点（y=40），弧的真实最低点在 y=70；图号基线 60 落在弧内。
    // 不展平曲线时底边被低估成 40，图号会被错误地当成「在图形正下方」而豁免。
    const findings = checkFigureDelivery(svg([
      '<path d="M 20 40 A 30 30 0 0 0 80 40" fill="none" stroke="#000"/>',
      '<text x="50" y="60" data-dsh-role="caption">图1</text>',
    ].join('')))
    expect(findings.find(finding => finding.check === 'figure-wording')?.message).toContain('"图1" 是图号')
  })

  it('基线落在墨迹内的图号仍报 figure-wording', () => {
    const findings = checkFigureDelivery(svg([
      '<rect x="10" y="10" width="40" height="70" fill="none" stroke="#000"/>',
      '<text x="30" y="40" data-dsh-role="caption">图1</text>',
    ].join('')))
    expect(findings.find(finding => finding.check === 'figure-wording')?.message).toContain('"图1" 是图号')
  })

  it('没有角色的图号即使在图形下方也报 figure-wording', () => {
    const findings = checkFigureDelivery(svg([
      '<rect x="10" y="10" width="40" height="70" fill="none" stroke="#000"/>',
      '<text x="30" y="90">图1</text>',
    ].join('')))
    expect(findings.find(finding => finding.check === 'figure-wording')?.message).toContain('"图1" 是图号')
  })

  it('页码节点不参与用语检查，图内标号规则仍在', () => {
    const findings = checkFigureDelivery(svg([
      '<rect x="10" y="10" width="40" height="40" fill="none" stroke="#000"/>',
      '<text x="30" y="30">controller</text>',
      '<text x="30" y="90" data-dsh-role="sheet-number">注：见正文</text>',
    ].join('')))
    const wording = findings.filter(finding => finding.check === 'figure-wording')
    expect(wording).toHaveLength(1)
    expect(wording[0]?.message).toContain('controller')
    expect(wording.some(finding => finding.message.includes('注：见正文'))).toBe(false)
  })

  it('视图名角色整段退出用语检查：剖视图名不是非必需注释', () => {
    const findings = checkFigureDelivery(svg([
      '<polygon points="20,20 80,20 80,80 20,80" fill="none" stroke="#000"/>',
      '<text x="50" y="12" data-dsh-role="view-name">注：A-A</text>',
      '<text x="50" y="50">1</text>',
    ].join('')))
    expect(findings.filter(finding => finding.check === 'figure-wording')).toEqual([])
  })

  it('没有其他墨迹时不豁免图号', () => {
    const findings = checkFigureDelivery(svg('<text x="30" y="90" data-dsh-role="caption">图1</text>'))
    expect(findings.find(finding => finding.check === 'figure-wording')?.message).toContain('"图1" 是图号')
  })

  it('图号角色不从父组继承', () => {
    const findings = checkFigureDelivery(svg([
      '<rect x="10" y="10" width="40" height="70" fill="none" stroke="#000"/>',
      '<g data-dsh-role="caption"><text x="30" y="90">图1</text></g>',
    ].join('')))
    expect(findings.find(finding => finding.check === 'figure-wording')?.message).toContain('"图1" 是图号')
  })
})

describe('checkFigureDelivery：申请类型与目标法域口径', () => {
  it('实用新型下照片为阻断级，发明下为提示级，确认例外后放行', () => {
    const photo = svg('<image href="photo.png" width="10" height="10"/>')
    const content = { content: 'structure' as const, source: 'photo' as const, purpose: '整体结构图' }
    const model = checkFigureDelivery(photo, { patentType: 'utility_model', figureContent: content })
      .find(finding => finding.check === 'figure-photo')
    expect(model?.advisory).toBeUndefined()
    expect(model?.message).toContain('形状、构造')
    const invention = checkFigureDelivery(photo, { patentType: 'invention', figureContent: content })
      .find(finding => finding.check === 'figure-photo')
    expect(invention?.advisory).toBe(true)
    const exception = checkFigureDelivery(photo, {
      patentType: 'utility_model',
      figureContent: { ...content, photoExceptionConfirmed: true },
    }).find(finding => finding.check === 'figure-photo')
    expect(exception?.advisory).toBe(true)
    expect(exception?.message).toContain('照片例外')
  })

  it('横向提示：中国法域给图顶朝左指引且阻断，pct 降为提示', () => {
    const landscape = svg('<rect x="10" y="10" width="20" height="20"/>', '120mm', '40mm', '0 0 120 40')
    const cnipa = checkFigureDelivery(landscape, { office: 'cnipa' }).find(finding => finding.check === 'figure-orientation')
    expect(cnipa?.advisory).toBeUndefined()
    expect(cnipa?.message).toContain('图顶朝左')
    const pct = checkFigureDelivery(landscape, { office: 'pct' }).find(finding => finding.check === 'figure-orientation')
    expect(pct?.advisory).toBe(true)
    expect(pct?.message).not.toContain('图顶朝左')
  })
})

describe('checkFigureDelivery · 位图容器的语法语境', () => {
  const photo: DeliveryReviewOptions = {
    patentType: 'utility_model',
    figureContent: { content: 'structure', source: 'photo', purpose: '整体结构图' },
  }
  const rect = '<rect x="10" y="10" width="20" height="20" fill="none" stroke="#000"/>'

  /** 只取位图与照片相关的发现。 */
  function imageFindings(body: string, options: DeliveryReviewOptions = photo) {
    return checkFigureDelivery(svg(body), options)
      .filter(finding => finding.check === 'figure-photo' || finding.check === 'figure-raster-container')
  }

  it('注释、CDATA 与脚本文本里的 <image> 不触发照片或位图发现', () => {
    const bodies = [
      `<!-- <image href="photo.png"/> -->${rect}`,
      `<![CDATA[<image href="photo.png"/>]]>${rect}`,
      `<style>a { content: '<image href="photo.png"/>' }</style>${rect}`,
      `<script>var s = '<image href="photo.png"/>'</script>${rect}`,
      `<metadata><image href="photo.png"/></metadata>${rect}`,
      `<title><image href="photo.png"/></title>${rect}`,
      `<desc><image href="photo.png"/></desc>${rect}`,
    ]
    for (const body of bodies) expect(imageFindings(body)).toEqual([])
  })

  it('defs 里未被 use 引用的 <image> 不触发发现', () => {
    const bodies = [
      `<defs><image id="img" href="photo.png"/></defs>${rect}`,
      `<defs><image href="photo.png"/></defs>${rect}`,
      `<defs><symbol><image href="photo.png"/></symbol></defs>${rect}`,
      `<defs><g id="g1"><image id="img" href="photo.png"/></g></defs>${rect}`,
      `<defs><g id="g2"><use href="#img"/></g><image id="img" href="photo.png"/></defs>${rect}`,
      `<defs><use href="#img"/><image id="img" href="photo.png"/></defs>${rect}`,
      `<metadata><use href="#img"/></metadata><defs><image id="img" href="photo.png"/></defs>${rect}`,
      `<defs><image id="img" href="photo.png"/></defs><use/>${rect}`,
      `<defs><use/><image id="img" href="photo.png"/></defs>${rect}`,
      `<defs><g id="g1"><use href="#g2"/><use href="#g3"/></g><g id="g2"/><g id="g3"><image href="photo.png"/></g></defs>${rect}`,
    ]
    for (const body of bodies) expect(imageFindings(body)).toEqual([])
  })

  it('defs 与 symbol 里被 use 引用的 <image> 仍按渲染处理', () => {
    const bodies = [
      `<defs><g id="g1"><image href="photo.png"/></g></defs><use href="#g1"/>${rect}`,
      `<defs><g id="g1"><image href="photo.png"/></g></defs><use href="#g1"/><use href="#g1"/>${rect}`,
      `<defs><symbol id="s1"><image href="photo.png"/></symbol><g id="g1"><use href="#s1"/></g></defs><use href="#g1"/>${rect}`,
      `<defs><g id="g1"><IMAGE href="photo.png"/></g></defs><use xlink:href="#g1"/>${rect}`,
    ]
    for (const body of bodies) {
      const findings = imageFindings(body)
      expect(findings.map(finding => finding.check)).toEqual(['figure-photo'])
      expect(findings[0]?.advisory).toBeUndefined()
    }
  })

  it('引用无法解析时报未评估的位图容器，不给照片阻断', () => {
    const bodies = [
      `<pattern id="p1"><image href="photo.png"/></pattern>${rect}`,
      `<switch><image href="photo.png"/></switch>${rect}`,
      `<foreignObject><image href="photo.png"/></foreignObject>${rect}`,
      `<defs><image id="img" href="photo.png"/></defs><use href="other.svg#x"/>${rect}`,
      `<defs><image id="img" href="photo.png"/></defs><switch><use href="#img"/></switch>${rect}`,
    ]
    for (const body of bodies) {
      const findings = imageFindings(body)
      expect(findings.map(finding => finding.check)).toEqual(['figure-raster-container'])
      expect(findings[0]?.notAssessed).toBe(true)
    }
  })
})
