import { describe, expect, it } from 'vitest'
import type { JsonObject } from '@deepseek-ai/dsh-patent-case'
import { contentDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import { ArtifactError, artifactRef } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  artifactBodyToJson,
  artifactMediaType,
  parseArtifactBody,
  toArtifactMeta,
} from '../src/artifact-records.ts'

const text = '权利要求 1'
const ref = artifactRef('claims_draft', text)
const validBody: JsonObject = {
  registration: 'artifact',
  artifactName: 'claims_draft',
  ref,
  digest: ref.split('@')[1] as string,
  contentDigest: contentDigest(new TextEncoder().encode(text)),
  bytes: new TextEncoder().encode(text).byteLength,
  mediaType: 'text/markdown',
  operationId: 'operation_11111111111111111111111111111111',
  createdAt: '2026-12-20T00:00:00.000Z',
  stageId: 'draft_claims',
  manifestId: 'patent_disclosure_v1',
  runId: 'run-1',
}

function expectInvalid(body: JsonObject): void {
  expect(() => parseArtifactBody(body)).toThrow(ArtifactError)
  try {
    parseArtifactBody(body)
  } catch (error) {
    expect(error).toMatchObject({ code: 'index-unreadable' })
  }
}

describe('managed artifact record bodies', () => {
  it('round-trips workflow metadata with and without an optional recovery source', () => {
    const parsed = parseArtifactBody(validBody)
    expect(parsed).toEqual({
      registration: 'artifact',
      artifactName: 'claims_draft',
      ref,
      digest: ref.split('@')[1],
      contentDigest: validBody['contentDigest'],
      bytes: new TextEncoder().encode(text).byteLength,
      mediaType: 'text/markdown',
      operationId: 'operation_11111111111111111111111111111111',
      createdAt: '2026-12-20T00:00:00.000Z',
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'run-1',
    })
    if (parsed.registration !== 'artifact') throw new Error('workflow registration expected')
    expect(toArtifactMeta(parsed)).toEqual({
      name: 'claims_draft',
      ref,
      digest: ref.split('@')[1],
      bytes: new TextEncoder().encode(text).byteLength,
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'run-1',
      createdAt: '2026-12-20T00:00:00.000Z',
    })
    expect(artifactBodyToJson(parsed)).toEqual(validBody)
    expect(artifactMediaType('claims_draft')).toBe('text/markdown')
    expect(artifactMediaType('drawing_artifact')).toBe('application/json')
    expect(artifactMediaType('insight_confirmation')).toBe('application/json')

    const recovered = parseArtifactBody({ ...validBody, recoveredFromRun: 'source-run' })
    if (recovered.registration !== 'artifact') throw new Error('workflow registration expected')
    expect(toArtifactMeta(recovered)).toMatchObject({ recoveredFromRun: 'source-run' })
    expect(artifactBodyToJson(recovered)).toMatchObject({ recoveredFromRun: 'source-run' })
  })

  it('round-trips content-addressed evidence without workflow source fields', () => {
    const evidence: JsonObject = {
      registration: 'evidence',
      artifactName: 'figure_review',
      ref: artifactRef('figure_review', '{}'),
      digest: artifactRef('figure_review', '{}').split('@')[1] as string,
      contentDigest: contentDigest(new TextEncoder().encode('{}')),
      bytes: 2,
      mediaType: 'application/json',
      operationId: 'operation_22222222222222222222222222222222',
      createdAt: '2026-12-20T00:00:00.000Z',
    }
    const parsed = parseArtifactBody(evidence)
    expect(parsed.registration).toBe('evidence')
    expect(artifactBodyToJson(parsed)).toEqual(evidence)
  })

  it('rejects malformed durable metadata field by field', () => {
    expectInvalid({ ...validBody, registration: 'other' })
    expectInvalid({ ...validBody, artifactName: 1 })
    expectInvalid({ ...validBody, artifactName: '' })
    expectInvalid({ ...validBody, artifactName: 'unknown_artifact' })
    expectInvalid({ ...validBody, ref: 'invalid-ref' })
    expectInvalid({ ...validBody, ref: artifactRef('spec_draft', text) })
    expectInvalid({ ...validBody, digest: '000000000000' })
    expectInvalid({ ...validBody, contentDigest: 'not-a-digest' })
    expectInvalid({ ...validBody, bytes: '1' })
    expectInvalid({ ...validBody, bytes: 1.5 })
    expectInvalid({ ...validBody, bytes: -1 })
    expectInvalid({ ...validBody, mediaType: 'text/plain' })
    expectInvalid({ ...validBody, operationId: '' })
    expectInvalid({ ...validBody, createdAt: '' })
    expectInvalid({ ...validBody, stageId: 1 })
    expectInvalid({ ...validBody, stageId: '' })
    const { stageId: _stage, ...withoutStage } = validBody
    const { manifestId: _manifest, ...withoutManifest } = validBody
    const { runId: _run, ...withoutRun } = validBody
    expectInvalid(withoutStage)
    expectInvalid(withoutManifest)
    expectInvalid(withoutRun)
  })
})
