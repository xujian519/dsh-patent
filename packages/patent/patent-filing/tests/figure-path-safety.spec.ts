/**
 * 附图路径约束与静态安全回归：非受管成文的 figureFiles 只能落在会话工作目录
 * （或显式工作根）内，且 SVG 在交给 headless Chrome 之前必须通过静态检查。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import {
  PatentFilingError,
  buildFiling,
  createBuildPatentFilingTool,
  defaultSpecPath,
  defaultTemplatePath,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions, FilingBuildResult, FilingContent } from '@deepseek-ai/dsh-patent-filing'
import {
  MAX_FILING_FIGURE_BYTES,
  MAX_FILING_FIGURE_TOTAL_BYTES,
  MAX_FILING_PREPARED_RASTER_BYTES,
  inspectFigurePaths,
  loadFigureSources,
  readFigureFileBounded,
  readPreparedRasterFileBounded,
} from '../src/filing/figure-source.ts'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 1,
  upstream_numbering_seen: 0,
  template_style: {
    section_count: 5,
    eastAsia: '宋体',
    ascii: 'Times New Roman',
    cs: 'Times New Roman',
    size_pt: 12,
    line_spacing: 1.5,
    first_line_indent: 0,
    sizes_pt: [12],
    line_spacings: [1.5],
  },
})

const VERIFY_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 2,
    numbering: '1..1',
    tables: 0,
    figures: 1,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

const SIGNAL = new AbortController().signal

const LEGAL_SVG = [
  '\uFEFF<?xml version="1.0" encoding="UTF-8"?>',
  '<!-- 图注 -->',
  '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
  '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
].join('\n')

/** 引擎替身：栅格化产出假位图，成文写出携带当前附图字节的 DOCX，验收通过。 */
function answering(): { spawner: BuildEngineOptions['subprocess']; calls: ReturnType<typeof fakeSubprocess>['calls'] } {
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('render_figures.py')) {
      const outDir = argv[argv.indexOf('--out-dir') + 1] ?? ''
      mkdirSync(outDir, { recursive: true })
      const count = argv.filter(arg => arg === '--svg-file').length
      const figures = Array.from({ length: count }, (_, index) => {
        const path = join(outDir, `fig${String(index + 1)}.png`)
        writeFileSync(path, 'raster')
        return path
      })
      return stdoutHandle(JSON.stringify({ status: 'ok', figures }))
    }
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      const contentPath = argv[argv.indexOf('--content') + 1]
      if (out === undefined || contentPath === undefined) throw new Error('build.py 缺少 --out 或 --content')
      const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
      writeFileSync(out, fixtureDocx({
        figures: content.figures.map(path => ({ bytes: new Uint8Array(readFileSync(path)) })),
      }))
      return stdoutHandle(BUILD_REPORT)
    }
    if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
    throw new Error(`unexpected engine script: ${script}`)
  })
}

function buildOptions(subprocess: BuildEngineOptions['subprocess']): BuildEngineOptions {
  return {
    subprocess,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    figureScale: 1,
    figureEvidenceGate: 'off',
    captionGate: 'off',
    timeoutMs: 1_000,
  }
}

function contentFor(figures: string[]): FilingContent {
  return {
    abstract: ['摘要正文。'],
    claims: ['1. 一种装置，其特征在于，包括本体。'],
    specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
    figures,
  }
}

function toolDraft(figureFiles: string[]): Record<string, unknown> {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-25',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles,
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: figureFiles.length === 0
        ? []
        : [{ kind: 'list', items: figureFiles.map((_, index) => `部件${String(index + 1)}结构示意图`) }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

/** 断言调用以指定的领域错误码拒绝，并可核对消息模式。 */
async function expectFilingError(run: Promise<unknown>, code: string, pattern?: RegExp): Promise<void> {
  let failure: unknown
  try {
    await run
  } catch (error) {
    failure = error
  }
  if (!(failure instanceof PatentFilingError)) {
    throw new Error(`expected PatentFilingError, got ${String(failure)}`)
  }
  expect(failure.code).toBe(code)
  if (pattern !== undefined) expect(failure.message).toMatch(pattern)
}

function toolFor(work: string, spawner: BuildEngineOptions['subprocess']) {
  return createBuildPatentFilingTool({
    ...buildOptions(spawner),
    outputRoot: work,
    resolveCwd: async () => work,
  })
}

describe('figure path confinement', () => {
  it('rejects ../outside and absolute paths escaping the session directory at the tool boundary', async () => {
    const session = mkdtempSync(join(tmpdir(), 'dsh-figure-session-'))
    const outside = mkdtempSync(join(tmpdir(), 'dsh-figure-outside-'))
    try {
      const secret = join(outside, 'secret.svg')
      writeFileSync(secret, LEGAL_SVG)
      const { spawner, calls } = answering()
      const tool = toolFor(session, spawner)
      for (const bad of [`../${basename(outside)}/secret.svg`, secret]) {
        await expect(tool.execute({
          draft: toolDraft([bad]),
          outputName: 'escape',
        }, { signal: SIGNAL } as never)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      }
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(session, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('accepts in-root SVG and PNG figures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-legal-'))
    try {
      const svg = join(dir, 'fig1.svg')
      const png = join(dir, 'fig2.png')
      writeFileSync(svg, LEGAL_SVG)
      writeFileSync(png, 'png')
      const { spawner, calls } = answering()
      const tool = toolFor(dir, spawner)
      const result = await tool.execute({
        draft: toolDraft([svg, png]),
        outputName: 'legal',
      }, { signal: SIGNAL } as never) as FilingBuildResult
      expect(result.docxPath).toBe(join(dir, 'legal（待确认稿，非提交件）.docx'))
      expect(existsSync(result.docxPath)).toBe(true)
      expect(result.figures).toHaveLength(2)
      expect(calls.map(spec => argvOf(spec)[1])).toEqual([
        expect.stringMatching(/render_figures\.py$/),
        expect.stringMatching(/build\.py$/),
        expect.stringMatching(/verify\.py$/),
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts figures under an explicitly configured work root', async () => {
    const session = mkdtempSync(join(tmpdir(), 'dsh-figure-session-'))
    const workRoot = mkdtempSync(join(tmpdir(), 'dsh-figure-workroot-'))
    try {
      const figure = join(workRoot, 'fig1.png')
      writeFileSync(figure, 'png')
      const { spawner } = answering()
      const result = await buildFiling(
        { content: contentFor([figure]), outputName: 'workroot', caseId: 'CN-1' },
        { ...buildOptions(spawner), workRoot },
        session,
        SIGNAL,
      )
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(session, { recursive: true, force: true })
      rmSync(workRoot, { recursive: true, force: true })
    }
  })

  it('rejects a symlink that resolves outside the session directory', async () => {
    if (process.platform === 'win32') return
    const session = mkdtempSync(join(tmpdir(), 'dsh-figure-session-'))
    const outside = mkdtempSync(join(tmpdir(), 'dsh-figure-outside-'))
    try {
      const secret = join(outside, 'secret.svg')
      writeFileSync(secret, LEGAL_SVG)
      const link = join(session, 'link.svg')
      symlinkSync(secret, link)
      const { spawner, calls } = answering()
      await expect(buildFiling(
        { content: contentFor([link]), outputName: 'link', outputDir: session },
        buildOptions(spawner),
        session,
        SIGNAL,
      )).rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(session, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('rejects SVG figures with executable content or external references before spawning Chrome', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-svg-unsafe-'))
    try {
      const cases: Array<readonly [string, string, RegExp]> = [
        ['root.svg', '<div/>', /SVG 根元素无效/],
        ['script.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', /可执行内容/],
        ['self-closing-script.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>', /可执行内容/],
        ['namespaced-script.svg', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>', /可执行内容/],
        ['event.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', /可执行内容/],
        ['event-uppercase.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect OnClick="alert(1)" width="1" height="1"/></svg>', /可执行内容/],
        ['event-prefixed.svg', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:e="urn:e"><rect e:onload="alert(1)" width="1" height="1"/></svg>', /可执行内容/],
        ['foreign.svg', '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject></foreignObject></svg>', /可执行内容/],
        ['namespaced-foreign.svg', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:foreignObject/></svg>', /可执行内容/],
        ['iframe.svg', '<svg xmlns="http://www.w3.org/2000/svg"><iframe/></svg>', /可执行内容/],
        ['embed.svg', '<svg xmlns="http://www.w3.org/2000/svg"><embed src="#x"/></svg>', /可执行内容/],
        ['object.svg', '<svg xmlns="http://www.w3.org/2000/svg"><object/></svg>', /可执行内容/],
        ['external.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/figure.png"/></svg>', /外部资源/],
        ['entity-js.svg', '<svg xmlns="http://www.w3.org/2000/svg"><a href="java&#x73;cript:alert(1)">x</a></svg>', /可执行内容/],
        ['entity-js-decimal.svg', '<svg xmlns="http://www.w3.org/2000/svg"><a href="java&#115;cript:alert(1)">x</a></svg>', /可执行内容/],
        ['entity-https.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="&#x68;ttps://evil.example/x.png"/></svg>', /外部资源/],
        ['relative-href.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="figure.png"/></svg>', /外部资源/],
        ['css-import.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(http://127.0.0.1:1/x.css);</style></svg>', /外部资源/],
        ['css-import-escape.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>@\\69 mport url(https://evil.example/x.css);</style></svg>', /外部资源/],
        ['css-import-comment-split.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>@im<!-- x -->port url(https://evil.example/x.css);</style></svg>', /外部资源/],
        ['css-url.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.example/x)" width="1" height="1"/></svg>', /外部资源/],
        ['css-url-file.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>rect { fill: url(file:///etc/passwd); }</style></svg>', /外部资源/],
        ['style-attr-import.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect style="@import url(https://evil.example/x.css)" width="1" height="1"/></svg>', /外部资源/],
        ['style-relative-url.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{fill:url(evil.png)}</style></svg>', /外部资源/],
        ['style-js-scheme.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{background:url(javascript:alert(1))}</style></svg>', /可执行内容/],
        ['css-escape-char.svg', '<svg xmlns="http://www.w3.org/2000/svg"><style>@impor\\t url(https://evil.example/x.css)</style></svg>', /外部资源/],
        ['css-unclosed-url.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(evil2.png" width="1" height="1"/></svg>', /外部资源/],
        ['attr-js.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="javascript:alert(1)" width="1" height="1"/></svg>', /可执行内容/],
        ['xml-base.svg', '<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://evil.example/"><rect width="1" height="1"/></svg>', /外部资源/],
        ['unknown-entity.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="&foo;https://evil.example/x"/></svg>', /外部资源/],
        ['text-js-scheme.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>javascript:alert(1)</text></svg>', /可执行内容/],
        ['cdata-js-scheme.svg', '<svg xmlns="http://www.w3.org/2000/svg"><![CDATA[javascript:alert(1)]]></svg>', /可执行内容/],
        ['xml-stylesheet.svg', '<?xml-stylesheet href="data:text/css,@import url(https://evil.example/x)" ?><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>', /外部资源/],
        ['empty.svg', '', /不是合法的 XML 图形文档/],
        ['text-before-root.svg', 'hello<svg/>', /SVG 根元素无效/],
        ['text-after-root.svg', '<svg/> trailing', /不是合法的 XML 图形文档/],
        ['unclosed-comment.svg', '<svg><!-- x</svg>', /不是合法的 XML 图形文档/],
        ['unclosed-cdata.svg', '<svg><![CDATA[x</svg>', /不是合法的 XML 图形文档/],
        ['cdata-before-root.svg', '<![CDATA[x]]><svg/>', /SVG 根元素无效/],
        ['duplicate-doctype.svg', '<!DOCTYPE svg><!DOCTYPE svg><svg/>', /不是合法的 XML 图形文档/],
        ['doctype-after-root.svg', '<svg/><!DOCTYPE svg>', /不是合法的 XML 图形文档/],
        ['unclosed-doctype.svg', '<!DOCTYPE svg', /不是合法的 XML 图形文档/],
        ['doctype-entity.svg', '<!DOCTYPE svg [ <!ENTITY x "y"> ]><svg/>', /可执行内容/],
        ['doctype-entity-no-subset.svg', '<!DOCTYPE svg <!ENTITY x "y">><svg/>', /可执行内容/],
        ['unclosed-pi.svg', '<?xml version="1.0"<svg/>', /不是合法的 XML 图形文档/],
        ['empty-pi.svg', '<? ?><svg/>', /可执行内容/],
        ['unknown-pi.svg', '<?foo?><svg/>', /可执行内容/],
        ['duplicate-xml-decl.svg', '<?xml version="1.0"?><?xml version="1.0"?><svg/>', /可执行内容/],
        ['xml-decl-after-root.svg', '<svg/><?xml?>', /可执行内容/],
        ['bang-unknown.svg', '<!ENTITY x "y"><svg/>', /不是合法的 XML 图形文档/],
        ['space-tag.svg', '< svg/>', /不是合法的 XML 图形文档/],
        ['closing-mismatch.svg', '<svg></math>', /不是合法的 XML 图形文档/],
        ['closing-no-open.svg', '</svg>', /不是合法的 XML 图形文档/],
        ['closing-junk.svg', '<svg></svg x>', /不是合法的 XML 图形文档/],
        ['tag-eof.svg', '<svg', /不是合法的 XML 图形文档/],
        ['slash-junk.svg', '<svg /x>', /不是合法的 XML 图形文档/],
        ['attr-name-invalid.svg', '<svg 1="2"/>', /不是合法的 XML 图形文档/],
        ['attr-no-equals.svg', '<svg disabled/>', /不是合法的 XML 图形文档/],
        ['attr-unquoted.svg', '<svg width=10/>', /不是合法的 XML 图形文档/],
        ['attr-unterminated.svg', '<svg width="10/>', /不是合法的 XML 图形文档/],
        ['root-unclosed.svg', '<svg>', /不是合法的 XML 图形文档/],
        ['root-self-then-tag.svg', '<svg/><rect/>', /不是合法的 XML 图形文档/],
        ['tag-in-style.svg', '<svg><style><g/></style></svg>', /不是合法的 XML 图形文档/],
      ]
      for (const [name, body, pattern] of cases) {
        const path = join(dir, name)
        writeFileSync(path, body)
        const { spawner, calls } = answering()
        await expectFilingError(buildFiling(
          { content: contentFor([path]), outputName: name, outputDir: dir },
          buildOptions(spawner),
          dir,
          SIGNAL,
        ), 'filing_figure_source_invalid', pattern)
        expect(calls).toHaveLength(0)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses the prepared raster limit for read-back instead of the source figure limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-raster-wiring-'))
    try {
      const svg = join(dir, 'fig1.svg')
      writeFileSync(svg, LEGAL_SVG)
      const spawner = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('render_figures.py')) {
          const outDir = argv[argv.indexOf('--out-dir') + 1] ?? ''
          mkdirSync(outDir, { recursive: true })
          const raster = join(outDir, 'fig1.png')
          writeFileSync(raster, 'x')
          truncateSync(raster, MAX_FILING_PREPARED_RASTER_BYTES + 1)
          return stdoutHandle(JSON.stringify({ status: 'ok', figures: [raster] }))
        }
        if (script.endsWith('build.py')) return stdoutHandle(BUILD_REPORT)
        if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
        throw new Error(`unexpected engine script: ${script}`)
      }).spawner
      await expectFilingError(buildFiling(
        { content: contentFor([svg]), outputName: 'over-raster', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      ), 'filing_figure_source_invalid', /准备入文位图超过 33554432 字节上限/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts static SVG with internal url(#id), comments and escaped script text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-svg-safe-'))
    try {
      const path = join(dir, 'static.svg')
      writeFileSync(path, [
        '﻿<?xml version="1.0" encoding="UTF-8"?>',
        '<!-- <script>alert(1)</script><rect onload="alert(1)"/> -->',
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width = "10mm" height= "10mm" viewBox="0 0 10 10">',
        '<defs><linearGradient id="grad"><stop offset="0" stop-color="#000"/></linearGradient><clipPath id="clip"><rect width="10" height="10"/></clipPath></defs>',
        '<style><![CDATA[ .a { fill: url(#grad); clip-path: url("#clip"); } .b { filter: url(\'#clip\'); } ]]></style>',
        '<rect class="a" fill = \'url(#grad)\' clip-path="url(#clip)" xlink:href="#clip" width="10" height="10"/>',
        '<text x="1" y="5">&lt;script&gt;alert(1)&lt;/script&gt;<![CDATA[ok]]></text>',
        '<image x="1" y="1" width="2" height="2" href="data:image/png;base64,iVBORw0KGgo="/>',
        '</svg >',
      ].join('\n'))
      const { spawner } = answering()
      const result = await buildFiling(
        { content: contentFor([path]), outputName: 'static', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      )
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('restores the original source path in placement metrics reported by the engine', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-metric-path-'))
    try {
      const png = join(dir, 'fig1.png')
      writeFileSync(png, 'png')
      const baseReport = JSON.parse(BUILD_REPORT) as Record<string, unknown>
      const spawner = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('build.py')) {
          const contentPath = argv[argv.indexOf('--content') + 1] ?? ''
          const out = argv[argv.indexOf('--out') + 1] ?? ''
          const content = JSON.parse(readFileSync(contentPath, 'utf8')) as {
            figures: string[]
            source_figures: string[]
          }
          writeFileSync(out, fixtureDocx({
            figures: content.figures.map(path => ({ bytes: new Uint8Array(readFileSync(path)) })),
          }))
          return stdoutHandle(JSON.stringify({
            ...baseReport,
            figure_metrics: [{
              section: 'abstract_figure',
              figure_index: 0,
              figure_number: 1,
              width_basis: 'section-box',
              box_mm: [40, 60],
              placed_width_mm: 40,
              placed_height_mm: 60,
              placed_scale: 0.1,
              scale_source: 'raster-dpi',
              source: {
                kind: 'raster',
                path: content.source_figures[0],
                width_mm: 100,
                height_mm: 150,
                pixel_width: 100,
                pixel_height: 150,
                dpi_x: 72,
                dpi_y: 72,
                has_generation_metadata: false,
              },
              font_size_source: 'not-measured',
              char_height_source: 'not-measured',
            }],
          }))
        }
        if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
        throw new Error(`unexpected engine script: ${script}`)
      }).spawner
      const result = await buildFiling(
        { content: contentFor([png]), outputName: 'metric-path', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      )
      expect(result.figureMetrics?.[0]?.source.path).toBe(png)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes only validated staged copies to the engine and ignores post-prepare source changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-staging-'))
    try {
      const svg = join(dir, 'fig1.svg')
      const png = join(dir, 'fig2.png')
      writeFileSync(svg, LEGAL_SVG)
      writeFileSync(png, 'original-png-bytes')
      writeFileSync(join(dir, 'fig1.figure-input.json'), '{"label_font_size_mm":4}')
      let captured: { contentPath: string; json: string; figures: string[]; source_figures: string[] } | undefined
      const stagedBytes: string[] = []
      const stagedSidecars: string[] = []
      const spawner = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('render_figures.py')) {
          // 准备阶段已完成校验与暂存；此时替换原始路径不应影响引擎读取。
          writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
          writeFileSync(png, 'mutated-original-bytes')
          const outDir = argv[argv.indexOf('--out-dir') + 1] ?? ''
          mkdirSync(outDir, { recursive: true })
          const raster = join(outDir, 'fig1.png')
          writeFileSync(raster, 'raster')
          return stdoutHandle(JSON.stringify({ status: 'ok', figures: [raster] }))
        }
        if (script.endsWith('build.py')) {
          const contentPath = argv[argv.indexOf('--content') + 1] ?? ''
          const out = argv[argv.indexOf('--out') + 1] ?? ''
          const json = readFileSync(contentPath, 'utf8')
          const parsed = JSON.parse(json) as {
            figures: string[]
            source_figures: string[]
          }
          captured = { contentPath, json, figures: parsed.figures, source_figures: parsed.source_figures }
          for (const sourcePath of parsed.source_figures) stagedBytes.push(readFileSync(sourcePath, 'utf8'))
          stagedSidecars.push(readFileSync(join(dirname(contentPath), 'figure-inputs', 'figure-1.figure-input.json'), 'utf8'))
          writeFileSync(out, fixtureDocx({
            figures: parsed.figures.map(path => ({ bytes: new Uint8Array(readFileSync(path)) })),
          }))
          return stdoutHandle(BUILD_REPORT)
        }
        if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
        throw new Error(`unexpected engine script: ${script}`)
      }).spawner
      const result = await buildFiling(
        { content: contentFor([svg, png]), outputName: 'staged', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      )
      expect(existsSync(result.docxPath)).toBe(true)
      expect(captured).toBeDefined()
      const contentPath = captured?.contentPath ?? ''
      const tempDir = dirname(contentPath)
      for (const path of [...(captured?.figures ?? []), ...(captured?.source_figures ?? [])]) {
        expect(isAbsolute(path)).toBe(true)
        expect(path.startsWith(`${tempDir}${sep}`)).toBe(true)
      }
      const json = captured?.json ?? ''
      for (const original of [svg, png]) {
        expect(captured?.figures).not.toContain(original)
        expect(captured?.source_figures).not.toContain(original)
        expect(json).not.toContain(original)
      }
      expect(captured?.source_figures).toEqual([
        join(tempDir, 'figure-inputs', 'figure-1.svg'),
        join(tempDir, 'figure-inputs', 'figure-2.png'),
      ])
      expect(stagedBytes).toEqual([LEGAL_SVG, 'original-png-bytes'])
      expect(stagedSidecars).toEqual(['{"label_font_size_mm":4}'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a figure when no allowed root is configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-roots-'))
    try {
      const figure = join(dir, 'fig1.png')
      writeFileSync(figure, 'png')
      const { spawner, calls } = answering()
      await expectFilingError(buildFiling(
        { content: contentFor([figure]), outputName: 'no-roots', outputDir: dir },
        { ...buildOptions(spawner), figureRoots: [] },
        dir,
        SIGNAL,
      ), 'invalid_tool_input', /缺少允许的工作根/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a symlink loop as an unreadable figure', async () => {
    if (process.platform === 'win32') return
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-loop-'))
    try {
      const first = join(dir, 'loop-a.svg')
      const second = join(dir, 'loop-b.svg')
      symlinkSync(second, first)
      symlinkSync(first, second)
      const { spawner, calls } = answering()
      await expectFilingError(buildFiling(
        { content: contentFor([first]), outputName: 'loop', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      ), 'filing_figure_source_invalid', /读取附图失败/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads in-root figures larger than the read chunk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-chunk-'))
    try {
      const figure = join(dir, 'large.png')
      writeFileSync(figure, Buffer.alloc(70 * 1024, 0x61))
      const { spawner } = answering()
      const result = await buildFiling(
        { content: contentFor([figure]), outputName: 'chunked', outputDir: dir },
        buildOptions(spawner),
        dir,
        SIGNAL,
      )
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounded figure reads reject non-regular files and files over the caller limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-bounded-'))
    try {
      if (process.platform !== 'win32') {
        mkdirSync(join(dir, 'folder.png'))
        await expectFilingError(
          readFigureFileBounded(join(dir, 'folder.png')),
          'filing_figure_source_invalid',
          /普通文件/,
        )
      }
      const small = join(dir, 'small.png')
      writeFileSync(small, 'abcdef')
      await expectFilingError(readFigureFileBounded(small, 2), 'filing_figure_source_invalid', /上限/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects directories and FIFOs as figure sources', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-nonregular-'))
    try {
      mkdirSync(join(dir, 'dir.png'))
      const sources = ['dir.png']
      if (process.platform !== 'win32') {
        execFileSync('mkfifo', [join(dir, 'pipe.png')])
        sources.push('pipe.png')
      }
      for (const name of sources) {
        const { spawner, calls } = answering()
        await expectFilingError(buildFiling(
          { content: contentFor([join(dir, name)]), outputName: 'nonregular', outputDir: dir },
          buildOptions(spawner),
          dir,
          SIGNAL,
        ), 'filing_figure_source_invalid', /普通文件/)
        expect(calls).toHaveLength(0)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects figures over the per-figure and total byte limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-limits-'))
    try {
      const big = join(dir, 'big.png')
      writeFileSync(big, 'png')
      truncateSync(big, MAX_FILING_FIGURE_BYTES + 1)
      const single = answering()
      await expectFilingError(buildFiling(
        { content: contentFor([big]), outputName: 'single', outputDir: dir },
        buildOptions(single.spawner),
        dir,
        SIGNAL,
      ), 'filing_figure_source_invalid', /单图.*上限/)
      expect(single.calls).toHaveLength(0)

      const first = join(dir, 'first.png')
      const second = join(dir, 'second.png')
      writeFileSync(first, 'png')
      truncateSync(first, MAX_FILING_FIGURE_BYTES)
      writeFileSync(second, 'png')
      truncateSync(second, MAX_FILING_FIGURE_TOTAL_BYTES - MAX_FILING_FIGURE_BYTES + 1)
      const total = answering()
      await expectFilingError(buildFiling(
        { content: contentFor([first, second]), outputName: 'total', outputDir: dir },
        buildOptions(total.spawner),
        dir,
        SIGNAL,
      ), 'filing_figure_source_invalid', /总大小超过/)
      expect(total.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads a figure exactly at the per-figure byte limit and rejects one byte over', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-exact-single-'))
    try {
      const exact = join(dir, 'exact.png')
      writeFileSync(exact, 'png')
      truncateSync(exact, MAX_FILING_FIGURE_BYTES)
      const entries = await inspectFigurePaths([exact], [dir])
      const loaded = await loadFigureSources(entries)
      expect(loaded[0]?.bytes.byteLength).toBe(MAX_FILING_FIGURE_BYTES)

      const over = join(dir, 'over.png')
      writeFileSync(over, 'png')
      truncateSync(over, MAX_FILING_FIGURE_BYTES + 1)
      await expectFilingError(inspectFigurePaths([over], [dir]), 'filing_figure_source_invalid', /单图.*上限/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads figures exactly at the total byte limit and rejects one byte over', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-exact-total-'))
    try {
      const first = join(dir, 'first.png')
      const second = join(dir, 'second.png')
      writeFileSync(first, 'png')
      truncateSync(first, MAX_FILING_FIGURE_BYTES)
      writeFileSync(second, 'png')
      truncateSync(second, MAX_FILING_FIGURE_BYTES)
      const entries = await inspectFigurePaths([first, second], [dir])
      const loaded = await loadFigureSources(entries)
      expect(loaded.reduce((sum, entry) => sum + entry.bytes.byteLength, 0)).toBe(MAX_FILING_FIGURE_TOTAL_BYTES)

      const over = join(dir, 'second-over.png')
      writeFileSync(over, 'png')
      truncateSync(over, MAX_FILING_FIGURE_TOTAL_BYTES - MAX_FILING_FIGURE_BYTES + 1)
      await expectFilingError(inspectFigurePaths([first, over], [dir]), 'filing_figure_source_invalid', /总大小超过/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounded reads accept exact limits across chunks and reject one byte over', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-bounded-exact-'))
    try {
      const six = join(dir, 'six.bin')
      writeFileSync(six, 'abcdef')
      expect(await readFigureFileBounded(six, 6)).toEqual(Buffer.from('abcdef'))
      await expectFilingError(readFigureFileBounded(six, 5), 'filing_figure_source_invalid', /附图超过单图 5 字节上限/)

      const chunked = join(dir, 'chunked.bin')
      const chunkedSize = 70 * 1024
      writeFileSync(chunked, Buffer.alloc(chunkedSize, 0x61))
      const exact = await readFigureFileBounded(chunked, chunkedSize)
      expect(exact.byteLength).toBe(chunkedSize)
      expect(exact[0]).toBe(0x61)
      expect(exact[chunkedSize - 1]).toBe(0x61)
      await expectFilingError(
        readFigureFileBounded(chunked, chunkedSize - 1),
        'filing_figure_source_invalid',
        /附图超过单图/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('separates the prepared raster read-back limit from the source figure limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-raster-limit-'))
    try {
      const aboveSource = join(dir, 'generated-above-source.png')
      writeFileSync(aboveSource, 'x')
      truncateSync(aboveSource, MAX_FILING_FIGURE_BYTES + 1)
      await expectFilingError(readFigureFileBounded(aboveSource), 'filing_figure_source_invalid', /附图超过单图/)
      const prepared = await readPreparedRasterFileBounded(aboveSource)
      expect(prepared.byteLength).toBe(MAX_FILING_FIGURE_BYTES + 1)

      const exact = join(dir, 'exact-raster.png')
      writeFileSync(exact, 'x')
      truncateSync(exact, MAX_FILING_PREPARED_RASTER_BYTES)
      expect((await readPreparedRasterFileBounded(exact)).byteLength).toBe(MAX_FILING_PREPARED_RASTER_BYTES)

      const over = join(dir, 'over-raster.png')
      writeFileSync(over, 'x')
      truncateSync(over, MAX_FILING_PREPARED_RASTER_BYTES + 1)
      await expectFilingError(
        readPreparedRasterFileBounded(over),
        'filing_figure_source_invalid',
        new RegExp(`准备入文位图超过 ${String(MAX_FILING_PREPARED_RASTER_BYTES)} 字节上限`),
      )
      await expectFilingError(readFigureFileBounded(over), 'filing_figure_source_invalid', /附图超过单图/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
