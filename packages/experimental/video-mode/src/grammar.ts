/**
 * Client-safe video project grammar: the project document schema, committed
 * budget arithmetic, and store file names shared with the Studio board.
 * @module @deepseek-ai/dsh-video-mode/grammar
 */

import { z } from 'zod'
import { lockToInterface } from './schema-lock.ts'
import type { VideoProject } from './types.ts'

/** Project format version written by this package. */
export const PROJECT_SCHEMA_VERSION = 1 as const

/** One shot as stored in the project file. */
const shotSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().positive(),
  prompt: z.string().min(1),
  durationSec: z.number().positive().max(60),
  status: z.enum(['draft', 'ready', 'generating', 'failed']),
  keyframePath: z.string().min(1).optional(),
  clipPath: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  costCny: z.number().nonnegative().optional(),
}).strict()

/** One render as stored in the project file. */
const renderSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  durationSec: z.number().positive().optional(),
  costCny: z.number().nonnegative().optional(),
  createdAt: z.string().min(1),
}).strict()

/** The complete project document schema. Parsed fields match {@link VideoProject}. */
export const projectSchema = lockToInterface<VideoProject>()(z.object({
  schemaVersion: z.literal(PROJECT_SCHEMA_VERSION),
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().min(1),
  aspect: z.enum(['9:16', '16:9', '1:1']),
  targetSeconds: z.number().positive().max(3600),
  budgetCny: z.number().nonnegative(),
  shots: z.array(shotSchema),
  renders: z.array(renderSchema),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}).strict())

/**
 * Sum the selected attempt costs of every shot.
 * @param project - current project.
 * @returns the accumulated cost in CNY.
 */
export function projectCost(project: VideoProject): number {
  return project.shots.reduce((sum, shot) => sum + (shot.costCny ?? 0), 0)
}

/**
 * Budget one project has already committed. The two records cover different
 * mistakes: a forgotten write-back cannot under-count the shots, and a lowered
 * shot cost cannot lower the figure below what media work already reserved.
 * @param project - current project.
 * @param committedMediaCny - media charges and in-flight estimates in CNY.
 * @returns the larger of the shot costs and the media spend.
 */
export function committedBudgetCny(project: VideoProject, committedMediaCny: number): number {
  return Math.max(projectCost(project), committedMediaCny)
}

/** Journal file name inside a production directory. */
export const TASK_JOURNAL_FILE = 'tasks.json'

/**
 * Legacy budget file name beside a production directory.
 * The host ledger does not live here. When the host file is absent, this
 * file is imported once and then ignored.
 */
export const BUDGET_LEDGER_FILE = 'budget.json'
