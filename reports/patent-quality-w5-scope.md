# W5 范围与派单口径：`patent-tools` 后半

基线 commit：`c55fe9e214`。分支 `audit/patent-quality`。
本文件是 W5 的执行清单，派单前先落盘；审阅结果另写 `reports/patent-quality-w5-tools.md`。

## 1. 定位

W4 已深审 `patent-tools` 的入口层、规则 YAML、PDF 通道、`atoms`、`review`、`tool/internal`、`figure` 契约层与渲染后端，并对 `tool/*.ts` 的 77 个文件做了分诊（未深审）。W5 收口：

1. `figure/` 剩余 63 文件 / 19,748 行：`pdir`、`solver`、`annotation`、四种图种、提交页、`render-check-*`、`acceptance` / `compliance` / `delivery-review`。
2. `tool/*.ts` 72 文件 / 23,744 行（扣除 W4 已审的 5 个 PDF 文件）。

合计 **135 文件 / 43,492 行**。差距说明：计划文档写「figure 后半 122 文件、35k」，实测 `figure` 全量为 122 文件 / 35,213 行，W4 覆盖 59 文件 / 15,465 行（含 W4 修复过的 `verification.ts`、`figure-description.ts`、`svg-viewport.ts`），余量即上表；`tool/` 计划写「其余」未给数字，本文件按实测固定。

## 2. 源码轮（7 槽并行）

单槽上限沿用实测口径：≤40 文件且 ≤8,000 行。W5 总量超过 5 槽上限，按模块边界拆为 7 槽；`pdir` 的 16 个文件不再拆分（同一 schema 与 shared 的耦合只有在同一上下文里才判得准）。

### S1 `pdir` 与 figure 外围（25 文件 / 7,442 行）

| 文件 | 行 |
|---|---:|
| src/figure/pdir.ts | 85 |
| src/figure/pdir/artifact-build.ts | 408 |
| src/figure/pdir/appearance-escape.ts | 447 |
| src/figure/pdir/compile.ts | 337 |
| src/figure/pdir/electrical-mechanical.ts | 1,001 |
| src/figure/pdir/evidence-supply.ts | 193 |
| src/figure/pdir/expectation.ts | 282 |
| src/figure/pdir/geometry.ts | 354 |
| src/figure/pdir/index.ts | 146 |
| src/figure/pdir/payload.ts | 241 |
| src/figure/pdir/payload-appearance.ts | 71 |
| src/figure/pdir/payload-electrical-mechanical.ts | 513 |
| src/figure/pdir/payload-escape-hatch.ts | 56 |
| src/figure/pdir/project.ts | 192 |
| src/figure/pdir/schema.ts | 266 |
| src/figure/pdir/shared.ts | 680 |
| src/figure/pdir/software-system.ts | 697 |
| src/figure/index.ts | 357 |
| src/figure/acceptance.ts | 392 |
| src/figure/compliance.ts | 248 |
| src/figure/delivery-review.ts | 169 |
| src/figure/image-capability.ts | 79 |
| src/figure/raster-input.ts | 29 |
| src/figure/figure-caption.ts | 42 |
| src/figure/style-io.ts | 157 |

重点：`pdir` 的 schema 与 `shared` 是否对同一字段做两套判定；`compile` 的「至少一张附图」是否可被空 `payload` 绕过；`appearance-escape` 与 `payload-escape-hatch` 的逃生舱是否绕过必需检查；`electrical-mechanical` / `software-system` 的领域校验是否覆盖全部必填项；`acceptance` / `delivery-review` / `compliance` 三处是否重复判定或互相抵消；`index.ts` 的导出面是否有幽灵工具。

### S2 `solver` 与 `annotation`（26 文件 / 5,112 行）

| 文件 | 行 |
|---|---:|
| src/figure/solver/anchors.ts | 131 |
| src/figure/solver/annotation.ts | 196 |
| src/figure/solver/contracts.ts | 69 |
| src/figure/solver/graphviz.ts | 81 |
| src/figure/solver/index.ts | 102 |
| src/figure/solver/leader.ts | 668 |
| src/figure/solver/solve.ts | 69 |
| src/figure/solver/terminal.ts | 482 |
| src/figure/solver/validate.ts | 225 |
| src/figure/solver/providers/appearance.ts | 88 |
| src/figure/solver/providers/circuit.ts | 77 |
| src/figure/solver/providers/common.ts | 384 |
| src/figure/solver/providers/freecad.ts | 134 |
| src/figure/solver/providers/graphviz.ts | 296 |
| src/figure/solver/providers/graphviz-dot.ts | 206 |
| src/figure/solver/providers/index.ts | 51 |
| src/figure/solver/providers/plot.ts | 46 |
| src/figure/solver/providers/section.ts | 100 |
| src/figure/solver/providers/sequence.ts | 72 |
| src/figure/annotation/artifact.ts | 114 |
| src/figure/annotation/bridge.ts | 467 |
| src/figure/annotation/coordinates.ts | 202 |
| src/figure/annotation/index.ts | 47 |
| src/figure/annotation/render.ts | 212 |
| src/figure/annotation/spec-link.ts | 141 |
| src/figure/annotation-check.ts | 452 |

重点：`solve` / `validate` 是否在无解时返回「部分成功」；`terminal` 与 `leader` 的几何退化（NaN、零长、重叠）是否被拦截；`providers/common` 与各 provider 的职责边界；`annotation/bridge` 的坐标变换是否可逆、越界是否裁剪；`spec-link` 的标号与说明书引用是否可能错配。

### S3 图种、提交页与 `render-check`（12 文件 / 7,194 行）

| 文件 | 行 |
|---|---:|
| src/figure/section-diagram.ts | 1,277 |
| src/figure/circuit-diagram.ts | 848 |
| src/figure/plot-diagram.ts | 494 |
| src/figure/sequence-diagram.ts | 427 |
| src/figure/submission-page.ts | 473 |
| src/figure/submission-sheet.ts | 509 |
| src/figure/appearance-view-sheet.ts | 429 |
| src/figure/render-check.ts | 83 |
| src/figure/render-check-element.ts | 760 |
| src/figure/render-check-findings.ts | 1,346 |
| src/figure/render-check-gate.ts | 175 |
| src/figure/render-check-scan.ts | 373 |

重点：四种图种的输入校验是否一致；`submission-page` / `submission-sheet` 的页码与图号在两个出口是否同源；`render-check-*` 的 finding 是否会因扫描失败、元素缺失或阈值未配置而整体放行；`render-check-gate` 的阻断条件与 `verification.ts` 的 `check-failed` 是否一致。

### S4 工作流与图工具（17 文件 / 6,578 行）

| 文件 | 行 |
|---|---:|
| src/tool/patent-workflow-run.ts | 1,456 |
| src/tool/patent-workflow.ts | 268 |
| src/tool/patent-flexible-plan.ts | 528 |
| src/tool/patent-plan-task.ts | 378 |
| src/tool/workbench-link-patent-case.ts | 520 |
| src/tool/record-figure-review.ts | 720 |
| src/tool/figure-delivery.ts | 486 |
| src/tool/verify-patent-figure.ts | 610 |
| src/tool/figure-submission.ts | 246 |
| src/tool/figure-output.ts | 240 |
| src/tool/figure-render-plan.ts | 224 |
| src/tool/figure-run.ts | 150 |
| src/tool/figure-write-dir.ts | 40 |
| src/tool/add-patent-figure-references.ts | 260 |
| src/tool/compare-patent-figure-analysis.ts | 135 |
| src/tool/check-patent-figure-consistency.ts | 166 |
| src/tool/check-claim-figure-coverage.ts | 151 |

重点：`patent-workflow-run` 1,456 行的阶段执行、检查点与取消路径；`record-figure-review` 与 `figure-delivery` 的验收链是否可被跳过；`verify-patent-figure` 与 `check-*` 三个工具的结论是否同源；`figure-write-dir` 的写出目录是否受案卷根限制。

### S5 figure 生成与结构图工具（13 文件 / 6,346 行）

| 文件 | 行 |
|---|---:|
| src/tool/figure-input.ts | 870 |
| src/tool/generate-patent-figure.ts | 729 |
| src/tool/analyze-patent-figure.ts | 720 |
| src/tool/assemble-patent-figures.ts | 452 |
| src/tool/build-pdir-figure-artifact.ts | 402 |
| src/tool/figure-panels.ts | 366 |
| src/tool/figure-tool-schemas.ts | 395 |
| src/tool/search-patent-figure.ts | 410 |
| src/tool/generate-structure-figure.ts | 498 |
| src/tool/structure-types.ts | 475 |
| src/tool/structure-model.ts | 358 |
| src/tool/structure-render.ts | 428 |
| src/tool/recognize-chemical-structure.ts | 243 |

重点：`figure-input` 对模型输入的归一化是否丢失字段；`generate-patent-figure` 的默认参数是否硬编码；`figure-tool-schemas` 与 `figure-input` 是否对同一输入做两套不一致校验；`structure-*` 的模型与渲染是否共享同一坐标语义；`build-pdir-figure-artifact` 的内容寻址链是否校验 digest。

### S6 说明书与权利要求工具（18 文件 / 4,357 行）

| 文件 | 行 |
|---|---:|
| src/tool/validate-specification.ts | 585 |
| src/tool/spec-figure-marks.ts | 496 |
| src/tool/draft-specification.ts | 495 |
| src/tool/spec-chemical.ts | 425 |
| src/tool/spec-style.ts | 308 |
| src/tool/spec-software.ts | 304 |
| src/tool/spec-description-extras.ts | 292 |
| src/tool/spec-blocks.ts | 249 |
| src/tool/spec-claim-coverage.ts | 191 |
| src/tool/spec-types.ts | 170 |
| src/tool/spec-prohibitions.ts | 160 |
| src/tool/spec-structure.ts | 128 |
| src/tool/spec-abstract.ts | 128 |
| src/tool/spec-numeric.ts | 105 |
| src/tool/spec-clarity.ts | 66 |
| src/tool/spec-quantification.ts | 61 |
| src/tool/spec-placeholder.ts | 57 |
| src/tool/draft-claims.ts | 137 |

重点：`validate-specification` 的检查项与 `spec-*` 各文件是否重复或互相矛盾；`spec-figure-marks` 的标号提取是否与 `figure` 的标号表同源；`spec-numeric` / `spec-quantification` 的数值范围与单位校验；`spec-placeholder` 是否把占位符判为合格；`draft-claims` 的从属关系与引用基础。

### S7 法律、数据与知识工具（24 文件 / 6,463 行）

| 文件 | 行 |
|---|---:|
| src/tool/triz-contradiction-analysis.ts | 606 |
| src/tool/patent-metadata.ts | 467 |
| src/tool/domain-check.ts | 448 |
| src/tool/matter-log-append.ts | 426 |
| src/tool/patent-search.ts | 426 |
| src/tool/rule-check.ts | 354 |
| src/tool/patent-legal-status.ts | 334 |
| src/tool/review-patent-application.ts | 322 |
| src/tool/evaluate-evidence.ts | 310 |
| src/tool/amendment-reserve.ts | 276 |
| src/tool/patent-kg-query.ts | 268 |
| src/tool/law-search.ts | 262 |
| src/tool/patent-analysis-report.ts | 259 |
| src/tool/patent-case-search.ts | 225 |
| src/tool/knowledge-note-save.ts | 163 |
| src/tool/patent-wiki-search.ts | 160 |
| src/tool/claim-lint.ts | 159 |
| src/tool/response-diff.ts | 155 |
| src/tool/patent-worker-validate.ts | 137 |
| src/tool/parse-office-action.ts | 104 |
| src/tool/patent-eval.ts | 93 |
| src/tool/patent-corpus-status.ts | 78 |
| src/tool/knowledge-note-file-writer.ts | 45 |
| src/tool/claim-chart-build.ts | 386 |

重点：`rule-check` 与 `review-patent-application` 的结论是否被 `patent-legal-status` 覆盖；`evaluate-evidence` 的证据强度是否可被空证据满足；`amendment-reserve` 的修改基础是否会被 `response-diff` 绕过；`patent-search` / `patent-case-search` / `law-search` 的查询边界与结果截断；`matter-log-append` 的追加是否可重放或重复；`claim-chart-build` 的要素映射是否允许缺失特征。

## 3. 测试轮（7 槽并行，源码轮返回后执行）

源码轮 102 个对应测试文件、41,032 行。槽位按源码槽镜像并在返回后按实际文件重排；不得与源码轮同一文件在同一时点重复审。

| 槽 | 范围 | 文件 | 行 |
|---|---|---:|---:|
| U1 | `figure-pdir-*` | 12 | 5,192 |
| U2 | `figure-solver-*`、`figure-terminal`、`figure-annotation-*` | 8 | 4,552 |
| U3 | 四种图种、提交页、`render-check-gate`、figure 外围 | 20 | 6,396 |
| U4 | figure 工具 tests（generate / verify / review / vector / structure） | 8 | 7,679 |
| U5 | 工作流与装配 tests | 10 | 5,665 |
| U6 | 说明书、起草与数据 tests | 12 | 5,559 |
| U7 | 法律、知识、基础设施与其余工具 tests | 32 | 5,989 |

逐槽文件清单（行数为实测）：

| 槽 | 文件 |
|---|---|
| U1 | `figure-pdir-appearance-escape` 525、`artifact-build` 388、`artifact-tool` 387、`compile` 404、`digest` 380、`electrical-mechanical` 831、`evidence-supply` 226、`expectation` 496、`geometry` 232、`roundtrip` 326、`schema` 166、`software-system` 831 |
| U2 | `figure-solver` 535、`solver-anchors` 199、`solver-graphviz` 619、`solver-leader` 296、`solver-providers` 801、`figure-terminal` 290、`figure-annotation-bridge` 1,734、`figure-annotation-coordinates` 78 |
| U3 | `figure-section-diagram` 878、`circuit-diagram` 472、`plot-diagram` 370、`sequence-diagram` 355、`section-source` 649、`figure-submission` 1,169、`submission-sheet` 371、`appearance-view-sheet` 381、`render-check-gate` 284、`figure-output` 148、`figure-input` 198、`figure-baseline` 92、`figure-form-findings` 176、`figure-matter-output` 106、`drawing-type` 49、`image-capability` 60、`figure-svg-viewport` 120、`figure-delivery-recorder` 155、`delivery-closure` 232、`delivery-review` 131 |
| U4 | `figure-generate-tool` 2,174、`figure-verify-tool` 1,007、`figure-review-tool` 836、`figure-vector-tool` 1,169、`structure-figure-tool` 2,081、`compare-figure-analysis-tool` 104、`check-figure-consistency-tool` 153、`check-claim-figure-coverage-tool` 155 |
| U5 | `patent-workflow-run` 2,601、`patent-flexible-plan` 430、`patent-plan-task` 284、`workbench-link-patent-case` 495、`workflow-artifacts` 194、`workflow-artifacts-input` 415、`workflow-chain-stage-executor` 199、`approval-gate` 155、`analyze-patent-figure` 446、`assemble-figures-tool` 446 |
| U6 | `data-tools` 1,115、`data-knowledge` 661、`drafting-engine` 1,299、`drafting-defects` 126、`engine-tools` 375、`pure-tools` 243、`validate-specification` 879、`spec-abstract` 54、`spec-chemical` 205、`spec-description-extras` 192、`spec-software` 202、`spec-style` 208 |
| U7 | `amendment-reserve` 272、`bounded-retry` 63、`claim-lint-tool` 91、`consume-projections` 188、`domain-check` 315、`error` 18、`filing-artifact-acceptance` 589、`filing-evidence-composition` 356、`filing-form-audit` 223、`invalidity-json` 142、`ir-metrics` 166、`json-read` 76、`json-value` 34、`knowledge-note-file-writer` 65、`knowledge-tools` 276、`law-search` 225、`loader-composition` 270、`matter-log-append` 358、`parse-office-action` 101、`patent-analysis-report` 195、`patent-eval` 17、`patent-worker-validate` 111、`registration` 319、`registration-dispose` 48、`render-outcome` 47、`review-aggregate` 237、`review-patent-application` 329、`scaffold` 16、`stage-writing-skills` 29、`svg-input` 80、`triz-contradiction-analysis` 692、`download-runner-resolver` 41 |

> W4 已审的 85 个测试文件不进入 W5；W5 余量 102 文件 / 41,032 行与实测总数 187 文件 / 70,027 行对账一致。

测试轮统一口径：断言强度、行为 vs 实现、过度 mock、恒真断言、覆盖错觉、资源清理、flaky 设计、真实 seam 是否被执行、已知生产缺陷是否有防线。

## 4. 分级与硬条件（与 W1–W4 一致）

级别 = 影响(1–4) × 可能性(1–4)：

| 分 | P0 | P1 | P2 | P3 |
|---|---|---|---|---|
| 范围 | ≥16 | 9–15 | 4–8 | ≤3 |

七条硬条件命中即 P0，不看分数：法律结论错误；数据丢失或泄漏；安全边界失效；门禁失效或恒真；flaky；正常路径崩溃；违反仓库硬规则。

## 5. 退出标准

1. 每槽逐文件 ✔ 覆盖表与给定文件数、行数一一对账，合计必须等于第 2 节的 135 / 43,492 与第 3 节的 102 / 41,032；不一致须在报告首段说明。
2. 每条发现给 `file:line`、症状、证据、影响、建议、工作量（S/M/L）。
3. 负向发现必须写：明确未发现什么（如无 P0、无 flaky、无 `.only`）。
4. 未确认项单列，不冒充结论。
5. 只读：不改文件、不执行测试、不联网、不 git 写操作。
6. P0 候选必须给可复现路径或权威条文，否则降为 P1 并注「待核」。

## 6. W5 特别关注（来自 W1–W4 的横向线索）

- `render-check-*` 与 `verification.ts` 的 `check-failed`：是否存在第二条放行路径（如 gate 只看 `consistent`）。
- `pdir` 的 schema / shared / compile：W4 已确认 `compile` 强制至少一张附图，但逃生舱（`payload-escape-hatch`、`appearance-escape`）是否绕过该约束。
- `submission-page` 与 `submission-sheet`：双页码、图号与「本发明」类硬编码。
- `patent-workflow-run` 的阶段取消、检查点重放与失败恢复。
- `figure-write-dir` / `build-pdir-figure-artifact` 的路径与内容寻址边界。
- 工具层是否重复实现 `figure` 已实现的校验（W4 已发现 `figure-tool-schemas` 比自家输出窄）。
- 测试是否把已知缺陷钉成契约（W4 模式：`legal_gaps_passed`、`tighten` 载体、`figure-description`）。
