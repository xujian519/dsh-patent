/** Child-process probe: boot a real Web or Desktop composition, query package origins, optionally install a fixture. */

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { runProfile } from '../../src/profile-boot.ts'

interface ProbeConfig {
  readonly mode: 'web' | 'desktop'
  readonly home: string
  readonly profileDir: string
  readonly installAnchor: string
  readonly resolutionAnchor?: string
  readonly patchFiles?: readonly string[]
  readonly out: string
  readonly eligibility: readonly string[]
  readonly mutate?: 'third-party' | 'local'
  readonly thirdParty?: { readonly name: string; readonly version: string }
  readonly local?: { readonly name: string; readonly dir: string }
}

function updateProfileBundles(profileDir: string, name: string, spec: string): void {
  const path = join(profileDir, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    dependencies?: Record<string, string>
    dsh?: { profile?: { bundles?: string[] } }
  }
  manifest.dependencies = { ...manifest.dependencies, [name]: spec }
  const bundles = manifest.dsh?.profile?.bundles ?? []
  manifest.dsh = { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: [...bundles, name] } }
  writeFileSync(path, JSON.stringify(manifest, undefined, 2) + '\n')
}

function view(ctx: { packageOrigins: import('@deepseek-ai/dsh-app-boot').PackageOrigins }, names: readonly string[]) {
  const snapshot = ctx.packageOrigins.snapshot()
  return {
    snapshot,
    eligibility: Object.fromEntries(names.map(name => [name, ctx.packageOrigins.reviewEligibility(name)])),
    history: Object.fromEntries(names.map(name => [name, ctx.packageOrigins.historyOf(name)])),
  }
}

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as ProbeConfig
const profile = loadProfileDirectory('dsh', config.profileDir, config.installAnchor)
const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
) }])
const app = await runProfile({
  environment,
  profile: config.mode,
  resolvedProfile: { profile, installAnchor: config.installAnchor,
    ...config.resolutionAnchor === undefined ? {} : { resolutionAnchor: config.resolutionAnchor } },
  patchFiles: config.patchFiles ?? [],
  args: ['--port', '0', '--no-open'],
})
const changes: unknown[] = []
app.ctx.on('package-origins/changed', (change) => { changes.push(change) })
const before = view(app.ctx, config.eligibility)
let after: ReturnType<typeof view> | undefined
if (config.mutate === 'third-party' && config.thirdParty !== undefined) {
  const { name, version } = config.thirdParty
  const dir = join(config.profileDir, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
  updateProfileBundles(config.profileDir, name, version)
  await app.ctx.pluginPackages.refresh()
  after = view(app.ctx, [...config.eligibility, name])
} else if (config.mutate === 'local' && config.local !== undefined) {
  const { name, dir } = config.local
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
  mkdirSync(join(config.profileDir, 'node_modules'), { recursive: true })
  symlinkSync(dir, join(config.profileDir, 'node_modules', name), 'dir')
  updateProfileBundles(config.profileDir, name, `link:${dir}`)
  await app.ctx.pluginPackages.refresh()
  after = view(app.ctx, [...config.eligibility, name])
}
mkdirSync(dirname(config.out), { recursive: true })
writeFileSync(config.out, JSON.stringify({ before, after, changes }, undefined, 2) + '\n')
await app.shutdown.shutdown(0)
