/**
 * 附图模块单向依赖守卫。
 *
 * 布局与几何的公共下游在 `figure/primitives/`：根层旧 SVG 通路与
 * `solver/providers/` 都只能向它取布局，`primitives/` 不反向依赖
 * `solver/` 或根层 `*-diagram.ts`。守卫直接检查源码里的静态导入，
 * 让「提取共同下游」在后续改动里保持成立。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FIGURE_ROOT = resolve(import.meta.dirname, '../src/figure')

/** 一个待检查的源码文件。 */
type LayeringFile = {
  readonly path: string
  readonly source: string
}

/** 根层旧 SVG 通路：布局已下沉，文件只做序列化与兼容导出。 */
function isRootRenderer(relativePath: string): boolean {
  return !relativePath.includes('/') && (relativePath.endsWith('-diagram.ts') || relativePath === 'appearance-view-sheet.ts')
}

/** 布局模块：provider 只能从 `primitives/` 取用。 */
function isLayoutModule(relativePath: string): boolean {
  return relativePath.endsWith('-layout.ts') || relativePath.endsWith('-diagram.ts') || relativePath === 'appearance-view-sheet.ts'
}

/** 静态导入与动态 `import()` 的模块说明符。 */
function specifiersOf(source: string): string[] {
  return [...source.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)]
    .map(match => match[1] ?? match[2] ?? '')
    .filter(specifier => specifier.startsWith('.'))
}

/**
 * 检查一组源码的单向依赖。
 * @param files - 相对 `src/figure` 的文件路径与源码。
 * @returns 违规说明；空数组表示分层成立。
 */
export function findLayeringViolations(files: readonly LayeringFile[]): string[] {
  const known = new Set(files.map(file => file.path))
  const violations: string[] = []
  for (const file of files) {
    for (const specifier of specifiersOf(file.source)) {
      const target = relative(FIGURE_ROOT, resolve(FIGURE_ROOT, file.path, '..', specifier))
      if (!known.has(target) && !known.has(`${target}/index.ts`)) continue
      const resolved = known.has(target) ? target : `${target}/index.ts`
      if (file.path.startsWith('solver/') && isRootRenderer(resolved)) {
        violations.push(`${file.path} imports root renderer ${resolved}`)
      }
      if (isRootRenderer(file.path) && resolved.startsWith('solver/')) {
        violations.push(`${file.path} imports solver module ${resolved}`)
      }
      if (file.path.startsWith('primitives/') && (resolved.startsWith('solver/') || isRootRenderer(resolved))) {
        violations.push(`${file.path} imports upstream module ${resolved}`)
      }
      if (file.path.startsWith('solver/providers/') && isLayoutModule(resolved) && !resolved.startsWith('primitives/')) {
        violations.push(`${file.path} imports layout ${resolved} outside primitives`)
      }
    }
  }
  return violations
}

/** 递归列出 `src/figure` 下的 TypeScript 源码。 */
function readFigureSources(): LayeringFile[] {
  return (readdirSync(FIGURE_ROOT, { recursive: true }) as string[])
    .filter(name => name.endsWith('.ts'))
    .map(name => ({
      path: name.replaceAll('\\', '/'),
      source: readFileSync(join(FIGURE_ROOT, name), 'utf8'),
    }))
}

describe('figure primitives layering', () => {
  it('keeps solver and root renderers on the primitives downstream', () => {
    expect(findLayeringViolations(readFigureSources())).toEqual([])
  })

  it('rejects an upward import from a provider and a solver import from a root renderer', () => {
    const files: LayeringFile[] = [
      { path: 'solver/providers/plot.ts', source: "import { layoutPlotDiagram } from '../../plot-diagram.ts'" },
      { path: 'plot-diagram.ts', source: "import { solveTerminal } from './solver/terminal.ts'" },
      { path: 'plot-diagram.ts', source: "export * from './primitives/plot-layout.ts'" },
      { path: 'primitives/plot-layout.ts', source: "import { solveTerminal } from '../solver/terminal.ts'" },
      { path: 'solver/terminal.ts', source: 'export const solveTerminal = (): void => {}' },
    ]
    expect(findLayeringViolations(files)).toEqual([
      'solver/providers/plot.ts imports root renderer plot-diagram.ts',
      'solver/providers/plot.ts imports layout plot-diagram.ts outside primitives',
      'plot-diagram.ts imports solver module solver/terminal.ts',
      'primitives/plot-layout.ts imports upstream module solver/terminal.ts',
    ])
  })
})
