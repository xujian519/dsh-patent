// CNIPR 真机探测：真实 ego lite 会话与 search.cnipr.com 登录态，覆盖「生成脚本 →
// 页面交互 → 收据读取」整条链路。单测只能验证脚本文本与页面回调的作用域，页面本身
// 的变化（表单、结果行、多行结果、法律状态分页）只有这里能看到。
//
// 默认跳过：探测会驱动真实站点并占用部署的登录态，必须显式设置 DSH_CNIPR_LIVE=1。
// 没有 ego-browser 的机器同样跳过。退出登录用例另需 DSH_CNIPR_LIVE_LOGOUT=1：它会清掉
// 共享登录态，跑完要在 ego lite 里重新登录 search.cnipr.com。
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import {
  CniprChannel,
  CniprChannelError,
  EgoBrowserSession,
} from '@deepseek-ai/dsh-patent-data'
import type { EgoSpawnResult, EgoSpawnRunner, EgoSpawnSpec } from '@deepseek-ai/dsh-patent-data'
import { CNIPR_TASK_SPACE, buildCniprLegalScript } from '../src/cnipr-script.ts'
import { readCniprLegalPayload } from '../src/cnipr-receipt.ts'

/** Opt-in switch for driving the live site. */
const LIVE_ENV = 'DSH_CNIPR_LIVE'

/** Opt-in switch for the logout case, which clears the shared CNIPR session. */
const LOGOUT_ENV = 'DSH_CNIPR_LIVE_LOGOUT'

/** SIGTERM-to-SIGKILL grace after a run exceeds its deadline. */
const KILL_GRACE_MS = 3_000

/** Spawn ego-browser directly: the live probe owns its process, not the product subprocess seam. */
const liveRunner: EgoSpawnRunner = {
  async spawn(spec: EgoSpawnSpec): Promise<EgoSpawnResult> {
    const [command, ...args] = spec.argv
    if (command === undefined) throw new Error('ego-browser spawn spec has no command')
    const startedAt = Date.now()
    return await new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: spec.cwd, env: spec.env })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGTERM')
        setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS).unref()
      }, spec.timeoutMs)
      timer.unref()
      const abort = (): void => { child.kill('SIGTERM') }
      spec.signal?.addEventListener('abort', abort, { once: true })
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      child.on('error', reject)
      child.on('close', (exitCode) => {
        clearTimeout(timer)
        spec.signal?.removeEventListener('abort', abort)
        resolve({ exitCode, stdout, stderr, timedOut, durationMs: Date.now() - startedAt })
      })
      child.stdin?.end(spec.stdinData ?? '')
    })
  },
}

function skipReason(): string | undefined {
  if (process.env[LIVE_ENV] !== '1') return `set ${LIVE_ENV}=1 to drive the live CNIPR site`
  const availability = new EgoBrowserSession().checkAvailability()
  return availability.ok ? undefined : availability.reason
}

const reason = skipReason()

/**
 * 两次驱动站点之间的最短间隔（毫秒）。实测密集检索约三五次就会回验证码页，
 * 用例之间必须留出间隔，否则后续用例拿不到结果页。
 */
const SITE_GAP_MS = 20_000

/** 上一次驱动开始的时间；节流只在本进程内累计。 */
let lastDrive = 0

/** 真机用例之间的节流，避免 CNIPR 把连续检索判成异常访问。 */
async function paceSite(): Promise<void> {
  const wait = lastDrive + SITE_GAP_MS - Date.now()
  if (wait > 0) await delay(wait)
  lastDrive = Date.now()
}

/**
 * 探针载荷的骨架校验。收据层已有自己的类型守卫，探针只确认会话回传了一个对象，
 * 具体字段交给各用例的 `toEqual` 比对。
 * @param value - 会话回传的载荷。
 * @param what - 用于报错的探针名称。
 * @returns 载荷对象。
 */
function expectRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error(`${what}没有回传对象载荷`)
  return value as Record<string, unknown>
}

/** 产线之外的页面探针：与通道共用会话与超时口径，但不经过通道的收据映射。 */
function probeSession(): EgoBrowserSession {
  return new EgoBrowserSession({ runner: liveRunner })
}

/**
 * 运行一个探针脚本并取回它的标签载荷。
 * @param tag - 探针的 `EGO_<tag>:` 标签。
 * @param script - 脚本体。
 * @returns 解析后的载荷；脚本没有回传时为 null/undefined。
 */
async function runProbe(tag: string, script: string): Promise<unknown> {
  const session = probeSession()
  const result = await session.runScript(script, { cwd: process.cwd(), timeoutMs: 180_000 })
  return session.extractTaggedJson(result.output, tag) ?? session.extractTaggedJson(result.stderr ?? '', tag)
}

/**
 * 用法律状态脚本的前缀（登录等待、页面等待、`readRowAppNumber` 等页内回调）替换
 * 批处理段，只保留探针自己的驱动部分。
 * @param driver - 替换 `const items = []` 之后的脚本尾部。
 * @returns 可交给 `ego-browser nodejs` 的脚本体。
 */
function legalProbe(driver: string): string {
  const script = buildCniprLegalScript([{ number: 'CN113833595A', pubNumber: 'CN113833595A' }])
  const marker = '\nconst items = []'
  const index = script.indexOf(marker)
  if (index < 0) throw new Error('CNIPR 法律状态脚本缺少批处理段')
  return `${script.slice(0, index)}${driver}`
}

/**
 * 两行结果页上的绑定探针：同一检索词命中的两条记录各自读自己的申请号。
 * 单个公开号的检索结果恒为一行（实测），多行页只能由多词检索产生。
 */
const BINDING_DRIVER = `
const items = []
let failure
try {
  const task = await taskSpace(${JSON.stringify(CNIPR_TASK_SPACE)})
  const page = task.page('p1')
  await openHome(page)
  await waitForState(page, () => page.fill('input[name="q"]', 'CN113650574A CN113833595A', { clearFirst: true }), 'CNIPR 检索框')
  await page.evaluate(submitHomeSearch)
  await waitForState(page, () => page.waitForURL(/doOverviewSearch4Index/, { timeout: RESULT_TIMEOUT_MS }), '检索结果页')
  await waitForState(page, () => page.waitForFunction(rowsReady, undefined, { timeout: RENDER_TIMEOUT_MS }), '结果页渲染')
  for (const pubNumber of ['CN113650574A', 'CN113833595A']) {
    items.push({ number: pubNumber, ...(await page.evaluate(readRowAppNumber, { pubNumber, appPattern: APP_NUMBER, pubPattern: PUB_NUMBER })) })
  }
} catch (error) {
  failure = failureOf(error, 'page_state')
}
console.log('EGO_CNIPR_BINDING:' + JSON.stringify({ items, error: failure }))
`

/**
 * 法律状态「仅按状态」检索页的原文探针：该页发布远多于单页 10 条的记录。
 * 站点在密集调用后会回验证码页，探针把这种情况单独回传，用例按限流跳过。
 */
const STATUS_DRIVER = `
const items = []
let throttled = false
let failure
try {
  const task = await taskSpace(${JSON.stringify(CNIPR_TASK_SPACE)})
  const page = task.page('p1')
  await openHome(page)
  await waitForState(page, () => page.goto(BASE + '/pages!legal.action', { timeout: NAVIGATION_TIMEOUT_MS, waitUntil: 'domcontentloaded' }), '法律状态检索页')
  await waitForState(page, () => page.waitForSelector('#strStatus', { timeout: RESULT_TIMEOUT_MS }), '法律状态检索表单')
  // 状态字段由站点的自动完成控件接管，写值才让「仅按状态」的检索生效（实测）。
  await page.evaluate(() => {
    const box = document.querySelector('#strStatus')
    if (box) box.value = '专利权的转移'
  })
  await waitForState(page, () => page.click('input[type=submit][value=检索]', { timeout: ACTION_TIMEOUT_MS }), '法律状态检索提交')
  await waitForState(page, () => page.waitForURL(/doLegalSearch/, { timeout: RESULT_TIMEOUT_MS }), '法律状态结果页')
  await waitForState(page, () => page.waitForFunction(hasLegalHeading, undefined, { timeout: RENDER_TIMEOUT_MS }), '法律状态结果渲染')
  const text = await pageText(page)
  throttled = /验证码|过于频繁/.test(text)
  items.push({ number: 'STATUS-ONLY', appNumber: 'STATUS-ONLY', text })
} catch (error) {
  failure = failureOf(error, 'page_state')
}
console.log('EGO_CNIPR_STATUS:' + JSON.stringify({ items, throttled, error: failure }))
`

/** 在同一任务空间的第二个标签页退出登录，供「中途失效」用例打断正在运行的批次。 */
const LOGOUT_DRIVER = `
const task = await taskSpace(${JSON.stringify(CNIPR_TASK_SPACE)})
const page = task.page('p2')
await page.goto('http://search.cnipr.com', { timeout: 45000, waitUntil: 'domcontentloaded' })
await page.evaluate(() => { logout() })
await page.waitForTimeout(2000)
console.log('EGO_CNIPR_LOGOUT:' + JSON.stringify({ done: true }))
`

describe.skipIf(reason !== undefined)('CNIPR channel against the live site', () => {
  const channel = new CniprChannel({
    session: new EgoBrowserSession({ runner: liveRunner }),
    cwd: process.cwd(),
  })

  it('takes a CN publication number to its full-text link', { timeout: 180_000 }, async () => {
    await paceSite()
    const [item] = await channel.pdfLinks(['CN113833595A'])
    expect(item?.error).toBeUndefined()
    expect(item?.urls[0]).toMatch(/^http:\/\/pic\.cnipr\.com\/pdfcn\//)
  })

  it('reads all three result pages for a limit of 30', { timeout: 180_000 }, async () => {
    await paceSite()
    const result = await channel.search('石墨烯电池', { limit: 30 })

    expect(result.total).toBeGreaterThanOrEqual(30)
    expect(result.hits).toHaveLength(30)
    expect(result.hits[0]?.patent).not.toBe('')
    expect(result.hits[0]?.title).not.toBe('')
    expect(result.hits[0]?.publicationDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('does not report a short hit set as a page that stopped early', { timeout: 180_000 }, async () => {
    await paceSite()
    const result = await channel.search('"一种稳定性高的石墨烯电池"', { limit: 30 })

    // 站点只有 3 件命中，少于请求的 30 条：按总数收敛，不报截断。
    expect(result.total).toBe(3)
    expect(result.hits).toHaveLength(3)
  })

  it('fails loud instead of returning page one when page two cannot be reached', { timeout: 180_000 }, async () => {
    await paceSite()
    // 第 1 页详情表单在 URL 就绪后约 130ms 出现，翻页标记实测约 1.4s：800ms 的预算只让翻页超时，
    // 走实测的翻页失败路径（第 1 页已读、第 2 页到不了）。
    const impatient = new CniprChannel({
      session: new EgoBrowserSession({ runner: liveRunner }),
      cwd: process.cwd(),
      pageBudgets: { resultTimeoutMs: 800 },
    })

    const error: unknown = await impatient.search('石墨烯电池', { limit: 30 }).catch((cause: unknown) => cause)

    if (!(error instanceof CniprChannelError)) throw error
    expect(error.code).toBe('page_state')
    // 报出读了几页：第 1 页已读，但没读满请求的 3 页。
    const read = /读了 (\d)\/3 页/.exec(error.detail ?? '')
    expect(read?.[1]).toBeDefined()
    expect(Number(read?.[1])).toBeGreaterThanOrEqual(1)
    expect(Number(read?.[1])).toBeLessThan(3)
    expect(error.detail).toContain('停止于 navigation-failed')
  })

  it('binds an application number to the row of the requested publication number', { timeout: 180_000 }, async () => {
    await paceSite()
    const payload = expectRecord(await runProbe('CNIPR_BINDING', legalProbe(BINDING_DRIVER)), 'CNIPR 绑定探针')
    expect(payload.error).toBeUndefined()

    // 两行页：两行各有自己的申请号，第二行不能拿到第一行的号。
    expect(payload.items).toEqual([
      { number: 'CN113650574A', rows: 2, matched: true, appNumber: 'CN202110846790.5' },
      { number: 'CN113833595A', rows: 2, matched: true, appNumber: 'CN202111260184.1' },
    ])
  })

  it('refuses to return partial legal-status records when the page reports more', { timeout: 180_000 }, async (ctx) => {
    await paceSite()
    const payload = expectRecord(await runProbe('CNIPR_STATUS', legalProbe(STATUS_DRIVER)), 'CNIPR 法律状态探针')
    expect(payload.error).toBeUndefined()
    // 站点限流时回验证码页，没有结果页可断言。
    if (payload.throttled === true) ctx.skip()

    const read = readCniprLegalPayload({ items: payload.items })
    expect(read.failure).toBeUndefined()
    const [item] = read.items
    expect(item?.total).toBeGreaterThan(10)
    expect(item?.records).toEqual([])
    expect(item?.error).toContain('不返回部分记录')
  })

  it('reports a session lost between numbers as a channel-level login failure', { timeout: 300_000 }, async (ctx) => {
    if (process.env[LOGOUT_ENV] !== '1') ctx.skip()
    await paceSite()

    const batch = channel.pdfLinks(['CN113833595A', 'CN213878315U', 'CN113650574A'])
    // 第一个号仍在检索时从同空间的第二个标签页退出登录。
    await delay(15_000)
    await runProbe('CNIPR_LOGOUT', LOGOUT_DRIVER)

    const error: unknown = await batch.catch((cause: unknown) => cause)
    if (!(error instanceof CniprChannelError)) throw error
    expect(error.code).toBe('login_required')
    // 条目级失败被提升为通道级：详情点名出错的那个号。
    expect(error.detail).toMatch(/^号 CN\d+/)
  })
})
