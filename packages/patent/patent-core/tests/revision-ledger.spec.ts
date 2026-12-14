import { describe, expect, it } from 'vitest'
import {
  PRIOR_FINDINGS_LIMIT,
  REVISION_LEDGER_ROUNDS_KEY,
  draftReviewActionableFindings,
  draftReviewFindingId,
  draftReviewFindingLocator,
  groupPriorFindings,
  listedPriorFindingIds,
  readLedgerRounds,
  reconcileDraftReviewLedger,
  type DraftReviewLedgerRound,
} from '../src/draft-review/findings.ts'
import type { DraftReviewDispute } from '../src/draft-review/types.ts'
import { RevisionLedgerHandler, revisionLedgerAtom } from '../src/atoms/handlers/builtin/revision-ledger.ts'

/** 构造一条争议点。 */
function dispute(overrides: Partial<DraftReviewDispute> = {}): DraftReviewDispute {
  return {
    category: 'enablement',
    provision: '专利法第26条第3款',
    recommendation: 'add-embodiment',
    ...overrides,
  }
}

/** 构造一条账本处置。 */
function disposition(
  findingId: string,
  outcome: 'resolved' | 'dismissed',
  round: number,
  extra: { reason?: 'not-a-defect' | 'beyond-scope' | 'client-strategy' | 'evidence-insufficient'; note?: string } = {},
) {
  return { findingId, outcome, round, ...extra }
}

describe('draft-review finding 稳定 id', () => {
  it('定位优先权项号，其次特征号，都缺时按全篇', () => {
    expect(draftReviewFindingId(dispute({ claimNumber: 1 }))).toBe('draft-review:enablement:claim1')
    expect(draftReviewFindingId(dispute({ featureId: 'C1F2' }))).toBe('draft-review:enablement:feat-C1F2')
    expect(draftReviewFindingId(dispute({ claimNumber: 2, featureId: 'C1F2' }))).toBe('draft-review:enablement:claim2')
    expect(draftReviewFindingId(dispute())).toBe('draft-review:enablement:doc')
  })

  it('anchor 措辞不影响 id：同一问题跨轮判同一条', () => {
    const first = draftReviewFindingId(dispute({ claimNumber: 1, anchor: '输出步骤由控制器完成。' }))
    const second = draftReviewFindingId(dispute({ claimNumber: 1, anchor: '所述输出步骤由控制器执行' }))
    expect(first).toBe(second)
  })

  it('人可读定位与 finding id 同源', () => {
    expect(draftReviewFindingLocator(dispute({ claimNumber: 3 }))).toBe('权利要求 3')
    expect(draftReviewFindingLocator(dispute({ featureId: 'F1' }))).toBe('特征 F1')
    expect(draftReviewFindingLocator(dispute())).toBe('全篇')
  })

  it('可执行过滤只剔除 none', () => {
    const actionable = draftReviewActionableFindings([
      dispute(),
      dispute({ recommendation: 'none', category: 'clarity' }),
    ])
    expect(actionable).toHaveLength(1)
    expect(actionable[0]?.category).toBe('enablement')
  })
})

describe('账本读取与折叠', () => {
  it('非数组值安全回落为空', () => {
    expect(readLedgerRounds(undefined)).toEqual([])
    expect(readLedgerRounds('not-an-array')).toEqual([])
    expect(readLedgerRounds([{ round: 1, findings: [] }])).toHaveLength(1)
  })

  it('保留结构合法的轮次并去除未知字段', () => {
    const finding = {
      category: 'enablement',
      provision: '专利法第26条第3款',
      recommendation: 'add-embodiment',
      claimNumber: 1,
      featureId: 'C1F1',
      anchor: '输出步骤由控制器完成。',
    }
    const rounds = readLedgerRounds([{
      round: 1,
      findings: [{ ...finding, extra: true }],
      dispositions: [{
        findingId: 'draft-review:enablement:claim1',
        outcome: 'dismissed',
        round: 2,
        reason: 'not-a-defect',
        note: '非缺陷',
        extra: 1,
      }, {
        findingId: 'draft-review:enablement:doc',
        outcome: 'resolved',
        round: 2,
      }],
      ignored: 'x',
    }, {
      round: 2,
      findings: [],
    }])
    expect(rounds).toEqual([
      {
        round: 1,
        findings: [finding],
        dispositions: [{
          findingId: 'draft-review:enablement:claim1',
          outcome: 'dismissed',
          round: 2,
          reason: 'not-a-defect',
          note: '非缺陷',
        }, {
          findingId: 'draft-review:enablement:doc',
          outcome: 'resolved',
          round: 2,
        }],
      },
      { round: 2, findings: [] },
    ])
  })

  it('接受只含必填字段的争议点与空处置列表', () => {
    expect(readLedgerRounds([{
      round: 1,
      findings: [{
        category: 'unity',
        provision: '专利法第31条第1款',
        recommendation: 'split-unity',
      }],
      dispositions: [],
    }])).toEqual([{
      round: 1,
      findings: [{
        category: 'unity',
        provision: '专利法第31条第1款',
        recommendation: 'split-unity',
      }],
      dispositions: [],
    }])
  })

  it('逐项拒绝结构损坏的轮次，不抛 TypeError 且保留合法轮次', () => {
    const finding = {
      category: 'enablement',
      provision: '专利法第26条第3款',
      recommendation: 'add-embodiment',
    }
    const disposition = {
      findingId: 'draft-review:enablement:doc',
      outcome: 'resolved',
      round: 2,
    }
    const badRounds: unknown[] = [
      null,
      'round-1',
      [],
      { round: 0, findings: [] },
      { round: 1.5, findings: [] },
      { round: '1', findings: [] },
      { round: 1 },
      { round: 1, findings: 'not-an-array' },
      { round: 1, findings: [null] },
      { round: 1, findings: [{ ...finding, category: 'bogus' }] },
      { round: 1, findings: [{ ...finding, category: 42 }] },
      { round: 1, findings: [{ ...finding, recommendation: 'bogus' }] },
      { round: 1, findings: [{ ...finding, recommendation: 42 }] },
      { round: 1, findings: [{ ...finding, provision: '' }] },
      { round: 1, findings: [{ ...finding, provision: 1 }] },
      { round: 1, findings: [{ ...finding, claimNumber: 0 }] },
      { round: 1, findings: [{ ...finding, claimNumber: 1.5 }] },
      { round: 1, findings: [{ ...finding, claimNumber: '1' }] },
      { round: 1, findings: [{ ...finding, featureId: '' }] },
      { round: 1, findings: [{ ...finding, featureId: 1 }] },
      { round: 1, findings: [{ ...finding, anchor: ' ' }] },
      { round: 1, findings: [{ ...finding, anchor: 1 }] },
      { round: 1, findings: [], dispositions: 'not-an-array' },
      { round: 1, findings: [], dispositions: [null] },
      { round: 1, findings: [], dispositions: [{ ...disposition, findingId: '' }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, findingId: 1 }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, outcome: 'maybe' }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, round: 0 }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, round: 1.5 }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, round: '2' }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, reason: 'bogus' }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, reason: 42 }] },
      { round: 1, findings: [], dispositions: [{ ...disposition, note: 42 }] },
    ]
    expect(readLedgerRounds(badRounds)).toEqual([])
    expect(readLedgerRounds([null, { round: 2, findings: [] }])).toEqual([{ round: 2, findings: [] }])
  })

  it('空账本折叠为零计数', () => {
    const summary = reconcileDraftReviewLedger([])
    expect(summary).toMatchObject({ roundCount: 0, lastRound: 0, resolved: 0, persisting: 0, introduced: 0 })
    expect(summary.entries).toEqual([])
  })

  it('首轮标记、末轮消失记已销账', () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      { round: 2, findings: [] },
    ]
    const summary = reconcileDraftReviewLedger(rounds)
    expect(summary.roundCount).toBe(2)
    expect(summary.lastRound).toBe(2)
    expect(summary.entries).toHaveLength(1)
    expect(summary.entries[0]).toMatchObject({
      findingId: 'draft-review:enablement:claim1',
      firstRound: 1,
      lastSeenRound: 1,
      persisting: false,
    })
    expect(summary.resolved).toBe(1)
    expect(summary.persisting).toBe(0)
    expect(summary).toMatchObject({ fixed: 0, dismissed: 0, unclassified: 1 })
  })

  it('末轮仍在记仍存在；仅末轮新出现的另记新增', () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      {
        round: 2,
        findings: [
          dispute({ claimNumber: 1 }),
          dispute({ category: 'clarity', provision: '专利法第26条第4款', recommendation: 'clarify-term', claimNumber: 2 }),
        ],
      },
    ]
    const summary = reconcileDraftReviewLedger(rounds)
    expect(summary.persisting).toBe(2)
    expect(summary.introduced).toBe(1)
    expect(summary.resolved).toBe(0)
    const unity = summary.entries.find(entry => entry.findingId === 'draft-review:clarity:claim2')
    expect(unity).toMatchObject({ firstRound: 2, lastSeenRound: 2, persisting: true })
  })
})

describe('销账处置折叠', () => {
  const findingId = 'draft-review:enablement:claim1'

  it('合法 resolved 记已修复，resolved = fixed + dismissed + unclassified', () => {
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      { round: 2, findings: [], dispositions: [disposition(findingId, 'resolved', 2, { note: '已补实施例' })] },
    ])
    expect(summary).toMatchObject({ resolved: 1, persisting: 0, fixed: 1, dismissed: 0, unclassified: 0 })
    expect(summary.entries[0]?.clearance).toEqual({ outcome: 'resolved', round: 2, note: '已补实施例' })
    expect(summary.fixed + summary.dismissed + summary.unclassified).toBe(summary.resolved)
  })

  it('合法 dismissed 记已驳回并保留 lastDismissal', () => {
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      { round: 2, findings: [], dispositions: [disposition(findingId, 'dismissed', 2, { reason: 'not-a-defect' })] },
    ])
    expect(summary).toMatchObject({ fixed: 0, dismissed: 1, unclassified: 0 })
    const entry = summary.entries[0]
    expect(entry?.clearance).toMatchObject({ outcome: 'dismissed', round: 2, reason: 'not-a-defect' })
    expect(entry?.lastDismissal).toMatchObject({ round: 2, outcome: 'dismissed' })
  })

  it('没有 disposition 的消失条目记未分类销账，不默认已修复', () => {
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      { round: 2, findings: [] },
    ])
    expect(summary).toMatchObject({ fixed: 0, dismissed: 0, unclassified: 1 })
    expect(summary.entries[0]?.clearance).toMatchObject({ outcome: 'unclassified', round: 2 })
  })

  it('驳回后复现：仍为 persisting，删除 clearance，保留 lastDismissal 轮次', () => {
    const finding = dispute({ claimNumber: 1 })
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [finding] },
      { round: 2, findings: [], dispositions: [disposition(findingId, 'dismissed', 2, { reason: 'beyond-scope' })] },
      { round: 3, findings: [finding] },
    ])
    expect(summary).toMatchObject({ persisting: 1, resolved: 0, fixed: 0, dismissed: 0, unclassified: 0 })
    expect(summary.entries[0]?.clearance).toBeUndefined()
    expect(summary.entries[0]?.lastDismissal).toMatchObject({ round: 2, outcome: 'dismissed' })
  })

  it('同一轮仍可执行的 finding 上的处置被防御性忽略', () => {
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      {
        round: 2,
        findings: [dispute({ claimNumber: 1 })],
        dispositions: [disposition(findingId, 'resolved', 2)],
      },
    ])
    expect(summary.persisting).toBe(1)
    expect(summary.entries[0]?.clearance).toBeUndefined()
  })

  it('全驳回：resolved = dismissed，fixed 为 0，不读成已修复', () => {
    const summary = reconcileDraftReviewLedger([
      { round: 1, findings: [dispute({ claimNumber: 1 }), dispute({ claimNumber: 2 })] },
      {
        round: 2,
        findings: [],
        dispositions: [
          disposition('draft-review:enablement:claim1', 'dismissed', 2, { reason: 'not-a-defect' }),
          disposition('draft-review:enablement:claim2', 'dismissed', 2, { reason: 'client-strategy' }),
        ],
      },
    ])
    expect(summary).toMatchObject({ resolved: 2, persisting: 0, fixed: 0, dismissed: 2, unclassified: 0 })
  })

  it('同一 finding id 的多条 dispute 在复核清单中合并且只列一次', () => {
    const first = dispute({ claimNumber: 1, anchor: '输出步骤由控制器完成。' })
    const second = dispute({ claimNumber: 1, anchor: '所述输出步骤由控制器执行' })
    const { groups, omittedFindings } = groupPriorFindings([first, second])
    expect(groups).toEqual([{ findingId, dispute: first, count: 2 }])
    expect(omittedFindings).toBe(0)
    expect(listedPriorFindingIds([first, second])).toEqual([findingId])
  })

  it('超过上限的清单只列前 N 条并报告未列示数', () => {
    const findings = Array.from({ length: PRIOR_FINDINGS_LIMIT + 2 }, (_unused, index) => dispute({ claimNumber: index + 1 }))
    const { groups, omittedFindings } = groupPriorFindings(findings)
    expect(groups).toHaveLength(PRIOR_FINDINGS_LIMIT)
    expect(omittedFindings).toBe(2)
    expect(listedPriorFindingIds(findings)).toHaveLength(PRIOR_FINDINGS_LIMIT)
  })

  it('同一 finding id 超过上限时仍列出该组并保留可处置 id', () => {
    const findings = Array.from({ length: PRIOR_FINDINGS_LIMIT + 1 }, () => dispute({ claimNumber: 1 }))
    const { groups, omittedFindings } = groupPriorFindings(findings)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.count).toBe(PRIOR_FINDINGS_LIMIT + 1)
    expect(omittedFindings).toBe(0)
    expect(listedPriorFindingIds(findings)).toEqual([findingId])
  })
})

describe('revision-ledger 原子', () => {
  it('契约：gate 类，只读账本键，输出三键', () => {
    expect(revisionLedgerAtom.category).toBe('gate')
    expect(revisionLedgerAtom.usesModel).toBeUndefined()
    expect(revisionLedgerAtom.inputSchema).toEqual([REVISION_LEDGER_ROUNDS_KEY])
    expect(revisionLedgerAtom.outputSchema).toEqual([
      'revision_ledger_summary',
      'revision_ledger_report',
      'revision_ledger_reconciliation',
    ])
  })

  it('无轮次记录时报告未执行修订闭环', async () => {
    const out = await new RevisionLedgerHandler().execute({ state: {} })
    expect(out.revision_ledger_report).toContain('无 draft-review 轮次记录')
    expect(out.revision_ledger_reconciliation).toMatchObject({ roundCount: 0 })
  })

  it('首轮即通过：汇总记通过，报告说明无争议点', async () => {
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: [{ round: 1, findings: [] }] },
    })
    expect(out.revision_ledger_summary).toContain('修订对账通过（1 轮审查）')
    expect(out.revision_ledger_report).toContain('首轮审查即通过')
  })

  it('混合轮次：逐条矩阵区分仍存在与已销账', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 }), dispute({ category: 'unity', provision: '专利法第31条第1款', recommendation: 'split-unity' })] },
      { round: 2, findings: [dispute({ claimNumber: 1 })] },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    const summary = out.revision_ledger_reconciliation as ReturnType<typeof reconcileDraftReviewLedger>
    expect(summary).toMatchObject({ roundCount: 2, persisting: 1, resolved: 1, introduced: 0 })
    expect(out.revision_ledger_summary).toContain('修订对账未清账（2 轮审查）')
    expect(out.revision_ledger_summary).toContain('共 2 项曾标记，模型确认修复 0 项、模型驳回 0 项、未分类销账 1 项，仍存在 1 项')
    expect(out.revision_ledger_summary).toContain('本轮新增 0 项')
    expect(out.revision_ledger_report).toContain('- draft-review:enablement:claim1（专利法第26条第3款，权利要求 1）：仍存在')
    expect(out.revision_ledger_report).toContain('- draft-review:unity:doc（专利法第31条第1款，全篇）：未分类销账')
    expect(out.revision_ledger_report).toContain('模型处置不等于人工复核')
  })

  it('全部由模型确认修复时汇总记通过', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      {
        round: 2,
        findings: [],
        dispositions: [disposition('draft-review:enablement:claim1', 'resolved', 2, { note: '已补实施例' })],
      },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toBe('修订对账通过（2 轮审查）：曾标记 1 项；模型确认修复 1 项。')
  })

  it('合法处置写进 summary 与报告：已修复与模型驳回', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 }), dispute({ claimNumber: 2 })] },
      {
        round: 2,
        findings: [],
        dispositions: [
          disposition('draft-review:enablement:claim1', 'resolved', 2, { note: '已补实施例1' }),
          disposition('draft-review:enablement:claim2', 'dismissed', 2, { reason: 'not-a-defect' }),
        ],
      },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('修订对账待人工确认')
    expect(out.revision_ledger_summary).toContain('模型确认修复 1 项、模型驳回 1 项、未分类销账 0 项')
    expect(out.revision_ledger_report).toContain('已修复（模型确认，第 2 轮）；说明：已补实施例1')
    expect(out.revision_ledger_report).toContain('已驳回（模型判定，第 2 轮；理由：不构成缺陷）')
  })

  it('旧轮次驳回缺 reason 时报告给兼容判词', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      {
        round: 2,
        findings: [],
        dispositions: [{ findingId: 'draft-review:enablement:claim1', outcome: 'dismissed', round: 2 }],
      },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_report).toContain('理由：未注明')
  })

  it('驳回后复现写进 summary 与逐条报告', async () => {
    const finding = dispute({ claimNumber: 1 })
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [finding] },
      {
        round: 2,
        findings: [],
        dispositions: [disposition('draft-review:enablement:claim1', 'dismissed', 2, { reason: 'beyond-scope' })],
      },
      { round: 3, findings: [finding] },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('复现 1 项')
    expect(out.revision_ledger_summary).toContain('第 2 轮被模型驳回')
    expect(out.revision_ledger_report).toContain('仍存在（第 1 轮标记，末轮仍未解决）；曾在第 2 轮被模型驳回，后复现')
  })

  it('复现超过 3 项时摘要只列前三项并汇总其余', async () => {
    const findings = [1, 2, 3, 4].map(claimNumber => dispute({ claimNumber }))
    const dismissed = findings.map(finding => disposition(draftReviewFindingId(finding), 'dismissed', 2, { reason: 'not-a-defect' }))
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings },
      { round: 2, findings: [], dispositions: dismissed },
      { round: 3, findings },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('复现 4 项')
    expect(out.revision_ledger_summary).toContain('等 4 项')
  })

  it('全驳回不会被读成已全部销账', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 }), dispute({ claimNumber: 2 })] },
      {
        round: 2,
        findings: [],
        dispositions: [
          disposition('draft-review:enablement:claim1', 'dismissed', 2, { reason: 'not-a-defect' }),
          disposition('draft-review:enablement:claim2', 'dismissed', 2, { reason: 'client-strategy' }),
        ],
      },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('修订对账待人工确认')
    expect(out.revision_ledger_summary).toContain('模型确认修复 0 项、模型驳回 2 项、未分类销账 0 项')
    expect(out.revision_ledger_summary).not.toContain('已全部销账')
  })

  it('全部未分类销账时待人工确认，不读成通过', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [dispute({ claimNumber: 1 })] },
      { round: 2, findings: [] },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('修订对账待人工确认')
    expect(out.revision_ledger_summary).toContain('模型确认修复 0 项、模型驳回 0 项、未分类销账 1 项')
    expect(out.revision_ledger_summary).not.toContain('修订对账通过')
  })

  it('修订过程新增的条目单独计入汇总文本', async () => {
    const rounds: DraftReviewLedgerRound[] = [
      { round: 1, findings: [] },
      { round: 2, findings: [dispute({ claimNumber: 1 })] },
    ]
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: rounds },
    })
    expect(out.revision_ledger_summary).toContain('共 1 项曾标记，模型确认修复 0 项、模型驳回 0 项、未分类销账 0 项，仍存在 1 项，其中本轮新增 1 项')
  })

  it('非法账本值安全降级为空记录', async () => {
    const out = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: 'corrupted' },
    })
    expect(out.revision_ledger_report).toContain('无 draft-review 轮次记录')
    const malformed = await new RevisionLedgerHandler().execute({
      state: { [REVISION_LEDGER_ROUNDS_KEY]: [null, { round: 1, findings: 'oops' }] },
    })
    expect(malformed.revision_ledger_report).toContain('无 draft-review 轮次记录')
  })
})
