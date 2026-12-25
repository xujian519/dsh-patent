// Web e2e scenario: the fixed Deliverables conversation view over the real web
// composition. No model call is involved — the seeded session log carries the
// working drafts a document turn writes, then one `document_deliver`
// registration, and the assertion chain is the whole delivery path: log replay
// → session history → Conversation Node fold → the `documentDeliverables` view
// snapshot behind the Deliverables tab → the preview read of a produced file
// through the session's `workspaceFiles` Remote. The tab is activated by its
// slot id, so this guards the slot-id-equals-target contract: a mismatched id
// leaves the target unactivated and the view stuck on its empty state, which is
// exactly the regression this scenario rejects.
//
// The later cases exercise the live preview: the `file` resource's version
// refreshes the pane after an on-disk rewrite, following selects the newest
// draft, pausing automatic refresh holds the old content until the reload
// action, and the configured inline-HTML cap hands a large file to the sidebar.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page, Request } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('./snapshots/document-studio-panel/session.jsonl', import.meta.url))
const SNAPSHOT_DIR = fileURLToPath(new URL('./snapshots/document-studio-panel', import.meta.url))
const STUDIO_EXPECTED = join(SNAPSHOT_DIR, 'studio.expected.md')
const OVERLAY = fileURLToPath(new URL('./document-studio-panel.overlay.yml', import.meta.url))
const MODE = webSnapshotMode()
const SEED_ID = 'document-studio-panel-web-e2e'

// The registration and working-draft log names these paths; the preview reads
// their bytes from the Session workspace, so the scenario writes the same
// paths there before the page loads.
const CLAIMS_HTML = '<!doctype html><h1>CLAIMS_FIXTURE</h1>'
const SPECIFICATION_MD = '# SPECIFICATION_FIXTURE\n\nDelivered claims, as text.'
const BRIEF_MD = '# Brief\n\nGoal: a delivery fixture.\n'
const OUTLINE_MD = '# Outline\n\n## Intro\n\n## Body\n'
const CHAPTER_ONE = '## Intro\n\nOpening chapter.\n'
const CHAPTER_TWO = '## Body\n\nSecond chapter.\n'
// The large printable document carries active and external content; it sits
// above the inline preview cap, so only the print path renders it. The print
// popup must drop scripts, handlers, forms, frames and network resources while
// keeping inline styling and data images.
const BIG_HTML = `<!doctype html><html lang="en"><head>
<style>@import url('http://127.0.0.1:9/import.css'); .claim { color: rgb(7, 8, 9); font-weight: 700; background-image: url('http://127.0.0.1:9/bg.png'); }</style>
<script>window.opener && (window.opener.document.title = 'SCRIPT_RAN')</script>
</head><body onload="window.opener && (window.opener.document.title = 'ONLOAD_RAN')">
<h1 class="claim">BIG_FIXTURE</h1>
<img src="http://127.0.0.1:9/tracker.png" onerror="window.opener && (window.opener.document.title = 'IMG_RAN')">
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="chart">
<form action="https://example.invalid/submit"><input name="secret" value="x"><button>Send</button></form>
<iframe src="https://example.invalid/frame"></iframe><object data="https://example.invalid/object"></object>
<svg fill="url('http://127.0.0.1:9/paint.svg#g')"><style>@import url('http://127.0.0.1:9/svg-import.css');</style></svg>
<template><img src="http://127.0.0.1:9/template.png"></template>
<p>${'x'.repeat(1600)}</p>
</body></html>`

describe.skipIf(MODE === 'record')('web e2e: document studio Deliverables view', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    await seedSession(scaffold, await readFile(FIXTURE, 'utf8'), SEED_ID)
    const cwd = scaffold.workspaceCwd
    await writeFile(join(cwd, 'claims.html'), CLAIMS_HTML)
    await writeFile(join(cwd, 'specification.md'), SPECIFICATION_MD)
    await writeFile(join(cwd, 'brief.md'), BRIEF_MD)
    await writeFile(join(cwd, 'outline.md'), OUTLINE_MD)
    await mkdir(join(cwd, 'chapters'), { recursive: true })
    await writeFile(join(cwd, 'chapters', '01-intro.md'), CHAPTER_ONE)
    await writeFile(join(cwd, 'chapters', '02-body.md'), CHAPTER_TWO)
    await writeFile(join(cwd, 'big.html'), BIG_HTML)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

    const groupRow = page.locator('[role="treeitem"]').first()
    await groupRow.waitFor({ timeout: 15_000 })
    await groupRow.click()
    const sessionRow = page.locator('[role="treeitem"]').nth(1)
    await sessionRow.waitFor({ timeout: 10_000 })
    await sessionRow.click()
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** Open the Deliverables tab and wait for the folded list. */
  async function openStudio(): Promise<void> {
    await page.getByRole('tab', { name: 'Deliverables' }).click()
    await page.locator('[data-document-deliverables-list]').waitFor({ timeout: 15_000 })
  }

  it('renders the delivered files and the working drafts behind the fixed Deliverables tab', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-view'))
    await openStudio()
    const list = page.locator('[data-document-deliverables-list]')
    for (const path of ['specification.md', 'claims.html', 'brief.md', 'outline.md', 'big.html']) {
      await list.locator(`[data-document-deliverable="${path}"]`).waitFor({ timeout: 10_000 })
    }
    // A working draft below a subdirectory is listed too: nothing registers it.
    await list.locator('[data-document-deliverable="chapters/02-body.md"]').waitFor({ timeout: 10_000 })

    const snapshot = await captureStableAria(page, '[data-document-deliverables-list]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(STUDIO_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, ['session.jsonl', 'studio.expected.md'])
  })

  it('follows the newest produced draft and renders Markdown as typeset text', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-follow'))
    await openStudio()
    // Following is on by default; the last working draft written is chapter 02.
    await page.getByRole('heading', { name: 'Body', level: 2 }).waitFor({ timeout: 15_000 })
    expect(await page.getByText('Opening chapter.', { exact: false }).count()).toBe(0)
    // Picking another file pauses following, visible on the toggle.
    await page.locator('[data-document-deliverable="brief.md"]').click()
    await page.getByRole('heading', { name: 'Brief', level: 1 }).waitFor({ timeout: 15_000 })
    expect(await page.getByRole('button', { name: 'Follow latest' }).getAttribute('aria-pressed')).toBe('false')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('previews a produced file through the session workspace read', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-preview'))
    await openStudio()
    const list = page.locator('[data-document-deliverables-list]')
    // HTML renders in the sandboxed frame, whose document is the host read.
    await list.locator('[data-document-deliverable="claims.html"]').click()
    const frame = page.locator('iframe[title="claims.html"]')
    await expect.poll(() => frame.getAttribute('srcdoc'), { timeout: 15_000 }).toContain('CLAIMS_FIXTURE')
    expect(await frame.getAttribute('sandbox')).toBe('')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('refreshes the open file when the disk copy is rewritten', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-refresh'))
    await openStudio()
    await page.locator('[data-document-deliverable="chapters/02-body.md"]').click()
    await page.getByRole('heading', { name: 'Body', level: 2 }).waitFor({ timeout: 15_000 })
    const revised = '## Body\n\nSecond chapter, revised in place.\n'
    await writeFile(join(scaffold.workspaceCwd, 'chapters', '02-body.md'), revised)
    await page.getByText('Second chapter, revised in place.', { exact: false }).waitFor({ timeout: 15_000 })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('holds the preview while automatic refresh is paused and reloads on demand', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-pause'))
    await openStudio()
    await page.locator('[data-document-deliverable="chapters/02-body.md"]').click()
    const toggle = page.getByRole('button', { name: 'Auto-refresh' })
    await expect.poll(() => toggle.getAttribute('aria-pressed')).toBe('true')
    await toggle.click()
    await expect.poll(() => toggle.getAttribute('aria-pressed')).toBe('false')
    const paused = '## Body\n\nSecond chapter, written while paused.\n'
    await writeFile(join(scaffold.workspaceCwd, 'chapters', '02-body.md'), paused)
    await page.waitForTimeout(600)
    expect(await page.getByText('written while paused', { exact: false }).count()).toBe(0)
    await page.getByRole('button', { name: 'Reload' }).click()
    await page.getByText('written while paused', { exact: false }).waitFor({ timeout: 15_000 })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('prints a static document without application-origin script privileges or network requests', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-print'))
    await openStudio()
    await page.locator('[data-document-deliverable="big.html"]').click()
    await page.getByText('File exceeds 1.0KB', { exact: false }).waitFor({ timeout: 15_000 })
    const titleBefore = await page.title()
    const context = page.context()
    const requests: string[] = []
    const onRequest = (request: Request): void => { requests.push(request.url()) }
    context.on('request', onRequest)
    try {
      const popupPromise = page.waitForEvent('popup')
      await page.getByRole('button', { name: 'Print / Export PDF' }).click()
      const popup = await popupPromise
      await popup.locator('h1').waitFor({ timeout: 15_000 })
      expect(await popup.locator('h1').textContent()).toBe('BIG_FIXTURE')
      // The script canary would rename the application page if it executed.
      expect(await page.title()).toBe(titleBefore)
      expect(await popup.locator('script, iframe, object, form, input, button, template').count()).toBe(0)
      expect(await popup.locator('[onload], [onerror], [onclick]').count()).toBe(0)
      expect(await popup.locator('img[src^="http"]').count()).toBe(0)
      const policy = await popup.locator('head meta[http-equiv="Content-Security-Policy"]').first().getAttribute('content')
      expect(policy).toContain("default-src 'none'")
      expect(policy).toContain("script-src 'none'")
      expect(policy).toContain("connect-src 'none'")
      const chart = popup.locator('img[alt="chart"]')
      expect(await chart.getAttribute('src')).toMatch(/^data:image\/gif;base64,/)
      expect(await chart.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1)
      const color = await popup.locator('h1').evaluate(el => getComputedStyle(el).color)
      expect(color).toBe('rgb(7, 8, 9)')
      const styleText = await popup.locator('style').first().textContent()
      expect(styleText).not.toContain('127.0.0.1:9')
      expect(styleText).toContain('color: rgb(7, 8, 9)')
      expect(await popup.locator('svg').getAttribute('fill')).toBe('none')
      expect((await popup.locator('style').allTextContents()).join('\n')).not.toContain('127.0.0.1:9')
      expect(requests.filter(url => url.includes('127.0.0.1:9') || url.includes('example.invalid'))).toEqual([])
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      context.off('request', onRequest)
    }
  }, 60_000)

  it('hands an HTML file above the configured cap to the sidebar instead of a frame', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-document-studio-cap'))
    await openStudio()
    await page.locator('[data-document-deliverable="big.html"]').click()
    await page.getByText('File exceeds 1.0KB', { exact: false }).waitFor({ timeout: 15_000 })
    expect(await page.locator('iframe[title="big.html"]').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
