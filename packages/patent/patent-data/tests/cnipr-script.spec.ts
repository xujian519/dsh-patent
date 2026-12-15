// CNIPR 脚本生成：驱动页面的关键步骤必须出现在脚本体里，且参数内嵌（ego 只从 stdin
// 收脚本、不继承环境变量、不接受 argv，故包内不使用部署技能的请求文件协议）。
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  CNIPR_LEGAL_TAG,
  CNIPR_PDF_TAG,
  CNIPR_SEARCH_TAG,
  CNIPR_TASK_SPACE,
  DEFAULT_CNIPR_PAGE_BUDGETS,
  buildCniprLegalScript,
  buildCniprPdfLinksScript,
  buildCniprSearchScript,
  validateCniprPageBudgets,
} from '../src/cnipr-script.ts'
import type { CniprPageBudgets } from '@deepseek-ai/dsh-patent-data'

/** Constructor shape for compiling a script body that contains top-level await. */
type AsyncFunctionConstructor = new (body: string) => (...args: unknown[]) => Promise<unknown>

const AsyncFunction = (async function () {}).constructor as AsyncFunctionConstructor

/** 取出脚本体里交给 `page.evaluate` 的函数定义；它在页面上下文独立求值。 */
function pageCallbackSource(script: string, name: string, nextAnchor: string): string {
  const marker = `const ${name} = `
  const start = script.indexOf(marker)
  const end = script.indexOf(nextAnchor, start)
  if (start < 0 || end < 0) throw new Error(`未找到 ${name} 的定义`)
  return script.slice(start + marker.length, end)
}

describe('generated script bodies', () => {
  it('compile as JavaScript before they reach ego-browser', () => {
    const bodies = [
      buildCniprPdfLinksScript(['CN122072823A']),
      buildCniprLegalScript([{ number: 'CN122072823A', pubNumber: 'CN122072823A' }]),
      buildCniprSearchScript('石墨烯 "quoted" \\ backslash', 3),
    ]
    for (const body of bodies) expect(() => new AsyncFunction(body)).not.toThrow()
  })
})

describe('page budgets', () => {
  const budgets: CniprPageBudgets = {
    loginPollMs: 250,
    loginAttempts: 3,
    loginRounds: 1,
    navigationTimeoutMs: 12_000,
    actionTimeoutMs: 4_000,
    resultTimeoutMs: 5_000,
    renderTimeoutMs: 6_000,
    detailTimeoutMs: 7_000,
  }

  const scripts = (values: CniprPageBudgets): string[] => [
    buildCniprPdfLinksScript(['CN122072823A'], values),
    buildCniprLegalScript([{ number: '2023113560975', appNumber: '202311356097.5' }], values),
    buildCniprSearchScript('石墨烯电池', 1, values),
  ]

  it('ships the measured waits as the defaults', () => {
    for (const script of scripts(DEFAULT_CNIPR_PAGE_BUDGETS)) {
      expect(script).toContain(`const LOGIN_POLL_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.loginPollMs}`)
      expect(script).toContain(`const LOGIN_ATTEMPTS = ${DEFAULT_CNIPR_PAGE_BUDGETS.loginAttempts}`)
      expect(script).toContain(`const LOGIN_ROUNDS = ${DEFAULT_CNIPR_PAGE_BUDGETS.loginRounds}`)
      expect(script).toContain(`const NAVIGATION_TIMEOUT_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.navigationTimeoutMs}`)
      expect(script).toContain(`const ACTION_TIMEOUT_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.actionTimeoutMs}`)
      expect(script).toContain(`const RESULT_TIMEOUT_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.resultTimeoutMs}`)
      expect(script).toContain(`const RENDER_TIMEOUT_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.renderTimeoutMs}`)
      expect(script).toContain(`const DETAIL_TIMEOUT_MS = ${DEFAULT_CNIPR_PAGE_BUDGETS.detailTimeoutMs}`)
    }
  })

  it('rejects invalid waits before they reach the script body', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildCniprSearchScript('x', 1, { ...DEFAULT_CNIPR_PAGE_BUDGETS, loginPollMs: bad }))
        .toThrow(/loginPollMs/)
    }
    expect(() => {
      validateCniprPageBudgets({ ...DEFAULT_CNIPR_PAGE_BUDGETS, detailTimeoutMs: '1' as never })
    }).toThrow(RangeError)
    expect(() => {
      validateCniprPageBudgets(budgets)
    }).not.toThrow()
  })

  it('embeds non-default waits in every generated script', () => {
    for (const script of scripts(budgets)) {
      expect(script).toContain('const LOGIN_POLL_MS = 250')
      expect(script).toContain('const LOGIN_ATTEMPTS = 3')
      expect(script).toContain('const LOGIN_ROUNDS = 1')
      expect(script).toContain('const NAVIGATION_TIMEOUT_MS = 12000')
      expect(script).toContain('const ACTION_TIMEOUT_MS = 4000')
      expect(script).toContain('const RESULT_TIMEOUT_MS = 5000')
      expect(script).toContain('const RENDER_TIMEOUT_MS = 6000')
      expect(script).toContain('const DETAIL_TIMEOUT_MS = 7000')
      // 单轮配置不再 reload 首页；多轮时只在轮间 reload。
      expect(script).toContain('if (round < LOGIN_ROUNDS - 1)')
      expect(script).not.toContain('45000')
    }
    // 详情 XHR 的失败文案跟随配置，而不是写死秒数。
    expect(scripts(budgets)[0]).toContain("'详情检索 ' + args.detailTimeoutMs + ' 毫秒未返回'")
    // 页面上下文读不到脚本体顶层常量，预算经 evaluate 的 args 传入。
    expect(scripts(budgets)[0]).toMatch(/page\.evaluate\(extractLinks, \{[^\n]*detailTimeoutMs: 7000 \}\)/)
  })

  it('runs the detail callback with only its evaluate arguments', async () => {
    // 回归：超时曾被写成顶层常量 DETAIL_TIMEOUT_MS，页面上下文里不存在，真机每次
    // ReferenceError，整批直链恒失败。在无外层变量的沙箱里求值才能抓到这类错误。
    const source = pageCallbackSource(
      buildCniprPdfLinksScript(['CN122072823A'], budgets),
      'extractLinks',
      'const items = []',
    )
    const delays: number[] = []
    class FakeFormData {
      set(): void {}
    }
    class FakeXhr {
      open(): void {}
      send(): void {}
    }
    const sandbox = {
      document: { getElementById: () => ({}) },
      FormData: FakeFormData,
      XMLHttpRequest: FakeXhr,
      setTimeout: (callback: () => void, ms: number) => {
        delays.push(ms)
        callback()
      },
    }
    const extractLinks = vm.runInNewContext(source, sandbox) as (args: unknown) => Promise<unknown>
    await expect(extractLinks({ cursor: 0, pattern: 'PDF', detailTimeoutMs: 7_000 })).resolves.toEqual({
      error: '详情检索 7000 毫秒未返回',
    })
    expect(delays).toEqual([7_000])
  })
})

describe('page callbacks', () => {
  const pdfScript = buildCniprPdfLinksScript(['CN122072823A'])
  const legalScript = buildCniprLegalScript([{ number: '2023113560975', appNumber: '202311356097.5' }])
  const searchScript = buildCniprSearchScript('石墨烯电池', 3)

  /** 在无脚本体作用域的沙箱里求值一个页面回调。 */
  function pageCallback(
    script: string,
    name: string,
    nextAnchor: string,
    sandbox: Record<string, unknown>,
  ): (...args: unknown[]) => unknown {
    return vm.runInNewContext(pageCallbackSource(script, name, nextAnchor), sandbox) as (...args: unknown[]) => unknown
  }

  it('passes only named script-body callbacks to the page context', () => {
    // 内联回调逃得过沙箱回归，命名常量才可被逐个执行。
    for (const body of [pdfScript, legalScript, searchScript]) {
      expect(body).not.toMatch(/page\.(?:evaluate|waitForFunction)\(\s*(?:\(|function\b)/)
    }
  })

  it('reads the body text with only the page globals', () => {
    const read = pageCallback(pdfScript, 'readBodyText', 'const pageText', {
      document: { body: { innerText: '欢迎您，徐健' } },
    })
    expect(read()).toBe('欢迎您，徐健')

    const missingBody = pageCallback(pdfScript, 'readBodyText', 'const pageText', { document: { body: null } })
    expect(missingBody()).toBe('')
  })

  it('submits the home search form with only the page globals', () => {
    const clicks: string[] = []
    const submit = pageCallback(legalScript, 'submitHomeSearch', 'const readRowAppNumber', {
      document: {
        querySelector: () => ({
          closest: () => ({ querySelector: () => ({ click: () => clicks.push('submit') }) }),
        }),
      },
    })
    submit()
    expect(clicks).toEqual(['submit'])
  })

  it('binds the requested publication number to its own result row', () => {
    const row = (pnm: string | null, text: string) => ({
      getAttribute: () => pnm,
      innerText: text,
      querySelector: (selector: string) => (selector === 'input[name="recordno"]' ? { getAttribute: (name: string) => (name === 'pnm' ? pnm : null) } : null),
    })
    const rows = [
      row('CN113650574A', '申请号： CN202110846790.5 公开(公告)号： CN113650574A'),
      row('CN113833595A', '申请号： CN202111260184.1 公开(公告)号： CN113833595A'),
    ]
    const bind = pageCallback(legalScript, 'readRowAppNumber', 'const resolveAppNumber', {
      document: { querySelectorAll: () => rows },
    })
    const args = { appPattern: '申请号[：:]\\s*((?:CN)?\\d{12}\\.[0-9A-Z])', pubPattern: '公开\\(公告\\)号[：:]\\s*(\\S+)' }

    // 同一页有两行时，必须读请求那一行的申请号，不能取整页第一处匹配。
    expect(bind({ ...args, pubNumber: 'CN113833595A' })).toEqual({ rows: 2, matched: true, appNumber: 'CN202111260184.1' })
    expect(bind({ ...args, pubNumber: 'CN113650574A' })).toEqual({ rows: 2, matched: true, appNumber: 'CN202110846790.5' })
    // 没有该号的行：不拿别的行顶替。
    expect(bind({ ...args, pubNumber: 'CN113650574B' })).toEqual({ rows: 2, matched: false, appNumber: null })
  })

  it('falls back to the labelled publication number when the row carries no pnm', () => {
    const bind = pageCallback(legalScript, 'readRowAppNumber', 'const resolveAppNumber', {
      document: {
        querySelectorAll: () => [
          { querySelector: () => null, innerText: '申请号： CN202110846790.5 公开(公告)号： CN113650574A' },
          { querySelector: () => null, innerText: '申请号： CN202111260184.1 公开(公告)号： CN113833595A' },
        ],
      },
    })
    const args = { appPattern: '申请号[：:]\\s*((?:CN)?\\d{12}\\.[0-9A-Z])', pubPattern: '公开\\(公告\\)号[：:]\\s*(\\S+)' }

    expect(bind({ ...args, pubNumber: 'cn113833595a' })).toEqual({ rows: 2, matched: true, appNumber: 'CN202111260184.1' })
  })

  it('reports a matched row that publishes no application number', () => {
    const bind = pageCallback(legalScript, 'readRowAppNumber', 'const resolveAppNumber', {
      document: {
        querySelectorAll: () => [{
          querySelector: () => ({ getAttribute: () => 'CN113650574A' }),
          innerText: '公开(公告)号： CN113650574A',
        }],
      },
    })
    const args = { appPattern: '申请号[：:]\\s*((?:CN)?\\d{12}\\.[0-9A-Z])', pubPattern: '公开\\(公告\\)号[：:]\\s*(\\S+)' }

    expect(bind({ ...args, pubNumber: 'CN113650574A' })).toEqual({ rows: 1, matched: true, appNumber: null })
  })

  it('waits for rendered rows but not on a genuine zero-hit page', () => {
    const ready = (document: unknown): boolean => pageCallback(searchScript, 'rowsReady', 'const readPage', { document })() === true
    // 分类导航未出来：结果页还没就绪。
    expect(ready({ querySelector: () => null, querySelectorAll: () => [] })).toBe(false)
    // 零命中页不渲染记录行，但分类导航发布「全部0件」。
    expect(ready({
      querySelector: () => ({ innerText: '全部0件专利 ' }),
      querySelectorAll: () => [],
    })).toBe(true)
    // 有命中但行还没渲染：继续等，不把「还没出来」当成零记录。
    expect(ready({
      querySelector: () => ({ innerText: '全部655件专利 ' }),
      querySelectorAll: () => [],
    })).toBe(false)
    expect(ready({
      querySelector: () => ({ innerText: '全部655件专利 ' }),
      querySelectorAll: () => [{}],
    })).toBe(true)
    expect(ready({
      querySelector: () => ({ innerText: '全部 0 件专利 ' }),
      querySelectorAll: () => [],
    })).toBe(true)
    expect(ready({ querySelector: () => ({ innerText: undefined }), querySelectorAll: () => [] })).toBe(false)
  })

  it('detects the legal-status heading with only the page globals', () => {
    const found = pageCallback(legalScript, 'hasLegalHeading', 'const queryLegal', {
      document: { body: { innerText: '法律状态检索结果 共 2 条' } },
    })
    expect(found()).toBe(true)

    const absent = pageCallback(legalScript, 'hasLegalHeading', 'const queryLegal', {
      document: { body: { innerText: '无检索结果' } },
    })
    expect(absent()).toBe(false)
  })

  it('clicks a pagination link with only the evaluate argument', () => {
    const clicks: number[] = []
    const click = pageCallback(searchScript, 'clickPagination', 'const pageMarkerIs', {
      document: {
        querySelectorAll: () => [
          { innerText: '1', click: () => clicks.push(1) },
          { innerText: ' 2 ', click: () => clicks.push(2) },
        ],
      },
    })
    expect(click(2)).toBe(true)
    expect(clicks).toEqual([2])
    expect(click(9)).toBe(false)
  })

  it('reads the page marker with only the evaluate argument', () => {
    const current = pageCallback(searchScript, 'pageMarkerIs', 'const turnToPage', {
      document: { querySelector: () => ({ value: '2' }) },
    })
    expect(current(2)).toBe(true)
    expect(current(3)).toBe(false)

    const noMarker = pageCallback(searchScript, 'pageMarkerIs', 'const turnToPage', {
      document: { querySelector: () => null },
    })
    expect(noMarker(2)).toBe(false)
  })

  it('reads result rows with only the evaluate argument', () => {
    const row = (number: string, title: string, text: string) => ({
      querySelector: (selector: string) => {
        if (selector === 'input[name="recordno"]') return { getAttribute: () => number }
        if (selector === 'li[name="patti"]') return { getAttribute: () => title }
        if (selector === 'div.g_cont') return { innerText: text }
        return null
      },
    })
    const read = pageCallback(searchScript, 'readPage', 'const clickPagination', {
      document: {
        querySelector: () => ({ innerText: '全部655件专利' }),
        querySelectorAll: () => [row('CN113650574B', '石墨烯电池', '摘要一'), row('CN100000000A', '另一件', '摘要二')],
      },
    })
    expect(read({ offset: 3 })).toEqual({
      header: '全部655件专利',
      items: [
        { cursor: 3, number: 'CN113650574B', title: '石墨烯电池', text: '摘要一' },
        { cursor: 4, number: 'CN100000000A', title: '另一件', text: '摘要二' },
      ],
    })
  })
})

describe('buildCniprPdfLinksScript', () => {
  it('embeds the numbers, the task space, and the login gate', () => {
    const script = buildCniprPdfLinksScript(['CN122072823A', 'CN100000000A'])
    expect(script).toContain(`taskSpace("${CNIPR_TASK_SPACE}")`)
    expect(script).toContain('"CN122072823A"')
    expect(script).toContain('"CN100000000A"')
    expect(script).toContain('http://search.cnipr.com')
    expect(script).toContain('欢迎您')
    // 页头晚于搜索框渲染，只等「欢迎您」，等不到即报登录态失效（可操作的失败）。
    expect(script).toContain("cniprCode: 'login_required'")
    expect(script).toContain(`EGO_${CNIPR_PDF_TAG}:`)
  })

  it('searches by number and reads the full-text link out of the detail response', () => {
    const script = buildCniprPdfLinksScript(['CN122072823A'])
    expect(script).toContain("page.fill('input[name=\"q\"]', number, { clearFirst: true })")
    expect(script).toContain("page.click('#search-btn'")
    expect(script).toContain('/doOverviewSearch4Index/')
    expect(script).toContain('#detailSearch')
    expect(script).toContain("'/search!doDetailSearch.action'")
    // 直链模式以 JSON 内嵌（反斜杠随之转义），断言片段避开转义差异。
    expect(script).toContain('pdfcn')
    expect(script).toContain('.PDF')
    expect(script).toContain('Unexamined_patent')
    expect(script).toContain('Authorized_patent')
  })

  it('keeps one bad number from ending the batch and never finishes the shared task space', () => {
    const script = buildCniprPdfLinksScript(['CN122072823A'])
    // 逐号 try/catch：单号失败记进条目并带上分类，同批其余号继续。
    expect(script).toContain('items.push({ number, error: failureOf(error, \'page_state\') })')
    // 不 finish：按名复用的任务空间要保留下一次调用的登录态与标签页。
    expect(script).not.toContain('task.finish')
  })
})

describe('buildCniprLegalScript', () => {
  it('embeds the queries and shares the login gate', () => {
    const script = buildCniprLegalScript([
      { number: '2023113560975', appNumber: '202311356097.5' },
      { number: 'CN122072823A', pubNumber: 'CN122072823A' },
    ])
    expect(script).toContain('"appNumber":"202311356097.5"')
    expect(script).toContain('"pubNumber":"CN122072823A"')
    expect(script).toContain(`EGO_${CNIPR_LEGAL_TAG}:`)
    expect(script).toContain("cniprCode: 'login_required'")
  })

  it('resolves a publication number to its application number before querying', () => {
    const script = buildCniprLegalScript([{ number: 'CN122072823A', pubNumber: 'CN122072823A' }])
    // 号码形态与包内同源：正则 source 注入，不在脚本里另写一份。
    expect(script).toContain('const APP_NUMBER = "申请号')
    expect(script).toContain('const PUB_NUMBER = "公开')
    expect(script).toContain('readRowAppNumber')
    expect(script).toContain('的结果行未发布申请号')
  })

  it('waits for the result heading rather than the record count', () => {
    const script = buildCniprLegalScript([{ number: '2023113560975', appNumber: '202311356097.5' }])
    expect(script).toContain('/pages!legal.action')
    expect(script).toContain("page.fill('#strAn'")
    expect(script).toContain('input[type=submit][value=检索]')
    expect(script).toContain('/doLegalSearch/')
    expect(script).toContain('法律状态检索结果')
  })
})

describe('buildCniprSearchScript', () => {
  it('embeds the query and page count without a request file', () => {
    const script = buildCniprSearchScript('石墨烯电池', 3)
    expect(script).toContain('"石墨烯电池"')
    expect(script).toContain('const pages = 3')
    expect(script).toContain(`taskSpace("${CNIPR_TASK_SPACE}")`)
    expect(script).toContain(`EGO_${CNIPR_SEARCH_TAG}:`)
    expect(script).toContain('header')
    // 不读请求文件：参数一律内嵌（ego 只从 stdin 收脚本、不继承环境变量、不接受 argv）。
    expect(script).not.toContain('/tmp/dsh-cnipr-request.json')
  })

  it('searches from the home box and reads the result rows', () => {
    const script = buildCniprSearchScript('石墨烯电池', 1)
    expect(script).toContain('欢迎您')
    expect(script).toContain("page.fill('input[name=\"q\"]', query, { clearFirst: true })")
    expect(script).toContain("page.click('#search-btn'")
    expect(script).toContain('/doOverviewSearch4Index/')
    expect(script).toContain('#detailSearch')
    // 结果行本身带全部字段，因此只读结果页，不逐条取详情页。
    expect(script).not.toContain('doDetailSearch')
    expect(script).toContain("querySelectorAll('div.g_item')")
    expect(script).toContain("getAttribute('pnm')")
    expect(script).toContain('#slideselect')
  })

  it('turns pages through the site pagination and stops when there is no next page', () => {
    const script = buildCniprSearchScript('石墨烯电池', 3)
    // 每页 10 条是页面固定值（20/30 条受站点等级校验），取更多只能翻页。
    expect(script).toContain('#pagination_top a')
    expect(script).toContain('#startPage')
    expect(script).toContain('if (!moved) return false')
    expect(script).toContain("stoppedBecause = 'no-next-page'")
    expect(script).toContain("stoppedBecause = 'empty-page'")
  })

  it('reports why it stopped reading pages instead of stopping silently', () => {
    const script = buildCniprSearchScript('石墨烯电池', 3)
    expect(script).toContain("stoppedBecause = 'navigation-failed'")
    expect(script).toContain('const pageReport = { requested: pages, read: readPages, stoppedBecause, stoppedDetail }')
    expect(script).toContain('pages: pageReport')
    // 没有离开第 1 页时 completed 就是真读完，不编造停止原因。
    expect(script).toContain("let stoppedBecause = 'completed'")
  })

  it('never finishes the shared task space', () => {
    expect(buildCniprSearchScript('q', 1)).not.toContain('task.finish')
  })
})
