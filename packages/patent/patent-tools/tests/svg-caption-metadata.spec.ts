import { describe, expect, it } from 'vitest'
import {
  captionMetadataElement,
  captionMetadataValues,
  findCaptionMetadata,
  insertCaptionMetadata,
  stripCaptionEvidence,
  stripCaptionMetadata,
  stripOutlinedCaption,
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

  it('读取全部图号 metadata 并解码实体', () => {
    expect(captionMetadataValues('<svg><metadata data-dsh-caption="图1"/><metadata data-dsh-caption=\'图2\'/><metadata data-dsh-caption=" " /></svg>'))
      .toEqual(['图1', '图2'])
    expect(captionMetadataValues('<svg><metadata data-dsh-caption="Fig.&amp;1"/></svg>')).toEqual(['Fig.&1'])
    expect(captionMetadataValues(ROOT)).toEqual([])
  })

  it('删除转路径图号轮廓并保留其它带标签路径', () => {
    const svg = `${ROOT}<metadata data-dsh-caption="图1"/><path aria-label="图1" d="M0 0"/><path aria-label="壳体" d="M1 1"/><path d="M2 2"/></svg>`
    expect(stripOutlinedCaption(svg)).not.toContain('aria-label="图1"')
    expect(stripOutlinedCaption(svg)).toContain('aria-label="壳体"')
    expect(stripOutlinedCaption(svg)).toContain('d="M2 2"')
    expect(stripOutlinedCaption(`${ROOT}<path aria-label="图1"/></svg>`)).toContain('aria-label="图1"')
    expect(stripCaptionEvidence(
      `${ROOT}<metadata data-dsh-caption="图1"/><text data-dsh-role="caption">图1</text><path aria-label='图1' d="M0 0"/><path d="M1 1"/></svg>`,
    )).toBe(`${ROOT}<path d="M1 1"/></svg>`)
  })
})

describe('svg-caption-metadata · 注释与词法', () => {
  it('注释里的 metadata 不算图号证据，注释原文保持不变', () => {
    const svg = `${ROOT}<!-- <metadata data-dsh-caption="图9"/> --><rect width="10" height="10"/></svg>`
    expect(findCaptionMetadata(svg)).toBeUndefined()
    expect(captionMetadataValues(svg)).toEqual([])
    expect(stripCaptionMetadata(svg)).toBe(svg)
  })

  it('注释与真实证据并存时只认真实元素', () => {
    const svg = `${ROOT}<!-- <metadata data-dsh-caption="图9"/> --><metadata data-dsh-caption="图1"/></svg>`
    expect(findCaptionMetadata(svg)).toBe('<metadata data-dsh-caption="图1"/>')
    expect(captionMetadataValues(svg)).toEqual(['图1'])
    expect(stripCaptionMetadata(svg)).toBe(`${ROOT}<!-- <metadata data-dsh-caption="图9"/> --></svg>`)
  })

  it('普通元素上的同名属性不算图号证据', () => {
    const svg = `${ROOT}<g data-dsh-caption="图9"/></svg>`
    expect(findCaptionMetadata(svg)).toBeUndefined()
    expect(captionMetadataValues(svg)).toEqual([])
    expect(stripCaptionMetadata(svg)).toBe(svg)
  })

  it('属性值里的 > 与注释样文本不打断标签', () => {
    const svg = `${ROOT}<metadata data-note="a>b" data-title="<!-- <metadata/>" data-dsh-caption="图1"/></svg>`
    expect(findCaptionMetadata(svg)).toBe('<metadata data-note="a>b" data-title="<!-- <metadata/>" data-dsh-caption="图1"/>')
    expect(captionMetadataValues(svg)).toEqual(['图1'])
  })

  it('成对证据元素的内容按深度配对，注释里的闭标签不算结束', () => {
    const svg = `${ROOT}<metadata data-dsh-caption="图1"><title>说明<!-- </metadata> --></title></metadata></svg>`
    expect(captionMetadataValues(svg)).toEqual(['图1'])
    expect(stripCaptionMetadata(svg)).toBe(`${ROOT}</svg>`)
  })

  it('未闭合的证据元素不算证据', () => {
    const svg = `${ROOT}<metadata data-dsh-caption="图9"></svg>`
    expect(findCaptionMetadata(svg)).toBeUndefined()
    expect(captionMetadataValues(svg)).toEqual([])
    expect(stripCaptionMetadata(svg)).toBe(svg)
  })

  it('嵌套的证据元素随外层一并删除', () => {
    const svg = `${ROOT}<metadata data-dsh-caption="图1"><metadata data-dsh-caption="图2"/></metadata><rect/></svg>`
    expect(stripCaptionMetadata(svg)).toBe(`${ROOT}<rect/></svg>`)
  })
})
