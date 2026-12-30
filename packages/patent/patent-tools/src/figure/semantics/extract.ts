/**
 * 从说明书正文抽取案件级部件与关系。
 *
 * 输入是说明书 Markdown；段落定位复用 `specificationParagraphs`，
 * 部件标记复用 `extractNameNumeralPairMatches`。每个对象都带可重读的
 * `EvidenceRef`（原文句子、五部分定位、文档摘要与来源引用）；不能附带非空原文的
 * 候选不进入结果，而是写成 `unsupported` 事项（无章节、无标号、标号同名冲突）。
 *
 * 抽取是确定性的第一遍：同一标号只保留首次出现的名称，同一部件在不同章节的
 * 出现合并证据；关系只在同一句恰好提到两个不同部件且命中一个未被否定的关系动词时生成，
 * 被动句（由/被/受）与容器在后的包含句按语义角色定向，否定与撤回不生成正向关系。
 * 含三个以上部件的句子不猜测关系，留给语义审批。
 * @module @deepseek-ai/dsh-patent-tools/figure/semantics/extract
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import {
  SPEC_PART_HEADINGS,
  SPEC_PART_ORDER,
  extractNameNumeralPairMatches,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  Component,
  ComponentId,
  EvidenceBase,
  PdirIssue,
  Relation,
  RelationId,
  RelationKind,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { specificationParagraphs } from './paragraphs.ts'
import type { SpecParagraph } from './paragraphs.ts'

/** 一次语义抽取的输入。 */
export type FigureSemanticsSource = {
  /** 说明书 Markdown 全文。 */
  readonly specification: string
  /** 可重读来源引用；缺省 `case:specification`。 */
  readonly sourceRef?: string
}

/** 抽取结果：案件级部件、关系与未能建立证据的事项。 */
export type FigureSemanticsExtraction = {
  readonly components: readonly Component[]
  readonly relations: readonly Relation[]
  readonly issues: readonly PdirIssue[]
}

/** 抽取过程中的可变部件。 */
type PendingComponent = {
  readonly id: ComponentId
  readonly numeral: string
  readonly name: string
  readonly evidence: SpecificationEvidence[]
}

/** 抽取过程中的可变关系。 */
type PendingRelation = {
  readonly id: RelationId
  readonly source: ComponentId
  readonly target: ComponentId
  readonly kind: RelationKind
  readonly direction: Relation['direction']
  readonly evidence: SpecificationEvidence[]
}

/** 本模块只产生说明书正文证据；该分支必带 `paragraph`。 */
type SpecificationEvidence = EvidenceBase & {
  readonly source: 'specification'
  readonly paragraph: string
}

/** 关系动词到权威关系类别的映射；顺序即优先级。 */
const RELATION_RULES: readonly { readonly kind: RelationKind; readonly pattern: RegExp }[] = [
  { kind: 'electrical', pattern: /电(?:性|气)?连接|电连/u },
  { kind: 'connects', pattern: /转动连接|固定连接|螺纹连接|焊接|铰接|粘接|连接|相连|连通|固定/u },
  { kind: 'drives', pattern: /驱动|带动|传动/u },
  { kind: 'supports', pattern: /支撑|支承|承载|托住/u },
  { kind: 'slides', pattern: /滑动|滑设|可滑动/u },
  { kind: 'rotates', pattern: /旋转|绕.{0,8}转动|可转动/u },
  { kind: 'coaxial', pattern: /同轴/u },
  { kind: 'adjacent', pattern: /相邻|抵靠|贴合|靠近/u },
  { kind: 'contains', pattern: /包括|包含|设有|具有|装有|容纳|设于/u },
  { kind: 'message', pattern: /消息|请求|响应/u },
  { kind: 'control_flow', pattern: /控制|触发|调度/u },
  { kind: 'data_flow', pattern: /数据|信号|发送|传输|输出(?:至|到)/u },
]

/** 空间上对称的关系不按文本先后定向。 */
const UNDIRECTED_KINDS: ReadonlySet<RelationKind> = new Set(['connects', 'electrical', 'coaxial', 'adjacent'])

/** 「不可…地」修饰动词本身，不构成对关系动词的否定。 */
const IGNORED_NEGATION = /不可[\u4e00-\u9fff]{1,8}地/gu

/** 关系分句内的否定词；排除「不同」「不锈钢」等修饰用语与「未来」。 */
const NEGATION_TOKEN = /并未|没有|并非|不直接|不得|不能|未(?!来)|不(?!同|锈|透|平|断|仅|但|过|管|论|等)/gu

/** 关系动词后的撤回措辞也否定该关系。 */
const WITHDRAWAL = /^\s*(?:关系|连接)?\s*(?:不成立|不存在|不构成|不生效)/u

/** `由/被/受` 位于第一个部件之后、第二个部件名称之前时表示被动语态。 */
const PASSIVE_MARKER = /[由被受]/u

/** 句中一次关系动词匹配。 */
type RelationVerbMatch = {
  readonly kind: RelationKind
  readonly start: number
  readonly end: number
  readonly text: string
}

/** 按文本顺序定位的部件出现；记录标号结尾与名称起始用于被动/否定语境判断。 */
type ResolvedComponentRef = {
  readonly component: PendingComponent
  readonly end: number
  readonly nameStart: number
}

/** 关系的定向结果。 */
type DirectedRelation = {
  readonly source: PendingComponent
  readonly target: PendingComponent
  readonly direction: Relation['direction']
}

/**
 * 从说明书抽取部件与关系。
 * @param source - 说明书全文与可选来源引用。
 * @returns 案件级部件、关系与 `unsupported` 事项。
 */
export function extractFigureSemantics(source: FigureSemanticsSource): FigureSemanticsExtraction {
  const documentDigest = sha256Hex(source.specification)
  const sourceContent: SourceContentRef = {
    ref: source.sourceRef ?? 'case:specification',
    sha256: documentDigest,
    mediaType: 'text/plain',
  }
  const paragraphs = specificationParagraphs(source.specification)
  const issues: PdirIssue[] = []
  if (paragraphs.length === 0) {
    issues.push({
      code: 'unsupported',
      message: `说明书没有可识别的五部分章节（${SPEC_PART_ORDER.map(partId => SPEC_PART_HEADINGS[partId]).join('、')}），无法抽取部件与关系`,
      severity: 'blocking',
    })
    return { components: [], relations: [], issues }
  }

  const components = new Map<string, PendingComponent>()
  const conflicts = new Set<string>()
  for (const paragraph of paragraphs) {
    for (const sentence of sentencesOf(paragraph.text)) {
      for (const pair of extractNameNumeralPairMatches(sentence)) {
        const evidence = evidenceFor(sentence, paragraph, documentDigest, sourceContent)
        const existing = components.get(pair.numeral)
        if (existing === undefined) {
          components.set(pair.numeral, {
            id: brandString<ComponentId>(`component:${pair.numeral}`),
            numeral: pair.numeral,
            name: pair.name,
            evidence: [evidence],
          })
          continue
        }
        if (existing.name !== pair.name) {
          const key = `${pair.numeral}\u0000${existing.name}\u0000${pair.name}`
          if (!conflicts.has(key)) {
            conflicts.add(key)
            issues.push({
              code: 'unsupported',
              message: `标号 ${pair.numeral} 同时指称「${existing.name}」与「${pair.name}」（${evidence.paragraph}）；保留首次出现的名称`,
              severity: 'blocking',
              componentId: existing.id,
            })
          }
          continue
        }
        addEvidence(existing.evidence, evidence)
      }
    }
  }
  if (components.size === 0) {
    issues.push({
      code: 'unsupported',
      message: '说明书正文没有可定位的部件标记（如「壳体1」或「壳体（1）」）',
      severity: 'blocking',
    })
  }

  const relations = new Map<string, PendingRelation>()
  for (const paragraph of paragraphs) {
    for (const sentence of sentencesOf(paragraph.text)) {
      const resolved = resolveComponents(sentence, components)
      if (resolved === undefined) continue
      const match = chooseRelation(sentence, resolved)
      if (match === undefined) continue
      const directed = relationDirection(sentence, match, resolved)
      const key = relationKey(directed.source, directed.target, match.kind, directed.direction)
      const evidence = evidenceFor(sentence, paragraph, documentDigest, sourceContent)
      const existing = relations.get(key)
      if (existing !== undefined) {
        addEvidence(existing.evidence, evidence)
        continue
      }
      relations.set(key, {
        id: brandString<RelationId>(key),
        source: directed.source.id,
        target: directed.target.id,
        kind: match.kind,
        direction: directed.direction,
        evidence: [evidence],
      })
    }
  }

  return {
    components: [...components.values()].map(component => ({
      id: component.id,
      name: component.name,
      numeral: component.numeral,
      kind: 'structure',
      evidence: component.evidence,
    })),
    relations: [...relations.values()],
    issues,
  }
}

/**
 * 把一个段落切成句子；逗号、句末标点与换行都作为句界。
 *
 * 中文说明书常用逗号连接同一句里的两个分句（`壳体1内设有电机3，电机3驱动转轴4`），
 * 按分句切分才能让每个关系动词只绑定它自己的两个端点。
 * @param paragraph - 段落文本。
 * @returns 去掉首尾空白的非空句子。
 */
function sentencesOf(paragraph: string): string[] {
  return paragraph
    .split(/(?<=[。；;！？!?，,])|\n/u)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 0)
}

/**
 * 把句中出现的标号解析为已抽取部件，保留首次出现顺序并去重。
 * @param sentence - 句子文本。
 * @param components - 已抽取部件索引。
 * @returns 恰好两个不同部件时返回二元组；其余情况为 undefined。
 */
function resolveComponents(
  sentence: string,
  components: ReadonlyMap<string, PendingComponent>,
): readonly [ResolvedComponentRef, ResolvedComponentRef] | undefined {
  const resolved: ResolvedComponentRef[] = []
  for (const match of extractNameNumeralPairMatches(sentence)) {
    // 部件遍历先于关系遍历；同一句里的标号在上一遍都已登记。
    // oxlint-disable-next-line typescript/no-non-null-assertion -- 上一遍覆盖了同一批句子。
    const component = components.get(match.numeral)!
    if (resolved.some(item => item.component === component)) continue
    const numeral = /[0-9０-９]{1,4}/u.exec(sentence.slice(match.offset)) as RegExpExecArray
    const numeralStart = match.offset + numeral.index
    const prefix = sentence.slice(match.offset, numeralStart)
    resolved.push({
      component,
      end: numeralStart + numeral[0].length,
      nameStart: match.offset + prefix.lastIndexOf(match.name),
    })
  }
  if (resolved.length !== 2) return undefined
  return [resolved[0] as ResolvedComponentRef, resolved[1] as ResolvedComponentRef]
}

/**
 * 收集句子中某类关系的全部动词匹配。
 * @param sentence - 句子文本。
 * @param kind - 关系类别。
 * @param pattern - 该类别的动词模式。
 * @returns 按出现顺序排列的匹配。
 */
function verbMatchesOf(sentence: string, kind: RelationKind, pattern: RegExp): RelationVerbMatch[] {
  const matches: RelationVerbMatch[] = []
  const global = new RegExp(pattern.source, 'g')
  for (const match of sentence.matchAll(global)) {
    matches.push({ kind, start: match.index, end: match.index + match[0].length, text: match[0] })
  }
  return matches
}

/**
 * 取得句子命中且未被否定的首个关系动词；类别优先级沿用 RELATION_RULES 顺序。
 * @param sentence - 句子文本。
 * @param resolved - 句中的两个部件。
 * @returns 选中的关系动词；全部被否定或没有动词时为 undefined。
 */
function chooseRelation(
  sentence: string,
  resolved: readonly [ResolvedComponentRef, ResolvedComponentRef],
): RelationVerbMatch | undefined {
  const all = RELATION_RULES.flatMap(rule => verbMatchesOf(sentence, rule.kind, rule.pattern))
  for (const rule of RELATION_RULES) {
    const candidate = all.find(match =>
      match.kind === rule.kind && !isNegatedRelation(sentence, match, all, resolved))
    if (candidate !== undefined) return candidate
  }
  return undefined
}

/**
 * 判断关系动词是否处于否定或撤回范围；两个否定词相消为正。
 * @param sentence - 句子文本。
 * @param match - 待判定的动词匹配。
 * @param all - 句中的全部关系动词匹配，用于截断前一个谓语的否定。
 * @param resolved - 句中的两个部件。
 * @returns 该动词被否定时为 true。
 */
function isNegatedRelation(
  sentence: string,
  match: RelationVerbMatch,
  all: readonly RelationVerbMatch[],
  resolved: readonly [ResolvedComponentRef, ResolvedComponentRef],
): boolean {
  if (WITHDRAWAL.test(sentence.slice(match.end))) return true
  const first = resolved[0]
  const contextStart = Math.max(
    Math.min(first.end, match.start),
    ...all.filter(other => other.end <= match.start).map(other => other.end),
  )
  const context = sentence.slice(contextStart, match.start).replace(IGNORED_NEGATION, '')
  return [...context.matchAll(NEGATION_TOKEN)].length % 2 === 1
}

/**
 * 确定关系的源、目标与方向：被动句反转前两个部件，包含关系识别容器在前或在后。
 * @param sentence - 句子文本。
 * @param match - 选中的关系动词。
 * @param resolved - 句中的两个部件。
 * @returns 关系的源、目标与方向。
 */
function relationDirection(
  sentence: string,
  match: RelationVerbMatch,
  resolved: readonly [ResolvedComponentRef, ResolvedComponentRef],
): DirectedRelation {
  const [first, second] = resolved
  if (UNDIRECTED_KINDS.has(match.kind)) {
    return { source: first.component, target: second.component, direction: 'undirected' }
  }
  const reversed = PASSIVE_MARKER.test(sentence.slice(first.end, second.nameStart))
    || (match.kind === 'contains'
      && (sentence.slice(match.end).startsWith('在') || match.text.endsWith('于')))
  return {
    source: reversed ? second.component : first.component,
    target: reversed ? first.component : second.component,
    direction: 'directed',
  }
}

/**
 * 生成关系键；对称关系把两个标号排序，使反向表述落回同一条关系。
 * @param first - 句中先出现的部件。
 * @param second - 句中后出现的部件。
 * @param kind - 关系类别。
 * @param direction - 关系方向。
 * @returns 稳定的关系键，同时用作 `RelationId`。
 */
function relationKey(
  first: PendingComponent,
  second: PendingComponent,
  kind: RelationKind,
  direction: Relation['direction'],
): string {
  const numerals = direction === 'undirected'
    ? [first.numeral, second.numeral].sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
    : [first.numeral, second.numeral]
  return `relation:${numerals[0]}:${kind}:${numerals[1]}`
}

/**
 * 构造一条文本来源证据。
 * @param quote - 支撑该对象的原文句子。
 * @param paragraph - 所在段落。
 * @param documentDigest - 说明书全文摘要。
 * @param sourceContent - 可重读来源引用。
 * @returns 带段落定位的证据。
 */
function evidenceFor(
  quote: string,
  paragraph: SpecParagraph,
  documentDigest: string,
  sourceContent: SourceContentRef,
): SpecificationEvidence {
  return {
    source: 'specification',
    quote,
    documentDigest,
    paragraph: `${SPEC_PART_HEADINGS[paragraph.partId]}#${paragraph.index}`,
    sourceContent,
  }
}

/**
 * 合并证据；同一段落里的同一句话只保留一条。
 * @param evidence - 已收集的证据。
 * @param next - 待合并的证据。
 */
function addEvidence(evidence: SpecificationEvidence[], next: SpecificationEvidence): void {
  const seen = evidence.some(item => item.paragraph === next.paragraph && item.quote === next.quote)
  if (!seen) evidence.push(next)
}
