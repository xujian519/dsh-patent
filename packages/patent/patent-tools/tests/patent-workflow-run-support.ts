/**
 * patent_workflow_run 用例共用的夹具与辅助：原子与阶段处理器注册、模型、检索与作业注册表替身、
 * 工具执行上下文，以及各 spec 文件注册的临时目录与 Context 生命周期。
 * @module @deepseek-ai/dsh-patent-tools/tests/patent-workflow-run-support
 */

import { afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  globalAtomRegistry,
  globalStageHandlerRegistry,
  registerBuiltinAtoms,
  type PatentModelPort,
  type RuleEvaluator,
} from '@deepseek-ai/dsh-patent-core'
import { JobId } from '@deepseek-ai/dsh-jobs'
import type { JobHooks, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { type WorkflowRunJobRegistry } from '../src/tool/patent-workflow-run.ts'
import { slopGateAtom, SlopGateHandler } from '../src/atoms/slop-gate.ts'
import { tightenAtom, TightenHandler } from '../src/atoms/tighten.ts'
import { draftSpecificationAtom, DraftSpecificationHandler } from '../src/atoms/draft-specification.ts'
import { figureAnalysisAtom, FigureAnalysisHandler } from '../src/atoms/figure-analysis.ts'
import { figureConsistencyAtom } from '../src/atoms/figure-consistency.ts'
import { specCheckAtom, SpecCheckHandler } from '../src/atoms/spec-check.ts'
import { responseCheckAtom, ResponseCheckHandler } from '../src/atoms/response-check.ts'
import { responseLedgerAtom, ResponseLedgerHandler } from '../src/atoms/response-ledger.ts'
import { eligibilityAtom, EligibilityHandler } from '../src/atoms/eligibility.ts'
import { legalGapsAtom, LegalGapsHandler } from '../src/atoms/legal-gaps.ts'
import { admissibilityAtom, AdmissibilityHandler } from '../src/atoms/admissibility.ts'
import { disposeTrackedContexts } from './context-lifecycle.ts'

registerBuiltinAtoms()
// slop-gate、tighten、spec-check、response-check、eligibility 与 legal-gaps 依赖本包实现，真实注册在 apply()；
// 测试直接走包内实现，保证 manifest 校验与实际运行路径一致。
globalAtomRegistry.register(slopGateAtom)
globalStageHandlerRegistry.register(new SlopGateHandler())
globalAtomRegistry.register(tightenAtom)
globalStageHandlerRegistry.register(new TightenHandler())
globalAtomRegistry.register(draftSpecificationAtom)
globalStageHandlerRegistry.register(new DraftSpecificationHandler())
globalAtomRegistry.register(figureAnalysisAtom)
globalStageHandlerRegistry.register(new FigureAnalysisHandler())
globalAtomRegistry.register(figureConsistencyAtom)
globalStageHandlerRegistry.register({
  name: 'figure-consistency',
  category: 'gate',
  async execute() {
    return {
      figure_consistency_report: '附图标记一致性检查：本用例不适用。',
      figure_consistency_passed: true,
      figure_consistency_findings: [],
      figure_consistency_scope: 'not_applicable',
    }
  },
})
globalAtomRegistry.register(specCheckAtom)
globalStageHandlerRegistry.register(new SpecCheckHandler())
globalAtomRegistry.register(responseCheckAtom)
globalStageHandlerRegistry.register(new ResponseCheckHandler())
globalAtomRegistry.register(responseLedgerAtom)
globalStageHandlerRegistry.register(new ResponseLedgerHandler())
globalAtomRegistry.register(eligibilityAtom)
globalStageHandlerRegistry.register(new EligibilityHandler())
globalAtomRegistry.register(legalGapsAtom)
globalStageHandlerRegistry.register(new LegalGapsHandler())
globalAtomRegistry.register(admissibilityAtom)
globalStageHandlerRegistry.register(new AdmissibilityHandler())

/** 图模式规则门评估器替身；规则语料的 conformance 由 patent-rule 自身测试覆盖。 */
export const stubRuleEvaluator: RuleEvaluator = {
  id: 'test:stub-rules',
  evaluate: () => ({ verdict: 'pass', failures: [], evaluatedRules: 1 }),
}

/**
 * Tool execution context for a call from this spec. `withAgent` adds the
 * calling agent, which the tool reads for job ownership (`owner`) and for
 * binding its model port to a session.
 * @param withAgent - include a calling agent.
 * @returns the execution context the tool body reads.
 */
export function toolExec(
  withAgent = false,
  onAppend: (type: string, data: unknown) => void = () => {},
  sessionId = 'sess-1',
): Parameters<ToolDefinition['execute']>[1] {
  const agent = {
    id: sessionId,
    session: { id: sessionId, append: (type: string, data: unknown) => { onAppend(type, data) } },
  }
  const context = { signal: new AbortController().signal, ...(withAgent ? { agent } : {}) }
  return context as unknown as Parameters<ToolDefinition['execute']>[1]
}

export const exec = toolExec()

export function fakeModel(): PatentModelPort {
  return {
    stream: async function* (request) {
      const prompt = request.messages.map(m => m.content).join('\n')
      const text = prompt.includes('problem_insight')
        ? '{"problem_insight": [{"id": "P1", "problem": "p1", "insight": "i1"}]}'
        : '{"features": ["f1"], "problems": ["p1"], "effects": ["e1"]}'
      yield { type: 'delta', text }
      yield { type: 'done' }
    },
  }
}

/** Novelty graph model: answers each atom prompt with JSON its parser accepts. */
export function noveltyGraphModel(): PatentModelPort {
  return {
    stream: async function* (request) {
      const prompt = request.messages.map(m => m.content).join('\n')
      let text = '{}'
      if (prompt.includes('完整新颖性分析报告')) {
        text = '新颖性分析报告：权利要求相对于现有技术具备新颖性。'
      } else if (prompt.includes('技术分析助手')) {
        text = '{"features": ["f1"], "problems": ["p1"], "effects": ["e1"]}'
      } else if (prompt.includes('检索关键词')) {
        text = '{"keywords": ["f1"]}'
      } else if (prompt.includes('新颖性分析专家')) {
        text = '{"assessments": [{"feature": "f1", "prior_art": "", "disclosed": false, "reasoning": "未公开"}], "conclusion": "具备新颖性"}'
      }
      yield { type: 'delta', text }
      yield { type: 'done' }
    },
  }
}

export const fakeSearch = async () => []

/**
 * 最小 job 注册表替身：捕获 starter 的 hooks，由测试驱动结算；`list` 反映仍在跑的
 * job（结算即从列表移除），供并发防护的用例使用。每个 hook 同时登记进
 * {@link outstanding}，由 teardown 统一结算后再删临时目录。
 */
export function fakeJobRegistry(): {
  jobs: WorkflowRunJobRegistry
  started: JobSpec[]
  hooks: JobHooks[]
  progress: string[]
} {
  const started: JobSpec[] = []
  const hooks: JobHooks[] = []
  const progress: string[] = []
  const live = new Map<string, JobView>()
  return {
    started,
    hooks,
    progress,
    jobs: {
      list: caller => [...live.values()].filter(job => caller === undefined || job.owner === undefined || job.owner === caller),
      start: (spec) => {
        started.push(spec)
        const id = JobId(`patent-workflow-${started.length}`)
        live.set(id, {
          id,
          kind: spec.kind,
          label: spec.label,
          ...(spec.owner === undefined ? {} : { owner: spec.owner }),
          status: 'running',
          startedAt: 0,
          output: { total: 0, earliest: 0 },
        })
        const hook = spec.run({ id, append: () => {}, updateProgress: (line) => { progress.push(line) } })
        hooks.push(hook)
        outstanding.push(hook)
        void hook.done.then(() => { live.delete(id) })
        return id
      },
    },
  }
}

/** 受测试控制的模型：首个流调用挂起，直到 release() 被调用。 */
export function gatedModel(): { port: PatentModelPort; release: () => void } {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  return {
    release: () => { release() },
    port: {
      stream: async function* () {
        await gate
        yield { type: 'delta', text: '{"features": ["f1"], "problems": ["p1"], "effects": ["e1"]}' }
        yield { type: 'done' }
      },
    },
  }
}


/**
 * 本文件启动过的后台 run。带 caseId 的 run 把运行记录写进临时根目录，且是先写兄弟临时
 * 文件再 rename；删除目录时若 run 仍在写，递归删除会在 rename 落地前撞上那个临时文件
 * 而以 ENOTEMPTY 失败。teardown 先等它们结算。
 */
const outstanding: JobHooks[] = []

const tempRoots: string[] = []

/**
 * 创建并登记一个临时根目录，由 teardown 统一删除。
 * @returns 新建的临时根目录。
 */
export async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-patent-wf-'))
  tempRoots.push(root)
  return root
}

/** Register the shared lifecycle hooks in the importing spec file. */
export function useSpecLifecycle(): void {
  afterEach(disposeTrackedContexts)
  afterEach(async () => {
    await Promise.all(outstanding.splice(0).map(hook => hook.done))
    for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
  })
}
