import { describe, expect, it } from 'vitest'
import {
  captionMetadataElement,
  findCaptionMetadata,
  insertCaptionMetadata,
  stripCaptionMetadata,
} from '../src/figure/svg-caption-metadata.ts'

/** 带根元素的 SVG 外壳。 */
const ROOT = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm">'

describe('svg-caption-metadata', () => {
  it('构造自闭合证据元素', () => {
    expect(captionMetadataElement('图1')).toBe('<metadata data-dsh-caption="图1"/>')
  })

  it('找出第一枚证据，自闭合与成对写法都认', () => {
    expect(findCaptionMetadata(`${ROOT}<metadata data-dsh-caption="图1"/></svg>`))
      .toBe('<metadata data-dsh-caption="图1"/>')
    expect(findCaptionMetadata(`${ROOT}<metadata x="1" data-dsh-caption='图2'>说明</metadata></svg>`))
      .toBe("<metadata x=\"1\" data-dsh-caption='图2'>说明</metadata>")
    expect(findCaptionMetadata(`${ROOT}<metadata name="other"/></svg>`)).toBeUndefined()
  })

  it('删除全部证据元素，保留其它 metadata', () => {
    const stripped = stripCaptionMetadata(
      `${ROOT}<metadata name="keep"/><metadata data-dsh-caption="图1"/><metadata data-dsh-caption="图2"></metadata></svg>`,
    )
    expect(stripped).toContain('<metadata name="keep"/>')
    expect(stripped).not.toContain('data-dsh-caption')
    expect(stripCaptionMetadata(`${ROOT}</svg>`)).toBe(`${ROOT}</svg>`)
  })

  it('把元素插到根开标签之后，缺根元素时报错', () => {
    expect(insertCaptionMetadata(`${ROOT}<g/></svg>`, '<metadata data-dsh-caption="图1"/>'))
      .toBe(`${ROOT}\n  <metadata data-dsh-caption="图1"/><g/></svg>`)
    expect(() => insertCaptionMetadata('<g/>', '<metadata data-dsh-caption="图1"/>')).toThrow(/缺少 <svg> 根元素/)
  })
})
