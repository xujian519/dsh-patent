import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it } from 'vitest'
import { backfillMemberId, fakeAgent, makeService } from './support/service-harness.ts'

describe('coverage completion: membership and ownership', () => {
  it('adds a member with default route and explicit reasoning effort', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha', 'goal')
    const member = await h.ctx.patentTeams.addMember(
      captain,
      { name: 'alice', reasoning_effort: 'high' },
      new AbortController().signal,
    )
    expect(member.provider).toBe('deepseek-official')
    expect(member.model).toBe('deepseek-v4')
    expect(member.reasoning_effort).toBe('high')
  })

  it('rejects a foreign claim of an already-claimed task', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await h.ctx.patentTeams.addMember(captain, { name: 'bob' }, new AbortController().signal)
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    const claimed = await h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'alice' })
    expect(claimed.status).toBe('claimed')
    await expect(h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'bob' }))
      .rejects.toThrow('already claimed')
  })

  it('rejects a member updating a teammate task', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await h.ctx.patentTeams.addMember(captain, { name: 'bob' }, new AbortController().signal)
    await backfillMemberId(h, 'alpha', 'bob', 'member-2')
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    const claimed = await h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'alice' })
    const bob = fakeAgent('member-2', h.workspace)
    await expect(h.ctx.patentTeams.updateTask(bob, {
      task_id: 't1',
      status: 'in_progress',
      attempt_id: claimed.attempt_id!,
    })).rejects.toThrow('assigned to "alice"')
  })

  it('rejects changing a terminal task', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    const claimed = await h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'alice' })
    const alice = fakeAgent('member-1', h.workspace)
    await h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      status: 'in_progress',
      attempt_id: claimed.attempt_id!,
    })
    await h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      attempt_id: claimed.attempt_id!,
    })
    await expect(h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      status: 'in_progress',
      attempt_id: claimed.attempt_id!,
    })).rejects.toThrow('immutable')
    await expect(h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      status: 'completed',
      output: 'different',
      attempt_id: claimed.attempt_id!,
    })).rejects.toThrow('immutable')
    // A status-less update of a terminal task is accepted when the output
    // matches (idempotent path with no status argument).
    await expect(h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      output: 'done',
      attempt_id: claimed.attempt_id!,
    })).resolves.toMatchObject({ status: 'completed', output: 'done' })
  })

  it('keeps a member-to-member message durable when the captain is offline', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await h.ctx.patentTeams.addMember(captain, { name: 'bob' }, new AbortController().signal)
    await backfillMemberId(h, 'alpha', 'alice', 'member-1')
    const alice = fakeAgent('member-1', h.workspace)
    h.agents.set('member-1', alice)
    // The captain is live but the follow-up fails: the delivery constructs the
    // member-sender prefix and then falls back to the durable mailbox.
    h.agents.set('captain-1', captain)
    h.sendMessage.mockImplementation(() => { throw new Error('offline') })
    const sent = await h.ctx.patentTeams.sendMessage(
      alice,
      { to: 'bob', content: 'ping' },
      new AbortController().signal,
    )
    expect(sent.delivered).toBe('mailbox')
  })

  it('updates an in-progress task with output only', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    h.agents.set('member-1', { ...fakeAgent('member-1', h.workspace), status: 'working' } as unknown as Agent)
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    const claimed = await h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'alice' })
    const alice = fakeAgent('member-1', h.workspace)
    await h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      status: 'in_progress',
      attempt_id: claimed.attempt_id!,
    })
    const updated = await h.ctx.patentTeams.updateTask(alice, {
      task_id: 't1',
      output: 'partial result',
      attempt_id: claimed.attempt_id!,
    })
    expect(updated.status).toBe('in_progress')
    expect(updated.output).toBe('partial result')
  })
})
