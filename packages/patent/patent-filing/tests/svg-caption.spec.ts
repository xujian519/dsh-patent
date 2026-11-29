import { describe, expect, it } from 'vitest'
import { svgHasCaptionEvidence } from '../src/filing/svg-caption.ts'

/** 最小 SVG 外壳：证据检查只看内部元素。 */
function svg(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm">${body}</svg>`
}

describe('svgHasCaptionEvidence', () => {
  it('认带 caption 角色的可见图号文本', () => {
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption">图1</text>'))).toBe(true)
    expect(svgHasCaptionEvidence(svg('<text x="1" data-dsh-role="caption" y="2"><tspan>图1</tspan></text>'))).toBe(true)
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption leader">图1</text>'))).toBe(true)
  })

  it('认非空的 data-dsh-caption，忽略空值与空白', () => {
    expect(svgHasCaptionEvidence(svg('<metadata data-dsh-caption="图1"/>'))).toBe(true)
    expect(svgHasCaptionEvidence(svg("<metadata data-dsh-caption='图1'></metadata>"))).toBe(true)
    expect(svgHasCaptionEvidence(svg('<metadata data-dsh-caption="图1"><x/></metadata>'))).toBe(true)
    expect(svgHasCaptionEvidence(svg('<metadata data-dsh-caption=""/>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<metadata data-dsh-caption="  "/>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<metadata name="other"/>'))).toBe(false)
  })

  it('不认无 caption 角色、空文本或自闭合的 text', () => {
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="label">图1</text>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<text>图1</text>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption">   </text>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<text data-dsh-role="caption"/>'))).toBe(false)
  })

  it('不认注释与不参与渲染的定义块里的图号', () => {
    expect(svgHasCaptionEvidence(svg('<!-- <text data-dsh-role="caption">图1</text> -->'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<!-- <metadata data-dsh-caption="图1"/> -->'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<defs><text data-dsh-role="caption">图1</text></defs>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<symbol><text data-dsh-role="caption">图1</text></symbol>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<clipPath><text data-dsh-role="caption">图1</text></clipPath>'))).toBe(false)
    expect(svgHasCaptionEvidence(svg('<mask><text data-dsh-role="caption">图1</text></mask>'))).toBe(false)
  })

  it('注释外的证据仍被认出', () => {
    expect(svgHasCaptionEvidence(svg('<!-- 说明 --><text data-dsh-role="caption">图2</text>'))).toBe(true)
  })
})
