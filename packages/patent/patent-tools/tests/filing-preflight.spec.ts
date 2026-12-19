/**
 * 成文预检提供方：按同案验收绑定解析 artifact，推导 `figure_analysis` 与 `numeral_table`。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  Component,
  ComponentId,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureId,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { canonicalJson, recomputeDrawingArtifactDigest, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import {
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  serializeDrawingArtifactV2,
  serializeLegacyArtifact,
} from '../src/figure/artifact.ts'
import { createFilingPreflightProvider } from '../src/figure/filing-preflight.ts'
import { compilePdir } from '../src/figure/pdir/index.ts'

const HEX = (value: string): string => value.repeat(64)

const STYLE_REF: DrawingStyleRef = {
  id: 'cnipa',
  version: 1,
  digest: HEX('c'),
  chain: [],
  overrides: [],
}

const ENGINE: DrawingArtifactEngine = {
  renderer: 'graphviz',
  version: '12.2.1',
  environment: { fontFiles: [], platform: 'darwin' },
}

function steps(prefix: string) {
  return [
    { id: `${prefix}start`, label: '开始', next: [`${prefix}check`] },
    {
      id: `${prefix}check`,
      label: '成功？',
      next: [{ id: `${prefix}done`, label: '是' }, { id: `${prefix}start`, label: '否' }],
    },
    { id: `${prefix}done`, label: '结束', next: [] },
  ]
}

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-filing-preflight-'))
  dirs.push(dir)
  return dir
}

function pdirFor(
  caseId: CaseId,
  options: {
    readonly numerals?: Readonly<Record<string, string>>
    readonly twoFigures?: boolean
  } = {},
): PdirSemantic {
  const numerals = options.numerals ?? { start: '100', check: '110' }
  const figures = Array.from({ length: options.twoFigures === true ? 2 : 1 }, (_, index) => {
    const prefix = index === 0 ? '' : 'b'
    return {
      figureId: `fig-${String(index + 1)}` as FigureId,
      figureNumber: index + 1,
      typeId: 'flowchart' as const,
      input: {
        figure_type: 'flowchart' as const,
        numerals: index === 0 ? numerals : { bstart: '200', bcheck: '210' },
        steps: steps(prefix),
      },
    }
  })
  return compilePdir({ caseId, applicationType: 'invention', figures })
}

function v2Artifact(
  pdir: PdirSemantic,
  figureId = 'fig-1',
): ReturnType<typeof buildDrawingArtifactV2> {
  return buildDrawingArtifactV2({
    pdir,
    figureId: figureId as FigureId,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: HEX('e'),
    ruleVersion: '1',
    chain: { checkedSvgSha256: HEX('1'), deliveredSvgSha256: HEX('2') },
  })
}

async function storeV2Artifact(
  dir: string,
  artifact: ReturnType<typeof buildDrawingArtifactV2>,
): Promise<{
  readonly artifact: ReturnType<typeof buildDrawingArtifactV2>
  readonly ref: string
}> {
  const serialized = serializeDrawingArtifactV2(artifact)
  const stored = await putContentAddressed(dir, 'drawing_artifact', serialized.text)
  return { artifact, ref: stored.ref }
}

async function storeV2(
  dir: string,
  pdir: PdirSemantic,
  figureId = 'fig-1',
): Promise<{
  readonly artifact: ReturnType<typeof buildDrawingArtifactV2>
  readonly ref: string
}> {
  return storeV2Artifact(dir, v2Artifact(pdir, figureId))
}

/** 用已编译的合法 artifact 承载任意 PDIR 快照；仅重算 artifactDigest 以通过解析校验。 */
async function storeDerivedPdir(
  dir: string,
  caseId: CaseId,
  pdir: PdirSemantic,
): Promise<{
  readonly artifact: ReturnType<typeof buildDrawingArtifactV2>
  readonly ref: string
}> {
  const base = v2Artifact(pdirFor(caseId))
  const artifact = {
    ...base,
    pdir,
    digests: {
      ...base.digests,
      artifactDigest: recomputeDrawingArtifactDigest({ ...base, pdir }),
    },
  }
  const stored = await putContentAddressed(dir, 'drawing_artifact', canonicalJson(artifact))
  return { artifact, ref: stored.ref }
}

async function storeLegacy(
  dir: string,
  options: {
    readonly input?: Record<string, unknown>
    readonly caseId?: CaseId
    readonly figureNumber?: number
    readonly inputRef?: string
  } = {},
): Promise<{
  readonly artifact: ReturnType<typeof buildLegacyDrawingArtifact>
  readonly ref: string
}> {
  const input = options.input ?? {
    svg: '<svg/>',
    numerals: [{ componentId: 'c1', numeral: '1' }],
  }
  const inputRef = options.inputRef ?? 'figure-input.json'
  const inputText = JSON.stringify(input)
  await writeFile(join(dir, inputRef), inputText)
  const svgText = typeof input['svg'] === 'string' ? input['svg'] : ''
  const svgSha = sha256Hex(svgText)
  const numerals = Array.isArray(input['numerals'])
    ? input['numerals'].map(entry => entry as { componentId: string; numeral: string })
    : []
  const artifact = buildLegacyDrawingArtifact({
    caseId: options.caseId ?? dir as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: options.figureNumber ?? 1,
    inputContent: {
      ref: inputRef,
      sha256: sha256Hex(inputText),
      mediaType: 'application/json',
    },
    numerals,
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: HEX('b') },
    styleRef: STYLE_REF,
    engine: ENGINE,
    figureSourceDigest: svgSha,
    configDigest: HEX('e'),
    ruleVersion: '1',
    checkedSvgSha256: svgSha,
    deliveredSvgSha256: svgSha,
  })
  const stored = await putContentAddressed(dir, 'drawing_artifact', serializeLegacyArtifact(artifact).text)
  return { artifact, ref: stored.ref }
}

/** 覆盖派生逻辑分支的 PDIR：缺失/空白/重复标号与非标号标注。 */
function branchyPdir(caseId: CaseId): PdirSemantic {
  const base = pdirFor(caseId)
  const component = (id: string, numeral?: string): Component => ({
    id: id as ComponentId,
    name: '部件',
    kind: 'control',
    evidence: [],
    ...(numeral === undefined ? {} : { numeral }),
  })
  const annotation = (id: string, kind: Annotation['kind'], text: string): Annotation => ({
    id: id as AnnotationId,
    groupId: 'group:1' as AnnotationGroupId,
    kind,
    target: { kind: 'figure', figureId: 'fig-1' as FigureId },
    text,
    evidence: [],
  })
  const figure = base.figures[0]
  if (figure === undefined) throw new Error('base pdir 缺少图')
  return {
    document: {
      ...base.document,
      components: [
        component('start', '100'),
        component('bare'),
        component('blank', '  '),
        component('duplicate', '100'),
        component('check', '110'),
      ],
    },
    figures: [{
      ...figure,
      components: [
        'start' as ComponentId,
        'missing' as ComponentId,
        'bare' as ComponentId,
        'blank' as ComponentId,
        'duplicate' as ComponentId,
        'check' as ComponentId,
      ],
      annotations: [
        annotation('a1', 'numeral', '120'),
        annotation('a2', 'numeral', '110'),
        annotation('a3', 'numeral', '  '),
        annotation('a4', 'caption', '图1'),
      ],
    }],
  }
}

describe('createFilingPreflightProvider.resolveFigureInputs', () => {
  it('无附图时返回空缺失与空输入', async () => {
    const provider = createFilingPreflightProvider()
    await expect(provider.resolveFigureInputs({ figureCount: 0, bindings: [] })).resolves.toEqual({ missing: [] })
  })

  it('未解析到案卷目录或绑定不足时报告缺失', async () => {
    const provider = createFilingPreflightProvider()
    const noDir = await provider.resolveFigureInputs({ figureCount: 1, bindings: [] })
    expect(noDir.missing.map(item => item.id)).toEqual(['figure-analysis', 'numeral-table'])
    expect(noDir.missing[0]?.reason).toContain('未解析到案卷目录')

    const dir = await makeDir()
    const noBindings = await provider.resolveFigureInputs({ caseDir: dir, figureCount: 1, bindings: [] })
    expect(noBindings.missing[0]?.reason).toContain('缺少同案同 artifact digest')

    const wrongCount = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [{
        figureNumber: 1,
        artifactRef: `drawing_artifact@${HEX('a')}`,
        artifactDigest: HEX('b'),
      }],
    })
    expect(wrongCount.missing[0]?.reason).toContain('只有 1 项')
  })

  it('绑定图号必须恰为 1..N 且不重复', async () => {
    const dir = await makeDir()
    const provider = createFilingPreflightProvider()
    const wrongNumber = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 2,
        artifactRef: `drawing_artifact@${HEX('a')}`,
        artifactDigest: HEX('b'),
      }],
    })
    expect(wrongNumber.missing[0]?.reason).toContain('图号必须恰为 1..1')
    const duplicate = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        {
          figureNumber: 1,
          artifactRef: `drawing_artifact@${HEX('a')}`,
          artifactDigest: HEX('b'),
        },
        {
          figureNumber: 1,
          artifactRef: `drawing_artifact@${HEX('c')}`,
          artifactDigest: HEX('d'),
        },
      ],
    })
    expect(duplicate.missing[0]?.reason).toContain('图号必须恰为 1..2')
  })

  it('artifact 图号与绑定图号不一致或 legacy 标号重复时按规则处理', async () => {
    const dir = await makeDir()
    const caseId = 'case-numbers' as CaseId
    const stored = await storeV2(dir, pdirFor(caseId))
    const provider = createFilingPreflightProvider()
    const wrongArtifactNumber = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        {
          figureNumber: 1,
          artifactRef: stored.ref,
          artifactDigest: stored.artifact.digests.artifactDigest,
        },
        {
          figureNumber: 2,
          artifactRef: stored.ref,
          artifactDigest: stored.artifact.digests.artifactDigest,
        },
      ],
    })
    expect(wrongArtifactNumber.missing[0]?.reason).toContain('artifact 图号')

    const first = await storeLegacy(dir, {
      caseId,
      figureNumber: 1,
      inputRef: 'figure-input-1.json',
      input: { svg: '<svg/>', numerals: [{ componentId: 'c1', numeral: '1' }, { componentId: 'c2', numeral: '2' }] },
    })
    const second = await storeLegacy(dir, {
      caseId,
      figureNumber: 2,
      inputRef: 'figure-input-2.json',
      input: { svg: '<svg/>', numerals: [{ componentId: 'c1', numeral: '1' }, { componentId: 'c3', numeral: '3' }] },
    })
    const bothLegacy = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        {
          figureNumber: 1,
          artifactRef: first.ref,
          artifactDigest: first.artifact.digests.artifactDigest,
        },
        {
          figureNumber: 2,
          artifactRef: second.ref,
          artifactDigest: second.artifact.digests.artifactDigest,
        },
      ],
    })
    expect(bothLegacy.missing).toHaveLength(1)
    expect(bothLegacy.missing[0]?.reason).toContain('图 1、2')
    expect(bothLegacy.numeralTable).toEqual([{ numeral: '1' }, { numeral: '2' }, { numeral: '3' }])
  })

  it('混合 PDIR 与 legacy 图时只把 legacy 图记为缺少图面分析并保留可用图输入', async () => {
    const dir = await makeDir()
    const caseId = 'case-mixed' as CaseId
    const pdir = pdirFor(caseId)
    const v2 = await storeV2(dir, pdir, 'fig-1')
    const legacy = await storeLegacy(dir, {
      caseId,
      figureNumber: 2,
      inputRef: 'figure-input-2.json',
      input: { svg: '<svg/>', numerals: [{ componentId: 'c1', numeral: '1' }] },
    })
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        { figureNumber: 1, artifactRef: v2.ref, artifactDigest: v2.artifact.digests.artifactDigest },
        { figureNumber: 2, artifactRef: legacy.ref, artifactDigest: legacy.artifact.digests.artifactDigest },
      ],
    })
    expect(inputs.figureAnalysis?.map(item => item.figureNumber)).toEqual([1])
    expect(inputs.numeralTable).toEqual([
      { numeral: '100' },
      { numeral: '110' },
      { numeral: '1' },
    ])
    expect(inputs.missing).toHaveLength(1)
    expect(inputs.missing[0]?.reason).toContain('图 2 的 legacy v1 制品')
    expect(inputs.missing[0]?.reason).not.toContain('图 1')
  })

  it('从 v2 PDIR artifact 解析图面标号与标号表', async () => {
    const dir = await makeDir()
    const caseId = 'case-v2' as CaseId
    const stored = await storeDerivedPdir(dir, caseId, branchyPdir(caseId))
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(inputs.missing).toEqual([])
    expect(inputs.figureAnalysis).toEqual([{
      figureNumber: 1,
      usable: true,
      components: [{ refNumber: '100' }, { refNumber: '110' }, { refNumber: '120' }],
    }])
    expect(inputs.numeralTable).toEqual([{ numeral: '100' }, { numeral: '110' }])
  })

  it('多图绑定按图号排序并合并去重标号表', async () => {
    const dir = await makeDir()
    const caseId = 'case-multi' as CaseId
    const pdir = pdirFor(caseId, { twoFigures: true })
    const first = await storeV2(dir, pdir, 'fig-1')
    const second = await storeV2(dir, pdir, 'fig-2')
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        {
          figureNumber: 2,
          artifactRef: second.ref,
          artifactDigest: second.artifact.digests.artifactDigest,
        },
        {
          figureNumber: 1,
          artifactRef: first.ref,
          artifactDigest: first.artifact.digests.artifactDigest,
        },
      ],
    })
    expect(inputs.missing).toEqual([])
    expect(inputs.figureAnalysis?.map(item => item.figureNumber)).toEqual([1, 2])
    expect(inputs.numeralTable).toEqual([
      { numeral: '100' },
      { numeral: '110' },
      { numeral: '200' },
      { numeral: '210' },
    ])
  })

  it('从 PDIR 汇总逐图内容、来源、用途与结构表达，并贯通申请类型', async () => {
    const dir = await makeDir()
    const caseId = 'case-content' as CaseId
    const evidence = {
      source: 'specification' as const,
      quote: '壳体1与电源2电连接',
      documentDigest: HEX('d'),
      sourceContent: { ref: 'spec.md', sha256: HEX('a'), mediaType: 'text/plain' as const },
      paragraph: '[0012]',
    }
    const withEvidence = (
      base: PdirSemantic,
      typeId: string,
      content: 'circuit' | 'process',
    ): PdirSemantic => ({
      document: {
        ...base.document,
        applicationType: 'utility_model',
        components: base.document.components.map(component => ({ ...component, evidence: [evidence] })),
        relations: base.document.relations.map(relation => ({ ...relation, evidence: [evidence] })),
      },
      figures: base.figures.map(figure => ({
        ...figure,
        typeId,
        content: { content, source: 'vector', purpose: content === 'circuit' ? '电路结构图' : '控制流程图' },
        views: figure.views.map(view => ({ ...view, evidence: [evidence] })),
      })),
    })
    const circuit = await storeDerivedPdir(
      dir,
      caseId,
      withEvidence(pdirFor(caseId), 'electrical.circuit', 'circuit'),
    )
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: circuit.ref,
        artifactDigest: circuit.artifact.digests.artifactDigest,
      }],
    })
    expect(inputs.figureContents?.[0]).toMatchObject({
      figureNumber: 1,
      applicationType: 'utility_model',
      content: 'circuit',
      source: 'vector',
      purpose: '电路结构图',
      structureStatus: 'passed',
    })
    expect(inputs.figureContents?.[0]?.basis.length).toBeGreaterThan(0)

    const flowDir = await makeDir()
    const flowCase = 'case-flow-content' as CaseId
    const flow = await storeDerivedPdir(
      flowDir,
      flowCase,
      withEvidence(pdirFor(flowCase), 'software.flow', 'process'),
    )
    const flowInputs = await provider.resolveFigureInputs({
      caseDir: flowDir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: flow.ref,
        artifactDigest: flow.artifact.digests.artifactDigest,
      }],
    })
    expect(flowInputs.figureContents?.[0]?.structureStatus).toBe('failed')
    expect(flowInputs.figureContents?.[0]?.reason).toContain('不能证明产品的形状、构造')
  })

  it('从 legacy v1 artifact 的 inputContent 解析标号', async () => {
    const dir = await makeDir()
    const stored = await storeLegacy(dir, {
      input: {
        svg: '<svg/>',
        numerals: [
          { componentId: 'c1', numeral: '1' },
          { componentId: 'c2', numeral: '  ' },
          { componentId: 'c3', numeral: '1' },
          { componentId: 'c4', numeral: '2' },
        ],
      },
    })
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(inputs.missing).toHaveLength(1)
    expect(inputs.missing[0]).toMatchObject({ id: 'figure-analysis', label: '图面标号一致性' })
    expect(inputs.missing[0]?.reason).toContain('legacy v1 制品')
    expect(inputs.figureAnalysis).toBeUndefined()
    expect(inputs.numeralTable).toEqual([{ numeral: '1' }, { numeral: '2' }])
  })

  it('legacy inputContent 缺少 numerals 时标号表为空且图面分析记为缺失', async () => {
    const dir = await makeDir()
    const stored = await storeLegacy(dir, { input: { svg: '<svg/>' } })
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(inputs.figureAnalysis).toBeUndefined()
    expect(inputs.numeralTable).toEqual([])
    expect(inputs.missing.map(item => item.id)).toEqual(['figure-analysis'])
  })

  it.each([
    ['非法 JSON', '{'],
    ['非对象 JSON', '[]'],
    ['未知版本', JSON.stringify({ version: 3 })],
    ['v2 形状非法', JSON.stringify({ version: 2 })],
    ['v1 形状非法', JSON.stringify({ version: 1 })],
  ])('artifact %s 视为预检输入缺失', async (_label, text) => {
    const dir = await makeDir()
    const stored = await putContentAddressed(dir, 'drawing_artifact', text)
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: HEX('a'),
      }],
    })
    expect(inputs.missing).toHaveLength(2)
    expect(inputs.missing[0]?.reason).toContain('预检输入解析失败')
  })

  it('artifact 无法读取、摘要或图号不一致、跨案混用时报告缺失', async () => {
    const dir = await makeDir()
    const caseId = 'case-check' as CaseId
    const stored = await storeV2(dir, pdirFor(caseId))
    const provider = createFilingPreflightProvider()

    const missingFile = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: `drawing_artifact@${HEX('a')}`,
        artifactDigest: HEX('b'),
      }],
    })
    expect(missingFile.missing[0]?.reason).toContain('预检输入解析失败')

    const wrongDigest = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: HEX('f'),
      }],
    })
    expect(wrongDigest.missing[0]?.reason).toContain('artifactDigest')

    const wrongNumber = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 2,
        artifactRef: stored.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(wrongNumber.missing[0]?.reason).toContain('图号')

    const nonCanonicalText = JSON.stringify({ extra: true, ...JSON.parse(serializeDrawingArtifactV2(stored.artifact).text) })
    const nonCanonical = await putContentAddressed(dir, 'drawing_artifact', nonCanonicalText)
    const wrongRef = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: nonCanonical.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(wrongRef.missing[0]?.reason).toContain('完整摘要与绑定')

    const otherPdir = pdirFor('case-other' as CaseId, { twoFigures: true })
    const otherFigure = await storeV2(dir, otherPdir, 'fig-2')
    const first = await storeV2(dir, pdirFor(caseId))
    const crossCase = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 2,
      bindings: [
        {
          figureNumber: 1,
          artifactRef: first.ref,
          artifactDigest: first.artifact.digests.artifactDigest,
        },
        {
          figureNumber: 2,
          artifactRef: otherFigure.ref,
          artifactDigest: otherFigure.artifact.digests.artifactDigest,
        },
      ],
    })
    expect(crossCase.missing[0]?.reason).toContain('caseId')
  })

  it('legacy inputContent 不可读时报告缺失', async () => {
    const dir = await makeDir()
    const stored = await storeLegacy(dir)
    await rm(join(dir, 'figure-input.json'))
    const provider = createFilingPreflightProvider()
    const inputs = await provider.resolveFigureInputs({
      caseDir: dir,
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: stored.ref,
        artifactDigest: stored.artifact.digests.artifactDigest,
      }],
    })
    expect(inputs.missing).toHaveLength(2)
  })
})

describe('createFilingPreflightProvider.auditDraft', () => {
  it('把解析出的输入与缺失项交给纯函数预检', () => {
    const provider = createFilingPreflightProvider()
    const draft = {
      meta: {
        caseNumber: 'CN2026-0001',
        title: '一种检测装置',
        applicant: '示例',
        inventor: '张三',
        agent: '示例事务所',
        date: '2026-12-16',
      },
      claims: ['一种检测装置，其特征在于，包括壳体。'],
      abstract: ['本发明公开一种检测装置，包括壳体。'],
      figureFiles: ['fig1.png'],
      sections: {
        technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
        background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
        summary: [{ kind: 'paragraph', text: '本发明提供一种检测装置。' }],
        drawingDescriptions: [{ kind: 'list', items: ['检测装置的结构示意图'] }],
        embodiment: [{ kind: 'paragraph', text: '实施例1：如图1所示，包括壳体1。' }],
      },
    } satisfies SpecDraft
    const supplied = provider.auditDraft({
      draft,
      inputs: {
        figureAnalysis: [{ figureNumber: 1, usable: true, components: [] }],
        numeralTable: [],
        missing: [],
      },
    })
    expect(supplied.formalBlockingPassed).toBe(true)
    expect(supplied.notAssessed.filter(item => item.blocking)).toEqual([])

    const missing = provider.auditDraft({
      draft,
      inputs: {
        missing: [{ id: 'figure-analysis', label: '图面标号一致性', reason: 'artifact 解析失败' }],
      },
    })
    expect(missing.formalBlockingPassed).toBe(false)
    expect(missing.notAssessed.find(item => item.id === 'figure-analysis')?.reason).toBe('artifact 解析失败')

    const withExtras = provider.auditDraft({
      draft,
      acceptanceApplicationType: 'invention',
      inputs: {
        figureAnalysis: [{ figureNumber: 1, usable: true, components: [] }],
        numeralTable: [],
        figureContents: [],
        missing: [],
      },
    })
    expect(withExtras.formalBlockingPassed).toBe(true)
  })
})
