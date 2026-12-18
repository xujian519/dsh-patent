/**
 * Sample definition and runner contracts shared by the figure benchmark.
 *
 * @module patent-figure-bench/sample-types
 */

import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { HostEnvironment } from './host.ts'
import type { SampleOutcome, SampleVariant } from './types.ts'

/** Setup values supplied once per sample worker. */
export type SampleSetup = {
  /** Detected host environment. */
  readonly host: HostEnvironment
  /** Private temporary directory owned by this worker. */
  readonly dir: string
  /** Production subprocess runtime for renderer and engine ports. */
  readonly subprocess: SubprocessRuntime
}

/** One runnable sample instance; closure state persists across its measured runs. */
export type SampleRunner = {
  /**
   * Execute one measured call and return its correctness checks.
   * @param iteration - Zero-based run index.
   * @returns Outcome for this call, or a promise for asynchronous paths.
   */
  run(iteration: number): Promise<SampleOutcome> | SampleOutcome
}

/** Definition registered with the benchmark worker. */
export type SampleDefinition = {
  /** Stable sample id. */
  readonly id: string
  /** Engine or subsystem under test. */
  readonly engine: string
  /** Scenario name. */
  readonly scenario: string
  /** Normal, stress, comparison, or accuracy role. */
  readonly variant: SampleVariant
  /** Default measured call count. */
  readonly runs: number
  /** Unmeasured warm-up calls executed before the measured loop; defaults to zero. */
  readonly warmup?: number
  /**
   * Prepare deterministic input and return the measured runner.
   * @param setup - Host, temp directory, and subprocess runtime.
   * @returns Runner, or a promise for asynchronous setup.
   */
  create(setup: SampleSetup): Promise<SampleRunner> | SampleRunner
}
