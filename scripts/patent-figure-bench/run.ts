/**
 * Patent figure engine benchmark runner.
 *
 * The parent process runs each sample in a fresh Node worker so memory peaks
 * are isolated, polls the worker's process tree for peak RSS, and assembles a
 * JSON or Markdown report. Real engines (Graphviz, Inkscape, Chromium, Python
 * filing) are used through their production entry points.
 *
 * @module patent-figure-bench/run
 */

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectHost, startProcessTreeSampler } from './host.ts'
import { probeEngines } from './engines.ts'
import { BOTTLENECK_PAIRS, CANDIDATE_REVIEWS, COMPARISON_PAIRS, SAMPLE_DEFINITIONS } from './samples.ts'
import { assembleReport, renderMarkdown, type RawMeasurement } from './report.ts'
import type { BenchmarkReport, WorkerSampleResult } from './types.ts'
import { runWorkerSample } from './worker.ts'
import { signalProcessTree } from './sample-helpers.ts'

/** Prefix that separates the worker JSON from incidental stdout lines. */
const RESULT_MARKER = '__BENCH_RESULT__'

/** Hard wall-clock limit for one worker process. */
const WORKER_TIMEOUT_MS = 10 * 60_000

/** Parsed parent CLI options. */
type CliOptions = {
  readonly worker: boolean
  readonly sample?: string
  readonly runs?: number
  readonly only?: readonly string[]
  readonly format: 'markdown' | 'json'
  readonly out?: string
  readonly help: boolean
}

const USAGE = `Patent figure engine benchmark.

Usage:
  pnpm exec tsx scripts/patent-figure-bench/run.ts [options]

Options:
  --only <csv>         Run only samples whose id contains one of these comma-separated tokens
  --runs <n>           Override every sample's measured call count (diagnostics only)
  --format <fmt>       markdown (default) or json
  --out <path>         Also write the JSON report to this path
  --help               Show this help

Worker (internal):
  --worker --sample <id> [--runs <n>]
`

/**
 * Parse CLI arguments.
 * @param argv - Arguments after the script path.
 * @returns Parsed options.
 * @throws Error On unknown flags or missing values.
 */
export function parseBenchArgs(argv: readonly string[]): CliOptions {
  let worker = false
  let sample: string | undefined
  let runs: number | undefined
  let only: string[] | undefined
  let format: 'markdown' | 'json' = 'markdown'
  let out: string | undefined
  let help = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string
    const value = (): string => {
      const next = argv[index + 1]
      if (next === undefined) throw new Error(`${arg} 缺少取值`)
      index += 1
      return next
    }
    switch (arg) {
      case '--worker': worker = true; break
      case '--sample': sample = value(); break
      case '--runs': {
        const parsed = Number(value())
        if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--runs 必须是正整数')
        runs = parsed
        break
      }
      case '--only': only = value().split(',').map(part => part.trim()).filter(part => part !== ''); break
      case '--format': {
        const parsed = value()
        if (parsed !== 'markdown' && parsed !== 'json') throw new Error('--format 只接受 markdown 或 json')
        format = parsed
        break
      }
      case '--out': out = value(); break
      case '--help': case '-h': help = true; break
      default: throw new Error(`未知参数：${arg}`)
    }
  }
  return {
    worker,
    ...(sample === undefined ? {} : { sample }),
    ...(runs === undefined ? {} : { runs }),
    ...(only === undefined ? {} : { only }),
    format,
    ...(out === undefined ? {} : { out }),
    help,
  }
}

/**
 * Parse a worker-result payload.
 * @param stdout - Worker stdout.
 * @returns Parsed result, or undefined when no marker payload exists.
 */
function parseWorkerOutput(stdout: string): WorkerSampleResult | undefined {
  const marker = stdout.lastIndexOf(RESULT_MARKER)
  if (marker < 0) return undefined
  const raw = stdout.slice(marker + RESULT_MARKER.length).trim()
  try {
    return JSON.parse(raw) as WorkerSampleResult
  } catch (error) {
    // Malformed worker output is reported by the parent with the raw stdout tail.
    void error
    return undefined
  }
}

/**
 * Run one sample worker in a fresh Node process with a private temp directory.
 * @param sampleId - Sample id.
 * @param repoRoot - Repository root used as child cwd.
 * @param runsOverride - Optional run count override.
 * @returns Raw measurement for the parent report.
 */
async function runSampleProcess(sampleId: string, repoRoot: string, runsOverride?: number): Promise<RawMeasurement> {
  const definition = SAMPLE_DEFINITIONS.find(sample => sample.id === sampleId)
  if (definition === undefined) throw new Error(`未知样例：${sampleId}`)
  const script = fileURLToPath(import.meta.url)
  const argv = [
    ...process.execArgv,
    script,
    '--worker',
    '--sample',
    sampleId,
    ...(runsOverride === undefined ? [] : ['--runs', String(runsOverride)]),
  ]
  const child = spawn(process.execPath, argv, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  const sampler = child.pid === undefined ? undefined : startProcessTreeSampler(child.pid)
  let stdout = ''
  let stderr = ''
  const timeoutState = { timedOut: false }
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const close = new Promise<number | null>((resolveClose) => {
    child.on('close', (code) => { resolveClose(code) })
    child.on('error', () => { resolveClose(null) })
  })
  const timeoutMs = WORKER_TIMEOUT_MS
  const timeout = new Promise<number | null>((resolveTimeout) => {
    const timer = setTimeout(() => {
      timeoutState.timedOut = true
      signalProcessTree(child, 'SIGTERM')
      setTimeout(() => { signalProcessTree(child, 'SIGKILL') }, 1_000)
      setTimeout(() => { resolveTimeout(null) }, 2_000)
    }, timeoutMs)
    void close.finally(() => { clearTimeout(timer) })
  })
  const exitCode = await Promise.race([close, timeout])
  const peakTreeRssBytes = sampler?.stop() ?? null
  const parsed = parseWorkerOutput(stdout)
  const runs = runsOverride ?? definition.runs
  if (parsed !== undefined) {
    return { sample: definition, runs, result: parsed, peakTreeRssBytes }
  }
  return {
    sample: definition,
    runs,
    peakTreeRssBytes,
    result: {
      timingsMs: [],
      correct: false,
      checks: {},
      workerPeakRssBytes: 0,
      error: timeoutState.timedOut
        ? `worker 超时（${String(timeoutMs)} ms），已终止进程树`
        : `worker 退出码 ${String(exitCode)}，无法解析结果：${(stderr || stdout).slice(-500)}`,
    },
  }
}

/**
 * Run all selected samples and assemble the report.
 * @param options - Parsed parent options.
 * @returns Benchmark report.
 */
async function runBenchmark(options: CliOptions): Promise<BenchmarkReport> {
  const repoRoot = resolve(import.meta.dirname, '../..')
  const host = detectHost()
  const engines = probeEngines(host)
  const selected = SAMPLE_DEFINITIONS.filter(sample =>
    options.only === undefined || options.only.some(token => sample.id.includes(token)))
  if (selected.length === 0) throw new Error('没有匹配的样例；请检查 --only')
  const raw: RawMeasurement[] = []
  for (const [index, sample] of selected.entries()) {
    process.stderr.write(`[${String(index + 1)}/${String(selected.length)}] ${sample.id} ... `)
    const measurement = await runSampleProcess(sample.id, repoRoot, options.runs)
    let status = `ok (${measurement.result.timingsMs.length} runs)`
    if (!measurement.result.correct) {
      const errorSuffix = measurement.result.error === undefined ? '' : `: ${measurement.result.error}`
      status = `FAILED${errorSuffix}`
    }
    process.stderr.write(`${status}\n`)
    raw.push(measurement)
  }
  return assembleReport({
    host,
    engines,
    raw,
    pairs: BOTTLENECK_PAIRS,
    comparisons: COMPARISON_PAIRS,
    notEvaluated: CANDIDATE_REVIEWS,
    generatedAt: new Date().toISOString(),
  })
}

/**
 * Run the CLI entry point.
 * @param argv - Arguments after the script path.
 * @returns Process exit code.
 */
async function main(argv: readonly string[]): Promise<number> {
  let options: CliOptions
  try {
    options = parseBenchArgs(argv)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }
  if (options.help) {
    process.stdout.write(USAGE)
    return 0
  }
  if (options.worker) {
    if (options.sample === undefined) {
      process.stderr.write('--worker 需要 --sample\n')
      return 2
    }
    const result = await runWorkerSample(options.sample, options.runs)
    process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(result)}\n`)
    return 0
  }
  try {
    const report = await runBenchmark(options)
    const json = `${JSON.stringify(report, null, 2)}\n`
    process.stdout.write(options.format === 'json' ? json : `${renderMarkdown(report)}\n`)
    if (options.out !== undefined) {
      const target = resolve(options.out)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, json, 'utf8')
      process.stderr.write(`JSON report written to: ${target}\n`)
    }
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

const entry = process.argv[1]
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
