import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const dshBinScript = fileURLToPath(new URL('../src/bin.ts', import.meta.url))
const tsconfigPath = join(repoRoot, 'tsconfig.json')
const pluginUrl = pathToFileURL(join(
  repoRoot,
  'apps/cli/tests/fixtures/plantask-recovery-dsh-drill.mjs',
)).href

interface DrillWorld {
  root: string
  cwd: string
  home: string
  sessions: string
  database: string
  marker: string
  effects: string
}

interface DrillResult {
  ok: boolean
  code?: string
  state?: string
  generation?: number
  completed?: boolean
  roundCapExhausted?: boolean
  outcomeUnknown?: { operationId: string }
  baseOperationId?: string
  effectKeys?: string[]
}

interface PersistedSession {
  id: string
  path: string
  events: Array<Record<string, unknown>>
}

async function createWorld(prefix: string): Promise<DrillWorld> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  const cwd = join(root, 'workspace')
  const home = join(root, 'home')
  const sessions = join(home, 'sessions')
  const profileDir = join(home, 'profiles', 'headless')
  await mkdir(cwd, { recursive: true })
  await mkdir(sessions, { recursive: true })
  await mkdir(profileDir, { recursive: true })
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-headless',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
  }, undefined, 2) + '\n')
  await writeFile(join(profileDir, 'cordis.patch.yml'), [
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: agent-default-model',
    '  config:',
    '    provider: plantask-recovery-drill',
    '    model: drill',
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: ${JSON.stringify(sessions)}`,
    '    compression: none',
    '- insert:',
    '    - id: plantask-recovery-drill',
    `      name: ${JSON.stringify(pluginUrl)}`,
    '    - id: patent-recovery-drill-workflow',
    `      name: ${JSON.stringify('@deepseek-ai/dsh-patent-workflow')}`,
    '      config:',
    '        maxRounds: 1',
    '',
  ].join('\n'))
  return {
    root,
    cwd,
    home,
    sessions,
    database: join(home, 'storages', 'patent-workflow.sqlite'),
    marker: join(root, 'restart.marker.json'),
    effects: join(root, 'external-effects.json'),
  }
}

function launchDrill(
  world: DrillWorld,
  action: string,
  options: { sessionId?: string | undefined; caseId?: string | undefined } = {},
) {
  const launch = resolveExampleLaunch({
    srcBin: dshBinScript,
    configArgs: [
      '--profile',
      'headless',
      ...(options.sessionId === undefined ? [] : ['--session-id', options.sessionId]),
      `plantask recovery drill ${action}`,
    ],
    tsconfigPath,
    sourceImport: 'tsx/esm',
    env: {
      DSH_HOME: world.home,
      DSH_AGENTS_HOME: join(world.root, '.agents'),
      DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_API_KEY: '',
      DSH_PLANTASK_DRILL_ACTION: action,
      DSH_PLANTASK_DRILL_CASE: options.caseId ?? 'approve-case',
      DSH_PLANTASK_DRILL_MARKER: world.marker,
      DSH_PLANTASK_DRILL_EFFECTS: world.effects,
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        '--disable-warning=ExperimentalWarning',
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      ].filter(Boolean).join(' '),
    },
  })
  const child = execa(launch.command, launch.args, {
    cwd: world.cwd,
    env: launch.env,
    input: '',
    timeout: 45_000,
    killSignal: 'SIGKILL',
    reject: false,
  })
  let settled = false
  const completion = child.then((result) => {
    settled = true
    return result
  })
  return {
    completion,
    kill: () => child.kill('SIGKILL'),
    isSettled: () => settled,
  }
}

async function waitForFile(path: string, process: ReturnType<typeof launchDrill>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await access(path)
      return
    } catch {
      if (process.isSettled()) {
        const result = await process.completion
        throw new Error(`drill process exited before marker (code=${String(result.exitCode)}, signal=${String(result.signal)}). stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
      }
      if (Date.now() >= deadline) {
        process.kill()
        const result = await process.completion
        throw new Error(`drill process did not reach marker. stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
}

async function readableSessions(world: DrillWorld): Promise<PersistedSession[]> {
  const relativeFiles = (await readdir(world.sessions, { recursive: true }))
    .filter(file => file.endsWith('.jsonl'))
    .sort()
  const sessions: PersistedSession[] = []
  for (const relative of relativeFiles) {
    const path = join(world.sessions, relative)
    const content = await readFile(path, 'utf8')
    const events = content.split('\n').filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>]
      } catch {
        return []
      }
    })
    const header = events[0]
    if (header?.type !== 'session' || typeof header['id'] !== 'string') continue
    sessions.push({ id: header['id'], path, events })
  }
  return sessions
}

async function waitForSessionEvent(world: DrillWorld, type: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await readableSessions(world)).some(session => session.events.some(event => event['type'] === type))) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`persisted Session did not record ${type} before termination`)
}

async function terminateAfterMarker(world: DrillWorld, action: string): Promise<void> {
  const running = launchDrill(world, action)
  try {
    await waitForFile(world.marker, running)
    await waitForSessionEvent(world, 'tool/result')
    running.kill()
    const result = await running.completion
    expect(result.timedOut, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(false)
  } finally {
    if (!running.isSettled()) running.kill()
  }
}

async function runDrill(world: DrillWorld, action: string, sessionId: string | undefined, caseId: string): Promise<DrillResult> {
  const result = await launchDrill(world, action, { sessionId, caseId }).completion
  const diagnostic = `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`
  expect(result.timedOut, diagnostic).toBe(false)
  expect(result.exitCode, diagnostic).toBe(0)
  const line = result.stdout.split('\n').find(candidate => candidate.startsWith('PLANTASK_DRILL_RESULT '))
  expect(line, diagnostic).toBeDefined()
  return JSON.parse(line!.slice('PLANTASK_DRILL_RESULT '.length)) as DrillResult
}

function readDomainTable(world: DrillWorld, table: string): Array<{ key: string; value: unknown }> {
  const database = new DatabaseSync(world.database, { readOnly: true })
  try {
    const rows = database.prepare(`SELECT key, value FROM "${table}"`).all() as Array<{ key: string; value: string }>
    return rows.map((row) => {
      const value: unknown = JSON.parse(row.value)
      return { key: row.key, value }
    })
  } finally {
    database.close()
  }
}

describe('durable plantask recovery through real dsh headless processes', () => {
  it('survives SIGKILL for approve, rejection round cap, and owner mismatch', async () => {
    const world = await createWorld('dsh-plantask-restart-')
    try {
      await terminateAfterMarker(world, 'park-many')
      const parkedSessions = await readableSessions(world)
      expect(parkedSessions).toHaveLength(1)
      const ownerId = parkedSessions[0]!.id

      const approved = await runDrill(world, 'approve', ownerId, 'approve-case')
      expect(approved).toMatchObject({ ok: true, state: 'executing', generation: 2 })

      const rejected = await runDrill(world, 'reject', ownerId, 'cap-case')
      expect(rejected).toMatchObject({ ok: true, state: 'replanning', generation: 2 })

      const capped = await runDrill(world, 'replan-cap', ownerId, 'cap-case')
      expect(capped).toMatchObject({ ok: true, state: 'finished', generation: 4, roundCapExhausted: true })

      const intruder = await runDrill(world, 'impersonate', undefined, 'owner-case')
      expect(intruder).toMatchObject({ ok: false, code: 'PLANTASK_RECOVERY_OWNER_MISMATCH' })

      const sessions = await readableSessions(world)
      const owner = sessions.find(session => session.id === ownerId)
      expect(owner).toBeDefined()
      const recovery = owner!.events
        .filter(event => event['type'] === 'patent/plantask-recovery')
        .map(event => event['data'] as { matterId: string; state: string; generation: number; rounds: number })
      expect(recovery.filter(record => record.matterId === 'approve-case').map(record => record.state))
        .toEqual(['awaiting_approval', 'executing'])
      expect(recovery.filter(record => record.matterId === 'cap-case').map(record => [record.state, record.generation, record.rounds]))
        .toEqual([
          ['awaiting_approval', 1, 0],
          ['replanning', 2, 1],
          ['awaiting_approval', 3, 1],
          ['finished', 4, 0],
        ])
      expect(recovery.filter(record => record.matterId === 'owner-case').map(record => record.state))
        .toEqual(['awaiting_approval'])

      const intruderSession = sessions.find(session => session.id !== ownerId)
      expect(intruderSession).toBeDefined()
      expect(intruderSession!.events.some(event => event['type'] === 'patent/plantask-recovery')).toBe(false)

      const indexed = readDomainTable(world, 'u_patent_workflow_recovery_records')
        .map(row => row.value as { matterId: string; state: string; generation: number; sessionId: string })
      expect(indexed).toHaveLength(3)
      expect(indexed).toEqual(expect.arrayContaining([
        expect.objectContaining({ matterId: 'approve-case', state: 'executing', generation: 2, sessionId: ownerId }),
        expect.objectContaining({ matterId: 'cap-case', state: 'finished', generation: 4, sessionId: ownerId }),
        expect.objectContaining({ matterId: 'owner-case', state: 'awaiting_approval', generation: 1, sessionId: ownerId }),
      ]))
    } finally {
      await rm(world.root, { recursive: true, force: true })
    }
  }, 120_000)

  it('stops an unknown external action after SIGKILL and keeps a stable idempotency key across explicit retry', async () => {
    const world = await createWorld('dsh-plantask-external-restart-')
    try {
      const running = launchDrill(world, 'external-kill')
      try {
        await waitForFile(world.marker, running)
        running.kill()
        const killed = await running.completion
        expect(killed.timedOut, `stdout:\n${killed.stdout}\nstderr:\n${killed.stderr}`).toBe(false)
      } finally {
        if (!running.isSettled()) running.kill()
      }
      const marker = JSON.parse(await readFile(world.marker, 'utf8')) as { idempotencyKey: string; operationId: string }
      const baseOperationId = marker.idempotencyKey
      expect(baseOperationId).toBe('workflow:dsh-restart-run:dsh_external_effect_v1:external:e0')
      expect(marker.operationId).toBe(`${baseOperationId}:a0`)
      expect(JSON.parse(await readFile(world.effects, 'utf8'))).toEqual([baseOperationId])

      const sessions = await readableSessions(world)
      expect(sessions).toHaveLength(1)
      const ownerId = sessions[0]!.id
      const started = readDomainTable(world, 'u_patent_workflow_operations_operations')
        .map(row => row.value as { baseOperationId: string; status: string; attempt: number })
      expect(started).toEqual([
        expect.objectContaining({ baseOperationId, status: 'started', attempt: 0 }),
      ])

      const stopped = await runDrill(world, 'external-stop', ownerId, 'external-restart')
      expect(stopped).toMatchObject({
        ok: true,
        completed: false,
        baseOperationId,
        outcomeUnknown: { operationId: baseOperationId },
        effectKeys: [baseOperationId],
      })

      const retried = await runDrill(world, 'external-retry', ownerId, 'external-restart')
      expect(retried).toMatchObject({
        ok: true,
        completed: true,
        baseOperationId,
        effectKeys: [baseOperationId],
      })
      expect(JSON.parse(await readFile(world.effects, 'utf8'))).toEqual([baseOperationId])
      const completed = readDomainTable(world, 'u_patent_workflow_operations_operations')
        .map(row => row.value as { baseOperationId: string; operationId: string; status: string; attempt: number })
      expect(completed).toEqual([
        expect.objectContaining({ baseOperationId, operationId: `${baseOperationId}:a1`, status: 'completed', attempt: 1 }),
      ])
    } finally {
      await rm(world.root, { recursive: true, force: true })
    }
  }, 120_000)
})
