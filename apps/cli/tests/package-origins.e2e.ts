/** Real Web and Desktop profile compositions report host-owned package origins in child processes. */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const PROBE = fileURLToPath(new URL('./fixtures/package-origins-probe.ts', import.meta.url))
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function installedAnchor(manifestPath: string, nodeModules: string, outDir: string): string {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string; dependencies: Record<string, string> }
  const dependencies = Object.fromEntries(Object.entries(manifest.dependencies)
    .map(([name, range]) => [name, range.startsWith('workspace:') ? manifest.version : range]))
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'package.json'), JSON.stringify({ ...manifest, dependencies }))
  const modules = join(outDir, 'node_modules')
  mkdirSync(modules, { recursive: true })
  for (const entry of readdirSync(nodeModules)) symlinkSync(join(nodeModules, entry), join(modules, entry), 'dir')
  return join(outDir, 'package.json')
}

function addInstallationPackage(anchor: string, name: string, version: string): void {
  const dir = join(dirname(anchor), 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
  const manifest = JSON.parse(readFileSync(anchor, 'utf8')) as { dependencies: Record<string, string> }
  manifest.dependencies[name] = version
  writeFileSync(anchor, JSON.stringify(manifest))
}

function profileDir(home: string, name: string, bundles: readonly string[]): string {
  const dir = join(home, 'profiles', name)
  file(join(dir, 'package.json'), JSON.stringify({ name: `dsh-profile-${name}`, private: true,
    dsh: { profile: { bundles: [...bundles] } } }))
  return dir
}

interface ProbePolicy {
  readonly distributionChannel: string
  readonly trustedReleaseChannels: readonly string[]
}

interface ProbeRecord {
  readonly packageId: string
  readonly version?: string
  readonly originType: string
  readonly distributionChannel: string
  readonly trustClass: string
  readonly digestSource: string
  readonly generation: number
}

interface ProbeSnapshot {
  readonly generation: number
  readonly tainted: boolean
  readonly reviewPolicyReady: boolean
  readonly evidenceCoveredPackages: readonly string[]
  readonly missingReleaseEvidencePackages: readonly string[]
  readonly policy: ProbePolicy
  readonly records: readonly ProbeRecord[]
}

interface ProbeEligibility {
  readonly eligible: boolean
  readonly reason?: string
  readonly record?: {
    readonly generation: number
    readonly originType: string
    readonly distributionChannel: string
    readonly trustClass: string
  }
}

interface ProbeResult {
  readonly before: {
    readonly snapshot: ProbeSnapshot
    readonly eligibility: Record<string, ProbeEligibility>
    readonly history: Record<string, readonly { readonly generation: number; readonly originType: string }[]>
  }
  readonly after?: ProbeResult['before']
  readonly changes: readonly {
    readonly previousGeneration: number
    readonly generation: number
    readonly added: readonly string[]
    readonly updated: readonly string[]
    readonly removed: readonly string[]
  }[]
}

async function probe(root: string, config: Record<string, unknown>, extraEnv: Record<string, string>): Promise<ProbeResult> {
  const suffix = Math.random().toString(36).slice(2)
  const configPath = join(root, `probe-${suffix}.json`)
  const out = join(root, `out-${suffix}.json`)
  writeFileSync(configPath, JSON.stringify({ ...config, out }))
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'keyless', ...extraEnv }
  delete env.NODE_OPTIONS
  const child = spawn(process.execPath, ['--import', 'tsx/esm', PROBE, configPath], {
    cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
  const code = await new Promise<number | null>((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`package-origins probe timed out:\n${output}`)) }, 90_000)
    child.once('error', (error) => { clearTimeout(timeout); reject(error) })
    child.once('exit', (exitCode) => { clearTimeout(timeout); resolve(exitCode) })
  })
  expect(code, output).toBe(0)
  return JSON.parse(readFileSync(out, 'utf8')) as ProbeResult
}

function projection(records: ProbeSnapshot['records'], ids: readonly string[]) {
  return records.filter(record => ids.includes(record.packageId))
    .map(record => ({ packageId: record.packageId, originType: record.originType,
      distributionChannel: record.distributionChannel, trustClass: record.trustClass, digestSource: record.digestSource }))
}

describe('package origins in real profiles', () => {
  it('gives the same package distinct official, third-party, and local origins without granting review eligibility without evidence', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-p20-web-')))
    roots.push(root)
    const officialAnchor = installedAnchor(join(REPO, 'apps/cli/package.json'), join(REPO, 'apps/cli/node_modules'), join(root, 'official'))
    addInstallationPackage(officialAnchor, 'p20-shared', '1.0.0')
    const officialHome = join(root, 'official-home')
    const officialProfile = profileDir(officialHome, 'web', ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    const env = { DSH_DISTRIBUTION_CHANNEL: 'official', DSH_TRUSTED_RELEASE_CHANNELS: 'official' }
    const third = await probe(root, {
      mode: 'web', home: officialHome, profileDir: officialProfile, installAnchor: officialAnchor,
      eligibility: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'p20-shared'],
      mutate: 'third-party', thirdParty: { name: 'p20-third', version: '1.0.0' },
    }, { ...env, DSH_HOME: officialHome })
    expect(third.before.snapshot).toMatchObject({ generation: 1, tainted: false, reviewPolicyReady: true,
      policy: { distributionChannel: 'official', trustedReleaseChannels: ['official'] } })
    expect(third.before.snapshot.evidenceCoveredPackages).toEqual([])
    expect(third.before.snapshot.missingReleaseEvidencePackages).toContain('@deepseek-ai/dsh-base')
    expect(third.before.eligibility['@deepseek-ai/dsh-base']).toMatchObject({ eligible: false, reason: 'no-release-evidence',
      record: { originType: 'official-release', distributionChannel: 'official', trustClass: 'trusted-release', generation: 1 } })
    expect(third.before.eligibility['p20-shared']).toMatchObject({ eligible: false, reason: 'no-release-evidence',
      record: { originType: 'official-release', distributionChannel: 'official', trustClass: 'trusted-release', generation: 1 } })
    expect(projection(third.before.snapshot.records, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'p20-shared']))
      .toMatchInlineSnapshot(`
        [
          {
            "digestSource": "package-manifest",
            "distributionChannel": "official",
            "originType": "official-release",
            "packageId": "@deepseek-ai/dsh-base",
            "trustClass": "trusted-release",
          },
          {
            "digestSource": "package-manifest",
            "distributionChannel": "official",
            "originType": "official-release",
            "packageId": "@deepseek-ai/dsh-web-app",
            "trustClass": "trusted-release",
          },
          {
            "digestSource": "package-manifest",
            "distributionChannel": "official",
            "originType": "official-release",
            "packageId": "p20-shared",
            "trustClass": "trusted-release",
          },
        ]
      `)
    expect(third.after?.snapshot).toMatchObject({ generation: 2, tainted: true, reviewPolicyReady: false })
    expect(third.after?.eligibility['p20-third']).toMatchObject({ eligible: false, reason: 'untrusted-channel',
      record: { originType: 'third-party', distributionChannel: 'third-party', trustClass: 'third-party', generation: 2 } })
    expect(third.after?.eligibility['@deepseek-ai/dsh-base']).toMatchObject({ eligible: false, reason: 'tainted' })
    expect(third.after?.history['@deepseek-ai/dsh-base']).toMatchObject([{ generation: 1, originType: 'official-release' }])
    expect(third.changes).toMatchObject([{ previousGeneration: 1, generation: 2, added: ['p20-third'], updated: [], removed: [] }])

    // Restarting into the tainted profile keeps the persisted generation and cannot restore eligibility.
    const restarted = await probe(root, {
      mode: 'web', home: officialHome, profileDir: officialProfile, installAnchor: officialAnchor,
      eligibility: ['@deepseek-ai/dsh-base', 'p20-third'],
    }, { ...env, DSH_HOME: officialHome })
    expect(restarted.before.snapshot).toMatchObject({ generation: 2, tainted: true, reviewPolicyReady: false })
    expect(restarted.before.eligibility['@deepseek-ai/dsh-base']).toMatchObject({ eligible: false, reason: 'tainted' })

    // The same package installed as a third-party profile dependency gets a third-party origin.
    const thirdAnchor = installedAnchor(join(REPO, 'apps/cli/package.json'), join(REPO, 'apps/cli/node_modules'), join(root, 'third-install'))
    const thirdHome = join(root, 'third-home')
    const thirdProfile = profileDir(thirdHome, 'web', ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    const thirdParty = await probe(root, {
      mode: 'web', home: thirdHome, profileDir: thirdProfile, installAnchor: thirdAnchor,
      eligibility: ['@deepseek-ai/dsh-base'],
      mutate: 'third-party', thirdParty: { name: 'p20-shared', version: '1.0.0' },
    }, { ...env, DSH_HOME: thirdHome })
    expect(thirdParty.after?.snapshot).toMatchObject({ generation: 2, tainted: true, reviewPolicyReady: false })
    expect(thirdParty.after?.eligibility['p20-shared']).toMatchObject({ eligible: false, reason: 'untrusted-channel',
      record: { originType: 'third-party', distributionChannel: 'third-party', trustClass: 'third-party', generation: 2 } })

    // The same package from a local directory gets a local-build origin.
    const localAnchor = installedAnchor(join(REPO, 'apps/cli/package.json'), join(REPO, 'apps/cli/node_modules'), join(root, 'local-install'))
    const localHome = join(root, 'local-home')
    const localProfile = profileDir(localHome, 'web', ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    const localRoot = join(root, 'local-package')
    const local = await probe(root, {
      mode: 'web', home: localHome, profileDir: localProfile, installAnchor: localAnchor,
      eligibility: ['@deepseek-ai/dsh-base'],
      mutate: 'local', local: { name: 'p20-shared', dir: localRoot },
    }, { ...env, DSH_HOME: localHome })
    expect(local.after?.snapshot).toMatchObject({ generation: 2, tainted: true })
    expect(local.after?.eligibility['p20-shared']).toMatchObject({ eligible: false, reason: 'untrusted-channel',
      record: { originType: 'local-build', distributionChannel: 'local', trustClass: 'local', generation: 2 } })
    expect(projection(local.after?.snapshot.records ?? [], ['p20-shared'])).toMatchInlineSnapshot(`
      [
        {
          "digestSource": "package-manifest",
          "distributionChannel": "local",
          "originType": "local-build",
          "packageId": "p20-shared",
          "trustClass": "local",
        },
      ]
    `)
  }, 240_000)

  it('reports the Desktop packaged channel in the app-owned Desktop composition', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-p20-desktop-')))
    roots.push(root)
    const home = join(root, 'home')
    const installAnchor = installedAnchor(join(REPO, 'apps/cli/package.json'), join(REPO, 'apps/cli/node_modules'), join(root, 'dsh'))
    const resolutionAnchor = installedAnchor(join(REPO, 'apps/desktop-host/package.json'), join(REPO, 'apps/desktop-host/node_modules'), join(root, 'desktop-host'))
    const dir = profileDir(home, 'desktop', ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host'])
    const result = await probe(root, {
      mode: 'desktop', home, profileDir: dir, installAnchor, resolutionAnchor,
      patchFiles: [join(REPO, 'apps/desktop-host/config/desktop.cordis.patch.yml')],
      eligibility: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-desktop-host'],
    }, { DSH_HOME: home, DSH_CLIENT_VERSION: '0.4.0-alpha.1', DSH_DISTRIBUTION_CHANNEL: 'stable', DSH_TRUSTED_RELEASE_CHANNELS: 'stable' })
    expect(result.before.snapshot).toMatchObject({ tainted: false, reviewPolicyReady: true,
      policy: { distributionChannel: 'stable', trustedReleaseChannels: ['stable'] } })
    expect(result.before.snapshot.evidenceCoveredPackages).toEqual([])
    expect(result.before.snapshot.missingReleaseEvidencePackages).toContain('@deepseek-ai/dsh-base')
    expect(result.before.eligibility['@deepseek-ai/dsh-base']).toMatchObject({ eligible: false, reason: 'no-release-evidence',
      record: { originType: 'official-release', distributionChannel: 'stable', trustClass: 'trusted-release' } })
    expect(result.before.eligibility['@deepseek-ai/dsh-desktop-host']).toMatchObject({ eligible: false, reason: 'no-release-evidence',
      record: { originType: 'official-release', distributionChannel: 'stable', trustClass: 'trusted-release' } })
    expect(projection(result.before.snapshot.records, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host']))
      .toMatchInlineSnapshot(`
        [
          {
            "digestSource": "package-manifest",
            "distributionChannel": "stable",
            "originType": "official-release",
            "packageId": "@deepseek-ai/dsh-desktop-host",
            "trustClass": "trusted-release",
          },
          {
            "digestSource": "package-manifest",
            "distributionChannel": "stable",
            "originType": "official-release",
            "packageId": "@deepseek-ai/dsh-base",
            "trustClass": "trusted-release",
          },
          {
            "digestSource": "package-manifest",
            "distributionChannel": "stable",
            "originType": "official-release",
            "packageId": "@deepseek-ai/dsh-web-app",
            "trustClass": "trusted-release",
          },
        ]
      `)
  }, 180_000)
})
