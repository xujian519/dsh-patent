# 专利附图与 CAD 建模源贯通：可执行任务清单

对应方案：[patent-cad-integration-implementation-plan.md](./patent-cad-integration-implementation-plan.md)（2026-12-24 修订版）。

配套验收：[patent-cad-integration-verification-checklist.md](./patent-cad-integration-verification-checklist.md)。每个任务通过检查清单中同号的 `C<任务号>-*` 检查项验收。

## 使用规则

1. **先写失败测试，再写实现**（每个任务的“先行测试”列出的用例必须先跑红并确认失败原因符合预期，再改实现跑绿）。
2. 任务 `Txx` 是最小可审查工作单元；同一任务内的文件改动作为一个提交或提交内清晰的一步完成，提交粒度遵循计划 §7（每个任务卡注明“提交归属”）。不要跨提交混入界面、payload schema 变更与核心格式变更。
3. 标记 `[无 FreeCAD]` 的测试在没有 `freecadcmd` 的机器上必须能跑；标记 `[需 FreeCAD]` 的测试用本仓真实子进程封装（参考 `packages/patent/patent-tools/tests/freecad-real-subprocess.ts`），并在具备 FreeCAD 的环境或对应 CI 任务中执行，跳过合规受 `pnpm run verify-test-skips` 约束。
4. 旧兼容硬约束贯穿所有任务：
   - 不改 `PdirDocument.version`（`1`）、`DrawingArtifact.version`（`2`）、`STRUCTURE/ASSEMBLY/SECTION_PAYLOAD_SCHEMA`、投影插件 `version`（`1`）和 `DRAWING_TYPE_REGISTRY_VERSION`（`2`），除非完成前置任务 `T30`。
   - 未传新参数的调用，规范化 PDIR、`figureSourceDigest`、SVG 字节与 `typeRef` 与基线一致（仅当 `structureReuseKey` 扩展导致旧复用收据未命中时，允许重新投影一次，不得改变产出字节）。
5. 所有跨包公开导出补完整 JSDoc（`@param` / `@returns`，过 `verify-export-jsdoc`）；错误用类型化错误（`patent-tools` 内用 `PatentToolError` / `HarnessError` 分类，过 `verify-typed-errors`）；不得新增 `as unknown`。

## 里程碑与任务总览

| 里程碑 | 覆盖计划阶段 | 包含任务 | 里程碑出口（对应计划章节） |
| --- | --- | --- | --- |
| M0 契约固定 | 阶段 0 | `T01`–`T02` | 清单 schema 与摘要矩阵经测试固定（§6 阶段 0） |
| M1 来源完整性 | 阶段 1 | `T03`–`T11` | CAS 落盘 + 正式机械图绑定来源 + 防篡改（§6 阶段 1） |
| M2 部件映射与锚点 | 阶段 2 | `T12`–`T17` | 稳定 `componentId`、映射版本、逐视图可见锚点（§6 阶段 2） |
| 首个里程碑 | 阶段 0–2 | M0 + M1 + M2 | 计划 §10 首个里程碑全部出口条件 |
| M3 准入/状态/影响 | 阶段 3 | `T18`–`T22` | 准入四态、派生状态、豁免与影响报告（§6 阶段 3） |
| M4 权项事实证据 | 阶段 4 | `T23`–`T25` | 几何事实与 `evidence-confirmation` 专业确认分离（§6 阶段 4） |
| M5 三维复核意见 | 阶段 5 | `T26`–`T29` | 复核线程数据、权限、投影与只读工作台接口（§6 阶段 5） |
| M6 线稿与涂黑 | 阶段 6 | `T30`–`T32` | `typeRef` 历史兼容（按需）、边类别与剖视涂黑（§6 阶段 6） |
| 发布收尾 | 全阶段 | `T33`–`T34` | 文档/技能/目录同步、升级指南与推送前门禁 |

依赖关系主线：`T01 → T02 → T03 → {T04, T05} → T07 → T08 → T09 → T11`（M1 最小串行链）；`T06` 依赖 `T03`、可与 `T07` 并行；M2 中 `T13/T14` 与 `T12` 可并行，`T15` 依赖 `T12/T13/T14`，`T16` 依赖 `T15`，`T17` 依赖 `T15`。M3–M6 在首个里程碑验收后启动，彼此按任务卡 `depends` 字段执行。

---

## M0：契约固定（计划阶段 0）

### T01 固定两类样例与字段归属表

- **depends**：无。
- **提交归属**：提交 1（契约与样例 fixture）。
- **落点文件**：
  - 新增 fixture 目录 `packages/patent/patent-core/tests/fixtures/cad-source/`（样例 JSON 与一份 `README.md` 字段归属说明，fixture 说明不受包 README 门禁约束但需简洁）；
  - 样例文件建议：`bundle-cad-studio-authored.json`、`bundle-step-export-only.json`、`registry-sample.json`、`binding-sample.json`、`state-assembled.json`。
- **改动内容**：
  - 写出 `authored` 样例（含类型化的 `.FCStd` 特征文档、参数文件和 STEP 导出引用）和 `export-only` 样例（仅 STEP 引用，且来源限制写明“不能从此包重建建模过程”）；
  - 字段归属表逐字段标注：宿主计算（sha256、CAS `ref`、规范化 JSON）、提供方报告（CAD 内核版本、适配器版本、几何指纹、测量值）、作者输入（工作状态参数，不构成审批）和人工确认（仅 `evidence-confirmation` 回执对应的确认结论）；
  - 所有 `SourceContentRef.sha256` 为裸 64 位小写 hex，`mediaType` 取自 `SOURCE_MEDIA_TYPES`（`.FCStd` 用 `application/octet-stream`）；`ref` 用占位 CAS 引用形式（如 `figure-sources/<64hex>.step`、`cad_source_bundle@<64hex>`），**不写任何主机绝对路径、外部临时目录路径或可执行脚本入口字段**。
- **先行测试**：本任务只产数据 fixture；由 `T02` 的测试直接消费并先跑红。
- **验收检查**：`C01-1`、`C01-2`、`C01-3`。

### T02 摘要矩阵与 `SourceContentRef` 契约 spike（固化为正式测试）

- **depends**：`T01`。
- **提交归属**：提交 1。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/tests/figure-pdir-cad-source-contract.spec.ts`；
  - 参考既有实现（只读，不在本任务改逻辑）：`packages/patent/patent-tools/src/figure/pdir/artifact.ts`（摘要构造）、`figure/pdir/expectation.ts`、`patent-core/src/figure/artifact.ts`。
- **改动内容**：把计划 §4.5 的摘要矩阵写成确定性测试，验证设计假设在现有代码上成立：
  1. 构造最小机械 PDIR-S（`mechanical.structure` / `mechanical.assembly`），把样例清单 `SourceContentRef` 合入 `document.sources`、导出模型 `SourceContentRef` 写入 `view.sourceContent` 并同步进 `document.sources`；
  2. 验证该 PDIR 走 `buildDrawingArtifactV2` / `buildApprovedDrawingArtifactV2`（用测试用签名密钥与 mock verifier）后，`assertDrawingArtifact` 与 `assertDrawingArtifactV2` 均通过；
  3. 对照矩阵：仅改 `document.sources` 中的 bundle 引用 → `caseSemanticDigest` 变、`artifactDigest` 变（`figureSourceDigest` 是否变如实记录，后续 `T08` 按验收目标补齐）；仅改 `supportingEvidence` → `artifactDigest` **不变**（作为“禁止用 `supportingEvidence` 做主绑定”的反例断言保留在测试注释中）；
  4. 用真实字节哈希构造二进制 `.FCStd` 占位字节（含非 UTF-8 字节序列）的 `sha256` 与 `'application/octet-stream'`，验证 `requireSourceContent` 接受。
- **先行测试**：测试文件先行；其中“`figureSourceDigest` 应包含 bundle 清单引用”的断言在 `T02` 阶段若未实现可以先标为 `it.todo` 或在 `T08` 翻为正式断言——`T02` 必须跑绿的是**现有函数行为基线**（记录当前行为事实），`T08` 再写目标行为的先行失败测试。本任务禁止修改生产源码。
- **验收检查**：`C02-1`、`C02-2`、`C02-3`。

---

## M1：来源完整性（计划阶段 1，首个可独立发布版本）

### T03 `cad_source_bundle` v1 类型、严格读取与纯校验（`patent-core`）

- **depends**：`T02`。
- **提交归属**：提交 1（计划 §7-1）。
- **落点文件**：
  - 新增 `packages/patent/patent-core/src/figure/cad-source.ts`；
  - 修改 `packages/patent/patent-core/src/index.ts`（核对 figure 子模块导出入口；若 `package.json` `exports` 有子路径映射需同步）；
  - 新增 `packages/patent/patent-core/tests/figure-cad-source.spec.ts`；
  - 消费 `T01` 的两个 bundle fixture。
- **改动内容**：
  - 导出类型：`CadSourceEvidenceLevel = 'authored' | 'export-only' | 'reference-only'`、`CadSourceBundle`（`schemaVersion: 1`，提供方身份/适配器版本/CAD 内核版本，建模源条目列表（`SourceContentRef` + 角色 + 格式 + 编码 + 安全文件名提示）、导出文件列表（`SourceContentRef` + 格式 + 单位 + 导出选项摘要对象）、几何身份（算法版本 + 比较值字符串）、来源限制说明字符串、可选 `caseId`/`projectId` 作用域绑定字段）；
  - 导出 `parseCadSourceBundleJson(text: string): CadSourceBundle`、`serializeCadSourceBundle(bundle): string`（复用 `canonicalJson`）、`assertCadSourceBundle(value: unknown): asserts value is CadSourceBundle`；
  - 纯一致性规则（失败抛专用 `CadSourceError`，带稳定 `code` 联合类型）：
    - 未知 `schemaVersion`、非对象、缺必填字段、额外不可解释顶层字段拒绝；
    - `authored` 必须建模源与导出文件均非空；`export-only` 建模源必须为空数组且导出文件非空（伪标 `authored` 拒绝）；`reference-only` 不声称可重建；
    - 所有 `SourceContentRef.sha256` 匹配 `/^[0-9a-f]{64}$/`，`mediaType` 在 `SOURCE_MEDIA_TYPES` 内，`ref` 非空且不允许 `..` 路径段或绝对路径；每个建模源条目的角色、格式和编码必须显式，不能从 `.bin` 扩展名猜文件类型；
    - 单位字段显式存在（如 `'mm'`），缺失不默认补造。
- **先行测试**：`figure-cad-source.spec.ts`（两类 fixture 解析往返 canonical 字节一致；`export-only` 伪报 `authored`、非法 `mediaType`、带 `sha256:` 前缀的 sha256、绝对路径 ref、未知 `schemaVersion` 逐一拒绝）。
- **验收检查**：`C03-1`、`C03-2`、`C03-3`、`C03-4`。

### T04 独立 CAD JSON 资源目录（保持旧制品索引不变）

- **depends**：无（资源名在 `T01` 已确定，可与 `T03` 并行）。
- **提交归属**：提交 2（计划 §7-2）。
- **落点文件**：
  - 新增 `packages/patent/patent-workflow/src/artifacts/cad-resources.ts`；现有 `store.ts` 只提供可复用的原始内容核对工具，不修改其索引类型或写入行为；
  - `packages/patent/patent-case-tools/src/managed-artifacts.ts`（受管对象与显式资源修订；不复用 run 索引）；
  - 测试：新增 `packages/patent/patent-workflow/tests/artifacts-cad-resources.spec.ts`，扩展受管对象测试；保留旧 `artifacts-store.spec.ts` 全部断言。
- **改动内容**：
  - 定义独立 `CadResourceName` 和 v1 目录：`cad_source_bundle`、`cad_component_registry`、`cad_binding_table`、`cad_mapping_resolution`、`cad_state_manifest`、`cad_admission_waiver`、`cad_source_impact`。资源均按完整原始 UTF-8 字节的 sha256 存入独立目录，ref 统一为 `<resourceName>@<64hex>`；目录只记录不可变对象的引用关系，不保存 workflow run/stage 身份；
  - 保持 `ArtifactName`、`ARTIFACT_SPECS`、`ArtifactMeta`、`ArtifactIndex`、旧 `artifacts/index.json`、`putContentAddressed`、`listArtifacts` 的现有格式与行为不变。新增 `putCadResource`、`readCadResource`、`listCadResources`，资源目录自身版本化并按作用域隔离；
  - 受管路径把资源字节写入 `CaseToolScope.putObject`，通过明确的资源修订或引用记录纳入提交；不得向受管 run 制品塞入无 run 元数据；
  - 增加兼容回归：由冻结的旧版索引读取器读取新操作前后的旧索引，结果不变。新读取器仍能读取所有旧索引和旧制品。
- **先行测试**：七类资源的写入、同内容幂等、读回摘要核对与目录列表；资源名非法、摘要损坏、目录版本未知均拒绝；旧 `artifacts-store.spec.ts` 的行为断言保持不变，仅按 API 版本规则把 `ARTIFACT_API_VERSION` 的期望从 8 升为 9 并补新导出存在性断言；旧版读取器读取包含新 CAD 资源的案卷时，旧索引字节与读取结果不受影响。
- **验收检查**：`C04-1`、`C04-2`、`C04-3`。

### T05 二进制不可变 CAS 与受管对象适配（原始字节哈希）

- **depends**：无（与 `T04` 并行）。
- **提交归属**：提交 2。
- **落点文件**：
  - `packages/patent/patent-tools/src/figure/pdir/source-store.ts`（扩展）；
  - 新增 `packages/patent/patent-tools/src/figure/pdir/cad-binary-cas.ts`（封装 legacy 文件 CAS 与受管 `CaseToolScope.putObject`/`readObject` 两种后端）；
  - 测试：扩展 `packages/patent/patent-tools/tests/figure-pdir-source-store.spec.ts`，新增 `packages/patent/patent-tools/tests/figure-cad-binary-cas.spec.ts`。
- **改动内容**：
  - 在 `source-store.ts` 新增 `writeImmutableBytes(path: string, bytes: Uint8Array, expectedSha256: string, label: string): Promise<void>`（原始字节 sha256 比对、`writeFileAtomic` + `chmod 0o444`、已存在时按字节 sha256 幂等返回、不符抛 `file_conflict`）和 `readImmutableBytes(path: string, expectedSha256: string): Promise<Uint8Array>`（读回原始字节核对 sha256，缺失/不符抛分类错误）；
  - 在 `cad-binary-cas.ts` 定义统一接口 `CadByteStore`（`put(bytes, { mediaType, format }): Promise<{ ref, sha256 }>`、`read(ref): Promise<Uint8Array>`），`format` 来自 T03 的封闭枚举而不是文件名。legacy 用内部 `(mediaType, format)` 表决定 `.step`、`.iges`、`.brep`、`.fcstd`、`.json` 等只读物化扩展名，未知组合保留 `.bin` 且仍可凭清单格式读取，**禁止调用方传任意扩展名**；受管实现调用 `CaseToolScope.putObject(bytes)`/`readObject(digest)`，负责剥离/补齐 `sha256:` 前缀；所有路径经 `resolveConfinedPath` 限制在案卷根内。
- **先行测试**：固定非 UTF-8 字节数组（含 `0x00`、无效 UTF-8 序列）往返逐字节相等；已存在文件被外部改写后 `writeImmutableBytes` 抛 `file_conflict`；`readImmutableBytes` 在字节篡改后抛摘要错误；伪造扩展名/ref 路径穿越（`../`）拒绝。
- **验收检查**：`C05-1`、`C05-2`、`C05-3`。

### T06 来源导入入口、`patentCadSources` 门面与真实参考适配器

- **depends**：`T03`、`T05`。
- **提交归属**：提交 3（计划 §7-3）。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/cad-source-service.ts`（接口、declaration merging、门面实现与 `registerPatentCadSourceService`）；
  - 新增宿主持久化导入操作与模型可见来源导入工具（建议名 `import_cad_source`）；它复用 T03 的纯校验和 T05 的字节存储，是人工导入与外部适配器共同使用的入口；
  - 修改 `packages/patent/patent-tools/src/wiring.ts`（在门面启用 Config 下经 `ctx.effect()` / 插件生命周期发布 `ctx.provide('patentCadSources', facade)`；默认不强制依赖任何外部 provider）；
  - 修改 `packages/patent/patent-tools/src/config.ts`（如需门面开关，加 `z.boolean()` Config 字段，随后运行 `pnpm exec tsx scripts/gen-config-catalog.ts` 更新 `docs/config-catalog.md`）；
  - 测试：新增 `packages/patent/patent-tools/tests/cad-source-service.spec.ts`，并关注 `registration.spec.ts`、`registration-dispose.spec.ts`、`wiring-composition.spec.ts` 的计数/领域断言。
- **改动内容**：
  - 公开导入工具接收工作区或授权根内的工作文件，区分建模源、导出文件与角色；它把这些字节绑定成 `cad_source_bundle` 并返回宿主生成的结构化 `SourceContentRef`。工具不接受可执行脚本指令，不直接信任调用方给出的摘要；受管模式走当前 `CaseToolScope`，legacy 模式走当前案卷根；
  - 在独立插件仓库增加一个真实 CAD Studio 参考适配器交付项：它以桥接插件形式与门面挂载在同一专利服务领域，通过 CAD Studio 的公开工具接口取得真实模型、导出和对象标识，再调用 `registerProvider`。它不需要也不允许把 CAD 运行时加入本仓依赖；本仓用共享契约 fixture 和双方端到端测试验收，不能用 fake provider 代替；
  - `declare module '@deepseek-ai/cordis' { interface Context { patentCadSources?: PatentCadSourceFacade } }`（若仓库对可选服务声明要求非可选字段 + `ctx.get` 类型推导，参照 `patentFigureCapabilities` 的现有声明方式实现，保证 `ctx.get('patentCadSources')` 返回 `PatentCadSourceFacade | undefined` 且类型检查通过）；
  - `PatentCadSourceProvider` 接口：`providerId`（branded 或受限非空字符串）、`kind`（`'cad-studio' | 'freecad-mcp' | 'other'`）、`capabilities`（只读描述支持的操作集合），方法按阶段提供：`describeImport?`（导入描述，不含可执行脚本）、`resolveObjects?`（按 bundle ref + `cadObject` + `anchorRules` 解析候选点与模型下标）、`measure?`（后续阶段 3 用，阶段 1 可只留最小接口 + 后续加法）；
  - 门面方法：`registerProvider(provider): () => void`（返回 disposer，重复 `providerId` fail loud）、`listProviders()`、`resolveObjects(...)`（按 `providerId` 路由，找不到提供方抛 `PatentToolError('setup_required', ...)` 并注明提供方 id，不静默换别的提供方）；
  - 门面内部不写案件文件、不持有 `caseDir` 写权限。
- **先行测试**：人工导入工具把真实 `.FCStd`/参数文件和 STEP 写入后返回可重读引用，分别得到 `authored` 与 `export-only`；非法来源不能生成 ref。共同挂载在同一服务领域的桥接插件能看到门面并注册；另一个 realm 的同名 `provide` 不会被当作有效注册。重复注册冲突、注销后重注册、dispose 清理与未知 `providerId` 均有断言；真实 CAD Studio 桥接适配器 fixture 完成导入与对象解析，证明不是只测 fake provider。
- **验收检查**：`C06-1`、`C06-2`、`C06-3`、`C06-4`、`C06-5`、`C06-6`。

### T07 CAS 来源重读与宿主验证器（离线，不调外部 provider）

- **depends**：`T03`、`T05`。
- **提交归属**：提交 4（计划 §7-3 / §7-4 交界，可独立提交为 3b）。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/pdir/cad-source-store.ts`；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-source-store.spec.ts`（`[无 FreeCAD]`）。
- **改动内容**：
  - 定义 `VerifiedCadSource`：`bundle`（已校验 `CadSourceBundle`）、`bundleRef: SourceContentRef`、`exportFiles: { source: SourceContentRef; localPath?: string }[]` 与 `evidenceLevel`。`localPath` 只能指向导入步骤预先物化且摘要核对的受限文件；本模块只读，不创建或改写文件；
  - 实现 `loadVerifiedCadSource(reader: CadSourceCasReader, ref: string, expectedSha256?: string): Promise<VerifiedCadSource>`（`reader` 抽象 legacy `ArtifactStore.getArtifact` + `CadByteStore` 或受管 `CaseToolScope`）：
    - 读取清单 JSON → `parseCadSourceBundleJson`；
    - 对每个建模源和导出文件 `SourceContentRef` 调 `CadByteStore.read` 取原始字节 → 重算原始字节 sha256 与 `SourceContentRef.sha256` 比对（不用 `sha256Hex(text)` 哈希解码字符串）；
    - 校验作用域匹配（清单若声明了 `caseId`/`projectId`，与调用方作用域不符拒绝）；
  - 全程不调用 `patentCadSources` 或任何外部插件服务，且文件系统写入次数为零。
- **先行测试**：正常两类 bundle 从 CAS 原始字节校验通过；导入步骤预先物化的投影文件可由验证器核对，未物化或已篡改时失败。清单字节被改 1 字节、导出模型字节被改、CAS 文件缺失、跨案作用域引用均抛出具体分类错误；同请求重复读取幂等且不写盘。
- **验收检查**：`C07-1`、`C07-2`、`C07-3`、`C07-4`。

### T08 PDIR 来源合并与 `figureSourceDigest` 扩展（旧输入摘要不变）

- **depends**：`T03`（与 `T07` 可并行开发，集成依赖 `T07`）。
- **提交归属**：提交 4（计划 §7-4 一部分）。
- **落点文件**：
  - `packages/patent/patent-tools/src/figure/pdir/artifact-build.ts`（扩展 `mergeModelSources` 或新增导出/内部函数 `mergeCadSourceIntoPdir`）；
  - `packages/patent/patent-tools/src/figure/pdir/expectation.ts`（`collectFigureSources`）；
  - `packages/patent/patent-tools/src/figure/pdir/projection-sources.ts`（如需让模型来源支持 CAS ref，扩展选项而不破坏默认行为）；
  - 测试：扩展 `figure-pdir-expectation.spec.ts`、`figure-pdir-digest.spec.ts`、`figure-pdir-artifact-build.spec.ts`、`figure-pdir-artifact-tool.spec.ts`。
- **改动内容**：
  - 新增 PDIR 合并函数（编译后、计算 `caseSemanticDigest` 前调用）：将 bundle 清单 `SourceContentRef` 写入 `document.sources`，将每个导出模型的 `SourceContentRef`（`ref` 指向 `figure-sources/<sha256>.step` 等 CAS 位置）写入对应投影 `DrawingView.sourceContent`，并把同一 `SourceContentRef` 去重合并进 `document.sources`；同 `ref` 不同 `sha256`/`mediaType` 立即抛 `invalid_tool_input`（沿用 `mergeModelSources` 冲突语义）；
  - 修改 `collectFigureSources`：保留原有 `view.sourceContent`、`payload.sourceContent`、`ref` 匹配 `modelPaths` 的逻辑，**额外**收集 `document.sources` 中 `ref` 属于来源证据命名空间（正则如 `/^cad_(source_bundle|component_registry|binding_table|mapping_resolution|state_manifest|admission_waiver)@[0-9a-f]{64}$/`）的项，排序与去重规则不变；命名空间解析集中在一个函数，不散落在各消费者中；
  - 保证对未绑定来源的旧 `PdirSemantic`（`document.sources` 无上述命名空间 ref、无 CAS `view.sourceContent`）`collectFigureSources` 和 `figureSourceDigest` 输出**逐字节不变**。
- **先行测试**：旧 `document.sources` fixture 的 `figureSourceDigest` 与基线相等；绑定 bundle 后 `figureSourceDigest` 包含模型 CAS sha256 与清单 sha256（篡改清单 sha256 → `figureSourceDigest`、`caseSemanticDigest`、`artifactDigest` 三者都变，`approveSemanticPdir` 拒绝旧 receipt）；把 bundle 只放 `supportingEvidence` 不改变 `artifactDigest` 的反例断言保持存在（证明我们没走错路）。
- **验收检查**：`C08-1`、`C08-2`、`C08-3`、`C08-4`。

### T09 `build_pdir_figure_artifact` 绑定来源与 CAS 模型投影

- **depends**：`T07`、`T08`。
- **提交归属**：提交 4（计划 §7-4，核心构建提交）。
- **落点文件**：
  - `packages/patent/patent-tools/src/tool/build-pdir-figure-artifact.ts`（`PARAMETERS`、输出 schema、`execute`、`DESCRIPTION`）；
  - `packages/patent/patent-tools/src/figure/pdir/artifact-build.ts`（`PreparePdirFigureInput` / `BuildPdirFigureArtifactInput` 增加已验证来源输入，投影路径覆盖）；
  - 测试：扩展 `figure-pdir-artifact-tool.spec.ts`、`figure-pdir-artifact-build.spec.ts`、`figure-freecad-pdir.spec.ts` 与 `[需 FreeCAD]` `figure-freecad-pdir-real.spec.ts`。
- **改动内容**：
  - 工具参数新增结构统一的不可变引用：`cad_source_ref`、可选 `cad_component_registry_ref`、`cad_mapping_resolution_ref` 与 `cad_state_ref`，每个均为 `{ ref, sha256, mediaType }`；工具不接受映射表当前指针，也不在 `prepare/build` 调用 `patentCadSources`。输出 schema 与 TS 类型新增 `sourceIntegrity: 'verified' | 'not_assessed' | 'failed'`、`evidenceLevel` 与规范化后的引用；该字段只表示字节、清单和跨引用完整性；`DESCRIPTION` 写明 prepare/build 仅消费快照；
  - 导入步骤把导出模型字节物化为投影器可读的受限文件；`prepare` 与 `build` 只调用只读的 `loadVerifiedCadSource`，核对已有清单、对象和模型字节，不写 CAS、不重新物化、不调用提供方；
  - 给了 `cad_source_ref` 时：模型文件字节一律以 CAS 导出文件为准（宿主用 CAS 模型本地路径作为 `resolvedModelPaths` 传给 FreeCAD，不用外部原路径文件字节）；校验 `figure_input.model_path`/`model_paths` 数量与 bundle 导出文件数一致（顺序与导出文件对应），把解析出的 `resolvedModelPaths` 显式传给 `preparePdirFigure`/`buildPdirFigureArtifact`（消除 `artifact-build.ts` 内部再次按 `figure_input` 旧路径解析模型导致的双口径）；
  - 文件缺失/摘要不符/跨引用不一致属于完整性错误，**无论门禁档为何都直接失败**；`cad_source_ref` 未传时 `sourceIntegrity: 'not_assessed'` 且不改变现有 PDIR/摘要。`cad_mapping_resolution_ref` 若给出，其 bundle、登记和映射引用必须与随附不可变引用一致。
- **先行测试**：无来源 `prepare`/`build` 结果与基线一致且 `sourceIntegrity === 'not_assessed'`；给来源后 `prepare` 的 `semanticDigest` 覆盖来源和解析快照（换 receipt 重签后 `build` 成功，旧 receipt 在 `build` 被拒）；外部 `model_path` 文件被替换但 CAS 模型不变时投影字节不变；CAS 清单/模型/解析快照被篡改时 `prepare` 与 `build` 都失败；提供方能返回变化值时，只在独立解析步骤调用，prepare/build 调用次数为零。`[需 FreeCAD]` 真机投影返回的 `geometryContent`/SVG 正常生成。
- **验收检查**：`C09-1`、`C09-2`、`C09-3`、`C09-4`、`C09-5`。

### T10 `generate_structure_figure` 来源完整性报告与复用键扩展

- **depends**：`T07`。
- **提交归属**：提交 4（与 `T09` 同提交或紧随其后独立小提交）。
- **落点文件**：
  - `packages/patent/patent-tools/src/tool/generate-structure-figure.ts`（`parameters`、`DESCRIPTION`、`execute`、`structureReuseKey`）；
  - `packages/patent/patent-tools/src/tool/structure-types.ts`（`GenerateStructureFigureInput`、`GenerateStructureFigureOutput`、`GenerateStructureFigureDeps`）及 `STRUCTURE_FIGURE_OUTPUT_SCHEMA` 定义处；
  - 测试：扩展 `packages/patent/patent-tools/tests/structure-figure-tool.spec.ts` 与 `figure-render-reuse.spec.ts`。
- **改动内容**：
  - 工具入参加可选 `cad_source_ref`（可选 `cad_source_sha256`）；若传入，通过 `T07` 校验来源并把 `run.modelPaths` 替换为 CAS 中已核对的导出模型路径（数量一致性检查同 `T09`）；未传时维持现有输入路径行为；
  - 输出新增可选 `evidenceLevel`、`sourceIntegrity`（未传来源时为 `'not_assessed'`，完整性通过时为 `'verified'`，完整性错误走结构化失败，不返回伪成功值），同步 JSON Schema 与摘要。该工具是非正式预览通路，不返回整体 `passed`，也不应用几何或映射准入门禁；
  - `structureReuseKey` 的 `request` 中增加 `cadSource: { ref, sha256, checkVersion: 1 } | null`（解析后的值，不依赖可选未归一字段）。
- **先行测试**：无来源调用输出 `sourceIntegrity === 'not_assessed'` 且其余旧字段保持；同来源同模型第二次调用命中 reuse（不调 render port）且返回的 `sourceIntegrity` 正确；更换 bundle（即使原始 `model_path` 字符串不变）reuse 不命中、重新调用 render port；`export-only` 在预览中仍只返回事实和来源限制，不因 `cadSourceGate` 被描述成整图通过。
- **验收检查**：`C10-1`、`C10-2`、`C10-3`。

### T11 来源门禁 `Config`、持久化核查与 M1 文档同步

- **depends**：`T09`、`T10`。
- **提交归属**：提交 4 收尾（文档与配置）。
- **落点文件**：
  - `packages/patent/patent-tools/src/config.ts`（新增 `cadSourceGate: z.enum(['off', 'warning', 'error']).default('off')` 及必要说明；`wiring.ts` 注入 deps）；
  - `packages/patent/patent-tools/README.md`、`README.zh.md`、`README.i18n.yaml`（按现有配对机制）、`packages/patent/patent-core/README*.md`（若公开类型有 README 列表要求）；
  - `docs/subsystems/patent-figures.md`、`docs/subsystems/patent-figures.zh.md`；
  - `docs/config-catalog.md`（生成）。
- **改动内容**：
  - 在 README 写明确定矩阵：文件缺失、摘要不符、跨案引用与来源清单非法是完整性错误，任何档位都失败；未传来源的旧调用在 `off/warning/error` 均不阻断且标记未评估；有效的 `authored` 不产生来源证据缺口；有效的 `export-only` 在 `off` 下接受并记录限制，在 `warning` 下对正式构建产生警告，在 `error` 下因不能从建模源重建而拒绝；`generate_structure_figure` 不应用该正式门禁；M3 的准入缺口继续扩充这张表，不改变以上规则；
  - 子系统文档写明：`PdirDocument.sources` + `view.sourceContent` 绑定位置、`semanticDigest`/`figureSourceDigest`/`artifactDigest` 变化规则（换来源需重签 `figure-semantic`）、CAS 布局（JSON 清单 `name@sha256` + `figure-sources/<sha256>.<ext>` 二进制字节）、离线重读不依赖 CAD 插件在线；
  - README 配置表与工具表同步（保持包 README 既有篇幅/结构门禁）。
- **先行测试**：`config.spec.ts` 与表驱动契约测试覆盖 default `off`、非法档位拒绝，以及“无来源 / authored / export-only / 完整性错误”四行在三个档位下的精确结果；预览工具不使用正式门禁。文档生成物先改源码再生成。
- **验收检查**：`C11-1`、`C11-2`、`C11-3`、`C11-4`。

---

## M2：部件映射与逐视图锚点（计划阶段 2）

### T12 独立部件登记、旧身份迁移与 `compilePdir` 接线

- **depends**：`T09`（在已扩展的 PDIR 来源链路上改）。
- **提交归属**：提交 5（计划 §7-5 一部分）。
- **落点文件**：
  - 新增 `packages/patent/patent-core/src/figure/cad-component-registry.ts` 与严格校验；
  - 新增独立部件登记的版本存储、当前指针和模型可见登记/迁移操作（复用 T04 的 CAD 资源目录与当前指针模式）；
  - `packages/patent/patent-tools/src/figure/pdir/electrical-mechanical.ts`（`compileProjection` / `readProjection` 内部支持外部组件标识，默认缺省保持旧行为）；
  - `packages/patent/patent-tools/src/figure/pdir/artifact-build.ts`（`PreparePdirFigureInput` 可选传入组件身份映射/`numerals`）；
  - `packages/patent/patent-tools/src/figure/numeral-store.ts`（每条分配显式引用登记的 `componentId`，标号仍单独保存）；
  - 测试：新增 `figure-cad-component-registry.spec.ts`、登记工具/旧身份迁移测试，并扩展 `figure-pdir-electrical-mechanical.spec.ts`、`figure-pdir-compile.spec.ts`、`figure-pdir-roundtrip.spec.ts`。
- **改动内容**：
  - `cad_component_registry` v1 保存不可变 `componentId`、当前名称、别名和状态；`componentId` 由宿主创建，名称、别名或状态的修改产生新登记版本。标号表单独保存并引用登记版本的 `componentId → numeral` 分配，登记表内部不保存 numeral，不再以 numeral 充当身份，也不形成两份可改映射；
  - 登记入口支持新建部件、改名、停用和确认旧标号到新身份的迁移。旧 `.sati/figure-numerals.json` 中 `componentId === numeral` 或由调用方随意提供的键不自动视为稳定身份；只有逐项确认的迁移记录才能使旧图进入新登记路径；
  - 提供登记版本时，编译以登记表名称和另存的标号分配共同绑定稳定 `componentId`；不提供时，`compileProjection` 生成规则与旧输出现状（包括 `assembly_part_<fig>_<idx>`）保持不变；
  - 登记、标号和编译冲突分别报告，不用改号隐式合并两个部件；跨案件/项目只按当前作用域的登记版本解析。
- **先行测试**：同一登记 `componentId` 改名称、改标号或调整 callout 顺序后仍不变，并在两图中编译为同一 id；新宿主创建两个同名部件时得到两个不同身份；未确认的旧标号记录不得自动注册或迁移；不提供登记时输出逐字段等于旧基线；roundtrip 的 `numeral`/`label`/`point3d`/`model` 保持正确。
- **验收检查**：`C12-1`、`C12-2`、`C12-3`、`C12-4`、`C12-5`。

### T13 `cad_binding_table` v1 类型、锚点规则与纯校验（`patent-core`）

- **depends**：无（`T03` 的模式可直接参照，可在 `T03` 后并行）。
- **提交归属**：提交 5。
- **落点文件**：
  - 新增 `packages/patent/patent-core/src/figure/cad-binding.ts`，从 `patent-core/src/index.ts` 导出；
  - 新增 `packages/patent/patent-core/tests/figure-cad-binding.spec.ts`；
  - 消费 `T01` 的 `binding-sample.json`（必要时补齐作用域字段）。
- **改动内容**：
  - 类型：`CadBindingTable`（`schemaVersion: 1`、作用域 `{ scopeType: 'case', caseId } | { scopeType: 'project', matterId, projectId }`、指定版本的 `componentRegistry: SourceContentRef`、`rows: CadBindingRow[]`）；
  - `CadBindingRow`：`componentId`、`providerId`、`cadObject`（不透明字符串，限长并禁控制字符）、`role`（`'part' | 'subassembly' | 'feature'`）、`anchorRules: { ruleId, kind, params? }[]`（`ruleId` 行内唯一）、可选 `resolution`（来源 bundle ref/sha256、解析状态 `'resolved' | 'ambiguous' | 'missing' | 'not_assessed'`）；
  - 纯校验：`parseCadBindingTableJson` / `serializeCadBindingTable` / `assertCadBindingTable`；每行 `componentId` 必须存在于所引用登记版本，不能把标号或名称当身份；禁止行内出现 `point3d` 作为唯一身份字段、禁止 `Face\d+` 单独作为无 `cadObject` 上下文的长期标识字段、禁止跨作用域重复 `componentId`。
- **先行测试**：样例往返；同表重复 `ruleId`/`componentId` 冲突拒绝；`cadObject` 为空或含脚本注入控制符拒绝；作用域 `scopeType` 判别字段错误拒绝。
- **验收检查**：`C13-1`、`C13-2`。

### T14 映射表存储、登记工具与独立当前指针

- **depends**：`T04`、`T13`。
- **提交归属**：提交 5。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/pdir/cad-binding-store.ts`（或在 `patent-workflow` 通用端口上薄封装，业务校验放 `patent-tools`/`patent-core`）；
  - 新增模型可见的映射保存工具（建议名 `save_cad_binding_table`），只接受作用域内稳定 `componentId`、指定登记版本、提供方与 CAD 对象引用；返回不可变映射引用，不直接修改任何附图；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-binding-store.spec.ts`。
- **改动内容**：
  - 保存映射版本：序列化 canonical JSON → T04 的 CAD 资源接口写入 `cad_binding_table`（受管模式走对应 `putObject` 与资源修订），返回 `SourceContentRef`（`ref = cad_binding_table@<sha256>`）；写入前跑 `assertCadBindingTable`；
  - 当前指针单独存文件（legacy：`<caseDir>/cad-bindings/current/<scopeKey>.json`；受管：走 `CaseToolScope` 修订/记录端口或对应项目隔离路径），指针 JSON 记录 `version: 1`、作用域（`caseId` 或 `matterId`/`projectId`）、`bindingRef`、`bindingSha256`、`updatedAt`；
  - 模型可见工具不信任调用方填入的摘要或路径；它通过当前作用域解析登记版本与对象引用，调用宿主保存函数。发布当前指针是可选独立动作，正式附图仍必须提交不可变版本引用；
  - 发布当前指针复用 `publishCurrentPointer`（文件锁 + 基线比较）或同模式封装（把内部 `artifactRef` 比较泛化为接受目标 ref 字段，或写等效 `withFileLock` 逻辑，不复制大段代码）；发布前重读不可变映射并核对 sha256 与作用域一致。
- **先行测试**：通过公开保存工具能建立映射并取得 ref；同内容重复保存同 ref；修改一行映射产生新 ref 且旧 ref 内容不变；两个不同 `ProjectRef` 写当前指针互不覆盖；旧基线并发发布第二次报 `file_conflict`；指针指向不存在/篡改映射时报错。
- **验收检查**：`C14-1`、`C14-2`、`C14-3`、`C14-4`。

### T15 映射解析快照与规范化 `figure_input` 整形（消除 prepare/build 漂移）

- **depends**：`T06`、`T12`、`T14`。
- **提交归属**：提交 5。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/pdir/cad-mapping-resolver.ts`；
  - 新增模型可见映射解析工具（建议名 `resolve_cad_mapping`），输入为不可变来源、登记版本、映射版本和提供方标识，输出 `cad_mapping_resolution@<sha256>`；
  - 修改 `build-pdir-figure-artifact.ts`，只接受 `cad_mapping_resolution_ref`，不声明 `cad_mapping_ref`，不调用解析工具或提供方；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-mapping-resolver.spec.ts`。
- **改动内容**：
  - 实现明确的**独立解析、出图只读快照**流程：
    1. 公开 `resolve_cad_mapping` / `resolveCadMappingSnapshot(...)`：读取不可变 `CadBindingTable` 与其引用的指定版本 `CadComponentRegistry` → 校验作用域 → 按 `providerId` 经 `patentCadSources` 门面调用提供方 `resolveObjects` 解析固定规则列表中的候选 3D 点（带 `ruleId`）与所属导出模型下标 `model` → 产出不可变解析快照 JSON（含登记、映射和 bundle ref，解析出的每项 `componentId`/`model`/候选、确定性选择结果和状态），写入 T04 的独立 CAD 资源目录并返回 `SourceContentRef`；
    2. 生图编译（`prepare` 与 `build`）：接受映射解析快照 `SourceContentRef`，从 CAS 读取并核对 sha256，把解析出的 `point3d`/`model` 写进规范化 `figure_input.callouts`（对应稳定 `componentId` 与 `numeral`），并把 `cad_binding_table@<sha256>` 与 `cad_mapping_resolution@<sha256>` 的 `SourceContentRef` 加入 `document.sources`（`T08` 的正则命名空间已让映射清单进入 `figureSourceDigest`；同步确认 `cad_mapping_resolution` 也纳入正则，若补正则需确认旧 `document.sources` 无此前缀故摘要不变）；
  - **铁律**：`prepare` 和 `build` **不得**重新调用 `patentCadSources` 或 Python 实时解析坐标；同一映射解析快照 ref 在 `prepare`/`build` 必然产出完全相同的 `semanticDigest`。
  - `ambiguous`/`missing` 项在解析快照中原样记录状态；正式来源绑定路径下必需项非 `resolved` 时统一输出阻断发现并使构建失败，不再保留“编译报错或检查发现”两种实现。
- **先行测试**：公开 `resolve_cad_mapping` 调用真实 provider 契约或 fake provider，写入快照并返回 ref；第一次解析为点 A、第二次为点 B 时得到两个不同快照。使用同一快照 ref 的 `prepare/build` 得到相同 `point3d` 与 `semanticDigest`，两者对提供方调用次数均为 0；跨案 `componentId` 拒绝；快照绑定的登记、映射或模型引用不一致时失败。
- **验收检查**：`C15-1`、`C15-2`、`C15-3`、`C15-4`、`C15-5`。

### T16 FreeCAD 脚本逐视图候选锚点与遮挡不画引线（仅来源绑定路径）

- **depends**：`T15`。
- **提交归属**：提交 6（计划 §7-6）。
- **落点文件**：
  - `packages/patent/patent-tools/src/figure/freecad-renderer.ts`（`StructureRenderSpec` 可选内部字段）；
  - `packages/patent/patent-tools/src/figure/freecad-structure-script.ts`（`StructureScriptParams` / `ScriptPayload` 序列化，缺省不传新键）；
  - `packages/patent/patent-tools/src/figure/freecad-structure-script.py`（候选点选择与按视图绘制逻辑）；
  - `packages/patent/patent-tools/src/figure/freecad-pdir.ts`（传候选参数、manifest 锚点解析、必要时调 `selectVisibleAnchor`）；
  - 测试：`figure-freecad-structure-script.spec.ts`、`figure-freecad-pdir.spec.ts`（fake render port）与 `[需 FreeCAD]` `figure-freecad-pdir-real.spec.ts` / `figure-freecad-real-render.spec.ts`。
- **改动内容**：
  - 内部 `StructureRenderSpec` 固定新增可选 `anchorCandidatesByCallout: { ruleId, priority, point3d }[]`，不改公开 PDIR 载荷；只有来源绑定解析路径传入。不传时 Python `PARAMS` 不含新键，脚本走原 `callout_fragments` + `apply_anchor_visibility` 流程，**旧 SVG 逐字节不变**；
  - Python 脚本在有候选列表时：对每个视图，按固定规则优先级选择通过可见性检查的候选点（沿用 `anchor_visibility` 射线判定 + 落点在所属零件投影占位内核对），用该视图的选中点生成引线/件号 SVG 和 manifest 锚点；所有候选均 `occluded` 时不生成该视图的该 callout 图元和引线，合法地表示该部件在此视图不可见；任一所需候选缺少评估而成为 `not_assessed` 时保留未评估，不当作遮挡。正式路径另要求每个必需部件至少在一个指定视图取得可见锚点，否则阻断；
  - TS 侧 `freecad-pdir.ts` 同步：核对 `manifest.anchors` 与 callout 关联逻辑（现在按 `callout`/`model` 下标对齐，某视图省略某 callout 时锚点数可能少于 callout 数——调整解析允许带 `callout` 索引的子集，不再假设每视图锚点与 callouts 一一对应，同时保证 `buildViewAnchors`/`freeCadViewAnchors` 输入 `model` 字段传 `calloutIndex` 的现有约定正确映射到 `calloutComponentIds`）；
  - **固定布局契约**：跑 `assertFigureLayout(figure, geometry, { requirePresentation: true })` 及 `pdir-checks.ts` 对“某视图少一个 leader/numeral 图元”的断言，并新增一个独立的必需部件覆盖检查。来源绑定路径中，单个视图合法遮挡可以省略该标号；`assertFigureLayout` 不得因此放宽旧路径或通用必需的呈现属性检查。
- **先行测试**：脚本 payload 在无候选时与基线一致；有候选时按固定规则优先级逐一验证，不把“按候选顺序或规则优先级”留作实现选择。fake SVG/manifest 测某视图锚点已确认 `occluded` 且无 leader/numeral 图元时，`freecad-pdir` 正常生成其余几何并把该视图标为遮挡；同一部件在另一指定视图可见时正式覆盖检查通过。`not_assessed` 或缺席所有视图时返回阻断或未评估。`[需 FreeCAD]` 真机用双零件模型验证前视完全遮挡、后视可见，断言前视不画该标号而整图仍可因后视覆盖通过，旧调用保持旧行为。
- **验收检查**：`C16-1`、`C16-2`、`C16-3`、`C16-4`。

### T17 映射核对发现与一致性/四态规则衔接

- **depends**：`T15`。
- **提交归属**：提交 6（或紧随其后的独立检查提交）。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/cad-binding-checks.ts`（纯函数，输入映射表/解析快照 + 本图组件/标号清单 + 必需映射部件列表，输出 `FigureFinding[]` 与 `FigureCheckReport`）；
  - 接入点按最小侵入选择：工具结果 `warnings`/来源报告中返回，或接入 `pdir-checks.ts` 的检查聚合（若改 `pdir-checks.ts` 的既有图检查输出，必须保证无映射旧图不新增任何 finding，旧 `FigureCheckReport` 字节不变）；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-binding-checks.spec.ts`，并按接入位置扩展 `figure-consistency.spec.ts` 或 `pdir-checks` 相关测试。
- **改动内容**：
  - 检查项：`binding-conflict`（一件映射到互斥多对象或绑定表内部冲突）、`numeral-shared-by-unmapped-parts`（一图多部件共用一号/同号异名衔接 `figure-consistency.ts` 规则）、`required-component-unmapped`（必需部件未映射或解析状态非 `resolved`）、`anchor-not-assessed`（遮挡或未评估，按用途 `advisory`/`blocking`/`manual`）；
  - 使用 `aggregateFigureStatus` 聚合四态，不自己发明 `findings.length === 0` 即通过的逻辑。
- **先行测试**：四类问题分别触发对应 `severity` 与 `FigureCheckStatus`；无映射输入返回 `not_applicable` 或空影响结果且不改旧图检查报告。
- **验收检查**：`C17-1`、`C17-2`。

---

## M3：几何准入、状态与影响（计划阶段 3）

### T18 准入条件配置（`Config`）与纯准入评估器

- **depends**：M2 完成（`T16`、`T17`）。
- **提交归属**：提交 7（计划 §7-7 一部分）。
- **落点文件**：
  - `packages/patent/patent-tools/src/config.ts`、`wiring.ts`、`docs/config-catalog.md`（生成）；
  - 新增 `packages/patent/patent-tools/src/figure/cad-admission.ts`（纯评估器）；
  - 测试：扩展 `config.spec.ts`，新增 `figure-cad-admission.spec.ts`。
- **改动内容**：
  - `Config` 增加结构化 `cadAdmission`（zod object，带 `.default(...)` 但每个阈值字段可覆盖，如 `requireValidShape`、`requireClosedShell`、`requireManifold`、`maxInterferenceMm3`、`minWallThicknessMm`、`rulesVersion: 1` 等——默认值由实现评审定并写 README）；
  - 纯评估器输入：宿主已核对的 `VerifiedCadSource`、锚点/映射状态、几何测量证据（含算法版本与是否可重算标记）、`Config` 准入参数、用途（`schematic` | `formal-structure` | `formal-assembly`）；输出 `FigureCheckReport`（四态 + `FigureFinding[]` + `assessmentIssues`），不读盘不启动进程。
- **先行测试**：示意图用途提示级问题仍 `passed`/`not_assessed`（按 `severity` 规则）；正式结构/装配在缺测量证据时不能返回 `passed`（应为 `not_assessed` 或 `failed`）；阈值覆盖经 `Config` 生效；缺来源时按 `not_applicable` 或 `not_assessed` 明确区分。
- **验收检查**：`C18-1`、`C18-2`。

### T19 FreeCAD 几何预检执行与结果核对（子进程）

- **depends**：`T18`。
- **提交归属**：提交 7。
- **落点文件**：
  - 扩展 `freecad-structure-script.py` 预检或新增专用 `freecad-cad-precheck-script.ts` / `.py`（优先复用现有 `subprocess-render.ts` / FreeCAD renderer 子进程启动与超时封装，不新建未受管子进程通道）；
  - 新增 `packages/patent/patent-tools/src/figure/cad-precheck.ts`；
  - 测试：新增 `figure-cad-precheck.spec.ts` 与 `[需 FreeCAD]` 真机用例。
- **改动内容**：
  - 对 CAS 中实际导出模型文件运行 `Part.read` 几何检查，输出机器可读 JSON：每文件 `shapeNull`、`faces`/`edges` 数、`isValid`、闭合壳情况、体积、包围盒、`freecadVersion`、算法版本与耗时；
  - 宿主核对输出中记录的文件 sha256 与本次 CAS 模型 sha256 一致（防止检查的不是同一份文件）；把结果传给 `T18` 纯评估器；提供方若也报告了几何测量，记录双方来源，不一致时以本包 FreeCAD 复算为准或报冲突；
  - 支持取消（透传 `exec.signal`）与超时，失败分类为 `PatentToolError`（不静默当通过）。
- **先行测试**：fake 子进程输出解析与 sha256 不符拒绝；`[需 FreeCAD]` 用有效 STEP fixture 与开放壳/坏 shape 模型（如 `Part.makeShell` 非闭合壳或 null shape）分别断言 `passed` 与 `failed` 且哈希对应正确文件。
- **验收检查**：`C19-1`、`C19-2`、`C19-3`。

### T20 派生状态清单接入与逐视图状态一致性

- **depends**：`T07`、`T09`。
- **提交归属**：提交 7。
- **落点文件**：
  - `packages/patent/patent-core/src/figure/cad-source.ts`（或新增 `cad-state.ts`）：派生状态清单类型与纯校验（`stateType: 'assembled' | 'working' | 'exploded'`、`parentBundle: SourceContentRef`、作者参数/关节值 JSON 安全值、提供方与版本、`derivedExport: SourceContentRef`）；
  - `patent-tools` 状态导入落盘函数（写 `cad_state_manifest` + 派生模型字节入 `CadByteStore`）与 `artifact-build.ts` 视图状态绑定；
  - 测试：核心 schema 测试 + `figure-pdir-artifact-build.spec.ts` / `figure-pdir-expectation.spec.ts` 扩展。
- **改动内容**：
  - 状态清单引用进 `document.sources`（`cad_state_manifest@<sha256>` 前缀已由 `T08` 规则纳入 `figureSourceDigest`）；对应视图 `DrawingView.sourceContent` 指向该状态派生模型 `SourceContentRef`；
  - 一个图只引用一组默认来源与状态（所有普通投影视图模型一致）；仅当每个视图显式声明状态引用且映射关系明确时允许多状态同图（宿主构造逐视图模型列表与 FreeCAD 投影输入；若现有单次 TechDraw 投影不支持逐视图不同模型集合，首版明确限制为“同图多视图共用同一状态，跨状态同图需拆图或独立视图文件后合版”，并在文档和校验中显式报错拒绝而非静默用错状态——实现前按代码可行性选定并在任务说明中记录）；
  - 作者状态模型投影时 `exploded` 缺省/`false`，与现有 `exploded: true` 启发式自动爆炸在 `warnings`/来源报告中区分标识。
- **先行测试**：状态清单父 bundle sha256 不匹配拒绝；引用同图两视图不同状态但未满足显式条件时拒绝；作者爆炸状态清单投影走 `exploded` 缺省且几何来源为该状态模型字节。
- **验收检查**：`C20-1`、`C20-2`、`C20-3`。

### T21 显式豁免记录（绑定版本与范围）

- **depends**：`T18`。
- **提交归属**：提交 7。
- **落点文件**：
  - `patent-core`：豁免记录类型与纯校验（`cad_admission_waiver` JSON）；
  - `patent-core`：为审批范围增加并导出 `cad-admission-waiver`，定义豁免负载摘要；
  - `patent-tools`：经 `ApprovalReceiptVerifier` 验证专用 `cad-admission-waiver` 回执。部署必须为该范围配置独立于事实确认的授权主体；不能把 `evidence-confirmation` 回执改读成豁免；
  - 测试：新增 `figure-cad-waiver.spec.ts`。
- **改动内容**：
  - 豁免字段：`waives: { checkId, ruleVersion }[]`、`target: { bundleSha256, mappingSha256?, modelSha256 }`、适用范围与理由；不允许空 `waives` 或通配 `'*'`；
  - 应用函数输入豁免记录 + 可信 `receiptRef`（经 `approvals` verifier 校验 `caseId`、专用 scope 与期望 digest）+ 当前模型/规则版本；只对精确匹配的检查 id、规则版本和目标 sha256 豁免，其余 finding 原样保留；豁免项在报告里单独列出 `waived: true` 与 waiver ref，不伪装成从未发现问题。
- **先行测试**：有权限主体签发的 `cad-admission-waiver` 才能豁免；有效 `evidence-confirmation` 或普通 `figure-semantic` 回执均被拒作豁免；模型 sha256 变一个字节、规则版本 bump 后旧豁免失效；被豁免项之外的阻断 finding 仍 `failed`。
- **验收检查**：`C21-1`、`C21-2`、`C21-3`。

### T22 变更影响报告（正确反查受影响图）

- **depends**：`T09`、`T15`（若含映射影响）。
- **提交归属**：提交 7。
- **落点文件**：
  - 新增 `packages/patent/patent-tools/src/figure/cad-source-impact.ts`；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-source-impact.spec.ts`。
- **改动内容**：
  - 输入：作用域根（`caseDir` 或受管 `ProjectRef` reader）、旧来源/映射 ref、新来源/映射 ref；
  - 反查当前受影响图：legacy 读取 `caseDir/figure-sources/current/*.json` 全部当前指针 → 用 `ArtifactStore.getArtifact(caseDir, artifactRef)` 读 `drawing_artifact` → 解析 PDIR-S `document.sources` 找出引用旧 bundle/映射 ref 的图；受管按 `ProjectRef` 遍历项目当前修订/投影制品（同样只统计本 `ProjectRef`）；**不得依赖 `listArtifacts()` 作为唯一来源**（测试里专门构造只经 `putContentAddressed` 写入而 `index.json` 无记录的制品验证能找到，或用当前指针路径兜底逻辑）；
  - 对每张受影响图计算/对比新旧 `semanticDigest`、`figureSourceDigest`（或按来源 ref 替换后的预期变化）、列出 `figureNumber`/`figureId`、引用的旧来源、当前指针 `artifactRef`、需重做的审批范围（`figure-semantic` 必失效，`figure-delivery` 随之失效）与 `SpecLinkFinding` 提示（说明书标号若变化）；
  - 报告 canonical JSON 入 CAS，返回报告 `SourceContentRef`；不自动改任何图当前指针、不自动签发新回执。
- **先行测试**：两个项目各有一张引用同一 bundle 的图，只报本 `ProjectRef` 的图；`index.json` 缺该 artifact 条目时仍能经当前指针找到；模型几何指纹不同但文件 sha256 不同均报新制品身份；纯几何指纹变化而 sha256 不变（极端构造）不产生新审批延续。
- **验收检查**：`C22-1`、`C22-2`、`C22-3`。

---

## M4：权项事实证据（计划阶段 4）

### T23 几何事实类型与纯校验（`patent-core`）

- **depends**：M2（`T13`–`T15`）与 `T20` 的来源/状态引用约定。
- **提交归属**：计划 §7-8 的事实证据第一小提交。
- **落点文件**：新增 `packages/patent/patent-core/src/figure/cad-geometry-fact.ts` 与测试 `packages/patent/patent-core/tests/figure-cad-geometry-fact.spec.ts`，从 `index.ts` 导出。
- **改动内容**：事实判别联合（`kind: 'component_present' | 'through_opening' | 'adjacent' | 'spacing_range' | 'visible_in_state'` 等），公共字段：`providerId`、算法与版本、`bundleRef`、`mappingRef?`、`stateRef?`、`unit`、`evidenceContent: SourceContentRef`；观察结论 `observation: 'observed' | 'absent' | 'not_assessed'`（附参数载荷如间距数值上下限/孔轴与直径）。纯校验：`not_assessed` 不得携带声称已测得的数值结论；缺来源版本/单位拒绝；`EvidenceRef` 不混入本记录（法律语义判断走 `T25`）。
- **先行测试**：各 `kind` 合法样例往返；`not_assessed` 带测量值、缺 `bundleRef`、非法 `mediaType` 拒绝。
- **验收检查**：`C23-1`、`C23-2`。

### T24 覆盖矩阵几何事实引用与工作台 D4 接口兼容

- **depends**：`T23`。
- **提交归属**：事实证据第二小提交。
- **落点文件**：
  - `packages/patent/patent-tools/src/figure/feature-coverage-matrix.ts`（`FeatureCoverageFeature` 可选 `geometryFactRefs` 及输出可选项）；
  - `packages/patent/patent-core/src/workbench/` 下覆盖矩阵 DTO 与 `workbench/version.ts`（核查 `WORKBENCH_DTO_V1` 版本策略：新增可选字段是否允许同版本，或按现有 DTO 版本规则升版）；
  - `packages/patent/patent-workbench/src/` 覆盖矩阵读取实现（先 Grep `readCoverageMatrix` 找具体文件）；
  - 测试：`figure-feature-coverage-matrix.spec.ts`、`figure-coverage-matrix.spec.ts`、workbench 对应覆盖矩阵测试。
- **改动内容**：给特征输入与矩阵行增加可选几何事实证据引用及事实观察状态汇总（`geometryFacts` 摘要字段，缺省不出现）；保持原五态 `status` 由既有规则决定（事实引用本身不直接把 `text_only` 改成 `shown` 或把人工确认改为通过）；`Config`/workbench 能力开关（如现有 `coverageMatrix` 开关）默认关闭行为不变；若加前端展示字段，文案全部走 typed locale 字典（`verify-client-ui-i18n`）。
- **先行测试**：未传 `geometryFactRefs` 的旧用例矩阵输出与基线逐字节相等；带事实引用时返回原事实 ref 与观察状态，且不会把 `contradiction` 自动改 `shown`；工作台开关关闭时能力不可用原因不变。
- **验收检查**：`C24-1`、`C24-2`、`C24-3`。

### T25 专业确认（`evidence-confirmation` receipt）与自动失效

- **depends**：`T23`、`T24`。
- **提交归属**：事实证据第三小提交。
- **落点文件**：
  - `patent-core`：专业确认负载类型与 `evidenceDigest` 构造函数（复用 `contentDigest`）；
  - `patent-tools`：确认负载解析、`ApprovalReceiptVerifier` 校验（复用 `figure/semantics/approval.ts` 或 `patent-workflow/artifacts` 的 receipt verifier 模式，核 issuer、签名、`scope: 'evidence-confirmation'`、`caseId`、`evidenceDigest`）与失效状态计算函数；若提供工具签发入口，走宿主审批服务（模型入参不能直接产出已签名 receipt）；
  - 测试：新增 `packages/patent/patent-tools/tests/figure-cad-claim-confirmation.spec.ts`（参照 `figure-semantic-approval.spec.ts` 的签发与验签 fixture 写法）。
- **改动内容**：
  - 确认负载：`{ version: 1, caseId, conclusions: [{ featureRef, factSha256, decision: 'supported' | 'unsupported' | 'pending', rationale }], bundleSha256, mappingSha256?, stateSha256? }`，`evidenceDigest = contentDigest(payload)`；
  - 判定函数：任一事实 sha256、bundle/mapping/state ref、结论内容改变 → 重算 `evidenceDigest` 与回执不符 → 返回 `stale`（失效）；无回执或验签失败 → `unconfirmed`；有效回执但 `decision === 'unsupported' | 'pending'` → 返回非通过状态；只有全部相关确认有效且 `supported` 时法律覆盖确认状态才为 confirmed（与几何事实观察状态分开字段展示）。
- **先行测试**：真实 HMAC 测试密钥签发回执验签通过；改模型 bundle sha256 / 映射版本 / 工作状态 ref / 单条事实 sha256 分别使旧确认 `stale`；伪造 `confirmedBy` 字符串或无签名 receipt 被拒；`unsupported` 即使回执有效也不报通过。
- **验收检查**：`C25-1`、`C25-2`、`C25-3`、`C25-4`。

---

## M5：三维复核意见（计划阶段 5）

### T26 复核线程类型与不可变记录存储（`patent-core` + 存储）

- **depends**：M2（`T13`–`T15`）。
- **提交归属**：复核线程数据提交（计划 §7-8）。
- **落点文件**：新增 `patent-core/src/figure/cad-review-thread.ts` 与测试；存储复用 `patent-workflow` JSON 制品机制（如需新名字 `'cad_review_thread'` 须同步 `ArtifactName`/`managed-artifacts` 白名单并单独提交存储白名单改动）。
- **改动内容**：`CadReviewThread` v1（`threadId`、`scope`、`componentId`、`ruleId`、`sourceBundleRef`、`status: 'open' | 'addressed' | 'closed' | 'invalidated'`、`messages: { authorRole: 'agent' | 'reviewer', authorLabel, text, at }[]`、`attachments: SourceContentRef[]`（提供方定位截图/点云摘录等入 CAS）、`resolutionReceiptRef?`、`parentRevisionSha256?`）。纯校验：`closed` 必须带 `resolutionReceiptRef` 或等效宿主授权字段引用；附件 sha256/mediaType 合法；线程 `componentId` 非空。
- **先行测试**：合法状态迁移记录构造通过；`closed` 无回执 ref 拒绝；跨版本修改生成新 sha256 而旧记录文件不变。
- **验收检查**：`C26-1`、`C26-2`。

### T27 复核线程接口与“代理说明 / 授权关闭”权限门禁

- **depends**：`T26`。
- **提交归属**：复核线程宿主接口提交。
- **落点文件**：`patent-tools` 新增 `cad-review-thread-service.ts`（纯业务函数，接宿主 verifier 与作用域 reader/writer）及对应测试。
- **改动内容**：
  - `appendAgentNote`（追加处理说明，状态最多从 `open` → `addressed`，**永不改 `closed`**，不覆盖旧 messages）；
  - `closeReviewThread`（必须传入由宿主审批服务签发的有效回执且 scope/digest 匹配当前线程最新版本 canonical 摘要；验证通过才写 `status: 'closed'` 新版本）；
  - `relocateThreadsForSource`（新 bundle ref 到来时按 `componentId` + `ruleId` 经 `patentCadSources` 解析重定位：唯一成功保留/更新定位快照，失败写 `status: 'invalidated'` 新版本且保留原记录与原定位输入）。
- **先行测试**：代理调用伪造 `status: 'closed'` 或伪造 `confirmedBy` 被忽略/拒绝；有效回执关闭成功；修改新几何导致解析 `ambiguous` 时线程转 `invalidated` 且原线程 JSON 字节不变。
- **验收检查**：`C27-1`、`C27-2`、`C27-3`。

### T28 复核意见投影视图纯函数

- **depends**：`T16`、`T26`。
- **提交归属**：复核线程视图投影提交。
- **落点文件**：新增 `patent-tools/src/figure/cad-review-projection.ts` 与单测（`[无 FreeCAD]`）。
- **改动内容**：输入意见（含当前/历史定位提示 `point3d` 或视图点）+ PDIR-G（`anchors`、`elements`）+ 视图映射，输出每条意见在各相关视图的图面毫米坐标（如有）与可见性（复用 `GeometryAnchor.visibility` 或调用方提供的脚本射线结论；无证据时 `not_assessed`），不回退到其他部件锚点。返回坐标明确标注是否需换算到共享画布（使用 `Geometry` 所在 `viewId` 与 PDIR-G 坐标系，不混用 SVG viewBox 与模型 mm）。
- **先行测试**：同一意见在两个视图分别 `visible` / `occluded`；视图无证据时 `not_assessed`；部件不存在时不指向任意其他锚点（返回未定位原因）。
- **验收检查**：`C28-1`。

### T29 工作台只读 Remote 接口（UI 另起后续任务）

- **depends**：`T26`、`T27`、`T28`。
- **提交归属**：工作台 Remote 接口独立提交。
- **落点文件**：
  - `packages/patent/patent-workbench/src/`（`types.ts`、`rpc.ts`、只读 reader/service 实现；先读 `docs/subsystems/patent-figures.zh.md:198` 对应实现文件确认 `mode: 'managed'` 与 `caseId` 分支）；
  - 测试：`packages/patent/patent-workbench/tests/` 下新增或扩展对应 reader/rpc/capability contract 测试（含 `workbench-capability-contract.spec.ts`、`workbench-errors.spec.ts` 相关断言）。
- **改动内容**：新增只读方法（如 `listCadSourceReviewThreads` / 项目版 `listProjectCadSourceReviewThreads` 或参数带 `ProjectRef`）返回来源、映射状态、失效范围与线程投影；所有方法对分享查看者保持 owner-only；受管模式只读 `ctx.patentCase` 已提交数据、不回退 `caseRoot`，项目接口要求显式 `ProjectRef`；若 `liveshare` 端点表枚举了 `patentWorkbench/*` 方法，同步加入并设 owner-only；默认只读能力行如实声明（不把只读标成可编辑/可正式交付）。
- **先行测试**：未授权角色/viewer 调用被拒（owner-only）；跨 `caseId` / 跨 `ProjectRef` 读取报 `PROJECT_REQUIRED`/`PROJECT_NOT_FOUND` 或跨案错误而不泄露数据；默认配置下能力契约测试通过。
- **验收检查**：`C29-1`、`C29-2`。

> 界面实现（`packages/client` 或前端工作台面板）不在 `T26`–`T29` 内；若要启动 UI 子任务，须先加载 `dsh-client-ui-ux` 技能并单独建任务（含 i18n 字典与 `test:web` 快照）。

---

## M6：复杂线稿与材料表达（计划阶段 6）

### T30 `typeRef` 历史 schema 版本解析（条件触发的独立前置提交）

- **depends**：无（独立于 M1–M5，可在阶段 6 启动前完成并单独发布）。
- **触发条件**：只有计划改动任何已发布 `payloadSchema`、图型插件 `version` 或 `DRAWING_TYPE_REGISTRY_VERSION` 时才必须做（例如 `T32` 选择直接扩展 `SECTION_HATCH_SCHEMA`）。若 `T31`/`T32` 全部通过 CAS 外部策略清单与内部渲染参数实现、不改 `payloadSchema`，本任务可不执行。
- **提交归属**：独立的 `typeRef` 兼容提交（不得与其他功能混提）。
- **落点文件**：
  - `packages/patent/patent-tools/src/figure/pdir/expectation.ts`（`figureTypeRef` / `typeRef` 生成与校验分离）；
  - `packages/patent/patent-tools/src/figure/artifact.ts`（`assertDrawingArtifactV2` 的 `typeRef` 校验）；
  - `figure/pdir/compile.ts` / `registry.ts`（按 `(typeId, version)` 保留历史插件/schema 查找，或校验时只按 `artifact.typeRef` 声明的历史版本查表比对）；
  - 测试：扩展 `packages/patent/patent-tools/tests/figure-artifact-v2.spec.ts`。
- **改动内容**：在改 schema 前先为当前 v1 投影/剖视 payload 保留版本化 schema 快照（如 `payloadSchemaByVersion` 映射 `{ 1: OLD_SCHEMA }`），使新生成 `typeRef` 升版本而历史 `typeRef.version === 1` 的制品用历史 schema 重算 `digest` 后仍相等；`typeRef` 结构不变（仍是 `{ id, version, registryVersion, digest }`，其中 `registryVersion` 需固定记录当时的注册表版本并可校验——若 `registryVersion` 也要支持历史值，同样保留历史映射）。
- **先行测试**：改造前先落盘一份由当前代码生成的 `mechanical.structure`、`mechanical.assembly`、`mechanical.section` v2 制品 JSON fixture；模拟 schema/插件版本升级后，旧 fixture 仍通过 `assertDrawingArtifactV2`，篡改 `typeRef` 或 payload 仍被拒绝。
- **验收检查**：`C30-1`、`C30-2`。

### T31 可见边类别实测、显式分类与轮廓策略

- **depends**：阶段 0–2 来源链稳定；若策略放 `payload` 则另需 `T30`（优先放 CAS 策略清单 + 内部 `StructureRenderSpec` 参数，避免 `payloadSchema` 变更）。
- **提交归属**：线稿策略独立提交（实测脚本逻辑与 TS 解析分开小步提交亦可）。
- **落点文件**：
  - `freecad-structure-script.py`（按实测类别打显式标记，如 `data-dsh-edge-kind`）；
  - `freecad-structure-script.ts`（`StructureRenderSpec` 可选策略参数）；
  - `freecad-pdir.ts`（`parseViewSvg` / `toGeometryElement` 识别显式类别，缺省保持原线宽推断；`parseViewSvg` 保持安全白名单，新增属性不放宽危险标签）；
  - 线稿策略纯模块（按视图报告删除类别，默认保留技术边界；原投影 SVG 与处理后 SVG 都入 CAS）；
  - 测试：`figure-freecad-structure-script.spec.ts`、`figure-freecad-pdir.spec.ts` 及 `[需 FreeCAD]` 含圆角/样条 fixture 用例。
- **改动内容**：先跑实测脚本确认本机 FreeCAD 对圆角/相切/接缝边的输出形态并把结论写进 `docs/subsystems/patent-figures.*.md` 对应段落；无显式策略参数时 SVG 与 `Geometry` 与基线完全一致；开启策略后只删明确列出的非技术边界类别，生成前后两份 SVG 的 `SourceContentRef` 和按视图删除类别清单。
- **先行测试**：旧 fixture 解析 `role` 不变；带显式类别属性的 SVG 正确映射角色；策略默认空数组时输出 SVG 字节不变。
- **验收检查**：`C31-1`、`C31-2`。

### T32 剖视涂黑状态与孔洞保护

- **depends**：若改 `SECTION_HATCH_SCHEMA`/`SectionHatch` 载荷 schema，前置 `T30`；若采用工具层输入参数映射到内部渲染而不改已发布 `payloadSchema` 结构，可独立实施但仍需处理 `figure.payload` 与旧输入 roundtrip 的一致性（优先在 `T30` 后正规升 `section` payload 版本）。
- **提交归属**：剖视涂黑独立提交。
- **落点文件**：
  - `payload-electrical-mechanical.ts`（`SectionHatch` 与 `SECTION_HATCH_SCHEMA` 按选定兼容路径扩展）、`electrical-mechanical.ts`（`readHatch` / `projectSection` roundtrip）；
  - `solver/providers/section.ts`、`primitives/section-layout.ts`（实心区域与剖面线生成）；
  - `annotation/render.ts`（核查 `fill: 'solid'` path 的填充规则输出）；
  - 测试：`figure-pdir-electrical-mechanical.spec.ts`、section solver/render 相关测试、`checkFigureRendering` 复核测试。
- **改动内容**：
  - `hatch` 支持显式涂黑变体（缺省仍是 45°/3mm 或原参数，旧 `'none'` 语义不变）；按法域规则限定开启（默认关）；
  - **孔洞不被填死**：先核查 `renderPdirGeometry` 序列化 `path` 时是否支持 `fill-rule="evenodd"`（当前 `Shape` 类型为 `{ kind: 'path', d: string }`，无显式 fillRule 字段）。若不支持，不能直接把外轮廓 + 孔环简单拼 `d` 导致孔被填实——可选方案：在渲染器为闭合材料区域 path 受控输出 `fill-rule="evenodd"`（需改 `Geometry` 呈现属性时走 `T30`/呈现属性兼容审查），或用 FreeCAD 剖切后的带孔面直接离散成非重叠三角/分段填充路径（不改变语义）。把选定方案写进代码 JSDoc 与测试；
  - 实心图元进入既有遮挡与文字压盖/引线端子检查（`render-check` / `solver/providers/common.ts`），文字被实心涂黑覆盖时报 finding。
- **先行测试**：带圆孔的零件开启涂黑后渲染复核孔中心无实心覆盖（几何采样或 SVG 路径/填充规则断言）；文字落在涂黑区上触发遮挡/覆盖 finding；未开启涂黑的旧剖视 SVG 逐字节不变。
- **验收检查**：`C32-1`、`C32-2`、`C32-3`。

---

## 发布收尾（横切）

### T33 目录、技能引用、导出与双语子系统文档全量同步

- **depends**：所属里程碑所有代码任务完成（M1 完成跑一次 M1 子集，全部完成跑全集）。
- **提交归属**：文档/目录同步独立小提交（或并入对应代码提交，按仓库 PR 评审习惯，避免无关文档与核心格式混在一个大提交）。
- **落点与动作**：
  - 运行生成器写模式（生成物已 git 跟踪）：
    - `pnpm exec tsx scripts/gen-tool-catalog.ts` → 更新 `docs/tool-catalog.md`；
    - `pnpm exec tsx scripts/gen-config-catalog.ts` → 更新 `docs/config-catalog.md`；
    - 若新增/变更 `Context` 服务声明触发 Cordis 目录检查失败，按报错提示运行对应的 `scripts/gen-cordis-*.ts`（不带 `--check`）；
  - 检查 `packages/bundle/web-app/skills/patent/` 下引用结构出图和 `cad_studio_*` 的 `SKILL.md`，补上“导入来源 → 登记部件与映射 → 独立解析快照 → prepare/审批/build”的公开流程；说明 `generate_structure_figure` 只报告来源完整性，不硬编码强制开启，也不破坏旧人工流程；
  - 更新 `docs/subsystems/patent-figures.md` 与 `.zh.md`，用新流程替换旧的纯人工描述，并记录独立 CAD 资源目录、部件登记、遮挡覆盖规则、`sourceIntegrity` 与 `cadSourceGate` 的准确语义；保持双语逐段对应，运行 `pnpm run verify-repository-references` / `verify-doc-refs`；
  - 确认 `patent-core` 新导出模块满足 `pnpm run verify-patent-core-exports` 与 `verify-export-jsdoc`；
  - 若改了 client UI，另跑 `pnpm run verify-client-ui-i18n`。
- **验收检查**：`C33-1`、`C33-2`；检查清单第二部分第 2–3、5 节（生成物、专项与文档门禁命令块）全部在对应改动面上退出码为 0。

### T34 升级指南与推送前检查

- **depends**：对应发布范围的代码与文档全部合入工作区。
- **提交归属**：升级指南单独或并入改变默认门禁的提交。
- **改动内容**：
  - 若默认门禁档或默认图面行为相对已发布版本发生变化，调用仓库升级指南技能（`.agents/skills/dsh-create-upgrade-guide/SKILL.md`）撰写升级指南，写清变更前后行为、关闭/回退配置（如 `cadSourceGate: 'off'`）与影响对象，过 `pnpm run verify-upgrade-guides`；
  - 按 `.agents/skills/dsh-pre-push-checks/SKILL.md` 选择与本次改动面匹配的检查执行（不在本地默认跑全量 `pnpm run test` 或 `check:all`）：
    1. `pnpm run build:artifacts`；
    2. 任务相关的目标单测与 `[需 FreeCAD]` 测试（或附 CI 真机运行证据）；
    3. `pnpm run build:check`、`pnpm run typecheck`（或 pre-push 规定的 typecheck 范围）、`pnpm run lint`；
    4. 计划 §检查清单中列出的静态/生成物/文档门禁与 `pnpm run verify-persistence-changes`；
    5. `pnpm run test:snapshot`（只读回放；若录制了新会话场景，附 owner 对 JSONL/workspace diff 的审查说明）。
- **验收检查**：`C34-1`、`C34-2`；检查清单第二部分第 4–6 节（快照、持久化、升级指南与提交前最小序列）及第三部分对应发布范围的放行条件全部满足。

---

## 附：任务与提交对照速查

| 计划 §7 提交 | 对应任务 | 首个里程碑是否必须 |
| --- | --- | --- |
| 1. 来源清单类型、纯校验、摘要测试和设计契约 | `T01`、`T02`、`T03` | 是 |
| 2. 内容寻址资源、案件与项目隔离、只读接口 | `T04`、`T05`（JSON 与二进制 CAS） | 是 |
| （补充独立小提交）`patentCadSources` 门面与宿主重读 | `T06`、`T07` | `T07` 必须；`T06` 阶段 1 门面接口可先做最小空实现 |
| 3. 机械图构建绑定来源、工具报告和真实 FreeCAD 回归 | `T08`、`T09`、`T10`、`T11` | 是 |
| 4. 映射表、稳定身份解析和逐视图锚点回归 | `T12`–`T17` | 是（首个里程碑 = 阶段 1 + 2） |
| 5. 准入条件、派生状态和影响报告 | `T18`–`T22` | 否（首里程碑之后） |
| 6. 事实证据、复核线程、线稿策略各自再拆 | `T23`–`T25`、`T26`–`T29`、`T30`–`T32` | 否 |
