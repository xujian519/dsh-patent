/** Shared argument and JSON-file helpers for the PFIE pilot commands. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Read the value following a CLI flag.
 * @param args - Arguments after the script path.
 * @param flag - Flag name including leading dashes.
 * @returns The following argument, or undefined when the flag is absent.
 */
export function argumentValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index < 0 ? undefined : args[index + 1]
}

/**
 * Read and parse a JSON file relative to the current working directory.
 * @param path - Input file path.
 * @returns The parsed JSON value.
 */
export function readJsonFile(path: string): unknown {
  const raw: unknown = JSON.parse(readFileSync(resolve(path), 'utf8'))
  return raw
}
