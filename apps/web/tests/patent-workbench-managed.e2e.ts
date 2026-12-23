// Web e2e: select, read, edit, and approve real managed projects over the
// assembled Host, Remote transport, and browser. Two projects in one matter
// carry the same figure id with different artifact digests; no scenario method
// is stubbed and no workbench-case.json exists.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { PatentWorkbenchService } from '@deepseek-ai/dsh-patent-workbench'
import type { ProjectRef } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
} from '../../../packages/patent/patent-tools/tests/workbench-fixture-cases.ts'
import {
  initializeManagedWorkbenchMatter,
  prepareManagedProjectHandoff,
} from '../../../packages/patent/patent-tools/tests/managed-workbench-fixture.ts'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = await createChatScrollFixture({
  markerPrefix: 'PATENT_WORKBENCH_MANAGED',
  title: 'PATENT_WORKBENCH_MANAGED short session',
  turns: 1,
})
const SEED_ID = 'patent-workbench-managed-web-e2e'

async function openSeededSession(page: Page): Promise<void> {
  const searchButton = page.getByRole('button', { name: 'Search sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill('PATENT_WORKBENCH_MANAGED')
  const results = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  const deadline = Date.now() + 60_000
  while (await results.count() !== 1) {
    if (Date.now() > deadline) throw new Error('seeded managed workbench session never appeared in search results')
    await page.waitForTimeout(200)
  }
  await results.click()
}

async function waitForDigestChange(page: Page, previous: string): Promise<string> {
  await page.waitForFunction((oldDigest) => {
    const node = document.querySelector('[data-testid="artifact-digest"]')
    const text = node?.textContent ?? ''
    return text !== '' && text !== oldDigest
  }, previous, { timeout: 20_000 })
  const next = await page.locator('[data-testid="artifact-digest"]').textContent()
  if (next === null) throw new Error('artifact digest disappeared')
  return next
}

describe.skipIf(process.env.DSH_SNAPSHOT === 'record')('web e2e: patent figure workbench managed projects', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let tempRoot: string
  let managedWorkspace: string
  let refA: ProjectRef
  let refB: ProjectRef
  let digestA: string
  let digestB: string

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-managed-e2e-'))
    managedWorkspace = join(tempRoot, 'workspace')
    mkdirSync(managedWorkspace, { recursive: true })
    const overlayPath = join(tempRoot, 'managed.overlay.yml')
    writeFileSync(overlayPath, [
      '- id: patent-case',
      '  config:',
      '    workspaces:',
      `      - ${JSON.stringify(managedWorkspace)}`,
      '- id: patent-workbench',
      '  config:',
      '    mode: managed',
      `    workspaceRoot: ${JSON.stringify(managedWorkspace)}`,
      '    restrictedEdit: true',
      `    approvalIssuer: ${JSON.stringify(FIXTURE_APPROVAL_ISSUER)}`,
      `    approvalKey: ${JSON.stringify(FIXTURE_APPROVAL_KEY)}`,
      '- id: ui-patent-workbench',
      '  disabled: false',
      '',
    ].join('\n'), 'utf8')
    scaffold = await launchWebScaffold({ extraOverlayPath: overlayPath })
    const matterId = await initializeManagedWorkbenchMatter(scaffold.ctx, managedWorkspace)
    const projectA = await prepareManagedProjectHandoff({
      context: scaffold.ctx,
      workspace: managedWorkspace,
      matterId,
      title: 'Project A',
      label: 'project-a',
      variant: 'original',
    })
    const projectB = await prepareManagedProjectHandoff({
      context: scaffold.ctx,
      workspace: managedWorkspace,
      matterId,
      title: 'Project B',
      label: 'project-b',
      variant: 'modified',
    })
    refA = { matterId, projectId: projectA.projectId }
    refB = { matterId, projectId: projectB.projectId }
    const service = scaffold.ctx.get('patentWorkbench') as PatentWorkbenchService
    const signal = new AbortController().signal
    digestA = (await service.readProjectFigureSnapshot(refA, 'fig-1', signal)).artifactDigest
    digestB = (await service.readProjectFigureSnapshot(refB, 'fig-1', signal)).artifactDigest
    expect(digestA).not.toBe(digestB)
    await seedSession(scaffold, FIXTURE.log, SEED_ID)
    browser = await chromium.launch()
  }, 240_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (tempRoot !== undefined) rmSync(tempRoot, { recursive: true, force: true })
  })

  async function openWorkbench(): Promise<{ page: Page; tripwire: ReturnType<typeof watchConsole> }> {
    const page = await newEnglishPage(browser, 900)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await openSeededSession(page)
    await page.getByText(FIXTURE.markers.assistant(1), { exact: false }).last().waitFor({ timeout: 30_000 })
    await page.getByRole('tab', { name: 'Figure workbench', exact: true }).click()
    await page.locator('[data-testid="workbench-root"]').waitFor({ timeout: 15_000 })
    return { page, tripwire }
  }

  it('selects real managed projects, edits and approves one, and keeps the other isolated', async () => {
    const { page, tripwire } = await openWorkbench()
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-managed-main'))
    try {
      const buttonA = page.locator(`[data-testid="project-${String(refA.matterId)}-${String(refA.projectId)}"]`)
      const buttonB = page.locator(`[data-testid="project-${String(refB.matterId)}-${String(refB.projectId)}"]`)
      await buttonA.waitFor({ timeout: 20_000 })
      await expect(buttonA.textContent()).resolves.toContain('Project A')
      await expect(buttonB.textContent()).resolves.toContain('Project B')
      await expect(buttonA.getAttribute('aria-pressed')).resolves.toBe('false')
      await expect.poll(() => page.getByText('Select a project to open its figures.').isVisible()).toBe(true)

      await buttonA.click()
      await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 20_000 })
      await expect(buttonA.getAttribute('aria-pressed')).resolves.toBe('true')
      await expect(page.locator('[data-testid="artifact-digest"]').textContent())
        .resolves.toBe(digestA.slice(0, 12))
      await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state'))
        .resolves.toBe('approved')
      await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status'))
        .resolves.toBe('passed')

      await page.locator('[data-testid="issue-list"] button').filter({ hasText: '壳体' }).first().click()
      await page.locator('[data-testid="highlighted-part"]').waitFor({ timeout: 10_000 })
      await expect(page.locator('[data-testid="edit-annotation"]').inputValue()).resolves.toBe('ann:fig-1:label:0')
      await page.locator('[data-testid="edit-x"]').fill('20')
      await page.locator('[data-testid="edit-y"]').fill('62')
      await page.locator('[data-testid="edit-move-position"]').click()
      await page.locator('[data-testid="edit-feedback"][data-status="awaiting-approval"]').waitFor({ timeout: 20_000 })
      const shadowDigest = await waitForDigestChange(page, digestA.slice(0, 12))
      expect(shadowDigest).not.toBe(digestA.slice(0, 12))
      await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state'))
        .resolves.toBe('pending')
      await page.locator('[data-testid="approve-revision"]').click()
      await page.locator('[data-testid="edit-feedback"][data-status="applied"]').waitFor({ timeout: 20_000 })
      const approvedDigest = await waitForDigestChange(page, shadowDigest)
      await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state'))
        .resolves.toBe('approved')
      await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status'))
        .resolves.toBe('passed')

      const service = scaffold.ctx.get('patentWorkbench') as PatentWorkbenchService
      const signal = new AbortController().signal
      const storedA = await service.readProjectFigureSnapshot(refA, 'fig-1', signal)
      expect(storedA.artifactDigest.slice(0, 12)).toBe(approvedDigest)
      const versionsA = await service.listProjectFigureVersions(refA, 'fig-1', signal)
      expect(versionsA.length).toBeGreaterThanOrEqual(2)

      await buttonB.click()
      await page.waitForFunction((expected) => {
        const node = document.querySelector('[data-testid="artifact-digest"]')
        return node?.textContent === expected
      }, digestB.slice(0, 12), { timeout: 20_000 })
      await expect(buttonB.getAttribute('aria-pressed')).resolves.toBe('true')
      await expect(buttonA.getAttribute('aria-pressed')).resolves.toBe('false')
      await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state'))
        .resolves.toBe('approved')
      await expect.poll(() => page.locator('[data-testid="version-select"] option').count()).toBe(1)
      const storedB = await service.readProjectFigureSnapshot(refB, 'fig-1', signal)
      expect(storedB.artifactDigest).toBe(digestB)
      expect((await service.listProjectFigureVersions(refB, 'fig-1', signal)).map(version => version.artifactRef))
        .toEqual([storedB.artifactRef])

      await page.setViewportSize({ width: 375, height: 667 })
      await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 10_000 })
      await page.locator('[data-testid="mobile-panel-cases"]').click()
      await page.locator('[data-testid="panel-cases"]').waitFor({ timeout: 10_000 })
      await expect(page.locator(`[data-testid="project-${String(refB.matterId)}-${String(refB.projectId)}"]`)
        .getAttribute('aria-pressed')).resolves.toBe('true')
      const narrowOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(narrowOverflow).toBeLessThanOrEqual(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)
})
