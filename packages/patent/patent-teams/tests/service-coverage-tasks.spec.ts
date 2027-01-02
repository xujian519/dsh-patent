import type { Agent } from '@deepseek-ai/dsh-agent'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readArchivedTeam } from '../src/state.ts'
import { backfillMemberId, fakeAgent, makeService } from './support/service-harness.ts'

describe('coverage completion: tasks and deletion', () => {
  it('leaves completed tasks untouched when deleting a member', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    h.agents.set('member-1', { ...fakeAgent('member-1', h.workspace), status: 'working' } as unknown as Agent)
    await h.ctx.patentTeams.createTask(captain, { subject: 'done', assignee: 'alice' })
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
      output: 'finished',
      attempt_id: claimed.attempt_id!,
    })
    await h.ctx.patentTeams.delete(captain, new AbortController().signal)
    const archived = await readArchivedTeam(join(h.workspace, h.stateDir), 'alpha')
    expect(archived?.tasks[0]!.status).toBe('completed')
  })

  it('renders pending, claimed, and output-carrying tasks in status', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    // Keep the member busy so the shared scheduler does not auto-claim tasks
    // between the createTask calls; the test controls claiming itself.
    await backfillMemberId(h, 'alpha', 'alice', 'member-1')
    h.agents.set('member-1', { ...fakeAgent('member-1', h.workspace), status: 'working' } as unknown as Agent)
    await h.ctx.patentTeams.createTask(captain, { subject: 'open', description: 'unclaimed work' })
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    const claimed = await h.ctx.patentTeams.claimTask(captain, { task_id: 't2', assignee: 'alice' })
    const alice = fakeAgent('member-1', h.workspace)
    await h.ctx.patentTeams.updateTask(alice, {
      task_id: 't2',
      status: 'in_progress',
      attempt_id: claimed.attempt_id!,
    })
    const status = await h.ctx.patentTeams.status(captain)
    const open = status.tasks.find(task => task.id === 't1')
    const workTask = status.tasks.find(task => task.id === 't2')
    expect(open?.assignee).toBe('')
    expect(open?.attempt).toBe(0)
    expect(open?.attempt_id).toBe('')
    expect(workTask?.assignee).toBe('alice')
    expect(workTask?.attempt_id).not.toBe('')
    expect(workTask?.status).toBe('in_progress')
  })

  it('renders a completed task with its output in status', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    h.agents.set('member-1', { ...fakeAgent('member-1', h.workspace), status: 'working' } as unknown as Agent)
    await h.ctx.patentTeams.createTask(captain, { subject: 'done', assignee: 'alice' })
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
      output: 'finished',
      attempt_id: claimed.attempt_id!,
    })
    const status = await h.ctx.patentTeams.status(captain)
    expect(status.tasks[0]!.status).toBe('completed')
    expect(status.tasks[0]!.output).toBe('finished')
  })

  it('omits empty member inboxes from status', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await backfillMemberId(h, 'alpha', 'alice', 'member-1')
    const alice = fakeAgent('member-1', h.workspace)
    const status = await h.ctx.patentTeams.status(alice)
    expect(status.member_inboxes).toEqual({})
  })

  it('caps mailbox warnings at ten', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    const inboxDir = join(h.workspace, h.stateDir, 'alpha', 'inbox')
    const lines = Array.from({ length: 12 }, (_, index) => `{broken-${index}}`)
    await writeFile(join(inboxDir, 'captain.jsonl'), lines.join('\n'))
    const status = await h.ctx.patentTeams.status(captain)
    expect(status.mailbox_warning_count).toBe(12)
    expect(status.mailbox_warnings).toHaveLength(10)
  })

  it('revokes in-flight member tasks on delete', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
    await h.ctx.patentTeams.claimTask(captain, { task_id: 't1', assignee: 'alice' })
    h.agents.set('member-1', fakeAgent('member-1', h.workspace))
    const result = await h.ctx.patentTeams.delete(captain, new AbortController().signal)
    expect(result.deleted).toBe(true)
    const archived = await readArchivedTeam(join(h.workspace, h.stateDir), 'alpha')
    expect(archived?.tasks[0]!.status).toBe('claimed')
    expect(archived?.tasks[0]!.assignee).toBe('alice')
    expect(archived?.tasks[0]!.attemptId).toBeUndefined()
    expect(archived?.members[0]!.status).toBe('removed')
  })

  it('passes memberMaxDepth through to member runtime', async () => {
    const h = await makeService({ memberMaxDepth: 2 })
    const captain = fakeAgent('captain-1', h.workspace)
    await h.ctx.patentTeams.create(captain, 'Alpha')
    const member = await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
    expect(member.status).toBe('idle')
  })
})
