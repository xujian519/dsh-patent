import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installRootForExecutable, pathSizeBytes } from './host.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bench-host-'))
  dirs.push(dir)
  return dir
}

function onPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  try {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    return run()
  } finally {
    if (original !== undefined) Object.defineProperty(process, 'platform', original)
  }
}

describe('benchmark host helpers', () => {
  it('measures files, directories, symlinks and missing paths without following links', () => {
    const dir = tempDir()
    const file = join(dir, 'file.txt')
    const nested = join(dir, 'nested')
    mkdirSync(nested)
    writeFileSync(file, 'abcd')
    writeFileSync(join(nested, 'child.txt'), 'xy')
    const link = join(dir, 'link.txt')
    symlinkSync(file, link)

    expect(onPlatform('win32', () => pathSizeBytes(file))).toBe(4)
    expect(onPlatform('win32', () => pathSizeBytes(dir))).toBe(6)
    expect(onPlatform('win32', () => pathSizeBytes(link))).toBeNull()
    expect(onPlatform('win32', () => pathSizeBytes(join(dir, 'missing')))).toBeNull()
  })

  it('derives install roots for Package Manager and app bundle layouts', () => {
    expect(installRootForExecutable('/opt/graphviz/bin/dot')).toBe('/opt/graphviz')
    expect(installRootForExecutable('/opt/graphviz/12.1.0/bin/dot')).toBe('/opt/graphviz/12.1.0')
    expect(installRootForExecutable('/opt/inkscape/bin/inkscape')).toBe('/opt/inkscape')
    expect(installRootForExecutable('/usr/bin/tool')).toBeUndefined()
    expect(installRootForExecutable('/opt/graphviz/share/dot')).toBeUndefined()
    expect(installRootForExecutable('/Applications/Graphviz.app/Contents/MacOS/dot'))
      .toBe('/Applications/Graphviz.app')
    expect(installRootForExecutable('C:\\Tools\\Graphviz\\bin\\dot.exe'))
      .toBe(['C:', 'Tools', 'Graphviz'].join(sep))
  })
})
