// Web e2e: restricted patent figure editing in a real browser over immutable
// fixture cases. Verifies issue location, moving a numeral, recomputed checks,
// a new artifact digest, side-by-side old-version readback, explicit semantic
// re-approval, and narrow-screen access without page overflow.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  prepareWorkbenchCaseRoot,
} from '../../../packages/patent/patent-tools/tests/workbench-fixture-cases.ts'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = await createChatScrollFixture({
  markerPrefix: 'PATENT_WORKBENCH_EDIT',
  title: 'PATENT_WORKBENCH_EDIT short session',
  turns: 1,
})
const SEED_ID = 'patent-workbench-edits-web-e2e'

async function openSeededSession(page: Page): Promise<void> {
  const searchButton = page.getByRole('button', { name: 'Search sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill('PATENT_WORKBENCH_EDIT')
  const results = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  const deadline = Date.now() + 60_000
  while (await results.count() !== 1) {
    if (Date.now() > deadline) throw new Error('seeded edit workbench session never appeared in search results')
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

describe.skipIf(process.env.DSH_SNAPSHOT === 'record')('web e2e: patent figure workbench restricted edit flow', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let tempRoot: string
  let caseRoot: string

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-edits-e2e-'))
    caseRoot = join(tempRoot, 'cases')
    await prepareWorkbenchCaseRoot(caseRoot)
    const overlayPath = join(tempRoot, 'workbench-edits.overlay.yml')
    writeFileSync(overlayPath, [
      '- id: patent-workbench',
      '  config:',
      `    caseRoot: ${JSON.stringify(caseRoot)}`,
      '    restrictedEdit: true',
      `    approvalIssuer: ${JSON.stringify(FIXTURE_APPROVAL_ISSUER)}`,
      `    approvalKey: ${JSON.stringify(FIXTURE_APPROVAL_KEY)}`,
      '- id: ui-patent-workbench',
      '  disabled: false',
      '',
    ].join('\n'), 'utf8')
    scaffold = await launchWebScaffold({ extraOverlayPath: overlayPath })
    await seedSession(scaffold, FIXTURE.log, SEED_ID)
    browser = await chromium.launch()
    page = await newEnglishPage(browser, 900)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await openSeededSession(page)
    await page.getByText(FIXTURE.markers.assistant(1), { exact: false }).last().waitFor({ timeout: 30_000 })
    await page.getByRole('tab', { name: 'Figure workbench', exact: true }).click()
    await page.locator('[data-testid="workbench-root"]').waitFor({ timeout: 15_000 })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (tempRoot !== undefined) rmSync(tempRoot, { recursive: true, force: true })
  })

  it('locates an issue, moves a numeral, shows recomputed checks and old version, then re-approves', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-edits-main'))
    await page.locator('[data-testid="case-utility-model-shell-spring"]').click()
    await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 15_000 })
    await expect(page.locator('[data-testid="capabilities"] [data-capability="restricted-edit"]')
      .getAttribute('data-available')).resolves.toBe('true')
    await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state')).resolves.toBe('approved')
    await expect(page.locator('[data-testid="check-annotationCheck"]').getAttribute('data-status')).resolves.toBe('passed')
    await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status')).resolves.toBe('passed')
    const originalDigest = await page.locator('[data-testid="artifact-digest"]').textContent()
    if (originalDigest === null) throw new Error('missing initial artifact digest')

    // Locate the text-clearance issue to its part and specification, then move that numeral.
    await page.locator('[data-testid="issue-list"] button').filter({ hasText: '壳体' }).first().click()
    await page.locator('[data-testid="highlighted-part"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="edit-annotation"]').inputValue()).resolves.toBe('ann:fig-1:label:0')
    await page.locator('[data-testid="edit-x"]').fill('20')
    await page.locator('[data-testid="edit-y"]').fill('62')
    await page.locator('[data-testid="edit-move-position"]').click()

    await page.locator('[data-testid="edit-feedback"][data-status="awaiting-approval"]').waitFor({ timeout: 20_000 })
    const shadowDigest = await waitForDigestChange(page, originalDigest)
    expect(shadowDigest).not.toBe(originalDigest)
    await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state')).resolves.toBe('pending')
    await expect(page.locator('[data-testid="check-annotationCheck"]').getAttribute('data-status')).resolves.toBe('failed')
    await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status')).resolves.toBe('not_assessed')
    await page.locator('[data-testid="approval-pending"]').waitFor({ timeout: 10_000 })
    const compare = page.locator('[data-testid="compare-frame"]')
    await compare.waitFor({ timeout: 15_000 })
    await expect(compare.textContent()).resolves.toContain(originalDigest)
    await expect(page.locator('[data-testid="figure-frame"]').count()).resolves.toBe(1)

    // Re-approve the shadow revision and observe the approved digest and evidence check.
    await page.locator('[data-testid="approve-revision"]').click()
    await page.locator('[data-testid="edit-feedback"][data-status="applied"]').waitFor({ timeout: 20_000 })
    const approvedDigest = await waitForDigestChange(page, shadowDigest)
    expect(approvedDigest).not.toBe(shadowDigest)
    await expect(page.locator('[data-testid="approval-badge"]').getAttribute('data-state')).resolves.toBe('approved')
    await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status')).resolves.toBe('passed')
    await page.locator('[data-testid="approval-current"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="compare-frame"]').textContent()).resolves.toContain(originalDigest)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps edit controls reachable and focused on a narrow screen without horizontal overflow', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-edits-narrow'))
    await page.setViewportSize({ width: 375, height: 667 })
    await page.locator('[data-testid="mobile-panel-issues"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-testid="mobile-panel-issues"]').click()
    await page.locator('[data-testid="edit-panel"]').waitFor({ timeout: 10_000 })
    const xInput = page.locator('[data-testid="edit-x"]')
    await xInput.focus()
    await expect(page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).resolves.toBe('edit-x')
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
