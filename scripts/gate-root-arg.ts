/**
 * `--root <dir>` parsing shared by the patent gate CLIs.
 *
 * The option lets a process-level test run one gate against a temporary
 * repository tree. Gates keep their default root when the option is absent.
 * @module scripts/gate-root-arg
 */

import { resolve } from 'node:path'

/**
 * Read `--root <dir>` from CLI arguments.
 * @param argv - arguments after the script name.
 * @param fallback - root to use when the option is absent.
 * @returns the resolved repository root.
 */
export function rootArg(argv: readonly string[], fallback: string): string {
  const index = argv.indexOf('--root')
  const value = index >= 0 ? argv[index + 1] : undefined
  return value === undefined || value === '' ? fallback : resolve(value)
}
