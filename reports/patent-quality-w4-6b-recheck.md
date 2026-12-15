# W4-6b 回源与修复记录：patent-knowledge

- 日期：2026-12-15
- 分支：`fix/patent-w4-6b-knowledge`（基于 W4-6a 分支 `fix/patent-w4-6a-filing-data`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 9 的 W4-6b：第 29 批「数据与知识」的 `KN-01`..`KN-08`、`KN-10`、`KN-11`、`KN-12`、`KN-15`（12 条）与测试质量组 `G-W3R2-T7`（2 子项）。
- 口径：14 条全部闭合，均为本次修复源码与测试并同步文档、locale 与生成物；`KN-05`/`KN-07`/`KN-08` 的无消费者代码面通过删除并同步历史导出登记闭合，包内测试改相对路径导入，`patent-tools` 唯一子路径引用改 `@deepseek-ai/dsh-patent-knowledge/src/shared/fts.ts`。

## 1. patent-knowledge（KN-01..KN-08、KN-10、KN-11、KN-12、KN-15，12 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| KN-01 | fixed：`shared/db-version.ts` 删除 `kind`、`treatZeroAsStale` 与 `needsRebuild` 分支，`OpenKnowledgeDbResult` 收窄为 `{ db, version }`；`version === 0` 只读宽容、可写路径打上 `user_version` 与 `application_id`；非 0 旧版本（`version < spec.version`）一律抛 `KnowledgeDbVersionError`，未来版本与不匹配的 `application_id` 同样抛错且不改文件。`install.ts` 第二步由裸 `new DatabaseSync(tmpOutput)` 改为 `openKnowledgeDb(tmpOutput, KNOWLEDGE_DB)`，在 `VACUUM INTO` 临时副本上校验版本与应用标识并为旧源库打戳，失败时清理临时副本、保留旧输出。测试：`tests/db-version.spec.ts` 覆盖打戳、读写匹配打开、version 0 宽容/打戳、非 0 旧版本拒绝且文件不变、未来版本拒绝、错 `application_id` 拒绝、不可打开路径包装 `cause`；`tests/install.spec.ts` 新增 `stamps the trimmed output and preserves the stamp across reinstalls` 与 `rejects a future-version or wrong-application source without touching the previous output`。 |
| KN-02 | fixed：`index.ts` 新增 `dbFileToken()`（`statSync(..., { bigint: true })` 拼 `${dev}:${ino}:${mtimeNs}:${size}`，缺失或不可读返回 `missing:<errorMessage>`）与 `syncDbGeneration()`；9 个触库方法（`caseLawSearch`、`legalSearch`、`guidelineSearch`、`corpusInfo`、`kgSearch`、`kgGetNode`、`kgListByType`、`kgSimilarNodes`、`kgNeighbors`）开头调用，令牌变化即 `close()` 全部缓存引擎并在下一次查询按新文件只读重开。`shared/corpus-info.ts` 改为先只读打开再采样 `statSync` 的修改时间，避免读取期间换库时把上一代时间配到下一代内容。测试：`tests/service.spec.ts` 新增 `reopens cached engines when the database file is replaced`（`renameSync` 替换库并固定 mtime，断言旧词零命中、新词命中、`fileModifiedAt` 与新文件一致）与 `fails loud while the database is missing and recovers when it appears`。 |
| KN-03 | fixed：`case-law/case-law-search.ts` 删除 `likeOnFtsMiss = false` 覆盖与 `markFtsDegraded()`，`shared/knowledge-fts.ts` 删除 `likeOnFtsMiss` 选项；3 码点以上 FTS 正常执行但未命中时回退整表 LIKE。测试：`tests/case-law-search.spec.ts` 的 `falls back to LIKE when a 3+ rune FTS query misses` 改为断言回退命中（原用例断言跳过 LIKE）。 |
| KN-04 | fixed：`case-law/case-law-search.ts` 新增 `dynamicStatements = new Map<string, StatementSync>()` 与 `prepareDynamic(sql)`，按完整 SQL 文本缓存动态过滤语句，过滤 FTS、整表 LIKE、前缀 LIKE 三条动态路径都改为 `prepareDynamic(sql)`，缓存随引擎生命周期释放。测试：`tests/case-law-search.spec.ts` 新增 `caches dynamic filtered FTS statements across repeated calls`、`caches dynamic filtered whole-table LIKE statements across repeated calls`、`caches dynamic filtered prefix LIKE statements across repeated calls`（`prepare` spy 断言同 SQL 只编译一次）。 |
| KN-05 | fixed：删除 `src/legal/row-mapper.ts`（`LawRow`、`toRecord`、`toSearchResult`，无生产消费者且与引擎私有映射语义分叉）与 `tests/legal-row-mapper.spec.ts`，`index.ts` 移除 `toRecord`/`toSearchResult`/`LawRow` 导出；`KnowledgeLawSearch` 保留自己的私有 `toRecord`/`toSearchResult` 并继续按效力口径输出。`scripts/plugin-entry-existing-exports.ts` 同步移除上述三个名字。 |
| KN-06 | fixed：删除 `src/shared/knowledge-stats.ts`（`KnowledgeRuntimeStats`、`KnowledgeRuntimeStatsSnapshot`）与 `tests/knowledge-stats.spec.ts`；`shared/knowledge-fts.ts` 删除 `stats` 选项与 `markFtsDegraded`，改为 `degradeFts(reason)` 置 `ftsDegraded` 并经 `logger?.warn('[patent-knowledge] <label> FTS5 不可用，已降级 LIKE: <reason>')` 上报，LIKE 回退不再计数。`index.ts` 新增 `engineLogger` 把消息经 `ctx.logger.warn('%s', message)` 转发给 Cordis logger，注入 case-law、law、guideline 三个引擎与 `WikiCardLoader`（`logger` 收窄为 `{ warn(message: string): void }`）。测试：`tests/service.spec.ts` 新增 `routes engine and wiki warnings through the Cordis logger`，断言 `ctx.logger.buffer` 两条 warn 及 `%s` 格式；`tests/case-law-search.spec.ts`、`tests/knowledge-law-search.spec.ts` 的降级用例改为断言 logger 告警。 |
| KN-07 | fixed：`shared/schema-versions.ts` 只保留 `KNOWLEDGE_DB = { version: 1, applicationId: 0x53415449 }`，删除 `LAWS_DB`、`VECTORS_DB`、`kind` 与 `needsRebuild` 派生库重建协议；`index.ts` 不再导出 `KNOWLEDGE_DB`/`LAWS_DB`/`VECTORS_DB`/`openKnowledgeDb`；`scripts/plugin-entry-existing-exports.ts` 同步移除 `KNOWLEDGE_DB`、`LAWS_DB`、`VECTORS_DB`、`openKnowledgeDb`。测试：`tests/db-version.spec.ts` 仅以 `KNOWLEDGE_DB` 覆盖打开/拒绝语义；`tests/scaffold.spec.ts` 断言内部常量不在入口。 |
| KN-08 | fixed：`index.ts` 值导出收窄为 5 个：`PatentKnowledge`（类与默认导出）、`installKnowledgeDb`、`KnowledgeDbVersionError`、`resolveAsOf`、`resolveNodeTypes`；删除零消费者服务方法 `wikiCards`、`ipcClassify`、`ipcStandards`、`ipcStandardsByArticle`、`ipcStandardsSearch` 及 `@deepseek-ai/dsh-patent-core` IPC 导入与类型导出。`scripts/plugin-entry-existing-exports.ts` 中该包历史导出从 53 个名字减至 3 个（`installKnowledgeDb`、`resolveAsOf`、`resolveNodeTypes`）。包内测试改相对路径导入；`packages/patent/patent-tools/tests/ir-metrics.spec.ts` 改从 `@deepseek-ai/dsh-patent-knowledge/src/shared/fts.ts` 导入。测试：`tests/scaffold.spec.ts` 更新入口导出断言并新增 `does not expose removed service methods`。文档与生成物：`README.md`/`README.zh.md` 与重录的 `README.i18n.yaml`、`package.json` description、8 个 `locale/*.json`、`packages/bundle/web-app/presets/patent.md`/`patent.zh.md` 方法列表、`pnpm run gen-cordis-catalog` 重生成的 `docs/subsystems/patent.md`/`patent.zh.md` 与 `packages/extensions/cordis-host-runner/src/api-catalog.ts`、`pnpm run gen-plugin-packages` 重生成的 `packages/preset/agent-preset/skills/dsh-doc/references/packages.md`。 |
| KN-10 | fixed：`patent/patent-kg-adapter.ts` 私有 `expandNeighbors` 改名 `expandByRelations`，JSDoc 写明按 relations 迭代顺序做单跳展开，并说明与 `GraphTraversal.expandNeighbors` 多跳 BFS 的区别；`searchRelevant` 的 similar/cite 展开与 `getSimilarNodes` 均改用 `expandByRelations`。测试：`tests/patent-kg-adapter.spec.ts` 新增 `expands similar nodes one hop while GraphTraversal expands multi-hop`，对比同图下 `getSimilarNodes` 一跳与 `GraphTraversal.expandNeighbors` 多跳的返回集合。 |
| KN-11 | fixed：`shared/kg/graph-traversal.ts` 新增 `MAX_NEIGHBOR_LIMIT = 200`、`MAX_LIST_LIMIT = 200`、`MAX_EXPAND_DEPTH = 5`、`MAX_EXPAND_LIMIT = 200`，`getNeighbors`、`listByType`、`expandNeighbors` 全部经 `resolveResultLimit` 规范化；`shared/kg-store.ts` 关键词搜索新增 `MAX_KEYWORD_LIMIT = 100`，`legal/knowledge-law-search.ts` 新增 `MAX_LIMIT = 100`，两处替换 `Number.MAX_SAFE_INTEGER`；`case-law/case-law-search.ts` 维持原有 `MAX_LIMIT = 50`。测试：`tests/kg-store.spec.ts` 新增 `normalizes graph traversal limits and depth before binding them` 与 `caps list, neighbor, and expansion bounds at 200 rows and 5 hops`（210 邻居截到 200、7 跳链截到 5 跳）；`tests/knowledge-law-search.spec.ts` 的 `normalizes the result cap before binding it to SQLite` 覆盖 100 上限。 |
| KN-12 | fixed：`install.ts` 的 `compressChunksTable` 用 `db.exec('BEGIN')` / `db.exec('COMMIT')` 包住全部压缩 UPDATE，注释说明逐行自动提交会为每条压缩记录产生一次 fsync，失败时异常向上抛出、连接关闭回滚未提交事务。测试：`tests/install.spec.ts` 新增 `compresses chunks in one transaction before dropping tables and vacuuming`，对 `DatabaseSync.prototype.exec`/`prepare` 与 `StatementSync.prototype.run` 打桩，断言事件序列恰为 `['BEGIN','COMPRESS_UPDATE','COMMIT','DROP','VACUUM']`。 |
| KN-15 | fixed：`patent/wiki-card-loader.ts` 删除 `.wiki-meta.json` 的 `SCAN_CACHE_NAME`/`ScanCache`/`scanMtimes`/`tryLoadScanCache`/`writeScanCache` 与 `writeFileSync` 导入，`WikiCardLoader` 只读扫描 wiki 目录，类 JSDoc 写明不向 wiki 目录写任何缓存或元数据文件；`logger` 收窄为 `{ warn: (message: string): void }`。测试：`tests/wiki-card-loader.spec.ts` 新增 `reads the wiki directory read-only and never writes cache files`（读取前后目录树一致且不含 `.wiki-meta.json`），并更新损坏 `card-index.json` 与扫描失败用例。文档：`README.md`/`README.zh.md` 写明 `wikiCardsIn`/`wikiContext` 只读且不创建缓存。 |

## 2. G-W3R2-T7：死亡代码由测试维持（2 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| T7-1 legal-row-mapper 唯一消费者 | fixed：`src/legal/row-mapper.ts` 无生产消费者，唯一引用方是 `tests/legal-row-mapper.spec.ts`；随 KN-05 删除源码与其唯一测试，并从入口导出与 `scripts/plugin-entry-existing-exports.ts` 移除 `toRecord`/`toSearchResult`/`LawRow`。 |
| T7-2 kg-search.perf 不被收集 | fixed：删除 `tests/kg-search.perf.ts`（文件名不被 vitest 默认 include 收集，不参与覆盖也不参与回归）。 |

## 3. 本批修改范围

- 源码：`packages/patent/patent-knowledge/src` 修改 `index.ts`、`case-law/case-law-search.ts`、`install.ts`、`legal/knowledge-law-search.ts`、`patent/patent-kg-adapter.ts`、`patent/wiki-card-loader.ts`、`shared/corpus-info.ts`、`shared/db-version.ts`、`shared/kg-store.ts`、`shared/kg/graph-traversal.ts`、`shared/knowledge-fts.ts`、`shared/schema-versions.ts`；删除 `legal/row-mapper.ts`、`shared/knowledge-stats.ts`。
- 测试：删除 `tests/legal-row-mapper.spec.ts`、`tests/knowledge-stats.spec.ts`、`tests/kg-search.perf.ts`；更新 `case-law-search.spec.ts`、`chunk-compression.spec.ts`、`config.spec.ts`、`corpus-info.spec.ts`、`db-version.spec.ts`、`install.spec.ts`、`kg-row-mapper.spec.ts`、`kg-store.spec.ts`、`knowledge-law-search.spec.ts`、`legal-keywords.spec.ts`、`legal-validity.spec.ts`、`patent-kg-adapter.spec.ts`、`scaffold.spec.ts`、`service.spec.ts`、`wiki-card-loader.spec.ts`；`packages/patent/patent-tools/tests/ir-metrics.spec.ts` 改子路径导入。
- 脚本与文档：`scripts/plugin-entry-existing-exports.ts` 同步 patent-knowledge 历史导出；`packages/patent/patent-knowledge/README.md`、`README.zh.md` 与重录的 `README.i18n.yaml`；`package.json` description；8 个 `locale/*.json`；`packages/bundle/web-app/presets/patent.md`、`patent.zh.md`；重生成 `docs/subsystems/patent.md`、`patent.zh.md`、`packages/extensions/cordis-host-runner/src/api-catalog.ts`、`packages/preset/agent-preset/skills/dsh-doc/references/packages.md`。
- 报告与台账：新增 `reports/patent-quality-w4-6b-recheck.md` 并更新 `reports/patent-quality-p2-register.md`（KN 12 条状态、`G-W3R2-T7` 组行、§6 第 29 批备注与 §8 统计）。

## 4. 验证

- `pnpm exec vitest run --coverage --coverage.include='packages/patent/patent-knowledge/src/**/*.ts' --coverage.reporter=text packages/patent/patent-knowledge/tests`：22 文件 / 239 用例通过，`patent-knowledge/src` 所有含运行语句的源码文件语句、分支、函数、行覆盖率均为 100%。
- `pnpm exec vitest run packages/patent/patent-tools/tests`：196 文件（194 passed / 2 skipped），4118 passed / 6 skipped。
- `pnpm run typecheck`：5 gates passed。
- `pnpm run lint`：0 warnings / 0 errors；`pnpm run duplication`：0 clones；`pnpm run test:docs`：31 passed（含翻译配对、结构债计数器、文档预算与 concrete terms）；`pnpm run verify-translation-pairing`：全局 1785 对通过。
- `pnpm run verify-export-jsdoc`、`verify-plugin-entry-exports`（245 function plugin / 135 service plugin、1203 historical value exports）、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-empty-catch`、`verify-typed-errors`、`verify-concrete-terms`、`verify-locale-metadata`、`verify-tech-debt-counters`：全部 PASS。
- `pnpm run build`：11 gates passed（含 published docs 暂存到 `apps/cli/docs`）。
- `pnpm run test:snapshot -t patent`：1 文件通过 / 3 跳过，15 个 patent 重放场景通过 / 340 跳过。
- `git diff --check`：通过。

## 5. 对台账的影响

- `KN-01`..`KN-08`、`KN-10`、`KN-11`、`KN-12`、`KN-15`（12 条）与 `G-W3R2-T7`（2 子项）共 14 条全部转 fixed。
- p2-register §8：已修/已闭合 253 → 267，仍 open 估算 227 → 213。
