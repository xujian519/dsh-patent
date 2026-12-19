/**
 * Fresh-process worker that executes one benchmark sample and returns raw
 * timings and its own peak RSS.
 *
 * @module patent-figure-bench/worker
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { WorkerSampleResult } from './types.ts'
import { detectHost } from './host.ts'
import { sampleById } from './samples.ts'

/**
 * Convert a thrown value to a message.
 * @param error - Caught value.
 * @returns Error message.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Run all measured iterations of one sample in this process.
 * @param sampleId - Sample id from the registry.
 * @param runsOverride - Optional call count override.
 * @returns Timings, correctness, checks, and worker peak RSS.
 */
export async function runWorkerSample(sampleId: string, runsOverride?: number): Promise<WorkerSampleResult> {
  const definition = sampleById(sampleId)
  if (definition === undefined) {
    return {
      timingsMs: [],
      correct: false,
      checks: {},
      workerPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      error: `未知样例：${sampleId}`,
    }
  }
  const runs = runsOverride ?? definition.runs
  if (!Number.isInteger(runs) || runs < 1) {
    return {
      timingsMs: [],
      correct: false,
      checks: {},
      workerPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      error: `运行次数必须是正整数：${String(runs)}`,
    }
  }
  const dir = await mkdtemp(join(tmpdir(), `dsh-figbench-${definition.id}-`))
  const subprocess = new LocalSubprocessRuntime(new Context())
  const timingsMs: number[] = []
  try {
    const host = detectHost()
    const runner = await definition.create({ host, dir, subprocess })
    let allCorrect = true
    let lastChecks: WorkerSampleResult['checks'] = {}
    let lastDetails: WorkerSampleResult['details']
    let warmupMs: number | undefined
    const warmupCount = definition.warmup ?? 0
    for (let index = 0; index < warmupCount; index += 1) {
      const started = performance.now()
      await runner.run(-1 - index)
      warmupMs = performance.now() - started
    }
    for (let iteration = 0; iteration < runs; iteration += 1) {
      const started = performance.now()
      const outcome = await runner.run(iteration)
      timingsMs.push(performance.now() - started)
      allCorrect = allCorrect && outcome.correct
      lastChecks = outcome.checks
      lastDetails = outcome.details
    }
    return {
      timingsMs,
      correct: allCorrect,
      checks: lastChecks,
      ...(lastDetails === undefined ? {} : { details: lastDetails }),
      workerPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      ...(warmupMs === undefined ? {} : { warmupMs }),
    }
  } catch (error) {
    return {
      timingsMs,
      correct: false,
      checks: {},
      workerPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      error: errorMessage(error),
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
      // Temp cleanup failure must not hide the measurement result; keep the error non-fatal.
      void error
    })
  }
}
