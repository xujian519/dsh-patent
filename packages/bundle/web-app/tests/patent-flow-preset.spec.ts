/**
 * The `patent-flow` preset ships the patent procedure agent declared in
 * `presets/patent-flow.patch.yml` and seven procedure skills. This spec pins the
 * composition a later edit could silently break: the declaration identity, the
 * skills root, the three procedure tools, the web retrieval switch, and the
 * manifest entries that publish the preset.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
/** The bundle's shipped `patent-flow` preset declaration. */
const PRESET = join(REPO_ROOT, 'packages/bundle/web-app/presets/patent-flow.patch.yml')
/** The directory holding the skills the `patent-flow` preset ships. */
const SKILLS = join(REPO_ROOT, 'packages/bundle/web-app/skills/patent-flow')
/** The bundle manifest that must publish the preset and its docs. */
const MANIFEST = join(REPO_ROOT, 'packages/bundle/web-app/package.json')

/** One preset row, nested groups included. */
interface PresetRow {
  id?: unknown
  name?: unknown
  config?: unknown
}

/** The rows of one agent-preset declaration. */
interface PresetDeclaration extends PresetRow {
  config?: {
    id?: unknown
    name?: unknown
    order?: unknown
    plugins?: unknown
  }
}

/** Flatten a preset's entry list, keeping nested group rows. */
function flattenRows(entries: readonly unknown[]): PresetRow[] {
  const rows: PresetRow[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    const row = entry as PresetRow
    rows.push(row)
    if (Array.isArray(row.config)) rows.push(...flattenRows(row.config))
  }
  return rows
}

/** The `patent-flow` preset declaration entry. */
function declaration(): PresetDeclaration | undefined {
  const entries: unknown = parseEntryYaml(readFileSync(PRESET, 'utf8'))
  if (!Array.isArray(entries)) throw new TypeError('the patent-flow patch must contain a Cordis entry list')
  const inserted = entries.flatMap(entry => (
    typeof entry === 'object' && entry !== null && Array.isArray((entry as { insert?: unknown }).insert)
      ? (entry as { insert: unknown[] }).insert
      : []
  ))
  return inserted.find((entry): entry is PresetDeclaration => {
    const row = entry as PresetDeclaration
    return row.name === '@deepseek-ai/dsh-agent-preset' && row.config?.id === 'patent-flow'
  })
}

/** The declaration's rows, nested groups flattened. */
function rows(): PresetRow[] {
  const plugins = declaration()?.config?.plugins
  if (!Array.isArray(plugins)) throw new TypeError('the patent-flow preset must declare a plugin list')
  return flattenRows(plugins)
}

/** Every `SKILL.md` under the preset's skills directory. */
function skillFiles(): string[] {
  const found: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && entry.name === 'SKILL.md') found.push(path)
    }
  }
  walk(SKILLS)
  return found.sort()
}

/** Parse one skill's YAML frontmatter. */
function frontmatter(file: string): Record<string, unknown> {
  const source = readFileSync(file, 'utf8')
  const end = source.indexOf('\n---\n', 4)
  if (!source.startsWith('---\n') || end === -1) throw new TypeError(`${file}: missing frontmatter`)
  const parsed: unknown = yaml.load(source.slice(4, end))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError(`${file}: frontmatter is not an object`)
  }
  return parsed as Record<string, unknown>
}

describe('patent-flow preset composition', () => {
  it('declares the patent process agent preset after the existing modes', () => {
    const config = declaration()?.config
    expect(config?.name).toBe('专利流程')
    expect(config?.order).toBe(8)
  })

  it('mounts the skills directory that ships beside the preset', () => {
    const skillRow = rows().find(row => row.id === 'skill-filesystem')
    const config = skillRow?.config as { customSkillDirs?: unknown } | undefined
    expect(JSON.stringify(config?.customSkillDirs)).toContain('skills/patent-flow')
  })

  it('mounts the three procedure plugins that own dates, fees, and citations', () => {
    const mounted = new Map(rows().map(row => [row.id, row.name]))
    expect(mounted.get('patent-deadline')).toBe('@deepseek-ai/dsh-patent-deadline')
    expect(mounted.get('patent-fees')).toBe('@deepseek-ai/dsh-patent-fees')
    expect(mounted.get('patent-law')).toBe('@deepseek-ai/dsh-patent-law')
  })

  it('enables both web search and fetch for official-page checks', () => {
    const web = rows().find(row => row.id === 'tool-web')
    expect(web?.config).toEqual(expect.objectContaining({ search: true, fetch: true }))
  })
})

describe('patent-flow skill catalog', () => {
  const files = skillFiles()

  it('ships the seven procedure skills', () => {
    expect(files).toHaveLength(7)
    expect(files.map(file => basename(dirname(file))).sort()).toEqual([
      'patent-flow-contested',
      'patent-flow-docket',
      'patent-flow-filing',
      'patent-flow-grant-annuity',
      'patent-flow-intake',
      'patent-flow-pct-foreign',
      'patent-flow-prosecution',
    ])
  })

  it('names every skill consistently with its directory', () => {
    for (const file of files) {
      const meta = frontmatter(file)
      expect(meta.name, file).toBe(basename(dirname(file)))
      expect(String(meta.name), file).toMatch(/^patent-flow-[a-z-]+$/u)
      expect(typeof meta.description, file).toBe('string')
      expect(String(meta.description).length, file).toBeGreaterThan(20)
    }
  })
})

describe('bundle manifest', () => {
  it('publishes the preset, its docs, and the skills directory', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as {
      files?: string[]
      dsh?: { bundle?: { patch?: string[] } }
    }
    expect(manifest.files).toContain('presets/patent-flow.patch.yml')
    expect(manifest.files).toContain('presets/patent-flow.md')
    expect(manifest.files).toContain('presets/patent-flow.zh.md')
    expect(manifest.files).toContain('skills')
    expect(manifest.dsh?.bundle?.patch).toContain('./presets/patent-flow.patch.yml')
  })
})
