# W4-8a 回源与修复记录（W1 小包）

- 日期：2026-12-16
- 基线：`origin/master`（#1208）
- 范围：`reports/patent-quality-p2-register.md` §4.1 的 W1 小包 31 条（patent-index-asset、methodology、writing-patterns、patent-fees、tool-literature）

## 结论

31 条中 **28 条本次修复、1 条既有修复（`CAL-S5-008`，由 XP-002 迁入 patent-core）、1 条 deferred、1 条 wontfix**。

- `CAL-S2-010`（deferred → 已闭合，2026-12-18，#1227）：`triz` 输入 schema 需要 `minimum`/`maximum`，但仓库工具 schema DSL 明确拒绝这两个关键字（`packages/core/tools/src/schema.ts` 的受支持关键字白名单）；运行时校验已拒绝 1-39 之外的值，不扩公共 schema 方言。后续 #1227 扩展工具 schema DSL 与受支持的原始 JSON Schema 子集，支持 number/integer 的包含边界 minimum/maximum；`triz` 参数声明 1-39 边界并由 `defineTool` 在入口拒绝越界（`INVALID_ARGS`）。
- `CAL-S4-007`（wontfix）：费用索引没有独立的授权登记收费条目；授权当年年费依赖授权年度，README 已声明 `grant-registration` 走 `uncoveredTriggers` 并扣留合计，不编造金额或年度。

## 主要修复

### patent-index-asset

- `fields.ts`：YAML 解析失败保留原始错误为 `cause`，不再使用 `error as Error`。
- `errors.ts`：`IndexAssetError` 支持 `ErrorOptions`。

### methodology

- `data.ts`：三个随包资产加载即校验并深度冻结，调用方不能再污染进程级缓存；`lookupMatrixCell` 对越界/非整数抛 `TrizDataError`；导出 `validateTrizAssets`。
- `tool/triz.ts`：对角格同时支持推荐原理与分离原理；未知原理编号改为 `triz_data_invalid` 报错；提示词压缩为一行，移除与工具描述重复。
- `package.json` / `tsconfig.json`：补齐 `session-projection`、`tool-registry-native` 测试依赖和 `util/error` 项目引用；README 双语对齐并删除中文多余段落；`assets/README` 计数命令修复未定义 `i`。

### writing-patterns

- `pattern-store.ts`：`PatternStore` 构造器拒绝重复 id（不再出现 `all` 两条、`byId` 一条）。
- `prompt.ts`：空索引使用独立提示，不再声称下面有 `<pattern_index>` 块。
- `tool/query-writing-patterns.ts`：输出新增 `totalMatches`，截断时渲染「共匹配 N 个」。
- `package.json`：补齐测试依赖；README 同步。

### patent-fees

- `compute.ts` / `tool/patent-fees.ts`：注释、工具描述不再硬编码索引数量/金额；schema enum 改为引用 `PATENT_TYPES`/`FEE_TRIGGERS`/`RECORD_CHANGE_TYPES`；金额乘积与求和使用 `checkedMultiply`/安全整数检查，溢出抛 `FeeArithmeticError`。

### tool-literature / patent-core

- `patent-core/src/network-fetch.ts`：超时与清理覆盖响应体读取，响应体流取消/关闭时释放计时器与 abort 监听。
- `tool/paper-download.ts`：复用 `networkFetch` 重试；响应体流式读取并限制字节上限；失败结果携带结构化 `errorCode`；保留调用方 abort 原因。
- `connectors/semantic-scholar.ts`：id 整段 URL 编码；fetch 不再请求 `references.title`/`citations.title`。
- 各连接器 `extra` 改为白名单字段（pdf/pdf_url），不再把整条原始记录写入会话日志。
- `tool/paper-search.ts`：`hits` 数组声明完整 `items` schema。
- `tsconfig.json`：移除三项严格性放宽，恢复继承仓库严格配置；补齐相应类型声明。
- `tests/paper-download.spec.ts`：用真实 `Response` 替换 `as unknown as typeof fetch`。

## 验证

- 聚焦测试：`pnpm exec vitest run packages/patent/patent-index-asset/tests packages/patent/methodology/tests packages/patent/writing-patterns/tests packages/patent/patent-fees/tests packages/patent/tool-literature/tests packages/patent/patent-core/tests/network-fetch.spec.ts` → 38 文件 / 573+ 用例通过。
- 覆盖率：上述包受影响源码与 `network-fetch.ts` 语句/分支/函数/行 100%。
- `pnpm run typecheck`：5 gates passed。
