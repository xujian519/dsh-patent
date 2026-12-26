import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import PatentWorkflow from '@deepseek-ai/dsh-patent-workflow'

const [rootArg, seedPath, caseId, cwd, sessionIdArg, mode] = process.argv.slice(2)
if (
  rootArg === undefined || seedPath === undefined || caseId === undefined
  || cwd === undefined || sessionIdArg === undefined || mode === undefined
) {
  throw new Error('plantask recovery fixture requires root, seedPath, caseId, cwd, sessionId, and mode')
}

async function main(): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(
      { name: StorageJson.name, inject: StorageJson.inject, apply: StorageJson.apply, Config: StorageJson.Config },
      { root: join(rootArg!, 'storage') },
    )
    await ctx.plugin(
      {
        name: StorageDomain.name,
        inject: StorageDomain.inject,
        apply: StorageDomain.apply,
        Config: StorageDomain.Config,
      },
      { backend: 'json' },
    )
    await ctx.plugin(PatentWorkflow, { recoveryDir: join(rootArg!, 'locks') })
    const sessionId = SessionId(sessionIdArg!)
    const header = buildSessionHeader(sessionId, { cwd: cwd! })
    let seed: SessionEvent[] | undefined
    if (mode !== 'park') {
      seed = JSON.parse(await readFile(seedPath!, 'utf8')) as SessionEvent[]
    }
    const agent = { session: createDetachedSessionSync(sessionId, seed, header) }
    try {
      if (mode === 'park') {
        const result = await ctx.patentWorkflow.runPlantask(agent, caseId!, ['步骤A', '步骤B'], { autoApprove: false })
        console.log(JSON.stringify({ ok: true, state: result.state, events: await agent.session.readEvents() }))
      } else {
        const result = await ctx.patentWorkflow.approve(agent, caseId!, { expectedGeneration: 1 })
        console.log(JSON.stringify({ ok: true, state: result.state, generation: result.recovery?.generation }))
      }
    } catch (error) {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : error instanceof Error
          ? error.name
          : 'UNKNOWN'
      console.log(JSON.stringify({ ok: false, code }))
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

await main()
