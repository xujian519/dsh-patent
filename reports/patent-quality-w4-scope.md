# W4 范围与派单口径：`patent-tools` 前半

基线 commit：`6649cdbbbe`。分支 `audit/patent-quality`。
本文件是 W4 的执行清单，派单前先落盘；审阅结果另写 `reports/patent-quality-w4-tools.md`。

## 1. 定位

W4 覆盖 `patent-tools` 的入口层、PDF 通道、`atoms`、`review`、`tool/internal`、规则 YAML 资产，以及 `figure/` 的契约层与渲染后端。`figure/` 的 `pdir`（5,884）、`solver`（3,477）、`annotation`（1,183）、图种渲染（section/circuit/plot/sequence）、提交页、`render-check-*`，以及 `tool/` 的 77 个工具文件留给 W5。

总量：源码轮 151 文件 / 31,941 行；测试轮 84 文件 / 28,108 行。

## 2. 源码轮（5 槽并行）

单槽上限沿用实测口径：≤40 文件且 ≤8,000 行；任一槽超出即拆。

### S1 入口、配置与 tool 支撑层（36 文件 / 5,323 行）

| 文件 | 行 |
|---|---:|
| src/wiring.ts | 920 |
| src/index.ts | 265 |
| src/config.ts | 334 |
| src/model-route.ts | 62 |
| src/error.ts | 55 |
| src/internal/evaluated-input.ts | 77 |
| src/internal/index-store.ts | 171 |
| src/internal/retry-hints.ts | 67 |
| src/internal/stage-params.ts | 45 |
| src/eval/ir-metrics.ts | 66 |
| src/chemistry/index-store.ts | 60 |
| src/tool/internal/*.ts（25 文件） | 3,201 |

重点：`wiring` 的 920 行注册面是否有重复/幽灵注册；`config` 是否有硬编码 tunable；`index` 的导出面；`tool/internal/workflow-helpers.ts`（768）与 `workflow-artifacts.ts`（228）的权威归属；`invalidity-json.ts` / `claim-chart-schema.ts` 的校验完备性；`upstream-channel.ts` 与 PDF 通道的关系。

### S2 规则 YAML 资产（31 文件 / 4,979 行）

`packages/patent/patent-rule/assets/rules/**/*.yaml` 全量。逐条查：条款编号可追溯、来源文件、有效期、`activation-overrides` 与 base 的覆盖关系、`citation-exemptions` 是否可被绕开、`synonyms` 与规则匹配的一致性。

附带任务：对 `packages/patent/patent-tools/src/tool/*.ts`（77 文件）做**分诊**（不深审），按五个权威判定顺序给每个文件一个归属：唯一实现 / 与某文件重复 / 回退实现 / 未注册。产出 `reports/patent-quality-w4-tool-triage.md`。

### S3 PDF 通道 + atoms + review（24 文件 / 6,630 行）

| 文件 | 行 |
|---|---:|
| src/tool/patent-pdf-download.ts | 702 |
| src/tool/patent-pdf-download-channel.ts | 116 |
| src/tool/patent-pdf-download-ego.ts | 190 |
| src/tool/patent-pdf-download-fallback.ts | 52 |
| src/tool/patent-pdf-download-transfer.ts | 184 |
| src/tool/internal/upstream-channel.ts | 107 |
| src/atoms/*.ts（13 文件） | 4,546 |
| src/review/*.ts（5 文件） | 733 |

重点：6 个 PDF 文件的权威实现判定（谁调谁、fallback 何时触发、ego 通道与 transfer 通道的职责重叠）；`atoms/legal-gaps.ts`（820）与 `eligibility.ts`（797）的法律结论；`review/aggregate.ts` 的结论聚合是否会丢掉阻断项。

### S4 figure 契约与数据层（35 文件 / 7,090 行）

`artifact`、`plan`、`style`、`geometry`、`numeral-*`、`svg-identity*`、`drawing-*`、`office-profile`、`registry`、`index-store`、`capabilities`、`figure-comparison`、`figure-set-consistency`、`hierarchy-check`、`claim-figure-coverage`、`wording-rules`、`vector-*`、`render-reuse`、`render-selector`。

重点：`artifact.ts` 的版本兼容；`numeral-store` 的编号唯一性；`svg-identity` 的身份判定是否可伪造；`capabilities` 的能力探测是否缓存了错误结果；`vector-figure-build` 与 `vector-layout` 的权威关系。

### S5 figure 检查与渲染后端（25 文件 / 7,919 行）

`section-source`、`pdir-checks`、`analysis-engine`、`evidence/*`、`semantics/*`、`freecad-*`（7 文件）、`inkscape-renderer`、`graphviz-*`、`dot-builder`、`leader-line`、`leader-geometry`、`svg-annotate`、`svg-to-dxf`、`structure-svg-postprocess`、`subprocess-render`、`viz-wasm-renderer`。

重点：检查结论是否会因输入缺失而 fail-open；`subprocess-render` 的进程生命周期；`viz-wasm-renderer` 的 wasm 加载失败路径；`section-source` 的剖切来源可信度；`leader-line` / `dot-builder` 的几何边界（溢出、NaN、退化路径）。

## 3. 测试轮（5 槽并行）

| 槽 | 范围 | 文件 | 行 |
|---|---|---:|---:|
| S1 | `tests/{config,index,index-store,wiring-composition,figure-numerals-wiring,patent-pdf-download*}*.spec.ts` | 10 | 4,483 |
| S2 | figure 检查类：`figure-render-check`、`figure-annotation-check`、`figure-acceptance`、`figure-verification`、`figure-delivery`、`figure-consistency`、`figure-evidence*`、`figure-source-integrity`、`figure-semantic-approval`、`figure-semantics-extract` | 11 | 5,779 |
| S3 | `tests/{legal-gaps,legal-gaps-feedback,eligibility-atom,admissibility,response-check-atom,response-ledger,spec-check,slop-gate,tighten-atom,draft-specification-*,figure-analysis-atom,figure-consistency,state-text}*.spec.ts` | 16 | 4,934 |
| S4 | figure 契约类：`figure-artifact-v2`、`figure-plan`、`figure-style`、`numeral-*`、`figure-glyph-box`、`figure-svg-*`、`svg-caption-metadata`、`figure-registry`、`figure-geometry*`、`figure-mm-primitives`、`figure-description`、`figure-comparison`、`figure-set-consistency`、`figure-hierarchy-check`、`claim-figure-coverage`、`figure-wording`、`figure-vector`、`figure-material-region`、`figure-tolerances`、`figure-coverage-matrix`、`figure-vector-figure-build`、`figure-render-reuse`、`figure-render-selector`、`figure-render-regression` | 28 | 5,081 |
| S5 | figure 渲染后端：`figure-freecad-*`、`figure-inkscape-*`、`figure-graphviz-*`、`figure-dot-builder`、`figure-leader-line`、`figure-svg-annotate`、`figure-svg-to-dxf`、`figure-structure-postprocess`、`figure-viz-wasm-*`、`figure-render-check-live`、`*-ci-signal` | 19 | 7,831 |

测试轮统一口径：断言强度、行为 vs 实现、过度 mock、恒真断言、覆盖错觉、资源清理、flaky 设计、真实 seam 是否被执行、已知生产缺陷是否有防线。

## 4. 分级与硬条件（与 W1–W3 一致）

级别 = 影响(1–4) × 可能性(1–4)：

| 分 | P0 | P1 | P2 | P3 |
|---|---|---|---|---|
| 范围 | ≥16 | 9–15 | 4–8 | ≤3 |

七条硬条件命中即 P0，不看分数：法律结论错误；数据丢失或泄漏；安全边界失效；门禁失效或恒真；flaky；正常路径崩溃；违反仓库硬规则。

## 5. 退出标准

1. 每槽逐文件 ✔ 覆盖表与给定文件数、行数一一对账，合计必须等于第 2、3 节的数字；不一致须在报告首段说明。
2. 每条发现给 `file:line`、症状、证据、影响、建议、工作量（S/M/L）。
3. 负向发现必须写：明确未发现什么（如无 P0、无 flaky、无 `.only`）。
4. 未确认项单列，不冒充结论。
5. 只读：不改文件、不执行测试、不联网、不 git 写操作。
6. P0 候选必须给可复现路径或权威条文，否则降为 P1 并注「待核」。

## 6. W4 特别关注（来自 W1–W3 的横向线索）

- PDF 通道与 `patent-data` 的 CNIPR/PatSnap 通道是否重复实现了同一份下载/重试/凭据逻辑。
- `legal-gaps` / `eligibility` 的结论是否被 `review/aggregate` 降级或丢弃。
- `figure` 的 `capabilities` 与 `render-selector` 是否在能力缺失时静默回退（而不是报错）。
- 交付/验收相关（`acceptance`、`delivery-review`、`verification`）是否重复判定同一事实。
- 规则 YAML 的每条规则能否对应到条款编号 + 来源 + 有效期；无来源记 P1，结论错误记 P0。
