import { describe, expect, it } from 'vitest'
import { parseSvgAttributes, scanSvgVisibleTexts } from '../src/figure/svg-visibility.ts'

describe('parseSvgAttributes', () => {
  it('parses double and single quoted attributes with lowercase names', () => {
    expect(parseSvgAttributes(
      'ID="Target" class=\'a b\' stroke-width="2" xml:space="preserve" data-x="1"',
    )).toEqual({
      id: 'Target',
      class: 'a b',
      'stroke-width': '2',
      'xml:space': 'preserve',
      'data-x': '1',
    })
  })

  it('ignores tokens without a quoted value', () => {
    expect(parseSvgAttributes('disabled flag data-x bare')).toEqual({})
  })
})

describe('scanSvgVisibleTexts preprocess and text collection', () => {
  it('strips comments, processing instructions and doctype, and decodes entities', () => {
    const result = scanSvgVisibleTexts([
      '<?xml version="1.0"?>',
      '<!DOCTYPE svg PUBLIC "x">',
      '<!-- hidden comment -->',
      '<svg><text id="t1">Hello   &amp;   world</text></svg>',
    ].join(''))
    expect(result.styleUnverified).toBe(false)
    expect(result.texts).toHaveLength(1)
    expect(result.texts[0]).toMatchObject({
      attributes: { id: 't1' },
      ancestors: [{}],
      rawText: 'Hello & world',
      visibleText: 'Hello & world',
      hidden: false,
      partiallyHidden: false,
      visibilityUnverified: false,
    })
  })

  it('records hidden, partially hidden and empty text elements', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="empty"></text>',
      '<text id="hidden" visibility="hidden">Secret</text>',
      '<text id="partial">Show <tspan display="none">Hide</tspan></text>',
      '<text id="childHidden"><tspan visibility="hidden">Only</tspan></text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('empty')).toMatchObject({ rawText: '', visibleText: '', hidden: false, partiallyHidden: false })
    expect(byId.get('hidden')).toMatchObject({ rawText: 'Secret', visibleText: '', hidden: true, partiallyHidden: false })
    expect(byId.get('partial')).toMatchObject({
      rawText: 'Show Hide',
      visibleText: 'Show',
      hidden: false,
      partiallyHidden: true,
    })
    expect(byId.get('childHidden')).toMatchObject({ rawText: 'Only', visibleText: '', hidden: true })
  })

  it('collects ancestors from outer to inner and ignores loose text outside text elements', () => {
    const result = scanSvgVisibleTexts(
      '<svg>loose<g data-g="1"><text>Inner</text></g></svg>',
    )
    expect(result.texts).toHaveLength(1)
    expect(result.texts[0]?.ancestors).toEqual([{}, { 'data-g': '1' }])

    const topLevel = scanSvgVisibleTexts('top-level loose<svg><text>Root</text></svg>')
    expect(topLevel.texts).toHaveLength(1)
    expect(topLevel.texts[0]?.visibleText).toBe('Root')
  })

  it('handles mixed closing tags, self-closing tags and unmatched closing tags', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<g><text id="a">A</g>',
      '<tspan/>',
      '<text id="b"><tspan>B</tspan></text>',
      '</bogus>',
      '</svg>',
    ].join(''))
    expect(result.texts.map(text => text.attributes['id'])).toEqual(['a', 'b'])
    expect(result.texts[0]?.visibleText).toBe('A')
    expect(result.texts[1]?.visibleText).toBe('B')
  })
})

describe('scanSvgVisibleTexts stylesheets', () => {
  it('applies selector matching, compound selectors, importance and order', () => {
    const result = scanSvgVisibleTexts([
      '<style>',
      '/* block comment */',
      'text { fill: red; color: blue; }',
      '.hidden { display: none; }',
      '#target { visibility: visible; }',
      '* { stroke: none; }',
      'rect.flag { opacity: 0; }',
      '.important { fill: none !important; }',
      '.later { opacity: 0; }',
      '.later { opacity: 1; }',
      'text.inner, #target.extra { stroke: black; }',
      '</style>',
      '<svg>',
      '<text class="hidden">Hidden</text>',
      '<text id="target" class="extra" style="display: block; fill: yellow">Styled</text>',
      '<rect class="flag"/>',
      '<text class="important" style="fill: red">Important</text>',
      '<text class="later">Later</text>',
      '</svg>',
    ].join(''))
    const byText = new Map(result.texts.map(text => [text.rawText, text]))
    expect(result.styleUnverified).toBe(false)
    expect(byText.get('Hidden')).toMatchObject({ hidden: true, visibleText: '' })
    expect(byText.get('Styled')).toMatchObject({ hidden: false, visibleText: 'Styled' })
    expect(byText.get('Important')).toMatchObject({ hidden: true, visibleText: '' })
    expect(byText.get('Later')).toMatchObject({ hidden: false, visibleText: 'Later' })
  })

  it('important stylesheet declarations beat inline/presentation; important inline beats important rule', () => {
    const result = scanSvgVisibleTexts([
      '<style>',
      'text { fill: none !important; }',
      '</style>',
      '<svg>',
      '<text id="a" style="fill: red">A</text>',
      '<text id="b" style="fill: red !important">B</text>',
      '<text id="c" fill="red">C</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('a')).toMatchObject({ hidden: true, visibleText: '' })
    expect(byId.get('b')).toMatchObject({ hidden: false, visibleText: 'B' })
    expect(byId.get('c')).toMatchObject({ hidden: true, visibleText: '' })
  })

  it('handles CDATA and multiple style blocks', () => {
    const result = scanSvgVisibleTexts([
      '<style><![CDATA[ .a { display: none; } ]]></style>',
      '<style type="text/css">.b { opacity: 0; }</style>',
      '<svg><text class="a">A</text><text class="b">B</text><text>C</text></svg>',
    ].join(''))
    expect(result.styleUnverified).toBe(false)
    expect(result.texts.map(text => text.visibleText)).toEqual(['', '', 'C'])
  })

  it('marks stylesheet unverified for unclosed rule, at-rules, nested braces and bad selectors', () => {
    const unclosed = scanSvgVisibleTexts('<style>.a { fill: red</style><text>A</text>')
    expect(unclosed.styleUnverified).toBe(true)
    expect(unclosed.texts[0]?.visibilityUnverified).toBe(true)

    const bad = scanSvgVisibleTexts([
      '<style>',
      '{}',
      '@media screen { fill: red }',
      '.b { .nested { fill: red } }',
      '.ok, { fill: red }',
      '.1bad { fill: red }',
      '.a#1 { fill: red }',
      '#dup#dup2 { fill: red }',
      'div[attr] { fill: red }',
      'div#id.cls { fill: red }',
      '</style>',
      '<svg><text class="ok">Ok</text></svg>',
    ].join(''))
    expect(bad.styleUnverified).toBe(true)
    expect(bad.texts[0]?.visibilityUnverified).toBe(true)
  })

  it('ignores CSS text without a block and handles declarations with empty values', () => {
    const ruleLess = scanSvgVisibleTexts('<style>not a rule</style><svg><text>A</text></svg>')
    expect(ruleLess.styleUnverified).toBe(false)
    expect(ruleLess.texts[0]?.visibleText).toBe('A')

    const declarations = scanSvgVisibleTexts([
      '<style>.x { : blue; novalue; fill: !important; display: none; }</style>',
      '<svg><text class="x">A</text></svg>',
    ].join(''))
    expect(declarations.texts[0]).toMatchObject({ hidden: true, visibleText: '' })

    const inline = scanSvgVisibleTexts(
      '<svg><text style="fill: red !important; : blue; novalue; fill: !important; display: none">B</text></svg>',
    )
    expect(inline.texts[0]).toMatchObject({ hidden: true, visibleText: '' })
  })
})

describe('scanSvgVisibleTexts visibility properties', () => {
  it('honours display, opacity, fill-opacity and visibility on self and ancestors', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<g display="none"><text id="display">A</text></g>',
      '<g opacity="0"><text id="opacity">B</text></g>',
      '<text id="opacity-half" opacity="0.5">C</text>',
      '<text id="opacity-invalid" opacity="oops">D</text>',
      '<text id="fill-opacity" fill-opacity="0">E</text>',
      '<g visibility="collapse"><text id="collapse">F</text></g>',
      '<text id="upper-visibility" visibility="HIDDEN">G</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('display')?.hidden).toBe(true)
    expect(byId.get('opacity')?.hidden).toBe(true)
    expect(byId.get('opacity-half')?.hidden).toBe(false)
    expect(byId.get('opacity-invalid')?.hidden).toBe(false)
    expect(byId.get('fill-opacity')?.hidden).toBe(true)
    expect(byId.get('collapse')?.hidden).toBe(true)
    expect(byId.get('upper-visibility')?.hidden).toBe(true)
  })

  it('handles invisible fill combinations with stroke', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="fill-none" fill="none">A</text>',
      '<text id="fill-none-stroke" fill="none" stroke="red">B</text>',
      '<text id="fill-transparent-stroke-none" fill="transparent" stroke="none">C</text>',
      '<text id="fill-transparent-stroke-transparent" fill="transparent" stroke="transparent">D</text>',
      '<g fill="none" stroke="none"><text id="inherited" stroke="red">E</text></g>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('fill-none')?.hidden).toBe(true)
    expect(byId.get('fill-none-stroke')?.hidden).toBe(false)
    expect(byId.get('fill-transparent-stroke-none')?.hidden).toBe(true)
    expect(byId.get('fill-transparent-stroke-transparent')?.hidden).toBe(true)
    expect(byId.get('inherited')?.hidden).toBe(false)
  })

  it('treats non-rendered containers as hard-hidden even with visible styles', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<defs><text id="defs">A</text></defs>',
      '<symbol><text id="symbol">B</text></symbol>',
      '<text id="normal">C</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('defs')?.hidden).toBe(true)
    expect(byId.get('symbol')?.hidden).toBe(true)
    expect(byId.get('normal')?.hidden).toBe(false)
  })

  it('handles keyword, numeric, invalid and inherited font sizes', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="keyword" font-size="medium">A</text>',
      '<text id="zero" font-size="0">B</text>',
      '<text id="negative" font-size="-1px">C</text>',
      '<text id="decimal" font-size="1.5em">D</text>',
      '<text id="leading-dot" font-size=".5">E</text>',
      '<text id="invalid" font-size="weird">F</text>',
      '<g font-size="0">',
      '<text id="inherit" font-size="inherit">G</text>',
      '<text id="unset" font-size="unset">H</text>',
      '<text id="revert" font-size="revert">I</text>',
      '<text id="inherited-zero">K</text>',
      '</g>',
      '<text id="initial" font-size="initial">J</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('keyword')).toMatchObject({ hidden: false, visibilityUnverified: false })
    expect(byId.get('zero')?.hidden).toBe(true)
    expect(byId.get('negative')?.hidden).toBe(true)
    expect(byId.get('decimal')?.hidden).toBe(false)
    expect(byId.get('leading-dot')?.hidden).toBe(false)
    expect(byId.get('invalid')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('inherit')?.hidden).toBe(true)
    expect(byId.get('unset')?.hidden).toBe(true)
    expect(byId.get('revert')?.hidden).toBe(true)
    expect(byId.get('initial')).toMatchObject({ hidden: false, visibilityUnverified: false })
    expect(byId.get('inherited-zero')?.hidden).toBe(true)
  })
})

describe('scanSvgVisibleTexts transforms', () => {
  it('treats none or blank transform as a no-op', () => {
    const result = scanSvgVisibleTexts(
      '<svg><text id="none" transform="none">A</text><text id="blank" transform="   ">B</text></svg>',
    )
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('none')).toMatchObject({ hidden: false, visibilityUnverified: false })
    expect(byId.get('blank')).toMatchObject({ hidden: false, visibilityUnverified: false })
  })

  it('classifies scale functions as hidden only with non-positive factors', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="scale-zero" transform="scale(0)">A</text>',
      '<text id="scale-one" transform="scale(1)">B</text>',
      '<text id="scalex" transform="scaleX(-2)">C</text>',
      '<text id="scaley" transform="scaleY(1)">D</text>',
      '<text id="scale3d" transform="scale3d(1, 1, 1)">E</text>',
      '<text id="scale3d-zero" transform="scale3d(1, 1, 0)">F</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('scale-zero')?.hidden).toBe(true)
    expect(byId.get('scale-one')?.hidden).toBe(false)
    expect(byId.get('scalex')?.hidden).toBe(true)
    expect(byId.get('scaley')?.hidden).toBe(false)
    expect(byId.get('scale3d')?.hidden).toBe(false)
    expect(byId.get('scale3d-zero')?.hidden).toBe(true)
  })

  it('handles matrix and matrix3d singular and non-singular transforms', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="matrix-singular" transform="matrix(0 0 0 0 0 0)">A</text>',
      '<text id="matrix-ok" transform="matrix(1 0 0 1 0 0)">B</text>',
      '<text id="matrix-bad" transform="matrix(1,2,3)">C</text>',
      '<text id="matrix3d-singular" transform="matrix3d(0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0)">D</text>',
      '<text id="matrix3d-ok" transform="matrix3d(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1)">E</text>',
      '<text id="matrix3d-bad" transform="matrix3d(1,0,0)">F</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('matrix-singular')?.hidden).toBe(true)
    expect(byId.get('matrix-ok')?.hidden).toBe(false)
    expect(byId.get('matrix-bad')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('matrix3d-singular')?.hidden).toBe(true)
    expect(byId.get('matrix3d-ok')?.hidden).toBe(false)
    expect(byId.get('matrix3d-bad')).toMatchObject({ hidden: false, visibilityUnverified: true })
  })

  it('accepts non-hiding transforms and marks malformed transform syntax unverified', () => {
    const result = scanSvgVisibleTexts([
      '<svg>',
      '<text id="translate" transform="translate(10px, 20px) rotate(45)">A</text>',
      '<text id="skew" transform="skewX(10)">B</text>',
      '<text id="bad-prefix" transform="foo scale(1)">C</text>',
      '<text id="bad-suffix" transform="scale(1) trailing">D</text>',
      '<text id="no-function" transform="rotate">E</text>',
      '<text id="empty-args" transform="scale()">F</text>',
      '<text id="bad-args" transform="scale(foo)">G</text>',
      '<text id="unknown" transform="blur(2px)">H</text>',
      '</svg>',
    ].join(''))
    const byId = new Map(result.texts.map(text => [text.attributes['id'], text]))
    expect(byId.get('translate')).toMatchObject({ hidden: false, visibilityUnverified: false })
    expect(byId.get('skew')).toMatchObject({ hidden: false, visibilityUnverified: false })
    expect(byId.get('bad-prefix')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('bad-suffix')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('no-function')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('empty-args')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('bad-args')).toMatchObject({ hidden: false, visibilityUnverified: true })
    expect(byId.get('unknown')).toMatchObject({ hidden: false, visibilityUnverified: true })
  })

  it('propagates unverified text style from a hidden child collector', () => {
    const result = scanSvgVisibleTexts(
      '<svg><text font-size="weird">A<tspan transform="bogus">B</tspan></text></svg>',
    )
    expect(result.texts[0]).toMatchObject({
      rawText: 'AB',
      visibleText: 'AB',
      visibilityUnverified: true,
    })
  })
})
