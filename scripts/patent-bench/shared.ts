/**
 * Helpers shared by the PatentBench scripts: JSONL reading, record narrowing,
 * and the CLI entry wrapper.
 *
 * @module patent-bench/shared
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Narrow a value to a plain JSON object.
 * @param value - Value to test.
 * @returns True for a non-null, non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a UTF-8 JSONL file, naming the offending line on a parse failure.
 * @param file - File path.
 * @returns One parsed value per non-empty line.
 */
export function readJsonl(file: string): unknown[] {
  const rows: unknown[] = []
  for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
    if (line.trim() === '') continue
    try {
      rows.push(JSON.parse(line))
    } catch (error) {
      throw new Error(`${file}:${index + 1}: not valid JSON (${String(error)})`)
    }
  }
  if (rows.length === 0) throw new Error(`${file}: dataset is empty`)
  return rows
}

/**
 * Run a CLI main function and map its outcome onto the process exit code.
 * @param main - Entry function taking the arguments after the script path.
 */
export function runCli(main: (argv: readonly string[]) => number | Promise<number>): void {
  Promise.resolve()
    .then(() => main(process.argv.slice(2)))
    .then(
      (code) => {
        process.exitCode = code
      },
      (error: unknown) => {
        console.error(error instanceof Error ? error.message : error)
        process.exitCode = 1
      },
    )
}

/**
 * Emit a report to stdout and optionally to a JSON file.
 * @param report - JSON-serializable report.
 * @param format - `json` prints JSON; anything else prints the Markdown rendering.
 * @param markdown - Markdown rendering of the same report.
 * @param out - File path for the JSON report, when requested.
 */
export function emitReport(report: unknown, format: 'markdown' | 'json', markdown: string, out: string | undefined): void {
  const json = `${JSON.stringify(report, null, 2)}\n`
  process.stdout.write(format === 'json' ? json : markdown)
  if (out === undefined) return
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, json)
  process.stderr.write(`JSON report written to: ${out}\n`)
}

/**
 * Parse a JSON-encoded array field of a record.
 * @param value - Field value.
 * @param field - Field name, used in the error message.
 * @param file - File path, used in the error message.
 * @param index - Zero-based record position.
 * @returns The parsed array.
 */
export function parseJsonArrayField(value: unknown, field: string, file: string, index: number): unknown[] {
  if (typeof value !== 'string') throw new Error(`${file}:${index + 1}: ${field} must be a JSON string`)
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed)) throw new Error(`${file}:${index + 1}: ${field} must parse to an array`)
  return parsed
}

/** One Office Action Response record, reduced to what both scorers read. */
export type OarRecord = {
  readonly caseId: string
  readonly instruction: string
  readonly rubrics: readonly Record<string, unknown>[]
}

/**
 * Load the OAR dataset, validating the fields both the judge and the rubric
 * aggregator read.
 * @param file - Dataset JSONL path.
 * @returns One record per line.
 */
export function loadOarRecords(file: string): OarRecord[] {
  return readJsonl(file).map((value, index) => {
    if (!isRecord(value)) throw new Error(`${file}:${index + 1}: record must be a JSON object`)
    const id = value['id']
    if (typeof id !== 'string' && typeof id !== 'number') throw new Error(`${file}:${index + 1}: id must be a string or number`)
    const instruction = value['task_instruction']
    if (typeof instruction !== 'string' || instruction === '') {
      throw new Error(`${file}:${index + 1}: task_instruction must be a non-empty string`)
    }
    const rubrics = parseJsonArrayField(value['general_rubrics'], 'general_rubrics', file, index).map((rubric, rubricIndex) => {
      if (!isRecord(rubric)) throw new Error(`${file}:${index + 1}: general_rubrics[${rubricIndex}] must be an object`)
      return rubric
    })
    return { caseId: String(id), instruction, rubrics }
  })
}
