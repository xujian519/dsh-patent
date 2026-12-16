/**
 * The model-facing TRIZ guidance section registered as tool:triz.
 * @module @deepseek-ai/dsh-methodology/prompt
 */

/** Stable system-prompt prose: when and how to reach the triz tool. */
export const TRIZ_PROMPT_TEXT = [
  'For patent innovation, design-around, and trade-off analysis, call triz when a task names a technical contradiction between two engineering parameters: pass an explicit improving/worsening pair (1-39) for one cell, or no arguments for the catalog. Identifying the parameters or contradictions from prose is outside the tool.',
].join('\n')
