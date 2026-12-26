/**
 * `patent-oas` 交付物的法条引用覆盖观测:进记录、不进分数。
 *
 * 为什么只到「引用」为止:通知书断言了哪些法条、答复是否点名了同一条,这是确定性的文本事实;
 * 答复有没有实质回应、法律适用是否正确,不是正则能判的。本模块只回答前者,字段名统一用
 * 「法条引用覆盖 / citation coverage」与「引用精确度 / citation precision」——只引用法条而不
 * 实质答复时 coverage 同样可以是 1,所以这两个读数不得改称 answer coverage、法律正确率或
 * 合规通过率,也不得替代 LLM judge 与人工法律审查。
 *
 * 口径:断言的种类来自 `parseOfficeAction` 的 `rejectionTypes` 经 `GROUND_TO_STATUTE` 映射;
 * 引用来自 `extractLawReferences` 的 `law-article`,统一成 `A<article>[.<paragraph>]`。
 * `formal`、`other`、未映射标签与空断言进入 `unverifiedGrounds`,不折算成覆盖率分母。
 * 裸写 `22.3` 不归一,只列入 `unrecognized` 并注明歧义。
 *
 * @module
 */

import { GROUND_TO_STATUTE, parseOfficeAction } from '@deepseek-ai/dsh-patent-core'
import {
  extractLawReferences,
  scanUnrecognizedCitations,
  type LawReference,
} from '@deepseek-ai/dsh-patent-law'

/** 法条引用覆盖观测。 */
export interface StatuteObservation {
  /** 通知书断言、且能映射到具体专利法条款的 canonical id,升序去重。 */
  asserted: string[]
  /** 答复中点名的专利法条款 canonical id,升序去重。 */
  cited: string[]
  /** `|asserted ∩ cited| / |asserted|`;`asserted` 为空时省略。 */
  coverage?: number
  /** `|asserted ∩ cited| / |cited|`;`cited` 为空时省略,不写 1。 */
  precision?: number
  /** 断言了但答复未点名的条款。 */
  missing: string[]
  /** 答复点名、但通知书未断言的条款;合理补充的法条只作观测,不判错。 */
  unasserted: string[]
  /** 扫描器未识别的引用片段,以及裸写条款号的歧义观测。 */
  unrecognized: string[]
  /** 无法映射到具体条款的驳回类型标签;通知书未识别出任何驳回类型时是 `['未识别驳回类型']`。 */
  unverifiedGrounds: string[]
  /** 通知书至少有一个可映射的断言条款。 */
  assessed: boolean
}

/** `roundOfficeActionText` 需要的最小金标信息;`GoldCase` 结构上满足它。 */
export interface StatuteRoundSource {
  /** case id,用于失败诊断。 */
  caseId: string
  /** 第 1 轮公开任务文本。 */
  statement: string
  /** 后续轮次新增的公开审查意见。 */
  rounds?: readonly {
    /** 轮次,从 2 起。 */
    round: number
    /** 该轮新增的审查意见文本。 */
    statement: string
  }[]
}

/** 首轮任务文本中审查意见段的起始标记。 */
const NOTICE_START = '【审查意见】'

/** 首轮任务文本中审查意见段的结束标记;缺这个标记时取到文本末尾。 */
const NOTICE_END = '【要求】'

/**
 * 取某一轮应交给 `parseOfficeAction` 的通知书正文。
 *
 * 第 1 轮的任务文本还带着申请概况与作答要求,只截取【审查意见】段,免得要求里的词被算成
 * 驳回类型。第 2 轮起,该轮「新增的」审查意见就是该轮的通知书;累积任务文本里重放的旧
 * 通知书不参与本轮断言口径。
 *
 * @param goldCase - 金标 case。
 * @param round - 轮次,1 起。
 * @returns 该轮的通知书正文。
 */
export function roundOfficeActionText(goldCase: StatuteRoundSource, round: number): string {
  if (!Number.isInteger(round) || round < 1) {
    throw new Error(`case "${goldCase.caseId}": 轮次必须是正整数,得到 ${round}`)
  }
  if (round === 1) return firstRoundNotice(goldCase.statement)
  const extra = goldCase.rounds?.find(entry => entry.round === round)
  if (extra === undefined) throw new Error(`case "${goldCase.caseId}" 没有第 ${round} 轮审查意见`)
  return extra.statement
}

/**
 * 截出首轮任务文本里的审查意见段。
 *
 * @param statement - 首轮公开任务文本。
 * @returns 审查意见段;文本没有该标记时整段返回。
 */
function firstRoundNotice(statement: string): string {
  const start = statement.indexOf(NOTICE_START)
  if (start < 0) return statement
  const bodyStart = start + NOTICE_START.length
  const end = statement.indexOf(NOTICE_END, bodyStart)
  return statement.slice(bodyStart, end < 0 ? undefined : end)
}

/**
 * 把一条已识别的引用归一成断言口径的 canonical id。
 *
 * 只收《专利法》的条;其他法规与审查指南不在 `GROUND_TO_STATUTE` 的断言词汇里,混进分母
 * 会制造虚假的精确度。条号必须带款号才算命中:只写「第22条」不足以断言第3款。
 *
 * @param reference - `extractLawReferences` 的结果。
 * @returns `A<article>[.<paragraph>]`;不属于本口径时为 `undefined`。
 */
function canonicalStatute(reference: LawReference): string | undefined {
  if (reference.kind !== 'law-article' || reference.law !== '专利法' || reference.amendment !== undefined) return undefined
  return reference.paragraph === undefined
    ? `A${reference.article}`
    : `A${reference.article}.${reference.paragraph}`
}

/**
 * 裸写条款号的观测模式。
 *
 * 只覆盖断言词汇里有款号的两条法条(22、26):`22.3` 这类写法正是 `A22.3` 被剥掉前缀后的
 * 形态,扫描器不认它。范围刻意收窄——把任意小数都当条款候选会把技术数值刷成噪声。命中的
 * 片段只进 `unrecognized` 标注歧义,不进 `cited`,因此不影响覆盖率与精确度。
 */
const BARE_STATUTE = /(?<![0-9A-Za-z.])(?:22|26)\.[1-4](?![0-9A-Za-z.一-鿿])/gu

/**
 * 收集裸写条款号的歧义观测。
 *
 * @param text - 答复正文。
 * @returns 去重后的歧义片段,每个片段注明未归一。
 */
function bareStatuteCandidates(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(BARE_STATUTE), match => `${match[0]}(裸写,未归一)`))]
}

/**
 * 观测一份交付物的法条引用覆盖。
 *
 * 不调用模型、不设阈值:输出只描述断言与引用的集合关系。
 *
 * @param input - 交付物正文与该轮通知书正文。
 * @returns 集合与比例;空分母对应的比例省略。
 */
export function observeStatutes(input: {
  /** 答复交付物正文。 */
  deliverable: string
  /** 该轮通知书正文,由 {@link roundOfficeActionText} 取得。 */
  officeActionText: string
}): StatuteObservation {
  const parsed = parseOfficeAction(input.officeActionText)
  const asserted = new Set<string>()
  const unverifiedGrounds: string[] = []
  for (const ground of parsed.rejectionTypes) {
    const statute = GROUND_TO_STATUTE.get(ground)
    if (statute === undefined) {
      unverifiedGrounds.push(ground)
      continue
    }
    asserted.add(statute)
  }
  if (parsed.rejectionTypes.length === 0) unverifiedGrounds.push('未识别驳回类型')

  const references = extractLawReferences(input.deliverable)
  const cited = new Set<string>()
  for (const reference of references) {
    const canonical = canonicalStatute(reference)
    if (canonical !== undefined) cited.add(canonical)
  }

  const unrecognized = [...new Set([
    ...scanUnrecognizedCitations(input.deliverable, references),
    ...bareStatuteCandidates(input.deliverable),
  ])]
  const assertedList = [...asserted].sort()
  const citedList = [...cited].sort()
  const missing = assertedList.filter(statute => !cited.has(statute))
  const overlap = assertedList.length - missing.length
  const assessed = assertedList.length > 0
  return {
    asserted: assertedList,
    cited: citedList,
    ...assessed ? { coverage: overlap / assertedList.length } : {},
    ...citedList.length > 0 ? { precision: overlap / citedList.length } : {},
    missing,
    unasserted: citedList.filter(statute => !asserted.has(statute)),
    unrecognized,
    unverifiedGrounds,
    assessed,
  }
}
