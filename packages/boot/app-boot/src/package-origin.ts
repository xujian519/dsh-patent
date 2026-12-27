/** Host-owned package origin records and the read-only review eligibility service. */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { parse as parseYaml } from 'yaml'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import type { ProfileManifest, RuntimeResolution } from './profile.ts'

/** File under the profile directory holding the host package origin index. */
export const PACKAGE_ORIGINS_FILENAME = 'package-origins.json'

/** Launch environment variable naming the channel the host installation was distributed through. */
export const DISTRIBUTION_CHANNEL_ENV = 'DSH_DISTRIBUTION_CHANNEL'

/** Launch environment variable listing comma-separated release channels trusted by this deployment. */
export const TRUSTED_RELEASE_CHANNELS_ENV = 'DSH_TRUSTED_RELEASE_CHANNELS'

/** How a resolved package entered the running host installation or profile. */
export type PackageOriginType = 'official-release' | 'local-build' | 'third-party'

/** Host-assigned trust class for one resolved package in the current process. */
export type PluginTrustClass = 'trusted-release' | 'untrusted-release' | 'local' | 'third-party' | 'unknown'

/** What material the host digested when recording an installed package. */
export type PackageDigestSource = 'lockfile-integrity' | 'package-manifest' | 'unavailable'

/** Host distribution policy supplied by the operator or an application-owned profile. */
export interface HostDistributionPolicy {
  /** Channel the running host installation was distributed through. */
  readonly distributionChannel: string
  /** Release channels whose packages this deployment trusts for `release-reviewed` proof. */
  readonly trustedReleaseChannels: readonly string[]
}

/** One read-only package origin record held by the host. */
export interface PackageOriginRecord {
  /** Installed package name. */
  readonly packageId: string
  /** Installed package version when its manifest declares one. */
  readonly version: string | undefined
  /** Absolute directory the active generation resolved for the package. */
  readonly installRoot: string
  /** How the package entered the installation or profile. */
  readonly originType: PackageOriginType
  /** Release channel or local/third-party classification of the install source. */
  readonly distributionChannel: string
  /** Trust class derived by the host from the origin and current policy. */
  readonly trustClass: PluginTrustClass
  /** Install-time digest: lockfile integrity when recorded, otherwise the host-digested package manifest. */
  readonly installDigest: string
  /** What bytes `installDigest` covers. */
  readonly digestSource: PackageDigestSource
  /** Reference to host-verified release evidence; package manifests and persisted origin state cannot supply it. */
  readonly releaseEvidenceRef?: string
  /** Signed tarball SRI matched by host-verified release evidence. */
  readonly releaseEvidencePackageIntegrity?: string
  /** Release channel recorded in matched host-verified release evidence. */
  readonly releaseEvidenceChannel?: string
  /** Monotonic host generation that recorded this row. */
  readonly generation: number
}

/** Point-in-time host view of installed packages and deployment trust policy. */
export interface PackageOriginSnapshot {
  /** Monotonic generation of the current package origin index. */
  readonly generation: number
  /** Distribution policy in force for this host process. */
  readonly policy: HostDistributionPolicy
  /** Whether any current package has a trust class other than `trusted-release`. */
  readonly tainted: boolean
  /** Whether trusted policy and an untainted resolution permit per-package review evaluation. */
  readonly reviewPolicyReady: boolean
  /** Current packages with host-verified release-evidence facts. */
  readonly evidenceCoveredPackages: readonly string[]
  /** Current packages without host-verified release-evidence facts. */
  readonly missingReleaseEvidencePackages: readonly string[]
  /** Current records in resolution order. */
  readonly records: readonly PackageOriginRecord[]
}

/** Reasons current host facts refuse `release-reviewed` proof for a package. */
export type PackageReviewIneligibleReason =
  | 'no-record'
  | 'no-policy'
  | 'untrusted-channel'
  | 'untrusted-record'
  | 'tainted'
  | 'no-release-evidence'

/** Current host answer for one package's `release-reviewed` eligibility. */
export interface PackageReviewEligibility {
  /** Whether the host currently allows `release-reviewed` proof for the package. */
  readonly eligible: boolean
  /** Why the request was refused; absent when eligible. */
  readonly reason?: PackageReviewIneligibleReason
  /** Current generation's record for the package, when one exists. */
  readonly record?: PackageOriginRecord
}

/** Packages added, updated, and removed by one origin generation change. */
export interface PackageOriginChange {
  /** Generation replaced by this change. */
  readonly previousGeneration: number
  /** Generation that replaced it. */
  readonly generation: number
  /** Package ids present only in the new generation. */
  readonly added: readonly string[]
  /** Package ids present in both generations whose origin facts changed. */
  readonly updated: readonly string[]
  /** Package ids present only in the previous generation. */
  readonly removed: readonly string[]
}

/** Configuration supplied when the host mounts {@link PackageOrigins}. */
export interface PackageOriginsConfig {
  /** Distribution policy; defaults to the launcher-provided profile policy. */
  readonly policy?: HostDistributionPolicy | undefined
  /** Installation `package.json`; defaults to the launcher profile context. */
  readonly installAnchor?: string | undefined
  /** Profile directory; defaults to the launcher profile context or the published resolution. */
  readonly profileDir?: string | undefined
  /** Host-owned state file; defaults to `<profileDir>/package-origins.json`, `false` disables persistence. */
  readonly stateFile?: string | false | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host-owned read-only package origin records and review eligibility. */
    packageOrigins: PackageOrigins
  }

  interface Events {
    /**
     * The host package origin index replaced an earlier generation after install, update, or uninstall.
     * @mode emit
     * @param change - generations and package ids affected by the replacement.
     */
    'package-origins/changed'(change: PackageOriginChange): void
  }
}

const MAX_CHANNEL_LENGTH = 128
const MAX_HISTORY_PER_PACKAGE = 5
const DIGEST_PATTERN = /^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function channelValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw /* plain-error: invalid host distribution policy at startup. */ new Error(`package-origins: ${label} must be a string`)
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_CHANNEL_LENGTH || /\s/u.test(trimmed) || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw /* plain-error: invalid host distribution policy at startup. */ new Error(`package-origins: ${label} must be a non-empty channel name without whitespace`)
  }
  return trimmed
}

/**
 * Validate a distribution policy at the launcher or profile boundary. Channels are trimmed, deduplicated and sorted.
 * @param value - Policy value supplied by the operator or an application-owned profile.
 * @returns The normalized read-only policy.
 * @throws {Error} when the channel or trusted channel list is malformed.
 */
export function validateDistributionPolicy(value: unknown): HostDistributionPolicy {
  if (!isRecord(value)) throw /* plain-error: invalid host distribution policy at startup. */ new Error('package-origins: distribution policy must be an object')
  const distributionChannel = channelValue(value.distributionChannel, 'distributionChannel')
  if (!Array.isArray(value.trustedReleaseChannels)) {
    throw /* plain-error: invalid host distribution policy at startup. */ new Error('package-origins: trustedReleaseChannels must be an array')
  }
  const trusted = new Set<string>()
  for (const item of value.trustedReleaseChannels) trusted.add(channelValue(item, 'trustedReleaseChannels entry'))
  return Object.freeze({ distributionChannel, trustedReleaseChannels: Object.freeze([...trusted].sort()) })
}

/**
 * Whether an installation anchor is an unpacked source checkout rather than a packaged release installation.
 * @param installAnchor - Absolute package.json path of the running dsh installation.
 * @returns True when the installation declares workspace dependencies.
 */
export function isSourceInstallation(installAnchor: string | undefined): boolean {
  if (installAnchor === undefined || !existsSync(installAnchor)) return false
  let manifest: unknown
  try { manifest = JSON.parse(readFileSync(installAnchor, 'utf8')) } catch { return false }
  if (!isRecord(manifest) || manifest.name !== '@deepseek-ai/dsh' || !isRecord(manifest.dependencies)) return false
  return Object.values(manifest.dependencies).some(range => typeof range === 'string' && range.startsWith('workspace:'))
}

/**
 * Resolve the host distribution policy from an explicit launcher value, the frozen launch environment, or the host default.
 * Both environment variables must be set together; absent policy fails closed with no trusted channels.
 * @param options - Explicit policy, frozen launch environment, and installation anchor.
 * @returns The validated distribution policy.
 * @throws {Error} when the explicit or environment-supplied policy is malformed.
 */
export function resolveDistributionPolicy(options: {
  readonly explicit?: HostDistributionPolicy | undefined
  readonly environment?: LaunchEnvironmentSnapshot | undefined
  readonly installAnchor?: string | undefined
}): HostDistributionPolicy {
  if (options.explicit !== undefined) return validateDistributionPolicy(options.explicit)
  const environment = options.environment
  const channel = environment?.get(DISTRIBUTION_CHANNEL_ENV)
  const trusted = environment?.get(TRUSTED_RELEASE_CHANNELS_ENV)
  if (channel !== undefined || trusted !== undefined) {
    if (channel === undefined) {
      throw /* plain-error: invalid host distribution policy at startup. */ new Error(`package-origins: ${TRUSTED_RELEASE_CHANNELS_ENV} requires ${DISTRIBUTION_CHANNEL_ENV}`)
    }
    const channels = trusted === undefined ? [] : trusted.value.split(',').map(item => item.trim()).filter(item => item !== '')
    if (trusted !== undefined && channels.length === 0) {
      throw /* plain-error: invalid host distribution policy at startup. */ new Error(`package-origins: ${TRUSTED_RELEASE_CHANNELS_ENV} must name at least one channel`)
    }
    return validateDistributionPolicy({ distributionChannel: channel.value, trustedReleaseChannels: channels })
  }
  return Object.freeze({
    distributionChannel: isSourceInstallation(options.installAnchor) ? 'local' : 'unknown',
    trustedReleaseChannels: Object.freeze([]),
  })
}

/** Lockfile facts for one direct profile dependency. */
interface ProfileLockFacts {
  readonly integrity?: string
  readonly local: boolean
}

function isLocalSpec(spec: string): boolean {
  return spec.startsWith('link:') || spec.startsWith('file:') || spec.startsWith('workspace:')
    || spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('~') || /^[A-Za-z]:[\\/]/u.test(spec)
}

function readProfileLock(profileDir: string): ReadonlyMap<string, ProfileLockFacts> {
  const facts = new Map<string, ProfileLockFacts>()
  const path = join(profileDir, 'pnpm-lock.yaml')
  if (!existsSync(path)) return facts
  let parsed: unknown
  try { parsed = parseYaml(readFileSync(path, 'utf8'), { maxAliasCount: 100 }) } catch { return facts }
  if (!isRecord(parsed) || !isRecord(parsed.importers) || !isRecord(parsed.packages)) return facts
  const root = parsed.importers['.']
  if (!isRecord(root) || !isRecord(root.dependencies)) return facts
  for (const [name, raw] of Object.entries(root.dependencies)) {
    if (!isRecord(raw)) continue
    const specifier = typeof raw.specifier === 'string' ? raw.specifier : ''
    const version = typeof raw.version === 'string' ? raw.version : ''
    const local = isLocalSpec(specifier) || version.startsWith('link:') || version.startsWith('file:')
    let integrity: string | undefined
    if (version !== '') {
      const base = version.includes('(') ? version.slice(0, version.indexOf('(')) : version
      const entry = parsed.packages[`${name}@${base}`]
      if (isRecord(entry) && isRecord(entry.resolution)
        && typeof entry.resolution.integrity === 'string' && DIGEST_PATTERN.test(entry.resolution.integrity)) {
        integrity = entry.resolution.integrity
      }
    }
    facts.set(name, Object.freeze({ ...integrity === undefined ? {} : { integrity }, local }))
  }
  return facts
}

function manifestDigest(packageDir: string): string | undefined {
  try {
    const bytes = readFileSync(join(packageDir, 'package.json'))
    return `sha256-${createHash('sha256').update(bytes).digest('base64')}`
  } catch {
    return undefined
  }
}

function readOptionalProfileManifest(profileDir: string | undefined): ProfileManifest | undefined {
  if (profileDir === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function freezeRecord(record: PackageOriginRecord): PackageOriginRecord {
  return Object.freeze(record)
}

/**
 * Build one generation of host-origin records from the resolved package table and host-owned profile facts.
 * Package manifests cannot declare their own channel or trust class; the host distribution policy is the only writer
 * of those facts. This integration records no release-evidence reference; verified evidence integration follows
 * separately.
 * @param input - Resolution, profile facts, policy, and generation.
 * @returns Frozen records in resolution order.
 */
export function readPackageOrigins(input: {
  readonly resolution: RuntimeResolution
  readonly profileDir?: string | undefined
  readonly installAnchor?: string | undefined
  readonly policy: HostDistributionPolicy
  readonly generation: number
}): readonly PackageOriginRecord[] {
  const profileDir = input.profileDir ?? input.resolution.profileDir
  const profileManifest = readOptionalProfileManifest(profileDir)
  const lock = profileDir === undefined ? new Map<string, ProfileLockFacts>() : readProfileLock(profileDir)
  const profileDependencies = profileManifest?.dependencies ?? {}
  const sourceInstallation = isSourceInstallation(input.installAnchor)
  const records: PackageOriginRecord[] = []
  const entries: { name: string; packageDir: string; version: string | undefined; scope: 'installation' | 'profile' }[] = [
    ...input.resolution.entries.map(entry => ({
      name: entry.name, packageDir: entry.packageDir, version: entry.version, scope: entry.scope,
    })),
  ]
  const resolved = new Set(entries.map(entry => entry.name))
  // Profile-installed bundle packages are resolved through the profile's own node_modules and are not in the
  // dependency closure that `entries` carries; record them too so every installed package has a host origin.
  if (profileDir !== undefined) {
    for (const name of input.resolution.localPackageNames) {
      if (resolved.has(name)) continue
      const packageDir = join(profileDir, 'node_modules', name)
      let version: string | undefined
      let manifest: unknown
      try {
        manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
      } catch (_unreadableManifest) {
        // An unreadable direct package keeps an unavailable digest and unknown trust.
      }
      if (isRecord(manifest) && typeof manifest.version === 'string') version = manifest.version
      entries.push({ name, packageDir, version, scope: 'profile' })
      resolved.add(name)
    }
  }
  for (const entry of entries) {
    const locked = lock.get(entry.name)
    const manifestValue = manifestDigest(entry.packageDir)
    const installDigest = locked?.integrity ?? manifestValue ?? 'unavailable'
    let digestSource: PackageDigestSource
    if (locked?.integrity !== undefined) digestSource = 'lockfile-integrity'
    else if (manifestValue !== undefined) digestSource = 'package-manifest'
    else digestSource = 'unavailable'
    let originType: PackageOriginType
    let distributionChannel: string
    let trustClass: PluginTrustClass
    if (entry.scope === 'installation') {
      if (sourceInstallation) {
        originType = 'local-build'; distributionChannel = 'local'; trustClass = 'local'
      } else {
        originType = 'official-release'
        distributionChannel = input.policy.distributionChannel
        trustClass = input.policy.trustedReleaseChannels.includes(input.policy.distributionChannel)
          ? 'trusted-release' : 'untrusted-release'
      }
    } else {
      const spec = profileDependencies[entry.name]
      const local = spec !== undefined ? isLocalSpec(spec) : locked?.local === true
      if (local) {
        originType = 'local-build'; distributionChannel = 'local'; trustClass = 'local'
      } else {
        originType = 'third-party'; distributionChannel = 'third-party'; trustClass = 'third-party'
      }
    }
    if (digestSource === 'unavailable') trustClass = 'unknown'
    records.push(freezeRecord({
      packageId: entry.name, version: entry.version, installRoot: entry.packageDir,
      originType, distributionChannel, trustClass, installDigest, digestSource,
      generation: input.generation,
    }))
  }
  return Object.freeze(records)
}

/** What the host persists across restarts for one profile's package origins. */
interface PersistedPackageOrigins {
  readonly schemaVersion: 1
  readonly generation: number
  readonly policy: HostDistributionPolicy
  readonly records: readonly PackageOriginRecord[]
  readonly history: readonly PackageOriginRecord[]
}

interface PersistedOriginFacts {
  readonly packageId: string
  readonly version?: string
  readonly installRoot: string
  readonly originType: PackageOriginType
  readonly distributionChannel: string
  readonly trustClass: PluginTrustClass
  readonly installDigest: string
  readonly digestSource: PackageDigestSource
  readonly generation: number
}

function isPersistedRecord(value: unknown): value is PersistedOriginFacts {
  return isRecord(value)
    && typeof value.packageId === 'string'
    && (value.version === undefined || typeof value.version === 'string')
    && typeof value.installRoot === 'string'
    && (value.originType === 'official-release' || value.originType === 'local-build' || value.originType === 'third-party')
    && typeof value.distributionChannel === 'string'
    && (value.trustClass === 'trusted-release' || value.trustClass === 'untrusted-release'
      || value.trustClass === 'local' || value.trustClass === 'third-party' || value.trustClass === 'unknown')
    && typeof value.installDigest === 'string'
    && (value.digestSource === 'lockfile-integrity' || value.digestSource === 'package-manifest' || value.digestSource === 'unavailable')
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation >= 0
}

function readPersistedRecord(value: PersistedOriginFacts): PackageOriginRecord {
  return freezeRecord({
    packageId: value.packageId,
    version: value.version,
    installRoot: value.installRoot,
    originType: value.originType,
    distributionChannel: value.distributionChannel,
    trustClass: value.trustClass,
    installDigest: value.installDigest,
    digestSource: value.digestSource,
    generation: value.generation,
  })
}

function readState(path: string): PersistedPackageOrigins | undefined {
  if (!existsSync(path)) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) return undefined
  if (typeof parsed.generation !== 'number' || !Number.isSafeInteger(parsed.generation) || parsed.generation < 0) return undefined
  if (!Array.isArray(parsed.records) || !parsed.records.every(isPersistedRecord)) return undefined
  if (!Array.isArray(parsed.history) || !parsed.history.every(isPersistedRecord)) return undefined
  let policy: HostDistributionPolicy
  try { policy = validateDistributionPolicy(parsed.policy) } catch { return undefined }
  return {
    schemaVersion: 1, generation: parsed.generation, policy,
    records: Object.freeze(parsed.records.map(readPersistedRecord)),
    history: Object.freeze(parsed.history.map(readPersistedRecord)),
  }
}

function statePayload(state: PersistedPackageOrigins): string {
  return JSON.stringify(state, undefined, 2) + '\n'
}

function writeState(path: string, state: PersistedPackageOrigins): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temp, statePayload(state), { mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    try {
      rmSync(temp, { force: true })
    } catch (_cleanupFailed) {
      // A leftover temporary file holds no state; preserve the original failure.
    }
    throw error
  }
}

function recordsKey(records: readonly PackageOriginRecord[]): string {
  return JSON.stringify(records.map(({ generation: _generation, ...rest }) => rest))
}

function recordIdentity(record: PackageOriginRecord): string {
  return JSON.stringify({
    packageId: record.packageId, version: record.version, installRoot: record.installRoot,
    originType: record.originType, distributionChannel: record.distributionChannel,
    trustClass: record.trustClass, installDigest: record.installDigest, digestSource: record.digestSource,
  })
}

function diffRecords(
  previous: readonly PackageOriginRecord[], next: readonly PackageOriginRecord[],
): Pick<PackageOriginChange, 'added' | 'updated' | 'removed'> {
  const before = new Map(previous.map(record => [record.packageId, record]))
  const after = new Map(next.map(record => [record.packageId, record]))
  const added: string[] = []
  const updated: string[] = []
  const removed: string[] = []
  for (const [id, record] of after) {
    const prior = before.get(id)
    if (prior === undefined) added.push(id)
    else if (recordIdentity(prior) !== recordIdentity(record)) updated.push(id)
  }
  for (const id of before.keys()) if (!after.has(id)) removed.push(id)
  return { added, updated, removed }
}

/**
 * Host-owned package origin index and read-only review eligibility service.
 * The service rebuilds synchronously when the resolved package table is replaced, bumps a monotonic generation on every
 * origin change, persists the host state, and emits `package-origins/changed`. Plugins and business packages
 * only read frozen snapshots and records; there is no write entry.
 */
export class PackageOrigins extends Service {
  static inject = ['pluginPackages']

  private readonly profileDir: string | undefined
  private readonly installAnchor: string | undefined
  private readonly policy: HostDistributionPolicy
  private readonly stateFile: string | undefined
  private generation = 0
  private records: readonly PackageOriginRecord[] = Object.freeze([])
  private history: readonly PackageOriginRecord[] = Object.freeze([])
  private byId = new Map<string, PackageOriginRecord>()
  private tainted = false
  private view!: PackageOriginSnapshot

  constructor(ctx: Context, config: PackageOriginsConfig = {}) {
    super(ctx, 'packageOrigins')
    const profile = ctx.get('profileContext')
    const resolution = ctx.pluginPackages.resolution
    this.profileDir = config.profileDir ?? profile?.dir ?? resolution?.profileDir
    this.installAnchor = config.installAnchor ?? profile?.installAnchor
    this.policy = validateDistributionPolicy(config.policy ?? profile?.distributionPolicy ?? {
      distributionChannel: isSourceInstallation(this.installAnchor) ? 'local' : 'unknown',
      trustedReleaseChannels: [],
    })
    if (config.stateFile === false) {
      this.stateFile = undefined
    } else if (config.stateFile !== undefined) {
      this.stateFile = config.stateFile
    } else if (this.profileDir === undefined) {
      this.stateFile = undefined
    } else {
      this.stateFile = join(this.profileDir, PACKAGE_ORIGINS_FILENAME)
    }
    this.buildInitial(resolution)
    ctx.on('plugin-packages/replaced', () => { this.rebuild() })
    ctx.on('app-boot/config-reload', () => { this.rebuild() })
  }

  /** Current monotonic generation of the package origin index. */
  get currentGeneration(): number {
    return this.generation
  }

  /**
   * Read the current origin snapshot from the loaded index without scanning package directories.
   * @returns The frozen current snapshot.
   */
  snapshot(): PackageOriginSnapshot {
    return this.view
  }

  /**
   * Look up one package's record in the current generation.
   * @param packageId - Installed package name.
   * @returns The current frozen record, or undefined when the host has no record.
   */
  recordOf(packageId: string): PackageOriginRecord | undefined {
    return this.byId.get(packageId)
  }

  /**
   * List earlier generations' records for one package, oldest first.
   * @param packageId - Installed package name.
   * @returns Frozen historical records retained by the host.
   */
  historyOf(packageId: string): readonly PackageOriginRecord[] {
    return Object.freeze(this.history.filter(record => record.packageId === packageId))
  }

  /**
   * Whether a generation supplied by a caller is still the current host generation.
   * @param generation - Generation recorded when a caller cached eligibility or a digest.
   * @returns True only while the host still publishes that generation.
   */
  isCurrent(generation: number): boolean {
    return generation === this.generation
  }

  /**
   * Evaluate `release-reviewed` eligibility from current host facts. Callers must not cache the result across
   * generation changes; compare `record.generation` with {@link currentGeneration} or call this again before granting.
   * @param packageId - Installed package name.
   * @returns The current eligibility and its reason.
   */
  reviewEligibility(packageId: string): PackageReviewEligibility {
    const record = this.byId.get(packageId)
    if (record === undefined) return Object.freeze({ eligible: false, reason: 'no-record' })
    if (this.policy.trustedReleaseChannels.length === 0) {
      return Object.freeze({ eligible: false, reason: 'no-policy', record })
    }
    if (!this.policy.trustedReleaseChannels.includes(record.distributionChannel)) {
      return Object.freeze({ eligible: false, reason: 'untrusted-channel', record })
    }
    if (record.trustClass !== 'trusted-release') {
      return Object.freeze({ eligible: false, reason: 'untrusted-record', record })
    }
    if (this.tainted) return Object.freeze({ eligible: false, reason: 'tainted', record })
    // Release evidence verification is owned by the protected-release integration.
    // Until that verifier supplies host-authenticated facts, every package stays fail-closed.
    return Object.freeze({ eligible: false, reason: 'no-release-evidence', record })
  }

  private buildInitial(resolution: RuntimeResolution | undefined): void {
    const prior = this.stateFile === undefined ? undefined : readState(this.stateFile)
    if (resolution === undefined) {
      this.generation = prior?.generation ?? 0
      this.history = Object.freeze(prior?.history ?? [])
      this.publish(this.records, false)
      return
    }
    const candidate = readPackageOrigins({
      resolution, profileDir: this.profileDir, installAnchor: this.installAnchor, policy: this.policy,
      generation: prior?.generation ?? 0,
    })
    if (prior !== undefined && recordsKey(prior.records) === recordsKey(candidate)
      && JSON.stringify(prior.policy) === JSON.stringify(this.policy)) {
      this.generation = prior.generation
      this.history = Object.freeze(prior.history)
      this.publish(prior.records, false)
      return
    }
    this.generation = (prior?.generation ?? 0) + 1
    this.history = Object.freeze(this.appendHistory(prior?.history ?? [], prior?.records ?? []))
    const records = readPackageOrigins({
      resolution, profileDir: this.profileDir, installAnchor: this.installAnchor, policy: this.policy,
      generation: this.generation,
    })
    this.publish(records, true)
  }

  private rebuild(): void {
    const resolution = this.ctx.pluginPackages.resolution
    if (resolution === undefined) return
    const candidate = readPackageOrigins({
      resolution, profileDir: this.profileDir, installAnchor: this.installAnchor, policy: this.policy,
      generation: this.generation,
    })
    if (recordsKey(candidate) === recordsKey(this.records)) return
    const previousGeneration = this.generation
    const previous = this.records
    this.generation += 1
    this.history = Object.freeze(this.appendHistory(this.history, previous))
    const records = readPackageOrigins({
      resolution, profileDir: this.profileDir, installAnchor: this.installAnchor, policy: this.policy,
      generation: this.generation,
    })
    this.publish(records, true)
    this.ctx.emit('package-origins/changed', Object.freeze({
      previousGeneration, generation: this.generation, ...diffRecords(previous, records),
    }))
  }

  private appendHistory(history: readonly PackageOriginRecord[], replaced: readonly PackageOriginRecord[]): readonly PackageOriginRecord[] {
    const byId = new Map<string, PackageOriginRecord[]>()
    for (const record of [...history, ...replaced]) {
      const rows = byId.get(record.packageId) ?? []
      rows.push(record)
      if (rows.length > MAX_HISTORY_PER_PACKAGE) rows.shift()
      byId.set(record.packageId, rows)
    }
    return Object.freeze([...byId.values()].flat())
  }

  private publish(records: readonly PackageOriginRecord[], persist: boolean): void {
    this.records = records
    this.byId = new Map(records.map(record => [record.packageId, record]))
    this.tainted = records.some(record => record.trustClass !== 'trusted-release')
    const reviewPolicyReady = !this.tainted && this.policy.trustedReleaseChannels.length > 0 && records.length > 0
    const evidenceCoveredPackages = Object.freeze<string[]>([])
    const missingReleaseEvidencePackages = Object.freeze(records.map(record => record.packageId).sort())
    this.view = Object.freeze({
      generation: this.generation, policy: this.policy, tainted: this.tainted,
      reviewPolicyReady, evidenceCoveredPackages, missingReleaseEvidencePackages, records,
    })
    if (!persist || this.stateFile === undefined) return
    try {
      writeState(this.stateFile, {
        schemaVersion: 1, generation: this.generation, policy: this.policy,
        records: this.records, history: this.history,
      })
    } catch (error) {
      this.ctx.logger.warn('package-origins: could not persist %s: %s', this.stateFile, error instanceof Error ? error.message : String(error))
    }
  }
}
