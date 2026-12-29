import { describe, expect, it } from 'vitest'
import { parseMarkupElements, scanMarkup, textWithoutMarkup } from '../src/markup-scan.ts'
import type { MarkupTagToken } from '../src/markup-scan.ts'

/** 词法单元的种类序列。 */
function kinds(source: string): string[] {
  return scanMarkup(source).map(token => token.kind)
}

/** 全部标签单元。 */
function tags(source: string): MarkupTagToken[] {
  return scanMarkup(source).filter(
    (token): token is MarkupTagToken => token.kind === 'start' || token.kind === 'empty' || token.kind === 'end',
  )
}

/** 第 index 个标签单元的属性表。 */
function tagAttributes(source: string, index = 0): Record<string, string> {
  const tag = tags(source)[index]
  if (tag === undefined) throw new Error(`no tag at ${String(index)}`)
  return { ...tag.attributes }
}

/** 第 index 个文本或 CDATA 单元的内容。 */
function content(source: string, index = 0): string {
  const token = scanMarkup(source)[index]
  if (token === undefined || !('contentStart' in token)) throw new Error(`no text token at ${String(index)}`)
  return source.slice(token.contentStart, token.contentEnd)
}

describe('scanMarkup · 标签与文本', () => {
  it('切分文本、开始、结束与自闭合标签并保留范围', () => {
    const source = 'a<b c="d">e</b >f<g/>'
    expect(scanMarkup(source).map(token => `${token.kind}:${source.slice(token.start, token.end)}`)).toEqual([
      'text:a',
      'start:<b c="d">',
      'text:e',
      'end:</b >',
      'text:f',
      'empty:<g/>',
    ])
    expect(content(source, 2)).toBe('e')
  })

  it('属性按引号状态解析，引号内的 > 与注释样文本不结束标签', () => {
    const source = '<a data-note="a>b" title=\'c>d\' n=1 flag data-x="<!-- <b/> -->">'
    expect(kinds(source)).toEqual(['start'])
    expect(tagAttributes(source)).toEqual({
      'data-note': 'a>b',
      title: 'c>d',
      n: '1',
      flag: '',
      'data-x': '<!-- <b/> -->',
    })
  })

  it('属性名、等号与值之间允许空白', () => {
    const source = '<a b = "c" d= \'e\' f =g h =\'\' />'
    expect(tagAttributes(source)).toEqual({ b: 'c', d: 'e', f: 'g', h: '' })
    expect(tags(source)[0]?.kind).toBe('empty')
  })

  it('重复属性取第一个，属性名保留命名空间前缀与大小写', () => {
    expect(tagAttributes('<a x="1" x="2"/>')).toEqual({ x: '1' })
    expect(tagAttributes('<a x=1 x=2/>')).toEqual({ x: '1' })
    expect(tagAttributes('<a b b/>')).toEqual({ b: '' })
    expect(tagAttributes('<svg:rect xlink:href="#a" xml:lang="zh" viewBox="0 0 1 1"/>')).toEqual({
      'xlink:href': '#a',
      'xml:lang': 'zh',
      viewBox: '0 0 1 1',
    })
  })

  it('结束标签不带属性，自闭合标签带属性', () => {
    expect(tags('</a>')[0]?.name).toBe('a')
    expect(tags('</a>')[0]?.attributes).toEqual({})
    expect(tags('<a b="1"/>')[0]?.kind).toBe('empty')
  })

  it('注释、处理指令与声明不产生元素', () => {
    expect(kinds('<?xml version="1.0"?><!DOCTYPE svg><!-- <b>x</b> -->text'))
      .toEqual(['pi', 'declaration', 'comment', 'text'])
  })

  it('声明按引号状态找结束 >', () => {
    expect(kinds('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "a>b">x')).toEqual(['declaration', 'text'])
    expect(kinds("<!DOCTYPE svg SYSTEM 'a>b'>x")).toEqual(['declaration', 'text'])
    expect(kinds('<!DOCTYPE svg SYSTEM "a>b>x')).toEqual(['text'])
  })

  it('CDATA 内容按文本保留且不解析标签', () => {
    const source = '<![CDATA[<b>x</b>]]>'
    expect(kinds(source)).toEqual(['cdata'])
    expect(content(source)).toBe('<b>x</b>')
  })

  it('非标签尖括号整段按文本保留', () => {
    for (const source of [
      '温度<5℃且压力>20MPa',
      'a < b > c',
      '<=10mm',
      'a<>b',
      '< b>',
      '甲<b',
      '甲</b',
      '</ b>',
      '</a b>',
      '<a href="x>',
      '<a href=x',
      '<a b="x" c',
      '<a =b>',
      '<a b=>',
      '<a/b>',
      '<!-',
      '<!--x',
      '<![CDATA[x',
      '<?xml',
      '<!DOCTYPE svg',
    ]) {
      expect(kinds(source)).toEqual(['text'])
    }
  })

  it('标签内的 < 让出标签边界，非法标签名后仍能识别真实标签', () => {
    const source = '<a b=c<d>x</d>'
    expect(scanMarkup(source).map(token => `${token.kind}:${source.slice(token.start, token.end)}`)).toEqual([
      'text:<a b=c',
      'start:<d>',
      'text:x',
      'end:</d>',
    ])
  })

  it('重复的未终止片段不再重扫，查找起点更靠前时照常查找', () => {
    for (const source of ['<!--x<!--y', '<![CDATA[x<![CDATA[y', '<?a<?b']) {
      expect(kinds(source)).toEqual(['text'])
    }
    expect(kinds('<a b="<c d=" x="y')).toEqual(['text'])
  })

  it('声明里出现 < 时不是声明，其后的声明照常识别', () => {
    expect(kinds('<!DOCTYPE svg [<!ELEMENT svg ANY>]>x')).toEqual(['text', 'declaration', 'text'])
    expect(kinds('<!DOCTYPE svg SYSTEM "a<b">x')).toEqual(['text'])
  })

  it('标签名允许点、连字符与冒号，属性可跨行', () => {
    expect(tags('<a-b.c:d\n  e="f"\n  g\n>h')[0]?.name).toBe('a-b.c:d')
    expect(tagAttributes('<a-b.c:d\n  e="f"\n  g\n>h')).toEqual({ e: 'f', g: '' })
  })
})

describe('parseMarkupElements', () => {
  it('按文档顺序给出元素、父元素与内容范围', () => {
    const source = '<a x="1"><b/><c>t</c></a>'
    const elements = parseMarkupElements(source)
    expect(elements.map(element => element.name)).toEqual(['a', 'b', 'c'])
    expect(elements.map(element => element.parent?.name)).toEqual([undefined, 'a', 'a'])
    expect(elements.map(element => source.slice(element.start, element.end)))
      .toEqual(['<a x="1"><b/><c>t</c></a>', '<b/>', '<c>t</c>'])
    expect(elements.map(element => source.slice(element.contentStart, element.contentEnd)))
      .toEqual(['<b/><c>t</c>', '', 't'])
    expect(elements.map(element => element.closed)).toEqual([true, true, true])
    expect(elements.map(element => element.empty)).toEqual([false, true, false])
    expect(elements[0]?.attributes).toEqual({ x: '1' })
  })

  it('未闭合元素保留父链并标为未闭合', () => {
    const source = '<a><b>t'
    const elements = parseMarkupElements(source)
    expect(elements.map(element => element.closed)).toEqual([false, false])
    expect(elements.map(element => element.end)).toEqual([source.length, source.length])
    expect(elements.map(element => element.contentEnd)).toEqual([source.length, source.length])
    expect(elements[1]?.parent?.name).toBe('a')
  })

  it('多余或错位的结束标签不配对', () => {
    expect(parseMarkupElements('</a><b>x</b>').map(element => element.name)).toEqual(['b'])
    const source = '<a><b>t</a>'
    const elements = parseMarkupElements(source)
    expect(elements.map(element => element.closed)).toEqual([true, false])
    expect(elements[1]?.contentEnd).toBe(source.indexOf('</a>'))
    expect(elements[1]?.end).toBe(source.indexOf('</a>'))
  })

  it('错位的结束标签不吞掉已打开的元素', () => {
    const source = '<b>x</a>y</b>'
    const elements = parseMarkupElements(source)
    expect(elements).toHaveLength(1)
    expect(elements[0]?.closed).toBe(true)
    expect(source.slice(elements[0]?.contentStart ?? 0, elements[0]?.contentEnd ?? 0)).toBe('x</a>y')
  })

  it('连续的多余结束标签不改动已打开的元素', () => {
    const source = '<a><b></c></d>t</a>'
    const elements = parseMarkupElements(source)
    expect(elements.map(element => element.closed)).toEqual([true, false])
    expect(source.slice(elements[1]?.contentStart ?? 0, elements[1]?.contentEnd ?? 0)).toBe('</c></d>t')
  })

  it('结束标签大小写不敏感配对', () => {
    const source = '<a>x</A>'
    const elements = parseMarkupElements(source)
    expect(elements).toHaveLength(1)
    expect(elements[0]?.closed).toBe(true)
    expect(source.slice(elements[0]?.contentStart ?? 0, elements[0]?.contentEnd ?? 0)).toBe('x')
  })

  it('同名嵌套按深度配对', () => {
    const source = '<a><a>内</a>外</a>'
    const elements = parseMarkupElements(source)
    expect(elements.map(element => source.slice(element.contentStart, element.contentEnd)))
      .toEqual(['<a>内</a>外', '内'])
  })

  it('注释与 CDATA 里的标签不产生元素', () => {
    expect(parseMarkupElements('<!-- <a/> --><![CDATA[<b/>]]><c/>').map(element => element.name)).toEqual(['c'])
  })
})

describe('textWithoutMarkup', () => {
  it('标签、注释、处理指令与声明按替换串处理，文本与 CDATA 内容保留', () => {
    expect(textWithoutMarkup('a<b>c</b><!-- d -->e')).toBe('ace')
    expect(textWithoutMarkup('a<b>c</b><!-- d -->e', ' ')).toBe('a c  e')
    expect(textWithoutMarkup('甲<![CDATA[乙<5]]>丙', ' ')).toBe('甲 乙<5 丙')
    expect(textWithoutMarkup('<?xml version="1.0"?><!DOCTYPE svg>x')).toBe('x')
  })

  it('非标签尖括号按文本保留', () => {
    expect(textWithoutMarkup('温度<5℃且压力>20MPa')).toBe('温度<5℃且压力>20MPa')
  })
})
