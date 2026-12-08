# 外部证据与专项处置（W6）

执行日期：2026-11-29。对应 [05-tech-debt-plan.md](05-tech-debt-plan.md) 的 W6 波次：F-PAT-062、102、104、116，以及延后的 F-PAT-118、119、131③、132②、133、134①、136②。本波的目标是补证据、定口径、立专项；F-PAT-062、F-PAT-133 与后续批次确认口径后的 F-PAT-132② 已落地，其余项在取得外部输入或契约确认前不改代码。

## 结论

| 项 | 本次结论 | 关键证据 | 后续 |
|---|---|---|---|
| F-PAT-062 | 已关闭：预算按实测上调 | 391 × 3978 = 1,555,398 单位；npm 139.91 s；门禁通过 | 已改 `scripts/verify-npm-install-layout.ts` 与 spec |
| F-PAT-102 | 已关闭：远端契约不再是安全前置 | B12 的 schema 枚举与「非法输入零 HTTP 调用」用例 | 无 |
| F-PAT-104 | 维持 8 字窗口 | 97 篇本地真实专利文书；新增 72 句标注语料：40 字窗口找回 18 条长修饰语归属，但新增 3 条误报，超过预注册上限 | [标注语料](../../../packages/patent/patent-tools/tests/fixtures/hierarchy-attribution/README.zh.md) |
| F-PAT-116 | 专项 issue | 四处缺口均可定位到当前代码；缺多页/登录失效真机用例 | 通道维护专项 |
| F-PAT-118 | 维持；两项待协议扩展 | B7 复评表；`WorkflowRunRecovery` 与 `StageExecutor` 跨包 | 工作流恢复专项 |
| F-PAT-119 | 已关闭：claim 即迁移，成员校验强制 | 旧记录经 `claim_task` 补能力并持久化；`ATTEMPT_REQUIRED`/`STALE_ATTEMPT` 用例 | [issue #1029](https://github.com/xujian519/dsh-patent/issues/1029) |
| F-PAT-131③ | 已关闭：2027 年安排随包 | 国办发明电〔2026〕10号；日历覆盖 2025–2027；2027 届满日不再带 caveat | [issue #1030](https://github.com/xujian519/dsh-patent/issues/1030) |
| F-PAT-132② | 已落地：加载期拒绝列表容器 | `injectTemplateDraft` 在注入前按注册表校验行包装；现行模板的 blocks 槽包在 `<p>`/`<div>` | 无 |
| F-PAT-133 | 已落地：自由文本整体加引号 | 12 例 arXiv 用例；`arxiv.ts` 与 `paper-search.ts` 覆盖率 100%；11 个专利快照通过 | 升级指南与工具目录同批 |
| F-PAT-134① | 阻塞产品口径 | 资产只有 200 元一档；两档需要「变更类型」入参 | 费用模型专项 |
| F-PAT-136② | 已关闭：加载期要求来源配对 | `readRecordedSource` 在 `verifiedOn` 非空时要求 `sourceDoc`；拒绝用例与年费通过用例 | [issue #1033](https://github.com/xujian519/dsh-patent/issues/1033) |

## F-PAT-062：门禁解析工作量预算

修改前实测（M4 Pro，Node 24.22.3，npm 11.19.1）：

```text
verify-npm-install-layout: dual-release graph exceeds the resolution work budget: 391 package(s) per release x 3978 internal edge(s) = 1555398 unit(s), budget 1134400 unit(s)
```

门禁退出码 1，但 npm 布局断言本身通过；失败点只是规模预算。修改后：

```text
verify-npm-install-layout: 391 DSH package(s) per release and 3978 internal edge(s) verified in 139.91 s; 1555398 of 1950000 budgeted resolution work unit(s); both releases share one Cordis installation; 71 unavailable optional package name(s) ignored by npm.
```

- 预算从 1,134,400 上调到 1,950,000，约为本次实测的 1.254 倍，沿用原有「25% 产品增长余量」口径。
- `MAX_RESOLUTION_WORK_UNITS` 的注释记录本次实测的主机、版本、计数与 npm 耗时；`NPM_HANG_GUARD_MS` 由预算派生，随之上调到约 2,028 s。
- `scripts/verify-npm-install-layout.spec.ts` 新增 391×3978 的实测行；「刚好在预算」用例改为 390×5000，越界用例改为 500×4000；16 例通过。
- 未拆门禁：139.91 s 是单个 CI 步骤可接受的长度；拆分会丢掉「两个不兼容版本共存且共享一份 Cordis」的跨版本放置断言，而预算本来就是只允许带测量上调的棘轮。

## F-PAT-102：工作台非法阶段的远端契约

B12 已把 `stages` 收紧为 `additionalProperties: false`，`stage` 与 `statusCode` 都带枚举（`workbench-link-patent-case.ts:449-459`）。回归用例 `workbench-link-patent-case.spec.ts:223` 对 `stage: "l9"` 与 `statusCode: "bogus"` 断言拒绝，并断言 `sim.calls` 为空：

```ts ignore-check
await expect(makeTool(sim, null).execute({ caseNumber: 'CN1', stages }, exec))
  .rejects.toThrow(/stages/)
expect(sim.calls).toEqual([])
```

因此「远端是否稳定拒绝非法 `stages`」不再是安全前置：非法值到不了 HTTP 层，不会产生不可回滚的先行写入。远端枚举若变化，第一次合法调用会以 HTTP 400 暴露，仍是可诊断的失败。F-PAT-102 关闭，不需要远端实测。

## F-PAT-104：归属匹配窗口

### 本地语料测量

语料取自本机 `.dsh-work/patent-papers/b4/corpus`（97 个文本文件、155,226 字符，内容是中国专利申请文件与审查意见答复，目录未纳入版本库）。测量脚本按句切分，先收集所有「数字 + 至多 40 字 + 的 + 至多 40 字 + 数字」的宽窗口候选，再看当前 8 字窄窗口是否命中：

```text
files 97 chars 155226
sentences_with_digits_and_de 1048
wide_candidates 71 unique_sentences 59
sentences_with_wide_but_no_narrow 26
administrative_or_reference 24
other 2
```

| 指标 | 数值 |
|---|---|
| 文本文件 | 97 |
| 字符数 | 155,226 |
| 同时含数字与「的」的句子 | 1,048 |
| 宽窗口候选 | 71 次，59 个唯一句 |
| 宽窗口命中、窄窗口未命中的句子 | 26 |
| 其中权利要求/审查意见/对比文件/说明书等编号关系 | 24 |
| 其中附件、发票等行政行 | 2 |
| 构造归属真阳性 | 0 |

26 句的典型形态是「将原权利要求 2 的技术特征并入原权利要求 1」「根据审查意见 1、2、3」「对比文件 1 中权利要求 1」；这些数字是程序编号，不是附图标记。语料中没有「`31` + 长修饰语 + 的 + `311`」这类带标号构造归属。

### 决定与残余风险

维持 8 字窗口。放宽窗口在本地语料上没有增加构造归属真阳性，只增加权利要求/审查意见编号被误读的候选；而这些数字一旦恰好同时是声明的图内标记，就会变成误报。当前判据要求两端标记都在声明里出现，已经排除了大部分编号，但 1–7 既可能是权项号也可能是图内标记，残余风险仍在。

残余的未知量是「带标号机械权项里，长修饰语造成的漏报率」：本地语料不含这类句子，无法给出比率。专项 issue 要求一组带标注的机械专利权项（含标号与层级声明），先测精确率与召回率，再决定是否放宽；在此之前不改常量。

### 标注语料复核（2026-12-07）

标注语料入库在 [hierarchy-attribution](../../../packages/patent/patent-tools/tests/fixtures/hierarchy-attribution/README.zh.md)：72 句，36 条正例（18 条短修饰语、18 条长修饰语）与 36 条负例（12 条权利要求编号、12 条图号或程序编号、12 条非归属关系）。句子按机械权项常见写法构造，不含客户案卷原文；它测窗口的机械行为，不估计长修饰语在真实申请文件中的频率。预注册规则写在语料 README：召回至少提高 20 个百分点、精确率不下降、72 句新增误报不超过 2 条，三条同时成立才放宽到 40 字。

| 窗口 | 真阳性 | 误报 | 漏报 | 精确率 | 召回率 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8 | 18 | 34 | 18 | 34.6% | 50.0% |
| 40 | 36 | 37 | 0 | 49.3% | 100.0% |

40 字窗口找回全部 18 条长修饰语归属，精确率反而上升，但新增 3 条误报（两条权利要求引用、一条图号引用），超过预注册的 2 条上限，因此维持 8 字。另对本机机械无效案卷中 112 条带数字与「的」的引文做只读扫描：40 字窗口新增 18 个候选，逐条判读均为权利要求引用、反向安装关系或非归属关系，真阳性 0；该案卷未入库，只作辅助证据。8 字窗口的漏报是真实的，但现有证据不足以证明该句式在申请文件中足够常见，值得接受额外误报。下一步应先做编号分类判据（复用 `hasNumeralPrefix` 与 `extractNameNumeralPairs` 的编号词表），把权利要求、图号与程序编号排除在归属匹配之外，再重新测量是否放宽。

复现：`pnpm vitest run packages/patent/patent-tools/tests/hierarchy-attribution-corpus.spec.ts`。

## F-PAT-116：CNIPR 通道的四处完整性缺口

| 缺口 | 当前代码 | 现象 | 建议契约 | 需要的真机用例 |
|---|---|---|---|---|
| 逐号 catch 丢分类 | `cnipr-script.ts:164`、`:232` 取 `failureOf(error, 'page_state').message` | 批量中途登录失效只留下条目级文本，调用方拿不到 `login_required`，不会引导重新登录 | 条目级失败回传 `{code, message}`；通道把任一条目的 `login_required` 提升为通道级失败 | 3 个号，第 2 个号执行前会话失效 |
| 翻页静默停止 | `cnipr-script.ts:311` 的 `turnToPage` 失败即 `break` | `limit>10` 时可能只返回第 1 页，调用方看不出截断 | 脚本回传 `pagesRequested`、`pagesRead` 与停止原因；通道在 `pagesRead < pagesRequested` 时报通道级失败或显式截断告警 | `limit=30`，第 2 页导航失败 |
| 公开号转申请号不绑定行 | `cnipr-script.ts:194-201` 对整页文本取第一个 `APP_NUMBER` 匹配 | 检索结果有多行时，可能把别的记录的申请号绑给当前公开号 | 先定位公开号等于请求值的行，再读该行的申请号；无匹配行时报「未解析」 | 一个会命中多行的公开号 |
| 法律状态总数不比对 | `cnipr-receipt.ts:128-140` 解析 `total` 与 `records`；`cnipr-channel.ts:121-125` 未比较 | 页面改版少解析几条时，结果仍被当作完整记录返回 | `total !== null && total > records.length` 时标记不完整（条目错误或通道告警） | 法律状态记录数多于解析器可识别数量的页面 |

本波已改（[#1027](https://github.com/xujian519/dsh-patent/issues/1027)）：四处按上表的契约落到脚本、收据与通道三层，真机用例在 `packages/patent/patent-data/tests/cnipr-live.e2e.ts`。2026-12-02 在 ego lite 登录态下实测：单个公开号的检索结果恒为一行（`CN113650574A`、`CN113833595A`、`CN213878315U` 均为「全部1件专利」），多行页只能由多词检索产生（`CN113650574A CN113833595A` 得到 2 行，两行申请号分别为 `CN202110846790.5` 与 `CN202111260184.1`）；结果页每页 10 条，按页标记翻到第 3 页可读到 30 条；零命中页仍发布「全部0件」且分页容器为空；法律状态「仅按状态」检索页发布 4,186,646 条记录而单页只渲染 10 条，远多于解析条数。站点在密集调用后回「您的操作过于频繁，请输入验证码」，真机用例把该页按限流跳过，不作为证据。登录失效用例另需 `DSH_CNIPR_LIVE_LOGOUT=1`，因为它会清掉共享登录态。

## F-PAT-118 / F-PAT-119：延后的契约项

B7 的复评表仍是当前口径，本次复核代码后没有变化。

| 子项 | 决定 | 触发条件 |
|---|---|---|
| 118 续跑用本次 ctx 覆盖恢复态 | 保留待专项：需要把初始材料摘要写进 `WorkflowRunRecovery`，属恢复协议与持久化类型变更 | 下一次工作流恢复协议变更，按版本化 successor 处理 |
| 118 executor 阶段收不到 AbortSignal | 保留待专项：`StageExecutor` 签名在 `patent-core`，扩参要同步图适配器与全部调用方 | 下一次图适配器签名变更 |
| 118 并行组一个阶段中断不停其它 | 保留：审批门已排除在并行窗口外，内置原子没有其它 `InterruptStageError` 生产者 | 出现同组其它中断生产者时 |
| 118 `role-contracts.verify()` 生产路径不调用 | 保留：内置 worker 目录是静态数据，注册完备性由 `verify-patent-team-roster` 与单测校验 | 目录改为运行期可配时 |
| 118 构造器全局注册不受 ctx 生命周期 | 保留：`registerBuiltinAtoms()` 注册的是进程级内置契约，`patent-tools` 也独立调用 | 内置原子改为按插件挂载时 |
| 119 `attemptId` 缺失时跳过能力校验 | 已修（[#1029](https://github.com/xujian519/dsh-patent/issues/1029)）：`claim_task` 为旧任务补能力并持久化，成员更新强制携带当前能力 | — |
| 119 门禁判据通过后不清除 | 已修（B7，S-PAT-027） | — |
| 119 `claim_task` 文案、改派守卫、回滚、孤儿 retire | 已修（B7，S-PAT-028…030） | — |

两项 P2 契约扩展（续跑材料摘要、executor 取消信号）各自需要一次跨包改动与读取方兼容期，不能混在证据波里做。专项 issue 草案见下。

## F-PAT-131③：2027 起的法定节假日

`assets/work-calendar/cn-holidays.yaml` 此前只有 2025 与 2026 两年，每年都带国务院文号。未覆盖年份的行为是保留原始届满日并给 `calendar-uncovered-year:<year>` caveat（`deadline-entries.ts:658-668`），不静默当作工作日。

- 已取得公告并于 2026-12-01 随包：[国务院办公厅关于2027年部分节假日安排的通知（国办发明电〔2026〕10号）](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)。2027 年放假 29 天（元旦 3、春节 9、清明 3、劳动节 5、端午 1、中秋 1、国庆 7），调休上班 6 天（1-31、2-14、5-8、9-26、10-9）。
- 验收：`years` 已追加 `year: 2027` 与文号；2027 年届满日的期限查询不再出现 `calendar-uncovered-year:2027`；`patent-deadline` 用例通过。
- 后续年度仍按同一流程，在公告发布后追加年份项，不改代码；见 [issue #1030](https://github.com/xujian519/dsh-patent/issues/1030)。

## F-PAT-132②：blocks 槽位落在列表容器（已落地）

`templateDraft.ts` 把 blocks 槽的首个命中元素当作行包装，逐块克隆；`list` 块的每一项都会生成一个同样的包装元素。若包装是 `<ol>/<ul>`，每个块都会克隆一个列表容器：段落文本直接落在容器里、列表项又没有 `<li>`，产生非法嵌套。若包装是 `<li>`，段落与列表项都渲染成平铺的 `<li>`，是合法 DOM。

模板作者确认采用「加载期拒绝」：`injectTemplateDraft` 在填充任何内容之前，按注册表逐个检查 blocks 槽的行包装；命中 `<ol>/<ul>` 即抛 `DocumentRenderError`，消息说明原因并给出可操作替代（把 `data-slot` 放到容器内的 `<li>` 上，或改用 `<p>/<div>`）。校验在注入前完成，缺省的 blocks 槽同样受检。未采用「容器只渲染一次、只插入列表项」的渲染分支：当前没有模板需要列表容器，该分支还需定义段落块进入列表容器的语义，留待出现真实需求时再定。

现行模板资产的 blocks 槽包装只有 `<p>` 与 `<div>`，不受影响：

| 模板 | 槽位 | 包装 |
|---|---|---|
| `right-evaluation-report` | `searchField`、`databases` | `div` |
| `right-evaluation-report` | `opinionContinued` | `p` |
| `search-report-form` | `searchField`、`databases` | `div` |

`draft-schema-conformance.spec.ts` 新增一致性用例锁定「blocks 槽行包装不是列表容器」，`template-draft-converter.spec.ts` 覆盖 `<ol>`/`<ul>` 拒绝与「未参与本次草案的槽位同样受检」。

## F-PAT-133：arXiv 查询分类（已落地）

`runtime/connectors/arxiv.ts` 只把「以已知字段前缀开头」的查询当作原生语法；其余输入现在整体加引号：

```ts
function arxivQuery(query: string): string {
  const FIELDED = /^(ti|au|abs|co|jr|cat|rn|id|all):/i
  const q = query.trim()
  if (FIELDED.test(q)) return q
  const freeText = q.replace(/\s+/gu, ' ').replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')
  return `all:"${freeText}"`
}
```

- 原生语法：首个非空 token 命中 `FIELDED`，整串透传；`ti:`、`cat:` 等字段写错时由 arXiv 报错。
- 自由文本：折叠连续空白、转义反斜杠与双引号，再作为一个 `all:"…"` 短语发送；`:`, `"`, `AND`, `OR` 都按字面处理。
- 回归：`arxiv.spec.ts` 12 例通过，覆盖「含冒号的自由文本」「含引号与布尔词」「反斜杠」「`ti:` 透传」「空白折叠」；`tool-literature` 191 例通过，`arxiv.ts` 与 `paper-search.ts` 覆盖率 100%。
- 模型可见面：`paper_search.query` 的描述说明两类输入；`docs/tool-catalog.md` 与中文副本同步，该描述变化登记为能力基线已批准差异。
- 兼容：自由文本里的 `AND`/`OR` 现在按字面处理；需要布尔组合时用字段前缀开头的原生语法。该行为变化已写升级指南 `docs/upgrade-guide/v0.2.3-alpha.2/arxiv-free-text-quoting/`。
- 快照：11 个专利快照通过；专利快照不包含 `paper_search` schema，侧车无变化。

## F-PAT-134①：著录项目变更费的两档

`assets/fees/cn-fees.yaml:350-360` 只有一条 `record-change-fee`，金额 200，`basis: per-case`。官方标准是当事人 200 元、代理机构 50 元两档；当前 `FeeQuery` 没有「变更类型」字段，`FeeBasis` 也没有两档变体，所以不能只加一行资产。

建议：在费用条目上增加可枚举的 `variant`（如 `party` / `agency`），或在费用查询上增加 `changeType`；资产加两行并共用 `trigger: record-change`。默认值必须显式：未给变更类型时报「需要变更类型」，不同时计两档，也不静默取 200。该改动会改变模型可见入参与输出，先由产品口径确认，再与资产一起改。

## F-PAT-136②：`verifiedOn` 与 `sourceDoc` 的配对

`source.ts:27-33` 分别读取 `sourceDoc` 与 `verifiedOn`，不检查两者是否配对。对全部专利域 YAML 资产做解析扫描：条目级「`verifiedOn` 非空但 `sourceDoc` 为空」为 0；三个命中的 `authority-*.yaml` 是文件级 `verifiedOn` 元数据，不经过 `readRecordedSource`。

需要避开一个相邻陷阱：年费条目的金额在 `tiers` 里，`amount` 为 `null` 但 `verifiedOn` 有值（`annual-fee`、`annual-fee-utility-model`、`annual-fee-design`）。因此校验只能是 `verifiedOn` → `sourceDoc`，不能写成 `verifiedOn` → `amount`，否则会误杀三条合法年费。已在 `readRecordedSource` 增加前者并补一条拒绝用例与一条年费通过用例（[#1033](https://github.com/xujian519/dsh-patent/issues/1033)）；加载期校验收紧的升级说明见 [patent-index-source-pairing](../../upgrade-guide/v0.2.3-alpha.4/patent-index-source-pairing/guide.md)。

## 专项 issue

以下 8 个专项 issue 已于 2026-11-29 创建，正文按本文证据展开：

| # | 主题 | issue |
|---|---|---|
| 1 | `patent-data`: CNIPR 通道的四处完整性缺口 | [#1027](https://github.com/xujian519/dsh-patent/issues/1027) |
| 2 | `patent-workflow`: 恢复协议补齐材料摘要与取消信号 | [#1028](https://github.com/xujian519/dsh-patent/issues/1028) |
| 3 | `patent-teams`: `attemptId` 强制的迁移路径 | [#1029](https://github.com/xujian519/dsh-patent/issues/1029) |
| 4 | `patent-deadline`: 补 2027 年法定节假日 | [#1030](https://github.com/xujian519/dsh-patent/issues/1030) |
| 5 | `patent-document`: blocks 槽位的列表容器契约 | [#1031](https://github.com/xujian519/dsh-patent/issues/1031) |
| 6 | `patent-fees`: 著录项目变更费两档 | [#1032](https://github.com/xujian519/dsh-patent/issues/1032) |
| 7 | `patent-index-asset`: `verifiedOn` 必须对应 `sourceDoc` | [#1033](https://github.com/xujian519/dsh-patent/issues/1033) |
| 8 | `patent-tools`: 归属匹配窗口的标注语料 | [#1034](https://github.com/xujian519/dsh-patent/issues/1034) |

### 1. `patent-data`: CNIPR 通道的四处完整性缺口

- 标签：`kind/bug`、`area/patent`、`priority/p2`
- 正文：列出上表四处缺口与代码位置；要求同一批补「多页、登录失效、多行绑定、总数不匹配」四个真机用例；验收为 `limit=30` 返回 30 条或显式失败、登录中途失效报 `login_required`、多行结果绑定请求行、法律状态总数大于记录数时报不完整。
- 前置：CNIPR 登录态与外网；没有真机证据前不改脚本正文。

### 2. `patent-workflow`: 恢复协议补齐材料摘要与取消信号

- 标签：`kind/feature`、`area/patent`、`priority/p2`
- 正文：为 `WorkflowRunRecovery` 增加初始材料摘要（版本化 successor）；为 `StageExecutor.execute` 增加 `AbortSignal` 并同步图适配器与调用方；验收为续跑不覆盖与材料键同名的阶段输出、executor 收到取消并停止后续阶段。

### 3. `patent-teams`: `attemptId` 强制的迁移路径

- 标签：`kind/feature`、`area/patent`、`priority/p2`
- 正文：先迁移旧团队记录补齐 `attemptId`，再把能力校验改为强制；迁移前保持兼容。验收为旧记录可继续更新、改派后旧成员无法越权。

### 4. `patent-deadline`: 补 2027 年法定节假日

- 标签：`kind/data`、`area/patent`、`priority/p2`
- 正文：按国务院办公厅 2027 年节假日安排通知追加 `year: 2027`、文号、放假日与调休上班日；验收为 2027 届满日不再带 `calendar-uncovered-year`，日历用例通过。

### 5. `patent-document`: blocks 槽位的列表容器契约

- 标签：`kind/design`、`area/patent`、`priority/p3`
- 正文：明确 blocks 槽包装允许的元素；建议加载期拒绝 `ol/ul`，或实现列表容器分支。验收为非法模板在加载期失败、现有模板不受影响。

### 6. `patent-fees`: 著录项目变更费两档

- 标签：`kind/feature`、`area/patent`、`priority/p2`
- 正文：增加变更类型入参与两档资产；未给类型时报错；补当事人/代理机构两条计价用例与报告文案。

### 7. `patent-index-asset`: `verifiedOn` 必须对应 `sourceDoc`

- 标签：`kind/bug`、`area/patent`、`priority/p3`
- 正文：在 `readRecordedSource` 增加配对校验；不把 `verifiedOn` 与 `amount`/`tiers` 绑定；补拒绝用例与升级说明。

### 8. `patent-tools`: 归属匹配窗口的标注语料

- 标签：`kind/test`、`area/patent`、`priority/p3`
- 正文：收集一组带附图标记与层级声明的机械专利权项，标注真实归属；测 8 字与放宽窗口的精确率/召回率；达到约定阈值后再改 `ATTRIBUTION_PATTERN`。

## 门禁

- `pnpm exec vitest run scripts/verify-npm-install-layout.spec.ts`：16 例通过。
- `pnpm exec tsx scripts/verify-npm-install-layout.ts`：退出码 0；1,555,398 / 1,950,000 单位；npm 139.91 s。
- `pnpm exec vitest run --coverage --coverage.include='packages/patent/tool-literature/src/**/*.ts' packages/patent/tool-literature/tests`：13 个测试文件、191 例通过；`arxiv.ts` 与 `paper-search.ts` 四项覆盖率均为 100%。
- `pnpm run verify-tool-catalog`：目录与源码一致。
- `pnpm run test:snapshot -t patent`：11 个专利场景通过，无侧车变化。
- `pnpm run typecheck`：5 项通过；`pnpm run lint`：9,335 个文件、0 警告 0 错误；`pnpm run test:docs`：30 门通过；`pnpm run build:check`：2 项通过。

## 剩余风险

1. **F-PAT-104 的漏报率仍未测**：本地语料不含带标号的长修饰语归属；8 字窗口是否漏掉真实句子，需要标注语料才能回答。
2. **F-PAT-116 没有真机证据**：四处缺口的契约提案是代码推导，多页与登录失效的实际页面状态未验证。
3. **2027 日历与两档变更费依赖外部数据**：公告与官方收费标准未取得，不能凭现有资料写入资产。
4. **F-PAT-136② 的校验会收紧自定义资产**：现有随包资产合规；部署方自备资产若缺少 `sourceDoc` 会在加载期失败，升级指南已给出补齐或清空 `verifiedOn` 的迁移步骤。
5. **arXiv 自由文本的布尔词改为字面处理**：`attention AND transformer` 现在是短语，不再按布尔查询；需要布尔组合时必须以字段前缀开头（如 `ti:transformer AND cat:cs.LG`），升级指南已写明。
