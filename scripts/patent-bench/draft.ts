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

import { lintClaimText } from '@deepseek-ai/dsh-patent-core'
import { validateSpecification } from '@deepseek-ai/dsh-patent-tools/src/tool/validate-specification.ts'

import { isRecord, readJsonl, runCli } from './shared.ts'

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

/** Markdown heading, any level. */
const HEADING = /^#{1,6}\s*(.+?)\s*$/u

/** A bold-only line, used by some deliverables for the title or a label. */
const BOLD = /^\*\*(.+?)\*\*\s*$/u

/** Headings that start a deliverable part rather than name the invention. */
const DOCUMENT_HEADINGS = new Set([
  '说明书', '权利要求书', '说明书摘要', '摘要', '说明书附图', '附图', '摘要附图',
  'claims', 'claim', 'description', 'abstract', 'drawings', 'drawing',
])

/** Section headings that are never the invention title. */
const SECTION_HEADINGS = new Set([
  '技术领域', '背景技术', '发明内容', '附图说明', '具体实施方式',
  'technical field', 'background', 'summary', 'summary of the invention',
  'brief description of the drawings', 'detailed description', 'industrial applicability',
  'disclosure of the invention',
])

/** Parts of a delivered application the deterministic checks need. */
export type DeliverableParts = {
  /** Invention title, when the document states one. */
  readonly title?: string
  /** Abstract text without its trailing label paragraphs. */
  readonly abstract?: string
  /** Claims section text. */
  readonly claims?: string
}

/** One deterministic issue worth a repair turn. */
export type RepairIssue = {
  /** Which validator produced the issue. */
  readonly source: 'claims' | 'specification'
  /** Stable rule id. */
  readonly rule: string
  /** Severity reported by the validator. */
  readonly severity: string
  /** Human-readable message passed back to the model. */
  readonly message: string
}

/** Claim rules worth repairing in the P0 loop. */
const CLAIM_REPAIR_RULES = new Set([
  'antecedent-basis', 'reference-direction', 'numbering', 'multiple-dependent', 'subject-name', 'two-part-form',
])

/** Specification rules worth repairing in the P0 loop. */
const SPEC_REPAIR_RULES = new Set([
  'invention_content_elements', 'title_length', 'abstract_length', 'abstract_keywords',
])

/**
 * Whether a heading or bold line names the document rather than the invention.
 * @param lower - Lower-cased line text.
 * @returns True for generic document labels.
 */
function isDocumentLabel(lower: string): boolean {
  return DOCUMENT_HEADINGS.has(lower)
    || lower.includes('patent application')
    || lower.includes('technical disclosure')
    || lower.startsWith('figure for the abstract')
    || lower === 'draft'
}

/**
 * Read the body under a heading.
 * @param lines - Document lines.
 * @param headingIndex - Index of the heading line.
 * @returns The body with surrounding whitespace removed.
 */
function sectionBodyAfter(lines: readonly string[], headingIndex: number): string {
  const body: string[] = []
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (HEADING.test(line)) break
    body.push(line)
  }
  return body.join('\n').trim()
}

/**
 * First non-empty paragraph that is not a bold label.
 * @param body - Section body.
 * @returns The abstract paragraph.
 */
function firstParagraph(body: string): string {
  for (const paragraph of body.split(/\n{2,}/u)) {
    const trimmed = paragraph.trim()
    if (trimmed !== '' && !BOLD.test(trimmed)) return trimmed
  }
  return ''
}

/**
 * Split a delivered application into the fields the deterministic checks read.
 * @param text - Deliverable Markdown.
 * @returns Title, abstract and claims when present.
 */
export function extractDeliverableParts(text: string): DeliverableParts {
  const lines = text.split('\n')
  let title: string | undefined
  let abstract: string | undefined
  let claims: string | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const heading = HEADING.exec(line)
    const bold = heading === null ? BOLD.exec(line) : null
    const name = (heading?.[1] ?? bold?.[1])?.trim()
    if (name === undefined) continue
    const lower = name.toLowerCase()
    if (claims === undefined && (lower === '权利要求书' || lower === 'claim' || lower === 'claims')) {
      claims = sectionBodyAfter(lines, index)
      continue
    }
    if (abstract === undefined && (lower === '说明书摘要' || lower === '摘要' || lower === 'abstract')) {
      abstract = firstParagraph(sectionBodyAfter(lines, index))
      continue
    }
    if (title === undefined && heading !== null && !SECTION_HEADINGS.has(lower) && !isDocumentLabel(lower)) {
      title = name
      continue
    }
    if (title === undefined && bold !== null && !SECTION_HEADINGS.has(lower) && !isDocumentLabel(lower)) {
      title = name
    }
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(abstract !== undefined ? { abstract } : {}),
    ...(claims !== undefined ? { claims } : {}),
  }
}

/**
 * Whether the deliverable is written in Chinese.
 *
 * The P0 checks read Chinese section headings and Chinese claim wording; an
 * English deliverable would otherwise be asked to satisfy rules that do not
 * apply to it.
 * @param text - Deliverable Markdown.
 * @returns True when the text contains enough Chinese content to run them.
 */
function isChineseDeliverable(text: string): boolean {
  return (text.match(/[一-鿿]/gu)?.length ?? 0) >= 20
}

/**
 * Run the P0 deterministic checks over a delivered application.
 * @param text - Deliverable Markdown.
 * @returns Deduplicated issues the repair turn should address.
 */
export function collectRepairIssues(text: string): RepairIssue[] {
  if (!isChineseDeliverable(text)) return []
  const parts = extractDeliverableParts(text)
  const issues: RepairIssue[] = []
  if (parts.claims !== undefined && parts.claims.trim() !== '') {
    for (const finding of lintClaimText(parts.claims).findings) {
      if (finding.severity !== 'error' || !CLAIM_REPAIR_RULES.has(finding.rule)) continue
      issues.push({
        source: 'claims',
        rule: finding.rule,
        severity: finding.severity,
        message: finding.message,
      })
    }
  }
  const validated = validateSpecification({
    text,
    ...(parts.title !== undefined ? { title: parts.title } : {}),
    ...(parts.abstract !== undefined ? { abstract: parts.abstract } : {}),
    ...(parts.claims !== undefined ? { claims: parts.claims } : {}),
  })
  for (const violation of validated.violations) {
    if (!SPEC_REPAIR_RULES.has(violation.rule)) continue
    issues.push({
      source: 'specification',
      rule: violation.rule,
      severity: violation.severity,
      message: violation.message,
    })
  }
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = `${issue.source}\u0000${issue.rule}\u0000${issue.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Build the one repair prompt from the deterministic issues.
 * @param file - Deliverable path the model must edit in place.
 * @param issues - Issues to fix.
 * @returns Repair prompt.
 */
export function buildRepairPrompt(file: string, issues: readonly RepairIssue[]): string {
  return [
    '你刚写完这份专利申请文件。下面的确定性校验发现了需要修正的问题。',
    '',
    `文件：${file}`,
    '',
    '问题：',
    ...issues.map(issue => `- [${issue.source}] ${issue.rule}：${issue.message}`),
    '',
    '修正要求：',
    '- 只修改与上述问题相关的段落，其余内容保持原样，不要重写整篇文件。',
    '- 权利要求首次引入部件时用「一个/一种/一只」等不定指，后续才用「所述」；不得让「所述 X」缺少在先引入的 X。',
    '- 发明内容必须同时写明要解决的技术问题、技术方案和有益效果。',
    '- 发明名称不超过 25 字；摘要在 300 字以内，并在末尾加「关键词：…」行。',
    '- 修改后仍写回同一文件；不要输出解释或前言。',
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

const USAGE = `Generate one Patent Drafting Bench deliverable with a DSH profile.

Usage:
  pnpm exec tsx scripts/patent-bench/draft.ts --case <id> [--out-dir <dir>] [--profile <name>] [--file <path>]

Options:
  --case <id>        Case id, e.g. PD-0005 (required)
  --out-dir <dir>    Where the deliverable is written (default .dsh-work/patent-bench/submissions)
  --profile <name>   DSH profile (default headless)
  --file <path>      Dataset JSONL (default .dsh-work/patent-bench/drafting/test.jsonl)
  --timeout-ms <n>   Wall-clock budget (default ${DEFAULT_TIMEOUT_MS})
  --repair           Run one deterministic-check repair turn and write <case>.check.json
  --print-prompt     Print the prompt and exit without running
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
    if (arg === '--print-prompt' || arg === '--repair') {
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
  if (flags.has('--repair')) {
    const before = collectRepairIssues(readFileSync(outputFile, 'utf8'))
    if (before.length === 0) {
      process.stderr.write('repair: no deterministic issue\n')
      return 0
    }
    const repair = await runProfile(buildRepairPrompt(outputFile, before), profile, timeoutMs)
    process.stderr.write(repair.output.slice(-2000))
    const after = collectRepairIssues(readFileSync(outputFile, 'utf8'))
    writeFileSync(`${outputFile}.check.json`, `${JSON.stringify({ before, after }, null, 2)}\n`)
    process.stderr.write(`\nrepair exit=${repair.code} before=${before.length} after=${after.length}\n`)
    if (repair.code !== 0) return repair.code
  }
  return 0
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
