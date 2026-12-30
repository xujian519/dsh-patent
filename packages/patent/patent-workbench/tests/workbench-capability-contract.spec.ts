import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { reportFigureCapabilities } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { FigureDeploymentCapability } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { PatentWorkbenchService } from '../src/rpc.ts'
import { capabilitiesFor, limitationsFor } from '../src/validation.ts'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
  WORKBENCH_FIXTURE_NAMES,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const WEB_PRESET = join(REPO_ROOT, 'packages/bundle/web-app/presets/patent.patch.yml')
const SDK_PRESET = join(REPO_ROOT, 'packages/bundle/sdk-preset/presets/patent.patch.yml')
const WEB_HOST_PATCH = join(REPO_ROOT, 'packages/bundle/web-app/cordis.patch.yml')

const CAPABILITY_ORDER = [
  'read-only',
  'cad-source-review-threads',
  'restricted-edit',
  'b3-reduced-copy-review',
  'b4-finished-document-review',
  'd4-coverage-matrix',
  'mechanical-structure',
  'mechanical-assembly',
  'electronic-delivery',
  'native-xml-delivery',
] as const

const FULL_DEPLOYMENT: FigureDeploymentCapability = {
  approvalVerifier: true,
  filingProviders: true,
  signingIssuer: true,
  signingKey: true,
  approvalService: true,
}

import { loadCordisYaml, presetDefinitions } from '../../../../scripts/cordis-yaml.ts'
let baseRoot: string

beforeAll(async () => {
  baseRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-capability-'))
  await prepareWorkbenchCaseRoot(baseRoot)
}, 120_000)

afterAll(() => {
  rmSync(baseRoot, { recursive: true, force: true })
})

/** Non-comment preset lines, preserving order and indentation for equality checks. */
function activeLines(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
}

function presetDefinitionsWithoutAvailability(path: string): unknown[] {
  return presetDefinitions(loadCordisYaml(readFileSync(path, 'utf8'))).map((config) => {
    delete (config as { availability?: unknown }).availability
    return config
  })
}
describe('workbench capability contract', () => {
  it('keeps the Web and SDK patent presets aligned without shipping signing secrets or font paths', () => {
    const web = activeLines(WEB_PRESET)
    expect(presetDefinitionsWithoutAvailability(SDK_PRESET)).toEqual(presetDefinitionsWithoutAvailability(WEB_PRESET))
    const presetText = web.join('\n')
    expect(presetText).toContain('provideFigureCapabilities: true')
    expect(presetText).toContain('figureApprovalIssuer: dsh-patent')
    expect(presetText).toContain('structureFigureEnabled: true')
    expect(presetText).not.toMatch(/figureApprovalKey:\s*\S/u)
    expect(presetText).not.toMatch(/figureFontFiles:\s*\S/u)
  })

  it('mounts the workbench read-only by default with opt-in restricted editing from the host environment', () => {
    const hostText = activeLines(WEB_HOST_PATCH).join('\n')
    expect(hostText).toContain('id: patent-workbench')
    expect(hostText).toContain('DSH_PATENT_WORKBENCH_RESTRICTED_EDIT === \'true\'')
    expect(hostText).toContain('DSH_PATENT_WORKBENCH_APPROVAL_ISSUER')
    expect(hostText).toContain('DSH_PATENT_WORKBENCH_APPROVAL_KEY')
    expect(activeLines(SDK_PRESET).join('\n')).not.toContain('patent-workbench')
  })

  it('lists read-only as the only default available capability and never implies editing or final delivery', () => {
    const readOnly = capabilitiesFor(false)
    expect(readOnly.map(capability => capability.name)).toEqual([...CAPABILITY_ORDER])
    for (const capability of readOnly) {
      if (capability.name === 'read-only' || capability.name === 'cad-source-review-threads') {
        expect(capability.available).toBe(true)
        expect(capability.reason).toBeUndefined()
      } else {
        expect(capability.available).toBe(false)
        expect(capability.reason).toBeTruthy()
      }
    }
    expect(readOnly.filter(capability => capability.available).map(capability => capability.name))
      .toEqual(['read-only', 'cad-source-review-threads'])
    expect(limitationsFor(readOnly)).toHaveLength(CAPABILITY_ORDER.length - 2)

    const editable = capabilitiesFor(true)
    expect(editable.filter(capability => capability.available).map(capability => capability.name))
      .toEqual(['read-only', 'cad-source-review-threads', 'restricted-edit'])
    expect(editable.find(capability => capability.name === 'electronic-delivery')?.available).toBe(false)
    expect(editable.find(capability => capability.name === 'native-xml-delivery')?.available).toBe(false)
    expect(editable.find(capability => capability.name === 'mechanical-structure')?.available).toBe(false)
    expect(editable.find(capability => capability.name === 'mechanical-assembly')?.available).toBe(false)
    expect(limitationsFor(editable)).toHaveLength(CAPABILITY_ORDER.length - 3)
  })

  it('reads the three baseline cases to their expected endpoints with read-only capabilities', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const summaries = await reader.listCaseSummaries()
    expect(summaries.map(summary => summary.caseId)).toEqual([
      'invention-figureless',
      'invention-method-flowchart',
      'utility-model-shell-spring',
    ])
    for (const summary of summaries) {
      expect(summary.capabilities).toEqual(capabilitiesFor(false))
      expect(summary.capabilities.filter(capability => capability.available).map(capability => capability.name))
        .toEqual(['read-only', 'cad-source-review-threads'])
    }

    const utility = summaries.find(summary => summary.caseId === 'utility-model-shell-spring')
    expect(utility).toMatchObject({
      figureNumbers: [1, 2],
      abstractFigureNumber: 2,
    })
    const utilitySnapshot = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    expect(utilitySnapshot.capabilities.filter(capability => capability.available).map(capability => capability.name))
      .toEqual(['read-only', 'cad-source-review-threads'])
    expect(utilitySnapshot.checks.annotationCheck.status).toBe('passed')

    const flowchart = await reader.readFigureSnapshot('invention-method-flowchart', 'fig-1')
    expect(flowchart.pdir.semantic.figures[0]?.typeId).toBe('software.flow')
    expect(flowchart.capabilities.filter(capability => capability.available).map(capability => capability.name))
      .toEqual(['read-only', 'cad-source-review-threads'])

    const figureless = summaries.find(summary => summary.caseId === 'invention-figureless')
    expect(figureless).toMatchObject({ figureNumbers: [], currentVersions: [] })
    expect(figureless?.abstractFigureNumber).toBeUndefined()

    for (const name of WORKBENCH_FIXTURE_NAMES) {
      const fixture = readWorkbenchFixture(name)
      if (fixture.figures.length === 0) {
        const report = reportFigureCapabilities({
          renderLayoutAvailable: false,
          fontFileCount: 0,
          deployment: FULL_DEPLOYMENT,
        })
        expect(report.figureless).toBe(true)
        expect(report.solvable.available).toBe(true)
        expect(report.formallyBuildable.available).toBe(true)
        expect(report.finalDeliverable.available).toBe(true)
        continue
      }
      for (const figure of fixture.figures) {
        const report = reportFigureCapabilities({
          typeId: figure.typeId,
          renderLayoutAvailable: true,
          fontFileCount: 1,
          deployment: FULL_DEPLOYMENT,
        })
        expect(report.solvable.available).toBe(true)
        expect(report.formallyBuildable.available).toBe(true)
        expect(report.finalDeliverable.available).toBe(true)
      }
    }
  })

  it('matches workbench capability rows with deployment preflight solver results', () => {
    const rows = capabilitiesFor(false)
    const unavailable = (name: string): boolean =>
      rows.find(capability => capability.name === name)?.available === false
    expect(reportFigureCapabilities({
      typeId: 'mechanical.structure',
      renderLayoutAvailable: true,
      fontFileCount: 1,
      deployment: FULL_DEPLOYMENT,
    }).solvable.available).toBe(false)
    expect(unavailable('mechanical-structure')).toBe(true)
    expect(reportFigureCapabilities({
      typeId: 'mechanical.assembly',
      renderLayoutAvailable: true,
      fontFileCount: 1,
      deployment: FULL_DEPLOYMENT,
    }).solvable.available).toBe(false)
    expect(unavailable('mechanical-assembly')).toBe(true)
    expect(reportFigureCapabilities({
      typeId: 'mechanical.section',
      renderLayoutAvailable: false,
      fontFileCount: 1,
      deployment: FULL_DEPLOYMENT,
    }).solvable.available).toBe(true)

    const figureless = reportFigureCapabilities({
      renderLayoutAvailable: false,
      fontFileCount: 0,
      deployment: FULL_DEPLOYMENT,
    })
    expect(figureless.figureless).toBe(true)
    expect(figureless.solvable.available).toBe(true)
    expect(figureless.formallyBuildable.available).toBe(true)
    expect(figureless.finalDeliverable.available).toBe(true)
    expect(JSON.stringify(figureless)).not.toContain('CAD')
  })

  it('reports restricted-edit only when the Host is configured and never exposes the signing key', async () => {
    const readOnlyCtx = new Context()
    try {
      await readOnlyCtx.use(PatentWorkbenchService, { caseRoot: baseRoot })
      const readOnlyService = readOnlyCtx.get('patentWorkbench') as PatentWorkbenchService
      const summary = await readOnlyService.readCaseSummary('utility-model-shell-spring', new AbortController().signal)
      expect(summary.capabilities.filter(capability => capability.available).map(capability => capability.name))
        .toEqual(['read-only', 'cad-source-review-threads'])
    } finally {
      await readOnlyCtx.fiber.dispose()
    }

    const editableCtx = new Context()
    try {
      await editableCtx.use(PatentWorkbenchService, {
        caseRoot: baseRoot,
        restrictedEdit: true,
        approvalIssuer: FIXTURE_APPROVAL_ISSUER,
        approvalKey: FIXTURE_APPROVAL_KEY,
      })
      const editableService = editableCtx.get('patentWorkbench') as PatentWorkbenchService
      const signal = new AbortController().signal
      const summary = await editableService.readCaseSummary('utility-model-shell-spring', signal)
      expect(summary.capabilities.filter(capability => capability.available).map(capability => capability.name))
        .toEqual(['read-only', 'cad-source-review-threads', 'restricted-edit'])
      const snapshot = await editableService.readFigureSnapshot('utility-model-shell-spring', 'fig-1', signal)
      expect(JSON.stringify(summary)).not.toContain(FIXTURE_APPROVAL_KEY)
      expect(JSON.stringify(snapshot)).not.toContain(FIXTURE_APPROVAL_KEY)
    } finally {
      await editableCtx.fiber.dispose()
    }
  })
})
