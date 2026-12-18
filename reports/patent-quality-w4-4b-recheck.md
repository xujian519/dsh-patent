# W4-4b 回源核对（patent-core 测试质量剩余 24 条）

- 日期：2026-12-18
- 基线：`origin/master`（2026-12-18）
- 范围：`G-W2R2-S1..S5` 五个测试质量槽在 W4-4 回源后剩余的 24 条槽级名义计数（S1 3、S2 7、S3 1、S4 4、S5 9）
- 方法：逐槽对照 `packages/patent/patent-core/src` 与 `tests` 的实际行为，把每条名义计数映射到一个可复现的具体缺陷（弱断言、覆盖错觉、未触达分支、固化为期望的错误行为、替身不校验入参、计时/时序不可证），修复并补测试；源记录只有槽级计数，本文件使用自编号 `W4-4b-Sx-NN`，与 `reports/patent-quality-w4-4-recheck.md` 的 `W4-4-Sx-NN` 区分

## 1. 结论与槽位对账

24 条全部映射到独立缺陷并修复（**24/24 fixed、0 open**）。与 W4-4 的 16 条 fixed 及 #1234 修复的 `W4-4-S3-05` 合并后，`G-W2R2-*` 41 条槽级名义计数 41/41 全部闭合；issue #1230 指出的 §8「37 open」与逐项统计差 1 条（S3-05）也随之对齐。

| 槽 | 名义条数 | W4-4 fixed | #1234 fixed | W4-4b fixed | 剩余 open | 说明 |
|---|---:|---:|---:|---:|---:|---|
| S1 atoms | 4 | 1 | 0 | 3 | 0 | 前后对比格式化、模型调用前降级、特征派生提示词 |
| S2 evidence/graph/reasoning | 10 | 3 | 0 | 7 | 0 | 检查点选项与超步、fastFail 计数、跨重试超时、冲突正路径、旧键摘要、综合评分与结果截断 |
| S3 claim/draft | 6 | 4 | 1 | 1 | 0 | PFIE 四元组与特征数组的提示词参考输入；S3-05 重复权项号已由 #1234 闭合 |
| S4 figure/ipc/workflow | 8 | 4 | 0 | 4 | 0 | TRIZ 非对象条目、附图摘要稳定性、IPC 创造性重点、重复理由首条 |
| S5 根层/小模块 | 13 | 4 | 0 | 9 | 0 | fetch 中止/重试时序/retry-after、PFIE 回退、assistant 消息字段、finish code、黑板序列化与锁定引用、skipKey |
| **合计** | **41** | **16** | **1** | **24** | **0** | 全部具名到独立缺陷并闭合 |

## 2. 与既有回源的去重

- W4-4 的 16 条 fixed 与本次 24 条不重叠：本次对象是 W4-4 §1 中「未能独立定位」的 24 条槽级名义计数，逐条落到具体测试与生产位置。
- `W4-4-S3-05`（claim-breadth / enablement-report 重复权项号）已由 #1234 修复：`src/atoms/handlers/builtin/claim-breadth.ts` 与 `enablement-report.ts` 两个直调入口先经 `quote-stage.ts` 的 `validateClaimTextStructure` 拒绝重复/跳号；本批不再重复计数，S3-01 只覆盖 `claim-strategy.ts` 的参考输入提示词。
- 本批修改的 21 个测试文件中，`network-fetch.spec.ts`、`claim-breadth-atom.spec.ts`、`enablement-report-atom.spec.ts`、`figure-artifact.spec.ts`、`adversary-review.spec.ts` 在 W4-4 中已有其他用例修复，但本批新增/改写的用例针对独立缺陷，未改写 W4-4 已闭合断言。

## 3. 本批发现与修复明细

### S1 atoms

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4b-S1-01 | `tests/atoms-search-novelty.spec.ts:377-393` | `compare` 的 prior_art 缺 title/snippet 用例只返回 JSON，未捕获 prompt 也未断言输出；`formatPriorArt` 输出 `undefined`、丢掉 URL 或返回空 `claim_chart` 都能通过（`src/atoms/handlers/builtin/llm.ts:85-91`、`compare.ts:90,101`） | 捕获 `callLLM` 的 prompt，断言含 `[1] 未命名 (https://example.com/d1)` 且不含 `undefined`；对 `claim_chart` 做精确对象断言并断言 `diff_features` 为 `[]` | fixed |
| W4-4b-S1-02 | `tests/claim-breadth-atom.spec.ts:390-406` | 阶段参数非法用例只断言返回错误，未证明「在调用模型前降级」；若实现先调用模型再降级，测试仍通过，且降级后残留 `claim_breadth_passed` 也不会被发现 | provider 计数器断言 `calls === 0`，`_error` 含 `temperature`，且 `claim_breadth_passed` 未定义 | fixed |
| W4-4b-S1-03 | `tests/enablement-report-atom.spec.ts:153-176` | 「从属权利要求不进入特征派生；无编号权利要求按第 1 项处理」只断言 `passed` 与记录数 2；从属权项 `C2F*` 是否混入 prompt、独立权项特征顺序与文本是否正确都未断言（`enablement-report.ts:144,173`） | 拆 numbered/unnumbered 两次执行：numbered 断言 `feature_id` 为 `['C1F1','C1F2']`、`feature` 为 `['包括壳体','所述壳体内设有弹簧']`，捕获 prompt 含 `【独立权利要求特征】` 且不含 `C2F`；unnumbered 断言派生 id 仍为 `['C1F1','C1F2']` | fixed |

### S2 evidence / graph / reasoning

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4b-S2-01 | `tests/graph/checkpoint-cases.spec.ts:37-73` | `runGraphWithCheckpoints` 用例的 fake 忽略 options 且 step 恒为 0，只断言 `completed` 与 `checkpointId === undefined`；选项透传、超步 `onSuperStepStart` 写检查点、同名运行第二次切换前缀都未断言（`src/graph/checkpoint.ts:192-215`） | 记录 fake 收到的 `{provider, failFast, signal}`；在超步回调触发 `onSuperStepStart`，断言返回 `checkpointId === 'g-0'` 且 `store.load('g-0')` 的 graphId/stepIndex/state/activeNodes；第二次运行断言前缀匹配 `/^g-r[^-]+-0$/`、store 共 2 条、旧 `g-0` 仍在且状态不变 | fixed |
| W4-4b-S2-02 | `tests/graph/node-policy-cases.spec.ts:8-17` | 重试间隔越过总时长用例未统计 fastFail 调用次数，超时后多试一轮也能通过 | 计数并断言 `calls === 1` | fixed |
| W4-4b-S2-03 | `tests/graph/node-policy.spec.ts:39-66` | 原用例以真实 `setTimeout(50)` 和 30ms 超时实计时，在 CI 负载下可能抖动；且首次即挂起，不覆盖「重试后跨总超时」截断 | 改用 fake timers：首次抛错、二次挂起；断言 0ms 时 calls=1，+10ms（退避后）calls=2，+89ms 未 settle，+1ms settle 且 error 含 `超时`、calls 仍为 2 | fixed |
| W4-4b-S2-04 | `tests/evidence-coverage.spec.ts:64-107` | `ConflictDetector` 只测缺失证据与无 sourceUri 的空结果；正路径的 `claim` 冲突与同源 `source` 冲突从未触发，类型或字段被改坏仍通过（`src/evidence/conflict.ts:26`） | 补 c2 的 claim 冲突（supporting s3 / contradicting s4，无 sourceUri）断言 `type: 'claim'` 及 subject/supportingIds/contradictingIds；补同源 sharedSource 的 s5/s6 同时产出 `['claim','source']` 并断言 source 冲突字段 | fixed |
| W4-4b-S2-05 | `tests/adversary-review.spec.ts:336-343` | 旧 `final_draft` 兼容用例只断言 `toBeDefined`；输出退化成「未提供最终草稿 / 未评估」空报告仍通过 | 断言报告含 `关键词覆盖率`、不含 `未提供最终草稿` 与 `未评估`，且 `adversary_review_passed` 为 true（`adversary/review.ts:87-97`） | fixed |
| W4-4b-S2-06 | `tests/evidence-engine.spec.ts:603-631` | 综合评分截断用例只断言 `overallScore <= 1.0` 且包在 `toBeTruthy()` 里，负分或清零实现也能通过；截断行为未被直接调用钉住 | 断言 `> 0` 且 `<= 1`；直接调 `computeOverallScore`，三性 score 1 加 `credibilityScore: 0.95` 时结果恰为 1（`evidence/judgment.ts:246-273`） | fixed |
| W4-4b-S2-07 | `tests/evidence.spec.ts:54-66` | 结果超长截断只断言 `(length ?? 0) <= 2000` 后 `toBeTruthy()`；截断为零长度或未写入 `resultText` 都通过 | 精确断言 `resultText` 为 `'x'.repeat(2000)`（`evidence/protocol.ts:88,110` 的 slice 上限） | fixed |

### S3 claim / draft

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4b-S3-01 | `tests/claim-strategy-atom.spec.ts:261-295` | 「PFIE 四元组与特征数组分别作为模型参考输入」只断言输出含 `"F1"`，从未捕获 prompt；四元组与特征数组是否真的进入、是否互斥、`source_feature_id` 是否贯通到输出都无从验证（`claim-strategy.ts:663,713`） | 捕获两次执行的 prompt：triples+features 时断言含 `【PFIE 参考】` 与 `\"problem\": \"加热不均\"`（`dataBlock` 二次 JSON 转义形态）、不含 features 数组；仅 features 时断言含 `特有四元组外特征`、不含 `\"problem\"`；`optional_features` 输出含 `"source_feature_id":"f2"` | fixed |

### S4 figure / ipc / workflow

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4b-S4-01 | `src/triz/analysis.ts:224-232`、`tests/triz/analysis.spec.ts:175-200` | `parameter_gaps` 中的非对象条目被 `continue` 静默丢弃，既不入缺口也不进 `unmapped`；调用方无法区分模型输出畸形与无缺口，与矛盾条目已记账的口径不一致 | 改为 `.entries()` 遍历，非对象条目写入 `unmapped`：statement 为 `第 ${index + 1} 条参数缺口`、reason 为 `条目不是对象`；测试断言 reason 数组含该原因且 `unmapped[3]` 精确匹配 | fixed |
| W4-4b-S4-02 | `tests/figure-artifact.spec.ts:163-173` | 相同 `componentId` 的 `legacySemanticDigest` 稳定性用例只断言摘要为 64 位 hex；未断言摘要等于 `contentDigest` 重算值，也未断言输入顺序反转时摘要不变（`figure/artifact.ts:238`） | 断言 `digest` 匹配 `/^[0-9a-f]{64}$/`、等于 `contentDigest({ inputSha256, numerals })`，并断言反转组件数组后摘要不同 | fixed |
| W4-4b-S4-03 | `tests/ipc-classifier.spec.ts:66-73` | `noveltyImplications` 只断言存在、长度在 1..3；分类器返回任意三个字符串都通过 | 断言等于 `getIpcDomain('G')!.inventivenessFocus.slice(0, 3)` | fixed |
| W4-4b-S4-04 | `tests/plan-compiler.spec.ts:269-282` | 重复理由只保留首条用例的两条 grounds 同 id 同 label，无法区分保留首条还是末条，也未钉住输出只含 `id/label/disposition`（`plan-compiler.ts:129`） | 手写两条同 id `novelty`、label 分别为 `首条新颖性`/`次条新颖性` 的 grounds，断言 `selection.grounds` 精确为 `[{ id: 'novelty', label: '首条新颖性', disposition: 'analyzed' }]` | fixed |

### S5 根层 / 小模块

| 编号 | 位置 | 症状与影响 | 修法 | 状态 |
|---|---|---|---|---|
| W4-4b-S5-01 | `tests/network-fetch.spec.ts:89-105` | `options.signal` 缺省时以 `init.signal` 作父信号的用例只断言 `res.ok`；abort 被忽略或 `network_abort` 映射丢失仍通过（`network-fetch.ts:65,70,110`） | 挂起 fetch 并监听 `init.signal` 的 abort，随后 `controller.abort()`；断言 rejects `{ name: 'NetworkFetchError', code: 'network_abort' }` 且传入 fetch 的 `seenSignal.aborted` 为 true | fixed |
| W4-4b-S5-02 | `tests/network-fetch.spec.ts:106-129` | POST 用例未开启 retry 配置也未统计调用次数；实现无条件重试 POST 仍通过（`network-fetch.ts:61-64` 只认 `retryOnPost`） | `maxRetries: 2` 下断言 `postCalls === 1`；`retryOnPost: true` 下断言首次失败后重试且 `calls === 2`、`res.ok` true | fixed |
| W4-4b-S5-03 | `tests/network-fetch.spec.ts:24-59,253-316,356-379` | 六个 retry-after/指数退避用例使用真实计时（10~100ms）且只断言 `ok`；等待时长、调用次数、retry-after 解析与 0ms/HTTP-date 分支均未断言，`parseRetryAfterHeader` 公开导出但零直接测试（`network-fetch.ts:249-274`） | 新增 fake-timers `retryTiming` helper（固定 `Math.random` 消除 jitter，推进时间并返回 `waited/calls/ok`），六个用例改为精确 `toEqual({ waited, calls: 2, ok: true })`（10/100/0/100/5000/100ms）；新增 `parseRetryAfterHeader` describe 覆盖 delta-seconds、0、空白、小数、非法值、null/undefined 与 fake clock 下未来/过去 HTTP-date | fixed |
| W4-4b-S5-04 | `tests/keywords-pfie.spec.ts:60-89` | 标题宣称「没有可渲染条目时回退文本输入」，实际只执行了可渲染 PFIE 的一支；回退分支与 `发明认知：`、标量字段过滤无断言（`search.ts:359-380,407-431`） | 首执行补负断言（不含 `发明认知：`/`42`/`交底书正文`）；追加第二次 execute（仅非法条目 + `source_text`），断言 prompt 切到 `【分析结果】`、含 `交底书正文`、不含 `【PFIE 分析结果】` | fixed |
| W4-4b-S5-05 | `tests/misc-model-port.spec.ts:5-21` | assistant 消息转换只断言 `role`；content 数组与 source 元数据（provider/model）丢失或错挂仍通过（`model-port.ts:89-99` 调 `createAssistantMessage`） | 断言 `messages[0].content` 为 `[{ type: 'text', text: '答' }]`、`source` 为 `{ kind: 'model', provider: 'p', model: 'm' }`（`llm/message.ts:286-297`） | fixed |
| W4-4b-S5-06 | `tests/model-port.spec.ts:157-177` | `mapChunks failure code preservation` 只覆盖 `finish.kind === 'error'`；`aborted` 分支抛错保留 `failure.code` 未测（`model-port.ts:134-143`，`FinishReasonMap` 两者都带 `failure`） | 新增 aborted finish 用例，断言 rejects `toMatchObject({ message: 'cancelled', code: 'setup_required' })` | fixed |
| W4-4b-S5-07 | `tests/misc-reasoning-checker.spec.ts:77-102` | `FactBlackboard.fromJSON` 往返用例只断言 technicalField、articleJudgments、locked、confirmedRules 与 chains/constraints 长度；caseId/caseType/createdAt/updatedAt 与 facts 内容未断言（`fact-blackboard.ts:368-417`） | 补断言恢复出的 `caseId: 'c2'`、`caseType: 't2'`、`createdAt: 'T3'`、`updatedAt: 'T4'` 与 `allFacts()` 精确相等 | fixed |
| W4-4b-S5-08 | `tests/misc-reasoning-checker.spec.ts:104-154` | 锁定用例只演示入参对象与 getter 返回的 rule/judgment/chain/confirmed 引用不能改内部；facts 未覆盖，锁定后 `addFact`/`discardFact` 拒绝变更也未断言（`fact-blackboard.ts:177-223`） | 加入带 `tags: ['原标签']` 的 fact，锁定后改写入参对象、`getFact`/`allFacts`/`activeFacts` 返回的 content 与 tags 数组，断言内部仍为 `原事实`/`['原标签']`；断言 `addFact` 与 `discardFact` 抛 `factBlackboard: attempt to mutate a locked blackboard` | fixed |
| W4-4b-S5-09 | `tests/atoms-registry-state.spec.ts:25-29` | `collectStateText` 的 skipKey 用例只测全部键被过滤为空串；filter 把所有键都过滤掉仍通过（`handler.ts:87-99`） | 补 `{ a: 'text', b: 'keep' }` 只跳 `a` 的断言，结果为 `## b\nkeep` | fixed |

## 4. 残留与相邻观察

- 本批 24 条全部 fixed，无 open 残留；与 W4-4 的 16 条及 #1234 的 1 条合并后 `G-W2R2-*` 41 条为 0 open。
- 相邻观察（测试质量 P3 候选，本批不计入 24 条）：
  - `tests/graph/domains-cases.spec.ts:120-127`：prompt 兜底分支只断言非空，未核对占位文本与数据字段。
  - `tests/claim-draft-atom.spec.ts:148-160`：`draft_claims_result.strategy` 只断言存在，未断言 `tech_domain`/`prior_art_text` 等输入是否透传。
  - `tests/prior-art-filter-atom.spec.ts:328-336`：Wayback 日期用例未断言解析后的日期值。
  - `tests/enablement-report-atom.spec.ts:165-197`：附图证据去重与恒真断言（非本次改动区块）。
  - `tests/workflow/plan-digest.spec.ts:4-8`、`tests/triz/extract.spec.ts:46-51`：仍存在宽泛断言，留待后续测试质量批次。
- 行为变化提示：`src/triz/analysis.ts` 的 `parameter_gaps` 非对象条目由静默跳过改为记入 `unmapped`；这是对模型畸形输出的可观测修复，调用方拿到的 `unmapped` 可能多一条 `reason: '条目不是对象'` 的记录。

## 5. 修改文件清单

生产代码：

- `packages/patent/patent-core/src/triz/analysis.ts`

测试（21 个）：

- `packages/patent/patent-core/tests/adversary-review.spec.ts`
- `packages/patent/patent-core/tests/atoms-registry-state.spec.ts`
- `packages/patent/patent-core/tests/atoms-search-novelty.spec.ts`
- `packages/patent/patent-core/tests/claim-breadth-atom.spec.ts`
- `packages/patent/patent-core/tests/claim-strategy-atom.spec.ts`
- `packages/patent/patent-core/tests/enablement-report-atom.spec.ts`
- `packages/patent/patent-core/tests/evidence-coverage.spec.ts`
- `packages/patent/patent-core/tests/evidence-engine.spec.ts`
- `packages/patent/patent-core/tests/evidence.spec.ts`
- `packages/patent/patent-core/tests/figure-artifact.spec.ts`
- `packages/patent/patent-core/tests/graph/checkpoint-cases.spec.ts`
- `packages/patent/patent-core/tests/graph/node-policy-cases.spec.ts`
- `packages/patent/patent-core/tests/graph/node-policy.spec.ts`
- `packages/patent/patent-core/tests/ipc-classifier.spec.ts`
- `packages/patent/patent-core/tests/keywords-pfie.spec.ts`
- `packages/patent/patent-core/tests/misc-model-port.spec.ts`
- `packages/patent/patent-core/tests/misc-reasoning-checker.spec.ts`
- `packages/patent/patent-core/tests/model-port.spec.ts`
- `packages/patent/patent-core/tests/network-fetch.spec.ts`
- `packages/patent/patent-core/tests/plan-compiler.spec.ts`
- `packages/patent/patent-core/tests/triz/analysis.spec.ts`

报告与台账：

- `reports/patent-quality-w4-4b-recheck.md`
- `reports/patent-quality-p2-register.md`

## 6. 验证

- 整包：`pnpm exec vitest run packages/patent/patent-core` → 125 Test Files、2,406 Tests 全部通过。
- 定向修正：`tests/claim-strategy-atom.spec.ts` 首轮断言未考虑 `dataBlock` 对字符串的二次 JSON 转义，改为匹配 `\"problem\": \"加热不均\"` 后复跑通过。
- `pnpm run typecheck` → 5 gates passed（首轮 `checkpoint-cases.spec.ts` 记录数组的 `signal` 在 `exactOptionalPropertyTypes` 下需显式含 `undefined`，修正后复跑通过）。
- `pnpm run lint` → 0 warnings、0 errors（首轮 `misc-reasoning-checker.spec.ts` 两处 `expect(() => voidCall())` 触发 `no-confusing-void-expression`，改为带花括号的箭头函数后复跑通过）。
- `pnpm run duplication` → 0 clones。
- `pnpm run test:docs` → 31 passed、0 failed。
- `pnpm run build:check` → 2 gates passed。

## 7. 对台账的影响

- 24 条确认 fixed（W4-4b-S1-01..03、S2-01..07、S3-01、S4-01..04、S5-01..09），按「一条具体确认缺陷计 1」口径扣减。
- `G-W2R2-*` 41 条至此全部闭合：W4-4 fixed 16 条、#1234 修复 `W4-4-S3-05` 1 条、W4-4b fixed 24 条；此前 §8 计数差（37 open 与逐项统计差 1）由 S3-05 闭合对齐。
- p2-register §5：S1..S5 五行改为全部 fixed 并注明回源构成；§6 第 25 批改为 41 条全部闭合；§8：已修/已闭合 445 → 469，仍 open（估算）35 → 11。
- 剩余 open（估算）11 条 = deferred 4（CAL-S2-010、W2-S1-012、W2-S3-010、W2-S5-009）+ wontfix 3（CAL-S4-007、W2-S1-007、W2-S4-001）+ 登记 4（S12-05、S12-07、S12-08、S12-11）。
