import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { listIndexYamlFiles, resolveIndexAssetDir } from '@deepseek-ai/dsh-index-asset'

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveIndexAssetDir', () => {
  it('resolves an explicit non-blank override and falls back to the packaged URL', () => {
    const packaged = pathToFileURL('/packaged/law/')
    expect(resolveIndexAssetDir('relative-index', packaged)).toBe(resolve('relative-index'))
    expect(resolveIndexAssetDir('   ', packaged)).toBe('/packaged/law/')
    expect(resolveIndexAssetDir(undefined, packaged)).toBe('/packaged/law/')
  })
})

describe('listIndexYamlFiles', () => {
  it('returns only YAML files sorted by name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-index-asset-'))
    created.push(dir)
    writeFileSync(join(dir, 'b.yaml'), '')
    writeFileSync(join(dir, 'a.yaml'), '')
    writeFileSync(join(dir, 'notes.txt'), '')
    expect(listIndexYamlFiles(dir)).toEqual([join(dir, 'a.yaml'), join(dir, 'b.yaml')])
  })
})
