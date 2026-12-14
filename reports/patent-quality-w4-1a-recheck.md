# W4-1a 回源核对（PDIR 与验收）

- 日期：2026-12-14
- 基线：`origin/master`（2026-12-14）
- 范围：原第 24 批的 `G-W5R1-S1`（10 条）与 `G-W5R2-U1`（4 条），共 14 条
- 方法：逐条在当前树上核对代码与测试，不以注释承诺为准；抽样复跑核对证据

## 1. 结论

- `G-W5R1-S1` 10 条**全部 fixed**（W5 修复轮与后续提交已覆盖）。
- `G-W5R2-U1` 1 条 fixed、**3 条 open**，且都属于测试质量：临时目录清理、`expectation` 断言强度、摘要冻结值。
- W4-1a 实际剩余 3 条，可作为一个约半天的测试 PR，不必再按原 14 条派单。

## 2. 逐条状态

### 2.1 S1 `pdir` 与 figure 外围（10 条）

| 编号 | 发现 | 状态 | 证据 |
|---|---|---|---|
| W4-1a-01 | `artifact-build` 的 `ready` 不预言可交付 | fixed | `pdir/artifact-build.ts:76-91` 与 `resolveSolver` 同源；`mechanical.structure` 无 provider、不在 Graphviz 来源表，恒为 `ready:false`；spec：`figure-pdir-artifact-build.spec.ts`「reports solver readiness…」 |
| W4-1a-02 | 证据供给不更新 `document.sources` | fixed | `pdir/evidence-supply.ts:143,176-190` 挂回后合并来源；同引用异摘要仍 fail loud；spec：「lists the specification source on the PDIR document」 |
| W4-1a-03 | `mechanical.structure` 视图 id 不去重 | fixed | `pdir/electrical-mechanical.ts:765-775` 按视图名 `Set` 去重并在输入阶段拒绝；spec：`figure-pdir-electrical-mechanical.spec.ts:513` |
| W4-1a-04 | 制品层裸 map 查找不接受类型别名 | fixed | `pdir/artifact-build.ts:102-108`、`pdir/compile.ts:103-108` 先 `resolveDrawingType` 归一；spec：「accepts a registered alias for the library type id」 |
| W4-1a-05 | 库边界 `sourceRef`/`filename` 未限根 | fixed | `pdir/artifact-build.ts:118-124,400,405` 两处均经 `resolveConfinedPath`；工具侧另有主干校验；spec：「confines the specification source and the delivery filename to their roots」 |
| W4-1a-06 | hierarchy 环上节点被静默丢弃 | fixed | `pdir/software-system.ts:503-509` 连不到根的组件抛 `invalid-pdir`；`solver/providers/graphviz-dot.ts:202-204` 同判；`hierarchy-check.ts:116-118` 环边记 warning；spec：`figure-pdir-software-system.spec.ts:375` |
| W4-1a-07 | `delivery-review` 的 `advisory` 无执行者 | fixed | `figure/delivery-review.ts:84-105` 产出 advisory；`tool/verify-patent-figure.ts:469-491` 降为提示、阻断才 `failed`；`review/figure-findings.ts:120-138` 映射为 `info`；spec：`figure-form-findings.spec.ts:124` |
| W4-1a-08 | 验收记录不含交付/合规结论 | fixed | `figure/acceptance.ts:56-61,356-363` 增加并写入 `deliveryReview`/`compliance`；`verify-patent-figure.ts:429,465-502` 未给证据时记 `not_assessed`；spec：`figure-acceptance.spec.ts:616` |
| W4-1a-09 | 视图/标注证据用案件级回退冒充命中 | fixed | `pdir/evidence-supply.ts:102-148,157-163` 借用证据生成 `not-assessed` advisory 事项；spec：「records a case-level evidence fallback instead of reporting it as a hit」 |
| W4-1a-10 | `chain.checkedSvgSha256` 填了从未发生的复核哈希 | fixed | `pdir/artifact-build.ts:373-378,441` 交付前对 `svgText` 实跑 `checkFigureRendering`，`checkedSvgSha256` 取被扫描字节；spec 断言 `built.renderCheck` 与哈希一致 |

### 2.2 U1 `figure-pdir-*` 测试轮（4 条）

| 编号 | 发现 | 状态 | 证据 |
|---|---|---|---|
| W4-1a-11 | `electrical-mechanical` 三处 reader/schema 边界零覆盖 | fixed | `figure-pdir-electrical-mechanical.spec.ts:862-866` 用 1/12/0 边界值断言具体文案；源码共用 `PLOT_TICK_COUNT_MIN/MAX`、`SECTION_TEETH_MIN` |
| W4-1a-12 | `artifact-build` 3 个临时目录与 2 个固定 `/tmp` 路径未清理 | open | `figure-pdir-artifact-build.spec.ts:524-525,548-549,564-565` 的 `mkdtempSync` 无 try/finally；`:396,424` 仍用固定 `/tmp/unused`；文件无 `afterEach` 兜底 |
| W4-1a-13 | `expectation` 排序/去重只断格式 | open | `figure-pdir-expectation.spec.ts:395-396,406` 只断 64 位十六进制，未断言「交换视图顺序摘要不变」 |
| W4-1a-14 | `digest` 13 处摘要无冻结值 | open | `figure-pdir-digest.spec.ts:167-174,298-337` 只有形状正则与自洽比较，无冻结摘要字面量 |

## 3. W4-1a 剩余范围（已由 W4-1a 测试 PR 完成）

只做 W4-1a-12/13/14 三条，一个 PR：

1. `figure-pdir-artifact-build.spec.ts`：未管理的 `mkdtempSync` 与固定 `/tmp/unused` 改为统一 `makeTempDir` + `afterEach` 清理。
2. `figure-pdir-expectation.spec.ts`：用 `caseSourceDigest` 断言来源清单反序摘要相等、重复引用去重后与单份一致，并以改动摘要作反证（`figureSourceDigest` 含 payload，不能单独证明来源排序）。
3. `figure-pdir-digest.spec.ts`：冻结案件语义、案件来源与 12 个已登记图型各自的单图摘要；`mechanical.structure` 改用相对路径的等价输入（见 §4 第 3 条）。

## 4. 相邻但不在本批

- S1-12「未注册视图标注仍静默回退」是相邻的独立 P2，不在本次 10 条内，留在后续批次。
- advisory 目前以 `PdirIssue` 侧信道表达，证据数组本身没有「借用」标记；这是 S1-09 修复的已知残余，未列入本批。
- `mechanical.structure` 的 payload 原样保留输入的 `model_path`；corpus 输入在测试中展开为检出的绝对路径，导致 `figureSourceDigest` 随机器路径变化（CI 与本地不同）。冻结用例改用相对路径输入；该路径敏感行为登记为新的 P2，待并裁决按「输入路径不进入摘要」或「归一为相对路径」处理。

## 5. 对台账的影响

- `G-W5R1-S1` 的 10 条从 open 转为 fixed。
- `G-W5R2-U1` 4 条全部闭合（回源 1 条 + W4-1a 测试 PR 3 条）。
- p2-register §8：已修 58 → 69 → 72，仍 open 估算 422 → 411 → 408。
