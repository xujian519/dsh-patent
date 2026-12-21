import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MacOsIcloudFileSystem } from '../src/macos-icloud.ts'
import { createMacOsFoundationCoordinator } from '../src/macos-foundation.ts'

const roots: string[] = []
const matter = 'matter_11111111111111111111111111111111'

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  roots.push(path)
  return path
}

describe.skipIf(process.platform !== 'darwin')('native macOS Foundation adapter', () => {
  it('coordinates reads, directory inspection, and immutable publication on APFS', async () => {
    const root = await temporary('dsh-native-macos-files-')
    const staging = await temporary('dsh-native-macos-staging-')
    const nested = join(root, 'nested')
    const file = join(root, 'sample.txt')
    await mkdir(nested)
    await writeFile(file, 'synthetic')
    const files = new MacOsIcloudFileSystem(root)

    expect(new TextDecoder().decode(await files.readFile(file))).toBe('synthetic')
    expect(await files.inspectPath(nested)).toBe('directory')
    expect(await files.inspectPath(file)).toBe('file')
    expect(await files.inspectPath(join(root, 'missing'))).toBe('missing')
    expect((await files.readDirectory(root)).map(entry => entry.name).sort()).toEqual(['nested', 'sample.txt'])
    expect(await files.inspectTransfer(file)).toMatchObject({
      state: 'local-only',
      remoteAvailability: 'unconfirmed',
    })
    expect((await files.requestDownload(file)).outcome).toBe('local-only')
    const native = await createMacOsFoundationCoordinator()
    const versions = native.listConflictVersions(file)
    expect(versions === null || Array.isArray(versions)).toBe(true)

    const object = join(root, '_patent-case', 'packages', matter, 'objects', 'sample')
    expect(await files.publishImmutableFile(object, 'immutable', staging)).toBe(true)
    expect(await files.publishImmutableFile(object, 'immutable', staging)).toBe(false)
    expect(await readFile(object, 'utf8')).toBe('immutable')
  }, 15_000)
})
