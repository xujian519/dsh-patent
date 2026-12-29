import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  Annotation,
  AnnotationId,
  Component,
  ComponentId,
  FigureCheckReport,
  FigureId,
  FigureIssue,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { buildFigureIssues, extractMeasurement, type FigureIssueBuildInput } from '../src/figure-issues.ts'
import {
  fixtureSpecification,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const CASE = 'utility-model-shell-spring'
const FIGURE = 'fig-1'
const VIEW = 'view:fig-1'

const tempRoots: string[] = []
let baseRoot: string
let baseInput: FigureIssueBuildInput

beforeAll(async () => {
  baseRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-issues-'))
  tempRoots.push(baseRoot)
  await prepareWorkbenchCaseRoot(baseRoot, ['utility-model-shell-spring.json'])
  const reader = new WorkbenchCaseReader(baseRoot)
  const snapshot = await reader.readFigureSnapshot(CASE, FIGURE)
  const specificationText = fixtureSpecification(readWorkbenchFixture('utility-model-shell-spring.json'))
  baseInput = {
    caseId: snapshot.caseId,
    figureId: snapshot.figureId,
    figureNumber: snapshot.figureNumber,
    figureNumbers: [1, 2],
    semantic: snapshot.pdir.semantic,
    ...(snapshot.pdir.geometry === undefined ? {} : { geometry: snapshot.pdir.geometry }),
    checks: snapshot.checks,
    ruleVersion: snapshot.pdir.semanticDigest,
    specificationText,
  }
})

afterAll(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function report(overrides: Partial<FigureCheckReport> = {}): FigureCheckReport {
  return { status: 'passed', findings: [], assessmentIssues: [], summary: 'ok', ...overrides }
}

function emptyChecks() {
  return {
    renderCheck: report(),
    annotationCheck: report(),
    analysisComparison: report(),
    reproducibilityCheck: report(),
    evidenceCheck: report(),
  }
}

function cloneSemantic(): {
  document: PdirSemantic['document']
  figures: PdirFigure[]
  figure: PdirFigure
} {
  const cloned = structuredClone(baseInput.semantic)
  const figure = cloned.figures.find(candidate => candidate.id === FIGURE)
  if (figure === undefined) throw new Error('missing fixture figure')
  return { document: cloned.document, figures: [...cloned.figures], figure }
}

function withFigure(changes: Partial<PdirFigure>, document = cloneSemantic().document): {
  semantic: PdirSemantic
  figure: PdirFigure
} {
  const { figures, figure } = cloneSemantic()
  const updated: PdirFigure = { ...figure, ...changes }
  return {
    semantic: { document, figures: figures.map(candidate => candidate.id === FIGURE ? updated : candidate) },
    figure: updated,
  }
}

function extraComponent(id: string, name: string, numeral: string): Component {
  return {
    id: id as ComponentId,
    name,
    numeral,
    kind: 'structure',
    evidence: [],
  }
}

function customAnnotation(id: string, text: string, target: Annotation['target']): Annotation {
  const { figure } = cloneSemantic()
  const base = figure.annotations[1] as Annotation
  return { ...base, id: id as AnnotationId, text, target }
}

describe('buildFigureIssues synthetic branches', () => {
  it('resolves missing figures, mismatched figure numbers, locator paragraphs, empty checks and optional reports', () => {
    const { semantic } = withFigure({}, cloneSemantic().document)
    const missing: PdirSemantic = { document: semantic.document, figures: [] }
    const input: FigureIssueBuildInput = {
      ...baseInput,
      semantic: missing,
      figureNumbers: [1],
      checks: {
        ...emptyChecks(),
        renderCheck: report({
          status: 'failed',
          findings: [
            {
              check: '',
              severity: 'blocking',
              message: '间距 2.5 毫米（GB/T 4457.2-2003）',
              locator: { figureNumber: 9, paragraph: '具体实施方式#1', view: 'x', numeral: '1' },
            },
            {
              check: 'angle-rule',
              severity: 'advisory',
              message: '角度 30° 超出范围',
              locator: { figureNumber: 1, numeral: 'S1' },
            },
            {
              check: 'view-rule',
              severity: 'advisory',
              message: '视图未知',
              locator: { figureNumber: 1, view: 'missing-view' },
            },
          ],
          assessmentIssues: [{ code: 'not-assessed', check: 'render', message: '未检查对象' }],
        }),
        evidenceCheck: report({
          status: 'not_assessed',
          assessmentIssues: [{ code: 'missing-evidence', check: 'evidence', message: '证据缺失' }],
        }),
        deliveryReview: report({
          findings: [{ check: 'delivery-rule', severity: 'manual', message: '需复核' }],
          assessmentIssues: [{ code: 'not-assessed', check: 'delivery', message: '交付未评估' }],
        }),
        compliance: report(),
      },
    }
    const issues = buildFigureIssues(input)
    const mismatched = issues.find(issue => issue.message.includes('间距'))
    expect(mismatched?.locationProblem).toBe('问题图号与当前快照不一致')
    expect(mismatched?.ruleSource).toMatchObject({ ruleId: 'renderCheck', citation: 'GB/T 4457.2-2003' })
    expect(issues.find(issue => issue.message.includes('30°'))?.measured).toEqual({ value: 30, unit: '°' })
    expect(issues.find(issue => issue.message === '证据缺失')?.check).toBe('evidence-check')
    expect(issues.find(issue => issue.message === '需复核')?.check).toBe('delivery-rule')
    expect(issues.find(issue => issue.message === '未检查对象')?.check).toBe('renderCheck')
    expect(extractMeasurement('没有量纲')).toBeUndefined()
  })

  it('resolves numerals, annotation text, named components, mentions, deleted objects and view names', () => {
    const { document: baseDocument } = cloneSemantic()
    const outside = extraComponent('outside-part', '图外部件', '8')
    const document = { ...baseDocument, components: [...baseDocument.components, outside] }
    const { figures, figure } = cloneSemantic()
    const viewB = { ...figure.views[0] as NonNullable<PdirFigure['views'][number]>, id: 'view:fig-1-b' as ViewId, name: '备用视图' }
    const annotationS1 = customAnnotation('ann:fig-1:custom:S1', 'S1', { kind: 'figure', figureId: FIGURE as FigureId })
    const annotationA2 = customAnnotation('ann:fig-1:custom:A2', 'A2', { kind: 'figure', figureId: FIGURE as FigureId })
    const updated: PdirFigure = {
      ...figure,
      views: [...figure.views, viewB],
      annotations: [...figure.annotations, annotationS1, annotationA2],
      issues: [
        { code: 'not-assessed', message: '旧部件图外部件问题', severity: 'advisory', componentId: outside.id },
        { code: 'unsupported', message: 'section_part_fig-1_0 缺失', severity: 'blocking' },
        { code: 'invalid-input', message: '问题 ann:fig-1:label:0 不可见', severity: 'advisory' },
        { code: 'missing-capability', message: '视图 view:fig-1-b 异常', severity: 'blocking' },
        { code: 'not-assessed', message: 'message mentions outside-part only', severity: 'advisory' },
      ],
    }
    const semantic: PdirSemantic = { document, figures: figures.map(candidate => candidate.id === FIGURE ? updated : candidate) }
    const input: FigureIssueBuildInput = {
      ...baseInput,
      semantic,
      checks: {
        ...emptyChecks(),
        renderCheck: report({
          status: 'failed',
          findings: [
            { check: 'numeral-annotation', severity: 'blocking', message: '标号 S1', locator: { figureNumber: 1, numeral: 'S1' } },
            { check: 'numeral-unknown', severity: 'advisory', message: '标号 9', locator: { figureNumber: 1, numeral: '9' } },
            { check: 'numeral-component', severity: 'blocking', message: '标号 2', locator: { figureNumber: 1, numeral: '2' } },
            { check: 'view-name', severity: 'blocking', message: '按视图名', locator: { figureNumber: 1, view: '备用视图' } },
            { check: 'view-missing', severity: 'advisory', message: '不存在视图', locator: { figureNumber: 1, view: '不存在' } },
            { check: 'named', severity: 'advisory', message: '壳体 与 限位套 间距不足' },
            { check: 'mention-ann', severity: 'advisory', message: '标注 ann:fig-1:custom:S1 异常' },
            { check: 'mention-view', severity: 'advisory', message: '视图 view:fig-1-b 异常' },
            { check: 'mention-component', severity: 'blocking', message: 'section_part_fig-1_0 缺失' },
            { check: 'mention-outside', severity: 'advisory', message: 'outside-part 不在图中' },
          ],
        }),
      },
    }
    const issues = buildFigureIssues(input)
    expect(issues).toHaveLength(input.checks.renderCheck.findings.length + updated.issues.length)
    const byMessage = (message: string): FigureIssue | undefined => issues.find(issue => issue.message === message)
    expect(byMessage('标号 S1')?.location).toMatchObject({ annotationId: 'ann:fig-1:custom:S1', viewId: VIEW })
    expect(byMessage('标号 9')?.locatable).toBe(true)
    expect(byMessage('标号 2')?.location.componentId).toBe('section_part_fig-1_1')
    expect(byMessage('按视图名')?.location.viewId).toBe('view:fig-1-b')
    expect(byMessage('不存在视图')?.location.viewId).toBe(VIEW)
    expect(byMessage('壳体 与 限位套 间距不足')?.location.componentId).toBe('section_part_fig-1_2')
    expect(byMessage('标注 ann:fig-1:custom:S1 异常')?.location.annotationId).toBe('ann:fig-1:custom:S1')
    expect(byMessage('视图 view:fig-1-b 异常')?.location.viewId).toBe('view:fig-1-b')
    expect(byMessage('section_part_fig-1_0 缺失')?.location.componentId).toBe('section_part_fig-1_0')
    expect(byMessage('outside-part 不在图中')?.locationProblem).toBe('部件已删除，问题可能过期')
    expect(byMessage('旧部件图外部件问题')).toMatchObject({
      locatable: false,
      locationProblem: '部件已删除，问题可能过期',
      location: { componentId: 'outside-part' },
    })
    expect(byMessage('section_part_fig-1_0 缺失')).toMatchObject({ severity: 'blocking', status: 'failed' })
    expect(byMessage('旧部件图外部件问题')).toMatchObject({ severity: 'advisory', status: 'not_assessed' })
  })

  it('locates geometry regions from visible, leader-only, anchor, view, annotation, empty and non-finite points', () => {
    const geometry = baseInput.geometry as PdirGeometry
    const componentId = 'section_part_fig-1_0' as ComponentId
    const componentElements = geometry.elements.filter(element =>
      element.owner.kind === 'component' && element.owner.id === componentId)
    const leader = componentElements.find(element => element.role === 'leader')
    if (leader === undefined) throw new Error('missing leader geometry')
    const leaderOnly: PdirGeometry = {
      ...geometry,
      elements: geometry.elements.filter(element => !componentElements.includes(element)).concat(leader),
      anchors: [],
    }
    const emptyGeometry: PdirGeometry = { ...geometry, elements: [], anchors: [] }
    const anchor = geometry.anchors[0]
    if (anchor === undefined) throw new Error('missing anchor')
    const anchorGeometry: PdirGeometry = {
      ...geometry,
      elements: geometry.elements.filter(element => element.owner.kind !== 'component' || element.owner.id !== componentId),
      anchors: [{ ...anchor, componentId, viewId: VIEW as ViewId }],
    }
    const annotationId = 'ann:fig-1:label:0' as AnnotationId
    const annotationGeometry: PdirGeometry = {
      ...geometry,
      elements: geometry.elements.filter(element => element.owner.kind === 'annotation' && element.owner.id === annotationId),
      anchors: [],
    }
    const nonFiniteShape: Shape = {
      kind: 'line',
      from: { xMm: Number.NaN, yMm: Number.NaN },
      to: { xMm: Number.NaN, yMm: Number.NaN },
    }
    const nonFiniteGeometry: PdirGeometry = {
      ...geometry,
      elements: [{ ...leader, owner: { kind: 'component', id: componentId }, role: 'outline', shape: nonFiniteShape }],
      anchors: [],
    }
    const issuesFor = (
      overrides: Omit<Partial<FigureIssueBuildInput>, 'geometry'> & { readonly geometry?: PdirGeometry | undefined },
      issues: PdirFigure['issues'],
    ): FigureIssue[] => {
      const { figures, figure } = cloneSemantic()
      const updated = { ...figure, issues }
      const baseWithoutGeometry = { ...baseInput }
      delete baseWithoutGeometry.geometry
      const { geometry: overrideGeometry, ...rest } = overrides
      const geometry = 'geometry' in overrides ? overrideGeometry : baseInput.geometry
      return buildFigureIssues({
        ...baseWithoutGeometry,
        ...rest,
        ...(geometry === undefined ? {} : { geometry }),
        semantic: {
          document: baseInput.semantic.document,
          figures: figures.map(candidate => candidate.id === FIGURE ? updated : candidate),
        },
        checks: emptyChecks(),
      })
    }
    const componentIssue = (message: string, component: ComponentId) => ({
      code: 'not-assessed' as const,
      message,
      severity: 'advisory' as const,
      componentId: component,
    })
    const leaderRegion = issuesFor({ geometry: leaderOnly }, [componentIssue('leader only', componentId)])[0]
    expect(leaderRegion?.location.region).toBeDefined()
    expect(issuesFor({ geometry: anchorGeometry }, [componentIssue('anchor view', componentId)])[0]?.location.viewId).toBe(VIEW)
    expect(issuesFor({ geometry: emptyGeometry }, [componentIssue('empty geometry', componentId)])[0]?.location.region).toBeUndefined()
    const noGeometry = issuesFor({ geometry: undefined }, [componentIssue('no geometry', componentId)])[0]
    expect(noGeometry?.location.viewId).toBe(VIEW)
    expect(noGeometry?.location.region).toBeUndefined()
    expect(issuesFor({ geometry: nonFiniteGeometry }, [componentIssue('non finite', componentId)])[0]?.location.region).toBeUndefined()
    expect(issuesFor({ geometry }, [{
      code: 'not-assessed', message: 'view only', severity: 'advisory',
    }])[0]?.location.region).toBeDefined()
    const viewFinder = cloneSemantic()
    const updatedWithView = {
      ...viewFinder.figure,
      views: [
        ...viewFinder.figure.views,
        { ...(viewFinder.figure.views[0] as NonNullable<PdirFigure['views'][number]>), id: 'view:fig-1-c' as ViewId },
      ],
    }
    const viewIssue = buildFigureIssues({
      ...baseInput,
      geometry: { ...geometry, elements: [], anchors: [] },
      semantic: {
        document: baseInput.semantic.document,
        figures: viewFinder.figures.map(candidate => candidate.id === FIGURE ? updatedWithView : candidate),
      },
      checks: { ...emptyChecks(), renderCheck: report({ findings: [{ check: 'view-only', severity: 'advisory', message: 'view only', locator: { figureNumber: 1, view: 'missing' } }] }) },
    })[0]
    expect(viewIssue?.location.viewId).toBe(VIEW)
    expect(issuesFor({ geometry: annotationGeometry }, [componentIssue('annotation region', componentId)])[0]).toBeDefined()
    const pathGeometry: PdirGeometry = {
      ...geometry,
      elements: [
        { ...leader, owner: { kind: 'component', id: componentId }, role: 'outline', shape: { kind: 'path', d: 'M 0 0' } },
        { ...leader, owner: { kind: 'component', id: componentId }, role: 'outline', shape: { kind: 'raw', svg: '<svg/>' } },
      ],
      anchors: [],
    }
    expect(issuesFor({ geometry: pathGeometry }, [componentIssue('path shapes', componentId)])[0]?.location.region).toBeUndefined()
  })

  it('locates component regions when the figure has no view to filter by', () => {
    const geometry = baseInput.geometry as PdirGeometry
    const componentId = 'section_part_fig-1_0' as ComponentId
    const target = geometry.elements.find(element =>
      element.owner.kind === 'component' && element.owner.id === componentId)
    if (target === undefined) throw new Error('missing component geometry')
    const { viewId: _omitted, ...viewlessElement } = target
    const { document, figures, figure } = cloneSemantic()
    const viewlessFigure: PdirFigure = {
      ...figure,
      views: [],
      issues: [{ code: 'not-assessed', message: 'viewless component', severity: 'advisory', componentId }],
    }
    const built = buildFigureIssues({
      ...baseInput,
      geometry: { ...geometry, elements: [viewlessElement], anchors: [] },
      semantic: { document, figures: figures.map(candidate => candidate.id === FIGURE ? viewlessFigure : candidate) },
      checks: emptyChecks(),
    })
    expect(built[0]?.location.componentId).toBe(componentId)
    expect(built[0]?.location.viewId).toBeUndefined()
    expect(built[0]?.location.region).toBeDefined()
  })

  it('resolves specification paragraphs from annotation and view evidence and handles missing views', () => {
    const { document, figure } = cloneSemantic()
    const nonSpecification = {
      source: 'claims' as const,
      quote: 'q',
      documentDigest: 'a'.repeat(64),
      sourceContent: { ref: 'claims', sha256: 'b'.repeat(64), mediaType: 'text/plain' as const },
      paragraph: '具体实施方式#1',
    }
    const specification = {
      source: 'specification' as const,
      quote: 'q',
      documentDigest: 'a'.repeat(64),
      sourceContent: { ref: 'spec', sha256: 'c'.repeat(64), mediaType: 'text/plain' as const },
      paragraph: '具体实施方式#1',
    }
    const annotated = customAnnotation('ann:fig-1:evidence', 'E1', { kind: 'figure', figureId: FIGURE as FigureId })
    const withEvidence: Annotation = { ...annotated, evidence: [nonSpecification, specification] }
    const updated: PdirFigure = { ...figure, annotations: [...figure.annotations, withEvidence] }
    const semantic: PdirSemantic = {
      document,
      figures: cloneSemantic().figures.map(candidate => candidate.id === FIGURE ? updated : candidate),
    }
    const finding = {
      check: 'evidence-branch',
      severity: 'blocking' as const,
      message: '标号 E1',
      locator: { figureNumber: 1, numeral: 'E1' },
    }
    const result = buildFigureIssues({
      ...baseInput,
      semantic,
      checks: { ...emptyChecks(), renderCheck: report({ findings: [finding] }) },
    })[0]
    expect(result?.location.specParagraph).toBe('具体实施方式#1')
    const noViews: PdirFigure = { ...updated, views: [] }
    const noViewResult = buildFigureIssues({
      ...baseInput,
      semantic: { document, figures: cloneSemantic().figures.map(candidate => candidate.id === FIGURE ? noViews : candidate) },
      checks: { ...emptyChecks(), renderCheck: report({ findings: [finding] }) },
    })[0]
    expect(noViewResult?.location.viewId).toBeUndefined()
    expect(noViewResult?.locatable).toBe(true)
  })
})
