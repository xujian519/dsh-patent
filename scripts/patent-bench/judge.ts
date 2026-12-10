/**
 * Judge harness for the Drafting and Office Action Response benches.
 *
 * Scores a candidate deliverable against one case's rubrics and writes the
 * scores file that `rubric.ts` aggregates. Each case is one billed Messages API
 * call, so a run requires `--case` or `--limit`; there is no default breadth.
 *
 * Endpoint: the DeepSeek Messages API the product adapter speaks, configured by
 * `DEEPSEEK_BASE_URL` (default `https://api.deepseek.com/anthropic`) and
 * `DEEPSEEK_API_KEY`. The judge model must be named with `--model`.
 *
 * @module patent-bench/judge
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { isRecord, loadOarRecords, readJsonl, runCli } from './shared.ts'

/** Default Messages API root. */
const DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic'

/** Default output cap for one judgment. */
const DEFAULT_MAX_TOKENS = 8192

/** Judged score for one criterion. */
export type CriterionScore = 0 | 0.5 | 1 | null

/** One criterion presented to the judge. */
export type Criterion = {
  readonly key: string
  readonly name: string
  readonly levels: string
  readonly pool?: string
  readonly condition?: string
}

/** One case to judge. */
export type JudgeCase = {
  readonly caseId: string
  readonly materials: string
  readonly criteria: readonly Criterion[]
}

function formatTiers(tiers: unknown): string {
  if (!Array.isArray(tiers)) return ''
  return tiers.map((tier) => {
    const record = isRecord(tier) ? tier : {}
    const score = record['score']
    const description = record['description']
    return `${String(score)}: ${typeof description === 'string' ? description : ''}`
  }).join('\n')
}

function formatLevels(levels: unknown): string {
  if (!isRecord(levels)) return ''
  return Object.entries(levels).map(([score, description]) => `${score}: ${String(description)}`).join('\n')
}

function requireText(record: Record<string, unknown>, field: string, where: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') throw new Error(`${where}: ${field} must be a non-empty string`)
  return value
}

/** Load drafting cases: materials from the embedded input text. */
function loadDraftingCases(file: string): JudgeCase[] {
  return readJsonl(file).map((value, index) => {
    if (!isRecord(value)) throw new Error(`${file}:${index + 1}: record must be a JSON object`)
    const fields = value['document_fields']
    if (!isRecord(fields)) throw new Error(`${file}:${index + 1}: document_fields must be an object`)
    const caseId = requireText(fields, 'case_id', `${file}:${index + 1}`)
    const criteria: Criterion[] = []
    for (const field of ['general_rubrics', 'differential_rubrics']) {
      const rubrics = value[field]
      if (!Array.isArray(rubrics)) throw new Error(`${file}:${index + 1}: ${field} must be an array`)
      for (const rubric of rubrics) {
        if (!isRecord(rubric)) throw new Error(`${file}:${index + 1}: ${field} entries must be objects`)
        criteria.push({
          key: requireText(rubric, 'rubric_name', `${file}:${index + 1}`),
          name: requireText(rubric, 'rubric_name', `${file}:${index + 1}`),
          levels: formatTiers(rubric['tiers']),
        })
      }
    }
    return {
      caseId,
      materials: `${requireText(fields, 'task_instruction', `${file}:${index + 1}`)}\n\n${requireText(fields, 'input_text', `${file}:${index + 1}`)}`,
      criteria,
    }
  })
}

/** Load OAR cases: optional OA text from `--materials`. */
function loadOarCases(file: string, materialsDir: string | undefined): JudgeCase[] {
  return loadOarRecords(file).map((record) => {
    const criteria = record.rubrics.map((rubric) => {
      const metricId = requireText(rubric, 'metric_id', `${file}: case ${record.caseId}`)
      return {
        key: metricId,
        name: requireText(rubric, 'name', `${file}: case ${record.caseId}`),
        levels: formatLevels(rubric['levels']),
        ...(typeof rubric['weight_group'] === 'string' ? { pool: rubric['weight_group'] } : {}),
        ...(typeof rubric['activation_condition'] === 'string' ? { condition: rubric['activation_condition'] } : {}),
      }
    })
    const materials = materialsDir === undefined ? '' : readMaterials(materialsDir, record.caseId)
    return { caseId: record.caseId, materials: `${record.instruction}\n\n${materials}`, criteria }
  })
}

function readMaterials(dir: string, caseId: string): string {
  const file = join(dir, `${caseId}.md`)
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`cannot read materials for case ${caseId} at ${file} (${String(error)})`)
  }
}

/**
 * Build the judge prompt for one case.
 * @param item - Case id, materials, and criteria.
 * @param submission - Candidate deliverable text.
 * @returns The user-role prompt.
 */
export function buildPrompt(item: JudgeCase, submission: string): string {
  const criteria = item.criteria.map((criterion, index) => {
    const parts = [`${index + 1}. ${criterion.key}`]
    if (criterion.name !== criterion.key) parts.push(`名称：${criterion.name}`)
    if (criterion.pool !== undefined) parts.push(`权重池：${criterion.pool}`)
    if (criterion.condition !== undefined) parts.push(`适用条件：${criterion.condition}`)
    parts.push(criterion.levels)
    return parts.join('\n')
  }).join('\n\n')
  return [
    '# 案件材料',
    item.materials,
    '# 待评答卷',
    submission,
    '# 评分标准',
    criteria,
    '# 输出要求',
    `按上面的顺序为 ${item.criteria.length} 条标准各给一个分数：0、0.5、1，不适用的条目写 null。`,
    `只输出一个 JSON 对象，形如 {"scores": [分数1, 分数2, ...]}，数组长度必须为 ${item.criteria.length}，顺序与标准一致。`,
  ].join('\n\n')
}

const SYSTEM_PROMPT = '你是资深专利代理师与质量审核专家。严格按照评分标准的档位描述打分，不要臆测材料中没有的内容。只输出要求的 JSON。'

/** Call the Messages API once. */
async function callModel(options: {
  baseUrl: string
  apiKey: string
  model: string
  maxTokens: number
  prompt: string
}): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const url = `${options.baseUrl.replace(/\/+$/u, '')}/v1/messages`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'x-api-key': options.apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: options.model,
      max_tokens: options.maxTokens,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: options.prompt }],
    }),
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`)
  }
  const body: unknown = await response.json()
  const record = isRecord(body) ? body : {}
  const content = Array.isArray(record['content']) ? record['content'] : []
  const text = content
    .filter(block => isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string')
    .map(block => (isRecord(block) ? String(block['text']) : ''))
    .join('')
  const usage = isRecord(record['usage']) ? record['usage'] : {}
  return {
    text,
    inputTokens: typeof usage['input_tokens'] === 'number' ? usage['input_tokens'] : 0,
    outputTokens: typeof usage['output_tokens'] === 'number' ? usage['output_tokens'] : 0,
  }
}

/**
 * Parse the judge reply into criterion scores.
 * @param text - Raw assistant text, which may wrap the JSON in prose.
 * @param criteria - Criteria the reply must cover.
 * @returns One score per criterion.
 */
export function parseScores(text: string, criteria: readonly Criterion[]): Record<string, CriterionScore> {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('reply has no JSON object')
  const parsed: unknown = JSON.parse(text.slice(start, end + 1))
  if (!isRecord(parsed)) throw new Error('reply JSON is not an object')
  const raw = parsed['scores']
  if (!Array.isArray(raw)) throw new Error('reply JSON has no scores array')
  const scores: unknown[] = raw
  if (scores.length !== criteria.length) {
    throw new Error(`reply has ${scores.length} scores; expected ${criteria.length}`)
  }
  const out: Record<string, CriterionScore> = {}
  for (const [index, criterion] of criteria.entries()) {
    const value = scores[index]
    if (value === null || value === 0 || value === 0.5 || value === 1) {
      out[criterion.key] = value
      continue
    }
    throw new Error(`criterion ${index + 1} (${criterion.key}) got ${JSON.stringify(value)}; expected 0, 0.5, 1, or null`)
  }
  return out
}

/**
 * Judge one case.
 * @param item - Case materials and criteria.
 * @param submission - Candidate deliverable text.
 * @param options - Endpoint, credential, model, and output cap.
 * @returns Scores keyed by criterion.
 */
export async function judgeCase(
  item: JudgeCase,
  submission: string,
  options: { baseUrl: string; apiKey: string; model: string; maxTokens: number },
): Promise<{ scores: Record<string, CriterionScore>; inputTokens: number; outputTokens: number }> {
  const reply = await callModel({ ...options, prompt: buildPrompt(item, submission) })
  return { scores: parseScores(reply.text, item.criteria), inputTokens: reply.inputTokens, outputTokens: reply.outputTokens }
}

const USAGE = `Judge a drafting or OAR submission and write a scores file for rubric.ts.

Usage:
  pnpm exec tsx scripts/patent-bench/judge.ts --dataset <drafting|oar> --submissions <dir> --model <id> --out <scores.json> (--case <id> | --limit <n>)

Options:
  --dataset <name>      drafting or oar
  --file <path>         Dataset JSONL (default .dsh-work/patent-bench/<dataset>/test.jsonl)
  --submissions <dir>   Directory of <case id>.md candidate deliverables (required)
  --materials <dir>     OAR only: directory of <case id>.md extracted Office Action text (required for oar)
  --model <id>          Judge model id, e.g. deepseek-flash (required)
  --case <id>           Judge only this case
  --limit <n>           Judge at most n cases that have a submission
  --max-tokens <n>      Output cap per judgment (default 8192)
  --out <path>          Scores file to write (required)
  --help                Show this help

Environment: DEEPSEEK_API_KEY (required), DEEPSEEK_BASE_URL (default ${DEFAULT_BASE_URL}).
Each judged case is one billed request.`

type Options = {
  readonly dataset: 'drafting' | 'oar'
  readonly file: string
  readonly submissions: string
  readonly materials?: string
  readonly model: string
  readonly caseId?: string
  readonly limit?: number
  readonly maxTokens: number
  readonly out: string
}

function parseArgs(argv: readonly string[]): Options | 'help' {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue
    if (arg === '--help') return 'help'
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}\n\n${USAGE}`)
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`${arg} requires a value\n\n${USAGE}`)
    values.set(arg, value)
    index += 1
  }
  const dataset = values.get('--dataset')
  if (dataset !== 'drafting' && dataset !== 'oar') throw new Error(`--dataset must be drafting or oar\n\n${USAGE}`)
  const submissions = values.get('--submissions')
  if (submissions === undefined) throw new Error(`--submissions is required\n\n${USAGE}`)
  const out = values.get('--out')
  if (out === undefined) throw new Error(`--out is required\n\n${USAGE}`)
  const model = values.get('--model')
  if (model === undefined) throw new Error(`--model is required; there is no default judge model\n\n${USAGE}`)
  const caseId = values.get('--case')
  const limitRaw = values.get('--limit')
  if (caseId === undefined && limitRaw === undefined) {
    throw new Error(`--case or --limit is required: each case is a billed request\n\n${USAGE}`)
  }
  let limit: number | undefined
  if (limitRaw !== undefined) {
    limit = Number(limitRaw)
    if (!Number.isInteger(limit) || limit <= 0) throw new Error('--limit must be a positive integer')
  }
  const maxTokensRaw = values.get('--max-tokens')
  const maxTokens = maxTokensRaw === undefined ? DEFAULT_MAX_TOKENS : Number(maxTokensRaw)
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('--max-tokens must be a positive integer')
  const materials = values.get('--materials')
  if (dataset === 'oar' && materials === undefined) {
    throw new Error('--materials is required for oar: the Office Action text is not embedded in the dataset')
  }
  const base: Options = {
    dataset,
    file: values.get('--file') ?? `.dsh-work/patent-bench/${dataset}/test.jsonl`,
    submissions,
    model,
    maxTokens,
    out,
    ...(materials === undefined ? {} : { materials }),
    ...(caseId === undefined ? {} : { caseId }),
    ...(limit === undefined ? {} : { limit }),
  }
  return base
}

function readSubmission(dir: string, caseId: string): string | undefined {
  const file = join(dir, `${caseId}.md`)
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseArgs(argv)
  if (options === 'help') {
    process.stdout.write(USAGE)
    return 0
  }
  const apiKey = process.env['DEEPSEEK_API_KEY']
  if (apiKey === undefined || apiKey === '') throw new Error('DEEPSEEK_API_KEY is not set')
  const baseUrl = process.env['DEEPSEEK_BASE_URL'] ?? DEFAULT_BASE_URL
  const cases = options.dataset === 'drafting'
    ? loadDraftingCases(options.file)
    : loadOarCases(options.file, options.materials)
  const selected = cases.filter(item => options.caseId === undefined || item.caseId === options.caseId)
  if (selected.length === 0) throw new Error(`no case matched ${options.caseId ?? ''}`)
  const scores: Record<string, Record<string, CriterionScore>> = {}
  const failures: { caseId: string; error: string }[] = []
  let judged = 0
  let inputTokens = 0
  let outputTokens = 0
  for (const item of selected) {
    if (options.limit !== undefined && judged >= options.limit) break
    const submission = readSubmission(options.submissions, item.caseId)
    if (submission === undefined) continue
    let result: Awaited<ReturnType<typeof judgeCase>> | undefined
    let lastError = ''
    // A truncated or malformed reply is often transient; one retry keeps a
    // single bad generation from dropping the case.
    for (let attempt = 0; attempt < 2 && result === undefined; attempt += 1) {
      try {
        result = await judgeCase(item, submission, {
          baseUrl,
          apiKey,
          model: options.model,
          maxTokens: options.maxTokens,
        })
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    if (result === undefined) {
      failures.push({ caseId: item.caseId, error: lastError })
      console.error(`[failed] ${item.caseId}: ${lastError}`)
      continue
    }
    scores[item.caseId] = result.scores
    inputTokens += result.inputTokens
    outputTokens += result.outputTokens
    judged += 1
    console.error(`[judged] ${item.caseId} (${item.criteria.length} criteria)`)
  }
  if (judged === 0) throw new Error(`no case had a submission in ${options.submissions}`)
  mkdirSync(dirname(options.out), { recursive: true })
  writeFileSync(options.out, `${JSON.stringify(scores, null, 2)}\n`)
  console.error(`wrote ${options.out}: ${judged} case(s), ${inputTokens} input tokens, ${outputTokens} output tokens, ${failures.length} failure(s)`)
  return failures.length === 0 ? 0 : 1
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) runCli(main)
