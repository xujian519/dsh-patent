/**
 * Evaluate externally stored PFIE relation reviews against human labels and
 * the exact source and PFIE that produced them.
 *
 * Usage: pnpm run evaluate:pfie-pilot -- --input <pilot.json> [--json]
 */

import {
  evaluatePfeRelationPilot,
  parsePfePilotInput,
  renderPfeRelationPilotEvaluation,
} from '@deepseek-ai/dsh-patent-core'
import { argumentValue, readJsonFile } from './pfie-pilot-cli.ts'

function main(): number {
  const args = process.argv.slice(2)
  const inputPath = argumentValue(args, '--input')
  if (inputPath === undefined) {
    process.stderr.write('evaluate-pfie-pilot: 缺少 --input <pilot.json>\n')
    return 2
  }
  let raw: unknown
  try {
    raw = readJsonFile(inputPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`evaluate-pfie-pilot: 无法读取或解析 ${inputPath}：${message}\n`)
    return 1
  }
  const input = parsePfePilotInput(raw)
  if (!input.ok) {
    process.stderr.write(`evaluate-pfie-pilot: ${input.reason}\n`)
    return 1
  }
  const evaluated = evaluatePfeRelationPilot(input.value.cases, input.value.thresholds)
  if (!evaluated.ok) {
    process.stderr.write(`evaluate-pfie-pilot: ${evaluated.reason}\n`)
    return 1
  }
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(evaluated.report, null, 2)}\n`)
  } else {
    process.stdout.write(`${renderPfeRelationPilotEvaluation(evaluated.report)}\n`)
  }
  return evaluated.report.passed ? 0 : 1
}

process.exitCode = main()
