/**
 * Tests for the patent-core export gate: which import forms count, which files
 * are outside the package, and which barrel forms fail.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PATENT_CORE_SPECIFIER,
  barrelViolations,
  main,
  namesImportedFromPatentCore,
  readBarrelExports,
} from './verify-patent-core-exports.ts'

const entry = 'packages/patent/patent-core/src/index.ts'

describe('readBarrelExports', () => {
  it('lists named exports and rejects a star', () => {
    const barrel = readBarrelExports([
      'export { kept, dropped } from "./mod.ts"',
      'export type { KeptType } from "./mod.ts"',
      'export type * from "./other.ts"',
    ].join('\n'), entry)
    expect(barrel.names.map(item => item.name)).toEqual(['kept', 'dropped', 'KeptType'])
    expect(barrel.stars).toEqual([{ line: 3 }])
  })

  it('treats @public on the statement or the specifier as an explicit exception', () => {
    const barrel = readBarrelExports([
      '/** @public */',
      'export { stated } from "./mod.ts"',
      'export {',
      '  /** @public */',
      '  marked,',
      '  plain,',
      '} from "./mod.ts"',
    ].join('\n'), entry)
    expect(barrel.names.find(item => item.name === 'stated')?.documentedPublic).toBe(true)
    expect(barrel.names.find(item => item.name === 'marked')?.documentedPublic).toBe(true)
    expect(barrel.names.find(item => item.name === 'plain')?.documentedPublic).toBe(false)
  })
})

describe('namesImportedFromPatentCore', () => {
  it('reads named imports, type queries, and dynamic bindings', () => {
    const text = [
      `import { kept, type KeptType } from '${PATENT_CORE_SPECIFIER}'`,
      `export { forwarded } from '${PATENT_CORE_SPECIFIER}'`,
      `let rule: import('${PATENT_CORE_SPECIFIER}').RuleSet`,
      `const { parseRetrySignals: parse } = await import('${PATENT_CORE_SPECIFIER}')`,
      `const label = '${PATENT_CORE_SPECIFIER} dropped'`,
    ].join('\n')
    expect(namesImportedFromPatentCore(text, 'consumer.ts')).toEqual([
      'kept',
      'KeptType',
      'forwarded',
      'RuleSet',
      'parseRetrySignals',
    ])
  })

  it('records a namespace import and ignores another package', () => {
    const text = [
      `import * as Core from '${PATENT_CORE_SPECIFIER}'`,
      'import { dropped } from "@deepseek-ai/dsh-law-core"',
    ].join('\n')
    expect(namesImportedFromPatentCore(text, 'consumer.ts')).toEqual(['*'])
  })

  it('ignores the specifier when the file does not mention the package', () => {
    expect(namesImportedFromPatentCore('export const dropped = 1\n', 'other.ts')).toEqual([])
  })
})

describe('barrelViolations', () => {
  it('reports a star and an export nobody outside the package imports', () => {
    const barrel = readBarrelExports([
      'export { kept, dropped } from "./mod.ts"',
      'export type * from "./other.ts"',
    ].join('\n'), entry)
    expect(barrelViolations(barrel, new Set(['kept']))).toEqual([
      `${entry}:2 uses export *, which publishes names this gate does not list. Name each export.`,
      `${entry}:1 exports dropped, which no file outside the package imports. Mark the specifier @public or stop exporting it.`,
    ])
  })

  it('does not let a namespace importer excuse an undocumented export', () => {
    const barrel = readBarrelExports([
      'export { plain } from "./mod.ts"',
      'export { kept } from "./mod.ts"',
    ].join('\n'), entry)
    const expected = [
      `${entry}:1 exports plain, which no file outside the package imports. Mark the specifier @public or stop exporting it.`,
    ]
    expect(barrelViolations(barrel, new Set(['kept']))).toEqual(expected)
    // `export *` / `import * as` names no export, so it cannot vouch for `plain`.
    expect(barrelViolations(barrel, new Set(['kept', '*']))).toEqual(expected)
  })
})

describe('verify-patent-core-exports main', () => {
  const originalExitCode = process.exitCode
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  afterEach(() => {
    process.exitCode = originalExitCode
    errorSpy.mockClear()
    logSpy.mockClear()
  })

  /** Write a minimal repository whose barrel exports one name and one consumer file imports or does not. */
  const fixtureRoot = (consumer: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-core-exports-'))
    const entryDir = join(root, 'packages/patent/patent-core/src')
    mkdirSync(entryDir, { recursive: true })
    writeFileSync(join(entryDir, 'index.ts'), 'export { orphan } from "./mod.ts"\n')
    mkdirSync(join(root, 'apps'), { recursive: true })
    writeFileSync(join(root, 'apps/consumer.ts'), consumer)
    return root
  }

  const run = (consumer: string): string => {
    const root = fixtureRoot(consumer)
    try {
      process.exitCode = 0
      main(root)
      return errorSpy.mock.calls.flat().join('\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('exits non-zero when no consumer imports an exported name', () => {
    const output = run('export const unrelated = 1\n')
    expect(process.exitCode).toBe(1)
    expect(output).toContain('exports orphan')
  })

  it('leaves the exit code alone when a consumer imports the name', () => {
    run(`import { orphan } from '${PATENT_CORE_SPECIFIER}'\nvoid orphan\n`)
    expect(process.exitCode).toBe(0)
  })

  it('throws when the package entry is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-core-exports-'))
    try {
      expect(() => { main(root) }).toThrow(/ENOENT|no such file/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
