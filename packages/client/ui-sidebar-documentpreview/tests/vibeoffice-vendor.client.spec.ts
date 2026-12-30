/** The vendored VibeOffice Quire page matches its manifest, remains offline, and keeps the read-only bridge hooks. */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const vendorRoot = fileURLToPath(new URL('../../../../apps/web/public/vibeoffice/', import.meta.url))
const manifestPath = join(vendorRoot, 'vendor-manifest.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  upstream: string
  commit: string
  license: string
  files: Record<string, string>
}

function diskFiles(directory: string): string[] {
  const result: string[] = []
  for (const entry of readdirSync(directory).sort()) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) result.push(...diskFiles(path))
    else result.push(relative(vendorRoot, path).split(sep).join('/'))
  }
  return result
}

describe('VibeOffice vendor tree', () => {
  it('pins the upstream commit and keeps every vendored file byte-identical to its manifest hash', () => {
    expect(manifest.upstream).toBe('https://github.com/tcchen2026/VibeOffice')
    expect(manifest.commit).toBe('1b035e690c6ce64f56bdf487bde798eda06e271d')
    expect(manifest.license).toBe('Apache-2.0')
    const files = diskFiles(vendorRoot).filter(path => path !== 'vendor-manifest.json').sort()
    expect(files).toEqual(Object.keys(manifest.files).sort())
    for (const path of files) {
      const digest = createHash('sha256').update(readFileSync(join(vendorRoot, path))).digest('hex')
      expect(digest, path).toBe(manifest.files[path])
    }
  })

  it('keeps the Quire page offline and loads the read-only bridge', () => {
    const index = readFileSync(join(vendorRoot, 'quire/index.html'), 'utf8')
    expect(index).not.toContain('vibeoffice.work')
    expect(index).not.toContain('ipc: https://ipc.localhost')
    expect(index).toContain("connect-src 'self' data: blob:;")
    expect(index).toContain('<script src="./dsh-preview.js"></script>')
    const bridge = readFileSync(join(vendorRoot, 'quire/dsh-preview.js'), 'utf8')
    expect(bridge).toContain('L.ed.readOnly = true')
    expect(bridge).toContain("root.contentEditable = 'false'")
    expect(bridge).toContain('L.docx.read(buffer)')
    expect(bridge).toContain("L.app.loadDoc(result.doc, 'document', { saved: true })")
    expect(bridge).toContain("'beforeinput'")
    expect(bridge).toContain("'dsh-vibeoffice'")
    expect(bridge).toContain("codedError('engine-not-ready')")
    expect(bridge).toContain("codedError('unreadable')")
    expect(bridge).toContain("code: 'missing-bytes'")
    expect(bridge).not.toContain('The document could not be read')
    const suite = readFileSync(join(vendorRoot, 'common/suite.js'), 'utf8')
    expect(suite).toContain("if (false && VO.host.kind === 'web' && 'serviceWorker' in navigator)")
    expect(() => readFileSync(join(vendorRoot, 'LICENSE'))).not.toThrow()
    expect(readFileSync(join(vendorRoot, 'LICENSE'), 'utf8')).toContain('Apache License')
  })
})
