# TD-PAT-002 剩余 7 处输出类型收口方案

评估日期：2026-11-30。状态：已实施。判据与三步改法沿用 [09-tool-output-type-proposal.md](09-tool-output-type-proposal.md)；本文覆盖试点后剩下的 7 处，以及它们共同需要的 `toJsonValue` 泛型化前置。

## 目标

`issue #1010` 的两条验收：10 处渲染函数都接收导出类型（或由它 `Pick`/`Omit` 派生）的参数；改动任一 `*Output` 字段时，类型检查能指出未同步的渲染函数。已落地 `patent_metadata`、`patent_eval`、`parse_office_action` 三处，剩余 `domain_check`、`search_patent_figure`、`patent_case_search`、`evaluate_evidence`、`patent_plan_task`、`claim_chart_build`、`generate_structure_figure`。

每处的收口动作固定为三步：把输出 schema 提升为模块级或共享常量；把导出的 `*Output` 改为 `InferValue<typeof SCHEMA>`；把渲染函数参数改为该类型或其 `Pick`/`Omit`。区别只在 schema 需要补多少字段级精度。

## 剩余 7 处不能直接套用试点的原因

试点工具的输出字段本来就是 JSON 标量或 `JsonValue`，schema 与类型同宽，替换是机械的。剩余 7 处分三类：

| 原因 | 表现 | 涉及工具 |
|---|---|---|
| schema 比输出类型宽 | `{ type: 'json' }`、裸 `string`、无 `items` 的数组，推导结果比 `*Output` 粗 | 全部 7 处 |
| execute 产出 `JsonValue` | `toJsonValue` / `toJsonArray` 返回 `JsonValue`，schema 收紧后不再匹配具体字段 | `patent_case_search`、`evaluate_evidence`、`patent_plan_task`、`claim_chart_build` |
| 动态键无法用 DSL 表达 | `viewBounds` 的键是视图名，`ObjectValueSchemaSpec.additionalProperties` 只接受 boolean | `generate_structure_figure` |

因此顺序是先补字段级 schema，再推导类型；`toJsonValue` 需要先泛型化，否则补完 schema 后 execute 会在工具结果字段上报类型错误。

## P0 前置：`toJsonValue` / `toJsonArray` 泛型化

`packages/patent/patent-tools/src/tool/internal/json-value.ts:40` 原签名是 `toJsonValue(value: object): JsonValue`，内部把 `snapshotJsonValue` 的结果断言成 `JsonValue | undefined`。`snapshotJsonValue<T>` 本身无约束并返回 `T | undefined`，断言只是因为返回类型写死。`omitUndefined` 泛型化后，`toJsonValue` 返回 `T & JsonValue`：字段保持具体类型，同时仍可直接赋给未收口的 `{ type: 'json' }` 字段。返回值已经过无损 JSON 校验，因此这个交集同时描述同一份拷贝的两种读法。

`toJsonArray`（同文件 `:55`）同步改为 `<T extends object>(value: readonly T[]): T[]`，并保留 `(value: object): JsonValue[]` 重载，让非数组运行时守卫仍可由未类型化调用方测试。实现用 `JsonValue[]` 类型守卫收窄，不引入 `unknown` 断言。

这一改动不改变运行行为：通过 `snapshotJsonValue` 的校验与 `undefined` 属性剥离保持原样；调用点原本能赋给 `JsonValue` 的返回值，改为具体类型后仍然能赋给 `{ type: 'json' }` 字段。影响面限于 `packages/patent/patent-tools/src/tool/**`。

## W1：可无损推导的 3 处

三处的领域类型已经是封闭集合或共享结构，缺的只是 schema 没写出来。

### `domain_check`

输入 schema（`domain-check.ts:388`）已经写了 `enum: [...DOMAIN_CHECK_DOMAINS]`，输出 schema（`:403`）的 `domain` 只有 `{ type: 'string' }`。输出补同一个 enum 后，推导类型就是 `DomainCheckDomain`，与 `DomainCheckOutput` 的 `domain: DomainCheckDomain` 一致。

其余字段已精确：`items[].status`、`findings[].source` 与 `findings[].severity` 都有 enum，`findings[].detail` 可选且为 `string`。补完后 `DomainCheckOutput = InferValue<...>`，`renderDomainCheck` 读取全部字段，参数直接使用 `DomainCheckOutput`。

### `search_patent_figure`

`RESULT_ITEM_SCHEMA`（`:236`）有三处缺口：`figureType` 是裸 `string`（应为 `enum: FIGURE_TYPES`）；`components` 是无 `items` 的数组（应为 `items: COMPONENT_SCHEMA`）；`warnings` 是无 `items` 的数组（应为 `WARNINGS_SCHEMA`）。两个共享片段分别在 `internal/figure-schemas.ts` 与 `internal/tool-output.ts`，不新建第三份。

推导后 `results[].figureType` 从 `string` 收紧为 `FigureType`，`components` 为 `FigureComponent[]`。这是公开类型收紧，需要复核 `namedLabel(FIGURE_TYPE_NAMES, item.figureType)` 一类调用（`FIGURE_TYPE_NAMES` 的键就是 `FigureType`，收紧后只会更容易通过）。渲染函数（`:199`）只读 `hint` 与 `results`，参数取 `Pick<SearchPatentFigureOutput, 'hint' | 'results'>`。

### `patent_case_search`

新增 `SEARCH_STRATEGY_SCHEMA`（`query` 必填；`ipc`、`keywords` 为 `string[]`；`filters` 是闭合对象，含 `docType`、`court`；`hits` 为 number），替换 `:172` 的 `{ type: 'json' }`。`RESULT_SCHEMA`（`:129`）与 `CORPUS_SCHEMA` 已逐字段精确，不动。

`toJsonValue(searchStrategy)` 在 P0 之后返回 `SearchStrategy & JsonValue`，可直接进推导字段。渲染函数只读 `results`、`searchStrategy`、`corpus`，参数取 `Pick<PatentCaseSearchOutput, 'results' | 'searchStrategy' | 'corpus'>`。

`SearchStrategy` 在 `patent_analysis_report` 里仍是 `{ type: 'json' }`（`patent-analysis-report.ts:218`）。该工具不在本 issue 的 10 处内，本波不动，列入跟进。

## W2：需要字段级 schema 的 2 处

### `evaluate_evidence`

`judgment`（`:186`）与 `burden` 目前都是 `{ type: 'json' }`。按 execute 实际写入的形状补 schema（`evaluate-evidence.ts:229`）：

- `judgment`：`spanId`、`overallScore`、`confidence`、`relevance`/`legality`/`authenticity`（各含 `score` 与 `level`，`level` 类型是 `string`，不设 enum）、`typeSpecific`（保留 `{ type: 'json' }`，领域侧是 `TypeSpecificJudgment`，无法穷举）、`flaggedIssues`（`type`/`description`/`severity`）、`reasoning`。
- `burden`：`burdenHolder`、`standard`、`hasShifted`、`reasoning` 必填，**`shiftReason` 可选**。现有 `EvaluateEvidenceOutput.burden` 漏了 `shiftReason`，而 `toJsonValue(burden)` 会原样写入该字段；已确认本批把该字段补进公开类型与 schema，让导出类型与运行时输出一致。
- `rulesMatched`：`ruleId`/`name`/`action`/`severity`；`rulesPending`：`ruleId`/`name`/`pendingInputs`。

execute 里 `judgment.typeSpecificJudgment as Record<string, unknown>` 改为 `toJsonValue(judgment.typeSpecificJudgment)`；`rulesMatched`/`rulesPending` 的 `toJsonArray(...)` 改为直接返回 `.map(...)` 的结果（或泛型化后的 `toJsonArray`）。渲染函数（`:109`）保留现有 `recordText`/`recordNumberOr` 读取助手；参数类型改为 `EvaluateEvidenceOutput` 后，字段改名或删除会在 tsc 处失败。`burden.shiftReason` 本轮不加入渲染输出，只修类型与 schema。

### `patent_plan_task`

输出 schema（`:249`）里 `from`/`state` 是裸 `string`，`tasks` 是无 `items` 的数组，`issues` 是 `{ type: 'object', additionalProperties: true }`。三处都要补：

- 先让 `PlanTaskState` 的运行时词表落在 `TRANSITIONS`：它已是 `Record<PlanTaskState, …>`，工具侧用 `Object.keys(TRANSITIONS)` 作为 schema 的 enum，不新增插件入口的值导出。
- `from`/`state` 用该词表；`tasks` items 为 `{ id, description, hash, status: enum ['pending','in_progress','completed'], blockedBy: string[] }`，`additionalProperties: false`。
- `issues` items 为 `DocketIssue` 的完整 schema：`id`/`summary`/`anchor` 字符串，`kind` 用 `ISSUE_KINDS`，`disposition` 用 `ISSUE_DISPOSITIONS`，`blocking` 用 `ISSUE_BLOCKING_GRADES`，`status` 用 `['open','closed']`，`round_opened` 为 integer。三个词表都已从 `docket-issue.ts` 导出，`status` 是二值字面量联合。

execute 的 `tasks: toJsonArray(result.tasks)`（`:320` 与 `:326`）改为 `result.tasks.map(toOutputTask)`。`PlanTask.blockedBy?: string[] | undefined` 不能直接赋给推导出的 `blockedBy?: string[]`；`toOutputTask` 省略显式 `undefined` 属性，保持旧 `toJsonArray` 的运行时结果。渲染函数（`:135`）读全部字段，参数直接用 `PatentPlanTaskOutput`。

## W3：深领域负载 1 处（`claim_chart_build`）

`chart` 原为 `{ type: 'json' }`，导出类型 `chart: ClaimChart`，其中 `ClaimChart` 是 `patent-core` 的深度接口（`claim-chart/protocol/types.ts`）。完整 schema 写在 `packages/patent/patent-tools/src/tool/internal/claim-chart-schema.ts`，按 `elements`/`targets`/`claims`/`rows`/`gaps`/`invalidityConclusion` 拆成片段常量。

需要配套的运行时词表（`protocol/types.ts` 目前只有 `MAPPINGS` 是导出常量）：`CHART_MODES`、`TARGET_KINDS`、`ELEMENT_KINDS`、`CLAIM_TYPES`、`GAP_KINDS`，并由各自数组派生同名联合类型（类型等价）。`ClaimRefIssue` 与 `ClaimReferenceDefect` 用 `oneOf` 表达；`ChartRow.mapping`/`state` 用 `MAPPINGS`。`atoms/handlers/builtin/chart.ts:62` 有一份私有 `CHART_MODES`，改为从协议模块导入，消除重复。

深度不是问题：最长路径是 output → chart → invalidityConclusion → novelty → claims → ClaimNoveltyCoverage → alternatives → missing，约 10 层，在 `InferValue` 的 16 层上限内。

schema 与领域类型之间用 `projectClaimChart` 的一对赋值覆盖两个方向：`ClaimChart` 先赋给 `InferValue<typeof CLAIM_CHART_SCHEMA>`，再由该推导值赋回 `ClaimChart`。领域类型新增必填字段而 schema 没跟上时失败；schema 丢字段或放宽到不可用时反向赋值失败。`Equal` 式严格锁不采用：`exactOptionalPropertyTypes` 下 `?: T` 与 `?: T | undefined` 的写法差异会让锁误报。

导出 `ClaimChartOutput = InferValue<...>` 后，`chart` 从 `ClaimChart` 变成结构等价类型；`packages/patent/patent-tools` 的 `src` 内目前没有该类型的消费者，测试只读字段。渲染函数（`:166`）参数取 `Pick<ClaimChartOutput, 'chart' | 'json_path' | 'md_path' | 'infringement_conclusion' | 'invalidity_conclusion'>`。

## W4：动态键 1 处（`generate_structure_figure`）

`figures[].manifest` 原为 `{ type: 'object', additionalProperties: true }`，现补成 `STRUCTURE_MANIFEST_SCHEMA`：`figureNumber`、`modelPaths`、`scale`、`showHidden`、`generator`、`views[]`；`views[]` 含 `name`/`kind`/`order`/`path`/`bbox`/`anchors[]`，以及可选的 `parts[]`/`warnings[]`/`exploded`/`base`/`center3d`/`radiusMm`/`scale`/`reference`。`anchors[].model: number | null` 与 `modelPath: string | null`、`parts[].bounds: number[] | null` 用 `oneOf: [{ type: 'number' }, { type: 'null' }]` 表达。`figures` items 的其余字段（`figureNumber`/`modelPaths`/`paths`）已精确。

`assembly`（`ASSEMBLY_SCHEMA`，`:115`）无法完全表达：`viewBounds` 是「视图名 → 每零件投影占位」，键随 `views` 变化，而 DSL 的 `additionalProperties` 只支持 boolean。已确认采用混合方案：保留现有 schema 精度（`viewBounds: { type: 'object', additionalProperties: true }`，推导为 `Record<string, JsonValue>`），导出类型对该字段做一次文档化收窄：

```ts ignore-check
export type GenerateStructureFigureOutput =
  Omit<InferValue<typeof STRUCTURE_FIGURE_OUTPUT_SCHEMA>, 'assembly'>
  & { assembly?: StructureAssembly }
```

`StructureAssembly` 赋给推导的 `assembly` 由 execute 的返回值检查保证（`(number[] | null)[]` 是 `JsonValue` 的子类型），不需要额外断言。渲染函数（`:515`）不读 `assembly`，参数取 `Pick<GenerateStructureFigureOutput, 'paths' | 'figures' | 'figureDescription' | 'layout' | 'numeralMap' | 'warnings'>`，因此不受该收窄影响。`structure-render.ts` 的 `GenerateStructureFigureOutput['numeralMap']` 在推导后与原类型一致（`NUMERAL_MAP_SCHEMA` 四字段均为 required）。

已确认不扩展 DSL：那是 `core/tools` 的模型可见 schema 能力变更，需单独立项；也不整体放宽为 `{ type: 'json' }`，那会让 `parts`/`modelPaths` 的结构从 PTC 的程序模式声明里消失。

## 与 issue 验收的对应

| 验收 | 落点 | 检查方式 |
|---|---|---|
| ① 10 处渲染函数使用导出类型或 `Pick`/`Omit` 派生 | W1 3 处 + W2 2 处 + W3 1 处 + W4 1 处 + 已落地 3 处 | 逐处读参数签名；`Pick` 的键集合必须等于该渲染函数实际读取的字段 |
| ② 改动 `*Output` 字段时类型检查发现未同步的渲染函数 | schema 常量成为唯一真源，`*Output` 与渲染参数都从它派生 | 一次性负向验证：临时重命名一个 schema 字段，`tsc -b packages/patent/patent-tools` 应同时报 execute 与 render；还原后记录在批次记录 |

② 分三种改动方向，覆盖来源不同：改 schema 字段 → 导出类型变，渲染函数引用旧字段报错；改领域类型（`ClaimChart`/`PlanTask`/`DocketIssue`）→ execute 返回赋值报错；schema 新增 required 字段 → execute 返回值缺字段报错。三者合起来覆盖「输出类型与运行时不符」的现有漂移。

## 实施记录（2026-11-30）

- P0 与 W1–W4 已全部落地；7 处 render 均从对应导出输出类型取参，`ClaimChart` 的完整 schema 位于 `tool/internal/claim-chart-schema.ts`。
- 实现相对计划有三处必要调整：`toJsonValue` 返回 `T & JsonValue` 以兼容既有 `{ type: 'json' }` 字段；`patent_plan_task` 用 `toOutputTask` 省略显式 `undefined`；ClaimChart 双向锁由 `projectClaimChart` 的两次赋值实现。
- `drafting-engine.spec.ts` 的三个 claim-chart 成功夹具把协议外的 `kind: 'element'` 改为 `preamble`/`limitation`。旧开放 schema 曾放行该无效值；收紧后的 schema 与协议词表一致。
- 改动文件覆盖率均为 100%：patent-tools 683 条语句、557 个分支；patent-core 281 条语句、202 个分支；patent-workflow 60 条语句、41 个分支。
- 负向类型检查已执行：临时把 `domain_check` 的 `warning_count` 改名为 `warning_count_renamed`，`tsc -b packages/patent/patent-tools` 同时报 render 读旧字段与 execute 缺新字段；还原后编译通过。
- 收口门禁通过：`lint`、`verify-tool-catalog`、全仓 `typecheck`、`test:snapshot -t patent`（11 项）、`build:artifacts` 与 `build:check`；文档格式、链接、预算与技术债计数门禁通过。
- `test:docs` 为 28/30 通过；余下 `concrete terms` 与 `preset divergence` 两项来自工作区既有 PatSnap/preset 改动，不在本批范围，未触碰这些文件。

## Review 修复（2026-11-30）

- render 中已由 schema 描述的字段改为类型化属性读取；`judgment.spanId`、`chart.claimNos`、`tasks[].id` 三个嵌套字段改名探针均同时报 render 与 execute 错误。
- ClaimChart 原子在保存前校验 `ElementKind`、`Mapping`、可选字段类型与未知字段；真实工具管线负向测试确认非法输出失败且未落盘。
- `search_patent_figure` 在加载边界规范化旧索引：未知 `figureType` 跳过，非法组件与非字符串 warning 丢弃并写入 hint；组件协议外字段逐名记录，非空结果也渲染 hint。
- 结构图复用收据按完整输出 schema 校验，并补做 `assembly.viewBounds` 值级校验、收据/结果/逐图路径一致性检查；损坏时重新投影。
- `toJsonValue` JSDoc 明确：值为 `undefined` 的属性会被省略，即使类型把它声明为必填。

## 复审跟进（2026-11-30）

- `search_patent_figure` 的索引丢失说明按受影响附图聚合，最多列出 3 张并汇总其余；`hint` 的 schema 描述覆盖该来源；`indexedCount` 恢复为规范化前的索引条目总数。
- 组件的协议外字段白名单改为 `Object.keys(COMPONENT_SCHEMA.properties)`，与输出 schema 同源。
- `CHART_ELEMENT_FIELDS` / `CHART_ROW_FIELDS` 以 `Record<keyof ClaimElement, true>` / `Record<keyof ChartRow, true>` 放在协议模块，原子的字段白名单由它派生；协议增删字段时这里缺键或多键都会编译失败。
- claim-chart 提示词补一条「要素与映射行只含列出的字段」，与运行时拒绝未知字段的行为对齐。
- CI 复审：工作流包的 `src/index.ts` 星号导出 `plantask.ts`，新增的 `PLAN_TASK_STATES` 因此成为插件入口的值导出（违反 `verify-plugin-entry-exports`），同时 `PlanTaskState` 的 `typeof` 写法改变了生成的 Cordis 目录文本。撤回该导出：`PlanTaskState` 恢复显式联集，工具侧改用 `Object.keys(TRANSITIONS)` 作为 schema 枚举，生成目录与插件入口均无需额外登记。

## 门禁

每波在工作区执行：

```sh
pnpm exec tsc -b packages/patent/patent-tools
pnpm exec vitest run packages/patent/patent-tools/tests --coverage   # coverage.include 限定本波改动文件
pnpm run lint
pnpm run verify-tool-catalog
```

W3 额外跑 `pnpm exec tsc -b packages/patent/patent-core`，并确认 `claim-chart` 消费方（`atoms/handlers/builtin/chart.ts`、`patent-teams`）类型不变。

全部落地后收口：

```sh
pnpm run typecheck
pnpm run test:snapshot -t patent
pnpm run build:artifacts && pnpm run build:check
```

输出 schema 只在 PTC 程序模式的 SDK 声明里模型可见（`core/tool-registry-ptc/src/index.ts:131` 读取 `definition.output.schema`），不进普通请求头；`snapshots/*/tool-schemas.expected.json` 预期不变。若 `test:snapshot` 出现差异，按实际 diff 判定是工具输入侧车刷新还是 PTC 文本变化，并登记为已批准的能力基线差异。`verify-tool-catalog` 需要跑：生成器会启动工具插件读取 schema，输出精度变化不应影响目录文本，但要让门禁确认。

## 风险与回退

- 公开类型变化：`EvaluateEvidenceOutput.burden.shiftReason` 是可选新增；其余导出类型保持结构等价。`build:check` 与 `typecheck` 覆盖仓内消费者；仓外消费者按预发布 API 处理。
- schema 收紧会让更少的值通过校验：合法运行时输出保持不变；协议外值（例如 claim-chart 的 `kind: 'element'`）现在 fail-closed，不再被开放 JSON schema 放行。
- 回退粒度到工具：7 处改动互不依赖，任一工具在验证中失败，只回退该工具的内联渲染类型与 schema 提升，其余照常落地。

## 已确认的取舍（2026-11-30）

1. `generate_structure_figure` 采用 `assembly` 混合方案：schema 保留 `modelPaths`/`parts` 精度与 `viewBounds` 的开放对象，导出类型用 `Omit` 把 `assembly` 收窄回 `StructureAssembly`；不扩展 DSL 的 `additionalProperties`。
2. `EvaluateEvidenceOutput.burden.shiftReason` 本批补进公开类型与 schema，作为推导前修掉的既有漂移。
3. 跟进项不在本 issue：`patent-flexible-plan.ts:322` 与 `workbench-link-patent-case.ts:496` 的渲染参数仍是「导出类型 | 内联对象」联合；`patent_analysis_report` 的 `searchStrategy` 仍是 `{ type: 'json' }`。
