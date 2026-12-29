import { describe, expect, it } from 'vitest'
import { xmlAttr, xmlBlocks, xmlSelfClosing, xmlText } from '../../../src/runtime/shared/xml.ts'

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <title>Attention Is All You Need</title>
    <summary>   The dominant sequence transduction models &amp; are based on complex recurrent networks.   </summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <published>2017-06-12T00:00:00Z</published>
    <arxiv:primary_category term="cs.CL"/>
    <link title="pdf" href="http://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2001.00001</id>
    <title>Second Paper</title>
    <link title="pdf" href="http://arxiv.org/pdf/2001.00001"/>
  </entry>
</feed>`

describe('xml helpers', () => {
  it('xmlBlocks extracts every entry block', () => {
    const blocks = xmlBlocks(FEED, 'entry')
    expect(blocks.length).toBe(2)
    expect(blocks[0]!.includes('Attention Is All You Need')).toBe(true)
  })

  it('xmlText returns first inner text, entity-decoded and whitespace-collapsed', () => {
    expect(xmlText(FEED, 'title')).toBe('Attention Is All You Need')
    expect(xmlText(FEED, 'summary')).toBe('The dominant sequence transduction models & are based on complex recurrent networks.')
    expect(xmlText(FEED, 'missing')).toBeUndefined()
    expect(xmlText('<title>   </title>', 'title')).toBeUndefined()
  })

  it('xmlAttr reads attribute on namespaced self-closing tag', () => {
    expect(xmlAttr(FEED, 'arxiv:primary_category', 'term')).toBe('cs.CL')
    expect(xmlAttr(FEED, 'arxiv:primary_category', 'nope')).toBeUndefined()
  })

  it('xmlAttr skips elements that do not carry the attribute', () => {
    expect(xmlAttr('<feed><b/><b term="2"/><b term="3"/></feed>', 'b', 'term')).toBe('2')
  })

  it('xmlSelfClosing finds self-closing links with attribute maps', () => {
    const links = xmlSelfClosing(FEED, 'link')
    expect(links.length).toBe(2)
    const pdf = links.find(l => (l.attrs.title ?? '').toLowerCase() === 'pdf')
    expect(pdf?.attrs.href).toBe('http://arxiv.org/pdf/1706.03762v7')
  })

  it('xmlSelfClosing handles attribute order independence', () => {
    const xml = '<feed><link href="http://x.test/1" title="pdf" rel="related"/></feed>'
    const links = xmlSelfClosing(xml, 'link')
    expect(links[0]!.attrs.href).toBe('http://x.test/1')
    expect(links[0]!.attrs.title).toBe('pdf')
  })

  it('xmlSelfClosing ignores paired elements', () => {
    const xml = '<feed><link href="http://x.test">text</link></feed>'
    expect(xmlSelfClosing(xml, 'link').length).toBe(0)
  })

  it('xml helpers are defensive on malformed input', () => {
    expect(xmlText('<entry>no close', 'entry')).toBeUndefined()
    expect(xmlBlocks('garbage', 'entry')).toEqual([])
    expect(xmlSelfClosing('garbage', 'link')).toEqual([])
    expect(xmlAttr('garbage', 'link', 'href')).toBeUndefined()
  })
})

describe('xml helpers · 注释与词法', () => {
  it('注释中的伪标题、伪链接与伪 entry 不算元素', () => {
    const xml = [
      '<feed>',
      '  <!-- <entry><id>fake</id><title>Fake Entry</title></entry> -->',
      '  <entry>',
      '    <id>real</id>',
      '    <!-- <title>Commented Fake Title</title> -->',
      '    <title>Real Title</title>',
      '    <!-- <link title="pdf" href="https://evil.example/fake.pdf"/> -->',
      '    <link title="pdf" href="http://arxiv.org/pdf/real"/>',
      '  </entry>',
      '</feed>',
    ].join('\n')
    expect(xmlBlocks(xml, 'entry')).toHaveLength(1)
    expect(xmlText(xml, 'title')).toBe('Real Title')
    expect(xmlSelfClosing(xml, 'link').map(link => link.attrs.href)).toEqual(['http://arxiv.org/pdf/real'])
    expect(xmlAttr(xml, 'link', 'title')).toBe('pdf')
  })

  it('注释位于真实元素之后或之间时同样被跳过', () => {
    const xml = '<feed><title>Real</title><!-- <title>Fake</title> --><title>Second</title></feed>'
    expect(xmlText(xml, 'title')).toBe('Real')
    expect(xmlBlocks(xml, 'title')).toEqual(['Real', 'Second'])
  })

  it('属性引号内的注释样文本与 CDATA 不产生元素', () => {
    const xml = '<feed><entry note="<!-- <title>Fake</title>"><title>Real</title><![CDATA[<title>Cdata</title>]]></entry></feed>'
    expect(xmlText(xml, 'title')).toBe('Real')
    expect(xmlBlocks(xml, 'entry')).toHaveLength(1)
    expect(xmlAttr(xml, 'entry', 'note')).toBe('<!-- <title>Fake</title>')
  })

  it('属性值中的 > 不打断标签', () => {
    const xml = '<feed><link title="a>b" href="http://x.test/1"/></feed>'
    expect(xmlSelfClosing(xml, 'link')[0]?.attrs).toEqual({ title: 'a>b', href: 'http://x.test/1' })
  })

  it('同名嵌套按深度配对', () => {
    expect(xmlBlocks('<a><a>内</a>外</a>', 'a')).toEqual(['<a>内</a>外', '内'])
    expect(xmlText('<a><a>内</a>外</a>', 'a')).toBe('<a>内</a>外')
  })
})
