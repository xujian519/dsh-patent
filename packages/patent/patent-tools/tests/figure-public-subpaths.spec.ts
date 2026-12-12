/**
 * 附图公共入口守卫。
 *
 * `./figure/engine` 承载生成面，`./figure/checks` 承载复核面；新代码只能从
 * 这两个面导入。旧 `./figure` barrel 保留给存量消费方，本守卫用一份文件清单
 * 钉住现存导入点：新增文件若从根 barrel 导入，测试失败。清单只允许兼容性
 * 断言所在的测试文件。
 */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Checks from '@deepseek-ai/dsh-patent-tools/figure/checks'
import * as Engine from '@deepseek-ai/dsh-patent-tools/figure/engine'
import * as Legacy from '@deepseek-ai/dsh-patent-tools/figure'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

/** 旧 `./figure` barrel 的包说明符，含源码导出通路。 */
const LEGACY_SPECIFIERS: readonly string[] = [
  '@deepseek-ai/dsh-patent-tools/figure',
  '@deepseek-ai/dsh-patent-tools/src/figure',
  '@deepseek-ai/dsh-patent-tools/src/figure/index.ts',
]

/** 直接指向 barrel 文件的相对导入（`../figure/index.ts` 等）。 */
const LEGACY_RELATIVE = /(?:^|\/)figure\/index(?:\.ts)?$/

/** 允许从旧 barrel 导入的文件；两处都只做兼容性断言。 */
const LEGACY_ROOT_IMPORTERS: readonly string[] = [
  'packages/patent/patent-tools/tests/figure-public-subpaths.spec.ts',
  'packages/patent/patent-tools/tests/scaffold.spec.ts',
]

/** 需要扫描的仓内 TypeScript 源码。 */
const SOURCE_PATTERNS: readonly string[] = [
  'packages/*/*/src/**/*.{ts,tsx}',
  'packages/*/*/tests/**/*.{ts,tsx}',
  'apps/**/*.{ts,tsx}',
  'examples/**/*.{ts,tsx}',
  'benchmarks/**/*.{ts,tsx}',
  'scripts/**/*.{ts,tsx}',
  'snapshots/**/*.{ts,tsx}',
]

/** 静态导入、副作用导入与动态 `import()` 的模块说明符。 */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g

/**
 * 判断一个模块说明符是否指向旧 barrel，覆盖包入口、`./src/*` 导出与相对路径。
 * @param specifier - 源文件里的模块说明符。
 * @returns 指向旧 barrel 时为 true。
 */
export function isLegacyBarrelSpecifier(specifier: string): boolean {
  return LEGACY_SPECIFIERS.includes(specifier) || LEGACY_RELATIVE.test(specifier)
}

/**
 * 列出从旧 barrel 导入的仓内文件。
 * @returns 仓库相对路径，升序排列。
 */
export function legacyBarrelImporters(): string[] {
  const files = globSync(SOURCE_PATTERNS, {
    cwd: REPO_ROOT,
    exclude: ['**/node_modules/**', '**/lib/**', '**/dist/**'],
  })
  const importers: string[] = []
  for (const file of files) {
    const source = readFileSync(resolve(REPO_ROOT, file), 'utf8')
    const specifiers = [...source.matchAll(SPECIFIER)].map(match => match[1])
    if (specifiers.some(specifier => specifier !== undefined && isLegacyBarrelSpecifier(specifier))) {
      importers.push(file.split('\\').join('/'))
    }
  }
  return importers.sort()
}

/** 模块命名空间导出的运行时名称。 */
function valueNames(namespace: object): string[] {
  return Object.keys(namespace).sort()
}

describe('figure public subpaths', () => {
  it('recognizes every form that reaches the combined barrel', () => {
    expect([
      '@deepseek-ai/dsh-patent-tools/figure',
      '@deepseek-ai/dsh-patent-tools/src/figure',
      '@deepseek-ai/dsh-patent-tools/src/figure/index.ts',
      '../figure/index.ts',
      '../../figure/index.ts',
      '@deepseek-ai/dsh-patent-tools/figure/engine',
      './primitives/index.ts',
    ].map(isLegacyBarrelSpecifier)).toEqual([true, true, true, true, true, false, false])
  })

  it('keeps root-barrel imports to the compatibility tests', () => {
    expect(legacyBarrelImporters()).toEqual([...LEGACY_ROOT_IMPORTERS].sort())
  })

  it('splits every legacy value export across exactly one face', () => {
    const engine = new Set(valueNames(Engine))
    const checks = new Set(valueNames(Checks))
    const duplicated = [...engine].filter(name => checks.has(name))
    const missing = valueNames(Legacy).filter(name => !engine.has(name) && !checks.has(name))
    const added = [...engine, ...checks].filter(name => !(name in Legacy))

    expect(duplicated).toEqual([])
    expect(missing).toEqual([])
    expect(added).toEqual([])
  })
})
