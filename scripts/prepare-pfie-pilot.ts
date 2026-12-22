/**
 * Render a blind human-review sheet from raw PFIE cases.
 *
 * Usage: pnpm run prepare:pfie-pilot -- --input <cases.json> [--output <sheet.md>]
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parsePfePilotSheetInput, renderPfePilotReviewSheet } from '@deepseek-ai/dsh-patent-core'
import { argumentValue, readJsonFile } from './pfie-pilot-cli.ts'

function main(): number {
  const args = process.argv.slice(2)
  const inputPath = argumentValue(args, '--input')
  if (inputPath === undefined) {
    process.stderr.write('prepare-pfie-pilot: 缺少 --input <cases.json>\n')
    return 2
  }
  let raw: unknown
  try {
    raw = readJsonFile(inputPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`prepare-pfie-pilot: 无法读取或解析 ${inputPath}：${message}\n`)
    return 1
  }
  const parsed = parsePfePilotSheetInput(raw)
  if (!parsed.ok) {
    process.stderr.write(`prepare-pfie-pilot: ${parsed.reason}\n`)
    return 1
  }
  const sheet = `${renderPfePilotReviewSheet(parsed.value)}\n`
  const outputPath = argumentValue(args, '--output')
  if (outputPath === undefined) {
    process.stdout.write(sheet)
    return 0
  }
  try {
    const resolved = resolve(outputPath)
    writeFileSync(resolved, sheet, 'utf8')
    process.stdout.write(`已生成盲评表：${resolved}\n`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`prepare-pfie-pilot: 无法写入 ${outputPath}：${message}\n`)
    return 1
  }
  return 0
}

process.exitCode = main()
