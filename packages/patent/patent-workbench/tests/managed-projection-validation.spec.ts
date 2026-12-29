import { describe, expect, it } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { PatentCaseProtocolError, type Digest, type MatterId, type OperationId } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest, canonicalizeJson, contentDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND } from '@deepseek-ai/dsh-patent-case-tools'
import { sha256Hex, type ApprovalVerificationRequest, type CaseId } from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { ManagedWorkbenchCaseReader, WORKBENCH_PROJECTION_DOMAIN_TYPE } from '../src/managed-case-source.ts'
import { findOperationArtifact } from '../src/managed-revision-support.ts'
import { WorkbenchReadError } from '../src/errors.ts'
import { FIXTURE_APPROVAL_ISSUER, FIXTURE_APPROVAL_KEY } from '../../patent-tools/tests/workbench-fixture-cases.ts'
import { UTC, UTILITY_CASE, legacyRoot, tempRoot, operation, record, putProjectionResource, caseContext, ingestLegacyCase, serviceFor, ARTIFACT_REF, RESOURCE_ID, REVISION_ID, baseProjection, minimalCase, ManagedReaderProbe, stubPatentCase, mutateProjection, useSpecLifecycle } from './managed-case-reader-support.ts'

useSpecLifecycle()

describe('managed projection validation and error mapping', () => {
  it('supports optional manifest and pointer fields and sorts figures deterministically', async () => {
    const workspace = await tempRoot('dsh-managed-options-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-options-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const baseMatter = brandString<MatterId>('matter_11111111111111111111111111111111')
    await minimalCase(context, workspace, baseMatter, { projection: baseProjection() })
    const baseSummary = await service.readCaseSummary(baseMatter, signal)
    expect(baseSummary.title).toBeUndefined()
    expect(baseSummary.abstractFigureNumber).toBeUndefined()

    const richMatter = brandString<MatterId>('matter_22222222222222222222222222222222')
    const projection = baseProjection()
    const specification = { ref: 'figure-sources/test.spec.md', sha256: '4'.repeat(64) }
    const first = projection.figures[0] as ReturnType<typeof baseProjection>['figures'][number] & {
      panelSuffix?: string
      deliveryEligible?: boolean
    }
    const rich = {
      ...projection,
      title: '受管案件',
      abstractFigureNumber: 1,
      figures: [
        {
          ...first,
          figureId: 'fig-b',
          panelSuffix: 'B',
          deliveryEligible: true,
          sources: { ...first.sources, specification },
        },
        {
          ...first,
          figureId: 'fig-a',
          panelSuffix: 'A',
        },
      ],
      sources: [
        ...projection.sources,
        {
          ...specification,
          resourceId: RESOURCE_ID,
          revisionId: REVISION_ID,
        },
      ],
    }
    await minimalCase(context, workspace, richMatter, { projection: rich })
    const richSummary = await service.readCaseSummary(richMatter, signal)
    expect(richSummary.title).toBe('受管案件')
    expect(richSummary.abstractFigureNumber).toBe(1)
    expect(richSummary.currentVersions.map(version => version.figureId)).toEqual(['fig-a', 'fig-b'])
  })

  it('rejects malformed or unsupported projection records before exposing them', async () => {
    const workspace = await tempRoot('dsh-managed-malformed-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-malformed-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const mutations: Array<(projection: ReturnType<typeof baseProjection>) => void> = [
      (projection) => { projection.schemaVersion = 2 },
      (projection) => { projection.artifacts.push({ ...projection.artifacts[0]! }) },
      (projection) => { projection.sources.push({ ...projection.sources[0]! }) },
      (projection) => { projection.figures.push({ ...projection.figures[0]!, figureNumber: 2 }) },
      (projection) => { projection.figures.push({ ...projection.figures[0]!, figureId: 'fig-2' }) },
      (projection) => { projection.figures[0]!.artifactRef = `drawing_artifact@${'f'.repeat(64)}` },
      (projection) => { projection.figures[0]!.sources.input.ref = 'figure-sources/missing.input.json' },
      (projection) => { projection.figures[0]!.sources.input.sha256 = 'f'.repeat(64) },
    ]
    let index = 1
    for (const mutate of mutations) {
      const matterId = brandString<MatterId>(`matter_${String(index).padStart(32, '0')}`)
      index += 1
      await minimalCase(context, workspace, matterId, { projection: mutateProjection(mutate) })
      const failure = await service.readCaseSummary(matterId, signal).catch((error: unknown) => error)
      expect(remoteErrorOf(failure), String(index)).toMatchObject({
        code: 'workbench/request-failed',
        details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
      })
    }

    const unsupportedMatter = brandString<MatterId>('matter_99999999999999999999999999999999')
    await minimalCase(context, workspace, unsupportedMatter, {
      projection: baseProjection(),
      requires: ['future.cap'],
    })
    const unsupported = await service.readCaseSummary(unsupportedMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unsupported)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          details: { patentCaseCode: 'FORMAT_UNSUPPORTED' },
        },
      },
    })

    const malformedJsonMatter = brandString<MatterId>(`matter_${'8'.repeat(32)}`)
    const malformedCreate = await context.patentCase.beginOperation(operation(malformedJsonMatter))
    const host = createCaseHostWriter(context.patentCase)
    await host.initializeCasePackage(malformedCreate.context, workspace, record('case.bootstrap', {
      matterId: malformedJsonMatter,
      source: { kind: 'new' },
      operationId: malformedCreate.context.operationId,
    }))
    const badProjection = await putProjectionResource(context, workspace, malformedJsonMatter, undefined, {
      rawText: '{not-json',
    })
    const malformedCommit = await context.patentCase.beginOperation(operation(malformedJsonMatter))
    await host.publishCaseCommit(malformedCommit.context, workspace, record('case.commit', {
      operationId: malformedCommit.context.operationId,
      parentCommitIds: [],
      revisions: [badProjection],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const badJson = await service.readCaseSummary(malformedJsonMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(badJson)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const unsupportedResourceMatter = brandString<MatterId>(`matter_${'d'.repeat(32)}`)
    const unsupportedCreate = await context.patentCase.beginOperation(operation(unsupportedResourceMatter))
    await host.initializeCasePackage(unsupportedCreate.context, workspace, record('case.bootstrap', {
      matterId: unsupportedResourceMatter,
      source: { kind: 'new' },
      operationId: unsupportedCreate.context.operationId,
    }))
    const unsupportedResourceOp = await context.patentCase.beginOperation(operation(unsupportedResourceMatter))
    await host.putCaseRecord(unsupportedResourceOp.context, workspace, {
      ...record('case.resource', {
        resourceId: context.patentCase.createId('resource'),
        scope: 'shared',
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: unsupportedResourceOp.context.operationId,
      }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unsupportedResource = await service.readCaseSummary(unsupportedResourceMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unsupportedResource)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          details: { patentCaseCode: 'FORMAT_UNSUPPORTED' },
        },
      },
    })

    const unsupportedDomainMatter = brandString<MatterId>(`matter_${'a'.repeat(32)}`)
    const domainCreate = await context.patentCase.beginOperation(operation(unsupportedDomainMatter))
    await host.initializeCasePackage(domainCreate.context, workspace, record('case.bootstrap', {
      matterId: unsupportedDomainMatter,
      source: { kind: 'new' },
      operationId: domainCreate.context.operationId,
    }))
    const domainOp = await context.patentCase.beginOperation(operation(unsupportedDomainMatter))
    await host.putCaseRecord(domainOp.context, workspace, {
      ...record('patent.test.note', { note: 'future capability' }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unsupportedDomain = await service.readCaseSummary(unsupportedDomainMatter, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(unsupportedDomain)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const unrelatedResourceMatter = brandString<MatterId>(`matter_${'b'.repeat(32)}`)
    const unrelatedCreate = await context.patentCase.beginOperation(operation(unrelatedResourceMatter))
    await host.initializeCasePackage(unrelatedCreate.context, workspace, record('case.bootstrap', {
      matterId: unrelatedResourceMatter,
      source: { kind: 'new' },
      operationId: unrelatedCreate.context.operationId,
    }))
    const unrelatedOp = await context.patentCase.beginOperation(operation(unrelatedResourceMatter))
    await host.putCaseRecord(unrelatedOp.context, workspace, {
      ...record('case.resource', {
        resourceId: context.patentCase.createId('resource'),
        scope: 'shared',
        domainType: 'patent-writing',
        operationId: unrelatedOp.context.operationId,
      }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unrelatedResource = await service.readCaseSummary(unrelatedResourceMatter, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(unrelatedResource)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })
  })

  it('maps protocol, transport, and listing failures without hiding unreadable projections', async () => {
    const workspace = await tempRoot('dsh-managed-errors-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-errors-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const missingMatter = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const missing = await service.readCaseSummary(missingMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(missing)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: { code: 'CASE_NOT_FOUND', details: { patentCaseCode: 'REFERENCE_MISSING' } },
      },
    })
    const invalidId = await service.readCaseSummary('legacy-case', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(invalidId)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    for (const code of ['AUTHORIZATION_DENIED', 'AUTHENTICATION_REQUIRED', 'CASE_NOT_ADOPTED', 'CONTENT_WAITING'] as const) {
      const reader = new ManagedWorkbenchCaseReader({
        patentCase: stubPatentCase(() => Promise.reject(new PatentCaseProtocolError(code, 'stub'))),
        workspaceRoot: workspace,
      })
      const failure = await reader.readCaseSummary(missingMatter).catch((error: unknown) => error)
      expect(failure, code).toBeInstanceOf(WorkbenchReadError)
      expect((failure as WorkbenchReadError).workbenchError).toMatchObject({
        code: code === 'CONTENT_WAITING' ? 'ARTIFACT_UNREADABLE' : 'OPERATION_NOT_ALLOWED',
        details: { patentCaseCode: code },
      })
    }
    const unknownReader = new ManagedWorkbenchCaseReader({
      patentCase: stubPatentCase(() => Promise.reject(new Error('boom'))),
      workspaceRoot: workspace,
    })
    const unknownFailure = await unknownReader.readCaseSummary(missingMatter).catch((error: unknown) => error)
    expect(unknownFailure).toMatchObject({ workbenchError: { code: 'ARTIFACT_UNREADABLE' } })

    const readableMatter = brandString<MatterId>('matter_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const emptyMatter = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    const invalidMatter = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    await minimalCase(context, workspace, readableMatter, { projection: baseProjection() })
    const create = await context.patentCase.beginOperation(operation(emptyMatter))
    await createCaseHostWriter(context.patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId: emptyMatter,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }))
    expect((await service.listCases(signal)).map(item => item.caseId)).toEqual([readableMatter])
    await minimalCase(context, workspace, invalidMatter, { projection: { schemaVersion: 2 } })
    const listFailure = await service.listCases(signal).catch((error: unknown) => error)
    expect(remoteErrorOf(listFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
  })

  it('distinguishes artifact, source, and revision integrity failures', async () => {
    const workspace = await tempRoot('dsh-managed-integrity-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-integrity-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const snapshot = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const missingArtifact = await service.readFigureVersionSnapshot(
      matterId,
      'fig-1',
      `drawing_artifact@${'f'.repeat(64)}`,
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(missingArtifact)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
    const wrongFigure = await service.readFigureVersionSnapshot(matterId, 'fig-2', snapshot.artifactRef, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(wrongFigure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CROSS_CASE_REFERENCE' } },
    })

    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    const pointer = await readCurrentFigurePointerFile(join(legacyRoot, UTILITY_CASE, 'figure-sources/current/fig1.json'))
    if (pointer === undefined) throw new Error('missing fixture pointer')
    const svgRef = pointer.sources.svg.ref
    const svgSha = pointer.sources.svg.sha256
    expect((await probe.verify(matterId, svgRef, svgSha, 'SVG', 'svg')).present).toBe(true)
    const svgMismatch = await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'svg').catch((error: unknown) => error)
    expect(svgMismatch).toMatchObject({ workbenchError: { code: 'SVG_HASH_MISMATCH' } })
    const sourceError = await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'error').catch((error: unknown) => error)
    expect(sourceError).toMatchObject({ workbenchError: { code: 'ARTIFACT_UNREADABLE' } })
    expect(await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'missing')).toEqual({ present: false })
    expect(await probe.verify(matterId, 'unknown-source', '0'.repeat(64), 'SVG', 'missing')).toEqual({ present: false })
    expect(await probe.checkSource(matterId, svgRef)).toContain('<svg')
    expect(await probe.checkSource(matterId, snapshot.artifactRef)).toContain('"caseId"')
    expect(await probe.checkSource(matterId, 'unknown-source')).toBeUndefined()

    const originalText = await readFile(join(legacyRoot, UTILITY_CASE, 'artifacts', `${snapshot.artifactRef}.json`), 'utf8')
    const originalArtifact = JSON.parse(originalText) as { readonly digests: { readonly artifactDigest: string } }
    const pathMatter = brandString<MatterId>('matter_ffffffffffffffffffffffffffffffff')
    const sourceEntries = (projection: ReturnType<typeof baseProjection>) => projection.sources.map(source => ({
      ...source,
      resourceId: RESOURCE_ID,
      revisionId: REVISION_ID,
    }))
    const withSingleArtifact = (
      artifactRef: string,
      artifactDigest: string,
    ) => {
      const projection = baseProjection()
      return {
        ...projection,
        figures: [{ ...projection.figures[0]!, artifactRef, artifactDigest }],
        artifacts: [{ ref: artifactRef, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
        sources: sourceEntries(projection),
      }
    }
    await minimalCase(context, workspace, pathMatter, {
      projection: withSingleArtifact(
        `drawing_artifact@${sha256Hex('{}')}`,
        originalArtifact.digests.artifactDigest,
      ),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const badJson = await service.readFigureSnapshot(pathMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(badJson)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
  })

  it('checks artifact identity and source-map digests independently', async () => {
    const workspace = await tempRoot('dsh-managed-edges-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-edges-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    const pointer = await readCurrentFigurePointerFile(join(legacyRoot, UTILITY_CASE, 'figure-sources/current/fig1.json'))
    if (pointer === undefined) throw new Error('missing fixture pointer')
    const originalRef = pointer.artifactRef
    const originalText = await readFile(join(legacyRoot, UTILITY_CASE, 'artifacts', `${originalRef}.json`), 'utf8')
    const prettyText = JSON.stringify(JSON.parse(originalText), null, 2)
    const prettyRef = `drawing_artifact@${sha256Hex(prettyText)}`
    const projectionWithArtifact = (artifactRef: string, artifactDigest: string, legacyCaseId = 'demo-case') => {
      const projection = baseProjection()
      projection.legacyCaseId = legacyCaseId
      projection.figures[0]!.artifactRef = artifactRef
      projection.figures[0]!.artifactDigest = artifactDigest
      projection.artifacts = [{ ref: artifactRef, resourceId: RESOURCE_ID, revisionId: REVISION_ID }]
      return projection
    }
    const matterId = (last: string) => brandString<MatterId>(`matter_${last.repeat(32)}`)

    const digestMatter = matterId('1')
    await minimalCase(context, workspace, digestMatter, {
      projection: projectionWithArtifact(ARTIFACT_REF, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const digestFailure = await service.readFigureSnapshot(digestMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(digestFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const caseMatter = matterId('2')
    await minimalCase(context, workspace, caseMatter, {
      projection: projectionWithArtifact(originalRef, pointer.artifactDigest, 'different-case'),
      files: [{ text: originalText, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const caseFailure = await service.readFigureSnapshot(caseMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(caseFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CROSS_CASE_REFERENCE' } },
    })

    const prettyMatter = matterId('3')
    await minimalCase(context, workspace, prettyMatter, {
      projection: projectionWithArtifact(prettyRef, pointer.artifactDigest, UTILITY_CASE),
      files: [{ text: prettyText, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const prettyFailure = await service.readFigureSnapshot(prettyMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(prettyFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const sourceMatter = matterId('4')
    const sourceProjection = baseProjection()
    sourceProjection.sources.push({
      ref: 'figure-sources/extra.bad',
      sha256: '0'.repeat(64),
      resourceId: RESOURCE_ID,
      revisionId: REVISION_ID,
    })
    await minimalCase(context, workspace, sourceMatter, {
      projection: sourceProjection,
      files: [{ text: 'actual', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(sourceMatter, 'figure-sources/extra.bad')).toBeUndefined()

    const artifactMismatchMatter = matterId('5')
    await minimalCase(context, workspace, artifactMismatchMatter, {
      projection: projectionWithArtifact(ARTIFACT_REF, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(artifactMismatchMatter, ARTIFACT_REF)).toBeUndefined()

    const artifactParseMatter = matterId('6')
    const emptyRef = `drawing_artifact@${sha256Hex('{}')}`
    await minimalCase(context, workspace, artifactParseMatter, {
      projection: projectionWithArtifact(emptyRef, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(artifactParseMatter, emptyRef)).toBeUndefined()
  })

  it('rejects invalid, unsupported, malformed, and conflicting approval artifact records', async () => {
    const workspace = await tempRoot('dsh-managed-receipt-invalid-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-receipt-invalid-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    const recordPath = (digest: Digest) => join(
      packageRoot, 'records', ARTIFACT_RECORD_KIND, `${digest.slice('sha256:'.length)}.json`,
    )
    const read = () => new ManagedWorkbenchCaseReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    }).readCurrentRevisionContext(matterId, 'fig-1')
    const artifactBody = (
      operationId: OperationId,
      contentDigestValue: Digest,
      ref = `figure_review@${'a'.repeat(64)}`,
    ) => ({
      registration: 'evidence',
      artifactName: 'figure_review',
      ref,
      digest: ref.slice('figure_review@'.length),
      contentDigest: contentDigestValue,
      bytes: 2,
      mediaType: 'application/json',
      operationId,
      createdAt: UTC,
    })

    const invalidRecord = { schemaVersion: 1, kind: ARTIFACT_RECORD_KIND }
    const invalidPath = recordPath(canonicalDigest(invalidRecord))
    await mkdir(dirname(invalidPath), { recursive: true })
    await writeFile(invalidPath, canonicalizeJson(invalidRecord))
    await expect(read()).rejects.toMatchObject({ code: 'ARTIFACT_UNREADABLE' })
    await rm(invalidPath)

    const unsupportedOp = await context.patentCase.beginOperation(operation(matterId))
    const unsupported = await ingested.host.putCaseRecord(unsupportedOp.context, workspace, {
      ...record(ARTIFACT_RECORD_KIND, artifactBody(
        unsupportedOp.context.operationId,
        contentDigest(new TextEncoder().encode('unsupported')),
      )),
      requires: ['future.artifact'],
    }, { capabilities: ['future.artifact'] })
    await expect(read()).rejects.toThrow(/不支持/u)
    await rm(recordPath(unsupported.digest))

    const malformedOp = await context.patentCase.beginOperation(operation(matterId))
    const malformed = await ingested.host.putCaseRecord(
      malformedOp.context,
      workspace,
      record(ARTIFACT_RECORD_KIND, { registration: 'invalid' }),
    )
    await expect(read()).rejects.toThrow(/无效/u)
    await rm(recordPath(malformed.digest))

    const duplicateRef = `figure_review@${'e'.repeat(64)}`
    const firstOp = await context.patentCase.beginOperation(operation(matterId))
    const secondOp = await context.patentCase.beginOperation(operation(matterId))
    await ingested.host.putCaseRecord(firstOp.context, workspace, record(ARTIFACT_RECORD_KIND, artifactBody(
      firstOp.context.operationId,
      contentDigest(new TextEncoder().encode('first')),
      duplicateRef,
    )))
    await ingested.host.putCaseRecord(secondOp.context, workspace, record(ARTIFACT_RECORD_KIND, artifactBody(
      secondOp.context.operationId,
      contentDigest(new TextEncoder().encode('second')),
      duplicateRef,
    )))
    await expect(read()).rejects.toThrow(/多个内容摘要/u)
  })

  it('rejects invalid approval receipt lookups in managed storage', async () => {
    const workspace = await tempRoot('dsh-managed-receipt-lookup-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-receipt-lookup-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    class ApprovalProbeReader extends ManagedWorkbenchCaseReader {
      approvalVerifierForTest() {
        return this.approvalVerifier()
      }
    }
    const makeReader = () => new ApprovalProbeReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const verifier = makeReader().approvalVerifierForTest()
    if (verifier === undefined) throw new Error('expected managed approval verifier')
    const base = {
      caseId: brandString<CaseId>(UTILITY_CASE),
      expected: { scope: 'figure-semantic' as const, semanticDigest: '9'.repeat(64) },
    }
    const request = (caseDir: string, receiptRef: string): ApprovalVerificationRequest => ({
      ...base,
      caseDir,
      receiptRef,
    })

    await expect(verifier.verify(request('legacy-case', `figure_review@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'invalid-ref' })
    await expect(verifier.verify(request(matterId, `drawing_artifact@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'invalid-name' })
    await expect(verifier.verify(request(matterId, `figure_review@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'missing-artifact' })

    const addReceiptRecord = async (text: string, ref: string) => {
      const op = await context.patentCase.beginOperation(operation(matterId))
      const bytes = new TextEncoder().encode(text)
      await ingested.host.putCaseObject(op.context, workspace, bytes)
      await ingested.host.putCaseRecord(op.context, workspace, record(ARTIFACT_RECORD_KIND, {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref,
        digest: ref.slice('figure_review@'.length),
        contentDigest: contentDigest(bytes),
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId: op.context.operationId,
        createdAt: UTC,
      }))
    }
    const mismatchRef = `figure_review@${'4'.repeat(64)}`
    await addReceiptRecord('{}', mismatchRef)
    const invalidJson = 'not-json'
    const invalidJsonRef = `figure_review@${sha256Hex(invalidJson)}`
    await addReceiptRecord(invalidJson, invalidJsonRef)
    const nonObject = '[]'
    const nonObjectRef = `figure_review@${sha256Hex(nonObject)}`
    await addReceiptRecord(nonObject, nonObjectRef)
    const updatedVerifier = makeReader().approvalVerifierForTest()
    if (updatedVerifier === undefined) throw new Error('expected managed approval verifier')

    await expect(updatedVerifier.verify(request(matterId, mismatchRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'digest-mismatch' })
    await expect(updatedVerifier.verify(request(matterId, invalidJsonRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'index-unreadable' })
    await expect(updatedVerifier.verify(request(matterId, nonObjectRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'index-unreadable' })
  })

  it('rejects multiple operation-owned drawing artifacts for one operation', async () => {
    const workspace = await tempRoot('dsh-managed-multiple-artifacts-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-multiple-artifacts-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_abababababababababababababababab')
    const host = createCaseHostWriter(context.patentCase)
    const init = await context.patentCase.beginOperation(operation(matterId))
    await host.initializeCasePackage(init.context, workspace, record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: init.context.operationId,
    }))
    const operationId = brandString<OperationId>('operation_abababababababababababababababab')
    const start = await context.patentCase.beginOperation({ ...operation(matterId), operationId })
    for (const text of ['{"first":true}', '{"second":true}']) {
      const bytes = new TextEncoder().encode(text)
      const object = await host.putCaseObject(start.context, workspace, bytes)
      await host.putCaseRecord(start.context, workspace, record(ARTIFACT_RECORD_KIND, {
        registration: 'evidence',
        artifactName: 'drawing_artifact',
        ref: `drawing_artifact@${sha256Hex(text)}`,
        digest: sha256Hex(text),
        contentDigest: object.digest,
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId,
        createdAt: UTC,
      }))
    }
    const projection = await context.patentCase.readCaseProjection(workspace, matterId)
    expect(() => findOperationArtifact(projection, operationId, 'drawing_artifact'))
      .toThrow(/存在多个 drawing_artifact/u)
  })

})
