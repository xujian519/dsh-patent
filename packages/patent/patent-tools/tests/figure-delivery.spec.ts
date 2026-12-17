import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { GeneratePatentFigureDeps, GeneratePatentFigureOutput } from '../src/tool/figure-input.ts'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PatentToolError } from '../src/error.ts'
import { attachSiblingDxf, deliverDotFigure, finishDirectRender, finishSvgChain, stampDotDocumentTitle } from '../src/tool/figure-delivery.ts'

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-delivery-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** 这些收尾测试不渲染 DOT。补上必填的 `render`，调用即失败。 */
function testDeps(extra: Omit<GeneratePatentFigureDeps, 'render'> = {}): GeneratePatentFigureDeps {
  return {
    render: () => Promise.reject(new Error('render 不应被调用')),
    ...extra,
  }
}

describe('stampDotDocumentTitle', () => {
  it('title undefined 时不读文件', async () => {
    // 路径不存在也能成功：证明标题未给出时没有尝试读取。
    const path = join(dir, 'missing-title.svg')
    await stampDotDocumentTitle(path, 'svg', undefined)
    expect(existsSync(path)).toBe(false)
  })

  it('format 非 svg 时不读文件', async () => {
    const path = join(dir, 'missing-format.png')
    await stampDotDocumentTitle(path, 'png', '标题')
    expect(existsSync(path)).toBe(false)
  })

  it('正常路径：写入 insertSvgDocumentTitle 的结果', async () => {
    const path = join(dir, 'ok.svg')
    writeFileSync(path, '<svg></svg>')
    await stampDotDocumentTitle(path, 'svg', 'T & <X>')
    expect(readFileSync(path, 'utf8')).toBe('<svg>\n  <title>T &amp; &lt;X&gt;</title></svg>')
  })

  it('真实 VectorFigureError 转为 PatentToolError', async () => {
    const path = join(dir, 'bad.svg')
    writeFileSync(path, '<g/>')
    const error = await stampDotDocumentTitle(path, 'svg', 'T').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PatentToolError)
    expect((error as PatentToolError).message).toContain('缺少根 svg 开标签')
    expect((error as PatentToolError).code).toBe('tool_execution_failed')
  })

  it('非 VectorFigureError 经真实标题路径原样重抛', async () => {
    const path = join(dir, 'other.svg')
    writeFileSync(path, '<svg></svg>')
    const cause = new TypeError('unexpected')
    // 通过真实 insertSvgDocumentTitle 的 escapeXmlAttribute 触发非 VectorFigureError：
    // 标题参数被运行期传入不可调用 replace 的值，绕过类型边界验证 catch 只包装 VectorFigureError。
    const invalidTitle = { replace: () => { throw cause } }
    await expect(Reflect.apply(stampDotDocumentTitle, undefined, [path, 'svg', invalidTitle]) as Promise<void>)
      .rejects.toBe(cause)
  })
})

const drawn = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><text x="1" y="40" font-size="3.5">壳体</text><line x1="0" y1="10" x2="10" y2="10" stroke="#000" fill="none"/></svg>'

describe('DXF sibling', () => {
  it('writes DXF before text-to-path and keeps TEXT after the SVG text is outlined', async () => {
    const path = join(dir, 'fig1.svg')
    writeFileSync(path, drawn)
    const output: GeneratePatentFigureOutput = {
      path: 'fig1.svg',
      absolutePath: path,
      format: 'svg',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
    }
    await finishDirectRender({
      deps: testDeps({
        outlineText: async (spec) => {
          writeFileSync(spec.path, readFileSync(spec.path, 'utf8').replace(/<text[\s\S]*?<\/text>/g, ''))
          return { ok: true }
        },
      }),
      outcomePath: path,
      input: {},
      suffix: '',
      format: 'svg',
      check: false,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: true,
    })
    expect(readFileSync(path, 'utf8')).not.toContain('<text')
    const dxfPath = output.dxfPaths?.[0]
    expect(dxfPath).toBe(join(dir, 'fig1.dxf'))
    expect(readFileSync(dxfPath ?? '', 'utf8')).toContain('壳体')
  })

  it('writes the DXF from the SVG chain before text is outlined', async () => {
    const path = join(dir, 'chain.svg')
    const outcomePath = join(dir, 'chain.png')
    writeFileSync(path, drawn)
    const output: GeneratePatentFigureOutput = {
      path: 'chain.png',
      absolutePath: outcomePath,
      format: 'png',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
    }
    const outcome = await finishSvgChain({
      deps: testDeps({
        exportFigure: async () => ({ ok: true, path: outcomePath }),
        outlineText: async (spec) => {
          writeFileSync(spec.path, readFileSync(spec.path, 'utf8').replace(/<text[\s\S]*?<\/text>/g, ''))
          return { ok: true }
        },
      }),
      svgPath: path,
      outcomePath,
      input: {},
      suffix: '',
      format: 'png',
      dpi: undefined,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      hasDirectRender: true,
      exportDxf: true,
    })
    expect(outcome).toBe('done')
    expect(readFileSync(path, 'utf8')).not.toContain('<text')
    expect(readFileSync(output.dxfPaths?.[0] ?? '', 'utf8')).toContain('壳体')
    // 哈希取落版后、转路径前的字节；随后同一路径已被转成轮廓。
    expect(output.checkedSvgs).toEqual([{ path, checkedSvgSha256: sha256Hex(drawn) }])
  })

  it('records the checked hash of a direct SVG delivery', async () => {
    const path = join(dir, 'direct-checked.svg')
    writeFileSync(path, drawn)
    const output: GeneratePatentFigureOutput = {
      path,
      absolutePath: path,
      format: 'svg',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
    }
    await finishDirectRender({
      deps: testDeps(),
      outcomePath: path,
      input: {},
      suffix: '',
      format: 'svg',
      check: true,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: false,
    })
    expect(output.checkedSvgs).toEqual([{ path, checkedSvgSha256: sha256Hex(drawn) }])
  })

  it('warns and writes nothing when the delivered file is not SVG', async () => {
    const output: GeneratePatentFigureOutput = {
      path: 'fig1.png',
      absolutePath: join(dir, 'fig1.png'),
      format: 'png',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
    }
    await finishDirectRender({
      deps: testDeps(),
      outcomePath: output.absolutePath,
      input: {},
      suffix: '',
      format: 'png',
      check: false,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: true,
    })
    expect(output.warnings).toContain('没有 SVG，未写 DXF')
    expect(output.dxfPaths).toBeUndefined()
  })

  it('does not repeat the missing-SVG warning when a DXF path is already recorded', async () => {
    const output: GeneratePatentFigureOutput = {
      path: 'fig2.png',
      absolutePath: join(dir, 'fig2.png'),
      format: 'png',
      engine: 'dot',
      figureNumber: 2,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
      dxfPaths: ['already.dxf'],
    }
    await finishDirectRender({
      deps: testDeps(),
      outcomePath: output.absolutePath,
      input: {},
      suffix: '',
      format: 'png',
      check: false,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: true,
    })
    expect(output.warnings).not.toContain('没有 SVG，未写 DXF')
    expect(output.dxfPaths).toEqual(['already.dxf'])
  })

  it('removes the chain DXF when export fails so the direct render warns', async () => {
    const path = join(dir, 'fallback.svg')
    const outcomePath = join(dir, 'fallback.png')
    writeFileSync(path, drawn.replace(
      '<line',
      '<rect x="0" y="0" width="4" height="4" fill="#000" stroke="#000"/><line',
    ))
    const output: GeneratePatentFigureOutput = {
      path: 'fallback.png',
      absolutePath: outcomePath,
      format: 'png',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: ['先前'],
      indexed: false,
    }
    const outcome = await finishSvgChain({
      deps: testDeps({
        exportFigure: async () => ({ ok: false, code: 'render_failed', error: 'inkscape down' }),
      }),
      svgPath: path,
      outcomePath,
      input: {},
      suffix: '',
      format: 'png',
      dpi: undefined,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      hasDirectRender: true,
      exportDxf: true,
    })
    expect(outcome).toBe('fallback')
    expect(existsSync(join(dir, 'fallback.dxf'))).toBe(false)
    expect(output.dxfPaths).toBeUndefined()
    // 导出失败时中间 SVG 不是交付物：复核哈希与暂存警告一起丢弃。
    expect(output.checkedSvgs).toBeUndefined()
    expect(output.warnings).toEqual([
      '先前',
      '未能导出 png：inkscape down；落版、渲染复核与文字转路径未生效（它们只作用于 SVG），改由渲染器直接出图',
    ])
    await finishDirectRender({
      deps: testDeps(),
      outcomePath,
      input: {},
      suffix: '',
      format: 'png',
      check: false,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: true,
    })
    expect(output.warnings).toContain('没有 SVG，未写 DXF')
  })

  it('keeps a DXF recorded before this chain when export fails', async () => {
    const path = join(dir, 'fallback-kept.svg')
    const outcomePath = join(dir, 'fallback-kept.png')
    writeFileSync(path, drawn)
    const output: GeneratePatentFigureOutput = {
      path: 'fallback-kept.png',
      absolutePath: outcomePath,
      format: 'png',
      engine: 'dot',
      figureNumber: 2,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: ['先前'],
      indexed: false,
      dxfPaths: ['kept.dxf'],
    }
    const outcome = await finishSvgChain({
      deps: testDeps({
        exportFigure: async () => ({ ok: false, code: 'render_failed', error: 'inkscape down' }),
      }),
      svgPath: path,
      outcomePath,
      input: {},
      suffix: '',
      format: 'png',
      dpi: undefined,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      hasDirectRender: true,
      exportDxf: true,
    })
    expect(outcome).toBe('fallback')
    expect(existsSync(join(dir, 'fallback-kept.dxf'))).toBe(false)
    expect(output.dxfPaths).toEqual(['kept.dxf'])
    expect(output.warnings[0]).toBe('先前')
    expect(output.warnings).not.toContain('没有 SVG，未写 DXF')
    await finishDirectRender({
      deps: testDeps(),
      outcomePath,
      input: {},
      suffix: '',
      format: 'png',
      check: false,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      figureType: 'flowchart',
      exportDxf: true,
    })
    expect(output.warnings).not.toContain('没有 SVG，未写 DXF')
    expect(output.dxfPaths).toEqual(['kept.dxf'])
  })

  it.each([
    { label: 'resolved office', targetOffice: 'cnipa' as const, layoutWarning: true },
    { label: 'no office', targetOffice: undefined, layoutWarning: false },
  ])('forwards $label through the chain fallback and the direct render', async ({ targetOffice, layoutWarning }) => {
    const stem = targetOffice === undefined ? 'no-office' : 'office'
    const path = join(dir, `${stem}.svg`)
    const outcomePath = join(dir, `${stem}.png`)
    writeFileSync(path, drawn)
    const output: GeneratePatentFigureOutput = {
      path: `${stem}.png`,
      absolutePath: outcomePath,
      format: 'png',
      engine: 'dot',
      figureNumber: 1,
      figureType: 'flowchart',
      figureDescription: '',
      numeralMap: [],
      components: [],
      connections: [],
      warnings: [],
      indexed: false,
    }
    const result = await deliverDotFigure({
      deps: testDeps({
        exportFigure: async () => ({ ok: false, code: 'render_failed', error: 'inkscape down' }),
      }),
      chain: true,
      format: 'png',
      svgPath: path,
      leadersActive: false,
      input: {},
      suffix: '',
      figureType: 'flowchart',
      dpi: undefined,
      style: 'grayscale',
      signal: new AbortController().signal,
      output,
      exportDxf: false,
      ...(targetOffice === undefined ? {} : { targetOffice }),
      check: false,
      renderDirect: async () => {
        writeFileSync(outcomePath, drawn)
        return outcomePath
      },
    })
    expect(result).toEqual({ path: outcomePath, leadersDelivered: false })
    expect(output.warnings.join(' ').includes('落版仅支持 SVG 输出')).toBe(layoutWarning)
  })

  it('does not write a DXF file when the SVG contains an image', async () => {
    const path = join(dir, 'photo.svg')
    writeFileSync(path, '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"><image href="a.png" width="10" height="10"/></svg>')
    const output = { warnings: [] as string[] }
    await expect(attachSiblingDxf(path, output, 'generate_patent_figure')).rejects.toThrow(/analyze_patent_figure/)
    expect(existsSync(join(dir, 'photo.dxf'))).toBe(false)
  })
})
