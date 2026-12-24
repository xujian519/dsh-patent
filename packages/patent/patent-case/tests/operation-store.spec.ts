import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalizeJson, parseCaseJson, resolvePatentCaseConfig, validateOperationIntent } from '../src/protocol.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function root() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-patent-case-operation-'))
  roots.push(directory)
  return directory
}

async function service(deviceRoot: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PatentCase, { deviceRoot })
  return ctx.patentCase
}

function request(operationId = 'operation_11111111111111111111111111111111', action = 'draft.update') {
  return {
    operationId,
    requestDigest: `sha256:${'a'.repeat(64)}`,
    matterId: 'matter_11111111111111111111111111111111',
    projectId: 'project_11111111111111111111111111111111',
    baseRevisions: [{
      resourceId: 'resource_11111111111111111111111111111111',
      revisionId: 'revision_11111111111111111111111111111111',
    }],
    restrictionGeneration: 2,
    action,
  }
}

describe('device-local operation journal', () => {
  it('persists one immutable intent with a device principal and replays only the identical request', async () => {
    const deviceRoot = await root()
    const patentCase = await service(deviceRoot)
    const started = await patentCase.beginOperation(request())
    expect(started.status).toBe('started')
    expect(started.context).toMatchObject({
      kind: 'patent-case.operation',
      operationId: request().operationId,
      action: 'draft.update',
    })
    expect(started.context.principal.actorId).toMatch(/^actor_[0-9a-f]{32}$/)
    expect(started.context.principal.deviceId).toMatch(/^device_[0-9a-f]{32}$/)
    expect(Object.isFrozen(started.context)).toBe(true)
    expect(Object.isFrozen(started.context.baseRevisions)).toBe(true)
    expect(Object.isFrozen(started.context.baseRevisions[0])).toBe(true)

    const intentText = await readFile(join(deviceRoot, 'operations', 'intents', `${request().operationId}.json`), 'utf8')
    const intent = validateOperationIntent(parseCaseJson(intentText))
    expect(intentText).toBe(canonicalizeJson(intent))
    expect(intent).toMatchObject({
      principal: started.context.principal,
      matterId: request().matterId,
      projectId: request().projectId,
      restrictionGeneration: 2,
      action: 'draft.update',
    })
    const deviceText = await readFile(join(deviceRoot, 'device.json'), 'utf8')
    expect(deviceText).toContain(started.context.principal.deviceId)
    expect(deviceText).toContain(started.context.principal.actorId)

    const replayed = await patentCase.beginOperation({ ...request(), baseRevisions: [...request().baseRevisions] })
    expect(replayed.status).toBe('replayed')
    expect(replayed.context).not.toBe(started.context)
    await expect(patentCase.beginOperation(request(undefined, 'draft.delete')))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(patentCase.beginOperation({ ...request(), principal: { actorId: 'forged', deviceId: 'forged' } }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await readFile(join(deviceRoot, 'operations', 'intents', `${request().operationId}.json`), 'utf8'))
      .toBe(intentText)
  })

  it('replays one immutable result across service instances and refuses replacement or forged contexts', async () => {
    const deviceRoot = await root()
    const first = await service(deviceRoot)
    const started = await first.beginOperation(request())
    expect(await first.readOperationResult(started.context)).toBeUndefined()

    const result = { kind: 'candidate' as const, recordId: `sha256:${'b'.repeat(64)}` as const }
    expect(await createCaseHostWriter(first).recordOperationResult(started.context, result)).toEqual({ status: 'recorded', result })
    expect(await createCaseHostWriter(first).recordOperationResult(started.context, result)).toEqual({ status: 'replayed', result })
    await expect(createCaseHostWriter(first).recordOperationResult(started.context, {
      kind: 'commit', recordId: `sha256:${'c'.repeat(64)}`,
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(createCaseHostWriter(first).recordOperationResult(started.context, { kind: 'candidate', recordId: 'bad' }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const second = await service(deviceRoot)
    const restarted = await second.beginOperation(request())
    expect(restarted.status).toBe('replayed')
    expect(await second.readOperationResult(restarted.context)).toEqual(result)
    await expect(second.readOperationResult(started.context)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(first.readOperationResult({ ...started.context })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(first.readOperationResult({ operationId: request().operationId })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(first.readOperationResult(null)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
  })

  it('serializes competing intent publishers without overwriting the winner', async () => {
    const deviceRoot = await root()
    const first = await service(deviceRoot)
    const second = await service(deviceRoot)
    const outcomes = await Promise.allSettled([
      first.beginOperation(request(undefined, 'draft.update')),
      second.beginOperation(request(undefined, 'draft.delete')),
    ])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find(result => result.status === 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', reason: { code: 'OPERATION_ID_CONFLICT' } })
    const winner = outcomes.find(result => result.status === 'fulfilled')
    if (winner?.status !== 'fulfilled') throw new Error('one publisher must win')
    expect(winner.value.context.operationId).toBe(request().operationId)

    const sameOperationId = 'operation_44444444444444444444444444444444'
    const bothSame = await Promise.all([
      first.beginOperation(request(sameOperationId)),
      second.beginOperation(request(sameOperationId)),
    ])
    expect(bothSame.map(item => item.status).sort()).toEqual(['replayed', 'started'])
  })

  it('rejects damaged or unreadable durable state without rewriting it', async () => {
    const deviceRoot = await root()
    const patentCase = await service(deviceRoot)
    await patentCase.beginOperation(request())
    const intentPath = join(deviceRoot, 'operations', 'intents', `${request().operationId}.json`)
    await writeFile(intentPath, '{damaged')
    await expect(patentCase.beginOperation(request())).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    expect(await readFile(intentPath, 'utf8')).toBe('{damaged')

    const secondId = 'operation_22222222222222222222222222222222'
    const secondIntent = join(deviceRoot, 'operations', 'intents', `${secondId}.json`)
    await mkdir(secondIntent)
    await expect(patentCase.beginOperation(request(secondId))).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const thirdId = 'operation_33333333333333333333333333333333'
    const third = await patentCase.beginOperation(request(thirdId))
    const resultPath = join(deviceRoot, 'operations', 'results', `${thirdId}.json`)
    await mkdir(resultPath, { recursive: true })
    await expect(createCaseHostWriter(patentCase).recordOperationResult(third.context, {
      kind: 'candidate', recordId: `sha256:${'d'.repeat(64)}`,
    })).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const fourthId = 'operation_44444444444444444444444444444444'
    const fourth = await patentCase.beginOperation(request(fourthId))
    const invalidResultPath = join(deviceRoot, 'operations', 'results', `${fourthId}.json`)
    await writeFile(invalidResultPath, '[]')
    await expect(patentCase.readOperationResult(fourth.context)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const fifthId = 'operation_55555555555555555555555555555555'
    const fifth = await patentCase.beginOperation(request(fifthId))
    await writeFile(join(deviceRoot, 'operations', 'results', `${fifthId}.json`), canonicalizeJson({
      schemaVersion: 1,
      operationId: fifthId,
      requestDigest: `sha256:${'e'.repeat(64)}`,
      kind: 'commit',
      recordId: `sha256:${'f'.repeat(64)}`,
    }))
    await expect(patentCase.readOperationResult(fifth.context)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await expect(createCaseHostWriter(patentCase).recordOperationResult(fifth.context, {
      kind: 'commit', recordId: `sha256:${'f'.repeat(64)}`,
    })).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const damagedRoot = await root()
    await writeFile(join(damagedRoot, 'device.json'), '[]')
    await expect((await service(damagedRoot)).beginOperation(request())).rejects.toMatchObject({
      code: 'OPERATION_OUTCOME_UNKNOWN',
    })
    const nestedDamageRoot = await root()
    await writeFile(join(nestedDamageRoot, 'device.json'), canonicalizeJson({
      schemaVersion: 1,
      deviceId: 'damaged',
      actorId: 'actor_11111111111111111111111111111111',
      actorName: '测试用户',
    }))
    await expect((await service(nestedDamageRoot)).beginOperation(request())).rejects.toMatchObject({
      code: 'OPERATION_OUTCOME_UNKNOWN',
    })
  })

  it('resolves one absolute shared device root from deployment config', async () => {
    const deviceRoot = await root()
    expect(resolvePatentCaseConfig({ deviceRoot }).deviceRoot).toBe(deviceRoot)
    expect(resolvePatentCaseConfig().deviceRoot).toMatch(/[\\/]patent-case[\\/]device$/u)
    expect(resolvePatentCaseConfig({ workspaces: ['.', './'] }).workspaces).toEqual([resolve('.')])
    expect(resolvePatentCaseConfig({ workspaces: ['.'] }).exportRoots).toEqual([resolve('.')])
    expect(resolvePatentCaseConfig({ workspaces: ['.'], exportRoots: [] }).exportRoots).toEqual([resolve('.')])
    expect(resolvePatentCaseConfig({ exportRoots: ['.', './'] }).exportRoots).toEqual([resolve('.')])
    expect(() => resolvePatentCaseConfig({ deviceRoot: '   ' })).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    expect(() => resolvePatentCaseConfig({ workspaces: ['   '] })).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    expect(() => resolvePatentCaseConfig({ exportRoots: ['   '] })).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
  })
})
