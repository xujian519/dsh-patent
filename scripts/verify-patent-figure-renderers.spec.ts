/**
 * Tests for the patent figure renderer gate: which modules count as renderers,
 * which syntax counts as a layout decision, and which serialization forms stay
 * legal.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RENDERER_MODULES,
  discoverRendererModules,
  findRendererViolations,
  main,
  scanModules,
  scanRepository,
  unregisteredRenderers,
} from './verify-patent-figure-renderers.ts'

const renderer = 'packages/patent/patent-tools/src/figure/primitives/vector-layout.ts'
const nonRenderer = 'packages/patent/patent-tools/src/figure/section-diagram.ts'

/**
 * @param text - inline renderer source.
 * @returns violations found for the canonical renderer path.
 */
function violations(text: string) {
  return findRendererViolations(renderer, text)
}

describe('renderer corpus', () => {
  it('names the three RendererAdapterId entry points plus shared plumbing', () => {
    expect(RENDERER_MODULES['packages/patent/patent-tools/src/figure/primitives/vector-figure.ts']).toContain('svg-emitter')
    expect(RENDERER_MODULES['packages/patent/patent-tools/src/figure/graphviz-renderer.ts']).toContain('graphviz')
    expect(RENDERER_MODULES['packages/patent/patent-tools/src/figure/freecad-renderer.ts']).toContain('freecad-techdraw')
  })

  it('discovers every renderer file on disk by its name', () => {
    const discovered = discoverRendererModules()
    expect(discovered).toContain('packages/patent/patent-tools/src/figure/graphviz-renderer.ts')
    expect(discovered.every(file => file.endsWith('.ts'))).toBe(true)
  })

  it('accepts the discovered renderers as registered', () => {
    // 清单可以多于发现集（共享管线不在命名约定内），但不能少。
    expect(unregisteredRenderers(discoverRendererModules(), RENDERER_MODULES)).toEqual([])
  })

  it('rejects a renderer on disk that the list does not name', () => {
    const candidate = 'packages/patent/patent-tools/src/figure/new-renderer.ts'
    expect(unregisteredRenderers([candidate], RENDERER_MODULES)).toEqual([candidate])
  })

  it('finds every listed file non-empty', () => {
    for (const file of Object.keys(RENDERER_MODULES)) {
      expect(readFileSync(resolve(import.meta.dirname, '..', file), 'utf8').trim()).not.toBe('')
    }
  })

  it('passes on the current renderers', () => {
    expect(scanRepository()).toEqual([])
  })

  it('fails when a listed file disappears or empties', () => {
    expect(() => scanModules(() => '')).toThrow(/renderer list is stale/)
  })

  it('does not inspect a module outside the list', () => {
    expect(findRendererViolations(nonRenderer, 'const LABEL_OFFSET_MM = 2\nconst at = { x: 1, y: 2 }')).toEqual([])
  })
})

describe('layout imports', () => {
  it('rejects static, re-exported, and dynamic layout modules', () => {
    expect(violations('import { layoutSectionDiagram } from "./section-diagram.ts"')).toMatchObject([
      { what: 'imports layout module `./section-diagram.ts`', line: 1 },
    ])
    expect(violations('export { solveLeaderPlacements } from "./solver/leader.ts"')).toMatchObject([
      { what: 'imports layout module `./solver/leader.ts`' },
    ])
    expect(violations('const build = await import("./vector-figure-build.ts")')).toMatchObject([
      { what: 'imports layout module `./vector-figure-build.ts`' },
    ])
    expect(violations('import type { Style } from "./drawing-style.ts"')).toMatchObject([
      { what: 'imports layout module `./drawing-style.ts`' },
    ])
  })

  it('allows sibling renderers and shell helpers', () => {
    const text = [
      "import { fmt } from './vector-figure.ts'",
      "import { spawnRenderProcess } from './subprocess-render.ts'",
      "import { assertSafeSvg } from './svg-annotate.ts'",
    ].join('\n')
    expect(violations(text)).toEqual([])
  })
})

describe('layout constants', () => {
  it('rejects module-level spacing, font, page, and scale numbers', () => {
    expect(violations('const LABEL_OFFSET_MM = 2')).toMatchObject([
      { what: 'declares layout constant `LABEL_OFFSET_MM`' },
    ])
    expect(violations('const PAGE_MARGIN = 4 * 2')).toMatchObject([
      { what: 'declares layout constant `PAGE_MARGIN`' },
    ])
    expect(violations('export const CAPTION_FONT_MM = -3.5')).toMatchObject([
      { what: 'declares layout constant `CAPTION_FONT_MM`' },
    ])
    expect(violations('const SHEET_SCALE = 2')).toMatchObject([
      { what: 'declares layout constant `SHEET_SCALE`' },
    ])
  })

  it('allows format, timeout, and stroke-width constants', () => {
    const text = [
      'const MAX_OUTPUT_BYTES = 100_000',
      'const SPAWN_GRACE_MS = 3_000',
      'const DEFAULT_VECTOR_STROKE_MM = 0.35',
      'const OUTLINE_GEOMETRY_SLACK_RATIO = 0.01',
    ].join('\n')
    expect(violations(text)).toEqual([])
  })

  it('ignores a layout-named constant with a non-numeric initializer', () => {
    expect(violations('const PAGE_LABEL = "page"')).toEqual([])
  })
})

describe('coordinate arithmetic', () => {
  it('rejects arithmetic over a solved position', () => {
    expect(violations('const shifted = point.x + 2')).toMatchObject([
      { what: 'computes a coordinate from a solved position' },
    ])
    expect(violations('const inset = fmt(spec.widthMm - 10)')).toMatchObject([
      { what: 'computes a coordinate from a solved position' },
    ])
    expect(violations('const p = { x: 1, y: 2 }\nconst q = p.y * 2')).toMatchObject([
      { what: 'places a coordinate pair `x/y` inline' },
      { what: 'computes a coordinate from a solved position' },
    ])
  })

  it('allows reading a solved coordinate into markup', () => {
    const text = [
      'const line = `<line x1="${fmt(p.x1)}" y1="${fmt(p.y1)}"/>`',
      'const center = fmt(primitive.cx)',
      'const width = fmt(spec.widthMm)',
      'const shifted = value > 0 ? value : value',
    ].join('\n')
    expect(violations(text)).toEqual([])
  })

  it('rejects an inline numeric coordinate pair', () => {
    expect(violations('const at = { x: 1.5, y: -2 }')).toMatchObject([
      { what: 'places a coordinate pair `x/y` inline' },
    ])
    expect(violations('const at = { cx: 0, cy: 4 }')).toMatchObject([
      { what: 'places a coordinate pair `cx/cy` inline' },
    ])
  })

  it('allows a pair whose members carry solved variables', () => {
    expect(violations('const at = { x: point.x, y: point.y }')).toEqual([])
  })
})

describe('verify-patent-figure-renderers main', () => {
  const originalExitCode = process.exitCode
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  afterEach(() => {
    process.exitCode = originalExitCode
    errorSpy.mockClear()
    logSpy.mockClear()
  })

  /** Write one file per registered renderer; `overrides` replaces a module's source. */
  const fixtureRoot = (overrides: Readonly<Record<string, string>> = {}): string => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-figure-renderers-'))
    for (const file of Object.keys(RENDERER_MODULES)) {
      const path = join(root, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, overrides[file] ?? 'export const serialized = 1\n')
    }
    return root
  }

  const run = (overrides?: Readonly<Record<string, string>>): string => {
    const root = fixtureRoot(overrides)
    try {
      process.exitCode = 0
      main(root)
      return errorSpy.mock.calls.flat().join('\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('leaves the exit code alone when every renderer serializes', () => {
    run()
    expect(process.exitCode).toBe(0)
  })

  it('exits non-zero when a renderer declares a layout constant', () => {
    const output = run({ 'packages/patent/patent-tools/src/figure/primitives/vector-layout.ts': 'const PAGE_MARGIN = 4\n' })
    expect(process.exitCode).toBe(1)
    expect(output).toContain('vector-layout.ts:1 declares layout constant `PAGE_MARGIN`')
  })

  it('throws when a renderer-looking file is not registered', () => {
    const root = fixtureRoot()
    try {
      const extra = join(root, 'packages/patent/patent-tools/src/figure/new-renderer.ts')
      writeFileSync(extra, 'export const serialized = 1\n')
      expect(() => scanRepository(root)).toThrow(/not in RENDERER_MODULES/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('discovers renderers under an injected repository root', () => {
    const root = fixtureRoot()
    try {
      const extra = join(root, 'packages/patent/patent-tools/src/figure/new-renderer.ts')
      writeFileSync(extra, 'export const serialized = 1\n')
      writeFileSync(join(root, 'packages/patent/patent-tools/src/figure/helper.ts'), 'export const serialized = 1\n')
      expect(discoverRendererModules(root)).toContain('packages/patent/patent-tools/src/figure/new-renderer.ts')
      expect(discoverRendererModules(root).some(file => file.endsWith('helper.ts'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
