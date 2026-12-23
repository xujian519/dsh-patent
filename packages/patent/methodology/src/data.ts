/**
 * TRIZ data access: loads the shipped 39x39 contradiction matrix and the 40
 * inventive principles, and exposes the 39 engineering-parameter labels used
 * for deterministic cell lookup.
 *
 * The JSON assets ship at the package root (assets/) and resolve relative to
 * this module via import.meta.url, so both source (src/data.ts) and built
 * (lib/index.js) execution find them without a build-time copy step.
 * @module @deepseek-ai/dsh-methodology/data
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { TrizPrinciple, TrizParameter, TrizSeparation } from './types.ts'

const MATRIX_URL = new URL('../assets/triz-matrix.json', import.meta.url)
const PRINCIPLES_URL = new URL('../assets/triz-principles.json', import.meta.url)
const SEPARATIONS_URL = new URL('../assets/triz-separations.json', import.meta.url)

/** Thrown when a TRIZ matrix lookup receives parameters outside 1-39. */
class TrizDataError extends HarnessError {
  /**
   * @param message - which parameter is outside the matrix.
   */
  constructor(message: string) {
    super(message, 'invalid_parameter')
  }
}

/** Deep-freeze a loaded asset so callers cannot mutate the process-level cache. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

/**
 * Load, validate, freeze, and memoize a shipped JSON asset resolved relative to
 * this module.
 * @param url - the asset URL resolved relative to import.meta.url.
 * @param cache - the memoization slot holding the parsed value.
 * @param validate - checks the parsed value and returns the typed asset.
 * @returns the parsed JSON value.
 */
function loadJsonAsset<T>(
  url: URL,
  cache: { current: T | null },
  validate: (raw: unknown, violations: string[]) => T,
): T {
  const cached = cache.current
  if (cached !== null) return cached
  const raw: unknown = JSON.parse(readFileSync(fileURLToPath(url), 'utf8'))
  const violations: string[] = []
  const parsed = validate(raw, violations)
  if (violations.length > 0) {
    throw new Error('@deepseek-ai/dsh-methodology: invalid TRIZ assets: ' + violations.join('; '))
  }
  const frozen = deepFreeze(parsed)
  cache.current = frozen
  return frozen
}

const matrixCache: { current: number[][][] | null } = { current: null }

/**
 * Load the 39x39 contradiction matrix, indexed [worsening-1][improving-1].
 * @returns the full frozen matrix of recommended principle numbers.
 */
export function loadMatrix(): number[][][] {
  return loadJsonAsset(MATRIX_URL, matrixCache, collectMatrixViolations)
}

/**
 * Deterministic cell lookup: improving parameter x worsening parameter.
 * @param paramImproving - improving engineering parameter number, 1-39.
 * @param paramWorsening - worsening engineering parameter number, 1-39.
 * @returns recommended inventive principle numbers for that cell, in source
 * order and deduplicated (empty both on the diagonal, a physical contradiction
 * with no classical entry, and in the transcription's 234 empty off-diagonal
 * cells).
 * @throws TrizDataError when either parameter is outside the integers 1-39.
 */
export function lookupMatrixCell(paramImproving: number, paramWorsening: number): number[] {
  if (!Number.isInteger(paramImproving) || paramImproving < 1 || paramImproving > 39) {
    throw new TrizDataError(`lookupMatrixCell improving must be an integer 1-39, got ${String(paramImproving)}`)
  }
  if (!Number.isInteger(paramWorsening) || paramWorsening < 1 || paramWorsening > 39) {
    throw new TrizDataError(`lookupMatrixCell worsening must be an integer 1-39, got ${String(paramWorsening)}`)
  }
  /* v8 ignore next 2 -- validation guarantees 1-39 and the loader checks 39x39 */
  const row = loadMatrix()[paramWorsening - 1] ?? []
  /* v8 ignore next -- validation guarantees 1-39 and the loader checks 39x39 */
  return [...new Set(row[paramImproving - 1] ?? [])]
}

const principlesCache: { current: TrizPrinciple[] | null } = { current: null }

/**
 * Load the 40 inventive principles from the shipped asset.
 * @returns the frozen principles in number order.
 */
export function loadPrinciples(): TrizPrinciple[] {
  return loadJsonAsset(PRINCIPLES_URL, principlesCache, collectPrincipleViolations)
}

let principlesByIdCache: Map<number, TrizPrinciple> | null = null

/**
 * Resolve an inventive principle number to its full principle entry.
 * @param no - inventive principle number, 1-40.
 * @returns the principle, or undefined when the number is unknown.
 */
export function principleById(no: number): TrizPrinciple | undefined {
  if (principlesByIdCache === null) {
    principlesByIdCache = new Map(loadPrinciples().map(principle => [principle.no, principle]))
  }
  return principlesByIdCache.get(no)
}

const separationsCache: { current: TrizSeparation[] | null } = { current: null }

/**
 * Load the separation principles used to resolve physical contradictions.
 * @returns the frozen separation principles in definition order.
 */
export function loadSeparations(): TrizSeparation[] {
  return loadJsonAsset(SEPARATIONS_URL, separationsCache, collectSeparationViolations)
}

/** The asset set validated at plugin start. */
export type TrizAssets = {
  matrix: number[][][]
  principles: TrizPrinciple[]
  separations: TrizSeparation[]
}

/** Runtime guard for a JSON object entry, whose static type hides malformed files. */
function isJsonObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

/** Collect matrix dimension and cell violations. */
function collectMatrixViolations(raw: unknown, violations: string[]): number[][][] {
  if (!Array.isArray(raw)) {
    violations.push('matrix is not an array')
    return []
  }
  const matrix = raw as unknown[]
  if (matrix.length !== 39) violations.push(`matrix has ${matrix.length} rows, expected 39`)
  for (const [worsening, row] of matrix.entries()) {
    if (!Array.isArray(row)) {
      violations.push(`matrix row ${worsening + 1} is not an array`)
      continue
    }
    if (row.length !== 39) violations.push(`matrix row ${worsening + 1} has ${row.length} columns, expected 39`)
    for (const [improving, cell] of row.entries()) {
      if (!Array.isArray(cell)) {
        violations.push(`matrix cell (${improving + 1}, ${worsening + 1}) is not an array`)
        continue
      }
      for (const principle of cell) {
        if (typeof principle !== 'number' || !Number.isInteger(principle) || principle < 1 || principle > 40) {
          violations.push(`matrix cell (${improving + 1}, ${worsening + 1}) holds ${String(principle)}, expected an integer 1-40`)
        }
      }
    }
  }
  return matrix as number[][][]
}

/** Collect principle count, identity, range, and text violations. */
function collectPrincipleViolations(raw: unknown, violations: string[]): TrizPrinciple[] {
  if (!Array.isArray(raw)) {
    violations.push('principles is not an array')
    return []
  }
  const principles = raw as unknown[]
  if (principles.length !== 40) violations.push(`principles has ${principles.length} entries, expected 40`)
  const seen = new Set<number>()
  for (const [index, principle] of principles.entries()) {
    if (!isJsonObject(principle)) {
      violations.push(`principle entry ${index + 1} is not an object`)
      continue
    }
    const entry = principle as Partial<TrizPrinciple>
    if (typeof entry.no !== 'number' || !Number.isInteger(entry.no) || entry.no < 1 || entry.no > 40) {
      violations.push(`principle ${String(entry.no)} is outside the integers 1-40`)
    }
    if (typeof entry.no === 'number') {
      if (seen.has(entry.no)) violations.push(`principle ${entry.no} repeats`)
      seen.add(entry.no)
    }
    if (typeof entry.name !== 'string' || entry.name.length === 0
      || typeof entry.description !== 'string' || entry.description.length === 0) {
      violations.push(`principle ${String(entry.no)} has an empty or missing name or description`)
    }
  }
  const missing = Array.from({ length: 40 }, (_, index) => index + 1).filter(no => !seen.has(no))
  if (missing.length > 0) violations.push(`principles is missing numbers ${missing.join(', ')}`)
  return principles as TrizPrinciple[]
}

/** Collect separation count, identity, text, and signal violations. */
function collectSeparationViolations(raw: unknown, violations: string[]): TrizSeparation[] {
  if (!Array.isArray(raw)) {
    violations.push('separations is not an array')
    return []
  }
  const separations = raw as unknown[]
  if (separations.length !== 5) violations.push(`separations has ${separations.length} entries, expected 5`)
  const ids = new Set<string>()
  for (const [index, separation] of separations.entries()) {
    if (!isJsonObject(separation)) {
      violations.push(`separation entry ${index + 1} is not an object`)
      continue
    }
    const entry = separation as Partial<TrizSeparation>
    if (typeof entry.id !== 'string' || entry.id.length === 0
      || typeof entry.name !== 'string' || entry.name.length === 0
      || typeof entry.description !== 'string' || entry.description.length === 0) {
      violations.push(`separation entry ${index + 1} has an empty or missing id, name, or description`)
    }
    if (typeof entry.id === 'string') {
      if (ids.has(entry.id)) violations.push(`separation "${entry.id}" repeats`)
      ids.add(entry.id)
    }
    if (!Array.isArray(entry.signals) || entry.signals.length === 0) {
      violations.push(`separation "${String(entry.id)}" has no signals`)
    } else {
      for (const [signalIndex, signal] of entry.signals.entries()) {
        if (typeof signal !== 'string' || signal.length === 0) {
          violations.push(`separation "${String(entry.id)}" signal ${signalIndex + 1} is empty or not a string`)
        }
      }
    }
  }
  return separations as TrizSeparation[]
}

/**
 * Validate the shipped TRIZ assets. The plugin calls this during apply() so a
 * missing or malformed asset fails at load instead of at the first tool call.
 * @param assets - the asset set; defaults to the shipped files.
 * @throws Error naming the package and every invalid asset.
 */
export function validateTrizAssets(assets: TrizAssets = {
  matrix: loadMatrix(),
  principles: loadPrinciples(),
  separations: loadSeparations(),
}): void {
  const violations: string[] = []
  collectMatrixViolations(assets.matrix, violations)
  collectPrincipleViolations(assets.principles, violations)
  collectSeparationViolations(assets.separations, violations)
  if (violations.length > 0) {
    throw new TrizDataError('@deepseek-ai/dsh-methodology: invalid TRIZ assets: ' + violations.join('; '))
  }
}

/**
 * The 39 classic engineering parameters (row/column names). label is the
 * human-facing display name; callers supply the parameter number explicitly.
 */
export const ENGINEERING_PARAMS: readonly TrizParameter[] = [
  { no: 1, label: '运动物体重量' },
  { no: 2, label: '静止物体重量' },
  { no: 3, label: '运动物体长度' },
  { no: 4, label: '静止物体长度' },
  { no: 5, label: '运动物体面积' },
  { no: 6, label: '静止物体面积' },
  { no: 7, label: '运动物体体积' },
  { no: 8, label: '静止物体体积' },
  { no: 9, label: '速度' },
  { no: 10, label: '力' },
  { no: 11, label: '应力' },
  { no: 12, label: '形状' },
  { no: 13, label: '结构稳定性' },
  { no: 14, label: '强度' },
  { no: 15, label: '运动物体作用时间' },
  { no: 16, label: '静止物体作用时间' },
  { no: 17, label: '温度' },
  { no: 18, label: '光照度' },
  { no: 19, label: '运动物体能量' },
  { no: 20, label: '静止物体能量' },
  { no: 21, label: '功率' },
  { no: 22, label: '能量损失' },
  { no: 23, label: '物质损失' },
  { no: 24, label: '信息损失' },
  { no: 25, label: '时间损失' },
  { no: 26, label: '物质数量' },
  { no: 27, label: '可靠性' },
  { no: 28, label: '测量精度' },
  { no: 29, label: '制造精度' },
  { no: 30, label: '作用于物体的有害因素' },
  { no: 31, label: '物体产生的有害因素' },
  { no: 32, label: '可制造性' },
  { no: 33, label: '可操作性' },
  { no: 34, label: '可维修性' },
  { no: 35, label: '适应性' },
  { no: 36, label: '装置复杂性' },
  { no: 37, label: '检测复杂性' },
  { no: 38, label: '自动化程度' },
  { no: 39, label: '生产率' },
]

const PARAM_LABELS: ReadonlyMap<number, string> = new Map(
  ENGINEERING_PARAMS.map(param => [param.no, param.label]),
)

/**
 * Resolve a parameter number to its human-facing label.
 * @param no - engineering parameter number, 1-39.
 * @returns the label, or the number as a string when unknown.
 */
export function paramLabel(no: number): string {
  return PARAM_LABELS.get(no) ?? String(no)
}

/**
 * Render principle numbers as "N name" entries for prompt text.
 * @param ids - inventive principle numbers, 1-40.
 * @returns a comma-joined, ordered list.
 */
export function principleNames(ids: readonly number[]): string {
  return ids.map((id) => {
    const name = principleById(id)?.name ?? ''
    return `${id} ${name}`.trim()
  }).join(', ')
}
