// Fail if any package redefines a shared primitive that already lives in
// @deepseek-ai/dsh-value. Prevents F-CROSS-001 (four packages each carried
// their own copy of messageOf / errorText / escapeRegExp / asRecord).

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const GATE = 'verify-no-shared-primitive-redefs'
const PRIMITIVES: readonly string[] = ['messageOf', 'errorText', 'escapeRegExp', 'asRecord']
const ROOT = resolve(import.meta.dirname, '..')
const DSH_VALUE_DIR = resolve(ROOT, 'packages/util/value/src/index.ts')
const REPORT_ONLY = process.argv.includes('--report')

// Exempt a same-named helper when its signature is not the shared primitive,
// or when the file cannot import @deepseek-ai/dsh-value. The process child
// copies rpc.ts outside the workspace, so its diagnostic stays local.
const EXEMPT: ReadonlySet<string> = new Set([
  'packages/subprocess/win32-process/src/ffi.ts:errorText',
  'packages/extensions/cordis-client-runner/src/client/evaluator.ts:errorText',
  'packages/ptc-runtime/ptc-runtime-node/src/rpc.ts:messageOf',
  // `fileOperation` is shipped as source into an execution environment and runs
  // in its own realm, so a helper it calls must travel inside that source.
  'packages/util/file-operations/src/index.ts:messageOf',
  // Resolves an IM message reference (seq or key) to the stored message; the
  // shared helper renders a thrown value.
  'packages/experimental/im/src/tools.ts:messageOf',
  // `scanSkillRoots` is sent as source text into an execution host daemon and
  // references only its parameters and JavaScript globals, so a helper it calls
  // must travel inside that source.
  'packages/skill/skill-filesystem/src/discover.ts:messageOf',
])

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function walk(): string[] {
  const violations: string[] = []
  for (const file of globSync(
    [
      'packages/*/*/src/**/*.ts',
      'packages/*/*/src/**/*.tsx',
      'apps/*/src/**/*.ts',
      'apps/*/src/**/*.tsx',
    ],
    { cwd: ROOT },
  ).sort()) {
    if (resolve(ROOT, file) === DSH_VALUE_DIR) continue

    const source = readFileSync(resolve(ROOT, file), 'utf8')
    for (const primitive of PRIMITIVES) {
      if (EXEMPT.has(file + ':' + primitive)) continue
      const escaped = escape(primitive)
      const fnRegex = new RegExp('\\b(?:export\\s+)?function\\s+' + escaped + '\\s*\\(')
      const arrowRegex = new RegExp('\\b(?:const|let|var)\\s+' + escaped + '\\s*=\\s*\\(')
      const asyncArrowRegex = new RegExp('\\b(?:const|let|var)\\s+' + escaped + '\\s*=\\s*async\\s*\\(')
      const funcExprRegex = new RegExp('\\b(?:const|let|var)\\s+' + escaped + '\\s*=\\s*function\\s*\\(')
      if (fnRegex.test(source)
        || arrowRegex.test(source)
        || asyncArrowRegex.test(source)
        || funcExprRegex.test(source)) {
        violations.push(
          file + ': redefines shared primitive ' + primitive + ' (import from @deepseek-ai/dsh-value)',
        )
      }
    }
  }
  return violations
}

function main(): void {
  const violations = walk()
  if (violations.length > 0) {
    const mode = REPORT_ONLY ? ' [REPORT]' : ''
    console.error(`${GATE}: ${violations.length} violation(s)${mode}`)
    for (const v of violations) console.error(`  ${v}`)
    if (!REPORT_ONLY) process.exitCode = 1
    return
  }
  console.log(`${GATE}: 0 violations - all shared primitives imported from @deepseek-ai/dsh-value`)
}

if (import.meta.main) main()
