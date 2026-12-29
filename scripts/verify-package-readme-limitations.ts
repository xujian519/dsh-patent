/**
 * Doc-sync gate for the canonical package-README limitations section. It scans
 * package manifests, rejects missing or variant sections, requires one
 * top-level bullet, rejects a bullet that still claims the package has no
 * client surface while a client package depends on it, and audits packages in
 * {@link NO_LIMITATIONS} as having no section.
 * The archived [limitations gate record](../.agents/notes/archived/process/2026-07-10-readme-known-limitations-gate.md)
 * documents the original decision.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { isRecord } from '@deepseek-ai/dsh-value'
import { markdownHeadingLines, markdownProseLines, parseMarkdown, type MarkdownProseLine } from './markdown.ts'
import { hasClientDeclaration } from './package-dependency-policy.ts'

const root = resolve(import.meta.dirname, '..')

/** The one canonical section heading, required verbatim as an h2. */
const CANONICAL = '## Known Limitations and Deferred Work'

/** Packages audited as having no limitations section, keyed by repo-relative directory. */
const NO_LIMITATIONS: Readonly<Record<string, string>> = {
  'packages/util/brand': 'Stateless nominal-string and canonical-key helpers have no deferred work.',
  'packages/util/error': 'A single base class with no behavior beyond its constructor has no deferred work.',
}

/** Manifest sections whose entries make one package a consumer of another. */
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/** A limitations bullet asserting that no client surface consumes the package. */
const CLIENT_SURFACE_ABSENCE = /\bno client (?:surface|package|UI|view)\b|尚无客户端|无客户端界面|没有客户端界面/iu

/** A heading that reads as a limitations section — canonical or drifted. */
function isLimitationsLike(headingText: string): boolean {
  return (
    /\blimitations?\b/i.test(headingText)
    || /deferred work/i.test(headingText)
    || /what is not here/i.test(headingText)
    || /^deferred\b/i.test(headingText)
    || /^non-goals?\b/i.test(headingText)
  )
}

/**
 * Report limitations bullets that claim the package has no client surface while a client package depends on it.
 * @param readme - Repository-relative README path.
 * @param section - Prose lines of the limitations section.
 * @param consumers - Client package directories that declare a dependency on the package.
 * @returns One diagnostic per bullet whose absence claim the shipped packages contradict.
 */
export function staleClientSurfaceErrors(
  readme: string,
  section: readonly MarkdownProseLine[],
  consumers: readonly string[],
): string[] {
  if (consumers.length === 0) return []
  return section
    .filter(line => line.raw.startsWith('- ') && CLIENT_SURFACE_ABSENCE.test(line.raw))
    .map(line => `${readme}:${line.index}: this bullet states that no client surface consumes the package, but ${consumers.length === 1 ? 'a client package declares' : 'client packages declare'} a dependency on it: ${consumers.join(', ')} — describe the shipped client surface and how a deployment enables it`)
}

/** Package name, client declaration, and declared dependency names of one manifest. */
interface ManifestFacts {
  readonly name: string
  readonly isClient: boolean
  readonly dependencies: readonly string[]
}

/**
 * Read the manifest facts this gate needs.
 * @param manifestPath - Repository-relative manifest path.
 * @returns The facts, or undefined when the manifest carries no package name.
 */
function readManifestFacts(manifestPath: string): ManifestFacts | undefined {
  const parsed: unknown = JSON.parse(readFileSync(resolve(root, manifestPath), 'utf8'))
  if (!isRecord(parsed) || typeof parsed['name'] !== 'string') return undefined
  return {
    name: parsed['name'],
    isClient: hasClientDeclaration(parsed['dsh']),
    dependencies: DEPENDENCY_SECTIONS.flatMap((section) => {
      const declared = parsed[section]
      return isRecord(declared) ? Object.keys(declared) : []
    }),
  }
}

/**
 * Index the client packages that depend on each package name.
 * @param factsByPath - Manifest facts keyed by repository-relative manifest path.
 * @returns Client package directories keyed by the package name they depend on.
 */
function clientConsumersByName(factsByPath: ReadonlyMap<string, ManifestFacts | undefined>): Map<string, string[]> {
  const consumers = new Map<string, string[]>()
  for (const [manifestPath, facts] of factsByPath) {
    if (facts === undefined || !facts.isClient) continue
    const dir = manifestPath.slice(0, -'/package.json'.length)
    for (const dependency of facts.dependencies) {
      consumers.set(dependency, [...(consumers.get(dependency) ?? []), dir])
    }
  }
  return consumers
}

if (import.meta.main) {
  const packageJsons = globSync('packages/*/*/package.json', { cwd: root }).map(path => path.split(sep).join('/')).sort()
  const scannedPackages = new Set(packageJsons.map(path => path.slice(0, -'/package.json'.length)))
  const factsByPath = new Map(packageJsons.map(path => [path, readManifestFacts(path)] as const))
  const consumersByName = clientConsumersByName(factsByPath)
  const failures: string[] = []

  for (const [entry, reason] of Object.entries(NO_LIMITATIONS)) {
    if (!scannedPackages.has(entry)) {
      failures.push(`whitelist entry ${entry} does not name a scanned package — renamed or removed? update NO_LIMITATIONS in scripts/verify-package-readme-limitations.ts in the same change`)
    }
    if (reason.trim().length === 0) {
      failures.push(`whitelist entry ${entry} has no justification — state why a limitations section would be empty boilerplate`)
    }
  }

  for (const pkg of scannedPackages) {
    const readme = `${pkg}/README.md`
    if (!existsSync(resolve(root, readme))) {
      failures.push(`${readme}: package manifest has no sibling README with the \`${CANONICAL}\` section`)
      continue
    }
    const source = readFileSync(resolve(root, readme), 'utf8')
    const tree = parseMarkdown(source)
    const lines = markdownProseLines(source, tree)
    const headings = markdownHeadingLines(source, tree)
    const limitations = headings.filter(heading => isLimitationsLike(heading.text))

    if (Object.hasOwn(NO_LIMITATIONS, pkg)) {
      for (const heading of limitations) {
        failures.push(`${readme}:${heading.index}: whitelisted as having no known limitations, but carries ${JSON.stringify(heading.raw)} — drop the section or remove the package from NO_LIMITATIONS`)
      }
      continue
    }

    const heading = limitations.at(0)
    if (heading === undefined) {
      failures.push(`${readme}: missing the \`${CANONICAL}\` section (a package with genuinely nothing to declare joins NO_LIMITATIONS in scripts/verify-package-readme-limitations.ts instead)`)
      continue
    }
    if (limitations.length > 1) {
      failures.push(`${readme}: ${limitations.length} limitations-like headings (lines ${limitations.map(line => line.index).join(', ')}) — keep exactly one \`${CANONICAL}\` section`)
      continue
    }
    if (heading.depth !== 2 || heading.raw.trimEnd() !== CANONICAL) {
      failures.push(`${readme}:${heading.index}: non-canonical heading ${JSON.stringify(heading.raw)} — use \`${CANONICAL}\``)
      continue
    }
    const headingAt = lines.findIndex(line => line.index === heading.index)
    const body = lines.slice(headingAt + 1)
    const headingLines = new Set(headings.map(entry => entry.index))
    const end = body.findIndex(line => headingLines.has(line.index))
    const section = end === -1 ? body : body.slice(0, end)
    const facts = factsByPath.get(`${pkg}/package.json`)
    failures.push(...staleClientSurfaceErrors(readme, section, facts === undefined ? [] : (consumersByName.get(facts.name) ?? [])))
    if (!section.some(line => /^- /.test(line.raw))) {
      failures.push(`${readme}:${heading.index}: the \`${CANONICAL}\` section has no top-level \`- \` bullet — state the limitations, or whitelist the package if there are genuinely none`)
    }
  }

  if (failures.length > 0) {
    console.error('verify-package-readme-limitations: violations found:')
    for (const failure of failures) console.error(`  ${failure}`)
    process.exitCode = 1
  } else {
    console.log(`verify-package-readme-limitations: ${scannedPackages.size} package READMEs checked (${Object.keys(NO_LIMITATIONS).length} whitelisted), all conform.`)
  }
}
