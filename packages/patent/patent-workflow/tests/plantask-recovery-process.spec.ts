import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/plantask-recovery-process.ts', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

async function runProcess(args: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await exec(
    process.execPath,
    ['--import', 'tsx/esm', fixture, ...args],
    { cwd: repoRoot, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 },
  )
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>
}

it('serializes plantask claims across real child processes sharing one workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plantask-recovery-process-'))
  try {
    const seedPath = join(root, 'seed.json')
    const ownerId = 'process-owner'
    const cwd = '/workspace/process-shared'
    const parked = await runProcess([root, seedPath, 'case-process', cwd, ownerId, 'park'])
    expect(parked).toMatchObject({ ok: true, state: 'awaiting_approval' })
    expect(parked['events']).toBeInstanceOf(Array)
    await writeFile(seedPath, JSON.stringify(parked['events']), 'utf8')

    const contender = await runProcess([root, seedPath, 'case-process', cwd, 'process-contender', 'park'])
    expect(contender).toMatchObject({ ok: false, code: 'PLANTASK_RECOVERY_PENDING' })

    const decisions = await Promise.all([
      runProcess([root, seedPath, 'case-process', cwd, ownerId, 'approve']),
      runProcess([root, seedPath, 'case-process', cwd, ownerId, 'approve']),
    ])
    expect(decisions.filter(result => result['ok'] === true)).toHaveLength(1)
    expect(decisions.filter(result => result['ok'] === false)).toEqual([
      expect.objectContaining({ code: 'PLANTASK_RECOVERY_CONFLICT' }),
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
