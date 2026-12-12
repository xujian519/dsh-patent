/**
 * Combined public surface of the patent figure subsystem, kept for existing
 * consumers. The production and review halves live at `./engine.ts` and
 * `./checks.ts`; this barrel re-exports both so every symbol stays importable
 * from `@deepseek-ai/dsh-patent-tools/figure`.
 *
 * The model-facing figure tools live in the package entry; this subpath ships
 * the engine they compose so library consumers can use it without importing
 * the tool registry plugin. New code imports a face subpath instead.
 *
 * @module @deepseek-ai/dsh-patent-tools/figure
 */

export * from './engine.ts'
export * from './checks.ts'
