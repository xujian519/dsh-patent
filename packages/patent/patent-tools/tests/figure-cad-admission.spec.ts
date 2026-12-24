import { describe, expect, it } from 'vitest'
import {
  cadAdmissionDisposition,
  evaluateCadAdmission,
  resolveCadAdmissionConfig,
} from '../src/figure/cad-admission.ts'
import type { CadGeometryEvidence } from '../src/figure/cad-admission.ts'

const MODEL_SHA = 'a'.repeat(64)

const source = {
  bundleRef: {
    ref: `cad_source_bundle@${'b'.repeat(64)}`,
    sha256: 'b'.repeat(64),
    mediaType: 'application/json' as const,
  },
  evidenceLevel: 'authored' as const,
  exportFiles: [{
    source: {
      ref: `figure-sources/${MODEL_SHA}.step`,
      sha256: MODEL_SHA,
      mediaType: 'model/step' as const,
    },
  }],
}

function geometry(overrides: Partial<CadGeometryEvidence> = {}): CadGeometryEvidence {
  return {
    modelSha256: MODEL_SHA,
    source: {
      kind: 'host-freecad',
      implementation: 'freecad-cad-precheck',
      version: '1.1.3',
    },
    recomputable: true,
    shapeNull: false,
    isValid: true,
    faces: 12,
    edges: 24,
    closedShell: true,
    manifold: true,
    volumeMm3: 1000,
    boundingBoxMm: [10, 10, 10],
    interferenceVolumeMm3: 0,
    minWallThicknessMm: 2,
    ...overrides,
  }
}

describe('CAD admission evaluator', () => {
  it('keeps schematic geometry defects advisory and non-blocking', () => {
    const report = evaluateCadAdmission({
      purpose: 'schematic',
      source,
      geometry: [geometry({ isValid: false, closedShell: false })],
      config: resolveCadAdmissionConfig(),
    })

    expect(report.status).toBe('passed')
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-shape-valid', severity: 'advisory' }),
      expect.objectContaining({ check: 'cad-shell-closed', severity: 'advisory' }),
    ]))
    expect(report.findings.some(finding => finding.severity === 'blocking')).toBe(false)
  })

  it('requires geometry evidence for formal drawings', () => {
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source,
      geometry: [],
      config: resolveCadAdmissionConfig(),
    })

    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'missing-evidence', check: 'cad-geometry-evidence' }),
    ]))
  })

  it('fails formal drawings when measured geometry is invalid', () => {
    const report = evaluateCadAdmission({
      purpose: 'formal-assembly',
      source,
      geometry: [geometry({ shapeNull: true, isValid: false, faces: 0, edges: 0, closedShell: false })],
      config: resolveCadAdmissionConfig(),
    })

    expect(report.status).toBe('failed')
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-shape-valid', severity: 'blocking' }),
    ]))
  })

  it('applies interference and wall-thickness thresholds from configuration', () => {
    const failed = evaluateCadAdmission({
      purpose: 'formal-structure',
      source,
      geometry: [geometry({ interferenceVolumeMm3: 2, minWallThicknessMm: 0.5 })],
      config: resolveCadAdmissionConfig(),
    })
    expect(failed.status).toBe('failed')
    expect(failed.findings.map(finding => finding.check)).toEqual(expect.arrayContaining([
      'cad-interference-limit',
      'cad-min-wall-thickness',
    ]))

    const accepted = evaluateCadAdmission({
      purpose: 'formal-structure',
      source,
      geometry: [geometry({ interferenceVolumeMm3: 2, minWallThicknessMm: 0.5 })],
      config: resolveCadAdmissionConfig({ maxInterferenceMm3: 3, minWallThicknessMm: 0.4 }),
    })
    expect(accepted.status).toBe('passed')
  })

  it('distinguishes absent CAD sources from missing measurements', () => {
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      config: resolveCadAdmissionConfig(),
    })
    expect(report.status).toBe('not_applicable')
    expect(report.assessmentIssues).toEqual([])
  })

  it('does not pass formal admission for a source with no export models', () => {
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: { ...source, exportFiles: [] },
      geometry: [],
      config: resolveCadAdmissionConfig(),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'missing-evidence', check: 'cad-geometry-evidence' }),
    ]))
  })

  it('maps objective reports to configured gate dispositions', () => {
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source,
      geometry: [],
      config: resolveCadAdmissionConfig(),
    })
    expect(cadAdmissionDisposition(report, 'off')).toBe('accepted')
    expect(cadAdmissionDisposition(report, 'warning')).toBe('warning')
    expect(cadAdmissionDisposition(report, 'error')).toBe('blocked')
  })
})
