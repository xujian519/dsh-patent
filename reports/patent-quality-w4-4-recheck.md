# W4-4 回源核对（patent-core 测试质量）

- 日期：2026-12-14
- 基线：`origin/master`（2026-12-14）
- 范围：`G-W2R2-S1..S5` 五个测试质量槽，源记录名义 41 条 P2
- 方法：扫描 `packages/patent/patent-core/tests` 全部 123 个 spec（标题、断言模式、共享状态、临时目录/计时器、覆盖率缺口），对候选逐文件回源到 `src/` 与消费方核对，并复跑基线 2,350 用例；源记录只有槽级计数，本文件使用自编号 `W4-4-Sx-NN`，不伪造源记录逐条 ID

## 1. 结论与槽位对账

基线 2,350 用例全绿，但测试质量债务仍可落到具体文件与行号。本次确认 **16 条 P2 fixed**、**1 条 P2 open（残留生产缺陷，未在本批改）**；其余 24 条槽级名义条数未能从只有计数的源记录映射到独立缺陷，仍留在 open 估算池，不按组名虚构验收。

| 槽 | 名义条数 | 确认 fixed | 确认 open | 未能独立定位 | 说明 |
|---|---:|---:|---:|---:|---|
| S1 atoms | 4 | 1 | 0 | 3 | 发现集中在 `atoms.spec.ts` 的注册顺序耦合；其余 atom 测试已覆盖主要分支 |
| S2 evidence/graph/reasoning | 10 | 3 | 0 | 7 | adapter 降级标记、evidence 类型守卫、adversary 弱断言；另核对 10 组跨两轮项 |
| S3 claim/draft | 6 | 4 | 1 | 1 | 账本元素校验（生产修复）、两处截断断言、账本折叠测试；残留 claim-breadth 重复权项号 |
| S4 figure/ipc/workflow | 8 | 4 | 0 | 4 | legacy v1 制品、验收链、figure-marks 偏移、approval caseId |
| S5 根层/小模块 | 13 | 4 | 0 | 9 | 覆盖度负断言的补正、共享 tmpdir 竞态、写作模式提供者、默认 fetch 路径 |
| **合计** | **41** | **16** | **1** | **24** | 16 fixed 计入 p2-register §8；24 条状态维持估算 open |

## 2. 跨两轮重复的 10 组回源

| # | 源记录点名项 | 当前状态 | 证据 |
|---:|---|---|---|
| 1 | `checker/engine.ts` 空关键词死循环、未知维度/步骤不足静默通过 | fixed（既有提交） | `checker/engine.ts:76-79,132-143,150-153,163-173`；`checker.spec.ts:112-150,227-230` |
| 2 | `reason.ts` 缺 feature 的低分项被过滤后误报全部充分 | fixed（既有提交） | `reason.ts:169-183`；`atoms-reasoning-drafting.spec.ts:33-44` 断言占位名与反馈不出现「全部特征均有充分原文依据」 |
| 3 | `draft-review/findings.ts` `readLedgerRounds` 无元素校验，坏数组折叠抛 TypeError | **fixed（本批 W4-4-S3-01）** | `findings.ts:145-240`；`revision-ledger.spec.ts:74-181,512-517`；`draft-review-atom.spec.ts:538-546` |
| 4 | `figure/approval.ts` 空字符串签名密钥可伪造 HMAC | fixed（既有提交） | `approval.ts:200-210`；`figure-approval.spec.ts:137-142`；本批补 `caseId` 校验案 `figure-approval.spec.ts:87-88` |
| 5 | `claim-refs` 重复权项号被 `Map.set` 静默覆盖 | partial / **残留 open（W4-4-S3-05）** | `element-validator.ts:23-42` 的 `validateClaimTextStructure` 已拦截 `chart` 入口（`chart.ts:559`、`chart-atom.spec.ts:161`）；但 `claim-breadth.ts:179-190` 与 `enablement-report.ts:174` 直接调用 `splitClaimSegments`/`deriveClaimRefs`，重复权项号仍被合并为 1 项并通过 |
| 6 | `graph/domains/shared.ts` `llmNode` 不校验结构化输出 | fixed（既有提交） | `shared.ts:83-88`；`domains.spec.ts:835-865` 覆盖不可解析/围栏 JSON/无 schema 文本 |
| 7 | `graph/checkpoint.ts` 检查点命名空间跨运行覆盖 | fixed（既有提交） | `checkpoint.ts:224-248` 冲突时切换本次运行前缀；`checkpoint.spec.ts:121-137` |
| 8 | `figure/artifact.ts` legacy v1 路径包内零测试 | **fixed（本批 W4-4-S4-01）** | `figure-artifact.spec.ts:178-295` 覆盖 v1 解析、版本分派、形状/摘要拒绝与环境摘要；`artifact.ts:97-395` 相关行由测试覆盖 |
| 9 | `graph/adapter.ts` `__degraded` 布尔标记与 `__degradation` 并存，不进 degraded 摘要 | **fixed（本批 W4-4-S2-01）** | `adapter.ts:183-186` 改走 `markDegraded`；`adapter.spec.ts:149-181`、`manifest.spec.ts:18-32` 断言 `degraded` 汇总 |
| 10 | `graph/engine.ts` 快照隔离未证明 | fixed（既有提交） | `engine.ts:225-230` 每节点 `cloneState`；`engine.spec.ts:252-275` 同超步就地改写不污染兄弟 |

## 3. 本批发现与修复明细

### S1 atoms

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4-S1-01 | `tests/atoms.spec.ts:25`（原仅 `:113`） | `registerBuiltinAtoms()` 只在第 113 行的注册表用例里调用；后续 30+ 行为用例依赖测试声明顺序，单独筛选用例（如 `-t "SearchHandler：有 provider"`）时 `LookupStageHandler('search')` 为 `undefined` 并抛 TypeError | 在模块顶部注册内置原子（与其他 atom spec 一致），保留原重复注册幂等性用例；过滤复跑由失败转为通过 | fixed |

### S2 evidence / graph / reasoning

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4-S2-01 | `src/graph/adapter.ts:183-186`、`tests/graph/adapter.spec.ts:149-181`、`tests/graph/manifest.spec.ts:18-32` | 无 handler/executor 阶段写 `stage__degraded: true`，与文档约定的 `<node>__degradation` 对象标记并存；`result.degraded` 只汇总后者，测试反而钉住 `s1__degraded`，使失败节点对摘要不可见 | 改为 `markDegraded(delta, stage.id, output, 'node_failed', ...)`，与节点失败同形进入 `degraded`；测试断言 `isDegraded`、`result.degraded` 及旧键不存在 | fixed |
| W4-4-S2-02 | `tests/evidence-ledger.spec.ts:207-214` | 公开导出的 `isWorkflowEvidenceSource` 在 core 测试中零直接调用（覆盖率行 `evidence/ledger.ts:56` 未覆盖）；原型键/非字符串边界无防线 | 增加已登记来源、未知来源、`toString` 原型键与 42/null 拒绝用例 | fixed |
| W4-4-S2-03 | `tests/adversary-review.spec.ts:273-291` | 「完整流程」只断言 `toBeDefined()` 与 `0..1` 范围，结论强弱、缺口清单、置信度与摘要全未断言，错误输出或空实现可通过 | 固定具体结果：`argumentStrength`、`missedRejections`、`evidenceGaps`、两条争议法条、`overallConfidence`、`summary` | fixed |

### S3 claim / draft

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4-S3-01 | `src/draft-review/findings.ts:145-240`、`tests/revision-ledger.spec.ts:74-181,512-517`、`tests/draft-review-atom.spec.ts:538-546` | `readLedgerRounds` 仅做 `Array.isArray` 后就按 `DraftReviewLedgerRound[]` 强转；`[null]`、缺 `findings`、`findings` 非数组或坏字段会在 `reconcileDraftReviewLedger` 折叠时抛 TypeError；handler 无防线 | 按轮次/争议点/处置逐项校验字段与枚举并剥除未知字段，非法轮次整轮丢弃；补合法/非法/只含必填字段/混合合法损坏轮次用例与 handler 降级用例 | fixed |
| W4-4-S3-02 | `tests/draft-review-atom.spec.ts:615-640` | 标题声称「配置了上限时按配置截断」，实际只传 `prompt_char_limit: 4000` 断言通过，未断言说明书/权项被截断 | 构造超长说明书与权利要求并捕获提示词，断言尾标记不进入 prompt、正文前缀保留 | fixed |
| W4-4-S3-03 | `tests/claim-breadth-atom.spec.ts:350-371` | 标题声称「显式上限生效」，只断言 `captured.prompt` 已定义；将 prompt 预算写坏或忽略不会失败 | 用超长说明书/权利要求与尾标记验证 `prompt_char_limit` 实际裁掉尾部并保留开头 | fixed |
| W4-4-S3-04 | `tests/draft-quality-ledger.spec.ts:44-58` | 标题说「布尔信号缺失与类型不符分别给出原因」，实则把全过 state 的非缺失行断言为 `passed`，从未断言缺失原因 | 分别断言通过行、缺失信号原因与类型不符原因 | fixed |
| W4-4-S3-05 | `src/claim-breadth.ts:179-191`、`src/element-validator.ts:102-121` | 重复权项号（两条 `1.`）经 `splitClaimSegments` 的 `Map.set` 静默覆盖为 1 项；`claim-breadth` 无 `validateClaimTextStructure` 前置校验，实测重复权项输入仍 `passed: true`，丢失一条权项而模型只判一条 | 本批只记录残留与复现证据（生产缺陷修复需同时覆盖 `claim-breadth`/`enablement-report` 两个直调方，超出测试批）；建议下一批在两处入口先跑结构校验并拒绝重复/跳号 | open |

### S4 figure / ipc / workflow

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4-S4-01 | `tests/figure-artifact.spec.ts:178-295` | `figure/artifact.ts` 的 v1 legacy 解析器/校验器在归属包内零测试（覆盖率 72.28%，`LegacyArtifactError`、`parseLegacyArtifactJson`、`assertLegacyArtifact`、`recomputeLegacyArtifactDigest` 未执行），v1 回归只能靠下游包间接发现 | 增加 v1 合法往返/版本分派、坏 JSON/非对象/未发布版本、12 组形状字段拒绝、`pdir` 禁止、篡改/坏摘要、摘要重算覆盖字段与字体摘要状态用例 | fixed |
| W4-4-S4-02 | `tests/figure-contracts.spec.ts:289-401` | 追加链用例标题称「with and without a parent pointer」，实际所有新增记录都没有 `parentRecordDigest`，父指针正路径未走；父子摘要/caseId/图号不匹配无断言；`parseFigureAcceptanceJson` 坏 JSON 与未知版本、`evidenceDigest` 排除确认回执也无包内用例 | 增加带 `parentRecordDigest` 的改写记录正例；补齐三种 `chain-mismatch`；补解析坏 JSON/版本 2 与 `evidenceDigest` 回执排除/字段敏感用例 | fixed |
| W4-4-S4-03 | `tests/figure-marks.spec.ts:94-109` | 公开导出 `extractNameNumeralPairMatches` 全仓无直接测试，core 覆盖率 `figure-marks.ts:167-169` 的偏移排序未执行；混合括号/裸形的原文顺序契约无防线 | 增加混合写法、重复标号、空文本的匹配与递增偏移断言 | fixed |
| W4-4-S4-04 | `tests/figure-approval.spec.ts:83-92` | 审批 receipt 的 `caseId` 必填校验未测试（覆盖率 `figure/approval.ts:153` 未覆盖）；缺失/空 caseId 的伪造路径无防线 | 增加空串与非字符串 `caseId` 拒绝断言 | fixed |

### S5 根层 / 小模块

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4-S5-01 | `tests/search-coverage.spec.ts:101-110` | 来源多样性用例首条只有 `not.toContain('source-diversity')` 负断言，标题称「URL 缺失未评估」但实际标题前缀 `US123` 提供了来源标识；断言可通过而语义未被钉住 | 改为正断言 `missing` 含 `source-diversity`，并与空标题/坏 URL 的 `notAssessed` 断言区分 | fixed |
| W4-4-S5-02 | `tests/misc-paths-persist.spec.ts:11-21` | 写入失败用例用 `readdirSync(tmpdir())` 全盘扫描 `atomic-fail` 前缀；CI 自托管 runner 共享 `/tmp`，并发 run 产生同名目录时误报（资源竞态） | 在独占 `base` 临时目录内放 `target` 目录并只扫描 `base`，验证 `rename` 失败后无临时文件残留 | fixed |
| W4-4-S5-03 | `tests/stage-writing-skills.spec.ts:4-28` | `withStageWritingSkills` 唯一的单测只覆盖无 provider 路径；追加标题、裁剪、stageId 转发与空白回落只靠调用方间接覆盖 | 补齐 provider 返回文本（含首尾空白与 stageId 记录）、无回调/undefined/空白回落三类用例 | fixed |
| W4-4-S5-04 | `tests/network-fetch.spec.ts:23-48` | 所有用例都注入 `fetchImpl`，生产默认 `globalThis.fetch` 路径（覆盖率 `network-fetch.ts:190`）零运行；默认分支若丢失 signal/init 不会被发现 | 用 `vi.stubGlobal` 桩住全局 fetch，断言 URL、method/body 透传与派生 `AbortSignal`，并在 finally `unstubAllGlobals` | fixed |

## 4. 残留与相邻观察

- **W4-4-S3-05（P2，open）**：重复权项号静默覆盖仍存在于 `claim-breadth` / `enablement-report` 的直调路径；复现探针用两条 `1.` 权项调用 `ClaimBreadthHandler`，返回 `passed: true` 且只产出 1 条 `claim_no: 1` 记录。`chart` 通路已有 `validateClaimTextStructure` 防线。
- `extractNameNumeralPairMatches` 返回的 `offset` 实际是正则匹配起点（可包含「与」「位于」等引入词），与其「名称/标号对的起始偏移」措辞略有歧义；现有消费方只用于排序，本批新增测试只钉住排序与位置递增，未改生产语义（P3 观察）。
- `checker/engine.ts` 在 patent-core 单包覆盖率只有 76.2%，原因是其余 checkType/规则族在 `patent-rule` 包的 checker 用例中执行；`w2-core.md` 点名的空关键词、未知维度、不足三步均已由 `checker.spec.ts` 防御，不重复计为新缺陷。
- 部分既有测试已由下游包覆盖（如 `figure/acceptance` 链的负例在 `patent-tools`、`technicalProblemCheck` 经规则检查间接覆盖）；本批只补核心包归属测试缺口，不把跨包重复用例当新增缺陷计数。

## 5. 修改文件清单

生产代码（仅两处源记录点名项的最小修复）：

- `packages/patent/patent-core/src/draft-review/findings.ts`
- `packages/patent/patent-core/src/graph/adapter.ts`

测试：

- `packages/patent/patent-core/tests/adversary-review.spec.ts`
- `packages/patent/patent-core/tests/atoms.spec.ts`
- `packages/patent/patent-core/tests/claim-breadth-atom.spec.ts`
- `packages/patent/patent-core/tests/draft-quality-ledger.spec.ts`
- `packages/patent/patent-core/tests/draft-review-atom.spec.ts`
- `packages/patent/patent-core/tests/evidence-ledger.spec.ts`
- `packages/patent/patent-core/tests/figure-approval.spec.ts`
- `packages/patent/patent-core/tests/figure-artifact.spec.ts`
- `packages/patent/patent-core/tests/figure-contracts.spec.ts`
- `packages/patent/patent-core/tests/figure-marks.spec.ts`
- `packages/patent/patent-core/tests/graph/adapter.spec.ts`
- `packages/patent/patent-core/tests/graph/manifest.spec.ts`
- `packages/patent/patent-core/tests/misc-paths-persist.spec.ts`
- `packages/patent/patent-core/tests/network-fetch.spec.ts`
- `packages/patent/patent-core/tests/revision-ledger.spec.ts`
- `packages/patent/patent-core/tests/search-coverage.spec.ts`
- `packages/patent/patent-core/tests/stage-writing-skills.spec.ts`

报告与台账：

- `reports/patent-quality-w4-4-recheck.md`
- `reports/patent-quality-p2-register.md`

## 6. 验证

- 定向 spec：16 个首轮改动相关 spec 共 366 用例通过；`adversary-review.spec.ts` 41 用例通过；`network-fetch.spec.ts` 26 用例通过。
- 整包：`pnpm exec vitest run packages/patent/patent-core` → 123 Test Files、2,378 Tests 全部通过。
- 修改源码文件覆盖率：`draft-review/findings.ts` 与 `graph/adapter.ts` 用相关 spec 跑 coverage，语句/分支/函数/行均 100%（213/213 statements、196/196 branches、33/33 functions、173/173 lines）。
- 过滤隔离复跑：`pnpm exec vitest run packages/patent/patent-core/tests/atoms.spec.ts -t "SearchHandler：有 provider"` 通过（修复前 TypeError）。
- `pnpm run typecheck` → 5 gates passed。
- `pnpm run lint` → 通过（首轮发现新增 `network-fetch` 用例 `String(input)` 触发 `no-base-to-string`，改为保留原始 `input` 后复跑通过）。
- `pnpm run test:docs` → 31 passed、0 failed（首轮因报告内提交哈希被 repository references 门禁拒绝，移除哈希后复跑通过）。

## 7. 对台账的影响

- 16 条确认 fixed（W4-4-S1-01、S2-01/02/03、S3-01/02/03/04、S4-01/02/03/04、S5-01/02/03/04），按「一条具体确认缺陷计 1」口径扣减。
- 1 条确认 open（W4-4-S3-05）保留在 open；24 条槽级名义条数未能独立定位，仍保留在 open 估算池。
- p2-register §8：已修/已闭合 69 → 85，仍 open（估算）411 → 395。
