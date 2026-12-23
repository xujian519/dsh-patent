// Web e2e: open the read-only patent figure workbench in a real browser over
// real immutable fixture cases. Verifies case/figure selection, PDIR tree,
// checks and capabilities, issue-to-figure/specification location, no case
// writes, narrow-panel switching, and 200% zoom without page overflow.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { prepareWorkbenchCaseRoot } from '../../../packages/patent/patent-tools/tests/workbench-fixture-cases.ts'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = await createChatScrollFixture({
  markerPrefix: 'PATENT_WORKBENCH',
  title: 'PATENT_WORKBENCH short session',
  turns: 1,
})
const SEED_ID = 'patent-workbench-web-e2e'

function treeDigest(root: string): string {
  const hash = createHash('sha256')
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = statSync(path)
      if (stat.isDirectory()) {
        walk(path)
      } else {
        hash.update(path.slice(root.length))
        hash.update(readFileSync(path))
        hash.update(String(stat.size))
      }
    }
  }
  walk(root)
  return hash.digest('hex')
}

async function openSeededSession(page: Page): Promise<void> {
  const searchButton = page.getByRole('button', { name: 'Search sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill('PATENT_WORKBENCH')
  const results = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  const deadline = Date.now() + 60_000
  while (await results.count() !== 1) {
    if (Date.now() > deadline) throw new Error('seeded workbench session never appeared in search results')
    await page.waitForTimeout(200)
  }
  await results.click()
}

describe.skipIf(process.env.DSH_SNAPSHOT === 'record')('web e2e: patent figure workbench read-only flow', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let tempRoot: string
  let caseRoot: string
  let beforeDigest: string

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-web-e2e-'))
    caseRoot = join(tempRoot, 'cases')
    await prepareWorkbenchCaseRoot(caseRoot)
    beforeDigest = treeDigest(caseRoot)
    const overlayPath = join(tempRoot, 'workbench.overlay.yml')
    writeFileSync(overlayPath, [
      '- id: patent-workbench',
      '  config:',
      `    caseRoot: ${JSON.stringify(caseRoot)}`,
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

  it('opens all three baseline cases and locates an issue to part and specification', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-main'))
    await page.locator('[data-testid="case-invention-figureless"]').waitFor({ timeout: 15_000 })
    for (const caseId of [
      'invention-figureless',
      'invention-method-flowchart',
      'utility-model-shell-spring',
    ]) {
      await expect(page.locator(`[data-testid="case-${caseId}"]`).count()).resolves.toBe(1)
    }
    // Figureless case: figures empty state, no crash.
    await page.locator('[data-testid="case-invention-figureless"]').click()
    await page.getByText('This case has no drawings.').waitFor({ timeout: 10_000 })

    // Utility model case: figures, PDIR tree, checks, capabilities, issue location.
    await page.locator('[data-testid="case-utility-model-shell-spring"]').click()
    await page.locator('[data-testid="figure-1"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="figure-2"]').count()).resolves.toBe(1)
    await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 15_000 })
    await expect(page.locator('[data-testid="pdir-parts"]').textContent()).resolves.toContain('壳体')
    await expect(page.locator('[data-testid="pdir-relations"]').textContent()).resolves.toContain('supports')
    await expect(page.locator('[data-testid="check-renderCheck"]').getAttribute('data-status')).resolves.toBe('failed')
    await expect(page.locator('[data-testid="check-evidenceCheck"]').getAttribute('data-status')).resolves.toBe('not_assessed')
    await expect(page.locator('[data-testid="capabilities"] [data-capability="b3-reduced-copy-review"]')
      .getAttribute('data-available')).resolves.toBe('false')
    await expect(page.locator('[data-testid="capabilities"] [data-capability="b4-finished-document-review"]')
      .getAttribute('data-available')).resolves.toBe('false')
    await expect(page.locator('[data-testid="capabilities"] [data-capability="d4-coverage-matrix"]')
      .getAttribute('data-available')).resolves.toBe('false')

    await page.locator('[data-testid="issue-list"] button').filter({ hasText: '壳体' }).first().click()
    await page.locator('[data-testid="highlighted-part"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="highlighted-part"]').getAttribute('data-component-id'))
      .resolves.toContain('section_part_fig-1_0')
    await expect(page.locator('[data-testid="spec-reference"]').textContent()).resolves.toBe('[具体实施方式#1]')
    await expect(page.locator('[data-testid="spec-text"]').textContent()).resolves.toContain('壳体1支撑所述弹簧2')
    // Reverse direction: tree part opens its related issue and keeps the highlight.
    await page.locator('[data-testid="pdir-component-section_part_fig-1_0"]').click()
    await expect(page.locator('[data-testid="pdir-component-section_part_fig-1_0"]').getAttribute('aria-pressed'))
      .resolves.toBe('true')
    await page.locator('[data-testid="highlighted-part"]').waitFor({ timeout: 10_000 })

    // Flowchart case: a missing-mark issue locates to its part, region, and spec paragraph.
    await page.locator('[data-testid="case-invention-method-flowchart"]').click()
    await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: /标号 1（开始）/ }).click()
    await page.locator('[data-testid="highlighted-part"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="highlighted-part"]').getAttribute('data-component-id')).resolves.toBe('start')
    await expect(page.locator('[data-testid="spec-reference"]').textContent()).resolves.toBe('[具体实施方式#1]')

    // The whole read-only session did not modify any case file.
    expect(treeDigest(caseRoot)).toBe(beforeDigest)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('keeps narrow screens on one panel and 200% zoom free of page horizontal scroll', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-responsive'))
    // Desktop 200% zoom stays inside the figure canvas and page bounds.
    await page.locator('[data-testid="case-utility-model-shell-spring"]').click()
    await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 15_000 })
    for (let step = 0; step < 4; step += 1) await page.locator('[data-testid="zoom-in"]').click()
    await expect(page.locator('[data-testid="zoom-value"]').textContent()).resolves.toBe('200%')
    const desktopOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(desktopOverflow).toBeLessThanOrEqual(1)

    // Narrow viewport: one panel visible at a time, switchable by keyboard/click.
    await page.setViewportSize({ width: 375, height: 667 })
    await page.locator('[data-testid="mobile-panel-cases"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-testid="mobile-panel-cases"]').click()
    await page.locator('[data-testid="panel-cases"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="panel-figure"]').count()).resolves.toBe(0)
    await page.locator('[data-testid="case-utility-model-shell-spring"]').click()
    await page.locator('[data-testid="mobile-panel-issues"]').click()
    await page.locator('[data-testid="panel-issues"]').waitFor({ timeout: 10_000 })
    await expect(page.locator('[data-testid="panel-figure"]').count()).resolves.toBe(0)
    await expect(page.locator('[data-testid="panel-issues"]').textContent()).resolves.toContain('Checks')
    const narrowOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(narrowOverflow).toBeLessThanOrEqual(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
