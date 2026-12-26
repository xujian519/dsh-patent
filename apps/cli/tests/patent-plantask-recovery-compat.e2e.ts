import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
const oldDshBin = process.env.DSH_OLD_DSH_BIN

describe.skipIf(oldDshBin === undefined)('patent plantask recovery old/new binary compatibility', () => {
  it('lets the old binary neither take a live Session nor read the new required event', async () => {
    const oldBin = oldDshBin!
    const root = await mkdtemp(join(tmpdir(), 'dsh-plantask-compat-'))
    const cwd = join(root, 'workspace')
    const home = join(root, 'new-home')
    const sessions = join(home, 'sessions')
    const marker = join(root, 'restart.marker.json')
    const effects = join(root, 'external-effects.json')
    let cleanup: (() => Promise<void>) | undefined
    try {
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

      const launch = resolveExampleLaunch({
        srcBin: dshBinScript,
        configArgs: ['--profile', 'headless', 'plantask recovery drill park-many'],
        tsconfigPath,
        sourceImport: 'tsx/esm',
        env: {
          DSH_HOME: home,
          DSH_AGENTS_HOME: join(root, '.agents'),
          DSH_TELEMETRY_DISABLED: '1',
          DEEPSEEK_API_KEY: '',
          DSH_PLANTASK_DRILL_ACTION: 'park-many',
          DSH_PLANTASK_DRILL_CASE: 'approve-case',
          DSH_PLANTASK_DRILL_MARKER: marker,
          DSH_PLANTASK_DRILL_EFFECTS: effects,
          NODE_OPTIONS: [
            process.env.NODE_OPTIONS,
            '--disable-warning=ExperimentalWarning',
            '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
          ].filter(Boolean).join(' '),
        },
      })
      const child = execa(launch.command, launch.args, {
        cwd,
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
      const running = {
        completion,
        kill: () => child.kill('SIGKILL'),
        isSettled: () => settled,
      }
      cleanup = async () => {
        if (!running.isSettled()) running.kill()
        await running.completion
      }
      const deadline = Date.now() + 30_000
      for (;;) {
        try {
          await readFile(marker, 'utf8')
          break
        } catch {
          if (running.isSettled() || Date.now() >= deadline) {
            const failed = await running.completion
            throw new Error(`new binary did not reach restart marker. stdout:\n${failed.stdout}\nstderr:\n${failed.stderr}`)
          }
          await new Promise(resolve => setTimeout(resolve, 50))
        }
      }
      const files = (await readdir(sessions, { recursive: true })).filter(file => file.endsWith('.jsonl'))
      expect(files).toHaveLength(1)
      const sessionPath = join(sessions, files[0]!)
      const liveBytes = await readFile(sessionPath)
      const header = JSON.parse(liveBytes.toString('utf8').split('\n')[0]!) as { id: string }

      const oldHome = join(root, 'old-home')
      const oldProfile = join(oldHome, 'profiles', 'headless')
      await mkdir(oldProfile, { recursive: true })
      await writeFile(join(oldProfile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-headless',
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
      }, undefined, 2) + '\n')
      await writeFile(join(oldProfile, 'cordis.patch.yml'), [
        '- id: llm-deepseek',
        '  disabled: true',
        '- id: agent-default-model',
        '  config:',
        '    provider: old-reader-unused',
        '    model: none',
        '- id: session-persistence-jsonl',
        '  config:',
        `    root: ${JSON.stringify(sessions)}`,
        '    compression: none',
        '',
      ].join('\n'))
      const oldEnv = {
        ...process.env,
        DSH_HOME: oldHome,
        DSH_AGENTS_HOME: join(root, '.old-agents'),
        DSH_TELEMETRY_DISABLED: '1',
        DEEPSEEK_API_KEY: '',
      }
      const concurrent = await execa(process.execPath, [
        oldBin,
        '--profile',
        'headless',
        '--session-id',
        header.id,
        'attempt approval while the new binary is live',
      ], {
        cwd,
        env: oldEnv,
        input: '',
        timeout: 10_000,
        killSignal: 'SIGKILL',
        reject: false,
      })
      expect(concurrent.timedOut, `old binary did not fail promptly. stdout:\n${concurrent.stdout}\nstderr:\n${concurrent.stderr}`).toBe(false)
      expect(concurrent.exitCode, `stdout:\n${concurrent.stdout}\nstderr:\n${concurrent.stderr}`).not.toBe(0)
      expect(await readFile(sessionPath)).toEqual(liveBytes)

      running.kill()
      await running.completion
      const reopened = await execa(process.execPath, [
        oldBin,
        '--profile',
        'headless',
        '--session-id',
        header.id,
        'attempt approval after the new binary exited',
      ], {
        cwd,
        env: oldEnv,
        input: '',
        timeout: 20_000,
        killSignal: 'SIGKILL',
        reject: false,
      })
      expect(reopened.timedOut, `stdout:\n${reopened.stdout}\nstderr:\n${reopened.stderr}`).toBe(false)
      expect(reopened.exitCode, `stdout:\n${reopened.stdout}\nstderr:\n${reopened.stderr}`).not.toBe(0)
      expect(`${reopened.stdout}\n${reopened.stderr}`).toContain('patent/plantask-recovery')
      expect(`${reopened.stdout}\n${reopened.stderr}`).toMatch(/unknown event type|refusing to interpret|not marked ignorable/i)
      expect(await readFile(sessionPath)).toEqual(liveBytes)
    } finally {
      await cleanup?.()
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)
})
