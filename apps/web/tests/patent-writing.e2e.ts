// Web e2e: the read-only managed patent-writing conversation view over the
// real Host case service, Remote transport, and browser. A managed fixture case
// carries one committed project, one text document, and one PDF material.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ActorId,
  DeviceId,
  Digest,
  MatterId,
  OperationId,
  ProjectId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import PatentWritingService from '@deepseek-ai/dsh-patent-writing'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = await createChatScrollFixture({
  markerPrefix: 'PATENT_WRITING',
  title: 'PATENT_WRITING short session',
  turns: 1,
})
const SEED_ID = 'patent-writing-web-e2e'
const UTC = '2026-12-22T08:00:00.000Z'
const encoder = new TextEncoder()

function buildPdf(): Uint8Array {
  const stream = 'BT /F1 18 Tf 24 100 Td (Writing workbench material) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 180] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return encoder.encode(body)
}

async function openSeededSession(page: Page): Promise<void> {
  const searchButton = page.getByRole('button', { name: 'Search sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill('PATENT_WRITING')
  const results = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  const deadline = Date.now() + 60_000
  while (await results.count() !== 1) {
    if (Date.now() > deadline) throw new Error('seeded writing session never appeared in search results')
    await page.waitForTimeout(200)
  }
  await results.click()
}

interface ManagedWritingCase {
  readonly matterId: MatterId
  readonly projectId: ProjectId
}

async function prepareManagedWritingCase(ctx: Context, workspace: string): Promise<ManagedWritingCase> {
  const patentCase = ctx.patentCase
  const writer = createCaseHostWriter(patentCase)
  const matterId = patentCase.createId('matter')
  let sequence = 0
  let lastCommit: Digest | undefined
  let pendingRefs: Digest[] = []

  function record(context: { readonly principal: { readonly actorId: string; readonly deviceId: string } }, kind: string, body: unknown) {
    return {
      schemaVersion: 1 as const,
      kind,
      createdAt: UTC,
      producer: {
        kind: 'service' as const,
        id: 'patent-writing-web-e2e',
        version: '0.3.0',
        actorName: '测试用户',
        actorId: context.principal.actorId as ActorId,
        deviceId: context.principal.deviceId as DeviceId,
      },
      body,
    }
  }

  async function begin(projectId: ProjectId | null, action: string) {
    sequence += 1
    return patentCase.beginOperation({
      operationId: patentCase.createId('operation'),
      requestDigest: canonicalDigest({ kind: 'patent-writing-web-e2e', matterId, sequence }),
      matterId,
      projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action,
    })
  }

  async function commit(
    context: { readonly operationId: OperationId; readonly principal: { readonly actorId: string; readonly deviceId: string } },
    revisions: readonly { readonly resourceId: string; readonly revisionId: string }[],
    recordRefs: readonly Digest[] = [],
  ): Promise<void> {
    const published = await writer.publishCaseCommit(context, workspace, record(context, 'case.commit', {
      operationId: context.operationId,
      parentCommitIds: lastCommit === undefined ? [] : [lastCommit],
      revisions,
      recordRefs: [...pendingRefs, ...recordRefs],
      restrictionGeneration: 0,
    }))
    pendingRefs = []
    lastCommit = published.digest
  }

  const bootstrap = await begin(null, 'case.seed')
  await writer.initializeCasePackage(bootstrap.context, workspace, record(bootstrap.context, 'case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: bootstrap.context.operationId,
  }))

  const projectId = patentCase.createId('project')
  const projectBegin = await begin(projectId, 'case.seed')
  const projectRecord = await writer.putCaseRecord(projectBegin.context, workspace, record(projectBegin.context, 'patent.adoption.project', {
    projectId,
    kind: 'application-drafting',
    title: '撰写项目',
    operationId: projectBegin.context.operationId,
  }))
  pendingRefs.push(projectRecord.digest)

  const documentBegin = await begin(projectId, 'case.seed')
  const resourceId = patentCase.createId('resource')
  const revisionId = patentCase.createId('revision')
  await writer.putCaseRecord(documentBegin.context, workspace, record(documentBegin.context, 'case.resource', {
    resourceId,
    scope: 'project',
    projectId,
    domainType: 'patent.writing.document',
    operationId: documentBegin.context.operationId,
  }))
  const metadata = await writer.putCaseRecord(documentBegin.context, workspace, record(documentBegin.context, 'patent.writing.document', {
    resourceId,
    projectId,
    relativePath: '04-撰写/说明书.md',
    documentType: 'spec',
    operationId: documentBegin.context.operationId,
  }))
  const documentBytes = encoder.encode('本发明公开了一种撰写工作台测试用说明书。')
  const documentObject = await writer.putCaseObject(documentBegin.context, workspace, documentBytes)
  await writer.putCaseRecord(documentBegin.context, workspace, record(documentBegin.context, 'case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: documentObject.digest,
    mediaType: 'text/markdown',
    byteLength: documentBytes.byteLength,
    domainRecordIds: [metadata.digest],
  }))
  await commit(documentBegin.context, [{ resourceId, revisionId }])

  const materialBegin = await begin(null, 'case.seed')
  const materialResourceId = patentCase.createId('resource')
  const materialRevisionId = patentCase.createId('revision')
  await writer.putCaseRecord(materialBegin.context, workspace, record(materialBegin.context, 'case.resource', {
    resourceId: materialResourceId,
    scope: 'shared',
    domainType: 'patent.adoption.file',
    operationId: materialBegin.context.operationId,
  }))
  const pdfBytes = buildPdf()
  const materialObject = await writer.putCaseObject(materialBegin.context, workspace, pdfBytes)
  const materialMetadata = await writer.putCaseRecord(materialBegin.context, workspace, record(materialBegin.context, 'patent.adoption.file', {
    resourceId: materialResourceId,
    revisionId: materialRevisionId,
    relativePath: '01-检索/附图材料.pdf',
    contentRole: 'received-original',
    digest: materialObject.digest.slice('sha256:'.length),
    byteLength: pdfBytes.byteLength,
    mediaType: 'application/pdf',
    operationId: materialBegin.context.operationId,
  }))
  await writer.putCaseRecord(materialBegin.context, workspace, record(materialBegin.context, 'case.revision', {
    revisionId: materialRevisionId,
    resourceId: materialResourceId,
    parentRevisionIds: [],
    snapshotDigest: materialObject.digest,
    mediaType: 'application/pdf',
    byteLength: pdfBytes.byteLength,
    domainRecordIds: [materialMetadata.digest],
  }))
  await commit(
    materialBegin.context,
    [{ resourceId: materialResourceId, revisionId: materialRevisionId }],
    [materialMetadata.digest],
  )
  return { matterId, projectId }
}

describe.skipIf(process.env.DSH_SNAPSHOT === 'record')('web e2e: patent writing workbench read-only flow', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let tempRoot: string
  let managed: ManagedWritingCase

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'dsh-writing-web-e2e-'))
    const workspace = join(tempRoot, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const overlayPath = join(tempRoot, 'writing.overlay.yml')
    writeFileSync(overlayPath, [
      '- id: patent-case',
      '  config:',
      '    workspaces:',
      `      - ${JSON.stringify(workspace)}`,
      '- id: ui-patent-writing',
      '  disabled: false',
      '',
    ].join('\n'), 'utf8')
    scaffold = await launchWebScaffold({ extraOverlayPath: overlayPath })
    if (scaffold.ctx.get('patentWriting') === undefined) {
      await scaffold.ctx.plugin(PatentWritingService, { workspaceRoot: workspace }).await()
    }
    managed = await prepareManagedWritingCase(scaffold.ctx, workspace)
    await seedSession(scaffold, FIXTURE.log, SEED_ID)
    browser = await chromium.launch()
  }, 240_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (tempRoot !== undefined) rmSync(tempRoot, { recursive: true, force: true })
  })

  it('reads the committed case, document, and PDF material in the assembled page', async () => {
    const page = await newEnglishPage(browser, 900)
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-writing'))
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await openSeededSession(page)
      await page.getByText(FIXTURE.markers.assistant(1), { exact: false }).last().waitFor({ timeout: 30_000 })
      await page.getByRole('tab', { name: 'Writing workbench', exact: true }).click()
      await page.locator('[data-testid="writing-view"]').waitFor({ timeout: 15_000 })
      await page.getByText('本发明公开了一种撰写工作台测试用说明书。').waitFor({ timeout: 20_000 })
      await expect(page.getByRole('button', { name: String(managed.matterId) }).getAttribute('aria-pressed'))
        .resolves.toBe('true')
      await expect(page.getByRole('button', { name: /撰写项目.*project_/ }).getAttribute('aria-pressed'))
        .resolves.toBe('true')
      await expect(page.getByRole('button', { name: /Specification.*04-撰写\/说明书\.md/ }).getAttribute('aria-pressed'))
        .resolves.toBe('true')

      await page.getByLabel('Filter material names or paths').fill('No such material')
      await page.getByText('No matching materials.', { exact: true }).waitFor({ timeout: 10_000 })
      await expect(page.getByRole('button', { name: /附图材料\.pdf/ }).count()).resolves.toBe(0)
      await page.getByLabel('Filter material names or paths').fill('')
      await page.getByRole('button', { name: /附图材料\.pdf/ }).click()
      const frame = page.getByTitle('PDF preview')
      await frame.waitFor({ timeout: 20_000 })
      await expect(frame.getAttribute('src')).resolves.toMatch(/^data:application\/pdf;base64,/)
      await page.getByText('application/pdf').waitFor({ timeout: 10_000 })
      await page.getByLabel('Material').getByText('01-检索/附图材料.pdf').waitFor({ timeout: 10_000 })

      // Repeated clicks keep the current navigation and document selection.
      await page.getByRole('button', { name: /撰写项目.*project_/ }).click()
      await page.getByText('本发明公开了一种撰写工作台测试用说明书。').waitFor({ timeout: 10_000 })
      const documentButton = page.getByRole('button', { name: /Specification.*04-撰写\/说明书\.md/ })
      await documentButton.click()
      await expect(documentButton.getAttribute('aria-pressed')).resolves.toBe('true')
      await page.getByText('本发明公开了一种撰写工作台测试用说明书。').waitFor({ timeout: 10_000 })

      const navigationDivider = page.getByRole('separator', { name: 'Resize navigation pane' })
      await expect(navigationDivider.getAttribute('aria-valuenow')).resolves.toBe('240')
      let dividerBox = await navigationDivider.boundingBox()
      if (dividerBox === null) throw new Error('navigation divider is not laid out')
      await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(dividerBox.x + dividerBox.width / 2 + 40, dividerBox.y + dividerBox.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => navigationDivider.getAttribute('aria-valuenow')).toBe('280')
      dividerBox = await navigationDivider.boundingBox()
      if (dividerBox === null) throw new Error('navigation divider is not laid out after drag')
      await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(dividerBox.x + dividerBox.width / 2 - 40, dividerBox.y + dividerBox.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => navigationDivider.getAttribute('aria-valuenow')).toBe('240')
      await navigationDivider.focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => navigationDivider.getAttribute('aria-valuenow')).toBe('256')
      await page.keyboard.press('ArrowLeft')
      await expect.poll(() => navigationDivider.getAttribute('aria-valuenow')).toBe('240')

      const desktopOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(desktopOverflow).toBeLessThanOrEqual(1)

      let lightPanelBackground: string | undefined
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme'))
          .toBe(colorScheme === 'dark' ? '' : null)
        const background = await page.getByLabel('Document').evaluate(element =>
          getComputedStyle(element).backgroundColor)
        if (colorScheme === 'light') lightPanelBackground = background
        else expect(background).not.toBe(lightPanelBackground)
      }

      // Narrow viewport shows one panel at a time and switches by tabs.
      await page.setViewportSize({ width: 375, height: 667 })
      await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 10_000 })
      await expect.poll(async () => {
        const box = await page.locator('[data-testid="writing-view"]').boundingBox()
        return box !== null && box.x >= 0 && box.x + box.width <= 376
      }).toBe(true)
      await page.getByRole('tab', { name: 'Document', exact: true }).click()
      await page.getByText('本发明公开了一种撰写工作台测试用说明书。').waitFor({ timeout: 10_000 })
      await page.getByRole('tab', { name: 'Material', exact: true }).click()
      await frame.waitFor({ timeout: 10_000 })
      await page.getByRole('tab', { name: 'Navigation', exact: true }).click()
      await page.getByRole('button', { name: /附图材料\.pdf/ }).waitFor({ timeout: 10_000 })
      await page.emulateMedia({ colorScheme: 'light' })
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull()
      const narrowOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(narrowOverflow).toBeLessThanOrEqual(1)

      await page.setViewportSize({ width: 900, height: 700 })
      await page.getByRole('button', { name: 'Edit document', exact: true }).click()
      const editor = page.getByLabel('Document editor')
      await editor.waitFor({ timeout: 10_000 })
      await editor.fill('Updated managed writing text.')
      await page.getByRole('button', { name: 'Stage save candidate', exact: true }).click()
      await page.getByText('Pending candidate').waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: 'Adopt and commit', exact: true }).click()
      await page.getByRole('button', { name: 'Confirm adoption', exact: true }).click()
      await page.getByText(/Committed 04-撰写\/说明书\.md/).waitFor({ timeout: 20_000 })
      await page.getByText('Updated managed writing text.').first().waitFor({ timeout: 20_000 })
      await page.getByRole('heading', { name: 'Version comparison', exact: true }).waitFor({ timeout: 20_000 })
      await page.getByText('The two revisions have different document text.', { exact: true }).waitFor({ timeout: 20_000 })

      await page.getByLabel('Snapshot name').fill('E2E snapshot')
      await page.getByRole('button', { name: 'Create snapshot', exact: true }).click()
      await page.getByText('Snapshot E2E snapshot created').waitFor({ timeout: 20_000 })
      await page.getByText('E2E snapshot', { exact: true }).waitFor({ timeout: 20_000 })

      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('')
      const compareHeading = page.getByRole('heading', { name: 'Version comparison', exact: true })
      await compareHeading.waitFor({ timeout: 10_000 })
      await page.setViewportSize({ width: 375, height: 667 })
      await page.getByRole('tab', { name: 'Document', exact: true }).click()
      await compareHeading.waitFor({ timeout: 10_000 })
      const narrowCompareOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(narrowCompareOverflow).toBeLessThanOrEqual(1)

      await page.setViewportSize({ width: 768, height: 700 })
      const boundaryNavigation = page.getByRole('separator', { name: 'Resize navigation pane' })
      await boundaryNavigation.waitFor({ timeout: 10_000 })
      await boundaryNavigation.focus()
      for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight')
      const boundaryMaterial = page.getByRole('separator', { name: 'Resize material pane' })
      await boundaryMaterial.focus()
      for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowLeft')
      const boundaryDocumentBox = await page.getByLabel('Document').boundingBox()
      if (boundaryDocumentBox === null) throw new Error('document pane is not laid out at 768px')
      expect(boundaryDocumentBox.width).toBeGreaterThanOrEqual(239)
      const boundaryOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(boundaryOverflow).toBeLessThanOrEqual(1)
      await page.emulateMedia({ colorScheme: 'light' })
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)
})
