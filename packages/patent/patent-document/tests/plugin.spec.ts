import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as Pkg from '@deepseek-ai/dsh-patent-document'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { fakeSubprocess, successHandle } from './helpers.ts'

describe('@deepseek-ai/dsh-patent-document plugin surface', () => {
  it('exports the function-plugin surface', () => {
    expect(Pkg.name).toBe('patent-document')
    expect(Pkg.inject).toEqual(['tools', 'subprocess'])
    expect(typeof Pkg.apply).toBe('function')
    expect(typeof Pkg.Config).toBe('function')
  })

  it('exports the document engine and tool factory', () => {
    expect(typeof Pkg.renderPatentDocument).toBe('function')
    expect(typeof Pkg.renderPdf).toBe('function')
    expect(typeof Pkg.findChrome).toBe('function')
    expect(typeof Pkg.buildBrandStyle).toBe('function')
    expect(typeof Pkg.mergeBrand).toBe('function')
    expect(typeof Pkg.loadBrandFromPath).toBe('function')
    expect(typeof Pkg.DocumentRenderError).toBe('function')
    expect(typeof Pkg.createRenderPatentDocumentTool).toBe('function')
    expect(typeof Pkg.renderDocumentResult).toBe('function')
    expect(Pkg.DEFAULT_OUTPUT_DIR).toBe('.dsh/documents')
  })

  it('registers render_patent_document through the plugin and unregisters it on dispose (HMR-safety)', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('subprocess', fakeSubprocess(() => successHandle()).runtime)
    const fiber = await ctx.plugin(Pkg, {})
    expect(ctx.tools.getAll().some(s => s.name === 'render_patent_document')).toBe(true)
    await fiber.dispose()
    expect(ctx.tools.getAll().some(s => s.name === 'render_patent_document')).toBe(false)
  })

  it('applies an explicit chromePath while outputRoot stays unset', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('subprocess', fakeSubprocess(() => successHandle()).runtime)
    Pkg.apply(ctx, Pkg.Config({ chromePath: '/usr/bin/chrome', outputRoot: 'out/docs', workbenchCaseRoot: '/cases' }))
    expect(ctx.tools.getAll().some(s => s.name === 'render_patent_document')).toBe(true)
  })

  /** A schema-valid claims-spec draft sufficient for one HTML render. */
  const draft = {
    meta: { caseNumber: 'CN2026-0003', title: '一种装置', applicant: '示例申请人', inventor: '示例发明人', agent: '示例代理', date: '2026-10-09' },
    claims: ['一种装置，其特征在于，包括示例部件。'],
    abstract: ['本发明公开一种装置。'],
    figureFiles: ['fig1.svg'],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于示例领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }

  /** Install the render plugin over a composition with no working-directory service. */
  async function renderWithoutWorkingDirectory() {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('subprocess', fakeSubprocess(() => successHandle()).runtime)
    Pkg.apply(ctx, Pkg.Config({}))
    return ctx
  }

  it('falls back to the Session header cwd without a working-directory service', async () => {
    const ctx = await renderWithoutWorkingDirectory()
    const dir = mkdtempSync(join(tmpdir(), 'dsh-plugin-cwd-'))
    try {
      const agent = { session: { header: { cwd: dir } } }
      const result = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: ToolCallId('plugin-cwd'),
        name: 'render_patent_document',
        arguments: { template: 'claims-spec', outputName: 'plugin-cwd', outputDir: 'docs', format: 'html', draft },
        agent: agent as never,
      })
      expect(result.isError).toBe(false)
      const value = result.value as { htmlPath: string }
      expect(value.htmlPath.startsWith(dir)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('propagates a non-availability error from the working-directory service', async () => {
    const ctx = await renderWithoutWorkingDirectory()
    ctx.provide('workingDirectory', { ensure: async () => { throw new Error('directory unavailable') } } as never)
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('plugin-cwd-error'),
      name: 'render_patent_document',
      arguments: { template: 'claims-spec', outputName: 'plugin-cwd-error', outputDir: 'docs', format: 'html', draft },
      agent: { session: { header: { cwd: '/tmp' } } } as never,
    })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('directory unavailable')
  })
})
