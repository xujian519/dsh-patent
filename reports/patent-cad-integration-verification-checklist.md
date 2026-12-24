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
- [ ] **C06-6** `[集成]` 独立插件仓库的 CAD Studio v0.50 参考适配器完成真实导出、模型对象标识解析与状态派生的共享契约 fixture；结果通过同一宿主导入操作生成引用。仅注册 fake/test provider 不满足本项。

#### T07 离线 CAS 重读验证器（关联 `T07`）

- [ ] **C07-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-source-store.spec.ts` 通过；验证器在 `patentCadSources` 服务完全未注册（`ctx.get` 为 undefined）的环境下依然完成两类 bundle 的全部校验。
- [ ] **C07-2** `[单测]` 注入 spy/mock 外部 provider：调用 `loadVerifiedCadSource` 全过程对 provider 方法的调用次数为 0。
- [ ] **C07-3** `[单测]` 三种篡改分别失败且错误可区分：清单 JSON 字节被改（sha256 与 ref 不符）、导出模型文件字节被改（原始字节 sha256 与清单 `SourceContentRef.sha256` 不符）、CAS 内文件被删除（缺失错误）；二进制建模源字节往返不被 UTF-8 损坏。
- [ ] **C07-4** `[单测]` 幂等与纯读取：同请求连续执行两次返回相同 `bundleRef`、导出引用与已物化路径，验证器没有文件写入调用；缺少导入阶段产生的投影文件时失败而不是在 `prepare/build` 中补写。清单作用域与调用方不符时拒绝。

#### T08 PDIR 来源合并与摘要矩阵（关联 `T08`）

- [ ] **C08-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-expectation.spec.ts packages/patent/patent-tools/tests/figure-pdir-digest.spec.ts packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts` 通过。
- [ ] **C08-2** `[单测]` **旧制品摘要零漂移**：使用仓库既有 golden/fixture 中未绑定来源的机械图 PDIR-S 调用 `figureSourceDigest`、`caseSemanticDigest`、`caseSourceDigest` 与 `figureTypeRef`，结果与改动前基线值完全一致（测试内固定基线值或对比 fixture 内嵌 `digests`）。
- [ ] **C08-3** `[单测]` 绑定来源后：`document.sources` 含 `cad_source_bundle@<64hex>` 清单引用，各投影视图 `view.sourceContent` 指向导出模型 CAS ref；`caseSemanticDigest`、`figureSourceDigest`、`artifactDigest` 均包含/受来源影响——分别替换清单 sha256 或模型导出 sha256，三者摘要都随之改变（或按设计精确断言每一项的变化关系），且旧 `figure-semantic` receipt 在 `approveSemanticPdir` 被拒。
- [ ] **C08-4** `[单测]` 冲突检查：同一 `ref` 以不同 `sha256` 或不同 `mediaType` 重复合入时抛 `invalid_tool_input`；`assertDrawingArtifactV2` 对新绑定制成品通过。

#### T09 `build_pdir_figure_artifact` 绑定来源（关联 `T09`）

- [ ] **C09-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-pdir-artifact-tool.spec.ts packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts` 通过；无 `cad_source_ref` 时 `sourceIntegrity: 'not_assessed'` 且其余输出与旧基线一致；来源、登记、解析快照与状态都只接受 `{ ref, sha256, mediaType }` 形式的不可变引用，`cad_mapping_ref`/当前指针不属于输入。
- [ ] **C09-2** `[单测]` `cad_source_ref` 指向的清单或模型在 CAS 中缺失/被篡改时，`prepare` 和 `build` 都返回失败（抛对应 `PatentToolError`），**包括把 `cadSourceGate` 设为 `'off'` 或 `'warning'` 时也不放行**（完整性错误不降级为 warning）。
- [ ] **C09-3** `[单测]` 来源绑定流程全通：导入 → 独立解析出不可变快照 → `prepare` 返回 `semanticDigest` → 签发 receipt → `build` 输出 `artifactRef` 与 SVG；`sourceIntegrity === 'verified'` 只表示来源完整，`evidenceLevel` 与清单一致，整图检查状态另由 `FigureCheckReport` 或相应构建结果给出。只覆盖无来源 PDIR 的旧 receipt 被拒。
- [ ] **C09-4** `[单测]` 投影模型字节来源正确：输入 `model_path` 指向的外部文件在导入后被替换为另一个模型（字节不同），构建出的 SVG/几何仍对应 CAS 中的导出模型字节，而不是外部被替换的文件（或显式拒绝路径与来源不一致，以选定实现为准并在测试中锁定）。
- [ ] **C09-5** `[需 FreeCAD]` 本机有 `freecadcmd` 时执行 `pnpm exec vitest run packages/patent/patent-tools/tests/figure-freecad-pdir-real.spec.ts`，全绿；提供方在独立解析后改为返回不同值，prepare/build 对同一快照产生相同结果且调用次数为零；制品中的登记、映射、解析快照和实际模型字节均可离线重算摘要。

#### T10 `generate_structure_figure` 报告与复用键（关联 `T10`）

- [ ] **C10-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/structure-figure-tool.spec.ts packages/patent/patent-tools/tests/figure-render-reuse.spec.ts` 通过。
- [ ] **C10-2** `[单测]` 不传来源时输出 `sourceIntegrity === 'not_assessed'` 且旧字段结构不变；传有效来源时只输出 `sourceIntegrity: 'verified'` 与正确 `evidenceLevel`，不输出整图 `passed`；SVG 来自 CAS 模型字节。`export-only` 的来源限制在预览结果中如实可见，不因正式门禁配置被改写。
- [ ] **C10-3** `[单测]` fake render port 计数断言：同参数同来源连调两次第二次命中 reuse（render 调用 1 次）；第二次只换 `cad_source_ref`（保持 `model_path` 与模型 sha256 不变）时 reuse 不命中（render 调用变为 2 次）且返回新来源信息；外部模型文件变化时原有哈希失效逻辑仍生效。

#### T11 门禁配置、持久化核查与文档（关联 `T11`）

- [ ] **C11-1** `[单测]` `config.spec.ts` 和表驱动契约测试通过：`cadSourceGate` 默认 `off`、非法值拒绝；对无来源旧调用、有效 `authored`、有效 `export-only`、完整性错误四行在 `off/warning/error` 下的结果逐一断言。无来源均不阻断；完整性错误均失败；`export-only` 仅 `error` 阻断正式构建；预览工具不使用正式门禁。
- [ ] **C11-2** `[命令]` `pnpm run verify-config-catalog && pnpm run verify-config-source-ownership` 退出码 0（`docs/config-catalog.md` 由生成脚本更新而非手改）。
- [ ] **C11-3** `[命令]` `pnpm run verify-persistence-changes` 退出码 0；若输出报告非空 `changes`，已确认哪些 Session 根类型受影响，并在只有确属 Session 持久化类型变更时按 `reviewing-persistence-type-changes` 记录（案卷 JSON 本身不强行录制 Session 变更记录）。
- [ ] **C11-4** `[命令]` `pnpm run test:docs` 退出码 0（含中英翻译配对、文档预算等快速门禁）；若新增配置表或修改了生成物关联页面，按需执行 `pnpm run doc-sync` 并审查 diff。

---

### M2：部件映射与逐视图锚点（阶段 2）

#### T12 独立部件登记、迁移与稳定 `componentId`（关联 `T12`）

- [ ] **C12-1** `[单测]` 新增 `figure-cad-component-registry.spec.ts` 与既有 compile/roundtrip 测试通过：登记版本严格校验，新建两个同名部件得到不同宿主身份，修改名称、别名、标号或停用只产生新版本，不改 `componentId`。
- [ ] **C12-2** `[单测]` 提供指定登记版本时，同一部件在两图中拥有同一 `componentId`；改号后身份不变，调整 callout 顺序后仍一一对应。标号表只保存 numeral→componentId 分配，不能创建替代身份。
- [ ] **C12-3** `[单测]` 不提供映射的旧输入编译输出与基线 fixture 逐字段相等（组件 id 仍为原规则），`projectProjection` 往返输出仍满足 `callouts.length === figure.components.length` 与 `numeral` 非空约束。
- [ ] **C12-4** `[单测]` 旧 `.sati/figure-numerals.json` 中以 numeral 充当 componentId 的记录不自动登记；只有调用方逐项提交确认映射才生成迁移记录，未确认或冲突项保留旧路径并标记不能进入来源绑定正式流程。
- [ ] **C12-5** `[单测]` 模型可见或宿主登记入口能新建、改名、启停和确认迁移，返回不可变登记引用；登记记录不含 numeral。改号只生成新的标号分配，不生成新部件登记版本；跨案件/项目不能写入或读取他项目登记。

#### T13 映射表类型与纯校验（关联 `T13`）

- [ ] **C13-1** `[单测]` `pnpm exec vitest run packages/patent/patent-core/tests/figure-cad-binding.spec.ts` 通过；`binding-sample.json` 往返 canonical 字节一致。
- [ ] **C13-2** `[单测]` 负向覆盖：每行 `componentId` 必须存在于所引用登记版本；把 numeral 或名称当身份、行内重复 `componentId`、同一行重复 `ruleId`、`cadObject` 空串/含控制字符、把世界坐标当唯一长期身份字段、作用域判别联合字段与必填 id 不匹配均拒绝。

#### T14 映射存储、登记工具与当前指针（关联 `T14`）

- [ ] **C14-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-binding-store.spec.ts` 通过：重复写同内容得同一 `cad_binding_table@<sha256>` ref；修改内容写产生新 ref，旧 ref 读回内容逐字节不变且文件只读。
- [ ] **C14-2** `[单测]` 当前指针隔离：两个不同 `caseId` 或两个不同 `ProjectRef`（同 `matterId` 不同 `projectId`）各自推进当前指针，读取 A 的当前指针只返回 A 的映射版本，绝不返回 B 刚写入的版本。
- [ ] **C14-3** `[单测]` 并发基线：读取同一基线后并发/先后发布两个不同目标版本，第二个基于旧基线的发布抛 `file_conflict` 且文件仍为第一个版本；当前指针指向 sha256 被篡改的映射文件时读取报错。
- [ ] **C14-4** `[单测]` 模型可见保存工具使用当前作用域登记版本建立映射，返回不可变资源引用；调用方不能注入摘要、绝对路径或把映射写到其他案件/项目。工具不修改任何附图制品或审批。

#### T15 映射解析快照与两阶段一致性（关联 `T15`）

- [ ] **C15-1** `[单测]` `figure-cad-mapping-resolver.spec.ts` 通过：公开 `resolve_cad_mapping` 调用提供方，写出 `cad_mapping_resolution@<64hex>` 并返回引用；快照绑定来源、指定登记版本和映射版本。登记、映射、解析快照及模型引用都进入绑定图的 `document.sources`/`view.sourceContent`。
- [ ] **C15-2** `[单测]` **跨阶段防漂移**：在第一次解析完成后改变 fake provider 的返回值（模拟 CAD 模型拓扑或坐标后续变了），仅持解析快照 ref 执行 `prepare` 和 `build`（fake render port），二者得到的 `callouts` 坐标/`model` 与 `semanticDigest` 完全一致；断言 provider `resolveObjects` 在 `prepare`/`build` 中被调用次数为 0。
- [ ] **C15-3** `[单测]` 越界与归属拒绝：组件身份不属于快照指定的登记版本时拒绝解析；来源、登记、映射或作用域互不一致时拒绝；装配解析出的 `model` 下标超出导出模型列表时拒绝。
- [ ] **C15-4** `[单测]` 解析状态门禁：解析快照中必需部件状态为 `ambiguous` 或 `missing` 时，正式来源绑定 `build` 明确失败（错误消息含具体 `componentId` 与状态），不回退到原 `point3d` 或任意邻近顶点；篡改映射解析快照文件字节后 `prepare`/`build` 均失败。
- [ ] **C15-5** `[单测]` 工具契约中 `build_pdir_figure_artifact` 只声明 `cad_mapping_resolution_ref`，不声明 `cad_mapping_ref`；公开解析工具是唯一在生成前调用提供方的方法。对同一快照执行 prepare/build 时提供方计数保持零。

#### T16 脚本逐视图候选与遮挡不画引线（关联 `T16`）

- [ ] **C16-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-freecad-structure-script.spec.ts packages/patent/patent-tools/tests/figure-freecad-pdir.spec.ts` 通过；不传候选参数时 `buildStructureScript` 产出的 payload/SVG 输入与基线 fixture 一致。
- [ ] **C16-2** `[单测]` fake render port 测试：已确认 `occluded` 的视图允许没有该 callout 的 leader/numeral，`solveFreeCadProjection` 不把数量少等同于串号，`assertFigureLayout` 仍执行全部呈现属性校验；独立正式覆盖检查在另一指定视图可见时通过。若所有视图均 `occluded` 或缺席，正式路径阻断；`not_assessed` 不冒充遮挡。
- [ ] **C16-3** `[需 FreeCAD]` 真机测试：两个零件使部件 B 的锚点在 `front` 被 A 完全遮挡、在 `rear` 可见。来源绑定正式路径允许 `front` 不带 B 的引线/件号，并要求 `rear` 可见，因此整图可因覆盖规则通过；若移除 `rear` 的可见性则阻断。旧调用不传候选时 SVG 与基线一致。候选按一个已命名的固定规则优先级选择，不保留二选一实现。
- [ ] **C16-4** `[单测]` 跨视图可见性不借用：构造视图 1 候选全 `occluded`、视图 2 有 `visible` 候选，解析结果中视图 1 状态保持 `occluded`/`not_assessed`，不因视图 2 可见而改写成 `visible`；持久映射/快照不依赖 `AnchorId` 序号（候选顺序调整后 `componentId`/`ruleId` 关联不变）。

#### T17 映射核对发现与四态（关联 `T17`）

- [ ] **C17-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-binding-checks.spec.ts` 通过：一件冲突绑定、一号多部件、必需部件未映射、锚点遮挡/未评估分别产生预期的 `check` id 与 `severity`；用 `aggregateFigureStatus` 聚合，`blocking` 对应 `failed`，`manual` 或无证据 `not_assessed` 对应 `not_assessed`。
- [ ] **C17-2** `[单测]` 无映射旧图调用既有检查（含 `pdir-checks.ts` 若被触碰）：输入无映射时输出 `FigureCheckReport` 与基线完全相同，不新增误报 finding；标号重复/冲突测试扩展（如 `figure-consistency.spec.ts`）通过。

---

### M3：几何准入、状态与影响（阶段 3）

#### T18 准入配置与纯评估（关联 `T18`）

- [ ] **C18-1** `[单测]` `config.spec.ts` 与 `figure-cad-admission.spec.ts` 通过；`pnpm run verify-config-catalog` 退出码 0；所有准入阈值可经 `Config` 字段覆盖（grep 准入实现无绕开 Config 的魔法数值阈值）。
- [ ] **C18-2** `[单测]` 纯评估器区分用途：`schematic` 用途的提示级几何问题不阻断（`severity: 'advisory'`，状态非 `failed`）；`formal-structure`/`formal-assembly` 在要求的测量/检查证据缺失时返回 `not_assessed` 而非 `passed`，在已测失败项返回 `failed`。

#### T19 FreeCAD 几何预检（关联 `T19`）

- [ ] **C19-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-precheck.spec.ts` 通过：预检 JSON 解析严格（缺字段/NaN/非数组拒绝）；输出声明的模型 sha256 与实际 CAS 文件 sha256 不符时拒绝该证据。
- [ ] **C19-2** `[需 FreeCAD]` 真机预检：对有效 STEP fixture（如 `packages/patent/patent-tools/tests/fixtures/` 内既有支架/孔板模型）返回 `isValid: true`、闭合壳且哈希匹配；对构造的坏几何（null shape、开放壳或非闭合实体）返回对应失败字段，评估器在正式用途下判 `failed` 而非仅写入非阻断 `modelWarnings`。
- [ ] **C19-3** `[单测]` 子进程生命周期：透传同一 `AbortSignal`（取消时以 `tool_aborted` 或对应取消分类结束，无悬挂子进程）；超时与非零退出码映射为带原因的失败，不当作通过。

#### T20 派生状态（关联 `T20`）

- [ ] **C20-1** `[单测]` 状态清单 schema 与纯校验测试通过：`parentBundle.sha256` 与实际父 bundle 不符、缺作者参数/状态类型非法、`derivedExport` 引用缺失均拒绝；`cad_state_manifest@<sha256>` 进入 `document.sources` 与 `figureSourceDigest`。
- [ ] **C20-2** `[单测]` 多视图状态规则：同图默认各视图共用同一来源与状态；显式声明同图两个视图不同状态时，按实现选定契约处理（支持逐视图模型并校验关联，或明确报不支持错误——绝不静默让所有视图用同一文件却标两个状态）。
- [ ] **C20-3** `[需 FreeCAD]` 作者指定爆炸状态用例：使用提供方/作者导出的爆炸位姿模型（非工具 `exploded=true` 重排），生成图的模型来源 sha256 等于该爆炸状态导出文件 sha256，载荷 `exploded` 为缺省/`false`，`warnings` 不把它描述成启发式自动爆炸；旧 `exploded: true` 启发式用例仍正常。

#### T21 显式豁免（关联 `T21`）

- [ ] **C21-1** `[单测]` `figure-cad-waiver.spec.ts` 通过：只有独立授权主体签发且摘要匹配的 `cad-admission-waiver` 才豁免；无 receipt、签名错误、摘要不符，以及有效的 `evidence-confirmation` 或 `figure-semantic` 回执均不能豁免。
- [ ] **C21-2** `[单测]` 精确范围：豁免只覆盖列明的 `checkId` 和 `ruleVersion`；尝试用 `'*'` 或空 `waives` 构造豁免被 schema 拒绝；同一豁免未覆盖的其他阻断 finding 仍使结果 `failed`。
- [ ] **C21-3** `[单测]` 失效条件：模型/bundle sha256 变化、映射 sha256 变化、检查规则版本变化三种情况分别使原豁免失效；被豁免的条目在报告中仍可见（带 waiver 引用或显式标记），不被静默删除。

#### T22 影响报告（关联 `T22`）

- [ ] **C22-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-cad-source-impact.spec.ts` 通过：legacy 下引用旧 bundle 的图被全部列出（含 `putContentAddressed` 写入但 `index.json` 未收录的 artifact——测试明确断言能找到该图）；未引用该 bundle 的其他图不出现在影响列表。
- [ ] **C22-2** `[单测]` 项目隔离：同一 `matterId` 下 `projectA` 与 `projectB` 各有引用同一 bundle ref 的图时，对 `projectA` 生成的影响报告只含 `projectA` 的图，不含 `projectB`。
- [ ] **C22-3** `[单测]` 影响报告内容完整：每张受影响图列出 `figureNumber`/`figureId`、旧/新来源引用、`artifactRef`、失效审批范围（`figure-semantic` 与 `figure-delivery`）及说明书 `SpecLinkFinding` 建议（如有）；调用前后所有图当前指针文件 sha256 不变、无任何自动重签 receipt 产生；报告 JSON 入 CAS 且 ref 可重读。

---

### M4：权项事实证据（阶段 4）

#### T23 几何事实类型（关联 `T23`）

- [ ] **C23-1** `[单测]` `packages/patent/patent-core/tests/figure-cad-geometry-fact.spec.ts` 通过：五种 `kind` 样例解析与规范化序列化往返一致；`observation` 三态词汇严格限定。
- [ ] **C23-2** `[单测]` 边界校验：`not_assessed` 携带测量数值结论、缺 `unit`、缺来源 bundle 版本 sha256、非法 `mediaType` 或证据 ref 时拒绝。

#### T24 覆盖矩阵与工作台 DTO（关联 `T24`）

- [ ] **C24-1** `[单测]` `pnpm exec vitest run packages/patent/patent-tools/tests/figure-feature-coverage-matrix.spec.ts packages/patent/patent-tools/tests/figure-coverage-matrix.spec.ts` 通过；不传 `geometryFactRefs` 的既有测试输入输出矩阵逐字节/逐字段等于基线。
- [ ] **C24-2** `[单测]` 带几何事实引用的输入在矩阵行中返回对应事实引用与观察摘要，但原五态 `status` 不被事实引用自动提升（如 `contradiction` 仍保持 `contradiction`）；`not_assessed` 事实不被汇总成“已支持”。
- [ ] **C24-3** `[命令]` 工作台覆盖矩阵 DTO 变更测试通过：`pnpm exec vitest run packages/patent/patent-workbench/tests`；若触碰前端文案，另执行 `pnpm run verify-client-ui-i18n` 退出码 0。

#### T25 专业确认与失效（关联 `T25`）

- [ ] **C25-1** `[单测]` `figure-cad-claim-confirmation.spec.ts` 通过：用部署测试密钥经 `signApprovalReceipt`（scope `evidence-confirmation`）签发的回执验签与摘要校验通过。
- [ ] **C25-2** `[单测]` 四类输入分别单独变化（事实 sha256、bundle sha256、映射版本 sha256、工作状态 sha256）都使重算 `evidenceDigest` 改变，旧确认被判定为 `stale`（失效），不会恢复 `confirmed`。
- [ ] **C25-3** `[单测]` 防伪：只在普通 JSON 里写 `confirmedBy`/`confirmedAt`、无签名 receipt、错误 issuer 或未受信任 verifier 时，均不能得到已确认状态。
- [ ] **C25-4** `[单测]` 法律结论边界：回执有效但结论为 `unsupported` 或 `pending` 时不报通过；几何事实 `observed`（例如孔存在）本身也不触发任何 `decision` 自动变为 `supported`（代码路径无此隐式赋值）。

---

### M5：三维复核意见（阶段 5）

#### T26 复核线程类型与存储（关联 `T26`）

- [ ] **C26-1** `[单测]` 复核线程类型与存储测试通过：canonical 序列化稳定，新修订产生新 sha256 且不覆盖旧版本字节；附件 `SourceContentRef` 可重读且 sha256 匹配。
- [ ] **C26-2** `[单测]` 纯校验：`status: 'closed'` 缺少 `resolutionReceiptRef`（或授权凭据引用）时拒绝；只用 `Face13` 或裸 `AnchorId` 作重定位身份字段的记录不符合类型约束（字段上不存在该长期身份语义，或纯校验拒绝以裸拓扑编号替代 `componentId`+`ruleId`）。

#### T27 权限门禁与重定位（关联 `T27`）

- [ ] **C27-1** `[单测]` `appendAgentNote` 测试：无论模型/调用方在入参里传什么 `status: 'closed'` 或额外字段，写入新版本最多到 `addressed`，历史 `messages` 全部保留。
- [ ] **C27-2** `[单测]` `closeReviewThread` 测试：伪造 `reviewer` 字符串、无效签名或不匹配线程当前版本摘要的回执均被拒绝；持有效宿主授权回执时状态变为 `closed` 且写入 `resolutionReceiptRef`。
- [ ] **C27-3** `[单测]` 新来源重定位：模拟新几何下 `ruleId` 解析为 `ambiguous` 或 `missing` 时，线程新版本状态为 `invalidated`（或待处理），旧版本记录字节逐字节不变，原意见文本和定位附件完整保留。

#### T28 意见视图投影（关联 `T28`）

- [ ] **C28-1** `[单测]` `cad-review-projection` 测试通过：同一意见在视图 A 报告 `visible`、视图 B 报告 `occluded`（不跨视图借结论）；无可见性证据时返回 `not_assessed`；部件在 PDIR-G 中不存在时返回未定位原因而非借用其他部件锚点。

#### T29 工作台只读 Remote（关联 `T29`）

- [ ] **C29-1** `[单测]` `pnpm exec vitest run packages/patent/patent-workbench/tests` 通过：新增端点在 viewer/liveshare 非 owner 身份下被拒；跨 `caseId` 或缺 `projectId` 的受管项目查询返回明确 `PROJECT_REQUIRED`/`PROJECT_NOT_FOUND`/跨案错误码而不泄露其他项目数据；若 `liveshare` 端点表为显式枚举，新增端点已在表中且为 owner-only。
- [ ] **C29-2** `[单测]` 能力契约：`workbench-capability-contract.spec.ts` 通过；默认配置下只读来源/线程查询可标可用（或按数据存在性如实返回），受限编辑/正式交付能力行不被误标为可用。

---

### M6：复杂线稿与涂黑（阶段 6）

#### T30 `typeRef` 历史版本解析（若执行 `T30`）

- [ ] **C30-1** `[单测]` 在 `T30` 改造前保存的 `mechanical.structure`、`mechanical.assembly`、`mechanical.section` v1 `typeRef` 制品 fixture，在新 schema/插件版本注册后仍通过 `assertDrawingArtifact` 和 `assertDrawingArtifactV2`。
- [ ] **C30-2** `[单测]` 篡改校验仍有效：修改旧制品 `pdir` 载荷字段或伪造 `typeRef.digest`/`version` 时仍抛 `FigureArtifactError`（历史兼容不变成不校验）。

#### T31 可见边类别与轮廓策略（关联 `T31`）

- [ ] **C31-1** `[单测]` 无策略参数时 `parseViewSvg` / `toGeometryElement` 输出与基线一致（仍按线宽区分 `outline`/`edge`）；带显式边类别属性的 SVG 映射到预期角色，非白名单 SVG 标签/非 `translate` transform 仍 fail loud。
- [ ] **C31-2** `[需 FreeCAD]` 真实含圆角/样条零件测试：FreeCAD 输出能区分的类别已验证，默认策略不删除技术边界；开启明确列出的非技术边删除策略后，原投影 SVG 与处理后 SVG 均已存 CAS（两份 `SourceContentRef` 可读回），按视图报告准确列出删除的边类别与数量。

#### T32 剖视涂黑（关联 `T32`）

- [ ] **C32-1** `[单测]` 剖视 schema/roundtrip 测试通过（若改 `SECTION_HATCH_SCHEMA`，`T30` 已完成且 `C30-1`/`C30-2` 勾选）；未开启涂黑的旧剖视图 payload、SVG 与基线逐字节一致。
- [ ] **C32-2** `[单测]` **孔洞不被填死**：带圆孔的涂黑零件经 `renderPdirGeometry` 生成 SVG 后，用点包含/几何采样或明确 `fill-rule` 断言证明圆孔中心不被实心覆盖（不能只是 `fill="black"` 把整个外多边形涂死）。
- [ ] **C32-3** `[单测]` 复核联动：引线文字或数字落在涂黑实心区域上时，现有渲染检查产生对应遮挡/压盖 finding；`fill: 'solid'` 实心区域遮挡逻辑正常触发而非被跳过。

#### T33 目录、技能引用与双语文档同步（关联 `T33`）

- [ ] **C33-1** `[命令]` 按本次触及面运行工具/配置/Cordis 生成器并审查 diff，随后对应 `verify-tool-catalog`、`verify-config-catalog`、`verify-cordis-*` 均退出 0。
- [ ] **C33-2** `[命令]` `verify-patent-core-exports`、`verify-export-jsdoc`、`verify-repository-references` 与 `test:docs` 退出 0；受影响中英 README、子系统文档和技能引用已同步，生成文档未手改。

#### T34 升级指南与推送前检查（关联 `T34`）

- [ ] **C34-1** `[命令]` 若默认门禁、默认图面行为或公开 API 有外部可感知变化，升级指南存在且 `verify-upgrade-guides` 退出 0；回退配置和受影响调用写清。
- [ ] **C34-2** `[命令]` 按实际改动面完成 `build:artifacts`、目标测试与相关门禁、`build:check`、`typecheck`、`lint`、`verify-persistence-changes`、必要快照及 `git diff --check`；所有执行结果与未本机执行项的 CI 证据记入证据模板。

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

- [ ] 阶段 1 所有任务的检查项 `C03-*` 至 `C11-*` 已全部 `[x]` 并附证据（或经接口评审批准不纳入阶段 1 的 `T06` 外部适配部分有明确说明，但 `T07` 离线 CAS 重读必须有）。
- [ ] **可追溯闭环实测**：在 `[需 FreeCAD]` 测试中，从 `build_pdir_figure_artifact` 输出的 `artifactRef` 出发，能在不调用外部 CAD 插件的情况下读到：`drawing_artifact` → `pdir.document.sources` 中的 `cad_source_bundle@<sha256>` 清单 + 视图 `view.sourceContent` 导出模型 CAS 引用 → 读回实际模型字节并重算 sha256 与记录一致。
- [ ] **防篡改实测**：分别篡改 CAS 中的清单文件字节、模型文件字节，重新走重读/`build` 均明确失败，且无旧 SVG/旧缓存被静默当作新结果交付。
- [ ] **公开入口实测**：仅通过模型可见工具或真实适配器即可完成来源导入并取得引用；不是测试代码直接调用内部写入函数。至少一个 CAD Studio v0.50 真实参考适配器通过共享契约 fixture；未安装它的用户仍可用人工来源导入入口。
- [ ] **旧索引隔离实测**：CAD 资源写入前后，案卷旧 `artifacts/index.json` 字节、旧读取结果和旧制品写入能力均不变；冻结的旧版读取器不遇未知 CAD 资源名或缺失 run 字段。
- [ ] **旧兼容实测**：未传 `cad_source_ref` 的旧 `prepare`/`build` 生成 PDIR 载荷、`figureSourceDigest`、`typeRef` 与基线一致；历史已存 v2 制品 JSON fixture 通过 `assertDrawingArtifact` 和 `assertDrawingArtifactV2`。
- [ ] **摘要与审批联动实测**：绑定来源后更换模型 sha256 产生新的 `artifactDigest` 与 `semanticDigest`，旧 `figure-semantic` 与 `figure-delivery` 回执在新制品上均校验失败。

### B. 首个里程碑（阶段 1 + 阶段 2，计划 §10）放行条件

- [ ] 阶段 1 放行条件全部满足，且 M2 所有检查项 `C12-*` 至 `C17-*` 全部 `[x]`。
- [ ] **稳定身份实测**：部件由独立登记表创建并拥有不可变 `componentId`；改号、改名和调整 callout 顺序后身份不变，同一部件在两图中 `componentId` 相同。旧“标号即身份”记录只有逐项确认迁移后才进入新路径。
- [ ] **公开映射流程实测**：通过公开入口登记映射并独立调用解析工具得到不可变快照；`prepare/build` 只传和读取该快照，提供方调用次数为零。`build_pdir_figure_artifact` 不暴露映射版本或当前指针作为解析输入。
- [ ] **拓扑变化实测**：测试模型经一次实质几何/拓扑修改后，系统输出每张受影响图的标号分类清单（仍有效 / 需移动 / 已失效）并生成影响记录；旧审批不自动迁移到新制品。
- [ ] **逐视图遮挡实测**：真实 FreeCAD 双零件模型上，某视图锚点已确认 `occluded` 时预览可省略该标号；正式附图因另一指定视图可见而通过必需部件覆盖检查。若所有指定视图均遮挡或未评估则阻断；`not_assessed` 不被写成遮挡。
- [ ] **旧图人工路径实测**：未提供映射和来源的旧 `numeral` + `point3d`（或省略 `point3d` 自动选点）调用仍可生成图，SVG 与既有 golden 一致。

### C. 后续阶段（M3–M6）放行条件

- [ ] M3：正式来源准入在 `error` 档下阻断无效/过期模型（完整性错误在任意档阻断）；`Config` 准入阈值全部可配；作者指定工作/爆炸状态可直接出图且与启发式 `exploded` 区分；每次来源/映射变更可产出基于正确反查的影响报告。
- [ ] M4：权项特征到几何事实的引用可展示但不被当成法律结论；专业确认 100% 经宿主签名 `evidence-confirmation` 回执校验；几何/映射/状态变化自动使旧确认失效。
- [ ] M5：代理只能追加处理说明、只有授权回执能关闭；重定位失败标失效并保留历史不可变版本；工作台只读接口 owner-only 与 `ProjectRef` 隔离测试通过。
- [ ] M6：若改 payload schema，`T30` 历史兼容测试已通过且所有历史 v2 制品仍可读；可见边类别与涂黑均有“未开启时旧输出不变”和“孔洞/技术边界不被误删或填死”的实证。
