import { describe, expect, it } from 'vitest'
import * as Pkg from '@deepseek-ai/dsh-tool-literature'

describe('@deepseek-ai/dsh-tool-literature surface', () => {
  it('exports the function-plugin surface', () => {
    expect(Pkg.name).toBe('tool-literature')
    expect(Pkg.inject).toEqual(['tools'])
    expect(typeof Pkg.apply).toBe('function')
    expect('default' in Pkg).toBe(false)
  })

  it('exports the public API surface for consumers', () => {
    expect(typeof Pkg.ConnectorRegistry).toBe('function')
    expect(typeof Pkg.createLiteratureRegistry).toBe('function')
    expect(typeof Pkg.LiteratureToolError).toBe('function')
    expect(typeof Pkg.createPaperSearchTool).toBe('function')
    expect(typeof Pkg.createPaperListSourcesTool).toBe('function')
    expect(Pkg.Config).toBeDefined()
  })

  it('keeps optional structured error details only when provided', () => {
    const withDetails = new Pkg.LiteratureToolError('invalid_tool_input', 'bad', { tool: 'paper_search' })
    expect(withDetails.details).toEqual({ tool: 'paper_search' })
    const withoutDetails = new Pkg.LiteratureToolError('invalid_tool_input', 'bad')
    expect(withoutDetails.details).toBeUndefined()
  })

  it('defaults the network budgets to the documented timeout, cache TTL, and retry policy', () => {
    const config = Pkg.Config({})
    expect(config.timeoutMs).toBe(30_000)
    expect(config.cacheTtlMs).toBe(300_000)
    expect(config.retry).toEqual({ maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 15_000 })
  })
})
