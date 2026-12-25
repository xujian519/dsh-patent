# 专利附图与 CAD 建模源贯通：可验证检查清单

配套文件：
- 实施依据：[patent-cad-integration-implementation-plan.md](./patent-cad-integration-implementation-plan.md)
- 任务拆解：[patent-cad-integration-task-list.md](./patent-cad-integration-task-list.md)（检查项 `Cxx-y` 与任务 `Txx` 一一对应）

## 勾选规则与证据要求

1. 只有**实际运行并观察到预期结果**（或逐字审查了对应产物内容）后才能把 `[ ]` 改成 `[x]`；只读代码推断不算通过。
2. 勾选时在项尾或下方以缩进备注证据：`commit`、执行命令、结果（如 `12 passed` / CI job URL）。CI 才覆盖的项目可引用对应 CI 成功链接。
3. 类型标记说明：
   - `[单测]`：本机直接可跑，无 FreeCAD 依赖（`[需 FreeCAD]` 除外）；
   - `[需 FreeCAD]`：需要本机 `freecadcmd` 或 CI FreeCAD 环境；
   - `[命令]`：仓库静态/生成物/文档门禁命令；
   - `[审阅]`：人工逐字段或逐 diff 审查。
4. 本机快速确认 `freecadcmd` 是否可用：

```sh
command -v freecadcmd || ls /Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd
```

5. **门禁纪律（来自根 AGENTS.md）**：本地默认只跑改动相关的目标测试和对应门禁，不默认跑全量 `pnpm run test`、`check:all` 或 `check:windows-wine`。`test:coverage` 是 CI 门禁，本地只在需要覆盖率证据时跑。沙箱拦截网络/IPC/`gh` 时，凭沙箱证据按最小权限提升原命令重试，不改测试绕过。

### 证据记录模板（每个里程碑复制一份）

```text
里程碑：M?
Commit：____________________
执行人 / 日期：____________________
已运行命令与摘要：
1. $ ____________________  ->  exit 0，N passed
2. $ ____________________  ->  exit 0（或附失败→修复记录）
未在本机执行的项目及原因 / CI 证据链接：
回退或豁免说明（若有）：
```

---

## 第一部分：分任务行为与验收检查项

### M0：契约固定（阶段 0）

#### T01 样例与字段归属（关联 `T01`）

- [x] **C01-1** `[审阅]` 打开 `packages/patent/patent-core/tests/fixtures/cad-source/`：`authored` bundle 含带角色、格式和编码的 `.FCStd`/参数文件与导出模型，`export-only` bundle 的建模源为空且限制文字明确不能重建；`registry-sample.json` 分开保存部件身份、名称、别名和状态，不含 numeral。三个 fixture 的 `schemaVersion` 均为 `1`。证据：`feat/patent-cad-contract-prep` 工作树（未提交），逐文件审阅并通过静态 JSON 解析。
- [x] **C01-2** `[审阅]` 用 grep/JSON 检查全部 fixture：不存在 `/Users/`、`/home/`、`C:\\` 等主机绝对路径，不存在 `..` 路径段；所有 `sha256` 值匹配 `/^[0-9a-f]{64}$/`（可用 `python3` 遍历 JSON 断言通过）。证据：2026-12-24 运行 Python 静态遍历，检查媒体类型、64 位摘要、相对 ref、规范化摘要及样例间 hash 引用，结果 `fixture checks: ok`。
- [x] **C01-3** `[审阅]` 字段归属说明中每个字段都归入“宿主计算 / 提供方报告 / 作者输入 / 人工确认”四类之一；作者输入不构成审批，人工确认只对应 `evidence-confirmation` 回执而非裸姓名字段；无脚本执行入口字段。证据：`cad-source/README.md` 分资源逐字段列出归属；登记样例不含 numeral，映射不保存解析坐标，状态参数标为作者输入。

#### T02 契约与摘要矩阵 spike（关联 `T02`）

- [x] **C02-1** `[单测]` 执行 `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-cad-source-contract.spec.ts`，退出码 0。测试覆盖 `mechanical.structure` 和 `mechanical.assembly` 两种图型。证据：2026-12-24，`1 passed`、`7 passed`。
- [x] **C02-2** `[单测]` 上述测试内断言了现有基线事实：写入 `document.sources` / `view.sourceContent` 后来源引用出现在 `pdir` 快照中；`assertDrawingArtifact` 与 `assertDrawingArtifactV2` 对构造出的 v2 制品均不抛错；二进制占位字节（含非 UTF-8 字节）的裸 hex sha256 配 `application/octet-stream` 通过 `SourceContentRef` 校验。证据：同一测试文件通过，覆盖 shadow 与 approved v2 构造。
- [x] **C02-3** `[单测]` 测试断言 `supportingEvidence` 单独变化时 `artifactDigest` 不变，并在注释中写明“因此禁止只以 supportingEvidence 绑定来源”。证据：同一测试同时断言 `artifactRef` 变化而 `artifactDigest` 不变。

### M1：来源完整性（阶段 1）

#### T03 `patent-core` 清单类型与纯校验（关联 `T03`）

- [x] **C03-1** `[单测]` `pnpm exec vitest run packages/patent/patent-core/tests/figure-cad-source.spec.ts` 通过；两类 fixture 解析后再 `serializeCadSourceBundle` 的 canonical JSON 与输入语义一致；每个建模源条目的角色、格式和编码可往返，不靠 `.bin` 扩展名推断。证据：2026-12-24，与 T02 合计 `2 passed`、`17 passed`。
- [x] **C03-2** `[单测]` 负向用例全覆盖并抛出带稳定 `code` 的错误：`export-only` 伪报 `authored`（只有模型文件）、`authored` 缺建模源或缺导出文件、`sha256` 带 `sha256:` 前缀、未知 `mediaType`、未知 `schemaVersion`、多出顶层未知字段。证据：`figure-cad-source.spec.ts` 逐项断言 `CadSourceError.code`。
- [x] **C03-3** `[单测]` 纯校验负向用例：`ref` 含 `..`、以 `/` 或盘符开头或含控制字符时拒绝；case/project 判别字段和必填 id 不完整时拒绝；展示文件名含路径时拒绝。调用方作用域不匹配由 T07 的存储读取测试负责。证据：C03 单测通过。
- [x] **C03-4** `[命令]` `pnpm run verify-patent-core-exports && pnpm run verify-export-jsdoc` 退出码 0（新类型已从入口导出且函数 JSDoc 含 `@param`/`@returns`）。证据：2026-12-24 两条门禁均通过，核心导出预算未提高。

#### T04 独立 CAD JSON 资源目录（关联 `T04`）

- [x] **C04-1** `[单测]` `pnpm exec vitest run packages/patent/patent-workflow/tests/artifacts-cad-resources.spec.ts packages/patent/patent-workflow/tests/artifacts-store.spec.ts` 通过：七类 CAD 资源通过新接口写入、按完整 sha256 读回并可由新目录列出；旧制品行为断言保持不变，仅 API 版本从 8 升为 9 并补新导出存在性断言。证据：2026-12-24，与受管适配测试合计 `3 passed`、`33 passed`。
- [x] **C04-2** `[审阅]` 比较改前改后的 `ArtifactName`、`ARTIFACT_SPECS`、`ArtifactMeta`、`ArtifactIndex` 和旧 `artifacts/index.json` 写入代码：旧类型、版本、必填字段、白名单及 `putContentAddressed`/`listArtifacts` 行为均未改变；CAD 资源没有写入旧索引。证据：`store.ts` 与 `artifact-records.ts` 未修改；新目录代码位于 `cad-resources.ts`，仅 barrel 版本和新导出增加。
- [x] **C04-3** `[单测]` legacy 与受管侧负向覆盖：未知资源名、未知目录版本、缺失/篡改字节均拒绝；受管资源通过 `putObject` 与显式资源修订提交。用冻结的旧版索引读取器加载新操作前后的旧索引，两次读取结果相同；包含 CAD 资源的案卷不改变旧索引字节。证据：legacy 目录、项目隔离、冻结索引、篡改和受管对象/候选测试全部通过。

#### T05 二进制不可变 CAS（关联 `T05`）

- [x] **C05-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-source-store.spec.ts packages/patent/patent-tools/tests/figure-cad-binary-cas.spec.ts` 通过。证据：2026-12-24，`2 passed`、`10 passed`。
- [x] **C05-2** `[单测]` 固定字节数组含 `0x00` 与无效 UTF-8 序列，经 `Uint8Array` 写入后逐元素读回一致；落盘对象权限满足 `mode & 0o222 === 0`。证据：`figure-pdir-source-store.spec.ts` 新用例与 legacy/managed CAS 测试通过。
- [x] **C05-3** `[单测]` 同路径已有不同字节时 `writeImmutableBytes` 抛 `file_conflict`；外部篡改字节后 `readImmutableBytes` 抛摘要错误；带 `../` 或任意扩展名的 legacy ref 与非法 managed ref 被拒绝。证据：10 项测试通过。

#### T06 来源导入入口、门面与真实参考适配器（关联 `T06`）

- [x] **C06-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/cad-source-service.spec.ts` 通过：正常注册并路由到对应 `providerId`；重复注册同一 `providerId` fail loud；调用 disposer 后注销成功且可重新注册同名 provider。证据：门面与后续 5 个工具相关测试文件合计 `5 passed`、`90 passed`。
- [x] **C06-2** `[单测]` 在 Cordis 测试 context 中按生产实际发布方式挂载门面、同域桥接插件和消费方：桥接插件取得门面并注册，消费方用 `ctx.get('patentCadSources')` 成功路由；另一独立 Context 的同名提供不改变本域门面；发布 fiber dispose 后服务撤回。证据：`cad-source-service.spec.ts` Cordis 用例通过。
- [x] **C06-3** `[单测]` 请求未知 `providerId` 时门面抛 `setup_required`，不回退其他 provider；重复 disposer 幂等，桥接插件卸载后 provider 列表清空且服务撤回。证据：门面用例通过。
- [x] **C06-4** `[命令]` 已生成配置与 Cordis 目录；`verify-cordis-service-keys`、`verify-cordis-catalog`、`verify-cordis-api`、`verify-config-catalog`、`verify-config-source-ownership` 退出码 0。证据：2026-12-24 全部门禁通过。
- [x] **C06-5** `[单测]` 模型可见 `import_cad_source` 入口把工作区内 `.FCStd` 二进制与 STEP 文件导入案卷，返回宿主生成的不可变引用；分别得到 `authored` 和 `export-only`，越界路径与无限制的空来源失败，调用方不能提供摘要。证据：`import-cad-source-tool.spec.ts` 通过。
- [x] **C06-6** `[集成]` 独立插件仓库的 CAD Studio v0.50 参考适配器完成真实导出、模型对象标识解析与状态派生的共享契约 fixture；结果通过同一宿主导入操作生成引用。仅注册 fake/test provider 不满足本项。 证据：2026-12-24 独立适配器工作树 `dsh-cad-studio-patent-adapter` 的 `node test/patent-bridge.mjs` 通过 `15 passed`，覆盖真实 FreeCAD 导出、源内容限定的模型对象标识、状态派生、来源内容漂移拒绝与桥接注册；本仓 `cad-studio-adapter-fixture.spec.ts` 通过同一 `importCadSource` 导入共享 fixture 并离线重读。CAD Studio 旧 `test/harness.mjs` 的失败已在未改动的 v0.50 主仓复现，记录为已知基线问题，不阻塞适配器验收。

#### T07 离线 CAS 重读验证器（关联 `T07`）

- [x] **C07-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-source-store.spec.ts` 通过；验证器不接收也不查询 `patentCadSources` 服务，legacy 与受管只读端口均完成清单和全部引用字节校验。证据：`1 passed`、`4 passed`。
- [x] **C07-2** `[单测]` 注册带调用计数的 provider 后执行 `loadVerifiedCadSource`，全过程 provider 调用次数为 0。证据：验证用例通过。
- [x] **C07-3** `[单测]` 清单字节篡改为 `CAD_RESOURCE_DIGEST_MISMATCH`；导出模型字节篡改与缺失分别失败并保留存储分类；二进制建模源经原始字节重读验证。证据：篡改/缺失用例通过。
- [x] **C07-4** `[单测]` 同请求连续两次返回相同 bundle、导出引用与受限路径；验证器只调用只读端口，不在 `prepare/build` 物化文件；清单作用域与 reader 请求不符时拒绝。证据：幂等、路径和 scope mismatch 用例通过。

#### T08 PDIR 来源合并与摘要矩阵（关联 `T08`）

- [x] **C08-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-expectation.spec.ts packages/patent/patent-tools/tests/figure-pdir-digest.spec.ts packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts` 通过。证据：连同来源契约/合并测试 5 个文件、63 项通过。
- [x] **C08-2** `[单测]` **旧制品摘要零漂移**：既有 expectation、digest 与 artifact build 测试中的未绑定来源机械图摘要保持原基线；新增来源命名空间只匹配 `cad_*` 引用，旧 PDIR 不含这些引用。证据：既有 5 文件回归全部通过。
- [x] **C08-3** `[单测]` 绑定来源后 `document.sources` 含 bundle 与导出模型引用，单模型所有视图得到 `view.sourceContent`，多模型保留全部文档来源而不伪造单一视图引用；只换 bundle 或模型引用都会改变 `figureSourceDigest` 和制品摘要。证据：`figure-pdir-cad-source-contract.spec.ts` 与 merge 测试通过。
- [x] **C08-4** `[单测]` 同一 `ref` 不同摘要合入抛 `PdirCompileError`；来源绑定制成品通过 `assertDrawingArtifact`/`assertDrawingArtifactV2`。证据：冲突与 v2 构造断言通过。

#### T09 `build_pdir_figure_artifact` 绑定来源（关联 `T09`）

- [x] **C09-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-artifact-tool.spec.ts packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts` 通过；无 `cad_source_ref` 时 `sourceIntegrity: 'not_assessed'` 且其余输出与旧基线一致；来源、登记、解析快照与状态都只接受 `{ ref, sha256, mediaType }` 形式的不可变引用，`cad_mapping_ref`/当前指针不属于输入。 证据：2026-12-24 `figure-pdir-artifact-tool.spec.ts`（15 passed）、`figure-pdir-artifact-build.spec.ts` 等 27 文件定向回归 `398 passed / 2 skipped`，新增 `figure-pdir-artifact-cad-source.spec.ts` 断言未传来源为 `not_assessed` 且输入只接受不可变引用。
- [x] **C09-2** `[单测]` `cad_source_ref` 指向的清单或模型在 CAS 中缺失/被篡改时，`prepare` 和 `build` 都返回失败（抛对应 `PatentToolError`），**包括把 `cadSourceGate` 设为 `'off'` 或 `'warning'` 时也不放行**（完整性错误不降级为 warning）。 证据：`figure-pdir-artifact-cad-source.spec.ts` 对缺失/篡改 CAS 在 `prepare`/`build` 均断言 `PatentToolError`，并覆盖 `off`/`warning`/`error` 下完整性错误始终失败。
- [x] **C09-3** `[单测]` 来源绑定流程全通：导入 → 独立解析出不可变快照 → `prepare` 返回 `semanticDigest` → 签发 receipt → `build` 输出 `artifactRef` 与 SVG；`sourceIntegrity === 'verified'` 只表示来源完整，`evidenceLevel` 与清单一致，整图检查状态另由 `FigureCheckReport` 或相应构建结果给出。只覆盖无来源 PDIR 的旧 receipt 被拒。 证据：`figure-pdir-artifact-cad-source.spec.ts` 与 `figure-cad-source-real.spec.ts` 跑通导入 → 独立解析快照 → prepare → build；旧无来源语义摘要签发的 receipt 被拒，`sourceIntegrity=verified` 与 `evidenceLevel` 分开报告。
- [x] **C09-4** `[单测]` 投影模型字节来源正确：输入 `model_path` 指向的外部文件在导入后被替换为另一个模型（字节不同），构建出的 SVG/几何仍对应 CAS 中的导出模型字节，而不是外部被替换的文件（或显式拒绝路径与来源不一致，以选定实现为准并在测试中锁定）。 证据：`figure-pdir-artifact-cad-source.spec.ts` 导入后覆盖外部 `model_path` 字节，捕获的投影路径仍指向 CAS；`figure-cad-source-real.spec.ts` 把外部 STEP 改为非模型文本后真实 FreeCAD 仍成功投影 CAS 字节。
- [x] **C09-5** `[需 FreeCAD]` 本机有 `freecadcmd` 时执行 `pnpm exec vitest run packages/patent/patent-tools/tests/figure-freecad-pdir-real.spec.ts`，全绿；提供方在独立解析后改为返回不同值，prepare/build 对同一快照产生相同结果且调用次数为零；制品中的登记、映射、解析快照和实际模型字节均可离线重算摘要。 证据：2026-12-24 本机 `freecadcmd` 下 `figure-freecad-pdir-real.spec.ts` `7 passed`、`figure-cad-source-real.spec.ts` `1 passed`；独立解析后修改提供方返回值，prepare/build 与最终几何保持快照坐标，提供方调用计数保持 1，来源/登记/映射/解析快照/模型字节全部离线重算通过。

#### T10 `generate_structure_figure` 报告与复用键（关联 `T10`）

- [x] **C10-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/structure-figure-tool.spec.ts packages/patent/patent-tools/tests/figure-render-reuse.spec.ts` 通过。 证据：2026-12-24 `structure-figure-tool.spec.ts` 与 `figure-render-reuse.spec.ts` 共 141 项通过。
- [x] **C10-2** `[单测]` 不传来源时输出 `sourceIntegrity === 'not_assessed'` 且旧字段结构不变；传有效来源时只输出 `sourceIntegrity: 'verified'` 与正确 `evidenceLevel`，不输出整图 `passed`；SVG 来自 CAS 模型字节。`export-only` 的来源限制在预览结果中如实可见，不因正式门禁配置被改写。 证据：新增 `figure-structure-cad-source.spec.ts` 断言无来源 `not_assessed`、有效来源 `verified` 与 `export-only`、限制进入 warnings、不返回 `passed`，实际投影路径为 CAS 文件。
- [x] **C10-3** `[单测]` fake render port 计数断言：同参数同来源连调两次第二次命中 reuse（render 调用 1 次）；第二次只换 `cad_source_ref`（保持 `model_path` 与模型 sha256 不变）时 reuse 不命中（render 调用变为 2 次）且返回新来源信息；外部模型文件变化时原有哈希失效逻辑仍生效。 证据：`figure-structure-cad-source.spec.ts` fake render port 计数为 1→复命中→换 bundle 变 2；无来源外部文件变化仍从 1 变 2。

#### T11 门禁配置、持久化核查与文档（关联 `T11`）

- [x] **C11-1** `[单测]` `config.spec.ts` 和表驱动契约测试通过：`cadSourceGate` 默认 `off`、非法值拒绝；对无来源旧调用、有效 `authored`、有效 `export-only`、完整性错误四行在 `off/warning/error` 下的结果逐一断言。无来源均不阻断；完整性错误均失败；`export-only` 仅 `error` 阻断正式构建；预览工具不使用正式门禁。 证据：`config.spec.ts` 与 `figure-pdir-artifact-cad-source.spec.ts` 表驱动覆盖三档门禁，`off/warning` 仅 `export-only` 记录限制或警告、`error` 阻断；完整性错误三档都失败；预览工具不受门禁影响。
- [x] **C11-2** `[命令]` `pnpm run verify-config-catalog && pnpm run verify-config-source-ownership` 退出码 0（`docs/config-catalog.md` 由生成脚本更新而非手改）。 证据：2026-12-24 `verify-config-catalog` 报告 3 artifacts up to date，`verify-config-source-ownership` 通过。
- [x] **C11-3** `[命令]` `pnpm run verify-persistence-changes` 退出码 0；若输出报告非空 `changes`，已确认哪些 Session 根类型受影响，并在只有确属 Session 持久化类型变更时按 `reviewing-persistence-type-changes` 记录（案卷 JSON 本身不强行录制 Session 变更记录）。 证据：2026-12-24 将 `2026-12-21-response-identifiers` 按时间顺序接在 `2026-09-26-transport-cause-diagnostic` 之后，重算该记录及后续 `2026-12-23-max-tokens-lowered-cap` 的合并 schema 与 after 摘要；`pnpm run verify-persistence-changes` 通过并输出 `95 roots match 71 history records`，`verify-persistence-catalog` 与持久化格式测试通过。本次只修复已提交的历史合并记录，没有改变任何当前 Session 持久化根或运行时代码。
- [x] **C11-4** `[命令]` `pnpm run test:docs` 退出码 0（含中英翻译配对、文档预算等快速门禁）；若新增配置表或修改了生成物关联页面，按需执行 `pnpm run doc-sync` 并审查 diff。 证据：2026-12-24 `pnpm run test:docs` `31 passed, 0 failed`；tool/config 生成物与双语配对已同步。

---

### M2：部件映射与逐视图锚点（阶段 2）

#### T12 独立部件登记、迁移与稳定 `componentId`（关联 `T12`）

- [x] **C12-1** `[单测]` 新增 `figure-cad-component-registry.spec.ts` 与既有 compile/roundtrip 测试通过：登记版本严格校验，新建两个同名部件得到不同宿主身份，修改名称、别名、标号或停用只产生新版本，不改 `componentId`。 证据：`figure-cad-component-registry.spec.ts` 与 core `figure-cad-binding.spec.ts` 通过，两个同名部件获得不同宿主身份，修改只产生新不可变版本。
- [x] **C12-2** `[单测]` 提供指定登记版本时，同一部件在两图中拥有同一 `componentId`；改号后身份不变，调整 callout 顺序后仍一一对应。标号表只保存 numeral→componentId 分配，不能创建替代身份。 证据：`figure-cad-component-registry.spec.ts` 验证跨图稳定身份、改号与 callout 重排不变；标号分配必须引用启用登记身份。
- [x] **C12-3** `[单测]` 不提供映射的旧输入编译输出与基线 fixture 逐字段相等（组件 id 仍为原规则），`projectProjection` 往返输出仍满足 `callouts.length === figure.components.length` 与 `numeral` 非空约束。 证据：`figure-pdir-roundtrip.spec.ts` `33 passed / 2 skipped`（结构基线仅补记新增 `sourceIntegrity=not_assessed` 字段，旧 SVG/清单字节不变）。
- [x] **C12-4** `[单测]` 旧 `.sati/figure-numerals.json` 中以 numeral 充当 componentId 的记录不自动登记；只有调用方逐项提交确认映射才生成迁移记录，未确认或冲突项保留旧路径并标记不能进入来源绑定正式流程。 证据：登记表不读取旧 `.sati/figure-numerals.json`；迁移必须 `confirmed:true`，未确认请求被测试拒绝。
- [x] **C12-5** `[单测]` 模型可见或宿主登记入口能新建、改名、启停和确认迁移，返回不可变登记引用；登记记录不含 numeral。改号只生成新的标号分配，不生成新部件登记版本；跨案件/项目不能写入或读取他项目登记。 证据：`register_cad_component` 工具用例与 `registerCadComponents` 项目作用域隔离用例通过，登记记录不含 numeral，改号只更新标号表。

#### T13 映射表类型与纯校验（关联 `T13`）

- [x] **C13-1** `[单测]` `pnpm exec vitest run packages/patent/patent-core/tests/figure-cad-binding.spec.ts` 通过；`binding-sample.json` 往返 canonical 字节一致。 证据：`packages/patent/patent-core/tests/figure-cad-binding.spec.ts` 5 项通过，fixture canonical 字节往返一致。
- [x] **C13-2** `[单测]` 负向覆盖：每行 `componentId` 必须存在于所引用登记版本；把 numeral 或名称当身份、行内重复 `componentId`、同一行重复 `ruleId`、`cadObject` 空串/含控制字符、把世界坐标当唯一长期身份字段、作用域判别联合字段与必填 id 不匹配均拒绝。 证据：同一 core 测试覆盖未登记/标号冒充身份、重复 componentId 与 ruleId、空/控制符/裸 Face CAD 对象、point3d 身份与非法作用域。

#### T14 映射存储、登记工具与当前指针（关联 `T14`）

- [x] **C14-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-binding-store.spec.ts` 通过：重复写同内容得同一 `cad_binding_table@<sha256>` ref；修改内容写产生新 ref，旧 ref 读回内容逐字节不变且文件只读。 证据：`figure-cad-binding-store.spec.ts` 验证同内容同 ref、修改生成新 ref、旧版本只读且内容不变。
- [x] **C14-2** `[单测]` 当前指针隔离：两个不同 `caseId` 或两个不同 `ProjectRef`（同 `matterId` 不同 `projectId`）各自推进当前指针，读取 A 的当前指针只返回 A 的映射版本，绝不返回 B 刚写入的版本。 证据：同一测试以相同 `matterId` 两个 `projectId` 分别发布指针并独立读取。
- [x] **C14-3** `[单测]` 并发基线：读取同一基线后并发/先后发布两个不同目标版本，第二个基于旧基线的发布抛 `file_conflict` 且文件仍为第一个版本；当前指针指向 sha256 被篡改的映射文件时读取报错。 证据：旧基线发布第二个不同版本报 `file_conflict`，当前仍为第一版本；篡改映射资源后读取报 `PatentToolError`。
- [x] **C14-4** `[单测]` 模型可见保存工具使用当前作用域登记版本建立映射，返回不可变资源引用；调用方不能注入摘要、绝对路径或把映射写到其他案件/项目。工具不修改任何附图制品或审批。 证据：`save_cad_binding_table` 只使用当前登记版本，拒绝未登记身份与额外摘要/路径字段，不写附图或审批。

#### T15 映射解析快照与两阶段一致性（关联 `T15`）

- [x] **C15-1** `[单测]` `figure-cad-mapping-resolver.spec.ts` 通过：公开 `resolve_cad_mapping` 调用提供方，写出 `cad_mapping_resolution@<64hex>` 并返回引用；快照绑定来源、指定登记版本和映射版本。登记、映射、解析快照及模型引用都进入绑定图的 `document.sources`/`view.sourceContent`。 证据：`figure-cad-mapping-resolver.spec.ts` 验证公开工具写出 `cad_mapping_resolution@`，并在 `figure-cad-source-real.spec.ts` 断言登记、映射、解析快照、bundle 与模型均入 `document.sources`。
- [x] **C15-2** `[单测]` **跨阶段防漂移**：在第一次解析完成后改变 fake provider 的返回值（模拟 CAD 模型拓扑或坐标后续变了），仅持解析快照 ref 执行 `prepare` 和 `build`（fake render port），二者得到的 `callouts` 坐标/`model` 与 `semanticDigest` 完全一致；断言 provider `resolveObjects` 在 `prepare`/`build` 中被调用次数为 0。 证据：fake provider 与真实 FreeCAD 两个用例都在解析后改变提供方返回值，prepare/build 的坐标、model、`semanticDigest` 不变且提供方调用计数不增。
- [x] **C15-3** `[单测]` 越界与归属拒绝：组件身份不属于快照指定的登记版本时拒绝解析；来源、登记、映射或作用域互不一致时拒绝；装配解析出的 `model` 下标超出导出模型列表时拒绝。 证据：`figure-cad-mapping-resolver.spec.ts` 拒绝来源/登记/映射跨版本不一致、未登记部件与越界 model 下标。
- [x] **C15-4** `[单测]` 解析状态门禁：解析快照中必需部件状态为 `ambiguous` 或 `missing` 时，正式来源绑定 `build` 明确失败（错误消息含具体 `componentId` 与状态），不回退到原 `point3d` 或任意邻近顶点；篡改映射解析快照文件字节后 `prepare`/`build` 均失败。 证据：`missing` 快照在 prepare 明确报告具体 componentId 与状态；快照字节篡改后 prepare/build 均失败，不回退手填坐标。
- [x] **C15-5** `[单测]` 工具契约中 `build_pdir_figure_artifact` 只声明 `cad_mapping_resolution_ref`，不声明 `cad_mapping_ref`；公开解析工具是唯一在生成前调用提供方的方法。对同一快照执行 prepare/build 时提供方计数保持零。 证据：工具契约断言只有 `cad_mapping_resolution_ref`；解析工具是模型侧唯一调用 provider 的入口，真实与 fake prepare/build 调用计数均为零增长。

#### T16 脚本逐视图候选与遮挡不画引线（关联 `T16`）

- [x] **C16-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-freecad-structure-script.spec.ts packages/patent/patent-tools/tests/figure-freecad-pdir.spec.ts` 通过；不传候选参数时 `buildStructureScript` 产出的 payload/SVG 输入与基线 fixture 一致。 证据：`figure-freecad-structure-script.spec.ts` 与 `figure-freecad-pdir.spec.ts` 通过；无候选 payload 不新增 `anchorCandidates` 键。
- [x] **C16-2** `[单测]` fake render port 测试：已确认 `occluded` 的视图允许没有该 callout 的 leader/numeral，`solveFreeCadProjection` 不把数量少等同于串号，`assertFigureLayout` 仍执行全部呈现属性校验；独立正式覆盖检查在另一指定视图可见时通过。若所有视图均 `occluded` 或缺席，正式路径阻断；`not_assessed` 不冒充遮挡。 证据：`figure-cad-anchor-candidates.spec.ts` fake port 验证 front 遮挡不画 leader/numeral、rear 可见通过覆盖，全遮挡或未评估阻断并保持 `assertFigureLayout`。
- [x] **C16-3** `[需 FreeCAD]` 真机测试：两个零件使部件 B 的锚点在 `front` 被 A 完全遮挡、在 `rear` 可见。来源绑定正式路径允许 `front` 不带 B 的引线/件号，并要求 `rear` 可见，因此整图可因覆盖规则通过；若移除 `rear` 的可见性则阻断。旧调用不传候选时 SVG 与基线一致。候选按一个已命名的固定规则优先级选择，不保留二选一实现。 证据：真实 FreeCAD `figure-freecad-pdir-real.spec.ts` 新增用例通过：front 遮挡省略标号、rear 可见满足覆盖，仅保留 front 时阻断；旧结构 golden SVG 字节不变。
- [x] **C16-4** `[单测]` 跨视图可见性不借用：构造视图 1 候选全 `occluded`、视图 2 有 `visible` 候选，解析结果中视图 1 状态保持 `occluded`/`not_assessed`，不因视图 2 可见而改写成 `visible`；持久映射/快照不依赖 `AnchorId` 序号（候选顺序调整后 `componentId`/`ruleId` 关联不变）。 证据：fake port 用例保持 front `occluded`、rear `visible`，不互借；候选通过 `componentId` 与 `ruleId` 进入快照，不依赖 AnchorId 序号。

#### T17 映射核对发现与四态（关联 `T17`）

- [x] **C17-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-binding-checks.spec.ts` 通过：一件冲突绑定、一号多部件、必需部件未映射、锚点遮挡/未评估分别产生预期的 `check` id 与 `severity`；用 `aggregateFigureStatus` 聚合，`blocking` 对应 `failed`，`manual` 或无证据 `not_assessed` 对应 `not_assessed`。 证据：`figure-cad-binding-checks.spec.ts` 覆盖 binding-conflict、numeral-shared、required-component-unmapped、anchor-not-assessed 的 advisory/manual/blocking 与四态聚合。
- [x] **C17-2** `[单测]` 无映射旧图调用既有检查（含 `pdir-checks.ts` 若被触碰）：输入无映射时输出 `FigureCheckReport` 与基线完全相同，不新增误报 finding；标号重复/冲突测试扩展（如 `figure-consistency.spec.ts`）通过。 证据：无映射输入返回 `not_applicable` 且 findings 为空；未修改旧 `pdir-checks.ts` 输出路径，旧图回归保持通过。

---

### M3：几何准入、状态与影响（阶段 3）

#### T18 准入配置与纯评估（关联 `T18`）

- [x] **C18-1** `[单测]` `config.spec.ts` 与 `figure-cad-admission.spec.ts` 通过；`pnpm run verify-config-catalog` 退出码 0；所有准入阈值可经 `Config` 字段覆盖（grep 准入实现无绕开 Config 的魔法数值阈值）。
- [x] **C18-2** `[单测]` 纯评估器区分用途：`schematic` 用途的提示级几何问题不阻断（`severity: 'advisory'`，状态非 `failed`）；`formal-structure`/`formal-assembly` 在要求的测量/检查证据缺失时返回 `not_assessed` 而非 `passed`，在已测失败项返回 `failed`。

#### T19 FreeCAD 几何预检（关联 `T19`）

- [x] **C19-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-precheck.spec.ts` 通过：预检 JSON 解析严格（缺字段/NaN/非数组拒绝）；输出声明的模型 sha256 与实际 CAS 文件 sha256 不符时拒绝该证据。
- [x] **C19-2** `[需 FreeCAD]` 真机预检：对有效 STEP fixture（如 `packages/patent/patent-tools/tests/fixtures/` 内既有支架/孔板模型）返回 `isValid: true`、闭合壳且哈希匹配；对构造的坏几何（null shape、开放壳或非闭合实体）返回对应失败字段，评估器在正式用途下判 `failed` 而非仅写入非阻断 `modelWarnings`。
- [x] **C19-3** `[单测]` 子进程生命周期：透传同一 `AbortSignal`（取消时以 `tool_aborted` 或对应取消分类结束，无悬挂子进程）；超时与非零退出码映射为带原因的失败，不当作通过。

#### T20 派生状态（关联 `T20`）

- [x] **C20-1** `[单测]` 状态清单 schema 与纯校验测试通过：`parentBundle.sha256` 与实际父 bundle 不符、缺作者参数/状态类型非法、`derivedExport` 引用缺失均拒绝；`cad_state_manifest@<sha256>` 进入 `document.sources` 与 `figureSourceDigest`。
- [x] **C20-2** `[单测]` 多视图状态规则：同图默认各视图共用同一来源与状态；显式声明同图两个视图不同状态时，按实现选定契约处理（支持逐视图模型并校验关联，或明确报不支持错误——绝不静默让所有视图用同一文件却标两个状态）。
- [x] **C20-3** `[需 FreeCAD]` 作者指定爆炸状态用例：使用提供方/作者导出的爆炸位姿模型（非工具 `exploded=true` 重排），生成图的模型来源 sha256 等于该爆炸状态导出文件 sha256，载荷 `exploded` 为缺省/`false`，`warnings` 不把它描述成启发式自动爆炸；旧 `exploded: true` 启发式用例仍正常。

#### T21 显式豁免（关联 `T21`）

- [x] **C21-1** `[单测]` `figure-cad-waiver.spec.ts` 通过：只有独立授权主体签发且摘要匹配的 `cad-admission-waiver` 才豁免；无 receipt、签名错误、摘要不符，以及有效的 `evidence-confirmation` 或 `figure-semantic` 回执均不能豁免。
- [x] **C21-2** `[单测]` 精确范围：豁免只覆盖列明的 `checkId` 和 `ruleVersion`；尝试用 `'*'` 或空 `waives` 构造豁免被 schema 拒绝；同一豁免未覆盖的其他阻断 finding 仍使结果 `failed`。
- [x] **C21-3** `[单测]` 失效条件：模型/bundle sha256 变化、映射 sha256 变化、检查规则版本变化三种情况分别使原豁免失效；被豁免的条目在报告中仍可见（带 waiver 引用或显式标记），不被静默删除。

#### T22 影响报告（关联 `T22`）

- [x] **C22-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-source-impact.spec.ts` 通过：legacy 下引用旧 bundle 的图被全部列出（含 `putContentAddressed` 写入但 `index.json` 未收录的 artifact——测试明确断言能找到该图）；未引用该 bundle 的其他图不出现在影响列表。
- [x] **C22-2** `[单测]` 项目隔离：同一 `matterId` 下 `projectA` 与 `projectB` 各有引用同一 bundle ref 的图时，对 `projectA` 生成的影响报告只含 `projectA` 的图，不含 `projectB`。
- [x] **C22-3** `[单测]` 影响报告内容完整：每张受影响图列出 `figureNumber`/`figureId`、旧/新来源引用、`artifactRef`、失效审批范围（`figure-semantic` 与 `figure-delivery`）及说明书 `SpecLinkFinding` 建议（如有）；调用前后所有图当前指针文件 sha256 不变、无任何自动重签 receipt 产生；报告 JSON 入 CAS 且 ref 可重读。


M3 实现证据（2026-12-24）：审阅修复后定向 Vitest 共 `136 passed`，另含真实 FreeCAD 有效/空 shape 预检与作者爆炸状态出图；正式构建使用独立签发者批准的豁免、多模型精确豁免、受管状态往返、CAS-only 预览与适配器来源内容绑定均有回归覆盖。`pnpm run typecheck`、`pnpm run build`、`pnpm run lint`、`pnpm run test:docs`（31/31）与配置/工具目录门禁均通过。

---

### M4：权项事实证据（阶段 4）

#### T23 几何事实类型（关联 `T23`）

- [x] **C23-1** `[单测]` `packages/patent/patent-core/tests/figure-cad-geometry-fact.spec.ts` 通过：五种 `kind` 样例解析与规范化序列化往返一致；`observation` 三态词汇严格限定。
- [x] **C23-2** `[单测]` 边界校验：`not_assessed` 携带测量数值结论、缺 `unit`、缺来源 bundle 版本 sha256、非法 `mediaType` 或证据 ref 时拒绝。

#### T24 覆盖矩阵与工作台 DTO（关联 `T24`）

- [x] **C24-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-feature-coverage-matrix.spec.ts packages/patent/patent-tools/tests/figure-coverage-matrix.spec.ts` 通过；不传 `geometryFactRefs` 的既有测试输入输出矩阵逐字节/逐字段等于基线。
- [x] **C24-2** `[单测]` 带几何事实引用的输入在矩阵行中返回对应事实引用与观察摘要，但原五态 `status` 不被事实引用自动提升（如 `contradiction` 仍保持 `contradiction`）；`not_assessed` 事实不被汇总成“已支持”。
- [x] **C24-3** `[命令]` 工作台覆盖矩阵 DTO 变更测试通过：`pnpm exec vitest run packages/patent/patent-workbench/tests`；若触碰前端文案，另执行 `pnpm run verify-client-ui-i18n` 退出码 0。

#### T25 专业确认与失效（关联 `T25`）

- [x] **C25-1** `[单测]` `figure-cad-claim-confirmation.spec.ts` 通过：用部署测试密钥经 `signApprovalReceipt`（scope `evidence-confirmation`）签发的回执验签与摘要校验通过。
- [x] **C25-2** `[单测]` 四类输入分别单独变化（事实 sha256、bundle sha256、映射版本 sha256、工作状态 sha256）都使重算 `evidenceDigest` 改变，旧确认被判定为 `stale`（失效），不会恢复 `confirmed`。
- [x] **C25-3** `[单测]` 防伪：只在普通 JSON 里写 `confirmedBy`/`confirmedAt`、无签名 receipt、错误 issuer 或未受信任 verifier 时，均不能得到已确认状态。
- [x] **C25-4** `[单测]` 法律结论边界：回执有效但结论为 `unsupported` 或 `pending` 时不报通过；几何事实 `observed`（例如孔存在）本身也不触发任何 `decision` 自动变为 `supported`（代码路径无此隐式赋值）。


M4 实现证据（2026-12-24）：核心/工具 M4 定向测试 `37 passed`，工作台全套 `102 passed`，客户端 V2 请求测试 `11 passed`；覆盖五类几何事实、覆盖矩阵事实摘要、DTO V2 透传、HMAC `evidence-confirmation` 验签、事实/bundle/映射/状态四类失效、防伪与 `pending/unsupported` 不通过。`pnpm run typecheck`、`pnpm run lint`、`pnpm run build` 与文档/目录/依赖门禁均通过。

---

### M5：三维复核意见（阶段 5）

#### T26 复核线程类型与存储（关联 `T26`）

- [x] **C26-1** `[单测]` 复核线程类型与存储测试通过：canonical 序列化稳定，新修订产生新 sha256 且不覆盖旧版本字节；附件 `SourceContentRef` 可重读且 sha256 匹配。
- [x] **C26-2** `[单测]` 纯校验：`status: 'closed'` 缺少 `resolutionReceiptRef`（或授权凭据引用）时拒绝；只用 `Face13` 或裸 `AnchorId` 作重定位身份字段的记录不符合类型约束（字段上不存在该长期身份语义，或纯校验拒绝以裸拓扑编号替代 `componentId`+`ruleId`）。

#### T27 权限门禁与重定位（关联 `T27`）

- [x] **C27-1** `[单测]` `appendAgentNote` 测试：无论模型/调用方在入参里传什么 `status: 'closed'` 或额外字段，写入新版本最多到 `addressed`，历史 `messages` 全部保留。
- [x] **C27-2** `[单测]` `closeReviewThread` 测试：伪造 `reviewer` 字符串、无效签名或不匹配线程当前版本摘要的回执均被拒绝；持有效宿主授权回执时状态变为 `closed` 且写入 `resolutionReceiptRef`。
- [x] **C27-3** `[单测]` 新来源重定位：模拟新几何下 `ruleId` 解析为 `ambiguous` 或 `missing` 时，线程新版本状态为 `invalidated`（或待处理），旧版本记录字节逐字节不变，原意见文本和定位附件完整保留。

#### T28 意见视图投影（关联 `T28`）

- [x] **C28-1** `[单测]` `cad-review-projection` 测试通过：同一意见在视图 A 报告 `visible`、视图 B 报告 `occluded`（不跨视图借结论）；无可见性证据时返回 `not_assessed`；部件在 PDIR-G 中不存在时返回未定位原因而非借用其他部件锚点。

#### T29 工作台只读 Remote（关联 `T29`）

- [x] **C29-1** `[单测]` `pnpm exec vitest run packages/patent/patent-workbench/tests` 通过：新增端点在 viewer/liveshare 非 owner 身份下被拒；跨 `caseId` 或缺 `projectId` 的受管项目查询返回明确 `PROJECT_REQUIRED`/`PROJECT_NOT_FOUND`/跨案错误码而不泄露其他项目数据；若 `liveshare` 端点表为显式枚举，新增端点已在表中且为 owner-only。
- [x] **C29-2** `[单测]` 能力契约：`workbench-capability-contract.spec.ts` 通过；默认配置下只读来源/线程查询可标可用（或按数据存在性如实返回），受限编辑/正式交付能力行不被误标为可用。

M5 实现证据（2026-12-24）：核心与存储定向测试 `10 passed`（canonical 往返、旧版本字节不变、关闭缺回执与拓扑身份拒绝、附件摘要重读）；权限/重定位与投影定向测试 `9 passed`（代理只能追加、伪造/无效签名/错摘要回执拒绝、有效 `evidence-confirmation` 关闭、歧义重定位转 `invalidated` 且保留历史消息/附件、逐视图投影与偏移换算、多锚点歧义与锚点级证据）。工作台全套 `106 passed`：旧案卷与受管已提交线程读取、`parentRevisionSha256` 链头选择、`case`/`project` 作用域隔离、缺失或跨 Matter 的 `ProjectRef` 返回 `PROJECT_NOT_FOUND`、仅项目案件共享读取返回 `PROJECT_REQUIRED`、关闭回执校验与状态失效范围、几何事实从已校验来源重读，默认能力表与 `liveshare` 端点分类测试通过；`liveshare` 全套 `1502 passed`。`pnpm run typecheck`、`pnpm run lint`、`pnpm run build`、`test:docs`，以及导出 JSDoc、包依赖、类型化错误、`verify-no-unknown-casts`、Cordis 目录/API、客户端/工具/配置目录、翻译配对与技术债计数门禁均通过。`pnpm run duplication` 仍报告 21 对既有克隆（在 `HEAD` 同样存在）；M5 新增的线程、存储、服务与投影四个源码文件未报告克隆对。

---

### M6：复杂线稿与涂黑（阶段 6）

#### T30 `typeRef` 历史版本解析（若执行 `T30`）

- [x] **C30-1** `[单测]` 在 `T30` 改造前保存的 `mechanical.structure`、`mechanical.assembly`、`mechanical.section` v1 `typeRef` 制品 fixture，在新 schema/插件版本注册后仍通过 `assertDrawingArtifact` 和 `assertDrawingArtifactV2`。
- [x] **C30-2** `[单测]` 篡改校验仍有效：修改旧制品 `pdir` 载荷字段或伪造 `typeRef.digest`/`version` 时仍抛 `FigureArtifactError`（历史兼容不变成不校验）。

#### T31 可见边类别与轮廓策略（关联 `T31`）

- [x] **C31-1** `[单测]` 无策略参数时 `parseViewSvg` / `toGeometryElement` 输出与基线一致（仍按线宽区分 `outline`/`edge`）；带显式边类别属性的 SVG 映射到预期角色，非白名单 SVG 标签/非 `translate` transform 仍 fail loud。
- [x] **C31-2** `[需 FreeCAD]` 真实含圆角/样条零件测试：FreeCAD 输出能区分的类别已验证，默认策略不删除技术边界；开启明确列出的非技术边删除策略后，原投影 SVG 与处理后 SVG 均已存 CAS（两份 `SourceContentRef` 可读回），按视图报告准确列出删除的边类别与数量。

#### T32 剖视涂黑（关联 `T32`）

- [x] **C32-1** `[单测]` 剖视 schema/roundtrip 测试通过（若改 `SECTION_HATCH_SCHEMA`，`T30` 已完成且 `C30-1`/`C30-2` 勾选）；未开启涂黑的旧剖视图 payload、SVG 与基线逐字节一致。
- [x] **C32-2** `[单测]` **孔洞不被填死**：带圆孔的涂黑零件经 `renderPdirGeometry` 生成 SVG 后，用点包含/几何采样或明确 `fill-rule` 断言证明圆孔中心不被实心覆盖（不能只是 `fill="black"` 把整个外多边形涂死）。
- [x] **C32-3** `[单测]` 复核联动：引线文字或数字落在涂黑实心区域上时，现有渲染检查产生对应遮挡/压盖 finding；`fill: 'solid'` 实心区域遮挡逻辑正常触发而非被跳过。

#### T33 目录、技能引用与双语文档同步（关联 `T33`）

- [x] **C33-1** `[命令]` 按本次触及面运行工具/配置/Cordis 生成器并审查 diff，随后对应 `verify-tool-catalog`、`verify-config-catalog`、`verify-cordis-*` 均退出 0。
- [x] **C33-2** `[命令]` `verify-patent-core-exports`、`verify-export-jsdoc`、`verify-repository-references` 与 `test:docs` 退出 0；受影响中英 README、子系统文档和技能引用已同步，生成文档未手改。

#### T34 升级指南与推送前检查（关联 `T34`）

- [x] **C34-1** `[命令]` 若默认门禁、默认图面行为或公开 API 有外部可感知变化，升级指南存在且 `verify-upgrade-guides` 退出 0；回退配置和受影响调用写清。
- [x] **C34-2** `[命令]` 按实际改动面完成 `build:artifacts`、目标测试与相关门禁、`build:check`、`typecheck`、`lint`、`verify-persistence-changes`、必要快照及 `git diff --check`；所有执行结果与未本机执行项的 CI 证据记入证据模板。

M6 实现证据（2026-12-25）：`figure-artifact-v2.spec.ts` 通过升级前保存的 `mechanical.structure`、`mechanical.assembly`、`mechanical.section` v1 `typeRef` fixture，经 `assertDrawingArtifact` 与 `assertDrawingArtifactV2` 均可读，篡改 payload、摘要或版本仍抛 `FigureArtifactError`；旧 `typeRef` digest 保持不变。`patent-tools` 全套测试 `255 passed / 2 skipped`（`4981 passed / 6 skipped`），其中真实 FreeCAD 用例在本机 FreeCAD 26.3.0 通过：无策略及显式空策略保持原几何且不写边标注；边分类避开共享顶点并按直线中点与三次贝塞尔内部点采样，圆角 fixture 的 `outline` 与 `curve` 全部保留；闭合样条在仅可见投影中不出现 `seam`，开启 `show_hidden` 后暴露接缝，删除 `seam` 时 `outline`/`curve` 数量与原投影一致，原投影/处理后 SVG 两份 CAS 引用均可读回，分解装配视图同样产出两类引用。剖视 `solid` 用例验证公开 `SECTION_INPUT_SCHEMA`、矢量构建器、`sections.source` 跳过剖面线生成、schema/roundtrip、`fill-rule="evenodd"` 孔心不填充、材料区填充与文字落涂黑区域的 `text-clearance` finding；历史 v1 制品在重算摘要后若携带仅 v2 允许的 `solid` 会按 v1 schema 拒绝；版本复核把 `fillRule` 变化计为技术几何变化；`build_pdir_figure_artifact` 的 `structure_edge_policy` 参数已透传求解器并返回 `projectionSvgs` 证据。既有 `figure-baseline` 用例继续验证旧剖视 SVG 逐字节不变。目录生成器更新 Cordis API 的 `GeometryFillRule` 签名，工具/配置目录无漂移；`verify-tool-catalog`、`verify-config-catalog`、`verify-cordis-catalog`、`verify-cordis-api`、`verify-patent-core-exports`、`verify-export-jsdoc`、`verify-patent-figure-renderers`、`verify-typed-errors`、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-empty-catch`、`verify-concrete-terms`、`verify-package-dependencies`、`verify-persistence-changes`、`verify-upgrade-guides` 与 `test:docs`（31/31）均退出 0。`typecheck` 5/5、`lint`、`build` 11/11 与 `git diff --check` 通过；`duplication` 仍报告历史基线 21 对，M6 新增文件无克隆且未增加基线。随包专利预设启用 `cadSourcesEnabled`，技能中的四个 CAD 来源工具引用经 `verify-preset-tool-refs` 与预设测试确认可用；未挂 CAD 提供方时解析工具返回明确 `setup_required`。`test:snapshot` 未录制新会话场景，本次没有 Session 事件或回放格式变更。

---

## 第二部分：仓库门禁命令清单（可直接执行）

以下命令默认在仓库根 `/Users/xujian/projects/deepseek-harness` 执行。

### 1. 目标单测打包执行（按里程碑选择）

M1 无 FreeCAD 核心与工具测试集（先确认新增测试文件已加入列表）：

```sh
pnpm exec vitest run \
  packages/patent/patent-core/tests/figure-cad-source.spec.ts \
  packages/patent/patent-workflow/tests/artifacts-cad-resources.spec.ts \
  packages/patent/patent-workflow/tests/artifacts-store.spec.ts \
  packages/patent/patent-tools/tests/cad-source-service.spec.ts \
  packages/patent/patent-tools/tests/figure-cad-source-store.spec.ts \
  packages/patent/patent-tools/tests/figure-cad-binary-cas.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-cad-source-contract.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-expectation.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-digest.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-artifact-tool.spec.ts \
  packages/patent/patent-tools/tests/structure-figure-tool.spec.ts \
  packages/patent/patent-tools/tests/figure-render-reuse.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-source-store.spec.ts \
  packages/patent/patent-tools/tests/config.spec.ts
```

M1 真机 FreeCAD 测试（需 `freecadcmd`）：

```sh
pnpm exec vitest run \
  packages/patent/patent-tools/tests/figure-freecad-pdir-real.spec.ts \
  packages/patent/patent-tools/tests/figure-freecad-real-render.spec.ts \
  packages/patent/patent-tools/tests/figure-freecad-pdir.spec.ts \
  packages/patent/patent-tools/tests/figure-freecad-structure-script.spec.ts
```

受管存储与工作台测试（改动对应包时运行）：

```sh
pnpm exec vitest run packages/patent/patent-case-tools/tests
pnpm exec vitest run packages/patent/patent-workbench/tests
pnpm exec vitest run packages/patent/patent-filing/tests/engine.spec.ts packages/patent/patent-filing/tests/filing
```

（注：最后一行若目录过滤无匹配文件，先用 `Glob`/`ls` 确认 `patent-filing/tests/` 下实际 spec 文件名再执行，确保不因空匹配误判。）

### 2. 生成物更新与校验（成对执行）

只改源码和文档描述，不直接手改生成文件；生成后先 `git diff --stat` 审查变动范围：

```sh
# 工具参数/输出/DESCRIPTION 变更后
pnpm exec tsx scripts/gen-tool-catalog.ts
pnpm run verify-tool-catalog

# Config 字段变更后（生成 catalog 对与记录）
pnpm exec tsx scripts/gen-config-catalog.ts
pnpm run verify-config-catalog

# Context 服务声明变更导致 cordis 目录检查失败时（按报错提示选跑）
pnpm exec tsx scripts/gen-cordis-catalog.ts
pnpm run verify-cordis-catalog
pnpm run verify-cordis-service-keys
pnpm run verify-cordis-api
```

### 3. 静态与仓库专项门禁（按触及面选跑）

涉及专利核心导出、类型、错误码和 JSDoc（M1–M5 几乎都建议跑）：

```sh
pnpm run verify-patent-core-exports
pnpm run verify-export-jsdoc
pnpm run verify-patent-figure-renderers
pnpm run verify-typed-errors
pnpm run verify-no-unknown-casts
pnpm run verify-empty-catch
pnpm run verify-concrete-terms
pnpm run verify-test-skips
```

若涉及技能/preset 工具引用或前端文案：

```sh
pnpm run verify-preset-tool-refs
pnpm run verify-client-ui-i18n   # 仅 client UI 文案变更时
```

### 4. 快照与持久化门禁

- **包内期望输出**（非会话类工具输出/manifest/golden 快照，归属 `patent-tools` 本地）：

```sh
pnpm run test:expected
```

- **keyless recorded-session 回放**（会话驱动的端到端模型可见变化；只读回放不写盘）：

```sh
pnpm run test:snapshot
# 如需过滤：pnpm run test:snapshot -- -t <场景名>
```

- **确需录制/刷新会话快照时**（严格按 `snapshots/AGENTS.md`：通过 `dsh` CLI + shipped profile + scenario patch 录制，owner 审查全部 JSONL/sidecar/workspace diff 后提交；不得把普通单元期望塞进 `snapshots/`）：

```sh
pnpm run test:snapshot:record   # 仅新增场景且已确认场景设计后
# 或修改既有 owner 场景：pnpm run test:snapshot:refresh
```

- **持久化类型核查**（每个 PR 必跑一次）：

```sh
pnpm run verify-persistence-changes
# 或查看结构化详情：pnpm --silent run verify-persistence-changes --json
```

- **禁止事项核对**：不改动已提交 Session JSONL 代际文件名、不用 `test:snapshot:record` 覆盖非 owner 场景、不为案卷 JSON 清单强行写 Session `persistence-changes` 记录。

### 5. 文档与升级指南门禁

```sh
pnpm run test:docs
pnpm run verify-translation-pairing
pnpm run verify-package-readme-model-experience   # 改包 README 时
pnpm run verify-repository-references             # 改子系统文档/引用时
pnpm run verify-upgrade-guides                    # 写升级指南时（改了默认门禁/默认行为必须有升级指南）
```

跨文档结构或生成物联动的较大变更另跑 `pnpm run doc-sync`。

### 6. 提交/推送前最小检查序列（与 `dsh-pre-push-checks` 对齐）

```sh
# 1. 构建产物（source plane 与 artifact plane 不混用）
pnpm run build:artifacts

# 2. 上述目标单测 + 相关门禁脚本（按本次改动面勾选）

# 3. 构建检查、类型与 lint
pnpm run build:check
pnpm run typecheck
pnpm run lint
```

补充说明：

- 若 `lint` / `typecheck` 因沙箱限制失败，按根 AGENTS.md “Host sandbox failures” 凭沙箱证据申请最窄权限原样重试，不改测试或绕过门禁。
- 新增跨包公开服务或导出后，建议补跑 `pnpm run hygiene`（publint / package 依赖与 NodeNext 消费检查），确保新导出在 `lib/` 构建产物下可用。
- 提交前确认 `git diff --check` 无输出（末尾空行/空白检查），所有文本文件以恰好一个换行符结尾。

---

## 第三部分：阶段退出与首个里程碑放行清单

### A. 阶段 1（来源完整性）独立发布放行条件

- [x] 阶段 1 所有任务的检查项 `C03-*` 至 `C11-*` 已全部 `[x]` 并附证据（或经接口评审批准不纳入阶段 1 的 `T06` 外部适配部分有明确说明，但 `T07` 离线 CAS 重读必须有）。 证据：`C06-6` 由独立 CAD Studio v0.50 适配器与共享 fixture 完成，`C11-3` 的基线历史分叉已独立修复并重跑通过。
- [x] **可追溯闭环实测**：在 `[需 FreeCAD]` 测试中，从 `build_pdir_figure_artifact` 输出的 `artifactRef` 出发，能在不调用外部 CAD 插件的情况下读到：`drawing_artifact` → `pdir.document.sources` 中的 `cad_source_bundle@<sha256>` 清单 + 视图 `view.sourceContent` 导出模型 CAS 引用 → 读回实际模型字节并重算 sha256 与记录一致。 证据：`figure-cad-source-real.spec.ts` 从最终 artifact 的 `pdir.document.sources` 读出 bundle、模型、登记、映射与解析快照，并用只读 CAS 重算全部摘要。
- [x] **防篡改实测**：分别篡改 CAS 中的清单文件字节、模型文件字节，重新走重读/`build` 均明确失败，且无旧 SVG/旧缓存被静默当作新结果交付。 证据：`figure-pdir-artifact-cad-source.spec.ts` 篡改清单/模型后 prepare/build 均失败；真实构建不读取被替换的外部路径。
- [x] **公开入口实测**：仅通过模型可见工具或真实适配器即可完成来源导入并取得引用；不是测试代码直接调用内部写入函数。至少一个 CAD Studio v0.50 真实参考适配器通过共享契约 fixture；未安装它的用户仍可用人工来源导入入口。 证据：`import_cad_source`、`register_cad_component`、`save_cad_binding_table`、`resolve_cad_mapping` 工具用例与独立 CAD Studio v0.50 适配器 `node test/patent-bridge.mjs` 通过。
- [x] **旧索引隔离实测**：CAD 资源写入前后，案卷旧 `artifacts/index.json` 字节、旧读取结果和旧制品写入能力均不变；冻结的旧版读取器不遇未知 CAD 资源名或缺失 run 字段。 证据：T04 `artifacts-cad-resources.spec.ts`、`artifacts-store.spec.ts` 与受管适配测试全部通过，旧索引字节与读取结果未变。
- [x] **旧兼容实测**：未传 `cad_source_ref` 的旧 `prepare`/`build` 生成 PDIR 载荷、`figureSourceDigest`、`typeRef` 与基线一致；历史已存 v2 制品 JSON fixture 通过 `assertDrawingArtifact` 和 `assertDrawingArtifactV2`。 证据：`figure-pdir-roundtrip.spec.ts`、expectation/digest 与 v2 制品既有测试通过；旧 SVG/清单字节不变，仅新增结果字段已记入 golden。
- [x] **摘要与审批联动实测**：绑定来源后更换模型 sha256 产生新的 `artifactDigest` 与 `semanticDigest`，旧 `figure-semantic` 与 `figure-delivery` 回执在新制品上均校验失败。 证据：`figure-pdir-artifact-cad-source.spec.ts`、`figure-cad-mapping-resolver.spec.ts` 与 `figure-pdir-cad-source-contract.spec.ts` 覆盖 semantic/source/artifact 摘要联动及旧 receipt 拒绝。

### B. 首个里程碑（阶段 1 + 阶段 2，计划 §10）放行条件

- [x] 阶段 1 放行条件全部满足，且 M2 所有检查项 `C12-*` 至 `C17-*` 全部 `[x]`。 证据：阶段 1 放行项全部勾选，M2 `C12-1` 至 `C17-2` 均附单测或真实 FreeCAD 证据；`C11-3` 修复后 `verify-persistence-changes` 与 `test:docs` 均通过。
- [x] **稳定身份实测**：部件由独立登记表创建并拥有不可变 `componentId`；改号、改名和调整 callout 顺序后身份不变，同一部件在两图中 `componentId` 相同。旧“标号即身份”记录只有逐项确认迁移后才进入新路径。 证据：`figure-cad-component-registry.spec.ts` 覆盖跨图稳定身份、改名改号与 callout 重排，以及显式确认迁移。
- [x] **公开映射流程实测**：通过公开入口登记映射并独立调用解析工具得到不可变快照；`prepare/build` 只传和读取该快照，提供方调用次数为零。`build_pdir_figure_artifact` 不暴露映射版本或当前指针作为解析输入。 证据：`figure-cad-mapping-resolver.spec.ts` 与 `figure-cad-source-real.spec.ts` 通过公开工具解析一次，prepare/build 只读快照且提供方计数不再增加。
- [ ] **拓扑变化实测**：测试模型经一次实质几何/拓扑修改后，系统输出每张受影响图的标号分类清单（仍有效 / 需移动 / 已失效）并生成影响记录；旧审批不自动迁移到新制品。 说明（2026-12-24）：该条依赖 M3/T22 的影响报告，不属于按任务清单确定的首个里程碑 M0–M2 实施范围。
- [x] **逐视图遮挡实测**：真实 FreeCAD 双零件模型上，某视图锚点已确认 `occluded` 时预览可省略该标号；正式附图因另一指定视图可见而通过必需部件覆盖检查。若所有指定视图均遮挡或未评估则阻断；`not_assessed` 不被写成遮挡。 证据：`figure-freecad-pdir-real.spec.ts` 真实双零件用例通过，front 省略遮挡标号、rear 覆盖放行，仅 front 时阻断。
- [x] **旧图人工路径实测**：未提供映射和来源的旧 `numeral` + `point3d`（或省略 `point3d` 自动选点）调用仍可生成图，SVG 与既有 golden 一致。 证据：`figure-pdir-roundtrip.spec.ts` 旧输入路径通过，结构 golden 的 SVG/清单字节与旧基线一致。

### C. 后续阶段（M3–M6）放行条件

- [x] M3：正式来源准入在 `error` 档下阻断无效/过期模型（完整性错误在任意档阻断）；`Config` 准入阈值全部可配；作者指定工作/爆炸状态可直接出图且与启发式 `exploded` 区分；每次来源/映射变更可产出基于正确反查的影响报告。
- [x] M4：权项特征到几何事实的引用可展示但不被当成法律结论；专业确认 100% 经宿主签名 `evidence-confirmation` 回执校验；几何/映射/状态变化自动使旧确认失效。
- [x] M5：代理只能追加处理说明、只有授权回执能关闭；重定位失败标失效并保留历史不可变版本；工作台只读接口 owner-only 与 `ProjectRef` 隔离测试通过。
- [x] M6：若改 payload schema，`T30` 历史兼容测试已通过且所有历史 v2 制品仍可读；可见边类别与涂黑均有“未开启时旧输出不变”和“孔洞/技术边界不被误删或填死”的实证。
