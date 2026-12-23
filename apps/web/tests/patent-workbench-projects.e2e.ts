// Web e2e: explicit project selection in the patent figure workbench over the
// real assembled page and Remote transport. The workbench service delegates to
// the fixture case reader while the test replaces only the managed project
// catalog and project-bound reads needed to exercise client states.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi, type MockInstance } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { PatentWorkbenchService } from '@deepseek-ai/dsh-patent-workbench'
import type { CaseSummary, ProjectRef } from '@deepseek-ai/dsh-patent-workbench/types'
import { prepareWorkbenchCaseRoot } from '../../../packages/patent/patent-tools/tests/workbench-fixture-cases.ts'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = await createChatScrollFixture({
  markerPrefix: 'PATENT_WORKBENCH_PROJECTS',
  title: 'PATENT_WORKBENCH_PROJECTS short session',
  turns: 1,
})
const SEED_ID = 'patent-workbench-projects-web-e2e'
const CASE_ID = 'utility-model-shell-spring'
const MATTER_ID = `matter_${'a'.repeat(32)}` as ProjectRef['matterId']
const PROJECT_A: ProjectRef = { matterId: MATTER_ID, projectId: `project_${'a'.repeat(32)}` as ProjectRef['projectId'] }
const PROJECT_B: ProjectRef = { matterId: MATTER_ID, projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'] }

async function openSeededSession(page: Page): Promise<void> {
  const searchButton = page.getByRole('button', { name: 'Search sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill('PATENT_WORKBENCH_PROJECTS')
  const results = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  const deadline = Date.now() + 60_000
  while (await results.count() !== 1) {
    if (Date.now() > deadline) throw new Error('seeded project workbench session never appeared in search results')
    await page.waitForTimeout(200)
  }
  await results.click()
}

describe.skipIf(process.env.DSH_SNAPSHOT === 'record')('web e2e: patent figure workbench project selection', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let tempRoot: string
  let projectAButtonId: string
  let projectBButtonId: string
  let listProjects: MockInstance<PatentWorkbenchService['listProjects']>
  let readProjectFigureSnapshot: MockInstance<PatentWorkbenchService['readProjectFigureSnapshot']>

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'dsh-workbench-projects-web-e2e-'))
    const caseRoot = join(tempRoot, 'cases')
    await prepareWorkbenchCaseRoot(caseRoot, ['utility-model-shell-spring.json'])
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
    projectAButtonId = `project-${String(PROJECT_A.matterId)}-${String(PROJECT_A.projectId)}`
    projectBButtonId = `project-${String(PROJECT_B.matterId)}-${String(PROJECT_B.projectId)}`

    const service = scaffold.ctx.get('patentWorkbench') as PatentWorkbenchService
    const readLegacyCases = service.listCases.bind(service)
    vi.spyOn(service, 'listCases').mockImplementation(async (signal) => {
      const cases = await readLegacyCases(signal)
      const first = cases[0]
      if (first === undefined) return cases
      return [...cases, {
        ...first,
        caseId: brandString<CaseSummary['caseId']>(MATTER_ID),
        title: '一种弹簧限位装置',
      }]
    })
    listProjects = vi.spyOn(service, 'listProjects')
    vi.spyOn(service, 'readProjectCaseSummary').mockImplementation(async (ref, signal) => ({
      ...await service.readCaseSummary(CASE_ID, signal),
      projectId: ref.projectId,
    }))
    vi.spyOn(service, 'listProjectFigureVersions').mockImplementation(async (ref, figureId, signal) => (
      (await service.listFigureVersions(CASE_ID, figureId, signal)).map(version => ({
        ...version,
        projectId: ref.projectId,
      }))
    ))
    readProjectFigureSnapshot = vi.spyOn(service, 'readProjectFigureSnapshot').mockImplementation(async (ref, figureId, signal) => ({
      ...await service.readFigureSnapshot(CASE_ID, figureId, signal),
      projectId: ref.projectId,
    }))
    vi.spyOn(service, 'readProjectFigureMedia').mockImplementation(async (ref, figureId, signal) => ({
      ...await service.readFigureMedia(CASE_ID, figureId, signal),
      projectId: ref.projectId,
    }))
    vi.spyOn(service, 'readProjectSpecificationParagraph').mockImplementation(async (ref, paragraphRef, signal) => ({
      ...await service.readSpecificationParagraph(CASE_ID, paragraphRef, signal),
      projectId: ref.projectId,
    }))
  }, 180_000)

  afterAll(async () => {
    vi.restoreAllMocks()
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

  it('shows and recovers from a project catalog error, then keeps the selected project at wide and narrow widths', async () => {
    let attempts = 0
    listProjects.mockImplementation(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new RemoteError('gateway/internal', 'offline', {})
      }
      return {
        supported: true,
        projects: [
          { ref: PROJECT_A, title: '项目 A', applicationType: 'utility_model' as const },
          { ref: PROJECT_B, title: '项目 B', applicationType: 'utility_model' as const },
        ],
      }
    })
    const { page, tripwire } = await openWorkbench()
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-projects-main'))
    try {
      await page.locator('[data-testid="projects-error"]').waitFor({ timeout: 15_000 })
      await expect(page.locator('[data-testid="projects-error"]').textContent())
        .resolves.toContain('Network or API error. Please retry.')
      await expect(page.getByText('Select a project to open its figures.').count()).resolves.toBe(0)

      await page.getByRole('button', { name: 'Retry', exact: true }).click()
      const projectA = page.locator(`[data-testid="${projectAButtonId}"]`)
      const projectB = page.locator(`[data-testid="${projectBButtonId}"]`)
      await projectA.waitFor({ timeout: 15_000 })
      await expect(page.getByRole('region', { name: 'Projects' }).getByText('一种弹簧限位装置', { exact: true }).count())
        .resolves.toBe(1)
      await expect(projectA.getAttribute('aria-pressed')).resolves.toBe('false')
      await expect(projectB.getAttribute('aria-pressed')).resolves.toBe('false')
      await expect.poll(() => page.getByText('Select a project to open its figures.').isVisible()).toBe(true)
      await expect(page.getByText('No case root configured or no cases available.').count()).resolves.toBe(0)
      expect(readProjectFigureSnapshot).not.toHaveBeenCalled()

      await projectA.focus()
      await expect(projectA.evaluate(element => element === document.activeElement)).resolves.toBe(true)
      await page.keyboard.press('Enter')
      await page.locator('[data-testid="figure-frame"]').waitFor({ timeout: 15_000 })
      await expect(projectA.getAttribute('aria-pressed')).resolves.toBe('true')
      await expect(projectB.getAttribute('aria-pressed')).resolves.toBe('false')
      expect(readProjectFigureSnapshot).toHaveBeenCalledWith(PROJECT_A, expect.any(String), expect.any(AbortSignal))
      const desktopOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(desktopOverflow).toBeLessThanOrEqual(1)

      await page.setViewportSize({ width: 375, height: 667 })
      await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 10_000 })
      await page.locator('[data-sidebar-drawer] [role="dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })
      await page.locator('[data-testid="mobile-panel-cases"]').click()
      await page.locator('[data-testid="panel-cases"]').waitFor({ timeout: 10_000 })
      await expect.poll(() => page.locator('[data-testid="panel-cases"]').evaluate(
        element => element.getBoundingClientRect().width,
      )).toBeGreaterThan(300)
      await expect(page.locator(`[data-testid="${projectAButtonId}"]`).getAttribute('aria-pressed')).resolves.toBe('true')
      const narrowOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(narrowOverflow).toBeLessThanOrEqual(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('shows the managed empty state without the legacy case-root message', async () => {
    listProjects.mockResolvedValue({ supported: true, projects: [] })
    const { page, tripwire } = await openWorkbench()
    onTestFailed(() => saveFailureShot(page, 'web-e2e-patent-workbench-projects-empty'))
    try {
      await expect.poll(() => page.getByText('No project projections are available.').isVisible()).toBe(true)
      await expect(page.getByText('No case root configured or no cases available.').count()).resolves.toBe(0)
      await expect(page.getByText('Select a project to open its figures.').count()).resolves.toBe(0)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 60_000)
})
