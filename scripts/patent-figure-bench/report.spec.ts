import { describe, expect, it } from 'vitest'
import type { SampleDefinition } from './sample-types.ts'
import type { EngineRecord, WorkerSampleResult } from './types.ts'
import { assembleReport, renderMarkdown, type RawMeasurement } from './report.ts'

function definition(id: string, engine: string, scenario: string, variant: SampleDefinition['variant']): SampleDefinition {
  return {
    id,
    engine,
    scenario,
    variant,
    runs: 3,
    async create() {
      throw new Error('create is not called by report tests')
    },
  }
}

function workerResult(timingsMs: number[], correct = true, workerPeak = 100): WorkerSampleResult {
  return {
    timingsMs,
    correct,
    checks: { ok: correct },
    workerPeakRssBytes: workerPeak * 1024 * 1024,
  }
}

const host = {
  platform: 'darwin' as const,
  arch: 'arm64',
  release: 'test',
  node: 'v24',
  fontFamily: 'PingFang SC',
  engineDir: '/tmp/engine',
}

const engines: EngineRecord[] = [{
  id: 'graphviz-wasm',
  name: 'Graphviz WASM',
  license: 'MIT',
  platforms: ['macOS', 'Linux', 'Windows'],
  fallback: 'CLI',
  hostVersion: '3.31.0',
  installBytes: 5 * 1024 * 1024,
  available: true,
}]

describe('report assembly', () => {
  it('summarizes latency, peak memory, bottlenecks, and comparisons', () => {
    const normal = definition('normal', 'graphviz-wasm', 'large-flowchart', 'normal')
    const stress = definition('stress', 'graphviz-wasm', 'large-flowchart', 'stress')
    const candidate = definition('candidate', 'inkscape', 'rasterization', 'comparison')
    const raw: RawMeasurement[] = [
      {
        sample: normal,
        runs: 10,
        result: workerResult([1, 2, 3, 4, 5]),
        peakTreeRssBytes: 80 * 1024 * 1024,
      },
      {
        sample: stress,
        runs: 10,
        result: workerResult([10, 20, 30, 40, 50]),
        peakTreeRssBytes: 180 * 1024 * 1024,
      },
      {
        sample: candidate,
        runs: 5,
        result: workerResult([5, 10, 15], true, 200),
        peakTreeRssBytes: null,
      },
    ]
    const report = assembleReport({
      host,
      engines,
      raw,
      pairs: [{ id: 'flow', engine: 'graphviz-wasm', normalSample: 'normal', stressSample: 'stress', note: 'note' }],
      comparisons: [{
        id: 'raster',
        changedComponent: 'rasterizer',
        baselineSample: 'stress',
        candidateSample: 'candidate',
        decision: 'retain-current',
        rationale: 'rationale',
      }],
      notEvaluated: [{ candidate: 'ocr', bottleneck: 'ocr', reason: 'not used' }],
      generatedAt: '2026-12-19T00:00:00.000Z',
    })
    expect(report.schemaVersion).toBe(1)
    expect(report.generatedAt).toBe('2026-12-19T00:00:00.000Z')
    expect(report.measurements[0]).toMatchObject({
      sample: 'normal',
      runs: 5,
      peakMemoryMiB: 100,
      workerPeakMemoryMiB: 100,
      correct: true,
      latencyMs: { p50Ms: 3, p95Ms: 5 },
    })
    expect(report.measurements[1]?.peakMemoryMiB).toBe(180)
    expect(report.measurements[2]?.peakMemoryMiB).toBe(200)
    expect(report.bottlenecks[0]).toMatchObject({
      id: 'flow',
      normalP95Ms: 5,
      stressP95Ms: 50,
      ratio: 10,
      reproduced: false,
      note: 'note',
    })
    expect(report.comparisons[0]).toMatchObject({
      id: 'raster',
      baselineP95Ms: 50,
      candidateP95Ms: 15,
      ratio: 0.3,
      changePct: -70,
      bothCorrect: true,
      decision: 'retain-current',
    })
    const markdown = renderMarkdown(report)
    expect(markdown).toContain('# Patent figure engine benchmark')
    expect(markdown).toContain('Reproduced bottlenecks: none')
    expect(markdown).toContain('| flow | graphviz-wasm | 5.00 | 50.0 | 10.00 | no | note |')
    expect(markdown).toContain('| raster | rasterizer | 50.0 | 15.0 | -70.0% | yes | retain-current |')
    expect(markdown).toContain('**ocr** (ocr): not used')
    expect(markdown).toContain('Graphviz WASM')
  })

  it('requires correctness for bottleneck reproduction and comparison decisions and filters covered gaps', () => {
    const normal = definition('normal', 'figure-checks', 'dense', 'normal')
    const stress = definition('stress', 'figure-checks', 'dense', 'stress')
    const candidate = definition('candidate', 'inkscape', 'rasterization', 'comparison')
    const wrongStress = {
      ...workerResult([100, 300, 400], false),
    }
    const raw: RawMeasurement[] = [
      { sample: normal, runs: 3, result: workerResult([1, 2, 3]), peakTreeRssBytes: null },
      { sample: stress, runs: 3, result: wrongStress, peakTreeRssBytes: null },
      { sample: candidate, runs: 3, result: workerResult([2, 3, 4], false), peakTreeRssBytes: null },
    ]
    const report = assembleReport({
      host,
      engines,
      raw,
      pairs: [{ id: 'dense', engine: 'figure-checks', normalSample: 'normal', stressSample: 'stress' }],
      comparisons: [{
        id: 'raster',
        changedComponent: 'rasterizer',
        baselineSample: 'normal',
        candidateSample: 'candidate',
        decision: 'retain-current',
        rationale: 'candidate faster',
      }],
      notEvaluated: [
        { candidate: 'dense-candidate', bottleneck: 'dense', reason: 'covered by failed reproduction' },
        { candidate: 'ocr', bottleneck: 'ocr', reason: 'not used' },
      ],
      generatedAt: '2026-12-19T00:00:00.000Z',
    })
    expect(report.bottlenecks[0]).toMatchObject({ reproduced: false })
    expect(report.bottlenecks[0]?.note).toContain('正确性')
    expect(report.comparisons[0]).toMatchObject({ bothCorrect: false, decision: 'not-assessed' })
    expect(report.comparisons[0]?.rationale).toContain('未同时通过正确性检查')
    expect(report.notEvaluated).toEqual([
      { candidate: 'dense-candidate', bottleneck: 'dense', reason: 'covered by failed reproduction' },
      { candidate: 'ocr', bottleneck: 'ocr', reason: 'not used' },
    ])

    const reproduced = assembleReport({
      host,
      engines,
      raw: [
        { sample: normal, runs: 3, result: workerResult([1, 2, 3]), peakTreeRssBytes: null },
        { sample: stress, runs: 3, result: workerResult([100, 300, 400]), peakTreeRssBytes: null },
      ],
      pairs: [{ id: 'dense', engine: 'figure-checks', normalSample: 'normal', stressSample: 'stress' }],
      comparisons: [],
      notEvaluated: [
        { candidate: 'dense-candidate', bottleneck: 'dense', reason: 'covered by reproduction' },
        { candidate: 'ocr', bottleneck: 'ocr', reason: 'not used' },
      ],
      generatedAt: '2026-12-19T00:00:00.000Z',
    })
    expect(reproduced.bottlenecks[0]?.reproduced).toBe(true)
    expect(reproduced.notEvaluated).toEqual([
      { candidate: 'ocr', bottleneck: 'ocr', reason: 'not used' },
    ])
  })

  it('marks reproduced bottlenecks and failed measurements without inventing timings', () => {
    const normal = definition('normal', 'figure-checks', 'dense', 'normal')
    const stress = definition('stress', 'figure-checks', 'dense', 'stress')
    const failed = definition('failed', 'inkscape', 'outline', 'stress')
    const raw: RawMeasurement[] = [
      { sample: normal, runs: 3, result: workerResult([1, 2, 3]), peakTreeRssBytes: null },
      { sample: stress, runs: 3, result: workerResult([100, 300, 400]), peakTreeRssBytes: null },
      {
        sample: failed,
        runs: 3,
        result: {
          timingsMs: [],
          correct: false,
          checks: { error: 'size limit' },
          workerPeakRssBytes: 0,
          error: 'worker failed',
        },
        peakTreeRssBytes: null,
      },
    ]
    const report = assembleReport({
      host,
      engines,
      raw,
      pairs: [
        { id: 'dense', engine: 'figure-checks', normalSample: 'normal', stressSample: 'stress' },
        { id: 'failed', engine: 'inkscape', normalSample: 'normal', stressSample: 'failed' },
      ],
      comparisons: [{
        id: 'missing',
        changedComponent: 'component',
        baselineSample: 'missing-a',
        candidateSample: 'missing-b',
        decision: 'not-assessed',
        rationale: 'missing',
      }],
      notEvaluated: [],
      generatedAt: '2026-12-19T00:00:00.000Z',
    })
    expect(report.bottlenecks[0]?.reproduced).toBe(true)
    expect(report.bottlenecks[0]?.ratio).toBe(133.33)
    expect(report.bottlenecks[1]).toMatchObject({ normalP95Ms: 3, stressP95Ms: null, reproduced: false })
    expect(report.measurements[2]).toMatchObject({
      runs: 0,
      correct: false,
      error: 'worker failed',
      latencyMs: { runs: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, firstMs: 0 },
    })
    expect(report.comparisons[0]).toMatchObject({
      baselineP95Ms: null,
      candidateP95Ms: null,
      ratio: null,
      changePct: null,
      bothCorrect: false,
      decision: 'not-assessed',
    })
    const markdown = renderMarkdown(report)
    expect(markdown).toContain('Reproduced bottlenecks: dense')
    expect(markdown).toContain('| failed | inkscape | outline | stress | 0 | n/a | n/a |')
    expect(markdown).toContain('no (worker failed)')
  })
})
