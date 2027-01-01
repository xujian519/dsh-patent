/**
 * 按图收集整案复核事实：图面标号/关系、成文预检的图面分析与标号表，以及缺失原因。
 *
 * 验收写盘、成文门禁与交付回读共用本模块的收集结果与原因文本，避免一条路径把
 * basic 或 legacy 制品当成「没有标号」，另一条路径又按首图决定是否跳过案级规则。
 * @module @deepseek-ai/dsh-patent-tools/figure/case-facts
 */

import { FigureCapabilityError } from '@deepseek-ai/dsh-patent-core'
import type {
  AcceptanceArtifactReader,
  DrawingArtifact,
  EvidenceRef,
  FigureAcceptanceFile,
  FigureSourceKind,
  FigureVerificationIssue,
  FilingPreflightFigureAnalysis,
  FilingPreflightFigureContent,
  FilingPreflightMissingInput,
  FilingPreflightNumeral,
  PatentType,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import type { FigureSourceReader } from './pdir-checks.ts'
import type { FigureMarkEntry } from './claim-figure-coverage.ts'
import { assessFigureContent, resolveDrawingType } from './registry.ts'
import type { FigureContentAssessment, FigureEvidenceGroup } from './registry.ts'
import { relationDataStatus } from './relations.ts'
import { readLegacyFigureInput } from './verification.ts'

/** 单张图参与案级规则判断所需的最小事实；缺标记时用 `unavailableReason` 说明不能评估的原因。 */
export type CaseReviewFigure = {
  /** 图号（1 起）。 */
  readonly figureNumber: number
  /** 可用的图面标号与关系；缺失时省略。 */
  readonly marks?: FigureMarkEntry
  /** 缺少结构化图面标号/关系时的原因；包含具体图号。 */
  readonly unavailableReason?: string
}

/** 单张图的图面事实；结构化数据可用时给出预检输入与分析输入。 */
export type FigureCaseFacts =
  | {
    readonly figureNumber: number
    readonly status: 'available'
    readonly markEntry: FigureMarkEntry
    readonly analysis: FilingPreflightFigureAnalysis
    readonly figureContent: FilingPreflightFigureContent
    readonly numerals: readonly FilingPreflightNumeral[]
  }
  | {
    readonly figureNumber: number
    readonly status: 'unavailable'
    readonly reason: string
    readonly missing: readonly FilingPreflightMissingInput[]
    readonly numerals: readonly FilingPreflightNumeral[]
  }

/**
 * 说明 legacy v1 制品为何没有图面标号分析结果；预检与案级规则共用同一原因文本。
 * @param figureNumbers - 缺少分析的图号，按图号升序。
 * @returns 包含全部图号与补证步骤的原因。
 */
export function legacyFigureAnalysisReason(figureNumbers: readonly number[]): string {
  return `图 ${figureNumbers.join('、')} 的 legacy v1 制品只有标号分配表，没有图面标号分析结果，无法核验图面标号一致性；请改用 v2 PDIR 制品`
}

/**
 * 从 PDIR v2 制品推导单图标注与关系；图节点缺失或图号不一致时拒绝。
 * @param artifact - 已校验的 v2 制品。
 * @returns 图面标号/关系、分析输入与本案标号表。
 * @throws FigureCapabilityError PDIR 缺少本图节点或图号不一致时。
 */
function derivePdirFacts(artifact: DrawingArtifact): {
  readonly markEntry: FigureMarkEntry
  readonly analysis: FilingPreflightFigureAnalysis
  readonly figureContent: FilingPreflightFigureContent
  readonly numerals: readonly FilingPreflightNumeral[]
} {
  const figure = artifact.pdir.figures.find(entry => entry.id === artifact.figureId)
  if (figure === undefined) {
    throw new FigureCapabilityError('invalid-input', `artifact 的 PDIR 中没有图 ${artifact.figureId}`)
  }
  if (figure.number !== artifact.figureNumber) {
    throw new FigureCapabilityError(
      'invalid-input',
      `artifact 的图号 ${String(artifact.figureNumber)} 与 PDIR 图节点 ${String(figure.number)} 不一致`,
    )
  }
  const componentById = new Map(artifact.pdir.document.components.map(component => [component.id, component]))
  const refs: { refNumber: string }[] = []
  const seenRefs = new Set<string>()
  const addRef = (value: string | undefined): void => {
    const trimmed = value?.trim() ?? ''
    if (trimmed === '' || seenRefs.has(trimmed)) return
    seenRefs.add(trimmed)
    refs.push({ refNumber: trimmed })
  }
  for (const componentId of figure.components) addRef(componentById.get(componentId)?.numeral)
  for (const annotation of figure.annotations) {
    if (annotation.kind === 'numeral') addRef(annotation.text)
  }
  const numerals: FilingPreflightNumeral[] = []
  const seenNumerals = new Set<string>()
  for (const component of artifact.pdir.document.components) {
    const numeral = component.numeral?.trim() ?? ''
    if (numeral === '' || seenNumerals.has(numeral)) continue
    seenNumerals.add(numeral)
    numerals.push({ numeral })
  }
  return {
    markEntry: markEntryFromPdir(artifact, figure),
    analysis: { figureNumber: artifact.figureNumber, usable: true, components: refs },
    figureContent: figureContentOfPdir(artifact, figure),
    numerals,
  }
}

/**
 * 把 PDIR 证据引用投影为可定位依据。
 * @param evidence - PDIR 证据列表。
 * @returns 供结构表达评估使用的证据组条目。
 */
function evidenceGroup(id: string, evidence: readonly EvidenceRef[]): FigureEvidenceGroup {
  return {
    id,
    evidence: evidence.map(entry => ({
      source: entry.source,
      quote: entry.quote,
      ...('paragraph' in entry ? { paragraph: entry.paragraph } : {}),
      ...('locator' in entry ? { locator: entry.locator } : {}),
    })),
  }
}

/**
 * 推导 PDIR 图的来源类别：优先显式声明，其次 CAD 证据、SVG 来源，缺省未知。
 * @param artifact - v2 artifact。
 * @param figure - 本图的 PDIR 节点。
 * @returns 来源类别；位图容器不等同照片。
 */
function pdirFigureSource(artifact: DrawingArtifact, figure: PdirFigureNode): FigureSourceKind {
  if (figure.content?.source !== undefined) return figure.content.source
  const hasCadEvidence = [
    ...artifact.pdir.document.components,
    ...artifact.pdir.document.relations,
  ].some(item => item.evidence.some(evidence => evidence.source === 'cad-model'))
  if (hasCadEvidence) return 'cad-model'
  const payloadSource = 'sourceContent' in figure.payload ? figure.payload.sourceContent : undefined
  const mediaTypes = [
    ...figure.views.flatMap(view => view.sourceContent === undefined ? [] : [view.sourceContent.mediaType]),
    ...(payloadSource === undefined ? [] : [payloadSource.mediaType]),
    ...artifact.supportingEvidence.map(source => source.mediaType),
  ]
  if (mediaTypes.includes('image/svg+xml')) return 'vector'
  return 'unknown'
}

/**
 * 把图面内容评估投影为成文预检使用的图面内容。
 * @param figureNumber - 图号（1 起）。
 * @param applicationType - 申请类型。
 * @param assessment - `assessFigureContent` 的评估结果。
 * @returns 预检使用的图面内容。
 */
function figureContentFromAssessment(
  figureNumber: number,
  applicationType: PatentType,
  assessment: FigureContentAssessment,
): FilingPreflightFigureContent {
  return {
    figureNumber,
    applicationType,
    content: assessment.identity.content,
    source: assessment.identity.source,
    purpose: assessment.identity.purpose,
    structureStatus: assessment.status,
    basis: assessment.basis,
    reason: assessment.reason,
  }
}

/**
 * 评估一张 PDIR 图的内容、来源、用途与结构表达。
 * @param artifact - v2 artifact。
 * @param figure - 本图的 PDIR 节点。
 * @returns 预检使用的内容评估结果。
 */
function figureContentOfPdir(artifact: DrawingArtifact, figure: PdirFigureNode): FilingPreflightFigureContent {
  const componentById = new Map(artifact.pdir.document.components.map(component => [component.id, component]))
  const relationById = new Map(artifact.pdir.document.relations.map(relation => [relation.id, relation]))
  const components = figure.components
    .map(id => componentById.get(id))
    .filter((component): component is NonNullable<typeof component> => component !== undefined)
    .map(component => evidenceGroup(String(component.id), component.evidence))
  const relations = figure.relations
    .map(id => relationById.get(id))
    .filter((relation): relation is NonNullable<typeof relation> => relation !== undefined)
    .map(relation => evidenceGroup(String(relation.id), relation.evidence))
  const views = figure.views.map(view => evidenceGroup(String(view.id), view.evidence))
  const applicationType = artifact.pdir.document.applicationType
  const source = pdirFigureSource(artifact, figure)
  const assessment = assessFigureContent({
    figureNumber: artifact.figureNumber,
    applicationType,
    typeId: figure.typeId,
    purpose: figure.content?.purpose ?? '',
    ...(figure.content?.content === undefined ? {} : { content: figure.content.content }),
    source,
    components,
    views,
    relations,
    ...(figure.content?.photoExceptionConfirmed === true ? { photoExceptionConfirmed: true } : {}),
  })
  return figureContentFromAssessment(artifact.figureNumber, applicationType, assessment)
}

/** PDIR 图节点；取自 v2 制品结构，避免重复声明图节点类型。 */
type PdirFigureNode = DrawingArtifact['pdir']['figures'][number]

/**
 * 从 PDIR 图节点提取图面标号与关系。
 * @param artifact - v2 制品，用于读取部件与关系表。
 * @param figure - 本图的 PDIR 图节点。
 * @returns 图面标号与可选关系。
 */
function markEntryFromPdir(artifact: DrawingArtifact, figure: PdirFigureNode): FigureMarkEntry {
  const componentById = new Map(artifact.pdir.document.components.map(component => [component.id, component]))
  const components = figure.components.flatMap((id) => {
    const component = componentById.get(id)
    if (component === undefined || component.numeral === undefined) return []
    return [{ refNumber: component.numeral, name: component.name }]
  })
  const relationById = new Map(artifact.pdir.document.relations.map(relation => [relation.id, relation]))
  const relations = figure.relations.flatMap((id) => {
    const relation = relationById.get(id)
    if (relation === undefined) return []
    const source = componentById.get(relation.source)?.numeral
    const target = componentById.get(relation.target)?.numeral
    if (source === undefined || target === undefined) return []
    return [{ source, target, kind: relation.kind, direction: relation.direction }]
  })
  const resolution = resolveDrawingType(figure.typeId)
  const escapeHatch = resolution.ok && resolution.type.escapeHatch === true
  const relationStatus = relationDataStatus(figure.typeId, relations.length, escapeHatch)
  return {
    figureNumber: artifact.figureNumber,
    components,
    ...(relationStatus === 'available' ? { relations } : {}),
  }
}

/**
 * 从单张已加载的 artifact 取得图面标号与关系；legacy v1 与缺失图节点按空投影处理。
 * @param artifact - 已校验的 artifact。
 * @returns 图面标号与可选关系。
 */
export function figureMarkEntryFromArtifact(artifact: VersionedDrawingArtifact): FigureMarkEntry {
  if (artifact.version === 1) return { figureNumber: artifact.figureNumber, components: [] }
  const figure = artifact.pdir.figures.find(entry => entry.number === artifact.figureNumber)
  if (figure === undefined) return { figureNumber: artifact.figureNumber, components: [] }
  return markEntryFromPdir(artifact, figure)
}

/**
 * 读取单张图的整案复核事实。
 *
 * v2 制品返回可评估的标号、关系、图面分析与标号表；legacy v1 制品只有标号分配表，
 * 返回不可评估原因与可提取的标号表。读取失败或结构不一致直接抛出，由调用方按图定位。
 * @param caseDir - 案卷目录。
 * @param artifact - 已校验的 artifact。
 * @param readSource - 可选的受管来源读取器；给出时绕过案卷目录读取对象。
 * @returns 按图收集的事实。
 * @throws FigureCapabilityError legacy 输入不可读、摘要不符或 PDIR 图节点缺失时。
 */
export async function readFigureCaseFacts(
  caseDir: string,
  artifact: VersionedDrawingArtifact,
  readSource?: FigureSourceReader,
): Promise<FigureCaseFacts> {
  const figureNumber = artifact.figureNumber
  if (artifact.version === 2) {
    const derived = derivePdirFacts(artifact)
    return {
      figureNumber,
      status: 'available',
      markEntry: derived.markEntry,
      analysis: derived.analysis,
      figureContent: derived.figureContent,
      numerals: derived.numerals,
    }
  }
  const input = await readLegacyFigureInput(caseDir, artifact, readSource)
  if (input.draftFacts !== undefined) {
    const facts = input.draftFacts
    if (facts.figureNumber !== figureNumber) {
      throw new FigureCapabilityError(
        'content-mismatch',
        `draftFacts.figureNumber ${String(facts.figureNumber)} 与 artifact 图号 ${String(figureNumber)} 不一致`,
      )
    }
    const analysis: FilingPreflightFigureAnalysis = {
      figureNumber,
      usable: true,
      figureType: facts.typeId,
      components: facts.components.map(component => ({
        refNumber: component.refNumber,
        ...(component.name === undefined ? {} : { name: component.name }),
      })),
    }
    const markEntry: FigureMarkEntry = {
      figureNumber,
      components: facts.components.map(component => ({ refNumber: component.refNumber, name: component.name ?? '' })),
    }
    const assessment = assessFigureContent({
      figureNumber,
      applicationType: facts.applicationType,
      typeId: facts.typeId,
      purpose: '',
      source: 'line-art',
      components: [],
      views: [],
      relations: [],
      basis: ['草稿定稿交付页：结构化绘制图元'],
    })
    const figureContent = figureContentFromAssessment(figureNumber, facts.applicationType, assessment)
    return {
      figureNumber,
      status: 'available',
      markEntry,
      analysis,
      figureContent,
      numerals: facts.numerals.map(numeral => ({ numeral })),
    }
  }
  const numerals: FilingPreflightNumeral[] = []
  const seen = new Set<string>()
  for (const item of input.numerals ?? []) {
    const numeral = item.numeral.trim()
    if (numeral === '' || seen.has(numeral)) continue
    seen.add(numeral)
    numerals.push({ numeral })
  }
  const legacyReason = legacyFigureAnalysisReason([figureNumber])
  const missing: readonly FilingPreflightMissingInput[] = [{
    id: 'figure-analysis',
    label: '图面标号一致性',
    reason: legacyReason,
  }]
  return {
    figureNumber,
    status: 'unavailable',
    reason: legacyReason,
    missing,
    numerals,
  }
}

/**
 * 把单张图事实转为案级规则输入。
 * @param facts - 单张图收集结果。
 * @returns 可用标号或不可用原因。
 */
export function reviewFigureFromFacts(facts: FigureCaseFacts): CaseReviewFigure {
  if (facts.status === 'available') {
    return { figureNumber: facts.figureNumber, marks: facts.markEntry }
  }
  return { figureNumber: facts.figureNumber, unavailableReason: facts.reason }
}

/**
 * 从已加载 artifact 同步生成案级规则输入；不读取 legacy 输入，只记录其缺少图面分析。
 * @param artifact - 已校验的 artifact。
 * @returns 案级规则输入。
 */
export function reviewFigureFromArtifactSync(artifact: VersionedDrawingArtifact): CaseReviewFigure {
  if (artifact.version === 1) {
    return {
      figureNumber: artifact.figureNumber,
      unavailableReason: legacyFigureAnalysisReason([artifact.figureNumber]),
    }
  }
  try {
    return { figureNumber: artifact.figureNumber, marks: derivePdirFacts(artifact).markEntry }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      figureNumber: artifact.figureNumber,
      unavailableReason: `图 ${String(artifact.figureNumber)} 的图面事实不可用：${reason}`,
    }
  }
}

/**
 * 收集 v2 artifact 的 PDIR 已声明的全部图号；验收只覆盖部分图时用于标记缺失图。
 * @param artifacts - 已加载 artifact。
 * @returns 升序去重的图号。
 */
export function declaredFigureNumbers(artifacts: readonly VersionedDrawingArtifact[]): number[] {
  const numbers = new Set<number>()
  for (const artifact of artifacts) {
    if (artifact.version !== 2) continue
    for (const figure of artifact.pdir.figures) {
      if (Number.isInteger(figure.number) && figure.number > 0) numbers.add(figure.number)
    }
  }
  return [...numbers].sort((left, right) => left - right)
}

/** 把缺失的已声明图号补成不可评估项。 */
function withDeclaredFigures(
  figures: readonly CaseReviewFigure[],
  declared: readonly number[],
): CaseReviewFigure[] {
  const present = new Set(figures.map(figure => figure.figureNumber))
  const missing = declared
    .filter(number => !present.has(number))
    .map((figureNumber): CaseReviewFigure => ({
      figureNumber,
      unavailableReason: `图 ${String(figureNumber)} 缺少同案的验收记录或 artifact，无法参与整案检查`,
    }))
  return [...figures, ...missing].sort((left, right) => left.figureNumber - right.figureNumber)
}

/**
 * 把一组已加载 artifact 按图号收集为案级规则输入。
 * @param artifacts - 已加载 artifact。
 * @returns 按图号排序的规则输入。
 */
export function reviewFiguresFromArtifactsSync(
  artifacts: readonly VersionedDrawingArtifact[],
): CaseReviewFigure[] {
  const byNumber = new Map<number, VersionedDrawingArtifact>()
  for (const artifact of artifacts) byNumber.set(artifact.figureNumber, artifact)
  const figures = [...byNumber.values()].map(reviewFigureFromArtifactSync)
  return withDeclaredFigures(figures, declaredFigureNumbers([...byNumber.values()]))
}

/** 按能力错误构造包含图号的问题条目。 */
function caseIssue(
  error: unknown,
  figureNumber: number,
  fallbackCode: FigureVerificationIssue['code'],
  message: string,
): FigureVerificationIssue {
  return {
    code: error instanceof FigureCapabilityError ? error.code : fallbackCode,
    check: 'case-checks',
    figureNumber,
    message,
  }
}

/**
 * 异步收集一组 artifact 的案级规则输入；读取失败按图定位为不可评估项与问题。
 * @param caseDir - 案卷目录。
 * @param artifacts - 已加载 artifact。
 * @returns 按图号排序的规则输入与收集阶段问题。
 */
export async function collectCaseReviewFigures(
  caseDir: string,
  artifacts: readonly VersionedDrawingArtifact[],
): Promise<{ readonly figures: CaseReviewFigure[]; readonly issues: readonly FigureVerificationIssue[] }> {
  const byNumber = new Map<number, VersionedDrawingArtifact>()
  for (const artifact of artifacts) byNumber.set(artifact.figureNumber, artifact)
  const sorted = [...byNumber.values()].sort((left, right) => left.figureNumber - right.figureNumber)
  const figures: CaseReviewFigure[] = []
  const issues: FigureVerificationIssue[] = []
  for (const artifact of sorted) {
    try {
      figures.push(reviewFigureFromFacts(await readFigureCaseFacts(caseDir, artifact)))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = `图 ${String(artifact.figureNumber)} 的图面事实不可用：${reason}`
      figures.push({ figureNumber: artifact.figureNumber, unavailableReason: message })
      issues.push(caseIssue(error, artifact.figureNumber, 'invalid-input', message))
    }
  }
  return {
    figures: withDeclaredFigures(figures, declaredFigureNumbers(sorted)),
    issues,
  }
}

/**
 * 从验收文件按图号读取全部记录并收集案级规则输入；不依赖先选定某一图的记录。
 * @param input - 案卷目录、验收引用、已读取的验收文件与两级读取器。
 * @returns 按图号排序的规则输入与收集阶段问题。
 */
export async function collectCaseReviewFiguresFromAcceptance(input: {
  readonly caseDir: string
  readonly acceptanceRef: string
  readonly acceptance: FigureAcceptanceFile
  readonly read: AcceptanceArtifactReader['read']
  readonly readSource?: FigureSourceReader
}): Promise<{ readonly figures: CaseReviewFigure[]; readonly issues: readonly FigureVerificationIssue[] }> {
  const entries = [...input.acceptance.case.figures].sort(
    (left, right) => left.figureNumber - right.figureNumber,
  )
  const figures: CaseReviewFigure[] = []
  const issues: FigureVerificationIssue[] = []
  const seen = new Set<number>()
  const declared = new Set<number>()
  for (const entry of entries) {
    const figureNumber = entry.figureNumber
    if (seen.has(figureNumber)) {
      const message = `图 ${String(figureNumber)}：验收文件重复登记该图号`
      figures.push({ figureNumber, unavailableReason: message })
      issues.push({
        code: 'invalid-input',
        check: 'case-checks',
        figureNumber,
        message,
      })
      continue
    }
    seen.add(figureNumber)
    try {
      const read = await input.read({
        caseDir: input.caseDir,
        acceptanceRef: input.acceptanceRef,
        figureNumber,
      })
      if (read.artifact.figureNumber !== figureNumber) {
        throw new FigureCapabilityError(
          'reference-mismatch',
          `artifact 的图号 ${String(read.artifact.figureNumber)} 与验收记录 ${String(figureNumber)} 不一致`,
        )
      }
      if (read.artifact.version === 2) {
        for (const figure of read.artifact.pdir.figures) {
          if (Number.isInteger(figure.number) && figure.number > 0) declared.add(figure.number)
        }
      }
      figures.push(reviewFigureFromFacts(await readFigureCaseFacts(input.caseDir, read.artifact, input.readSource)))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = `图 ${String(figureNumber)} 的验收记录或 artifact 不可读：${reason}`
      figures.push({ figureNumber, unavailableReason: message })
      issues.push(caseIssue(error, figureNumber, 'artifact-unreadable', message))
    }
  }
  return {
    figures: withDeclaredFigures(figures, [...declared].sort((left, right) => left - right)),
    issues,
  }
}
