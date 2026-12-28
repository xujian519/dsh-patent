import { describe, expect, it } from 'vitest'
import { SERIAL_BENCH_FILES } from './run-bench-suite.ts'

describe('benchmark suite scheduling', () => {
  it.each([
    'benchmarks/session-corpus/projection-list.bench.ts',
    'benchmarks/session-corpus/session-corpus.bench.ts',
  ])('runs %s without a parallel corpus sibling', (file) => {
    expect(SERIAL_BENCH_FILES).toContain(file)
  })
})
