# IPC 元数据资产化评估

执行日期：2026-11-29。对应 [TD-PAT-005 / #1013](https://github.com/xujian519/dsh-patent/issues/1013)：`packages/patent/patent-core/src/ipc/ipc-classifier.ts` 共 807 行，其中关键词与审查要点表占主要篇幅，issue 建议迁入 `@deepseek-ai/dsh-patent-index-asset`。

## 结论

保留 TypeScript 表，本轮不迁资产。理由是公开导出形态、加载期失败面、来源记录三项成本都高于当前收益；资产化的收益是审校与版本流程，而这两张表没有可逐条记录的权威来源。模块内聚问题可以经一次纯搬迁解决，与本决策分开。

## 测量

- 文件 807 行：`IpcDomainMeta` 与 `IPC_DOMAINS` 在 25–448 行（表体 415 行），`IpcDetailDomainMeta` 与 `IPC_DETAIL_DOMAINS` 在 449–721 行（表体 261 行），分类与匹配逻辑在 722–807 行（86 行）。表体合计 676 行，加两段类型声明共 688 行，与 issue 的测量一致。
- 生产调用点：`classifyIpc` 在 `patent-tools/src/tool/patent-analysis-report.ts:231` 与 `patent-knowledge` 的 IPC 服务方法中；`classifyIpcTop` 是 `patent-workflow/src/flexible-plan.ts:172` 的默认分类器；`getIpcDomain` 在 `patent-core/src/analysis-report/build.ts:156` 与 `flexible-plan.ts:156` 读取部名。
- 两个数组从 `patent-core` 根入口再导出（`src/index.ts:454-459`），并由 `patent-knowledge` 根入口再次转出（`src/index.ts:89-95`）。仓内没有其它直接读取数组的消费者。
- 同包已有资产加载先例：`assets/ipc-standards.yaml` 由 `src/ipc/ipc-standards-loader.ts`（168 行）同步读取，按源码树与打包布局两个候选路径解析，并缓存索引。
- `patent-index-asset` 的现有消费者是 `patent-law`、`patent-fees` 与 `legal-law`。它提供根映射、字符串、可选字符串、日期、计数、布尔、枚举与嵌套映射读取器，以及 `readRecordedSource`；没有通用的字符串数组或对象数组读取器，索引包各自手写 `Array.isArray` 与逐项循环。

## 不迁的理由

1. **公开导出是数组。** `IPC_DOMAINS` 与 `IPC_DETAIL_DOMAINS` 是 `patent-core` 与 `patent-knowledge` 两个根入口的运行时导出。资产化只有两种落法：模块初始化时同步读文件，让纯库导入产生 I/O 与加载期失败；或把导出改成函数，改变两个包的公开 API。能力基线按导出名比对，不比对导出种类，后一种破坏不会在基线差异里显形。
2. **失败面从零变成主路径。** 当前分类器是纯函数，不会因文件缺失或字段非法而失败。迁移后，分析报告构建与 flexible-plan 的默认分类都要先过一次资产解析；这两处没有降级出口，资产损坏会直接把一次报告或计划构建变成抛错。
3. **来源记录无法兑现。** `patent-index-asset` 的核心契约是每个条目带 `sourceDoc` 与 `verifiedOn`。这两张表移植自 Mady 的 `AllDomains`，没有逐条官方文档与校核日期；迁过去只能留下空的来源字段，审校与版本记录的目标不会实现。
4. **会多出第三处数据。** `assets/ipc-standards.yaml` 已经持有 `ipcDetail`，`IPC_DETAIL_DOMAINS` 的注释也声明与该字段对齐。再建一份关键词资产不会消除这两处数据的对照关系，只增加一个需要同步载入的副本。
5. **读取器需要新增。** 每个部有 `keywords`、`inventivenessFocus`、`commonKnowledge` 三个字符串数组，大类有 `keywords`。`patent-index-asset` 没有数组读取器，迁移必须同时新增共享读取器或在本包手写逐项校验；后者会让校验规则再次分散。

## 改变结论的触发条件

- 关键词表需要非工程人员审校、版本记录或发布节奏；
- 出现第二语言词表，或词表需要按地域切换；
- 公开数组导出被查询 API 取代（例如 `listIpcDomains()`），惰性加载不再可见；
- `ipc-standards.yaml` 获得可逐条追溯的来源，关键词表成为它的派生数据。

触发后按以下顺序实施：给 `patent-index-asset` 增加字符串数组读取器；沿用 `ipc-standards-loader` 的双候选路径与缓存；为每个部与大类要求来源字段；用迁移前的分类结果做逐条等价测试，而不是只抽样。

## 替代处置

模块内聚可以单独处理：把两个元数据类型与两张表移到 `src/ipc/ipc-domains.ts`，由 `ipc-classifier.ts` 再导出。分类器将只保留常量、匹配函数与公开导出，约 130 行；公开导出名不变，既有测试断言不改，`verify-patent-core-exports` 保持通过。这是纯机械搬迁，列入后续清理项，本轮未实施。

## 与 issue 验收的关系

issue 的三条验收以「迁移到资产」为前提。本评估按 [05-tech-debt-plan.md](05-tech-debt-plan.md) 决策点 4 的备选分支结案：保留 TypeScript 表并记录理由。关闭 #1013 时应引用本文件，说明验收未按资产路径执行，而不是标记为已完成迁移。
