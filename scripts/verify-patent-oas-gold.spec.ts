// `verify-patent-oas-gold` 是「有脚本 + verify-* 命名」的假绿候选：基线不在仓库里
// 曾是它的默认状态，因此它必须在缺基线时以非 0 退出，而不是打印「回归层休眠」并放行。
// 基线现在随仓提交，缺基线分支改由本条注入的读取结果驱动，不再依赖仓库当前状态。

import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectGateCli } from './gate-cli.fixture.ts'

import { main } from './verify-patent-oas-gold.ts'
import { GATE_FILE, PATENT_OAS_EXAMPLE_DIR } from './patent-oas-gate-core.ts'

const baselinePath = resolve(import.meta.dirname, '../packages/self-evolve/evaluation/patent-oas-baseline.json')

/** 缺基线已不再是仓库的默认状态,该分支由本例的注入驱动。 */
const state = vi.hoisted(() => ({ hideBaseline: false }))

vi.mock('./patent-oas-gate-core.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./patent-oas-gate-core.ts')>()
  return {
    ...actual,
    loadBaselineRecord: async (path: string) => {
      if (state.hideBaseline && path === baselinePath) return undefined
      return await actual.loadBaselineRecord(path)
    },
  }
})

afterEach(() => {
  state.hideBaseline = false
  vi.restoreAllMocks()
})

describe('verify-patent-oas-gold', () => {
  it('passes on the checked-in regression baseline', async () => {
    expect(existsSync(baselinePath)).toBe(true)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(main([])).resolves.toBe(0)
    expect(log.mock.calls.flat().join('\n')).toContain('基线已记录')
    expect(log.mock.calls.flat().join('\n')).toContain('公开授权文本 50 件，附图合计 230 幅；代理师改稿 0/5，未入库。')
    expect(error.mock.calls.flat().join('\n')).toBe('')
  })

  it('refuses to pass while the regression baseline is missing', async () => {
    state.hideBaseline = true
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await expect(main([])).resolves.toBe(1)
    expect(error.mock.calls.flat().join('\n')).toContain('基线未记录')
    expect(log.mock.calls.flat().join('\n')).not.toContain('回归层休眠')
  })
})

describe('verify-patent-oas-gold --write', () => {
  const repoRoot = resolve(import.meta.dirname, '..')

  const copyExample = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-oas-write-'))
    cpSync(join(repoRoot, PATENT_OAS_EXAMPLE_DIR), join(root, PATENT_OAS_EXAMPLE_DIR), { recursive: true })
    return root
  }

  it('validates the problem space and gate config before stamping digests', async () => {
    const root = copyExample()
    try {
      const gatePath = join(root, GATE_FILE)
      const problemSpacePath = join(root, PATENT_OAS_EXAMPLE_DIR, 'problem-space.yaml')
      const gateBefore = readFileSync(gatePath, 'utf8')
      const spaceText = readFileSync(problemSpacePath, 'utf8')
      writeFileSync(problemSpacePath, spaceText.replace('distinguishing-features: 28', 'distinguishing-features: 27'), 'utf8')
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      await expect(main(['--write'], root)).resolves.toBe(1)
      expect(error.mock.calls.flat().join('\n')).toContain('映射权重合计 27')
      expect(readFileSync(gatePath, 'utf8')).toBe(gateBefore)
      error.mockRestore()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rewrites matching digests on a valid tree', async () => {
    const root = copyExample()
    try {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      await expect(main(['--write'], root)).resolves.toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('oas gold gate CLI', () => {
  it('passes on the packaged tree and fails without inputs', () => {
    expectGateCli(join(import.meta.dirname, 'verify-patent-oas-gold.ts'), { rootPrefix: 'dsh-oas-gold-', stderr: 'verify-patent-oas-gold' })
  }, 120_000)
})
