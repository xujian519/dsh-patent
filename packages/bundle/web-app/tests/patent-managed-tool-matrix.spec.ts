import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/patent-mount-driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/patent-mount.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))
const matrixPath = fileURLToPath(new URL('../../../patent/patent-case-policy/tests/fixtures/managed-tool-matrix.json', import.meta.url))
const MARKER = '{"type":"patent-mount-observation"'

type Category = 'pure-compute' | 'read-only' | 'managed-write' | 'coordination' | 'explicit-deny'
type CaseAccess = 'none' | 'read' | 'write'
type BaseRevisionMode = 'none' | 'current-head' | 'explicit' | 'case-level'

interface Declaration {
  readonly name: string
  readonly owner: string
  readonly category: Category
  readonly caseAccess: CaseAccess
  readonly resourceDomain?: string
  readonly baseRevisionMode: BaseRevisionMode
  readonly requestParser: boolean
  readonly denyReason?: string
}

interface Observation {
  readonly tools: readonly string[]
  readonly declarations: readonly Declaration[]
}

interface MatrixRow {
  readonly name: string
  readonly owner: string
  readonly exposedInMainProfile: boolean
  readonly category: Category
  readonly caseAccess: CaseAccess
  readonly resourceDomain: string | null
  readonly baseRevisionMode: BaseRevisionMode
  readonly requestParser: boolean
  readonly denyReason: string | null
}

interface Matrix {
  readonly schemaVersion: number
  readonly profile: string
  readonly tools: readonly MatrixRow[]
}

async function observe(env: Record<string, string> = {}): Promise<Observation> {
  const { stdout, stderr } = await runLoaderSmoke({
    label: 'patent managed-tool matrix',
    tempDirPrefix: 'patent-managed-matrix-',
    binScript: driver,
    libBinScript: driver,
    configPath,
    tsconfigPath: repoTsconfig,
    processTimeoutMs: LOADER_SMOKE_TEST_TIMEOUT_MS,
    env,
  })
  expect(stderr).not.toContain('UNHANDLED')
  const line = stdout.split('\n').findLast(candidate => candidate.startsWith(MARKER))
  if (line === undefined) throw new Error(`matrix driver printed no observation; stdout:\n${stdout}`)
  return JSON.parse(line) as Observation
}

describe('patent main-profile managed tool matrix', () => {
  it('matches the declarations registered by the real patent composition', async () => {
    const [overlay, base, matrixSource] = await Promise.all([
      observe(),
      observe({ PATENT_MOUNT_DISABLE_PATENT: '1' }),
      readFile(matrixPath, 'utf8'),
    ])
    const baseTools = new Set(base.tools)
    const patentTools = overlay.tools.filter(name => !baseTools.has(name))
    const declaredNames = new Set(overlay.declarations.map(declaration => declaration.name))
    expect(patentTools.length).toBeGreaterThan(0)
    expect(new Set(patentTools)).toEqual(declaredNames)

    const rows: MatrixRow[] = overlay.declarations
      .map(declaration => ({
        name: declaration.name,
        owner: declaration.owner,
        exposedInMainProfile: patentTools.includes(declaration.name),
        category: declaration.category,
        caseAccess: declaration.caseAccess,
        resourceDomain: declaration.resourceDomain ?? null,
        baseRevisionMode: declaration.baseRevisionMode,
        requestParser: declaration.requestParser,
        denyReason: declaration.denyReason ?? null,
      }))
      .sort((left, right) => left.name.localeCompare(right.name))
    expect(rows.every(row => row.exposedInMainProfile)).toBe(true)
    expect(new Set(rows.map(row => row.category))).toEqual(new Set<Category>([
      'pure-compute',
      'read-only',
      'managed-write',
      'coordination',
      'explicit-deny',
    ]))
    for (const row of rows) {
      if (row.category === 'explicit-deny') expect(row.denyReason, row.name).toBeTruthy()
      else expect(row.denyReason, row.name).toBeNull()
      if (row.category === 'managed-write') expect(row.requestParser, row.name).toBe(true)
      else if (row.category !== 'read-only') expect(row.requestParser, row.name).toBe(false)
    }
    const matrix = JSON.parse(matrixSource) as Matrix
    expect(matrix).toMatchObject({ schemaVersion: 1, profile: 'patent-main' })
    expect(matrix.tools).toEqual(rows)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 3)
})
