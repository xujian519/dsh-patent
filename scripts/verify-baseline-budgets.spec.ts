import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listBaselines, measureBaseline, verifyBaselineBudgets } from './verify-baseline-budgets.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * Write a fixture repository holding the given `scripts/` files.
 * @param files - file name to JSON value.
 * @returns the fixture repository root.
 */
function repo(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-baseline-budgets-'))
  roots.push(root)
  mkdirSync(join(root, 'scripts'))
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(root, 'scripts', name), `${JSON.stringify(value, null, 2)}\n`)
  }
  return root
}

/** A fixture whose two baselines sit at their ceilings and whose third is exempt. */
function withinBudgets(): string {
  return repo({
    'baseline-budgets.json': {
      budgets: {
        'scripts/inventory-baseline.json': { metric: 'recorded-counts', ceiling: { allowances: 4 } },
        'scripts/pairs-baseline.json': { metric: 'array-lengths', ceiling: { pairs: 2 } },
      },
      exempt: { 'scripts/registry-baseline.json': 'Records an enabled set, not tolerated findings.' },
    },
    'inventory-baseline.json': { 'packages/a/src/x.ts': { aaaaaaaa: 3 }, 'packages/b/src/y.ts': { bbbbbbbb: 1 } },
    'pairs-baseline.json': { minTokens: 60, pairs: [{ id: 1 }, { id: 2 }] },
    'registry-baseline.json': { modes: { standard: true } },
  })
}

describe('baseline measurements', () => {
  it('sums every recorded allowance of an inventory baseline', () => {
    expect(measureBaseline({ 'a.ts': { fingerprint: 2 }, 'b.ts': { one: 1, two: 3 } }, 'recorded-counts'))
      .toEqual({ allowances: 6 })
  })

  it('measures every top-level array of a pair baseline', () => {
    expect(measureBaseline({ minTokens: 60, pairs: [1, 2], crossDomainPairs: [] }, 'array-lengths'))
      .toEqual({ pairs: 2, crossDomainPairs: 0 })
  })

  it('counts the keys of every top-level object of a divergence baseline', () => {
    expect(measureBaseline({ rows: { first: {}, second: {} }, rowSets: { only: {} } }, 'key-counts'))
      .toEqual({ rows: 2, rowSets: 1 })
  })

  it('reads the skipped count of every platform of a skip baseline', () => {
    expect(measureBaseline({ darwin: { cases: 10, skipped: 2 }, linux: { cases: 10, skipped: 0 } }, 'skip-budget'))
      .toEqual({ darwin: 2, linux: 0 })
  })

  it('rejects a baseline that is not a JSON object', () => {
    expect(() => measureBaseline([], 'recorded-counts')).toThrow(/must be a JSON object/)
  })
})

describe('baseline budgets', () => {
  it('lists only the recorded baselines in scripts/', () => {
    const root = withinBudgets()
    writeFileSync(join(root, 'scripts', 'doc-budgets.manifest.json'), '{}\n')
    expect(listBaselines(root)).toEqual([
      'scripts/inventory-baseline.json',
      'scripts/pairs-baseline.json',
      'scripts/registry-baseline.json',
    ])
  })

  it('accepts baselines at their ceilings', () => {
    const report = verifyBaselineBudgets(withinBudgets())
    expect(report.measurements).toEqual({
      'scripts/inventory-baseline.json': { allowances: 4 },
      'scripts/pairs-baseline.json': { pairs: 2 },
    })
    expect(report.shrinkable).toEqual([])
  })

  it('reports a ceiling that can come down', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/inventory-baseline.json': { metric: 'recorded-counts', ceiling: { allowances: 9 } } },
        exempt: {},
      },
      'inventory-baseline.json': { 'a.ts': { fingerprint: 4 } },
    })
    expect(verifyBaselineBudgets(root).shrinkable)
      .toEqual(['scripts/inventory-baseline.json can lower allowances from 9 to 4'])
  })

  it('rejects a baseline above its ceiling', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/pairs-baseline.json': { metric: 'array-lengths', ceiling: { pairs: 1 } } },
        exempt: {},
      },
      'pairs-baseline.json': { pairs: [1, 2] },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/pairs-baseline\.json measures pairs = 2 above its ceiling 1/)
  })

  it('rejects a measurement with no ceiling', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/pairs-baseline.json': { metric: 'array-lengths', ceiling: { pairs: 2 } } },
        exempt: {},
      },
      'pairs-baseline.json': { pairs: [1], crossDomainPairs: [1] },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/pairs-baseline\.json measures crossDomainPairs = 1 with no ceiling/)
  })

  it('rejects a ceiling its metric does not measure', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/inventory-baseline.json': { metric: 'recorded-counts', ceiling: { allowances: 1, files: 1 } } },
        exempt: {},
      },
      'inventory-baseline.json': { 'a.ts': { fingerprint: 1 } },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/inventory-baseline\.json records a ceiling for files, which its metric does not measure/)
  })

  it('rejects a baseline the manifest does not record', () => {
    const root = repo({
      'baseline-budgets.json': { budgets: {}, exempt: {} },
      'orphan-baseline.json': { 'a.ts': { fingerprint: 1 } },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/orphan-baseline\.json has neither a budget nor an exemption reason/)
  })

  it('rejects a manifest entry whose file is absent', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/missing-baseline.json': { metric: 'recorded-counts', ceiling: { allowances: 1 } } },
        exempt: {},
      },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/missing-baseline\.json is recorded in the manifest but absent from scripts\//)
  })

  it('rejects a baseline recorded as both a budget and an exemption', () => {
    const root = repo({
      'baseline-budgets.json': {
        budgets: { 'scripts/inventory-baseline.json': { metric: 'recorded-counts', ceiling: { allowances: 1 } } },
        exempt: { 'scripts/inventory-baseline.json': 'Also exempt.' },
      },
      'inventory-baseline.json': { 'a.ts': { fingerprint: 1 } },
    })
    expect(() => verifyBaselineBudgets(root))
      .toThrow(/scripts\/inventory-baseline\.json is recorded as both a budget and an exemption/)
  })

  it('rejects an exemption without a reason', () => {
    const root = repo({
      'baseline-budgets.json': { budgets: {}, exempt: { 'scripts/registry-baseline.json': '  ' } },
      'registry-baseline.json': { modes: {} },
    })
    expect(() => verifyBaselineBudgets(root)).toThrow(/invalid exemption reason: scripts\/registry-baseline\.json/)
  })

  it('rejects a malformed manifest', () => {
    expect(() => verifyBaselineBudgets(repo({ 'baseline-budgets.json': { budgets: {} } })))
      .toThrow(/must hold budgets and exempt objects/)
    expect(() => verifyBaselineBudgets(repo({
      'baseline-budgets.json': { budgets: { 'scripts/a-baseline.json': { metric: 'unknown', ceiling: {} } }, exempt: {} },
    }))).toThrow(/invalid budget: scripts\/a-baseline\.json/)
    expect(() => verifyBaselineBudgets(repo({
      'baseline-budgets.json': { budgets: { 'scripts/a-baseline.json': { metric: 'key-counts', ceiling: { rows: -1 } } }, exempt: {} },
    }))).toThrow(/invalid ceiling: scripts\/a-baseline\.json:rows/)
  })
})
