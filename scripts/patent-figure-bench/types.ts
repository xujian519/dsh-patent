/**
 * Shared report types for the patent figure engine benchmark.
 *
 * Every value is JSON-serializable so the worker result and the parent report
 * cross the process boundary unchanged.
 *
 * @module patent-figure-bench/types
 */

/** A scalar reported as one correctness or detail check. */
export type CheckValue = boolean | number | string

/** Outcome of one measured sample call. */
export type SampleOutcome = {
  /** Whether the result satisfied every expected behavior. */
  readonly correct: boolean
  /** Named correctness facts, such as output presence or finding counts. */
  readonly checks: Readonly<Record<string, CheckValue>>
  /** Additional measured facts that are not pass/fail checks. */
  readonly details?: Readonly<Record<string, CheckValue>>
}

/** Sample variant used to compare a normal case with a stress case. */
export type SampleVariant = 'normal' | 'stress' | 'comparison' | 'accuracy'

/** Result one worker returns for one sample. */
export type WorkerSampleResult = {
  /** Wall-clock time of each measured call, in milliseconds. */
  readonly timingsMs: readonly number[]
  /** Whether every call satisfied its checks. */
  readonly correct: boolean
  /** Checks from the final call. */
  readonly checks: Readonly<Record<string, CheckValue>>
  /** Details from the final call. */
  readonly details?: Readonly<Record<string, CheckValue>>
  /** Worker process peak RSS in bytes (`process.resourceUsage().maxRSS` times 1024). */
  readonly workerPeakRssBytes: number
  /** Wall-clock time of the optional unmeasured warm-up call. */
  readonly warmupMs?: number
  /** Failure text when the sample could not complete. */
  readonly error?: string
}

/** Nearest-rank latency summary in milliseconds. */
export type LatencySummary = {
  /** Number of measured calls. */
  readonly runs: number
  /** Minimum call time. */
  readonly minMs: number
  /** 50th percentile (nearest rank). */
  readonly p50Ms: number
  /** 95th percentile (nearest rank). */
  readonly p95Ms: number
  /** Maximum call time. */
  readonly maxMs: number
  /** First (cold-start) call time. */
  readonly firstMs: number
}

/** One completed sample measurement. */
export type MeasurementRecord = {
  /** Sample id. */
  readonly sample: string
  /** Engine or subsystem under test. */
  readonly engine: string
  /** Bottleneck scenario name. */
  readonly scenario: string
  /** Normal, stress, comparison, or accuracy role. */
  readonly variant: SampleVariant
  /** Number of measured calls. */
  readonly runs: number
  /** Raw call times in milliseconds. */
  readonly timingsMs: readonly number[]
  /** Latency summary. */
  readonly latencyMs: LatencySummary
  /** Peak process-tree RSS observed by the parent, in MiB. */
  readonly peakMemoryMiB: number | null
  /** Worker-reported peak RSS, in MiB. */
  readonly workerPeakMemoryMiB: number | null
  /** Unmeasured warm-up call time in milliseconds, when the sample uses one. */
  readonly warmupMs?: number
  /** Whether every call passed its checks. */
  readonly correct: boolean
  /** Final-call checks. */
  readonly checks: Readonly<Record<string, CheckValue>>
  /** Final-call details. */
  readonly details?: Readonly<Record<string, CheckValue>>
  /** Failure text when the sample failed or did not run. */
  readonly error?: string
}

/** Bottleneck comparison criteria applied to one normal/stress pair. */
export type BottleneckCriteria = {
  /** Minimum stress P95 latency that counts as perceptible. */
  readonly minStressP95Ms: number
  /** Minimum ratio of stress P95 to normal P95. */
  readonly minRatioToNormal: number
}

/** Evaluation of one normal/stress pair. */
export type BottleneckRecord = {
  /** Scenario id. */
  readonly id: string
  /** Engine that owns the measured path. */
  readonly engine: string
  /** Normal-variant sample id. */
  readonly normalSample: string
  /** Stress-variant sample id. */
  readonly stressSample: string
  /** Criteria used to classify the pair. */
  readonly criteria: BottleneckCriteria
  /** Normal P95 in milliseconds, when both measurements exist. */
  readonly normalP95Ms: number | null
  /** Stress P95 in milliseconds, when both measurements exist. */
  readonly stressP95Ms: number | null
  /** Stress P95 divided by normal P95. */
  readonly ratio: number | null
  /** Whether the pair meets both reproduction criteria. */
  readonly reproduced: boolean
  /** Reason when the pair could not be evaluated. */
  readonly note?: string
}

/** Comparison of one single-component replacement against the current path. */
export type ComparisonRecord = {
  /** Comparison id. */
  readonly id: string
  /** The one component swapped between the two measurements. */
  readonly changedComponent: string
  /** Current implementation measurement id. */
  readonly baselineSample: string
  /** Candidate implementation measurement id. */
  readonly candidateSample: string
  /** Baseline P95 in milliseconds. */
  readonly baselineP95Ms: number | null
  /** Candidate P95 in milliseconds. */
  readonly candidateP95Ms: number | null
  /** Candidate P95 divided by baseline P95 (below 1 means faster). */
  readonly ratio: number | null
  /** Percentage change relative to the baseline (negative means faster). */
  readonly changePct: number | null
  /** Whether both sides passed their correctness checks. */
  readonly bothCorrect: boolean
  /** Decision recorded for this comparison. */
  readonly decision: 'retain-current' | 'adopt-candidate' | 'not-assessed'
  /** Short rationale for the decision. */
  readonly rationale: string
}

/** Static metadata plus host-measured version and size for one engine. */
export type EngineRecord = {
  /** Engine id. */
  readonly id: string
  /** Human-readable name. */
  readonly name: string
  /** License recorded from the installed package or distribution. */
  readonly license: string
  /** Operating systems the engine supports. */
  readonly platforms: readonly string[]
  /** Fallback or override mechanism when the engine is unavailable. */
  readonly fallback: string
  /** Installed version reported by the host, or `not-found`. */
  readonly hostVersion: string
  /** Measured installation size in bytes, when the host could measure it. */
  readonly installBytes: number | null
  /** Whether the host has a usable executable or package. */
  readonly available: boolean
  /** Optional notes about installation or scope. */
  readonly note?: string
  /** Optional per-component versions, licenses, and sizes for compound engines. */
  readonly components?: readonly {
    readonly name: string
    readonly version: string
    readonly license: string
    readonly bytes: number | null
  }[]
}

/** Top-level benchmark report. */
export type BenchmarkReport = {
  /** Report schema version. */
  readonly schemaVersion: 1
  /** ISO timestamp when the run finished. */
  readonly generatedAt: string
  /** Host details that affect timing. */
  readonly host: {
    readonly platform: string
    readonly arch: string
    readonly release: string
    readonly node: string
  }
  /** Measurements keyed by sample id, in definition order. */
  readonly measurements: readonly MeasurementRecord[]
  /** Normal/stress bottleneck evaluations. */
  readonly bottlenecks: readonly BottleneckRecord[]
  /** Single-component candidate comparisons. */
  readonly comparisons: readonly ComparisonRecord[]
  /** Engine versions, licenses, platform support, fallbacks, and install sizes. */
  readonly engines: readonly EngineRecord[]
  /** Candidate alternatives that were not compared because their bottleneck did not reproduce. */
  readonly notEvaluated: readonly {
    readonly candidate: string
    readonly bottleneck: string
    readonly reason: string
  }[]
}
