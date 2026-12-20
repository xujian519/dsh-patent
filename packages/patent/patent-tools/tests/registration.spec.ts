import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { globalAtomRegistry, globalStageHandlerRegistry } from '@deepseek-ai/dsh-patent-core'
import { builtinPatentManifests } from '@deepseek-ai/dsh-patent-workflow'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as tool from '../src/index.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/** Tests that load the plugin publish the process directory as the deployment workspace. */
function publishWorkspace(ctx: Context): void {
  const key: string = 'sandboxPolicy'
  ctx.provide(key, { workspaceRoot: process.cwd() })
}

/** 专利部署显式放宽到 32：披露链 30 阶段，默认哨兵 29 会拒绝加载。 */
const PLUGIN_CONFIG = { workflowStageBudget: 32 } as const

/**
 * The 44 always-registered tools (render_patent_document is owned by dsh-patent-document;
 * patent_case_anchors is added only while patentKnowledge is mounted).
 */
const EXPECTED_TOOLS = [
  'patent_search',
  'patent_metadata',
  'patent_legal_status',
  'law_search',
  'patent_case_search',
  'patent_corpus_status',
  'patent_wiki_search',
  'patent_kg_query',
  'patent_eval',
  'draft_claims',
  'draft_specification',
  'validate_specification',
  'assemble_patent_figures',
  'rule_check',
  'claim_lint',
  'review_patent_application',
  'domain_check',
  'parse_office_action',
  'patent_worker_validate',
  'patent_plan_task',
  'recognize_chemical_structure',
  'patent_analysis_report',
  'claim_chart_build',
  'patent_workflow_run',
  'flexible_plan',
  'triz_contradiction_analysis',
  'analyze_patent_figure',
  'check_patent_figure_consistency',
  'check_claim_figure_coverage',
  'compare_patent_figure_analysis',
  'evaluate_evidence',
  'search_patent_figure',
  'generate_patent_figure',
  'generate_structure_figure',
  'build_pdir_figure_artifact',
  'add_patent_figure_references',
  'verify_patent_figure',
  'preview_patent_figure',
  'record_figure_review',
  'patent_pdf_download',
  'knowledge_note_save',
  'workbench_link_patent_case',
  'matter_log_append',
  'response_diff',
]

/**
 * Atoms a complete composition registers: patent-core's 35 built-ins plus
 * the eleven package atoms this package registers (`slop-gate`, `tighten`,
 * `draft-specification`, `figure-analysis`, `figure-consistency`, `spec-check`,
 * `response-check`, `response-ledger`, `eligibility`, `legal-gaps`,
 * `admissibility`), not `registerBuiltinAtoms`.
 */
const REGISTERED_ATOMS = [
  'admissibility',
  'adversary-model',
  'adversary-review',
  'amendment-basis',
  'approval-gate',
  'citation-check',
  'claim-breadth',
  'claim-chart',
  'claim-lint',
  'claim-strategy',
  'compare',
  'conflicting-application',
  'coverage',
  'dispute-framing',
  'dispute-framing-refine',
  'draft-claims',
  'draft-quality-ledger',
  'draft-review',
  'draft-specification',
  'eligibility',
  'enablement-report',
  'evidence-check',
  'extract',
  'figure-analysis',
  'figure-consistency',
  'groundedness',
  'grounds',
  'keywords',
  'legal-gaps',
  'merge',
  'novelty',
  'numeric-range',
  'oa-parse',
  'pfe-consistency',
  'prior-art-filter',
  'problem-check',
  'reasoning',
  'response-check',
  'response-ledger',
  'response-plan',
  'revision-ledger',
  'search',
  'slop-gate',
  'spec-check',
  'tighten',
  'time-baseline',
]

/** Atoms the built-in manifests declare; `compare`/`reasoning` are graph-only. */
const DECLARED_ATOMS = REGISTERED_ATOMS.filter(name => name !== 'compare' && name !== 'reasoning')

describe('@deepseek-ai/dsh-patent-tools registration', () => {
  it('exports the function-plugin surface', () => {
    expect(tool.name).toBe('patent-tools')
    expect(tool.inject).toContain('tools')
    expect(typeof tool.apply).toBe('function')
  })

  it('registers all 44 always-on tools via ctx.plugin (direct mount)', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    // Exact (order-insensitive) match: a missing, extra, or renamed tool fails.
    expect(ctx.tools.getAll().map(s => s.name).sort()).toEqual([...EXPECTED_TOOLS].sort())
  })

  it('unregisters every registered tool when its contributing fiber is disposed (HMR-safety)', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    const fiber = await ctx.plugin(tool, PLUGIN_CONFIG)
    expect(ctx.tools.getAll().map(s => s.name).sort()).toEqual([...EXPECTED_TOOLS].sort())
    await fiber.dispose()
    expect(ctx.tools.getAll().map(s => s.name)).toEqual([])
  })

  it('does not register render_patent_document (owned by dsh-patent-document)', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    const names = ctx.tools.getAll().map(s => s.name)
    expect(names).not.toContain('render_patent_document')
  })

  it('fails plugin load when a built-in manifest targets another guideline revision', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await expect(ctx.plugin(tool, {
      ...PLUGIN_CONFIG,
      guidelineRevision: '2026 年修订版（2026-01-01 施行）',
    })).rejects.toThrow(/guidelineRevision/)
  })

  it('fails plugin load when a manifest exceeds the configured stage budget', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await expect(ctx.plugin(tool, { workflowStageBudget: 20 }))
      .rejects.toThrow(/patent_disclosure_v1 的阶段数 30 超出预算 20/)
  })

  it('未配置 workflowStageBudget 时默认哨兵 29 拒绝 30 阶段披露链', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await expect(ctx.plugin(tool, {}))
      .rejects.toThrow(/patent_disclosure_v1 的阶段数 30 超出预算 29/)
  })

  it('fails plugin load when a manifest exceeds the configured model-calling stage budget', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await expect(ctx.plugin(tool, { ...PLUGIN_CONFIG, workflowLlmStageBudget: 8 }))
      .rejects.toThrow(/patent_disclosure_v1 的模型调用阶段数 14 超出预算 8/)
  })

  it('accepts budgets raised to the current built-in manifest sizes', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, {
      workflowStageBudget: 32,
      workflowLlmStageBudget: 14,
      maxSearchRounds: 3,
      coverageThreshold: 2,
      maxResultsPerRound: 5,
    })
    expect(ctx.tools.getAll().map(schema => schema.name)).toContain('patent_workflow_run')
  })

  it('每个内置 manifest 声明的 atom 在完整组合下都有契约与 handler（跨包注册：十一个 patent-tools 原子属本包）', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    const declared = new Set(
      builtinPatentManifests.flatMap(manifest =>
        manifest.stages.flatMap(stage => (stage.atom === undefined ? [] : [stage.atom])),
      ),
    )
    // 断言集合非空，避免 manifest 全部去掉 atom 后本用例空转变绿。
    expect([...declared].sort()).toEqual(DECLARED_ATOMS)
    for (const name of declared) {
      expect(globalAtomRegistry.lookup(name)?.name).toBe(name)
      expect(globalStageHandlerRegistry.lookup(name)?.name).toBe(name)
    }
  })

  it('flexible_plan 的 atom 参数说明覆盖每个已注册原子（新增原子即须同步说明）', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    // 完整组合后注册表含 patent-core 的 34 个内置 + 本包注册的 slop-gate、draft-specification、spec-check、response-check、eligibility 与 legal-gaps。
    expect(globalAtomRegistry.list().map(atom => atom.name).sort()).toEqual(REGISTERED_ATOMS)
    for (const atom of globalAtomRegistry.list()) {
      expect(tool.ATOM_PARAM_DESCRIPTION).toContain(atom.name)
    }
  })
})

describe('model route fallback (B4)', () => {
  it('builds a real port from the deployment default route when Config omits provider/model', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }) })
    let streamed = false
    ctx.provide('llm', {
      stream: async function* () {
        streamed = true
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    // claim_chart_build needs a model port: with the default route fallback it
    // must reach the llm stream instead of throwing setup_required.
    const def = ctx.tools.get('claim_chart_build')
    expect(def).toBeDefined()
    // 空 LLM 响应会让 claim-chart 降级抛 tool_execution_failed——这正是真实
    // 端口被使用的证据；关键是绝不能抛 setup_required（那是 fail-loud 桩）。
    try {
      await def!.execute({
        claim_text: '1. 一种装置',
        targets: [],
        mode: 'patentability',
      }, {} as never)
    } catch (error) {
      const code = (error as { code?: string }).code
      expect(code).not.toBe('setup_required')
    }
    expect(streamed).toBe(true)
  })

  it('fails loud with setup_required only when neither Config nor the deployment default resolves', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    const def = ctx.tools.get('claim_chart_build')
    expect(def).toBeDefined()
    await expect(def!.execute({ claim_text: '1. 一种装置', targets: [], mode: 'patentability' }, {} as never))
      .rejects.toMatchObject({ code: 'setup_required' })
  })

  /** Minimal agent face a model-consuming tool reads: session log + live selection. */
  function agentAt(selection: { provider: string; model: string } | undefined): Record<string, unknown> {
    return {
      id: 'session-1',
      session: { id: 'session-1', append: () => ({}) },
      model: { current: () => selection },
    }
  }

  /** Run claim_chart_build to its first model call; an empty response makes it fail afterwards. */
  async function runClaimChart(
    def: { execute: (args: never, exec: never) => Promise<unknown> },
    exec: Record<string, unknown>,
  ): Promise<void> {
    try {
      await def.execute(
        { claim_text: '1. 一种装置', targets: [], mode: 'patentability' } as never,
        exec as never,
      )
    } catch (error) {
      // The model call is the observable; the empty response fails the tool afterwards.
      void error
    }
  }

  it('routes through the calling Agent current model over the deployment default', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deployment', model: 'deployment-model' }) })
    const seen: Array<{ provider: string; model: string }> = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string }) {
        seen.push({ provider: options.provider, model: options.model })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)

    await runClaimChart(ctx.tools.get('claim_chart_build')!, {
      agent: agentAt({ provider: 'agent-provider', model: 'agent-model' }),
    })

    expect(seen.at(-1)).toEqual({ provider: 'agent-provider', model: 'agent-model' })
  })

  it('re-resolves the deployment default when each call starts', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    let current = { provider: 'first-provider', model: 'first-model' }
    ctx.provide('agentDefaultModel', { currentSelection: () => current })
    const seen: Array<{ provider: string; model: string }> = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string }) {
        seen.push({ provider: options.provider, model: options.model })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)

    current = { provider: 'second-provider', model: 'second-model' }
    await runClaimChart(ctx.tools.get('claim_chart_build')!, { signal: new AbortController().signal })

    expect(seen.at(-1)).toEqual(current)
  })

  it('keeps an explicitly configured route ahead of the Agent model', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deployment', model: 'deployment-model' }) })
    const seen: Array<{ provider: string; model: string }> = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string }) {
        seen.push({ provider: options.provider, model: options.model })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { ...PLUGIN_CONFIG, provider: 'fixed-provider', model: 'fixed-model' })

    await runClaimChart(ctx.tools.get('claim_chart_build')!, {
      agent: agentAt({ provider: 'agent-provider', model: 'agent-model' }),
    })

    expect(seen.at(-1)).toEqual({ provider: 'fixed-provider', model: 'fixed-model' })
  })

  it('binds the session to the deployment-default port when the Agent names no model', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deployment', model: 'deployment-model' }) })
    const seen: Array<{ provider: string; model: string; sessionId?: string; maxTokens?: number }> = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string; sessionId?: string; maxTokens?: number }) {
        seen.push({
          provider: options.provider,
          model: options.model,
          ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
          ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
        })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, { ...PLUGIN_CONFIG, maxTokens: 4096 })

    await runClaimChart(ctx.tools.get('claim_chart_build')!, { agent: agentAt(undefined) })

    expect(seen.at(-1)).toMatchObject({
      provider: 'deployment',
      model: 'deployment-model',
      sessionId: 'session-1',
      maxTokens: 4096,
    })
  })

  it('fails setup_required and records the load-time route when the default disappears', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    let current: { provider: string; model: string } | undefined = { provider: 'initial-provider', model: 'initial-model' }
    ctx.provide('agentDefaultModel', { currentSelection: () => current })
    ctx.provide('llm', {
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)
    current = undefined

    const appended: Array<{ provider?: string; model?: string }> = []
    const agent = {
      id: 'session-1',
      session: {
        id: 'session-1',
        append: (type: string, data: { provider?: string; model?: string }) => {
          if (type === 'patent/model-call') appended.push(data)
          return {}
        },
      },
      model: { current: () => undefined },
    }

    const def = ctx.tools.get('claim_chart_build')
    expect(def).toBeDefined()
    await expect(def!.execute(
      { claim_text: '1. 一种装置', targets: [], mode: 'patentability' },
      { agent } as never,
    )).rejects.toMatchObject({ code: 'setup_required' })

    expect(appended.at(-1)).toMatchObject({ provider: 'initial-provider', model: 'initial-model' })
  })

  it('routes through the Agent model when no deployment default resolved at load', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: '', model: '' }) })
    const seen: Array<{ provider: string; model: string }> = []
    ctx.provide('llm', {
      stream: async function* (options: { provider: string; model: string }) {
        seen.push({ provider: options.provider, model: options.model })
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    publishWorkspace(ctx)
    await ctx.plugin(tool, PLUGIN_CONFIG)

    await runClaimChart(ctx.tools.get('claim_chart_build')!, {
      agent: agentAt({ provider: 'agent-provider', model: 'agent-model' }),
    })

    expect(seen.at(-1)).toEqual({ provider: 'agent-provider', model: 'agent-model' })
  })
})
