/**
 * Generate one Patent Drafting Bench deliverable through a DSH profile.
 *
 * The prompt is the dataset's own `task_instruction` plus the disclosure text.
 * No structural requirement is added: the rubric scores what the case asked
 * for, so injecting "one independent claim" or an outline here would grade the
 * harness's own instructions instead of the model's drafting.
 *
 * The only added line is the delivery channel: the run writes the document to a
 * path the scorer can read.
 *
 * @module patent-bench/draft
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { isRecord, readJsonl, runCli } from './shared.ts'

import { validateSpecification } from '@deepseek-ai/dsh-patent-tools'

/**
 * Default per-run wall-clock budget.
 *
 * A task-instruction-only run drafts claims, a specification, an abstract,
 * drawings, and the Word document, which exceeded the previous 15-minute
 * budget on a real case.
 */
const DEFAULT_TIMEOUT_MS = 1_800_000

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const CLI_ENTRY = join(REPO_ROOT, 'apps', 'cli', 'src', 'bin.ts')

/** One drafting case reduced to the two fields the run needs. */
export type DraftCase = {
  readonly caseId: string
  readonly taskInstruction: string
  readonly disclosure: string
}

/**
 * Load a drafting case.
 * @param file - Dataset JSONL path.
 * @param caseId - Case identifier.
 * @returns The case's task instruction and disclosure text.
 */
export function loadDraftCase(file: string, caseId: string): DraftCase {
  for (const [index, value] of readJsonl(file).entries()) {
    if (!isRecord(value)) throw new Error(`${file}:${index + 1}: record must be a JSON object`)
    const fields = value['document_fields']
    if (!isRecord(fields)) throw new Error(`${file}:${index + 1}: document_fields must be an object`)
    if (fields['case_id'] !== caseId) continue
    const instruction = fields['task_instruction']
    const disclosure = fields['input_text']
    if (typeof instruction !== 'string' || instruction === '') {
      throw new Error(`${file}:${index + 1}: task_instruction must be a non-empty string`)
    }
    if (typeof disclosure !== 'string' || disclosure === '') {
      throw new Error(`${file}:${index + 1}: input_text must be a non-empty string`)
    }
    return { caseId, taskInstruction: instruction, disclosure }
  }
  throw new Error(`${file}: no case ${caseId}`)
}

/**
 * Build the run prompt: the case's instruction, the disclosure, and the delivery path.
 * @param item - Case instruction and disclosure.
 * @param outputFile - Absolute path the run must write.
 * @returns Prompt text.
 */
export function buildDraftPrompt(item: DraftCase, outputFile: string): string {
  return [
    item.taskInstruction,
    '',
    '# 技术交底书',
    '',
    item.disclosure,
    '',
    '# 交付通道',
    '',
    `将最终成果写入文件：${outputFile}`,
    '如果同时生成了 Word 文档或附图，也放在同一目录下。',
  ].join('\n')
}

/**
 * Run one headless generation.
 * @param prompt - Prompt text.
 * @param profile - DSH profile name.
 * @param timeoutMs - Wall-clock budget.
 * @returns The child's combined output tail.
 */
function runProfile(prompt: string, profile: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx/esm', CLI_ENTRY, '--profile', profile, prompt],
      { cwd: REPO_ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    const append = (chunk: Buffer): void => {
      output = `${output}${chunk.toString('utf8')}`
      if (output.length > 200_000) output = output.slice(-100_000)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectRun(new Error(`run timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ code: code ?? -1, output })
    })
  })
}

/** One deterministic violation reported by the product's specification validator. */
export type SubmissionViolation = {
  readonly rule: string
  readonly message: string
  readonly family: string
  readonly severity: 'error' | 'warning'
}

/** Deterministic check result for one deliverable. */
export type SubmissionCheck = {
  readonly passed: boolean
  readonly score: number
  readonly violations: readonly SubmissionViolation[]
}

/** Slice a section from a heading until the next top-level heading. */
function sliceSection(text: string, heading: RegExp): string | undefined {
  const lines = text.split('\n')
  const start = lines.findIndex(line => heading.test(line.trim()))
  if (start < 0) return undefined
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#\s/u.test(lines[index] ?? '')) {
      end = index
      break
    }
  }
  return lines.slice(start, end).join('\n').trim()
}

/**
 * Run the product's deterministic specification checks over one deliverable.
 *
 * Section headings vary by language and model, so a section that cannot be
 * located is left to the validator's own heading scan instead of being guessed.
 * @param text - Deliverable text.
 * @param hasDrawings - Whether the case calls for drawings.
 * @returns Pass state, score, and violations.
 */
export function checkSubmission(text: string, hasDrawings: boolean): SubmissionCheck {
  const claims = sliceSection(text, /^#{1,3}\s*(权利要求书|claims?)$/iu)
  const abstract = sliceSection(text, /^#{1,3}\s*(说明书摘要|摘要|abstract)$/iu)
  const description = sliceSection(text, /^#{1,3}\s*(说明书|description|specification)$/iu)
  const result = validateSpecification({
    text: description ?? text,
    ...(claims === undefined ? {} : { claims }),
    ...(abstract === undefined ? {} : { abstract }),
    patent_type: 'invention',
    has_drawings: hasDrawings,
  })
  return {
    passed: result.passed,
    score: result.score,
    violations: result.violations.map(violation => ({
      rule: violation.rule,
      message: violation.message,
      family: violation.family,
      severity: violation.severity,
    })),
  }
}

const USAGE = `Generate one Patent Drafting Bench deliverable with a DSH profile.

Usage:
  pnpm exec tsx scripts/patent-bench/draft.ts --case <id> [--out-dir <dir>] [--profile <name>] [--file <path>]

Options:
  --case <id>        Case id, e.g. PD-0005 (required)
  --out-dir <dir>    Where the deliverable is written (default .dsh-work/patent-bench/submissions)
  --profile <name>   DSH profile (default headless)
  --file <path>      Dataset JSONL (default .dsh-work/patent-bench/drafting/test.jsonl)
  --timeout-ms <n>   Wall-clock budget (default ${DEFAULT_TIMEOUT_MS})
  --drawings         The case calls for drawings (enables figure checks)
  --print-prompt     Print the prompt and exit without running
  --no-check         Skip the deterministic specification check after the run
  --help             Show this help
`

async function main(argv: readonly string[]): Promise<number> {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue
    if (arg === '--help') {
      process.stdout.write(USAGE)
      return 0
    }
    if (arg === '--print-prompt' || arg === '--no-check' || arg === '--drawings') {
      flags.add(arg)
      continue
    }
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}\n\n${USAGE}`)
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`${arg} requires a value`)
    values.set(arg, value)
    index += 1
  }
  const caseId = values.get('--case')
  if (caseId === undefined) throw new Error(`--case is required\n\n${USAGE}`)
  const file = values.get('--file') ?? '.dsh-work/patent-bench/drafting/test.jsonl'
  const outDir = values.get('--out-dir') ?? '.dsh-work/patent-bench/submissions'
  const profile = values.get('--profile') ?? 'headless'
  const timeoutMs = Number(values.get('--timeout-ms') ?? DEFAULT_TIMEOUT_MS)
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout-ms must be a positive integer')

  const item = loadDraftCase(file, caseId)
  const outputFile = resolve(outDir, `${caseId}.md`)
  const prompt = buildDraftPrompt(item, outputFile)
  if (flags.has('--print-prompt')) {
    process.stdout.write(`${prompt}\n`)
    return 0
  }

  mkdirSync(dirname(outputFile), { recursive: true })
  if (existsSync(outputFile)) writeFileSync(outputFile, '')
  const result = await runProfile(prompt, profile, timeoutMs)
  const written = existsSync(outputFile) ? statSync(outputFile).size : 0
  process.stderr.write(result.output.slice(-2000))
  process.stderr.write(`\nexit=${result.code} output=${outputFile} bytes=${written}\n`)
  if (result.code !== 0) return result.code
  if (written === 0) {
    process.stderr.write('the run exited 0 but wrote no deliverable\n')
    return 1
  }
  if (!flags.has('--no-check')) {
    const check = checkSubmission(readFileSync(outputFile, 'utf8'), flags.has('--drawings'))
    const checkFile = `${outputFile.slice(0, -3)}.check.json`
    writeFileSync(checkFile, `${JSON.stringify(check, null, 2)}\n`)
    process.stderr.write(`check=${check.passed ? 'pass' : 'fail'} score=${check.score.toFixed(1)} violations=${check.violations.length}\n`)
    for (const violation of check.violations.slice(0, 5)) {
      process.stderr.write(`  - [${violation.family}] ${violation.rule}: ${violation.message}\n`)
    }
  }
  return 0
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
