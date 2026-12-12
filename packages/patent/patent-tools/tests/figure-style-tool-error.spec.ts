import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resolveToolFigureStyle } from '../src/figure/style-io.ts'
import { StyleError } from '../src/figure/style.ts'
import { resolveFigureStyle } from '../src/tool/figure-run.ts'
import type { FigureContext } from '../src/tool/figure-run.ts'

/**
 * 工具侧体例解析的错误映射：体例文件不可读或 YAML 非法归 `setup_required`，
 * 字段、取值与白名单错误归 `invalid_tool_input`。
 */

const workDir = mkdtempSync(join(tmpdir(), 'dsh-figure-style-tool-'))
afterAll(() => { rmSync(workDir, { recursive: true, force: true }) })

/** 写一份所级体例文件，返回目录。 */
function officeDir(name: string, text: string): string {
  const dir = join(workDir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'cnipa.yml'), text)
  return dir
}

describe('resolveToolFigureStyle', () => {
  it('体例文件 YAML 非法时归 setup_required', async () => {
    const dir = officeDir('invalid-yaml', 'id: [unterminated')
    await expect(resolveToolFigureStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'mechanical.section',
    }, 'generate_structure_figure')).rejects.toMatchObject({
      code: 'setup_required',
      details: { tool: 'generate_structure_figure' },
    })
  })

  it('体例字段未知时归 invalid_tool_input', async () => {
    const dir = officeDir('unknown-field', [
      'id: firm-office',
      'version: 1',
      'basis: 所级基准',
      'office: cnipa',
      'bogusField: 1',
    ].join('\n'))
    await expect(resolveToolFigureStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'mechanical.section',
    }, 'generate_patent_figure')).rejects.toMatchObject({
      code: 'invalid_tool_input',
      details: { tool: 'generate_patent_figure' },
    })
  })

  it('手动标注工具同样按工具名映射体例错误', async () => {
    const dir = officeDir('annotate-unknown-field', [
      'id: firm-office',
      'version: 1',
      'basis: 所级基准',
      'office: cnipa',
      'bogusField: 1',
    ].join('\n'))
    await expect(resolveToolFigureStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'software.flow',
    }, 'add_patent_figure_references')).rejects.toMatchObject({
      code: 'invalid_tool_input',
      details: { tool: 'add_patent_figure_references' },
    })
  })

  it('相对体例目录没有工作区根时保留 setup_required', async () => {
    await expect(resolveToolFigureStyle({
      config: { figureStyleDir: 'relative/figure-styles' },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'mechanical.section',
    }, 'generate_patent_figure')).rejects.toMatchObject({ code: 'setup_required' })
  })

  it('合法体例返回解析结果', async () => {
    const dir = officeDir('valid', [
      'id: firm-office',
      'version: 1',
      'basis: 所级基准',
      'office: cnipa',
      'lineWidthsMm: { outline: 0.55 }',
    ].join('\n'))
    const style = await resolveToolFigureStyle({
      config: { figureStyleDir: dir },
      workspaceRoot: undefined,
      office: 'cnipa',
      typeId: 'mechanical.section',
    }, 'generate_patent_figure')
    expect(style.style.lineWidthsMm.outline).toBe(0.55)
  })
})

describe('resolveFigureStyle', () => {
  it('未登记的图型报 invalid_tool_input', async () => {
    const context: FigureContext = {
      deps: { render: async () => { throw new Error('本用例只验证图型校验') } },
      cwd: workDir,
      format: 'svg',
      engine: 'dot',
      style: 'grayscale',
      signal: new AbortController().signal,
      styleOffice: 'cnipa',
    }
    await expect(resolveFigureStyle(context, 'no-such-type')).rejects.toMatchObject({
      code: 'invalid_tool_input',
      details: { tool: 'generate_patent_figure' },
    })
  })

  it('注入解析器抛出的非体例错误原样穿透', async () => {
    const boom = new Error('解析器内部炸了')
    const context: FigureContext = {
      deps: {
        render: async () => { throw new Error('本用例只验证体例解析') },
        resolveStyle: async () => { throw boom },
      },
      cwd: workDir,
      format: 'svg',
      engine: 'dot',
      style: 'grayscale',
      signal: new AbortController().signal,
      styleOffice: 'cnipa',
    }
    await expect(resolveFigureStyle(context, 'mechanical.section')).rejects.toBe(boom)
  })

  it('注入解析器抛出的 StyleError 映射为工具错误', async () => {
    const context: FigureContext = {
      deps: {
        render: async () => {
          throw new Error('本用例只验证体例解析，不渲染')
        },
        resolveStyle: async () => {
          throw new StyleError('style_unknown_field', 'cnipa.yml', 'bogusField', '未知字段')
        },
      },
      cwd: workDir,
      format: 'svg',
      engine: 'dot',
      style: 'grayscale',
      signal: new AbortController().signal,
      styleOffice: 'cnipa',
    }
    await expect(resolveFigureStyle(context, 'mechanical.section')).rejects.toMatchObject({
      code: 'invalid_tool_input',
      details: { tool: 'generate_patent_figure' },
    })
  })
})
