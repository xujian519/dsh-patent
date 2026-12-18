/**
 * Shared W0 baseline fixture builder for the workbench Host tests and web e2e.
 * Each fixture JSON doubles as the case manifest (`workbench-case.json`) and
 * has real immutable artifacts built through the production PDIR pipeline.
 * @module @deepseek-ai/dsh-patent-workbench/tests/fixture-cases
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { instance } from '@viz-js/viz'
import { SPEC_PART_HEADINGS, SPEC_PART_ORDER, type ApprovalReceiptVerifier, type ApplicationType, type CaseId } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { buildPdirFigureArtifact, resolveDrawingStyle, specificationSourceRef } from '@deepseek-ai/dsh-patent-tools/figure/engine'

/** Fixture file names shipped under patent-tools' workbench-cases directory. */
export const WORKBENCH_FIXTURE_NAMES = [
  'invention-figureless.json',
  'invention-method-flowchart.json',
  'utility-model-shell-spring.json',
] as const

/** One fixture file name. */
export type WorkbenchFixtureName = (typeof WORKBENCH_FIXTURE_NAMES)[number]

/** One fixture block in the draft sections. */
type FixtureBlock = { readonly kind: 'paragraph'; readonly text: string } | { readonly kind: 'list'; readonly items: readonly string[] }

/** Fixture shape consumed by the workbench helper. */
export type WorkbenchCaseFixture = {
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
}

/** Directory holding the three W0 fixtures. */
export const WORKBENCH_FIXTURE_DIR = fileURLToPath(new URL('./fixtures/workbench-cases', import.meta.url))

/** Stable approval verifier used while building fixture artifacts. */
export const FIXTURE_APPROVALS: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved' as const,
  }),
}

/** Stable fact approval receipt reference used by fixture builds. */
export const FIXTURE_RECEIPT_REF = `figure_review@${'b'.repeat(64)}`

/** Load one fixture JSON from the shipped W0 fixture directory. */
export function readWorkbenchFixture(name: WorkbenchFixtureName): WorkbenchCaseFixture {
  return JSON.parse(readFileSync(join(WORKBENCH_FIXTURE_DIR, name), 'utf8')) as WorkbenchCaseFixture
}

/** Build the canonical specification markdown from a fixture draft. */
export function fixtureSpecification(fixture: WorkbenchCaseFixture): string {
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

/**
 * Build one fixture figure artifact into the case directory.
 * @param caseDir - Case directory receiving immutable sources, artifact, and pointer.
 * @param fixture - Fixture metadata and figure input.
 * @param figure - Figure entry to build.
 * @param inputOverride - Optional changed input for a second revision.
 * @returns built artifact metadata.
 */
export async function buildFixtureFigure(
  caseDir: string,
  fixture: WorkbenchCaseFixture,
  figure: WorkbenchCaseFixture['figures'][number],
  inputOverride?: Readonly<Record<string, JsonValue>>,
): Promise<Awaited<ReturnType<typeof buildPdirFigureArtifact>>> {
  const specification = fixtureSpecification(fixture)
  const style = resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId })
  const viz = figure.typeId === 'software.flow' ? await instance() : undefined
  return buildPdirFigureArtifact({
    caseId: fixture.caseId as CaseId,
    figureNumber: figure.figureNumber,
    figureInput: inputOverride ?? figure.input,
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
    receiptRef: FIXTURE_RECEIPT_REF,
    approvals: FIXTURE_APPROVALS,
    ...(viz === undefined
      ? {}
      : { renderLayout: (dot: string, engine: string) => Promise.resolve(viz.renderString(dot, { format: 'json', engine })) }),
    specification: { text: specification, sourceRef: specificationSourceRef(specification) },
  })
}

/**
 * Materialize a case root with all three baseline fixtures and their real artifacts.
 * @param caseRoot - Directory to populate with `<caseId>/` subdirectories.
 * @param names - Fixture files to prepare; defaults to all three baseline cases.
 * @returns the prepared case root and ids.
 */
export async function prepareWorkbenchCaseRoot(
  caseRoot: string,
  names: readonly WorkbenchFixtureName[] = WORKBENCH_FIXTURE_NAMES,
): Promise<{ readonly caseRoot: string; readonly caseIds: readonly string[] }> {
  await mkdir(caseRoot, { recursive: true })
  const caseIds: string[] = []
  for (const name of names) {
    const fixture = readWorkbenchFixture(name)
    const caseDir = join(caseRoot, fixture.caseId)
    await mkdir(caseDir, { recursive: true })
    await writeFile(join(caseDir, 'workbench-case.json'), readFileSync(join(WORKBENCH_FIXTURE_DIR, name), 'utf8'), 'utf8')
    for (const figure of fixture.figures) await buildFixtureFigure(caseDir, fixture, figure)
    caseIds.push(fixture.caseId)
  }
  return { caseRoot, caseIds }
}
