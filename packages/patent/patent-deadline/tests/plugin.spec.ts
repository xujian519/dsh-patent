import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ManagedToolDeclaration } from '@deepseek-ai/dsh-patent-case-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as Pkg from '../src/index.ts'

/** The schema defaults, so mounts receive a complete validated Config. */
const DEFAULTS = {
  reminderLeadDays: 30,
  annuityHorizonYears: Pkg.DEFAULT_ANNUITY_HORIZON_YEARS,
  timeZone: Pkg.DEFAULT_TIME_ZONE,
  provideService: false,
  exposeTool: true,
}

function config(overrides: Partial<Pkg.Config> = {}): Pkg.Config {
  return { ...DEFAULTS, ...overrides }
}

async function install(overrides: Partial<Pkg.Config> = {}) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const fiber = await ctx.plugin(Pkg, config(overrides))
  return { ctx, fiber }
}

describe('@deepseek-ai/dsh-patent-deadline plugin surface', () => {
  it('exports the function-plugin surface', () => {
    expect(Pkg.name).toBe('patent-deadline')
    expect(typeof Pkg.apply).toBe('function')
    expect(typeof Pkg.Config).toBe('function')
  })

  it('exports the library API', () => {
    expect(typeof Pkg.periodEnd).toBe('function')
    expect(typeof Pkg.parseCalendarDate).toBe('function')
    expect(typeof Pkg.addCalendarMonths).toBe('function')
    expect(typeof Pkg.resolveDeliveryDate).toBe('function')
    expect(typeof Pkg.resolveDeliveryMode).toBe('function')
    expect(typeof Pkg.DeadlineQueryError).toBe('function')
    expect(typeof Pkg.loadWorkCalendar).toBe('function')
    expect(typeof Pkg.evaluateDeadlines).toBe('function')
    expect(typeof Pkg.renderDeadlineReport).toBe('function')
    expect(typeof Pkg.createPatentDeadlinesTool).toBe('function')
    expect(typeof Pkg.createPatentDeadlineService).toBe('function')
    expect(typeof Pkg.describePatentKind).toBe('function')
    expect(Pkg.CALENDAR_FILE_NAME).toBe('cn-holidays.yaml')
  })

  it('registers patent_deadlines and unregisters it on dispose (HMR-safety)', async () => {
    const { ctx, fiber } = await install()
    expect(ctx.tools.getAll().some(schema => schema.name === 'patent_deadlines')).toBe(true)
    await fiber.dispose()
    expect(ctx.tools.getAll().some(schema => schema.name === 'patent_deadlines')).toBe(false)
  })

  it('declares patent_deadlines to the policy service and withdraws it on dispose', async () => {
    const registered: ManagedToolDeclaration[] = []
    const disposed: string[] = []
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.provide('patentCasePolicy', {
      registerManagedToolDeclaration(declaration: ManagedToolDeclaration) {
        registered.push(declaration)
        return () => { disposed.push(declaration.name) }
      },
    } as never)
    const fiber = await ctx.plugin(Pkg, config())
    await vi.waitFor(() => { expect(registered).toHaveLength(1) })
    expect(registered[0]).toEqual({
      name: 'patent_deadlines',
      owner: 'patent-deadline',
      category: 'pure-compute',
      caseAccess: 'none',
      baseRevisionMode: 'none',
    })
    await fiber.dispose()
    expect(disposed).toEqual(['patent_deadlines'])
  })

  it('stays tool-only by default: no patentDeadline service is published', async () => {
    const { ctx } = await install()
    expect(ctx.tools.getAll().some(schema => schema.name === 'patent_deadlines')).toBe(true)
    expect(ctx.get('patentDeadline')).toBeUndefined()
  })

  it('publishes the patentDeadline service without a tool when mounted service-only', async () => {
    const { ctx, fiber } = await install({ provideService: true, exposeTool: false })
    expect(ctx.tools.getAll().some(schema => schema.name === 'patent_deadlines')).toBe(false)
    const service = ctx.get('patentDeadline')
    expect(service).toBeDefined()
    expect(service?.calendarCoverage().years.length).toBeGreaterThan(0)
    await fiber.dispose()
    expect(ctx.get('patentDeadline')).toBeUndefined()
  })

  it('mounts service-only without the tools service', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    const fiber = await ctx.plugin(Pkg, config({ provideService: true, exposeTool: false }))
    expect(ctx.get('patentDeadline')).toBeDefined()
    await fiber.dispose()
    expect(ctx.get('patentDeadline')).toBeUndefined()
  })

  it('publishes the service and the tool when both roles are requested', async () => {
    const { ctx } = await install({ provideService: true })
    expect(ctx.tools.getAll().some(schema => schema.name === 'patent_deadlines')).toBe(true)
    expect(ctx.get('patentDeadline')).toBeDefined()
  })

  it('rejects a mount that neither publishes the service nor registers the tool', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await expect(ctx.plugin(Pkg, config({ provideService: false, exposeTool: false }))).rejects.toThrow(/不能同时为 false/)
  })

  it('rejects a negative reminder horizon at load', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await expect(ctx.plugin(Pkg, config({ reminderLeadDays: -1 }))).rejects.toThrow()
  })

  it('fails loud at load when the configured time zone is unusable', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await expect(ctx.plugin(Pkg, config({ timeZone: 'Not/AZone' }))).rejects.toThrow()
  })

  it('fails loud at load when the configured calendar directory has no asset', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await expect(ctx.plugin(Pkg, config({ calendarDir: '/nonexistent/calendar-dir' }))).rejects.toThrow(/无法读取工作日历资产/)
  })
})
