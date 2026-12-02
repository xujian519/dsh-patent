/**
 * Verify the deterministic plan compiler against every built-in grounds manifest.
 *
 * Checks coverage/annotation agreement, compilation for representative signals,
 * mandatory-stage preservation, deterministic digests, and that an invalid
 * selection annotation is rejected. Run via `pnpm run verify-plan-compiler`.
 */

import {
  compilePlan,
  coverageForProgram,
  derivePlanSignal,
  resolvePlanProgram,
  validateWorkflowManifest,
  type PlanProgram,
  type PlanSignal,
  type WorkflowManifest,
} from '@deepseek-ai/dsh-patent-core'
import { builtinPatentManifests } from '@deepseek-ai/dsh-patent-workflow'

const GATE = 'verify-plan-compiler'

const SAMPLE: Record<PlanProgram, string> = {
  invalidation: '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
  reexamination: '驳回理由：权利要求不具备创造性（专利法第22条第3款）。',
  design: '涉案专利与在先设计相同（专利法第23条第1款）。',
}

function emptySignal(): PlanSignal {
  return { source: 'input', grounds: [] }
}

function groundSignal(id: string): PlanSignal {
  return {
    source: 'input',
    grounds: [{ id, label: id, article: `article-${id}`, negated: false, matched: id }],
  }
}

function atomNamesOf(manifest: WorkflowManifest): Set<string> {
  return new Set(manifest.stages.flatMap(stage => stage.atom === undefined ? [] : [stage.atom]))
}

function projectionsOf(manifest: WorkflowManifest): Set<string> {
  return new Set(manifest.stages.flatMap(stage => (stage.consumes ?? []).filter(entry => entry.includes('#'))))
}

function check(
  manifest: WorkflowManifest,
  program: PlanProgram,
  label: string,
  signal: PlanSignal,
  problems: string[],
): void {
  const options = {
    mode: 'enforce' as const,
    atomNames: atomNamesOf(manifest),
    projections: projectionsOf(manifest),
  }
  try {
    const first = compilePlan(manifest, signal, coverageForProgram(program), options)
    const second = compilePlan(manifest, signal, coverageForProgram(program), options)
    if (first.digest !== second.digest) problems.push(`${label}: 同一信号两次编译摘要不同`)
    for (const stage of manifest.stages) {
      const kind = stage.selection?.kind
      if (kind === 'analysis' || kind === 'dependent') continue
      if (!first.selection.executed.includes(stage.id)) problems.push(`${label}: 必经阶段 ${stage.id} 被裁剪`)
    }
    validateWorkflowManifest(first.manifest, options)
  } catch (error) {
    problems.push(`${label}: 编译失败 ${String(error)}`)
  }
}

function main(): void {
  const problems: string[] = []
  let checked = 0
  for (const manifest of builtinPatentManifests) {
    const program = resolvePlanProgram(manifest)
    if (program === undefined) continue
    const coverage = coverageForProgram(program)
    const label = `${manifest.id}/${program}`

    check(manifest, program, `${label}/sample`, derivePlanSignal(program, SAMPLE[program], 'input'), problems)
    check(manifest, program, `${label}/empty`, emptySignal(), problems)
    check(manifest, program, `${label}/unknown`, groundSignal('unknown-ground'), problems)

    for (const stage of manifest.stages) {
      if (stage.selection?.kind !== 'analysis') continue
      for (const ground of stage.selection.requiresGrounds) {
        const entry = coverage[ground]
        if (entry === undefined) {
          problems.push(`${label}: 理由 ${ground} 不在覆盖表`)
        } else if (!('analyzedBy' in entry) || entry.analyzedBy !== stage.id) {
          problems.push(`${label}: 理由 ${ground} 未映射到分析阶段 ${stage.id}`)
        }
        check(manifest, program, `${label}/${ground}`, groundSignal(ground), problems)
        checked += 1
      }
    }
    for (const [ground, entry] of Object.entries(coverage)) {
      if (!('handledBy' in entry)) continue
      check(manifest, program, `${label}/${ground}`, groundSignal(ground), problems)
      checked += 1
    }

    // Negative control: an analysis stage without a grounds list must be rejected.
    const sample = compilePlan(manifest, derivePlanSignal(program, SAMPLE[program], 'input'), coverage, {
      mode: 'enforce',
      atomNames: atomNamesOf(manifest),
      projections: projectionsOf(manifest),
    })
    const broken: WorkflowManifest = {
      ...sample.manifest,
      stages: [
        {
          id: 'bad-selection',
          strategy: 'chain',
          description: '非法选择标注',
          selection: { kind: 'analysis', requiresGrounds: [] },
        },
      ],
    }
    let rejected = false
    try {
      validateWorkflowManifest(broken)
    } catch {
      rejected = true
    }
    if (!rejected) problems.push(`${label}: 空的 requiresGrounds 未被拒绝`)
  }

  if (problems.length > 0) {
    console.error(`${GATE}: ${String(problems.length)} problem(s):`)
    for (const problem of problems) console.error(`  ${problem}`)
    process.exitCode = 1
    return
  }
  console.log(`${GATE}: ${String(checked)} 个理由信号全部通过；必经阶段、确定性与反例检查通过。`)
}

main()
