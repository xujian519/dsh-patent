import { readFileSync, readdirSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { instance } from '@viz-js/viz'
import {
  canonicalJson,
  SPEC_PART_HEADINGS,
  SPEC_PART_ORDER,
  type ApprovalReceiptVerifier,
  type ApplicationType,
  type CaseId,
  type FigureId,
  type PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { buildPdirFigureArtifact, specificationSourceRef } from '../src/figure/pdir/artifact-build.ts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  compilePdir,
  figureSourceDigest,
} from '../src/figure/pdir/index.ts'
import { buildPdirFigureChecks } from '../src/figure/pdir-checks.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'

/** W0 的三件贯穿基准案：可加载、可重复编译出相同 PDIR 摘要与预期检查。 */

const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'workbench-cases')
const viz = await instance()

type FixtureBlock = { readonly kind: 'paragraph'; readonly text: string } | { readonly kind: 'list'; readonly items: readonly string[] }

type WorkbenchCaseFixture = {
  readonly schemaVersion: 1
  readonly caseId: string
  readonly title: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
  readonly draft: {
    readonly meta: Record<string, string>
    readonly claims: readonly string[]
    readonly abstract: readonly string[]
    readonly figureFiles: readonly string[]
    readonly abstractFigure?: string
    readonly sections: Readonly<Record<string, readonly FixtureBlock[]>>
  }
  readonly figures: readonly {
    readonly figureNumber: number
    readonly typeId: string
    readonly input: Readonly<Record<string, JsonValue>>
  }[]
  readonly pdir: {
    readonly caseSemanticDigest: string
    readonly caseSourceDigest: string
    readonly figures: readonly { readonly id: string; readonly digest: string }[]
  }
  readonly expectedChecks: {
    readonly figureCount: number
    readonly figures: readonly {
      readonly figureNumber: number
      readonly typeId: string
      readonly viewCount: number
      readonly componentCount: number
      readonly relationCount: number
      readonly annotationCount: number
      readonly expectedStatuses: Readonly<Record<string, string>>
    }[]
  }
}

const approvals: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved' as const,
  }),
}
const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function loadFixture(name: string): WorkbenchCaseFixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as WorkbenchCaseFixture
}

function emptyPdir(fixture: WorkbenchCaseFixture): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: fixture.caseId as CaseId,
      applicationType: fixture.applicationType,
      components: [],
      relations: [],
      sources: [],
    },
    figures: [],
  }
}

function compileFixture(fixture: WorkbenchCaseFixture): PdirSemantic {
  if (fixture.figures.length === 0) return emptyPdir(fixture)
  return compilePdir({
    caseId: fixture.caseId as CaseId,
    applicationType: fixture.applicationType,
    figures: fixture.figures.map(figure => ({
      figureId: `fig-${String(figure.figureNumber)}` as FigureId,
      figureNumber: figure.figureNumber,
      typeId: figure.typeId,
      input: figure.input,
    })),
  })
}

function specificationOf(fixture: WorkbenchCaseFixture): string {
  const lines: string[] = []
  for (const partId of SPEC_PART_ORDER) {
    const blocks = fixture.draft.sections[partId] ?? []
    if (blocks.length === 0) continue
    lines.push(`## ${SPEC_PART_HEADINGS[partId]}`, '')
    for (const block of blocks) {
      if (block.kind === 'paragraph') lines.push(block.text, '')
      else for (const item of block.items) lines.push(`- ${item}`)
    }
  }
  return lines.join('\n')
}

describe('workbench baseline cases', () => {
  it('ships exactly the three baseline fixtures', () => {
    expect(readdirSync(FIXTURE_DIR).filter(name => name.endsWith('.json')).sort()).toEqual([
      'invention-figureless.json',
      'invention-method-flowchart.json',
      'utility-model-shell-spring.json',
    ])
  })

  it.each([
    'utility-model-shell-spring.json',
    'invention-figureless.json',
    'invention-method-flowchart.json',
  ])('%s compiles to the same expected evidence on repeat', (name) => {
    const fixture = loadFixture(name)
    expect(fixture.schemaVersion).toBe(1)
    expect(fixture.expectedChecks.figureCount).toBe(fixture.figures.length)
    const first = compileFixture(fixture)
    const second = compileFixture(fixture)
    expect(canonicalJson(second)).toBe(canonicalJson(first))
    expect(caseSemanticDigest(first)).toBe(fixture.pdir.caseSemanticDigest)
    expect(caseSourceDigest(first)).toBe(fixture.pdir.caseSourceDigest)
    expect(first.figures.map(figure => ({
      id: String(figure.id),
      digest: figureSourceDigest(first, figure),
    }))).toEqual(fixture.pdir.figures)
    for (const expected of fixture.expectedChecks.figures) {
      const figure = first.figures.find(candidate => candidate.number === expected.figureNumber)
      expect(figure).toBeDefined()
      expect(figure?.typeId).toBe(expected.typeId)
      expect(figure?.views).toHaveLength(expected.viewCount)
      expect(figure?.components).toHaveLength(expected.componentCount)
      expect(figure?.relations).toHaveLength(expected.relationCount)
      expect(figure?.annotations).toHaveLength(expected.annotationCount)
    }
  })

  it('keeps the figureless invention without abstract figure or empty drawing', () => {
    const fixture = loadFixture('invention-figureless.json')
    expect(fixture.figures).toEqual([])
    expect(fixture.abstractFigureNumber).toBeUndefined()
    expect(fixture.draft.abstractFigure).toBeUndefined()
    expect(fixture.draft.sections['drawingDescriptions']).toEqual([])
  })

  it('keeps the utility model abstract figure on figure 2 and the method claims free of numerals', () => {
    const utility = loadFixture('utility-model-shell-spring.json')
    expect(utility.applicationType).toBe('utility_model')
    expect(utility.abstractFigureNumber).toBe(2)
    expect(utility.draft.abstractFigure).toBe('2')
    expect(utility.figures.map(figure => figure.figureNumber)).toEqual([1, 2])

    const method = loadFixture('invention-method-flowchart.json')
    expect(method.applicationType).toBe('invention')
    expect(method.draft.claims.join('')).not.toMatch(/[（(]\d+[）)]/u)
    expect(method.figures[0]?.input['steps']).toBeInstanceOf(Array)
  })

  it.each([
    'utility-model-shell-spring.json',
    'invention-method-flowchart.json',
  ])('%s builds artifacts whose recomputed checks match the expected statuses', async (name) => {
    const fixture = loadFixture(name)
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-workbench-case-'))
    tempDirs.push(caseDir)
    const specification = specificationOf(fixture)
    const sourceRef = specificationSourceRef(specification)
    for (const figure of fixture.figures) {
      const style = resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId })
      const built = await buildPdirFigureArtifact({
        caseId: fixture.caseId as CaseId,
        figureNumber: figure.figureNumber,
        figureInput: figure.input,
        typeId: figure.typeId,
        ...(fixture.applicationType === 'utility_model' ? { applicationType: fixture.applicationType } : {}),
        caseDir,
        outputDir: join(caseDir, '04-撰写'),
        filename: `fig${String(figure.figureNumber)}`,
        style,
        fontName: 'Helvetica',
        fontPt: 5,
        dotEngine: 'dot',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        receiptRef: RECEIPT_REF,
        approvals,
        ...(figure.typeId === 'software.flow'
          ? { renderLayout: (dot: string, engine: string) => Promise.resolve(viz.renderString(dot, { format: 'json', engine })) }
          : {}),
        specification: { text: specification, sourceRef },
      })
      const checks = await buildPdirFigureChecks({
        caseDir,
        artifact: built.artifact,
        svgText: built.svgText,
        approvals,
        renderOptions: { minFontMm: 0.1 },
      })
      const expected = fixture.expectedChecks.figures.find(entry => entry.figureNumber === figure.figureNumber)
      expect(expected).toBeDefined()
      for (const [check, status] of Object.entries(expected?.expectedStatuses ?? {})) {
        expect(checks[check as keyof typeof checks]?.status).toBe(status)
      }
    }
  })
})
