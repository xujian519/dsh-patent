# W4-6a 回源与修复记录：出件与数据

- 日期：2026-12-15
- 分支：`fix/patent-w4-6a-filing-data`（基于 W4-5b 分支 `fix/patent-w4-5b-document-tests`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 9 的 W4-6a：第 29 批「数据与知识」的专利出件与数据部分，即 `S4-007`..`S4-017`（11 条）与测试质量组 `G-W3R2-T3`（2 个子项）、`G-W3R2-T6`（5 个子项）；`KN-01`..`KN-15` 与 `G-W3R2-T7` 留给后续 W4-6b（patent-knowledge）。
- 口径：18 条全部闭合。`S4-007` 的解压上限已在 W4-5b `T1-4` 修复，本批回源确认并补 docx 路径的 cwd 约束；`S4-014` 为 W4-5b `T1-5` 已修的回源确认，本批不改代码；其余 16 条本次修复源码、测试与文档。台账 §4.3 把 `S4-008`、`S4-016` 的包列写为 patent-filing，实际改动位于 patent-data；`S4-012` 症状记 25 个无消费者导出，实际清点并移出 27 个。`G-W3R2-T6` 的 5 子项中 filing-engine 与 figureless-filing-real-engine 新进阻塞 fork 车道，cnipr-live 与 patsnap-live 保持 opt-in（需登录态或付费凭据，理由写入测试分级文档），`SubprocessEgoSpawnRunner × LocalSubprocessRuntime` 补真实子进程测试。

## 1. patent-filing / patent-data 出件与数据（S4-007..S4-017，11 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S4-007 | fixed：`docx-media.ts` 的条目数 / 单条 / 总解压上限已在 W4-5b `T1-4` 加入（`MAX_DOCX_ENTRIES`、`MAX_DOCX_ENTRY_BYTES`、`MAX_DOCX_TOTAL_BYTES`）；本批在 `patent-filing/src/tool/verify-patent-filing.ts` 用 `resolveConfinedPath(args.docx, cwd, '待验收文件', message => new PatentFilingError(message, 'invalid_tool_input'))` 约束 docx 路径，`verifyFiling` 改用受约束后的路径。测试：`tools.spec.ts` 新增 `confines the docx path to the resolved working directory`（工作目录内 `a.docx` 通过，`../escape.docx` 抛 `invalid_tool_input`）。 |
| S4-008 | fixed：`patent-data/src/patsnap-channel.ts` 新增 `MAX_PATSNAP_RESPONSE_BYTES = 4 * 1024 * 1024` 与 `readResponseText(response)`：`Content-Length` 预检超限取消响应体并抛 `PatsnapChannelError('invalid_response', 'PatSnap 响应体超过上限（4194304 字节）')`；无响应体返回空串；流式读取逐块累计超限即 `reader.cancel()` 并抛同款错误；读取异常包为带 `cause` 的读取失败；`requestOnce` 改为 `JSON.parse(await readResponseText(response))` 且保留已有的非 JSON 错误。测试：`patsnap-channel.spec.ts` 新增 describe `PatsnapChannel response size limit` 五用例（Content-Length 超限拒绝、Content-Length 范围内通过、无 Content-Length 流式超限拒绝、读取失败保留 `cause`、空响应体报非法 JSON）。 |
| S4-009 | fixed：`patent-filing/src/filing/figure-evidence.ts` 删除 `blocking` 与 `not-assessed` 过滤：`gate === 'error' && (issues.length > 0 || !verified.consistent)` 时拒绝并列出全部 `issues`；`warnings` 改为由 `issues.map` 生成「附图证据：<check>：<message>」，未评估项同样进入提示；`FigureEvidenceOutcome` 与 `evaluateFigureEvidence` JSDoc 同步为 warning 不拒绝、记录含未评估项的全部问题。测试：`figure-evidence.spec.ts` 更新待人工复核的 warning 断言为包含「人工复核尚未完成」、缺少源图绑定断言为包含 `figure-source：草案附图` 与「无法核对源图」。 |
| S4-010 | fixed：`patent-data/src/search-provider.ts` 在模块级构建一次 `defaultSearch = cachedSearchPatents(searchPatentsImpl)`，`createNuoSearchProvider` 缺省复用该共享缓存（JSDoc 改为进程级 LRU 缓存），跨 provider 实例再次搜索命中同一 LRU。测试：`search-provider.spec.ts` 新增 `shares the default LRU cache across provider instances`。 |
| S4-011 | fixed：`patent-filing/src/filing/engine.ts` 的 `runEngine(options, script, args, cwd, signal)` 用传入 `cwd` 作为子进程工作目录；`buildFiling` 的 build 与 render_figures 调用、写盘后的内嵌 `verifyFiling` 以及 `verifyFigureDeliveries` 都透传同一 `cwd`（原来 `runEngine` 与交付核验内部用 `process.cwd()`）。测试：`engine.spec.ts` 新增 `spawns every engine stage in the supplied cwd` 与 `resolves relative paths and spawns the engine in the supplied cwd`，断言各阶段子进程 cwd 均为传入目录；`filing-engine.e2e.ts` 4 个用例与 `figureless-filing-real-engine.e2e.ts` 2 处 verify 工具配置改用各自临时目录作为 cwd。 |
| S4-012 | fixed：`patent-data/src/index.ts` 删除 27 个无生产消费者的 CNIPR value export（`cnipr-script.ts` 8 个：4 个 tag/任务空间常量、`DEFAULT_CNIPR_PAGE_BUDGETS` 与 3 个脚本构建函数；`cnipr-receipt.ts` 19 个解析/归一化/回执读取导出），保留常量 `CNIPR_SEARCH_MAX_HITS`、`CNIPR_SEARCH_PAGE_SIZE` 与 `CniprNumberKind` 类型；`scripts/plugin-entry-existing-exports.ts` 同步移除 27 个历史导出名；包内测试改相对路径导入。测试：`scaffold.spec.ts` 新增 `keeps CNIPR script and receipt internals off the plugin entry`，断言 27 个名字不再出现在入口；`verify-plugin-entry-exports` 通过。 |
| S4-013 | fixed：`patent-data/src/mapper.ts` 新增 `parseCitations(raw)`，对 JSON 数组逐元素做类型守卫（非 null 非数组对象且 `patent_number` / `priority_date` / `pub_date` 均为 string 才保留为 `Citation`），forward/backward 四处引用字段统一改用它。测试：`mapper.spec.ts` 新增 `drops malformed citation entries instead of asserting them as Citation`，覆盖非对象、数组、缺字段与非字符串字段被过滤。 |
| S4-014 | fixed（回源确认，W4-5b `T1-5` 已修）：`delivery-manifest.ts` 已改用 `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic(path, text, { mode: 0o644 })`，`parseGeneratedBy` 校验 `tool === 'build_patent_filing'`，`delivery-manifest-atomic.spec.ts` 已存在。本批不改代码。 |
| S4-015 | fixed：`patent-filing/README.md` 与 `README.zh.md` 把附图证据门描述改为条件化：只有带 `acceptance_ref` 的成文才做源图哈希核对并写 `<输出名>.figure-delivery.json`，未带 `acceptance_ref` 时不做源图哈希核对也不写交付记录；`README.i18n.yaml` 已重录。 |
| S4-016 | fixed：`patent-data/src/cnipr-script.ts` 新增 `CNIPR_PAGE_BUDGET_KEYS` 与 `validateCniprPageBudgets(budgets)`（非正安全整数抛带 `/* plain-error: ... */` 的 `RangeError`，消息点名字段与非法值）；`sharedPreamble` 开头调用校验并把 8 个预算常量改为 `JSON.stringify(budgets.*)` 嵌入，PDF 脚本的 `detailTimeoutMs` 同样用 `JSON.stringify`；`cnipr-channel.ts` 构造器调用 `validateCniprPageBudgets(this.pageBudgets)` 并补 `@throws {RangeError}`。测试：`cnipr-script.spec.ts` 新增 `rejects invalid waits before they reach the script body`（非法预算拒绝、合法预算正常嵌入）；`cnipr-channel.spec.ts` 新增 `rejects an invalid page-budget override when the channel is built`。 |
| S4-017 | fixed：`patent-filing/src/filing/engine.ts` 的 `parseVerifyInfo` 不再跳过缺失的 `template`（改为 `obj(source.template ?? null, 'info.template')` 必解析并返回）；`types.ts` 的 `FilingVerifyInfo.template` 从可选改为必需并更新 `info` 与 `template` JSDoc；`tool/schemas.ts` 的 `VERIFY_RESULT_SCHEMA.template` 加 `required: true`。测试：`engine.spec.ts` 新增 `rejects a verify report without a template summary`；`tools.spec.ts` 的验证报告 fixture 补齐 `template` 字段。 |

## 2. G-W3R2-T3：替身不检查入参（2 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| T3-1 delivery-verification 审批替身 | fixed：`delivery-verification.spec.ts` 的默认 `approvals.verify` 替身改为校验入参：`caseDir === '/abs/case-1'`、`receiptRef === figure_review@<receipt sha>`、`caseId === 'case-1'`、`request.expected` 收窄为 `'figure-delivery'` 后 `artifactDigest`、`semanticDigest`、`deliveredSvgSha256` 与 `deliveryExpectation(artifact())` 相等，不一致时 reject `FigureCapabilityError('approval-rejected')`。新增 `passes the resolved case, receipt, and delivery expectation to approvals` 捕获请求并断言完整 payload，新增 `rejects an approval request whose expectation drifts from the artifact` 验证偏差被拒。 |
| T3-2 figure-evidence figureNumber 转发断言 | fixed：`figure-evidence.spec.ts` 新增 describe `evaluateFigureEvidence figure number forwarding` 两用例：`evaluateFigureEvidence` 显式传 `figureNumber: 2` 时断言 `read` 收到该字段、省略时断言请求不含该键；`resolveFigureEvidence` 两张草案附图时断言 `read` 依次收到 `[1, 2]` 且结果 `summaries` 图号匹配。 |

## 3. G-W3R2-T6：真实 seam 无车道（5 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| T6-1 filing-engine 无阻塞车道 | fixed：`.github/workflows/ci-fork.yml` 新增阻塞 job `node-patent-engine`（`node 24 / patent engine`，`ubuntu-latest`，`if: github.repository_owner == 'xujian519'`，`timeout-minutes: 30`），安装 Python 3.10 与 `python-docx==1.2.0` 后运行 `filing-engine.e2e.ts` 与 `figureless-filing-real-engine.e2e.ts`（`--retry=0`，JSON 报告），并以 `pnpm run verify-test-skips --report patent-engine-report.json --require-zero` 拒绝任何 skip。测试：`scripts/ci-workflow.spec.ts` 新增 `runs the real filing engine suites in a blocking fork lane` 并把该 job 纳入 TMPDIR 首步检查；`filing-engine.e2e.ts` 4 用例与 `figureless-filing-real-engine.e2e.ts` 3 用例本地真实运行 7/7 通过。 |
| T6-2 figureless-filing-real-engine 无阻塞车道 | fixed：与 T6-1 同一车道运行 `figureless-filing-real-engine.e2e.ts`，`--require-zero` 门禁覆盖其 3 个用例。 |
| T6-3 cnipr-live 仅 opt-in | 保持 opt-in：需要 macOS ego lite 登录态与真实站点，无凭据 Ubuntu 阻塞车道无法运行；`cnipr-live.e2e.ts` 本批仅因 S4-012 改为相对路径导入，`docs/testing.md` 与 `docs/testing.zh.md` 明确写 CNIPR 与 PatSnap live probes 保持 opt-in。 |
| T6-4 patsnap-live 仅 opt-in | 保持 opt-in：需要付费 `PATSNAP_API_KEY`，无密钥阻塞车道会整体跳过；已在 `docs/testing.md` 与 `docs/testing.zh.md` 的真实出件引擎车道条目中声明，未改其代码。 |
| T6-5 SubprocessEgoSpawnRunner × LocalSubprocessRuntime 从未真实 spawn | fixed：新增 `packages/patent/patent-data/tests/subprocess-runner-real.spec.ts`，用真实 `LocalSubprocessRuntime`（`Context` 装载插件，用例后 `fiber.dispose()` 清理）驱动生产默认 `SubprocessEgoSpawnRunner`，7 用例覆盖 stdout/stderr/退出码、`stdinData` 转发、`cwd` 真实落点、`maxOutputBytes` 尾部截断、内部 deadline 超时杀子进程并报 `timedOut`、调用方 `AbortSignal` 取消且不报超时、不可执行文件启动失败。 |

## 4. 本批修改范围

- 源码：`patent-data`（`cnipr-channel.ts`、`cnipr-script.ts`、`index.ts`、`mapper.ts`、`patsnap-channel.ts`、`search-provider.ts`）、`patent-filing`（`filing/engine.ts`、`filing/figure-evidence.ts`、`tool/schemas.ts`、`tool/verify-patent-filing.ts`、`types.ts`）及对应测试；新增 `patent-data/tests/subprocess-runner-real.spec.ts`。
- CI 与脚本：`.github/workflows/ci-fork.yml` 新增 `node-patent-engine` 阻塞车道；`scripts/ci-workflow.spec.ts` 补车道断言；`scripts/plugin-entry-existing-exports.ts` 移除 27 个 CNIPR 历史导出名。
- 文档与登记：`docs/testing.md`、`docs/testing.zh.md` 与重录的 `docs/testing.i18n.yaml`；`patent-filing/README.md`、`README.zh.md` 与重录的 `README.i18n.yaml`；`docs/TECH_DEBT.md` 更新 `engine.ts` 结构债 919 → 921 行及 W4-6a 注记。
- 报告与台账：新增 `reports/patent-quality-w4-6a-recheck.md` 并更新 `reports/patent-quality-p2-register.md`（`S4-007`..`S4-017` 状态、`G-W3R2-T3/T6` 组行、§6 第 29 批备注与 §8 统计）。

## 5. 验证

- `pnpm exec vitest run --config vitest.e2e.config.ts packages/patent/patent-filing/tests/filing-engine.e2e.ts packages/patent/patent-filing/tests/figureless-filing-real-engine.e2e.ts --retry=0 --reporter=default --reporter=json --outputFile=patent-engine-report.json` 与 `pnpm run verify-test-skips --report patent-engine-report.json --require-zero`：2 文件 / 7 用例通过（filing-engine 4、figureless-filing-real-engine 3），`0 skipped case(s)`；`patent-engine-report.json` 运行后已删除。
- `pnpm run typecheck`：5 gates passed。
- 覆盖率与相关单测：`pnpm exec vitest run --coverage --coverage.include='packages/patent/patent-data/src/**/*.ts' --coverage.include='packages/patent/patent-filing/src/**/*.ts' --coverage.reporter=text packages/patent/patent-data packages/patent/patent-filing scripts/ci-workflow.spec.ts`：34 文件 / 641 用例通过；`patent-data/src` 与 `patent-filing/src` 全部源码文件语句、分支、函数、行覆盖率均为 100%。
- `pnpm run lint`：0 warnings / 0 errors；`pnpm run duplication`：0 clones；`pnpm run test:docs`：31 passed（含翻译配对、结构债计数器、文档预算与 concrete terms）；`pnpm run verify-export-jsdoc`、`verify-plugin-entry-exports`、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-empty-catch`、`verify-typed-errors`、`verify-concrete-terms`：全部 PASS。
- `pnpm run build`：11 gates passed。
- `pnpm run test:snapshot -t patent`：1 文件通过 / 3 跳过，15 个 patent 重放场景通过 / 340 跳过（无 patent-filing 工具 schema 变化，无需刷新快照）。
- `pnpm run hygiene`：37 passed，唯一失败 `pnpm run constraints` 因本地残留的 19 个已迁移包或未跟踪历史目录（旧 `lib`/`node_modules` 与 `packages/experimental/cua-animations`、`cua-macos`）缺 `package.json` 报「expected a package here」，均非本批改动且不在版本控制中，干净检出无这些目录。

## 6. 对台账的影响

- `S4-007`..`S4-017`（11 条）与 `G-W3R2-T3`（2 子项）、`G-W3R2-T6`（5 子项）共 18 条全部转 fixed；其中 `S4-007` 的解压上限部分与 `S4-014` 为当前树既有修复回源确认，`G-W3R2-T6` 的 cnipr-live 与 patsnap-live 保持 opt-in 并以文档声明理由。
- p2-register §8：已修/已闭合 235 → 253，仍 open 估算 245 → 227。
