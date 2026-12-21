import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { Digest } from './types.ts'

/**
 * Build a Zod schema for a prefixed 128-bit lowercase hexadecimal identifier.
 * @param prefix - Entity prefix before the underscore.
 * @returns Schema that validates and brands identifiers for that entity kind.
 */
export function brandedId<T extends Branded<string>>(prefix: string): z.ZodType<T> {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`)).transform(value => value as T)
}

/** Validate and brand an exact SHA-256 digest. */
export const digestSchema: z.ZodType<Digest> = z.string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .transform(value => value as Digest)

/**
 * Render Zod issues in a stable record-path diagnostic format.
 * @param error - Failed Zod parse result.
 * @returns Semicolon-separated field diagnostics.
 */
export function issuesOf(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.length === 0 ? '<root>' : issue.path.join('.')}: ${issue.message}`).join('; ')
}
