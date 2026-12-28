import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'
import * as Pkg from '@deepseek-ai/dsh-patent-filing'
import { DEFAULT_ENGINE_TIMEOUT_MS } from '@deepseek-ai/dsh-patent-filing'
import type { ManagedFilingDraftSaveResult } from '@deepseek-ai/dsh-patent-filing'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fakeSubprocess, stdoutHandle } from './helpers.ts'

/** Build report the packaged engine prints for a successful build. */
const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 3,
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

/** Verify report the packaged engine prints for a passing document. */
const VERIFY_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 2,
    numbering: '1..3',
    tables: 0,
    figures: 1,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

/** A python interpreter path that exists on the test host. */
function pythonStub(): { dir: string; path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-plugin-'))
  const path = join(dir, 'python3')
  writeFileSync(path, '#!/bin/sh\nexit 0\n')
  return { dir, path, cleanup: () => { rmSync(dir, { recursive: true, force: true }) } }
}

describe('@deepseek-ai/dsh-patent-filing plugin surface', () => {
  it('exports the function-plugin surface', () => {
    expect(Pkg.name).toBe('patent-filing')
    expect(Pkg.inject).toEqual(['tools', 'subprocess'])
    expect(typeof Pkg.apply).toBe('function')
    expect(typeof Pkg.Config).toBe('function')
  })

  it('exports the engine runner, tool factories, and asset resolvers', () => {
    expect(typeof Pkg.buildFiling).toBe('function')
    expect(typeof Pkg.verifyFiling).toBe('function')
    expect(typeof Pkg.validateContent).toBe('function')
    expect(typeof Pkg.findPython).toBe('function')
    expect(typeof Pkg.requirePython).toBe('function')
    expect(typeof Pkg.getAssetRoot).toBe('function')
    expect(typeof Pkg.getEngineDir).toBe('function')
    expect(typeof Pkg.defaultSpecPath).toBe('function')
    expect(typeof Pkg.defaultTemplatePath).toBe('function')
    expect(typeof Pkg.createBuildPatentFilingTool).toBe('function')
    expect(typeof Pkg.createVerifyPatentFilingTool).toBe('function')
    expect(typeof Pkg.renderBuildResult).toBe('function')
    expect(typeof Pkg.renderVerifyResult).toBe('function')
    expect(Pkg.DEFAULT_OUTPUT_DIR).toBe('.dsh/documents')
  })

  it('registers all tools through the plugin and unregisters them on dispose (HMR-safety)', async () => {
    const python = pythonStub()
    try {
      const ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.provide('subprocess', fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner)
      const fiber = await ctx.plugin(Pkg, { pythonPath: python.path })
      const names = ctx.tools.getAll().map(schema => schema.name)
      expect(names).toContain('build_patent_filing')
      expect(names).toContain('verify_patent_filing')
      expect(names).toContain('verify_patent_electronic_delivery')
      await fiber.dispose()
      const after = ctx.tools.getAll().map(schema => schema.name)
      expect(after).not.toContain('build_patent_filing')
      expect(after).not.toContain('verify_patent_filing')
      expect(after).not.toContain('verify_patent_electronic_delivery')
    } finally {
      python.cleanup()
    }
  })

  it('applies without optional config fields, taking the packaged defaults', async () => {
    const python = pythonStub()
    try {
      const ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.provide('subprocess', fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner)
      Pkg.apply(ctx, Pkg.Config({
        pythonPath: python.path,
        chromePath: '/usr/bin/chrome',
        outputRoot: 'out/docs',
        workbenchCaseRoot: '/cases',
      }))
      expect(ctx.tools.getAll().some(schema => schema.name === 'build_patent_filing')).toBe(true)
    } finally {
      python.cleanup()
    }
  })

  it('reports a missing interpreter at call time instead of blocking the mount', async () => {
    // 探测顺序的最后一跳是随包运行时；把 HOME 指向空目录、PATH 清空，才能确定地走到"找不到"分支。
    const saved = {
      home: process.env.HOME,
      dshHome: process.env.DSH_HOME,
      path: process.env.PATH,
      pythonPath: process.env.DSH_PYTHON_PATH,
      runtime: process.env.DSH_PRIMARY_RUNTIME,
    }
    const emptyHome = mkdtempSync(join(tmpdir(), 'dsh-filing-home-'))
    try {
      process.env.HOME = emptyHome
      process.env.DSH_HOME = ''
      Reflect.deleteProperty(process.env, 'DSH_PYTHON_PATH')
      Reflect.deleteProperty(process.env, 'DSH_PRIMARY_RUNTIME')
      process.env.PATH = ''
      expect(Pkg.findPython()).toBeUndefined()
      expect(() => Pkg.requirePython()).toThrow(/自带 python-docx 的解释器/)

      // 缺解释器是主机能力问题，不是部署配置错误：整份组合仍要挂得上，缺解释器只挡调用。
      const registered: string[] = []
      Pkg.apply({
        tools: { register: (tool: { name: string }) => { registered.push(tool.name) } },
        inject: () => undefined,
      } as never, Pkg.Config({}))
      expect(registered).toEqual(['build_patent_filing', 'save_patent_filing_draft', 'verify_patent_filing', 'verify_patent_electronic_delivery'])
    } finally {
      if (saved.home !== undefined) process.env.HOME = saved.home
      if (saved.dshHome !== undefined) process.env.DSH_HOME = saved.dshHome
      else Reflect.deleteProperty(process.env, 'DSH_HOME')
      if (saved.path !== undefined) process.env.PATH = saved.path
      if (saved.pythonPath !== undefined) process.env.DSH_PYTHON_PATH = saved.pythonPath
      if (saved.runtime !== undefined) process.env.DSH_PRIMARY_RUNTIME = saved.runtime
      rmSync(emptyHome, { recursive: true, force: true })
    }
  })

  it('rejects a configured interpreter path that does not exist', () => {
    expect(() => Pkg.findPython('/nonexistent/python3')).toThrow(/不存在/)
  })
})

describe('Config', () => {
  it('leaves outputRoot unset and defaults figureScale and timeoutMs', () => {
    const config = Pkg.Config({})
    expect(config.outputRoot).toBeUndefined()
    expect(config.workbenchCaseRoot).toBeUndefined()
    expect(config.figureScale).toBe(3)
    expect(config.timeoutMs).toBe(DEFAULT_ENGINE_TIMEOUT_MS)
    expect(config.figureCaptionGate).toBe('warning')
    expect(config.figureAbstractMinFontSizeMm).toBe(1)
    expect(config.pythonPath).toBeUndefined()
    expect(config.templatePath).toBeUndefined()
  })

  it('accepts explicit deployment values', () => {
    const config = Pkg.Config({
      pythonPath: '/usr/bin/python3',
      chromePath: '/usr/bin/chrome',
      templatePath: '/tpl.docx',
      specPath: '/spec.json',
      outputRoot: 'out/docs',
      workbenchCaseRoot: '/cases',
      figureScale: 4,
      timeoutMs: 300_000,
      figureCaptionGate: 'error',
      figureAbstractMinFontSizeMm: 1.4,
      contentHygienePolicy: { internalTraces: ['私有标记'] },
    })
    expect(config.pythonPath).toBe('/usr/bin/python3')
    expect(config.workbenchCaseRoot).toBe('/cases')
    expect(config.specPath).toBe('/spec.json')
    expect(config.figureScale).toBe(4)
    expect(config.timeoutMs).toBe(300_000)
    expect(config.figureCaptionGate).toBe('error')
    expect(config.figureAbstractMinFontSizeMm).toBe(1.4)
    expect(config.contentHygienePolicy).toEqual({ internalTraces: ['私有标记'] })
    expect(Pkg.Config({}).contentHygienePolicy).toEqual({})
  })

  it('rejects invalid content hygiene policy overrides at load', () => {
    const ctx = { tools: { register: () => {} }, get: () => undefined } as never
    expect(() => { Pkg.apply(ctx, Pkg.Config({ contentHygienePolicy: { unknownCategory: ['x'] } })) })
      .toThrow(/未知字段/)
    expect(() => { Pkg.apply(ctx, Pkg.Config({ contentHygienePolicy: { bodyPlaceholders: [' '] } })) })
      .toThrow(/空词条/)
  })

  it('rejects a non-positive figureScale and timeoutMs', () => {
    expect(() => Pkg.Config({ figureScale: 0 })).toThrow()
    expect(() => Pkg.Config({ timeoutMs: 0 })).toThrow()
    expect(() => Pkg.Config({ figureCaptionGate: 'loud' as never })).toThrow()
    expect(() => Pkg.Config({ figureAbstractMinFontSizeMm: 0 })).toThrow()
  })
})

describe('verify report is a domain result, not an infrastructure failure', () => {
  it('applies with a verify-only composition', async () => {
    const python = pythonStub()
    try {
      const ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.provide('subprocess', fakeSubprocess(() => stdoutHandle(VERIFY_REPORT)).spawner)
      Pkg.apply(ctx, Pkg.Config({ pythonPath: python.path }))
      expect(ctx.tools.getAll().some(schema => schema.name === 'verify_patent_filing')).toBe(true)
    } finally {
      python.cleanup()
    }
  })
})

describe('lazy capability service resolution', () => {
  const draft = {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
  const savedDraft: ManagedFilingDraftSaveResult = {
    status: 'committed',
    candidateId: 'candidate_11111111111111111111111111111111',
    candidateRecordId: `sha256:${'1'.repeat(64)}`,
    commitId: `sha256:${'2'.repeat(64)}`,
    resourceId: 'resource_11111111111111111111111111111111',
    revisionId: 'revision_11111111111111111111111111111111',
    snapshotDigest: `sha256:${'3'.repeat(64)}`,
    byteLength: 128,
  }

  async function filingContext(pythonPath: string, extra: Partial<Pkg.Config> = {}): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('subprocess', fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner)
    Pkg.apply(ctx, Pkg.Config({ pythonPath, ...extra }))
    return ctx
  }

  it('resolves patentFilingManaged per call and restores setup_required after withdrawal', async () => {
    const python = pythonStub()
    try {
      const ctx = await filingContext(python.path)
      const call = () => executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: ToolCallId('p05-save-draft'),
        name: 'save_patent_filing_draft',
        arguments: { draft },
      })

      const missing = await call()
      expect(missing.isError).toBe(true)
      if (!missing.isError) throw new Error('expected missing host failure')
      expect(missing.error?.info).toMatchObject({ code: 'setup_required' })

      const host = {
        async resolveManagedFilingScope() {
          return undefined
        },
        async saveManagedFilingDraft() {
          return savedDraft
        },
      }
      const withdraw = ctx.provide('patentFilingManaged', host)
      const late = await call()
      expect(late.isError).toBe(false)
      if (late.isError) throw new Error('expected late host to resolve')
      expect(late.value).toEqual(savedDraft)

      withdraw()
      const withdrawn = await call()
      expect(withdrawn.isError).toBe(true)
      if (!withdrawn.isError) throw new Error('expected withdrawn host failure')
      expect(withdrawn.error?.info).toMatchObject({ code: 'setup_required' })

      const withdrawRemounted = ctx.provide('patentFilingManaged', host)
      const remounted = await call()
      expect(remounted.isError).toBe(false)
      withdrawRemounted()
    } finally {
      python.cleanup()
    }
  })

  it('resolves patentFigureCapabilities per call and restores setup_required after withdrawal', async () => {
    const python = pythonStub()
    const root = mkdtempSync(join(tmpdir(), 'dsh-filing-capabilities-'))
    try {
      const figure = join(root, 'fig1.png')
      writeFileSync(figure, 'png')
      const ctx = await filingContext(python.path, { workbenchCaseRoot: root, figureEvidenceGate: 'error' })
      const call = () => executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: ToolCallId('p05-build-filing'),
        name: 'build_patent_filing',
        arguments: {
          draft: {
            ...draft,
            figureFiles: [figure],
            sections: { ...draft.sections, drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }] },
          },
          outputName: '能力晚到',
          caseId: 'case-1',
          acceptance_ref: `figure_acceptance@${'7'.repeat(64)}`,
        },
        agent: { session: { header: { cwd: root } } } as never,
      })

      const missing = await call()
      expect(missing.isError).toBe(true)
      if (!missing.isError) throw new Error('expected missing capability failure')
      expect(missing.error?.info).toMatchObject({ code: 'setup_required' })

      const provider: FigureCapabilityProviders = {
        verification: {
          async verify() {
            throw new Error('late-capability-provider-reached')
          },
        },
        artifacts: {
          async read() {
            throw new Error('late-capability-provider-reached')
          },
        },
        approvals: {
          async verify() {
            throw new Error('late-capability-provider-reached')
          },
        },
      }
      const withdraw = ctx.provide('patentFigureCapabilities', provider)
      const late = await call()
      expect(late.isError).toBe(true)
      if (!late.isError) throw new Error('expected provided capability to run')
      const lateText = late.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
      expect(lateText).toContain('late-capability-provider-reached')
      expect(late.error?.info).toMatchObject({ code: 'figure_evidence_rejected' })

      withdraw()
      const withdrawn = await call()
      expect(withdrawn.isError).toBe(true)
      if (!withdrawn.isError) throw new Error('expected withdrawn capability failure')
      expect(withdrawn.error?.info).toMatchObject({ code: 'setup_required' })

      const withdrawRemounted = ctx.provide('patentFigureCapabilities', provider)
      const remounted = await call()
      expect(remounted.isError).toBe(true)
      if (!remounted.isError) throw new Error('expected remounted capability to run')
      const remountedText = remounted.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
      expect(remountedText).toContain('late-capability-provider-reached')
      withdrawRemounted()
    } finally {
      python.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
