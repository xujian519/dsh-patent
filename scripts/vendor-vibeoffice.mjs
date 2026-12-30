/**
 * Vendor the pinned VibeOffice Quire static page into apps/web/public/vibeoffice.
 *
 *   node scripts/vendor-vibeoffice.mjs --source <VibeOffice-repo>   copy, patch, write manifest
 *   node scripts/vendor-vibeoffice.mjs --check                     verify files against the manifest
 *
 * The vendored tree keeps its upstream files unchanged except `quire/index.html`, which drops the
 * upstream network endpoints from its Content-Security-Policy and loads the repository-owned
 * `quire/dsh-preview.js` read-only bridge. `quire/dsh-preview.js` itself is preserved across runs.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(root, 'apps/web/public/vibeoffice')
const manifestPath = join(target, 'vendor-manifest.json')

/** Upstream repository and the exact commit the vendored files come from. */
const UPSTREAM = 'https://github.com/tcchen2026/VibeOffice'
const COMMIT = '1b035e690c6ce64f56bdf487bde798eda06e271d'

/** Upstream paths copied into the target and the repository-owned files the copy preserves. */
const COPIED = ['public/quire', 'public/common', 'public/fonts', 'public/icons', 'public/manifest.webmanifest', 'public/oss-licenses.html', 'public/oss-licenses.js', 'LICENSE']
const PRESERVED = ['quire/dsh-preview.js']

const CSP_UPSTREAM = "connect-src 'self' data: blob: https://vibeoffice.work ipc: https://ipc.localhost;"
const CSP_VENDORED = "connect-src 'self' data: blob:;"
const BRIDGE_TAG = '<script src="./dsh-preview.js"></script>'
const SW_UPSTREAM = "if (VO.host.kind === 'web' && 'serviceWorker' in navigator) {"
const SW_VENDORED = "if (false && VO.host.kind === 'web' && 'serviceWorker' in navigator) { /* disabled in the DSH read-only preview: it must not register or unregister service workers for the host origin */"

const PATCHES = [
  `quire/index.html: ${CSP_UPSTREAM} -> ${CSP_VENDORED}`,
  `quire/index.html: insert ${BRIDGE_TAG} before </body>`,
  'common/suite.js: disable the service-worker registration/unregistration block',
]

function fail(message) {
  console.error(`vendor-vibeoffice: ${message}`)
  process.exit(1)
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function filesUnder(directory) {
  const result = []
  for (const entry of readdirSync(directory).sort()) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) result.push(...filesUnder(path))
    else result.push(path)
  }
  return result
}

function targetFiles() {
  return filesUnder(target)
    .map(path => relative(target, path).split(sep).join('/'))
    .filter(path => path !== 'vendor-manifest.json')
    .sort()
}

function patchIndexHtml(text) {
  if (text.includes(CSP_VENDORED) && text.includes(BRIDGE_TAG)) return text
  if (!text.includes(CSP_UPSTREAM)) fail('quire/index.html does not contain the upstream CSP connect-src clause')
  let patched = text.replace(CSP_UPSTREAM, CSP_VENDORED)
  const closing = patched.lastIndexOf('</body>')
  if (closing < 0) fail('quire/index.html has no closing body tag')
  patched = `${patched.slice(0, closing)}${BRIDGE_TAG}\n${patched.slice(closing)}`
  return patched
}

function patchSuiteScript(text) {
  if (text.includes(SW_VENDORED)) return text
  if (!text.includes(SW_UPSTREAM)) fail('common/suite.js does not contain the upstream service-worker guard')
  return text.replace(SW_UPSTREAM, SW_VENDORED)
}

function vendorReadme() {
  return `# Vendored VibeOffice Quire read-only preview assets

- Upstream: ${UPSTREAM}
- Commit: ${COMMIT}
- License: Apache-2.0 (see LICENSE, oss-licenses.html, and the component license files)
- Copied paths: ${COPIED.join(', ')}
- Local patches:
${PATCHES.map(patch => `  - ${patch}`).join('\n')}
- Repository-owned bridge: \`quire/dsh-preview.js\` is preserved across vendor runs.

Re-sync from a VibeOffice checkout and verify the manifest:

\`\`\`sh
node scripts/vendor-vibeoffice.mjs --source /path/to/VibeOffice
node scripts/vendor-vibeoffice.mjs --check
\`\`\`
`
}

function manifestFor() {
  const files = {}
  for (const path of targetFiles()) files[path] = sha256(join(target, path))
  return {
    upstream: UPSTREAM,
    commit: COMMIT,
    license: 'Apache-2.0',
    copiedPaths: COPIED,
    patches: PATCHES,
    files,
  }
}

function check() {
  if (!existsSync(manifestPath)) fail('vendor-manifest.json is missing; run with --source <VibeOffice-repo> first')
  const recorded = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (recorded.upstream !== UPSTREAM || recorded.commit !== COMMIT) fail('vendor-manifest.json names a different upstream commit')
  const actual = manifestFor()
  const recordedPaths = Object.keys(recorded.files ?? {}).sort()
  const actualPaths = Object.keys(actual.files).sort()
  const missing = recordedPaths.filter(path => !(path in actual.files))
  const extra = actualPaths.filter(path => !(path in recorded.files))
  const changed = recordedPaths.filter(path => path in actual.files && recorded.files[path] !== actual.files[path])
  if (missing.length || extra.length || changed.length) {
    fail(`vendored files differ from vendor-manifest.json: missing=${missing.join(',') || '-'} extra=${extra.join(',') || '-'} changed=${changed.join(',') || '-'}`)
  }
  const index = readFileSync(join(target, 'quire/index.html'), 'utf8')
  if (index.includes('vibeoffice.work') || index.includes('ipc: https://ipc.localhost')) {
    fail('quire/index.html still names an upstream network endpoint')
  }
  if (!index.includes(BRIDGE_TAG)) fail('quire/index.html does not load dsh-preview.js')
  const suite = readFileSync(join(target, 'common/suite.js'), 'utf8')
  if (!suite.includes(SW_VENDORED)) fail('common/suite.js still registers or unregisters service workers')
  if (readFileSync(manifestPath, 'utf8') !== `${JSON.stringify(manifestFor(), null, 2)}\n`) fail('vendor-manifest.json is not normalized')
  console.log(`vendor-vibeoffice: ${actualPaths.length} files match manifest at ${COMMIT.slice(0, 12)}`)
}

function copyFrom(source) {
  const repository = resolve(source)
  if (!existsSync(join(repository, 'public/quire/index.html'))) fail(`--source is not a VibeOffice repository: ${repository}`)
  const preserved = new Map()
  for (const path of PRESERVED) {
    const file = join(target, path)
    if (existsSync(file)) preserved.set(path, readFileSync(file))
  }
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const path of COPIED) {
    const from = join(repository, path)
    const to = join(target, path.replace(/^public\//u, ''))
    if (!existsSync(from)) fail(`upstream path is missing: ${path}`)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to, { recursive: true })
  }
  for (const [path, bytes] of preserved) writeFileSync(join(target, path), bytes)
  const index = join(target, 'quire/index.html')
  writeFileSync(index, patchIndexHtml(readFileSync(index, 'utf8')))
  const suite = join(target, 'common/suite.js')
  writeFileSync(suite, patchSuiteScript(readFileSync(suite, 'utf8')))
  writeFileSync(join(target, 'VENDOR.md'), vendorReadme())
  writeFileSync(manifestPath, `${JSON.stringify(manifestFor(), null, 2)}\n`)
  console.log(`vendor-vibeoffice: vendored ${targetFiles().length} files from ${repository}`)
}

const args = process.argv.slice(2)
if (args.includes('--check')) check()
else {
  const at = args.indexOf('--source')
  if (at < 0 || args[at + 1] === undefined) fail('usage: node scripts/vendor-vibeoffice.mjs --source <VibeOffice-repo> | --check')
  copyFrom(args[at + 1])
}
