/** Host package origin records, trust policy, and generation tracking. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginPackages } from '../src/profile-resolution/service.ts'
import {
  PackageOrigins,
  isSourceInstallation,
  readPackageOrigins,
  resolveDistributionPolicy,
  validateDistributionPolicy,
  type HostDistributionPolicy,
  type PackageOriginChange,
} from '../src/package-origin.ts'
import type { RuntimeResolution, RuntimeResolutionEntry } from '../src/profile.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0).reverse()) await context.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function writeDependency(dir: string, manifest: Record<string, unknown>): string {
  file(join(dir, 'package.json'), JSON.stringify({ name: manifest.name, version: manifest.version, ...manifest }))
  file(join(dir, 'index.js'), `export const marker = ${JSON.stringify(manifest.marker ?? 'code')}\n`)
  return dir
}

function tempRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `dsh-package-origin-${label}-`))
  roots.push(root)
  return root
}

const OFFICIAL: HostDistributionPolicy = { distributionChannel: 'official', trustedReleaseChannels: ['official'] }
const SELF_DEPLOYED: HostDistributionPolicy = { distributionChannel: 'self-deployed', trustedReleaseChannels: ['self-deployed'] }

function resolution(root: string, entries: readonly RuntimeResolutionEntry[], profileDir?: string): RuntimeResolution {
  const profilesDir = profileDir === undefined ? join(root, 'profiles') : dirname(profileDir)
  return {
    profilesDir,
    profileDir,
    localPackageNames: entries.filter(entry => entry.scope === 'profile').map(entry => entry.name),
    linkedRoots: [],
    entries,
  }
}

function installationEntry(root: string, name = 'dsh-core', version = '1.0.0'): RuntimeResolutionEntry {
  const packageDir = writeDependency(join(root, 'installation', 'node_modules', name), { name, version, marker: 'official-code' })
  return { name, packageDir, version, declarer: join(root, 'installation', 'node_modules', name, 'package.json'), scope: 'installation' }
}

function packagedInstallAnchor(root: string): string {
  const anchor = join(root, 'installation', 'package.json')
  file(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', dependencies: { 'dsh-core': '1.0.0' } }))
  return anchor
}

function sourceInstallAnchor(root: string): string {
  const anchor = join(root, 'installation', 'package.json')
  file(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', dependencies: { 'dsh-core': 'workspace:*' } }))
  return anchor
}

interface MountOptions {
  policy?: HostDistributionPolicy
  installAnchor?: string
  profileDir?: string
  stateFile?: string | false
}

async function mount(
  resolutionValue: RuntimeResolution,
  options: MountOptions = {},
): Promise<{ ctx: Context; origins: PackageOrigins }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PluginPackages, { resolution: resolutionValue })
  await ctx.plugin(PackageOrigins, {
    ...options.policy === undefined ? {} : { policy: options.policy },
    ...options.installAnchor === undefined ? {} : { installAnchor: options.installAnchor },
    ...options.profileDir === undefined ? {} : { profileDir: options.profileDir },
    ...options.stateFile === undefined ? {} : { stateFile: options.stateFile },
  })
  return { ctx, origins: ctx.packageOrigins }
}

describe('distribution policy', () => {
  it('prefers an explicit policy and fails closed without one', () => {
    const root = tempRoot('policy')
    const anchor = sourceInstallAnchor(root)
    expect(resolveDistributionPolicy({ explicit: OFFICIAL, installAnchor: anchor })).toEqual(OFFICIAL)
    expect(resolveDistributionPolicy({ installAnchor: anchor, environment: createLaunchEnvironmentSnapshot([]) }))
      .toEqual({ distributionChannel: 'local', trustedReleaseChannels: [] })
    const packaged = packagedInstallAnchor(tempRoot('policy-packaged'))
    expect(resolveDistributionPolicy({ installAnchor: packaged, environment: createLaunchEnvironmentSnapshot([]) }))
      .toEqual({ distributionChannel: 'unknown', trustedReleaseChannels: [] })
  })

  it('reads operator channels from the frozen launch environment', () => {
    const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: {
      DSH_DISTRIBUTION_CHANNEL: 'self-deployed', DSH_TRUSTED_RELEASE_CHANNELS: 'official, self-deployed ',
    } }])
    expect(resolveDistributionPolicy({ environment })).toEqual({
      distributionChannel: 'self-deployed', trustedReleaseChannels: ['official', 'self-deployed'],
    })
    expect(() => resolveDistributionPolicy({
      environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_TRUSTED_RELEASE_CHANNELS: 'official' } }]),
    })).toThrow('requires DSH_DISTRIBUTION_CHANNEL')
    expect(() => validateDistributionPolicy({ distributionChannel: 'bad channel', trustedReleaseChannels: [] }))
      .toThrow('without whitespace')
  })

  it('rejects malformed policy fields and inconsistent environment channel pairs', () => {
    expect(() => validateDistributionPolicy(null)).toThrow('must be an object')
    expect(() => validateDistributionPolicy({ distributionChannel: 42, trustedReleaseChannels: [] }))
      .toThrow('must be a string')
    expect(() => validateDistributionPolicy({ distributionChannel: 'official', trustedReleaseChannels: 'official' }))
      .toThrow('must be an array')
    expect(resolveDistributionPolicy({
      environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_DISTRIBUTION_CHANNEL: 'official' } }]),
    })).toEqual({ distributionChannel: 'official', trustedReleaseChannels: [] })
    expect(() => resolveDistributionPolicy({
      environment: createLaunchEnvironmentSnapshot([{
        source: 'process', values: { DSH_DISTRIBUTION_CHANNEL: 'official', DSH_TRUSTED_RELEASE_CHANNELS: ' , ' },
      }]),
    })).toThrow('must name at least one channel')
  })

  it('recognizes source installations only from a readable dsh manifest with workspace dependencies', () => {
    const root = tempRoot('anchors')
    expect(isSourceInstallation(undefined)).toBe(false)
    expect(isSourceInstallation(join(root, 'missing', 'package.json'))).toBe(false)
    const malformed = join(root, 'malformed.json')
    file(malformed, '{')
    expect(isSourceInstallation(malformed)).toBe(false)
    const invalidManifests: unknown[] = [
      [],
      { name: 'other', dependencies: { plugin: 'workspace:*' } },
      { name: '@deepseek-ai/dsh', dependencies: [] },
    ]
    for (const [index, manifest] of invalidManifests.entries()) {
      const path = join(root, `invalid-${index}.json`)
      file(path, JSON.stringify(manifest))
      expect(isSourceInstallation(path)).toBe(false)
    }
  })
})

describe('package origin input readers', () => {
  it('ignores malformed lockfile facts and falls back to manifest digests', () => {
    const root = tempRoot('malformed-lock')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    const packageDir = writeDependency(join(root, 'plugin-a'), { name: 'plugin-a', version: '1.0.0' })
    const value = resolution(root, [{
      name: 'plugin-a', packageDir, version: '1.0.0', declarer: join(packageDir, 'package.json'), scope: 'profile',
    }], profileDir)
    const read = () => readPackageOrigins({ resolution: value, profileDir, installAnchor: anchor, policy: OFFICIAL, generation: 1 })
    const expectManifestFallback = () => {
      const records = read()
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({ packageId: 'plugin-a', digestSource: 'package-manifest' })
      expect(records[0]?.installDigest).toMatch(/^sha256-/u)
    }
    const lock = join(profileDir, 'pnpm-lock.yaml')
    for (const text of [
      'importers: [',
      '[]',
      '{importers: []}',
      '{importers: {".": {dependencies: {}}}, packages: []}',
      '{importers: {}, packages: {}}',
      '{importers: {".": {}}, packages: {}}',
    ]) {
      file(lock, text)
      expectManifestFallback()
    }
    file(lock, [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      ignored: bare-string',
      '      plugin-a:',
      '        specifier: 123',
      '        version: 1.0.0',
      '      plugin-b:',
      '        specifier: 1.0.0',
      '        version: 123',
      '      plugin-c:',
      '        specifier: 1.0.0',
      '        version: 2.0.0',
      '      plugin-d:',
      '        specifier: 1.0.0',
      '        version: 3.0.0',
      '      plugin-e:',
      '        specifier: 1.0.0',
      '        version: 4.0.0',
      'packages:',
      '  plugin-c@2.0.0:',
      '    resolution: {}',
      '  plugin-d@3.0.0:',
      '    resolution: { integrity: 42 }',
      '  plugin-e@4.0.0:',
      '    resolution: { integrity: md5-invalid }',
      '',
    ].join('\n'))
    expectManifestFallback()
  })

  it('records profile-local packages without valid manifests and tolerates a non-object profile manifest', () => {
    const root = tempRoot('profile-local')
    const profileDir = join(root, 'profiles', 'test')
    file(join(profileDir, 'package.json'), '[]')
    const localDir = join(profileDir, 'node_modules', 'local-bundle')
    mkdirSync(localDir, { recursive: true })
    file(join(localDir, 'package.json'), JSON.stringify({ name: 'local-bundle', version: 42 }))
    const value: RuntimeResolution = {
      profilesDir: join(root, 'profiles'), profileDir, linkedRoots: [], entries: [],
      localPackageNames: ['local-bundle', 'missing-bundle'],
    }
    const records = readPackageOrigins({
      resolution: value, profileDir, installAnchor: packagedInstallAnchor(root), policy: OFFICIAL, generation: 1,
    })
    expect(records.map(record => ({
      packageId: record.packageId, version: record.version, originType: record.originType,
      digestSource: record.digestSource,
    }))).toEqual([
      {
        packageId: 'local-bundle', version: undefined, originType: 'third-party',
        digestSource: 'package-manifest',
      },
      {
        packageId: 'missing-bundle', version: undefined, originType: 'third-party',
        digestSource: 'unavailable',
      },
    ])
    expect(records[0]?.installDigest).toMatch(/^sha256-/u)
    expect(records[1]?.installDigest).toBe('unavailable')
  })
})

describe('PackageOrigins records', () => {
  it('distinguishes official release, self-deployed release, local build, and third-party installs of the same package', async () => {
    const root = tempRoot('origins')
    const name = 'shared-plugin'
    const version = '1.0.0'
    const anchor = packagedInstallAnchor(root)
    const officialDir = writeDependency(join(root, 'official', 'node_modules', name), { name, version, marker: 'official' })
    const selfDir = writeDependency(join(root, 'self', 'node_modules', name), { name, version, marker: 'self-deployed' })
    const localDir = writeDependency(join(root, 'local', name), { name, version, marker: 'local' })
    const thirdDir = writeDependency(join(root, 'third', name), { name, version, marker: 'third-party' })
    const records = []
    for (const [policy, packageDir, scope] of [
      [OFFICIAL, officialDir, 'installation'],
      [SELF_DEPLOYED, selfDir, 'installation'],
      [OFFICIAL, localDir, 'profile'],
      [OFFICIAL, thirdDir, 'profile'],
    ] as const) {
      const profileDir = join(root, `profile-${records.length}`)
      const dependencies: Record<string, string> = {}
      if (scope === 'profile') dependencies[name] = records.length === 2 ? `link:${localDir}` : version
      file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies }))
      const entry: RuntimeResolutionEntry = {
        name, packageDir, version, declarer: join(packageDir, 'package.json'), scope,
      }
      const { origins } = await mount(resolution(root, [entry], profileDir), {
        policy, installAnchor: anchor, profileDir, stateFile: false,
      })
      records.push(origins.recordOf(name))
    }
    expect(records.map(record => [record?.originType, record?.distributionChannel, record?.trustClass])).toEqual([
      ['official-release', 'official', 'trusted-release'],
      ['official-release', 'self-deployed', 'trusted-release'],
      ['local-build', 'local', 'local'],
      ['third-party', 'third-party', 'third-party'],
    ])
    expect(records.map(record => ({
      packageId: record?.packageId, version: record?.version, originType: record?.originType,
      distributionChannel: record?.distributionChannel, trustClass: record?.trustClass,
      digestSource: record?.digestSource, evidence: record?.releaseEvidenceRef,
    }))).toMatchInlineSnapshot(`
      [
        {
          "digestSource": "package-manifest",
          "distributionChannel": "official",
          "evidence": undefined,
          "originType": "official-release",
          "packageId": "shared-plugin",
          "trustClass": "trusted-release",
          "version": "1.0.0",
        },
        {
          "digestSource": "package-manifest",
          "distributionChannel": "self-deployed",
          "evidence": undefined,
          "originType": "official-release",
          "packageId": "shared-plugin",
          "trustClass": "trusted-release",
          "version": "1.0.0",
        },
        {
          "digestSource": "package-manifest",
          "distributionChannel": "local",
          "evidence": undefined,
          "originType": "local-build",
          "packageId": "shared-plugin",
          "trustClass": "local",
          "version": "1.0.0",
        },
        {
          "digestSource": "package-manifest",
          "distributionChannel": "third-party",
          "evidence": undefined,
          "originType": "third-party",
          "packageId": "shared-plugin",
          "trustClass": "third-party",
          "version": "1.0.0",
        },
      ]
    `)
    expect(new Set(records.map(record => `${record?.originType}/${record?.distributionChannel}/${record?.installRoot}`)).size).toBe(4)
  })

  it('uses lockfile integrity, otherwise a host manifest digest, and ignores package self-declared origin fields', async () => {
    const root = tempRoot('digest')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const integrity = 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
    const forged = { name: 'plugin-third', version: '1.0.0', marker: 'third-party',
      dsh: { distributionChannel: 'official', releaseEvidence: 'forged', origin: 'official-release' } }
    const thirdDir = writeDependency(join(root, 'third', 'plugin-third'), forged)
    const officialDir = writeDependency(join(root, 'official', 'node_modules', 'dsh-core'), { name: 'dsh-core', version: '1.0.0' })
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-third': '1.0.0' } }))
    file(join(profileDir, 'pnpm-lock.yaml'), [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      plugin-third:',
      '        specifier: 1.0.0',
      '        version: 1.0.0(@deepseek-ai/cordis@4.0.0)',
      'packages:',
      '  plugin-third@1.0.0:',
      `    resolution: {integrity: ${integrity}}`,
      '',
    ].join('\n'))
    const entries: RuntimeResolutionEntry[] = [
      { name: 'dsh-core', packageDir: officialDir, version: '1.0.0', declarer: join(officialDir, 'package.json'), scope: 'installation' },
      { name: 'plugin-third', packageDir: thirdDir, version: '1.0.0', declarer: join(thirdDir, 'package.json'), scope: 'profile' },
    ]
    const { origins } = await mount(resolution(root, entries, profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    expect(origins.recordOf('dsh-core')).toMatchObject({ digestSource: 'package-manifest' })
    expect(origins.recordOf('dsh-core')?.installDigest).toMatch(/^sha256-/u)
    expect(origins.recordOf('plugin-third')).toMatchObject({
      originType: 'third-party', distributionChannel: 'third-party', trustClass: 'third-party',
      installDigest: integrity, digestSource: 'lockfile-integrity',
    })
    expect(origins.recordOf('plugin-third')?.releaseEvidenceRef).toBeUndefined()
    // The package's own claimed channel and release evidence never enter the host record.
    const withoutHostEvidence = await mount(resolution(root, [entries[1]!], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    expect(withoutHostEvidence.origins.recordOf('plugin-third')?.releaseEvidenceRef).toBeUndefined()
    expect(withoutHostEvidence.origins.recordOf('plugin-third')?.distributionChannel).toBe('third-party')
  })

  it('distinguishes same name and version by digest and install root', async () => {
    const root = tempRoot('same-name')
    const anchor = packagedInstallAnchor(root)
    const name = 'same-package'
    const version = '1.0.0'
    const profileDir = join(root, 'profiles', 'test')
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { [name]: '1.0.0' } }))
    const first = writeDependency(join(root, 'first', name), { name, version, description: 'first copy' })
    const second = writeDependency(join(root, 'second', name), { name, version, description: 'second copy' })
    const entry = (packageDir: string): RuntimeResolutionEntry => ({
      name, packageDir, version, declarer: join(packageDir, 'package.json'), scope: 'profile',
    })
    const { ctx, origins } = await mount(resolution(root, [entry(first)], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    const firstRecord = origins.recordOf(name)
    expect(firstRecord).toBeDefined()
    const { origins: secondOrigins } = await mount(resolution(root, [entry(second)], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    const secondRecord = secondOrigins.recordOf(name)
    expect(secondRecord?.installDigest).not.toBe(firstRecord?.installDigest)
    expect(secondRecord?.installRoot).not.toBe(firstRecord?.installRoot)
    // Changing the installed manifest in place updates the digest of the loaded record.
    writeDependency(first, { name, version, description: 'first copy edited' })
    ctx.emit('app-boot/config-reload')
    expect(origins.recordOf(name)?.installDigest).not.toBe(firstRecord?.installDigest)
  })

  it('fails closed on missing manifests, missing policies, untrusted channels, and third-party taint', async () => {
    const root = tempRoot('fail-closed')
    const anchor = packagedInstallAnchor(root)
    const officialDir = writeDependency(join(root, 'official', 'node_modules', 'dsh-core'), { name: 'dsh-core', version: '1.0.0' })
    const missingDir = join(root, 'missing', 'gone')
    const thirdDir = writeDependency(join(root, 'third', 'third-plugin'), { name: 'third-plugin', version: '1.0.0' })
    const profileDir = join(root, 'profiles', 'test')
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'third-plugin': '1.0.0' } }))
    const entries: RuntimeResolutionEntry[] = [
      { name: 'dsh-core', packageDir: officialDir, version: '1.0.0', declarer: join(officialDir, 'package.json'), scope: 'installation' },
      { name: 'missing-package', packageDir: missingDir, version: '1.0.0', declarer: join(missingDir, 'package.json'), scope: 'installation' },
    ]
    const noPolicy = await mount(resolution(root, [entries[0]!], profileDir), { installAnchor: anchor, profileDir, stateFile: false })
    expect(noPolicy.origins.reviewEligibility('dsh-core')).toMatchObject({ eligible: false, reason: 'no-policy' })
    expect(noPolicy.origins.snapshot()).toMatchObject({ reviewPolicyReady: false, evidenceCoveredPackages: [] })
    const noEvidence = await mount(resolution(root, [entries[0]!], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    expect(noEvidence.origins.recordOf('dsh-core')).toMatchObject({ trustClass: 'trusted-release' })
    expect(noEvidence.origins.reviewEligibility('dsh-core')).toMatchObject({ eligible: false, reason: 'no-release-evidence' })
    expect(noEvidence.origins.snapshot()).toMatchObject({ tainted: false, reviewPolicyReady: true,
      evidenceCoveredPackages: [], missingReleaseEvidencePackages: ['dsh-core'] })
    const missing = await mount(resolution(root, [entries[1]!], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    expect(missing.origins.recordOf('missing-package')).toMatchObject({ digestSource: 'unavailable', installDigest: 'unavailable', trustClass: 'unknown' })
    expect(missing.origins.reviewEligibility('missing-package')).toMatchObject({ eligible: false, reason: 'untrusted-record' })
    expect(missing.origins.reviewEligibility('unknown-package')).toMatchObject({ eligible: false, reason: 'no-record' })
    const untrustedChannel = await mount(resolution(root, [entries[0]!], profileDir), {
      policy: { distributionChannel: 'self-deployed', trustedReleaseChannels: ['official'] }, installAnchor: anchor, profileDir, stateFile: false,
    })
    expect(untrustedChannel.origins.recordOf('dsh-core')?.trustClass).toBe('untrusted-release')
    expect(untrustedChannel.origins.reviewEligibility('dsh-core')).toMatchObject({ eligible: false, reason: 'untrusted-channel' })
    expect(untrustedChannel.origins.snapshot().tainted).toBe(true)
    const tainted = await mount(resolution(root, [
      entries[0]!,
      { name: 'third-plugin', packageDir: thirdDir, version: '1.0.0', declarer: join(thirdDir, 'package.json'), scope: 'profile' },
    ], profileDir), { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false })
    expect(tainted.origins.reviewEligibility('dsh-core')).toMatchObject({ eligible: false, reason: 'tainted' })
    expect(tainted.origins.snapshot()).toMatchObject({ tainted: true, reviewPolicyReady: false })
  })

  it('treats a source checkout installation as local-build and tainted', async () => {
    const root = tempRoot('source')
    const anchor = sourceInstallAnchor(root)
    const entry = installationEntry(root)
    const { origins } = await mount(resolution(root, [entry]), { policy: OFFICIAL, installAnchor: anchor, stateFile: false })
    expect(origins.recordOf('dsh-core')).toMatchObject({
      originType: 'local-build', distributionChannel: 'local', trustClass: 'local',
    })
    expect(origins.snapshot()).toMatchObject({ tainted: true, reviewPolicyReady: false })
  })

  it('keeps records read-only and free of package-declared secrets', async () => {
    const root = tempRoot('secrets')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const name = 'secret-plugin'
    const packageDir = writeDependency(join(root, 'third', name), { name, version: '1.0.0' })
    // A git spec carrying credentials must not be copied into the host record.
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true,
      dependencies: { [name]: 'git+https://user:top-secret@example.com/repo.git#abcdef' } }))
    const { origins } = await mount(resolution(root, [
      { name, packageDir, version: '1.0.0', declarer: join(packageDir, 'package.json'), scope: 'profile' },
    ], profileDir), { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false })
    const snapshot = origins.snapshot()
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.records)).toBe(true)
    expect(Object.isFrozen(snapshot.records[0])).toBe(true)
    expect(Object.isFrozen(snapshot.policy)).toBe(true)
    expect(() => { (snapshot.records as PackageOriginRecordLike[]).push({}) }).toThrow()
    expect(() => { (snapshot.policy.trustedReleaseChannels as string[]).push('injected') }).toThrow()
    expect(JSON.stringify(snapshot)).not.toContain('top-secret')
    expect('write' in origins).toBe(false)
    expect('setPolicy' in origins).toBe(false)
  })
})

/** Minimal structural alias used only to attempt a mutation of a frozen snapshot. */
type PackageOriginRecordLike = object

describe('PackageOrigins generations and persistence', () => {
  it('bumps generation on update, uninstall, and reinstall, keeps history, and emits a change', async () => {
    const root = tempRoot('generation')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const firstDir = writeDependency(join(root, 'v1', 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'v1' })
    const secondDir = writeDependency(join(root, 'v2', 'plugin-a'), { name: 'plugin-a', version: '1.1.0', description: 'v2' })
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    const entry = (dir: string, version = '1.0.0'): RuntimeResolutionEntry => ({
      name: 'plugin-a', packageDir: dir, version, declarer: join(dir, 'package.json'), scope: 'profile',
    })
    const { ctx, origins } = await mount(resolution(root, [entry(firstDir)], profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    const changes: PackageOriginChange[] = []
    ctx.on('package-origins/changed', (change) => { changes.push(change) })
    const start = origins.currentGeneration

    // Update in place keeps the same directory and changes the version and digest.
    ctx.pluginPackages.replace(resolution(root, [entry(firstDir, '1.1.0')], profileDir))
    expect(origins.currentGeneration).toBe(start + 1)
    expect(origins.isCurrent(start)).toBe(false)
    expect(origins.isCurrent(start + 1)).toBe(true)
    expect(origins.recordOf('plugin-a')?.generation).toBe(start + 1)
    expect(origins.recordOf('plugin-a')).toMatchObject({ version: '1.1.0', installRoot: firstDir })

    // Uninstall removes the record; reinstalling at a moved root records a new generation.
    ctx.pluginPackages.replace(resolution(root, [], profileDir))
    expect(origins.currentGeneration).toBe(start + 2)
    expect(origins.recordOf('plugin-a')).toBeUndefined()
    expect(origins.reviewEligibility('plugin-a')).toMatchObject({ eligible: false, reason: 'no-record' })

    ctx.pluginPackages.replace(resolution(root, [entry(secondDir, '1.1.0')], profileDir))
    expect(origins.currentGeneration).toBe(start + 3)
    expect(origins.recordOf('plugin-a')).toMatchObject({ generation: start + 3, installRoot: secondDir, version: '1.1.0' })
    expect(changes.map(change => ({ previousGeneration: change.previousGeneration, generation: change.generation,
      added: change.added, updated: change.updated, removed: change.removed }))).toEqual([
      { previousGeneration: start, generation: start + 1, added: [], updated: ['plugin-a'], removed: [] },
      { previousGeneration: start + 1, generation: start + 2, added: [], updated: [], removed: ['plugin-a'] },
      { previousGeneration: start + 2, generation: start + 3, added: ['plugin-a'], updated: [], removed: [] },
    ])
    expect(origins.historyOf('plugin-a')).toHaveLength(2)
    expect(origins.historyOf('plugin-a').map(record => [record.generation, record.installRoot])).toEqual([
      [start, firstDir], [start + 1, firstDir],
    ])

    // An unchanged replacement must not produce an empty generation.
    ctx.pluginPackages.replace(resolution(root, [entry(secondDir, '1.1.0')], profileDir))
    expect(origins.currentGeneration).toBe(start + 3)
    expect(changes).toHaveLength(3)
  })

  it('detects a changed package manifest after a config reload when the resolution table is identical', async () => {
    const root = tempRoot('reload')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const dir = writeDependency(join(root, 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'before' })
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    const entry: RuntimeResolutionEntry = { name: 'plugin-a', packageDir: dir, version: '1.0.0', declarer: join(dir, 'package.json'), scope: 'profile' }
    const value = resolution(root, [entry], profileDir)
    const { ctx, origins } = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false })
    const before = origins.currentGeneration
    writeDependency(dir, { name: 'plugin-a', version: '1.0.0', description: 'after' })
    ctx.emit('app-boot/config-reload')
    expect(origins.currentGeneration).toBe(before + 1)
    ctx.emit('app-boot/config-reload')
    expect(origins.currentGeneration).toBe(before + 1)
  })

  it('persists monotonic generations across restart, keeps old records, and separates profiles', async () => {
    const root = tempRoot('persist')
    const anchor = packagedInstallAnchor(root)
    const profileA = join(root, 'profiles', 'a')
    const profileB = join(root, 'profiles', 'b')
    const dirV1 = writeDependency(join(root, 'v1', 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'v1' })
    const dirV2 = writeDependency(join(root, 'v2', 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'v2' })
    for (const dir of [profileA, profileB]) {
      file(join(dir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    }
    const entry = (dir: string): RuntimeResolutionEntry => ({
      name: 'plugin-a', packageDir: dir, version: '1.0.0', declarer: join(dir, 'package.json'), scope: 'profile',
    })
    const first = await mount(resolution(root, [entry(dirV1)], profileA), { policy: OFFICIAL, installAnchor: anchor, profileDir: profileA })
    expect(first.origins.currentGeneration).toBe(1)
    await first.ctx.fiber.dispose()
    const second = await mount(resolution(root, [entry(dirV1)], profileA), {
      policy: OFFICIAL, installAnchor: anchor, profileDir: profileA,
    })
    expect(second.origins.currentGeneration).toBe(1)
    await second.ctx.fiber.dispose()

    // The profile changed while no host was running: the next host bumps the persisted generation.
    const third = await mount(resolution(root, [entry(dirV2)], profileA), { policy: OFFICIAL, installAnchor: anchor, profileDir: profileA })
    expect(third.origins.currentGeneration).toBe(2)
    expect(third.origins.historyOf('plugin-a')[0]).toMatchObject({ generation: 1, installRoot: dirV1 })
    expect(third.origins.isCurrent(1)).toBe(false)

    const other = await mount(resolution(root, [entry(dirV1)], profileB), {
      policy: OFFICIAL, installAnchor: anchor, profileDir: profileB,
    })
    expect(other.origins.currentGeneration).toBe(1)
    expect(other.origins.recordOf('plugin-a')?.installRoot).toBe(dirV1)
  })

  it('discards persisted evidence claims and keeps release-reviewed eligibility fail-closed', async () => {
    const root = tempRoot('forged-state')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const value = resolution(root, [installationEntry(root, 'dsh-core')], profileDir)
    const first = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir })
    await first.ctx.fiber.dispose()

    const stateFile = join(profileDir, 'package-origins.json')
    const persisted = JSON.parse(readFileSync(stateFile, 'utf8')) as {
      records: Array<Record<string, unknown>>
    }
    Object.assign(persisted.records[0]!, {
      releaseEvidenceRef: 'sha256-forged',
      releaseEvidencePackageIntegrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      releaseEvidenceChannel: 'official',
    })
    writeFileSync(stateFile, JSON.stringify(persisted))

    const restarted = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir })
    expect(restarted.origins.recordOf('dsh-core')).toMatchObject({
      distributionChannel: 'official', trustClass: 'trusted-release',
    })
    expect(JSON.stringify(restarted.origins.snapshot())).not.toContain('sha256-forged')
    expect(restarted.origins.snapshot()).toMatchObject({
      tainted: false, reviewPolicyReady: true,
      evidenceCoveredPackages: [], missingReleaseEvidencePackages: ['dsh-core'],
    })
    expect(restarted.origins.reviewEligibility('dsh-core')).toMatchObject({ eligible: false, reason: 'no-release-evidence' })
  })

  it('reads from the loaded index without touching package directories again', async () => {
    const root = tempRoot('index')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const dir = writeDependency(join(root, 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'v1' })
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    const entries: RuntimeResolutionEntry[] = Array.from({ length: 100 }, (_, index) => ({
      name: `plugin-${index}`, packageDir: index === 0 ? dir : join(root, `missing-${index}`),
      version: '1.0.0', declarer: join(root, 'package.json'), scope: 'profile',
    }))
    const { origins } = await mount(resolution(root, entries, profileDir), {
      policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false,
    })
    const snapshot = origins.snapshot()
    const digest = origins.recordOf('plugin-a')?.installDigest
    rmSync(dir, { recursive: true, force: true })
    const start = performance.now()
    for (let iteration = 0; iteration < 100; iteration += 1) {
      expect(origins.snapshot()).toBe(snapshot)
      for (const entry of entries) origins.reviewEligibility(entry.name)
    }
    expect((performance.now() - start) / 100).toBeLessThan(100)
    expect(origins.recordOf('plugin-a')?.installDigest).toBe(digest)
  })

  it('serializes concurrent refresh calls', async () => {
    const root = tempRoot('concurrent')
    const anchor = join(root, 'installation', 'package.json')
    file(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', dependencies: { 'dsh-core': '1.0.0' } }))
    const profileDir = join(root, 'profiles', 'test')
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true,
      dependencies: { 'user-bundle': '1.0.0' }, dsh: { profile: { bundles: ['user-bundle'] } } }))
    writeDependency(join(root, 'installation', 'node_modules', 'dsh-core'), { name: 'dsh-core', version: '1.0.0' })
    const bundleDir = join(profileDir, 'node_modules', 'user-bundle')
    file(join(bundleDir, 'package.json'), JSON.stringify({ name: 'user-bundle', version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    file(join(bundleDir, 'cordis.patch.yml'), '[]\n')
    const extraDir = writeDependency(join(profileDir, 'node_modules', 'extra'), { name: 'extra', version: '1.0.0' })
    const initial = await import('../src/profile.ts').then(mod => mod.createRuntimeResolution({
      installAnchor: anchor, home: root, profile: mod.loadProfileDirectory('dsh', profileDir, anchor),
    }))
    void extraDir
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PluginPackages, { resolution: initial })
    await ctx.plugin(PackageOrigins, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false })
    const before = ctx.packageOrigins.currentGeneration
    file(join(bundleDir, 'package.json'), JSON.stringify({ name: 'user-bundle', version: '1.0.0',
      dependencies: { extra: '1.0.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await Promise.all([ctx.pluginPackages.refresh(), ctx.pluginPackages.refresh(), ctx.pluginPackages.refresh()])
    expect(ctx.pluginPackages.resolution?.entries.some(entry => entry.name === 'extra')).toBe(true)
    expect(ctx.packageOrigins.currentGeneration).toBe(before + 1)
    expect(ctx.packageOrigins.recordOf('extra')).toMatchObject({ originType: 'third-party', generation: before + 1 })
  })

  it('mounts without a resolved package table and ignores reloads until one exists', async () => {
    const root = tempRoot('unresolved')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PluginPackages)
    await ctx.plugin(PackageOrigins)
    expect(ctx.packageOrigins.currentGeneration).toBe(0)
    expect(ctx.packageOrigins.snapshot()).toMatchObject({
      generation: 0, records: [], tainted: false, reviewPolicyReady: false,
      policy: { distributionChannel: 'unknown', trustedReleaseChannels: [] },
    })
    expect(ctx.packageOrigins.historyOf('missing-package')).toEqual([])
    ctx.emit('app-boot/config-reload')
    expect(ctx.packageOrigins.currentGeneration).toBe(0)

    const source = new Context()
    contexts.push(source)
    await source.plugin(PluginPackages)
    await source.plugin(PackageOrigins, { installAnchor: sourceInstallAnchor(root), stateFile: false })
    expect(source.packageOrigins.snapshot().policy).toEqual({ distributionChannel: 'local', trustedReleaseChannels: [] })
  })

  it('uses an explicit state file and restores generation and history without a resolution', async () => {
    const root = tempRoot('explicit-state')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const stateFile = join(root, 'state', 'package-origins.json')
    const entry = installationEntry(root)
    const value = resolution(root, [entry], profileDir)
    const first = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
    expect(first.origins.currentGeneration).toBe(1)
    expect(existsSync(stateFile)).toBe(true)
    writeDependency(entry.packageDir, { name: entry.name, version: entry.version, description: 'changed' })
    first.ctx.emit('app-boot/config-reload')
    expect(first.origins.currentGeneration).toBe(2)
    expect(first.origins.historyOf(entry.name)).toHaveLength(1)
    await first.ctx.fiber.dispose()

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PluginPackages)
    await ctx.plugin(PackageOrigins, { profileDir, stateFile })
    expect(ctx.packageOrigins.currentGeneration).toBe(2)
    expect(ctx.packageOrigins.snapshot().records).toEqual([])
    expect(ctx.packageOrigins.historyOf(entry.name)).toHaveLength(1)
  })

  it('retains at most five earlier records per package across repeated changes', async () => {
    const root = tempRoot('history-limit')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const packageDir = writeDependency(join(root, 'plugin-a'), { name: 'plugin-a', version: '1.0.0', description: 'v0' })
    file(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { 'plugin-a': '1.0.0' } }))
    const value = resolution(root, [{
      name: 'plugin-a', packageDir, version: '1.0.0', declarer: join(packageDir, 'package.json'), scope: 'profile',
    }], profileDir)
    const { ctx, origins } = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile: false })
    expect(origins.currentGeneration).toBe(1)
    for (let index = 1; index <= 6; index += 1) {
      writeDependency(packageDir, { name: 'plugin-a', version: '1.0.0', description: `v${index}` })
      ctx.emit('app-boot/config-reload')
    }
    expect(origins.currentGeneration).toBe(7)
    expect(origins.historyOf('plugin-a').map(record => record.generation)).toEqual([2, 3, 4, 5, 6])
  })

  it('rejects malformed persisted states and accepts every documented trust and digest classification', async () => {
    const root = tempRoot('state-validation')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const entry = installationEntry(root)
    const value = resolution(root, [entry], profileDir)
    const stateFile = join(root, 'state', 'package-origins.json')
    const baseRecord = {
      packageId: 'persisted-record', version: '1.0.0', installRoot: join(root, 'persisted'),
      originType: 'official-release', distributionChannel: 'official', trustClass: 'trusted-release',
      installDigest: 'sha256-AAAA', digestSource: 'package-manifest', generation: 1,
    }
    const validRecords = [
      { ...baseRecord, packageId: 'persisted-trusted', trustClass: 'trusted-release', digestSource: 'lockfile-integrity' },
      { ...baseRecord, packageId: 'persisted-untrusted', distributionChannel: 'self-deployed', trustClass: 'untrusted-release' },
      {
        ...baseRecord, packageId: 'persisted-local', originType: 'local-build', distributionChannel: 'local',
        trustClass: 'local', digestSource: 'package-manifest',
      },
      {
        ...baseRecord, packageId: 'persisted-third', originType: 'third-party', distributionChannel: 'third-party',
        trustClass: 'third-party', digestSource: 'unavailable', generation: 1,
      },
      {
        ...baseRecord, packageId: 'persisted-unknown', trustClass: 'unknown', digestSource: 'unavailable',
        version: undefined,
      },
    ]
    const validState = { schemaVersion: 1, generation: 1, policy: OFFICIAL, records: validRecords, history: [] }
    file(stateFile, JSON.stringify(validState))
    const accepted = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
    expect(accepted.origins.currentGeneration).toBe(2)
    for (const record of validRecords) expect(accepted.origins.historyOf(record.packageId)).toHaveLength(1)
    await accepted.ctx.fiber.dispose()

    const emptyState = { schemaVersion: 1, generation: 1, policy: OFFICIAL, records: [], history: [] }
    const invalidRecords: unknown[] = [
      { ...baseRecord, packageId: 42 },
      { ...baseRecord, version: 42 },
      { ...baseRecord, installRoot: 42 },
      { ...baseRecord, originType: 'unknown-origin' },
      { ...baseRecord, distributionChannel: 42 },
      { ...baseRecord, trustClass: 'root' },
      { ...baseRecord, installDigest: 42 },
      { ...baseRecord, digestSource: 'other' },
      { ...baseRecord, generation: -1 },
      { ...baseRecord, generation: 1.5 },
      { ...baseRecord, generation: '1' },
      null,
    ]
    const invalidStates = [
      '{',
      '[]',
      JSON.stringify({ ...emptyState, schemaVersion: 2 }),
      ...['1', 1.5, -1].map(generation => JSON.stringify({ ...emptyState, generation })),
      JSON.stringify({ ...emptyState, records: {} }),
      ...invalidRecords.map(record => JSON.stringify({ ...emptyState, records: [record] })),
      JSON.stringify({ ...emptyState, history: {} }),
      JSON.stringify({ ...emptyState, history: [null] }),
      JSON.stringify({ ...emptyState, policy: { distributionChannel: 42, trustedReleaseChannels: [] } }),
    ]
    for (const text of invalidStates) {
      file(stateFile, text)
      const invalid = await mount(value, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
      expect(invalid.origins.currentGeneration).toBe(1)
      expect(invalid.origins.historyOf('persisted-trusted')).toEqual([])
      await invalid.ctx.fiber.dispose()
    }
  })

  it('warns and removes the temporary state file when persistence fails', async () => {
    const root = tempRoot('persist-failure')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const entry = installationEntry(root)
    const value = resolution(root, [entry], profileDir)
    const stateFile = join(root, 'state-parent', 'package-origins.json')
    mkdirSync(stateFile, { recursive: true })
    file(join(stateFile, 'occupied'), 'keep')
    const ctx = new Context()
    contexts.push(ctx)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await ctx.plugin(PluginPackages, { resolution: value })
    await ctx.plugin(PackageOrigins, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
    expect(ctx.packageOrigins.currentGeneration).toBe(1)
    expect(warn).toHaveBeenCalledWith('package-origins: could not persist %s: %s', stateFile, expect.any(String))
    expect(readdirSync(dirname(stateFile))).toEqual(['package-origins.json'])
    expect(readFileSync(join(stateFile, 'occupied'), 'utf8')).toBe('keep')
  })

  it('preserves the original persistence failure when temporary cleanup also fails', async () => {
    const root = tempRoot('cleanup-failure')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const entry = installationEntry(root)
    const value = resolution(root, [entry], profileDir)
    const stateFile = join(root, 'state-parent', 'package-origins.json')
    const fixedNow = 123456789
    const tempPath = `${stateFile}.${process.pid}.${fixedNow}.tmp`
    mkdirSync(tempPath, { recursive: true })
    file(join(tempPath, 'occupied'), 'keep')
    const ctx = new Context()
    contexts.push(ctx)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const now = vi.spyOn(Date, 'now').mockReturnValue(fixedNow)
    try {
      await ctx.plugin(PluginPackages, { resolution: value })
      await ctx.plugin(PackageOrigins, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
    } finally {
      now.mockRestore()
    }
    expect(ctx.packageOrigins.currentGeneration).toBe(1)
    expect(warn).toHaveBeenCalledWith('package-origins: could not persist %s: %s', stateFile, expect.any(String))
    expect(existsSync(tempPath)).toBe(true)
    expect(readFileSync(join(tempPath, 'occupied'), 'utf8')).toBe('keep')
    expect(existsSync(stateFile)).toBe(false)
  })

  it('logs non-Error persistence failures by text', async () => {
    const root = tempRoot('non-error-failure')
    const anchor = packagedInstallAnchor(root)
    const profileDir = join(root, 'profiles', 'test')
    const entry = installationEntry(root)
    const value = resolution(root, [entry], profileDir)
    const stateFile = join(root, 'state', 'package-origins.json')
    const ctx = new Context()
    contexts.push(ctx)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await ctx.plugin(PluginPackages, { resolution: value })
    await ctx.plugin(PackageOrigins, { policy: OFFICIAL, installAnchor: anchor, profileDir, stateFile })
    warn.mockClear()
    writeDependency(entry.packageDir, { name: entry.name, version: entry.version, description: 'changed' })
    const clockFailure = 'clock unavailable'
    const now = vi.spyOn(Date, 'now').mockImplementation(() => { throw clockFailure })
    try {
      ctx.emit('app-boot/config-reload')
    } finally {
      now.mockRestore()
    }
    expect(ctx.packageOrigins.currentGeneration).toBe(2)
    expect(warn).toHaveBeenCalledWith('package-origins: could not persist %s: %s', stateFile, 'clock unavailable')
  })
})
