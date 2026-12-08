# 专利说明书附图绘制模块：架构级重新设计（v3.2）

- 日期：2026-12-05
- 性质：**设计文档，不含代码变更**。所有现状判断均给出文件与行号证据，证据索引见附录 A。
- 版本：v3.2 在 v3.1 基础上补充契约归属：PDIR-S/G 与共享纯类型由 `patent-core` 持有，`patent-tools` 重导出并实现编译与投影，解决 `DrawingArtifact` 内联 `PdirSemantic` 与 core 不依赖 tools 的冲突。v3.1 保留无损 PDIR、图元归属、逐视图锚点和能力注入；补齐交付 SVG 审批绑定、不可变 artifact 引用、无自引用摘要、持久化证据评估与 legacy 过渡契约；ADR-001–008 均已接受，形成可重新评审的实施基线。
- 阅读顺序：先看 §3 冲突裁决，再看 §4 分层与 §5 PDIR；执行字段、阶段依赖和验收以总方案为准。
- 执行视图：[专利附图总方案 v3.2（2026-12-05）](../.agents/plans/2026-12-05-patent-figure-program-plan.md)。本文保留架构与 ADR 权威；总方案负责执行契约、阶段、工作流与验收映射，标注专项负责逐通路实施细节。

---

## 1. 目标与范围

### 1.1 要解决的架构问题

现状不是"画不出图"，而是三件结构性的事没成立：

1. **没有图面语义中间表示**。三条出图通路各自从工具 JSON 直接走到 SVG 片段或 DOT 文本，坐标决策与图形语义混在同一层。后果：任何"改一处、全图重排"的需求（改标号、换体例、加视图、跨图统一排布）都只能重跑整条链路或手改 SVG。
2. **体例（Style）不是一等公民**。现场已验证的制图体例（线宽 5/2.4/2、字号 30/34、黑体、45° 剖面线、引线样条）只存在于案件目录的 Markdown 与本所口头约定中，代码里散落为互不一致的常量。
3. **产物没有稳定的组件身份**。生成物里没有"这个图元属于哪个部件"的标识，标注工具也无法把用户在图面上的笔迹反查到生成源。于是"标注 → 回改 → 重渲染"这条闭环在结构上不成立。

用户提案从另一个角度命中同一组问题（其 §1："最重要的架构决策是 L4 统一图形中间表示层"），但把解法放在一个**独立子系统 + Go + Python 绘图服务 + 数据库**的形态上。v2 的额外工作是把"哪些想法成立"与"哪些形态不成立"分开——见 §3。

### 1.2 范围

**在范围内**：入口与文档解析的归属、专利语义与制图规划、PDIR（语义层与坐标层）、布局求解、渲染后端准入、附图类型体系、申请类型路由、合规与一致性校验、落盘与预览、标注与说明书联动、迁移路径。

**不在范围内**：三维建模本身（复用 FreeCAD/TechDraw）；阶梯剖／旋转剖的多平面几何切分；成文文档排版与页码；外观设计整条产品线（结论见 §7.2）；视觉模型的能力建设（只定义权限边界）。

### 1.3 设计约束（硬约束，不因提案而放宽）

| # | 约束 | 来源 |
|---|---|---|
| C1 | 本模块的中国专利说明书附图基线采用黑白线条，要求线条均匀清晰、缩至 2/3 可辨；法域允许的照片或彩色例外不自动扩大本模块输入范围 | 《专利审查指南》第一部分第一章 4.3；`office-profile.ts:9-27`；成文侧例外规则 |
| C2 | 附图标记用阿拉伯数字，同件同号，附图与说明书文字、标记表三向一致 | 细则第二十一条；`figure-set-consistency.ts`、`spec-figure-marks.ts` |
| C3 | 图号「图N」置于图正下方；图内除必需词语外无注释 | 细则第二十一条；`submission-page.ts:472`、`delivery-review.ts` |
| C4 | 页码不进图，由文档层或提交系统承载 | 2026-11-30 裁决；`docs/subsystems/patent-figures.md:29-31` |
| C5 | 渲染必须是确定性程序化绘制；位图与生成式图像不得作为本模块附图源。这是产品主动采用的更严限制，不是所有案件一律适用的法定禁令 | `raster-input.ts:5-7`；`patent-tools/README.md:163` |
| C6 | 同一 `environmentDigest` 下，同语义输入、体例与配置产生相同字节；跨环境只承诺可重算 | §10.4；环境包含引擎、平台与实际字体文件摘要 |
| C7 | 系统不得擅自补充技术特征、改变连接关系或创造说明书中没有依据的结构；引用完整与引用支持语义分别验收 | 用户提案 §0 警示；`EvidenceRef` 与语义审批（§5.3） |
| C8 | 成文重检经宿主注入的验证、制品读取和审批验证能力完成；正式档缺提供方即 `setup_required`，不得复制检查器或只信 JSON 自述 | 总方案 §4.5 |
| C9 | 最终 DOCX 写盘后必须 read-back 内嵌媒体，最终核验输出内容寻址交付引用；PDF 如交付也进入哈希链 | 总方案 §4.4、§6.2 |

---

## 2. 现状评估

### 2.1 模块边界与入口

真实边界只有两个，比目录看起来清晰：

| 边界 | 位置 | 内容 |
|---|---|---|
| 工具面（model-facing） | `packages/patent/patent-tools/src/tool/` | 10 个附图/结构线稿工具；schema、输入归一、落版、交付链 |
| 引擎面（library） | `packages/patent/patent-tools/src/figure/`，经 `./figure` 子路径导出 | 渲染器、几何、复核、索引、分析引擎；`package.json` 的 `exports["./figure"]` |

规模：v2 审查快照为 `src/figure/*.ts` 16,592 行、工具层附图相关文件约 8,760 行、包内注册工具 41 个（其中附图 10 个）。spec 文件数与用例数会随迁移变化，v3.1 不把它们写成固定验收口径；M0/M1 统一使用总方案 §8 的 baseline corpus。

**关键事实（v2 新增，决定形态裁决）**：`packages/patent/*` 中**没有任何包依赖 `patent-tools`**。`patent-document`、`patent-filing`、`patent-workflow`、`patent-core` 的 `dependencies` 都不含它。

```sh
node -e "…扫描 packages/patent/*/package.json…"   # 输出：packages depending on patent-tools: NONE
```

这条事实的含义：**制图与成文之间的接缝是产物文件（SVG 路径），不是包依赖**。成文侧读的是图，不是引擎。所以"独立子系统"今天**没有第二个消费方**，抽出它不会解锁任何现有能力（详见 ADR-004）。

### 2.2 三条出图通路与真实数据流

```
tool input (snake_case JSON)
  └─ figure-input.ts  归一 / 图型推断 / 标号读取 / family 续号
       ├─ 矢量图型(circuit/plot/cross_section/sequence/appearance)
       │    └─ vector-figure-build → 各图型 build*() → VectorFigureSpec{widthMm,heightMm,body,labels}
       │         └─ vectorFigureSvg() 包 <svg> → 写盘
       └─ 节点连线图型(flowchart/state/block/hierarchy/template/raw_dot)
            └─ dot-builder(DOT 文本, 纯函数) → render-selector(WASM | dot CLI) → *.svg
  └─ 引线标号 leader-line.ts（仅 SVG 且非矢量图型，`generate-patent-figure.ts:220-221`）
  └─ 落版 submission-page.ts（给定 target_office 时）
  └─ 渲染复核 render-check-gate.ts
  └─ 文字转路径 Inkscape
  └─ 导出 png/pdf(dxf)
```

另有一条独立的结构线稿通路：FreeCAD TechDraw 投影 → `structure-svg-postprocess.ts` → 同一落版器。

关键事实：

- 三条通路**在落版之后才第一次汇合**（`render-check-gate.ts:7-9` 要求"必须在落版之后、文字转路径之前"）。上游没有统一模型。
- 落版会把图形重排到法域幅面（A4 297×210，页边距 25/25/15/15），因此**渲染坐标与最终图面坐标不是一套**，而这件事没有任何显式契约。
- `VectorFigureSpec` 只有 `widthMm / heightMm / body / labels`（`vector-figure.ts:42-51`）——`body` 是不透明 SVG 片段字符串，**不含任何组件 id**。

### 2.3 产物格式与持久化

| 产物 | 位置 | 说明 |
|---|---|---|
| 图 | 案卷 `04-撰写/`（`figure-write-dir.ts`） | `.svg` 主产物；`.png`/`.pdf` 经 Inkscape 全链；`.dxf` 可选 |
| 附图索引 | `.sati/figures-index.json`（`index-store.ts:20`） | 条目 = `{imagePath, analyzedAt, analysis}`——**只存识别结果，不存生成输入** |
| 标号表 | `.sati/figure-numerals.json`（`numeral-store.ts`） | 作用域级权威标号源；**进程内串行，跨进程不保证**（`:11-13`）；已带 `figureNumbers`/`specParagraphs`/`claimNumbers` 三个可选字段（`:34-38`） |
| 剖切中间件 | `<outputDir>/.figN-section/` | 脚本、几何 JSON、`.pat` |

"生成输入不落盘"是标注回改闭环不成立的**直接原因**：`upsertFigureIndex` 写入的是分析结果与时间戳（`figure-output.ts:88-109`），不是构造该图的那份 JSON。

### 2.4 已存在、不要重复实现的护栏

- 法域画像与合规核算：`office-profile.ts`（数值逐条核实并写明出处）+ `compliance.ts`（5 个稳定 check id，`:19-25`）。
- 几何复核：`render-check-findings.ts`（1,134 行）+ `render-check-scan.ts`（1,059 行；元素继承 transform/stroke/text-anchor，曲线按 0.05 mm 弦高展平）。
- 引线放置：`leader-line.ts`（1,194 行；斜向优先、净距外推、越界扩边、变换帧识别）。
- 标号词法与三向一致：`numeral-token.ts`、`figure-set-consistency.ts`、`spec-figure-marks.ts`、`validate_specification`。
- 多图排版：`submission-sheet.ts` + `assemble_patent_figures`（一页 1–2 幅、摘要附图 40×60 mm、不画页码）。
- 位图入口拒绝：`raster-input.ts`（`.jpg/.png/...` 一律拒绝并指向 `analyze_patent_figure`）。

### 2.5 既有的编排、规则与存储事实（v2 新增，直接决定 §3 裁决）

| 能力 | 现实 | 证据 |
|---|---|---|
| 有状态工作流 + 回退 + 人工审批节点 | `patent-workflow` 的 manifest 驱动执行；`FlowGraph` 支持 `agent/tool/quality-check/human-approval/code/sub-workflow` 六种节点；`approval-gate` atom 映射为 `human-approval`；`retry.rewindTo` 提供有界回退 | `flow-graph.ts:8-14`；`workflow-dag.ts:1-14`、`:18-22` |
| 角色化代理 + 工具白名单 | 已有"制图员"worker，工具清单固定为 `generate_patent_figure` / `generate_structure_figure` / `assemble_patent_figures` / `add_patent_figure_references` / `analyze_patent_figure` / `search_patent_figure` / `check_claim_figure_coverage` 等 | `worker-contract.ts:532-543` |
| 可版本化规则库 | `patent-rule` 的 YAML 规则包，每个包带 `id` + `version`，按领域分 `base` / `patent` / `domains/{chemical,legal,mechanical,medical,software}`，并有 `pack.schema.json` 约束 | `patent-rule/assets/rules/base/pack.yaml:3-4`；`assets/rules/` 目录 |
| 持久化形态 | 会话/投影走 SQLite（`storage-sqlite` 是 kv facet），案卷侧事实源是文件（`.sati/*.json` + 案卷目录 + `_matter-log.md`） | `packages/storage/storage-sqlite/package.json`；`figure/index-store.ts` |
| 人工确认原语 | `user-approval` 是"敏感工具动作前的一次性许可"，`never` 策略下 fail-closed；`tool-ask-user` / `user-questions` 结构化提问；`tool-present` 交付呈现 | `packages/interaction/user-approval/README.md:12` |
| 文档解析（格式层） | `docx-kit` 提供 Markdown→DOCX 与 **DOCX→文本投影**；`tool-document` 渲染/转换/重算；会话内 `pdf_read_page`/`pdf_scan`/`ocr_image`/`view_image` | `packages/document/docx-kit/package.json`（description）；`packages/document/tool-document` |
| 说明书结构契约 | 五个部分的顺序与标题由 `patent-core` 唯一持有；附图说明「图N为……」编号由契约层唯一生成（HTML 与 DOCX 两通道共用） | `patent-document/src/document/draftConverter/specDraft.ts:1-9`；`patent-core/src/draft/figureDescriptions.ts:1-7` |

一句话：**用户提案里的"编排、规则库、人工确认、文档解析、版本化"在 DSH 里都有现成承载，缺的是"专利语义 → 附图规划 → PDIR → 图面"这一段。**

### 2.6 已知痛点（按架构影响排序）

| # | 痛点 | 证据 | 架构含义 |
|---|---|---|---|
| P-1 | 产物无稳定组件身份，生成输入不落盘 | `vector-figure.ts:42-51`；`index-store.ts:20`；`figure-output.ts:100` | 标注无法反查生成源；端点归属只能靠几何猜 |
| P-2 | 体例不是配置，常量三套并存 | 规范 S-2 要求 5/2.4/2（`附图制图规范.md:16`）；`section-diagram.ts:222` 用 0.5 mm；`vector-figure.ts:57` 用 0.35 mm；`leader-line.ts:151` 的 `LEADER_GAP=10`；字宽/字高比 `glyph-box.ts:17-21`（0.6/0.75/0.12）与 `leader-line.ts:199-204`（0.55/0.8/0.25）各一套 | 同案不同图线宽不一致；字框两套口径让生成侧躲避与复核侧判定不一致 |
| P-3 | "假通过"：复核可降级、可跳过、可默认不阻断 | `render-check-gate.ts:49-56`；`config.ts:129`；`generate-patent-figure.ts:266-269` | 检查结果不可作为交付证据 |
| P-4 | 标注坐标与图面坐标没有契约 | `annotation.ts:4-8`；`svg-viewport.ts:1-13`；`submission-page.ts:331` | 三级坐标系无显式映射 |
| P-5 | 标号权威源跨进程不安全 | `numeral-store.ts:11-13` | 并行出图会撞号且事后无法判定 |
| P-6 | 直绘图型标号由输入决定，与引线求解器两套实现 | `generate-patent-figure.ts:266-269` | 同一语义两处实现，规则必然漂移 |
| P-7 | 渲染引擎版本未进入证据 | `graphviz-renderer.ts:133-134` | "同输入同输出"依赖未记录的引擎版本 |
| **P-8** | **图型词汇有两套且不一致** | 分析侧 `FIGURE_TYPES` 12 值含 `structure/exploded_view/schematic/unknown`（`analyze-patent-figure.ts:42-54`）；生成侧 `figure_type` 11 值含 `raw_dot/template` 但不含上述四值（`generate-patent-figure.ts:547`） | 生成与核验说的不是同一套图型名词；跨工具比对只能靠字符串近似 |

---

## 3. 冲突裁决

### 3.1 判据

裁决不按"哪种技术更先进"，按三条可验证的判据：

1. **有无当前消费方**（仓库规范：每个抽象必须有当前所有者与需求）。没有消费方的能力，无论多合理都是负债。
2. **是否删得掉自有代码**（依赖优先原则）。引入一个组件若不能删掉本仓既有代码与测试，只增加维护面。
3. **是否威胁 C5/C6/C7**（确定性、可复现、不得擅自补充技术特征）。任何让"同输入不同输出"或"几何来自像素推断"的选型直接否决。

### 3.2 裁决总表

| # | 用户主张 | 现实约束（证据） | 裁决 | 关键理由 |
|---|---|---|---|---|
| 1 | Go 核心服务 | 现有 40 余个工具 / 16.6k 行引擎 + 8.8k 行工具层 / 1,278 条附图用例全在 TypeScript；插件以 `package.json` + `exports` 分发；`dsh` 只启动 Node 应用 | **不采纳** | 重写等于丢弃已验证的 1,278 条护栏；跨语言契约成本高于任何收益 |
| 2 | 独立专利制图子系统 | **没有任何包依赖 `patent-tools`**（§2.1）；成文侧只吃 SVG 文件路径 | **暂缓（形态不采纳，边界保留）** | 没有第二消费方；抽出的服务无人调用，只会多一套部署与鉴权 |
| 3 | Python 专业绘图服务 | 已有"进程外绘图"：FreeCAD（`freecad-renderer.ts`，`freecadcmd` 子进程）、Inkscape（`inkscape-renderer.ts`）、Graphviz CLI（`graphviz-renderer.ts`），三者都走 `ctx.subprocess` 端口 | **改造采纳**（保留进程外能力，不新增 Python 服务） | 需要的"外部绘图"已经以端口形态存在；新增 Python 服务只增加部署面与序列化契约 |
| 4 | LangGraph / 独立 DAG 编排 | 已有 manifest 驱动工作流 + `FlowGraph`（含 `human-approval` 节点）+ `approval-gate` + `retry.rewindTo` 有界回退 + worker 工具白名单（`flow-graph.ts:8-14`、`workflow-dag.ts:1-14`、`worker-contract.ts:532-543`） | **不采纳** | 这是**明确重复建设**：状态机、回退、审批门、角色契约都已存在且在跑真实案件 |
| 5 | PostgreSQL（项目/图纸/结构） | 会话与投影走 SQLite（`storage-sqlite`）；案卷事实源是文件（`.sati/*.json` + 案卷目录 + `_matter-log.md`） | **不采纳** | 无多租户并发写需求；引入 DB 会把"文件即事实源"的审计链劈成两半 |
| 6 | MinIO / 对象存储 | 产物落在案卷目录（`figure-write-dir.ts`），与工作区沙箱策略一致 | **不采纳** | 解决的是多机分发与大文件集中存储，当前无此需求 |
| 7 | FreeCAD / OpenCASCADE | **已在用**：结构线稿经 `freecadcmd` 投影；剖视 `sections.source` 从 STEP/IGES/BREP 切轮廓（`section-source.ts`、`freecad-section-script.ts`） | **采纳（既有能力，限定用途）** | 但不把 CAD 变成主通路：它只服务"已有三维模型"的案件 |
| 8 | RDKit 化学结构渲染 | RDKit **未安装**；化学引擎整体未移植，`recognize_chemical_structure` 返回 unavailable（`README.md:160-163`、`:59`） | **暂缓** | 缺的不只是 RDKit，而是整条 VLM→SMILES→校验链路；补一半没有产出 |
| 9 | OpenCV 图像质量检查 | 图面量测已是**确定性 SVG 几何**（`render-check-*.ts`），不需要像素分析；位图不得入源（C5） | **不采纳** | 对矢量图做像素分析是把可复算的判据换成估算；对客户扫描图评估是另一个需求 |
| 10 | DXF 输出 | **已实现** `svg-to-dxf.ts`，工具参数 `export_dxf`（`generate-patent-figure.ts:621`） | **采纳（既有，非主产物）** | DXF 是可编辑派生物，不能反向成为事实源 |
| 11 | 三维参数化建模 / 约束求解（Constraint 驱动） | 用户自己也说"二维专利附图不必建完整三维 CAD"（提案 §4.3 注）；无求解器依赖 | **不采纳（降级为声明式检查）** | `Constraint` 只做"声明 + 报告违反"，不做求解；求解器是 CAD 级投入，二维附图用不上 |

### 3.3 形态结论

**当前阶段的明确结论**：把制图能力继续做在 `packages/patent/patent-tools/src/figure`，按 v1 的分层重组（§4），**不引入独立服务、不重写语言、不引入数据库**。理由不是"TS 更好"，而是判据 1——独立形态今天没有消费方，而插件内演进每个阶段都能独立交付。

**什么条件下才该变**（写死触发条件，避免下次再争）：

| 触发条件 | 才允许引入 | 成本量级 |
|---|---|---|
| 出现 DSH 之外的宿主（HTTP 服务、外部系统调用制图） | 独立包（`dsh-patent-figure`），仍 TS | 中：拆包 + 版本协调 |
| 多用户 SaaS / 需要按租户隔离存储与配额 | 独立子系统 + 数据库 + 对象存储 | 高：鉴权、迁移、备份、审计重构 |
| 单案附图数 ≥ 百图或需要并行渲染集群 | 渲染工作进程池（仍可留在 Node） | 中：任务队列 + 端口 |
| 需要 RDKit/Matplotlib/OCCT 的原生绑定且 TS 侧无等价物 | Python 绘图服务（只做该能力，不做业务） | 中高：跨语言契约 + 部署 |
| 机械结构图占比成为主业且需要参数化改型 | 三维参数化 + 约束求解 | 很高：等于新建 CAD 子系统 |

---

## 4. 分层（用户 L1–L6 与 v1 合并为单一模型）

### 4.1 合并规则

用户是 **6 层**（业务入口 / 语义理解 / 规划与规范 / PDIR / 绘图引擎 / 质量与交付），v1 是 **6 层**（输入 / 语义 IR + 体例 / 布局求解 / 渲染后端 / 校验 / 落盘预览）。两套不得并存——合并后采用 **A–F 六层**，规则是：

- 用户的"L4 PDIR"是核心，但它把"语义"和"坐标"合成一层；v1 证明这两者生命周期不同（源要长期存，几何要可重算），所以 **D 层内含两个子产物**，不是两层。
- 用户的"L3 规划与规范控制"被**拆到两处**：规划（分类/分幅/标记）进 C，体例与规则资产进 D 的约束侧与 F 的判据侧。理由写在 §4.4（规则的单一来源是数据，生成侧取"约束"、校验侧取"判据"）。
- 用户的"L5 绘图引擎"吸收 v1 的"布局求解"——布局不再是独立层，而是 D 层内部的 Solver 阶段。

### 4.2 分层与代码落点

```mermaid
flowchart TB
  subgraph A["A 入口与文档解析"]
    A1["工具参数 / 结构化 JSON"]
    A2["文件：sections.json / STEP·IGES·BREP / 既有 SVG"]
    A3["文档：DOCX·PDF·MD（格式解析在 document 包，结构化在 B）"]
    A4["拒绝：位图、生成式图像、外部文档引用"]
  end

  subgraph B["B 专利语义"]
    B1["技术特征 / 部件 / 关系 / 视图需求 + EvidenceRef"]
    B2["申请类型与规则裁剪"]
  end

  subgraph C["C 制图规划"]
    C1["DrawingTypeRegistry：三级分类 + 能力声明 + 适用性判定"]
    C2["附图规划：图号 / 视图 / 表达目的 / 跨图一致性"]
    C3["标记管理：分配 / 去重 / 引用"]
  end

  subgraph D["D PDIR（双层子产物）"]
    D1["PDIR-Semantic：DrawingDocument / Figure / View / Component / Relation / Annotation / Constraint"]
    D2["DrawingStyle（体例）：线宽/字号/字体/剖面线/引线/幅面"]
    D3["Solver → PDIR-Geometry：Geometry + owner + anchors"]
  end

  subgraph E["E 绘制与渲染"]
    E1["RendererAdapter 白名单：svg-emitter / graphviz / freecad-techdraw"]
    E2["LeaderSolver：标号落点与引线的唯一实现"]
  end

  subgraph F["F 质量与交付"]
    F1["确定性校验：compliance + consistency"]
    F2["advisory：VLM / 人工提示（不阻断）"]
    F3["四态报告 + DrawingArtifact（digest/evidence）"]
    F4["落版 / 拼版 / 导出 / 预览 / 标注桥"]
  end

  A1 --> B1
  A2 --> B1
  A3 --> B1
  B2 --> C1
  B1 --> C1 --> C2 --> C3
  C3 --> D1
  D2 --> D3
  D1 --> D3
  D3 --> E1
  D3 --> E2 --> E1
  E1 --> F1 --> F3
  E1 --> F2 --> F3
  F3 --> F4
  F4 --> D1
```

| 层 | 用户对应 | v1 对应 | 代码落点（现状） | 目标增量 |
|---|---|---|---|---|
| A 入口与文档解析 | L1 | L0 | `figure-input.ts`、`raster-input.ts`、`section-source.ts`；文档格式解析在 `document/docx-kit`、会话 `pdf_read_page`/`ocr_image` | 新增 `FigureIntake` 门面；文档**结构化**不在本包（§8） |
| B 专利语义 | L2 | 无（v1 只有输入归一） | 雏形：`analyze_patent_figure`（图→语义，方向相反）、`patent-core/draft` 的章节契约 | **主要缺口**：特征/部件/关系抽取 + EvidenceRef（§5.3） |
| C 制图规划 | L3 前半 | 无 | 雏形：`inferFigureType`（`figure-input.ts:448`）、`FIGURE_TYPES`（`analyze-patent-figure.ts:42`）、`numeral-store.ts`、`figureDescriptions.ts` | 新增 `DrawingTypeRegistry`（§6）、附图规划器、标记管理器收口 |
| D PDIR | L4 | L1 + L2 | 雏形：`VectorFigureSpec`（无身份）、各 `build*()` 的坐标计算、`config.ts` 的散装常量 | 语义层与坐标层分家（§5）、体例版本化 |
| E 绘制与渲染 | L5 | L3 | `render-selector.ts`、`viz-wasm-renderer`、`graphviz-renderer`、`inkscape-renderer`、`freecad-renderer`、`leader-line.ts` | `RendererAdapter` 注册表（白名单）、LeaderSolver 唯一化 |
| F 质量与交付 | L6 | L4 + L5 | `render-check-*`、`compliance.ts`、`delivery-review.ts`、`submission-*`、`index-store.ts` | 四态报告、`DrawingArtifact`、标注桥、说明书联动 |

### 4.3 用户 L2/L3 的能力：哪些已有雏形，哪些今天缺失

| 用户能力 | 现状 | 判定 |
|---|---|---|
| 附图类型分类器 | `inferFigureType` 从**输入形状**推断（steps→flowchart 等），不是从技术领域分类；且词汇两套（P-8） | **雏形**，需重建为三级注册表（§6） |
| 规范规则库（独立、可版本化） | `patent-rule` 已是 YAML 规则包（`id`+`version`），但**没有附图专属规则包** | **雏形**，需新增附图 pack |
| 附图标记管理器 | `numeral-store` + `numeral-token` + 三向一致检查；已带 `specParagraphs`/`claimNumbers` | **已具备**，需并入 C 层并接 EvidenceRef |
| 附图规划器（几幅图 / 每幅目的） | **缺失**。图号与附图说明由撰写侧隐式决定（`figureDescriptions.ts` 只做编号与标点） | **缺失**，v2 新增（§6.4 / M2） |
| 技术方案解析（特征/部件/关系） | **缺失**在制图侧。`analyze_patent_figure` 反向（从图读），`draft_specification` 正向但只产文字 | **缺失**，M2 的核心 |
| 技术一致性分析（说明书↔权项映射） | `check_claim_figure_coverage` 只做"权项特征→标记"存在性；无关系/方向比对 | **雏形**，扩展见 §10.1 |
| 解析置信度 / 用户确认状态 | **缺失** | 新增，随 EvidenceRef 一起（§5.3） |

### 4.4 依赖方向与边界规则

```
工具层（application） → A..F（domain） → 基础设施端口（renderer / fs / subprocess / inkscape）
                              ↑
                   依赖倒置：domain 只声明端口，不 import 实现
```

图中 `F4 → D1` 是**运行期数据流**（用户标注/审批被翻译成 patch 再编译），不是编译期依赖：`AnnotationBridge` 的输出类型是 `AnnotationPatch`，D 不认识 F。

**规则为什么拆两处而不是独立成层**：规则既是"生成时的约束"（体例、允许的图型、必填要素），也是"校验时的判据"（S-1…S-12、法域条文）。若立成一层，会退化成第二个开关面板，并出现"生成侧写一半、校验侧写另一半"的漂移（v1 的 P-2 就是这么来的）。所以：**规则的唯一来源是数据（`DrawingRuleSet` + `DrawingStyle`）；生成侧取"约束视图"，校验侧取"判据视图"，两视图由同一份数据投影。**

| 规则 | 检查方式 |
|---|---|
| domain 层不 import 基础设施 | 在 `src/figure/{pdir,plan,assure}` 下搜 `node:fs` / `node:child_process` / `dsh-subprocess` / `@viz-js/viz`，必须为空 |
| 布局层不含 SVG 字符串 | 布局层不得出现 `<svg`/`<line` 字面量 |
| 渲染层不含几何决策 | 渲染层不得出现 `candidatePlacements`、`clearance`、`numeral` 语义 |
| 每个图元可溯源 | `Geometry.owner` 必填；序列化写 `data-dsh-entity` |
| 体例唯一来源 | 除 `DrawingStyle` 定义处外不得出现线宽/字号字面量（现有 `0.35`/`0.5`/`10`/`3.5` 全部迁入） |

---

## 5. PDIR：命名与结构统一

### 5.1 命名裁决

用户 10 个对象与 v1 4 个对象合并为一套。原则：**用户的词优先**（他表达的是领域概念），v1 的词在语义更精确处保留（如 `Artifact` 表达"产物+证据"）。

| 用户 | v1 | 统一后 | 裁决说明 |
|---|---|---|---|
| DrawingDocument | （无） | `PdirDocument` | 采纳领域概念，执行名与总方案统一。案件级持有组件、关系、来源与 `caseId` |
| DrawingFigure | （无） | `PdirFigure` | 采纳领域概念，执行名与总方案统一。一个图号引用案件级对象，持有无损 payload 与可重算 geometry |
| DrawingView | `view`（字段） | `DrawingView` | 采纳为对象。v1 只有 `view.name` 字符串，装不下"主视/剖视/局部放大/向视图"的层级 |
| Component | `FigureEntity` | `Component` | 采纳用户词（领域更准） |
| Relation | `FigureRelation` | `Relation` | 保留（同义） |
| Geometry | `Primitive` | `Geometry` | 采纳用户词；`owner` 必填且为五类判别联合，覆盖部件、关系、视图、图与标注 |
| Annotation | `marks`（字段） | `Annotation` | 采纳为对象：标号 / 文字 / 引线 / 视图名统一到一种"图面标注" |
| Constraint | （无） | `Constraint` | **降级采纳**：只做声明与违反报告，不做求解（§3.2-11） |
| Style | `FigureStyle` | `DrawingStyle` | 采纳用户词；保留 v1 的 `basis`（基准图锚定）与 `version` |
| RendererAdapter | `FigureRenderer` | `RendererAdapter` | 采纳用户词；`RendererAdapter` 注册表**就是**白名单（§5.5） |
| （无） | `FigureArtifact` | `DrawingArtifact` | 保留 v1 概念（产物 + digest + evidence），用户提案缺这一层 |
| （无） | （无） | `EvidenceRef` / `SourceContentRef` | v2 建立溯源，v3 增加可重读内容引用、完整摘要与语义审批 |
| （无） | （无） | `ApprovalReceipt` | **v3 新增**，由宿主签发并绑定案件、scope 与相应摘要，替代审批自述字符串 |

### 5.2 执行契约与共享对象

**PDIR-S／PDIR-G 的字段唯一权威是[总方案](../.agents/plans/2026-12-05-patent-figure-program-plan.md) §4.1–§4.2。** 本文不再复制一套 `DrawingDocument`、`DrawingFigure`、`Annotation` 或 `Geometry` 字段；实施与评审都以总方案的版本化契约为准。架构上必须保持以下不变量：

1. `PdirDocument` 持有 `caseId`、案件级组件、关系和来源；`PdirFigure` 显式引用本图的 `ComponentId`／`RelationId`，并持有逐图型、版本化、无损 `FigureTypePayload`。同一部件跨图同号，同图关系检查不得跨图拼凑。
2. 每个图型插件同时登记 TypeScript 类型、JSON Schema、`compile()`、`projectLegacy()` 和逐字段覆盖矩阵。`dot.raw`／`template.generic` 只作 `escapeHatch` 兼容投影，不参与新案自动规划；不得用保存并原样返回旧输入伪造往返等价。
3. 关系词汇使用总方案的 12 种封闭联合，包含时序图所需的 `message`；旧分析词与工具词只通过别名映射进入。
4. `AnnotationTarget` 可指向 component、relation、view 或 figure；部件锚点按 `viewId + componentId + anchorId` 定位。标号、引线和辅助文字共享 `groupId`，每个标注对象另有 `Annotation.id`。
5. `Geometry.owner` 是 component／relation／view／figure／annotation 判别联合，不再给图号、关系边或坐标轴伪造部件身份。Geometry 不另存 annotationId；标注图元的 annotation id 只从 owner.id 派生。`anchors` 是可 JSON 序列化的逐视图数组，显式记录归属、可见性和来源。
6. `SourceContentRef` 保存可重读内容与完整 SHA-256；逐图型输入字段必须映射到 PDIR 字段或内容引用，未映射项使 M1 验收失败。

总方案引用的局部纯类型由 `patent-core/src/figure/pdir.ts` 持有，`patent-tools/src/figure/pdir.ts` 重导出并实现编译与投影；这些类型不改变上述跨阶段字段：

```ts
type Point = { readonly xMm: number; readonly yMm: number }

type Shape =
  | { readonly kind: 'line'; readonly from: Point; readonly to: Point }
  | { readonly kind: 'polyline'; readonly points: readonly Point[]; readonly closed: boolean }
  | { readonly kind: 'circle'; readonly center: Point; readonly radiusMm: number }
  | { readonly kind: 'path'; readonly d: string }
  | { readonly kind: 'text'; readonly origin: Point; readonly text: string }

/** 指向 ResolvedStyle 的 JSON Pointer；渲染前解析，不携带第二份体例数值。 */
type AppearanceRef = { readonly stylePointer: string }

/** 声明式约束，只检查不求解。 */
type Constraint = {
  readonly id: string
  readonly kind: 'coincident' | 'parallel' | 'perpendicular' | 'aligned' | 'equal-spacing'
  readonly subjects: readonly ComponentId[]
  readonly enforcement: 'check-only'
}

type PdirIssue = {
  readonly code: 'unsupported' | 'missing-capability' | 'invalid-input' | 'not-assessed'
  readonly message: string
  readonly severity: 'blocking' | 'advisory'
  readonly figureId?: FigureId
  readonly componentId?: ComponentId
  readonly relationId?: RelationId
}
```

### 5.3 evidence 溯源与语义审批（落地 C7）

用户提案 §3.2 的“每个部件和关系保存 evidence”是必须采纳的硬约束。`EvidenceRef`、`SourceContentRef` 和 `EvidenceAssessment` 的执行字段以总方案 §4.1、§5.3 为准，合法来源包括说明书、权项、摘要、既有参考图、用户提供的 CAD 模型和可信用户确认；结构化工具 JSON 本身不是来源。

证据验收拆成两个不能互相替代的事实：

1. **`sourceIntegrity`**：确定性工具重新读取 `sourceContent`，核对完整 SHA-256、原文 `quote`、段落或模型 `locator`。只有摘要而没有可重读内容时为 `not_assessed`。
2. **`semanticSupport`**：宿主审批通道确认引文确实支持所挂部件、关系、标注或视图。真实原文挂到错误关系上，仍不得通过。PDIR 出图前必须取得覆盖 `caseSemanticDigest` 的 `figure-semantic` receipt；规划确认与最终交付确认均不能替代它。每条 EvidenceRef 的 `evidenceDigest + sourceIntegrity + semanticSupport + approvalReceiptRef` 持久化到验收记录的 `evidenceCheck.objects[]`，成文时按 artifactRef 重读重算。
3. **无依据不进 PDIR 图面**。`Component`／`Relation` 的 evidence 为空，或文本标注、关系标签、视图目的没有来源且未纳入语义审批，均产生 `unsupported`。旧 JSON 迁移通路只作 advisory；M2 起的新案 PDIR 通路 fail closed。
4. **`user-confirmed` 不是自由文本豁免**。确认人、时间、依据与可信 `evidence-confirmation` receipt 缺一不可；receipt 绑定 `caseId + evidenceDigest`，evidenceDigest 排除 confirmationReceiptRef，模型或普通文件写入工具不能自行签发。
5. **摘要绑定失效**。`caseSourceDigest`、`caseSemanticDigest` 或 `figureSourceDigest` 变化后，旧证据与审批不得静默沿用。`caseId` 来自案卷持久元数据，不得由单图摘要派生。

现状可复用：`numeral-store.ts:34-38` 已有 `specParagraphs`／`claimNumbers`／`figureNumbers`，是标号与段落映射的存储先例；`spec-figure-marks.ts` 已能抽取说明书标记引用。新增的是可重读来源引用和审批验证，不是把段落号字符串当作语义正确性的证明。

### 5.4 坐标层与语义层如何分家

| 问题 | 语义层（PDIR-S） | 坐标层（PDIR-G） |
|---|---|---|
| 存什么 | 有什么部件、什么关系、标几号、叫什么的图 | 每个图元画在哪里、多宽、什么颜色档位 |
| 生命周期 | 长期（进 artifact，供回改） | 可丢弃（随时由 Solver 重算） |
| 谁写 | B/C 层（语义与规划） | D 层 Solver（唯一写坐标者） |
| 单位 | 无 | 全部毫米（`formatMm` 固定小数） |
| 能否含 `anchorHintMm` | 可以，但**只能是提示**（ADR-003） | 是权威值 |

一条硬规则：**渲染器不得写坐标**。现状违反了这条——`VectorFigureSpec.body` 是渲染器上一层的字符串拼接结果（`vector-figure.ts:42-51`），而 `leader-line.ts` 又直接改 SVG 文本。目标形态下，标号与引线由 LeaderSolver 产出 `Geometry`，渲染器只序列化。

### 5.5 RendererAdapter 对应白名单

```ts
type RendererAdapterId = 'svg-emitter' | 'graphviz' | 'freecad-techdraw'

type RendererAdapter = {
  readonly id: RendererAdapterId
  /** 该适配器能画的图型（由类型注册表引用，不反向依赖）。 */
  readonly capabilities: readonly DrawingTypeId[]
  /** 仅在 artifact 记录的同一 environmentDigest 下承诺字节一致。 */
  readonly determinism: {
    readonly sameInputSameOutput: true
    readonly externalVersion: string       // 内置实现取包版本；外部实现取 dot/FreeCAD 版本
  }
  readonly render: (geometry: PdirGeometry, style: DrawingStyle) => Promise<RenderedSvg>
}

interface RendererRegistry {
  register(adapter: RendererAdapter): Disposer   // 注册即白名单；未注册不可用
  list(): readonly RendererAdapter[]
  resolve(typeId: DrawingTypeId): RendererAdapter | undefined
}
```

三条准入规则（写进注册表注释与测试）：

1. 输出必须是矢量或**确定性**栅格；`svg-emitter` 必须存在，保证毫米精确，文字转路径后读端不依赖字体。
2. `determinism.sameInputSameOutput` 必须为 `true`，且 `externalVersion` 必填；渲染器、后处理器、平台、可执行文件与实际字体文件摘要共同进入 `environmentDigest`。缺实际字体摘要时 `reproducibilityCheck` 为 `not_assessed`。
3. 不得接受“图像输入”作为几何来源（C5）；字节级确定性只在同一 `environmentDigest` 下承诺。

对应关系：用户的 `RendererAdapter` ≈ v1 的 `FigureRenderer` ≈ 本注册表项；用户的"CAD/SVG/Graphviz/专业结构渲染器"四类，在当前阶段映射为 `freecad-techdraw` / `svg-emitter` / `graphviz` / **（暂缺，见 §6.5）**。

---

## 6. 附图类型体系与 DrawingTypeRegistry（v2 新增）

这是用户提案里**最有价值的补强**：v1 完全没有类型体系，只有 `figure_type` 枚举，且分析侧与生成侧词汇不一致（P-8）。

### 6.1 三级分类

| 级 | 含义 | 例 | 谁消费 |
|---|---|---|---|
| 一级 `DrawingDomain` | 技术领域 | `mechanical` / `electrical` / `system` / `process` / `software` / `chemical` / `civil` / `appearance` | 规则裁剪（§7）、团队分工 |
| 二级 `DrawingKind` | 表达类型 | `overall_structure` / `orthographic` / `section` / `detail` / `exploded` / `assembly` / `working_state` / `circuit` / `block` / `network` / `flowchart` / `state` / `ui_layout` / `reaction` / `piping` / `six_view` | 类型注册表、渲染器能力 |
| 三级 `DrawingTypeId` | 具体绘图任务（可执行单元） | `mechanical.orthographic` / `mechanical.section` / `process.flowchart` / `system.block` / `appearance.six_view` | 输入 schema、渲染器、规则、验收 |

用户 A–H 八大类作为**一级维度**采纳（A 机械 / B 电气 / C 体系 / D 流程 / E 软件 / F 化学 / G 工程 / H 外观）。但**分类≠实现范围**：当前实现范围只覆盖 `mechanical`（部分）、`electrical`（电路原理图）、`system`（框图/层级）、`process`（流程/状态/时序）、`software`（仅框图形态）、`appearance`（六面视图排布）。`chemical` / `civil` 只有分类位，没有绘图能力。

### 6.2 注册表接口

```ts
type TerminalStyle = 'none' | 'dot' | 'arrow'

type TerminalRule = {
  readonly default: TerminalStyle
  readonly thinWall?: TerminalStyle
  readonly blackened?: TerminalStyle
  readonly thinWallMaxMm?: number
}

interface DrawingTypePlugin {
  readonly id: DrawingTypeId                    // 'mechanical.section'
  readonly domain: DrawingDomain
  readonly kind: DrawingKind
  readonly title: string
  /** 需要调用方提供什么；缺什么就 not_applicable，不硬画。 */
  readonly requires: readonly Capability[]
  /** 绑定的渲染器：必须是已注册且声明支持本类型。 */
  readonly renderer: RendererAdapterId
  /** 本类型适用的规范判据 id（来自 DrawingRuleSet）。 */
  readonly rules: readonly RuleId[]
  /** 引线端子规则；缺省时用 DrawingStyle.terminal.fallback。 */
  readonly terminal?: TerminalRule
  /** 仅供旧投影；新案 resolve() 必须排除，且仍需登记无损 payload 与字段覆盖矩阵。 */
  readonly escapeHatch?: true
  /** 纯函数：给定语义候选集，给出可用性与分数；不调模型。 */
  assess(semantic: PdirSemantic): Applicability
}

type Applicability = {
  readonly applicable: boolean
  readonly score: number                        // 0–1，仅用于排序
  readonly reasons: readonly string[]           // 面向模型/人，说明为什么
  readonly missing: readonly Capability[]
}

interface DrawingTypeRegistry {
  register(plugin: DrawingTypePlugin): Disposer
  list(filter?: { domain?: DrawingDomain; kind?: DrawingKind }): readonly DrawingTypePlugin[]
  get(id: DrawingTypeId): DrawingTypePlugin | undefined
  /** 确定性排序，不选 LLM。 */
  resolve(semantic: PdirSemantic): readonly RankedCandidate[]
}
```

设计要点：

- **`resolve` 是纯函数**。LLM 只负责把候选与理由解释给用户，不参与选择——与 v1 ADR-002"路由是纯函数注册表"一致，也回应了用户的"附图类型分类器"与"不能一个图像模型包打天下"。
- **`requires` 是防硬画的闸**。例如 `mechanical.section` 需要 `cutting_plane` 或 CAD 模型；缺了返回 `not_applicable` 而不是画一张"看起来像剖视"的图。
- **`rules` 把类型与规范绑起来**。这样"剖视图必须标注切平面位置与投射方向"（GB/T 4458.6）就是类型自带的判据，不需要在每个工具调用里记一遍——现状靠 `require_cutting_marks` 参数（`generate-patent-figure.ts:619`）逐个案子记得传。
- **端子按图型声明**。机械结构、装配与剖面默认圆点，薄壁或涂黑剖面用箭头，流程图、框图、电路图与曲线图无端子；Solver 按锚点材料区域选择，渲染器只画结果。尺寸由 `DrawingStyle.terminal.metrics` 提供。

### 6.3 词汇统一（P-8 的解法）

现状两套：

| 侧 | 值 |
|---|---|
| 分析侧 `FIGURE_TYPES`（`analyze-patent-figure.ts:42-54`） | `structure` `flowchart` `state_diagram` `sequence_diagram` `circuit` `block_diagram` `schematic` `exploded_view` `cross_section` `plot` `appearance_view` `unknown` |
| 生成侧 `figure_type`（`generate-patent-figure.ts:547`） | `flowchart` `state_diagram` `block_diagram` `component_hierarchy` `circuit` `plot` `cross_section` `sequence_diagram` `appearance_view` `raw_dot` `template` |

统一方式：**保留两套词表作为“投影”，新增 `DrawingTypeId` 作为唯一权威**。映射表落在一个纯函数模块里（`legacyType → DrawingTypeId`），分析侧多出的 `structure/exploded_view/schematic` 映射到 `mechanical.overall_structure`／`mechanical.exploded`／`system.block`。生成侧的 `raw_dot`／`template` 分别映射到 `dot.raw`／`template.generic`：二者保留注册兼容投影项并标记 `escapeHatch: true`，保存带摘要的 opaque payload，但不参与新案 `resolve()`、适用性判定或自动规则绑定；严格交付仍要求结构化清单或可信人工验收。

这条改造还可以顺手修掉一个真实缺陷：`analyze` 侧会把一张图判成 `structure`，而 `compare_patent_figure_analysis` 与生成侧 `figureType` 比对时用的是字符串近似——统一到 `DrawingTypeId` 后，比对有了明确语义。

### 6.4 附图规划（用户 L3 的核心，v2 新增）

现状没有"画几幅图、每幅表达什么"的规划器：图号由调用方给，附图说明由撰写侧按列表项生成（`figureDescriptions.ts:1-7`）。用户提案 §3.3 的规划器是真需求，但**不应该是"独立 Agent"**。

裁决：**把它做成"确定性候选 + 用户确认"的结构化产物**，不是自主决策的 Agent。

```ts
type FigurePlan = {
  readonly version: 1
  readonly caseId: CaseId
  /** 对同时排除 planDigest 与 approvalReceiptRef 的 canonical FigurePlan 计算完整 SHA-256。 */
  readonly planDigest: string
  readonly applicationType: ApplicationType
  readonly items: readonly {
    readonly figureNumber: number
    readonly typeId: DrawingTypeId
    readonly purpose: string                 // 表达目的（一句，进附图说明）
    readonly components: readonly ComponentId[]
    readonly views: readonly { kind: DrawingView['kind']; name?: string }[]
    readonly rationale: string               // 为什么需要这一幅（可复核）
  }[]
  /** 被排除的候选与原因（避免"少画一幅"无法解释）。 */
  readonly excluded: readonly { readonly typeId: DrawingTypeId; readonly reason: string }[]
  /** 未签发或验证失败即未确认；不得另存可伪造的 approved 布尔值。 */
  readonly approvalReceiptRef?: string
}
```

四条规则：

1. **每幅图必须有一句技术表达目的**，空目的即拒绝（用户提案 §3.3 的"不能追求数量"）。
2. **`excluded` 必填**。只记"画了什么"不记"为什么没画"，事后无法复核，也无法回答客户质疑。
3. **HITL 节点 1 只接受 `figure-plan` ApprovalReceipt**（§11）。receipt 必须绑定同一 `caseId` 与 `planDigest`，由宿主验证通过后才可进入绘制；规划变化使旧 receipt 失效。
4. **规划与撰写互锁**：`items[].purpose` 直接成为附图说明的文本来源（`figureDescriptions` 只负责编号与标点），保证"图的内容"与"说明书的说法"同源。

### 6.5 现状缺口与落地顺序

| 能力 | 现状 | 顺序 |
|---|---|---|
| 类型注册表骨架 + 词汇映射 | 无 | M1（影子投影时同时建只读注册表） |
| `requires` / `rules` 声明 | 无 | M2 |
| 附图规划器（候选 + 确认） | 无 | M2 |
| `chemical.*` / `civil.*` 类型 | 无（化学引擎未移植，见 §3.2-8） | 后续（前置：RDKit 链路） |
| `mechanical.exploded` 真实几何 | 仅分析侧词表有 `exploded_view`，生成侧无该类型 | 后续（前置：装配层级数据） |

---

## 7. 申请类型路由

### 7.1 规则裁剪矩阵

现状：`PatentType = 'invention' | 'utility_model'`（`patent-core/src/claim-draft/index.ts:16`），差异只有一处强制执行——实用新型遇位图/照片直接拒绝，发明只提示（`patent-filing/src/filing/engine.ts:499-512`）。

目标：把"申请类型"变成规则库的**裁剪维度**，而不是散落的 if：

| 规则 | 发明 | 实用新型 | 外观设计 |
|---|---|---|---|
| 附图可为黑白线条 | ✓ | ✓ | ✓（图片/照片为主） |
| 允许照片/位图 | 特定情况（`engine.ts:508-511` 提示级） | **禁止**（`engine.ts:502-506` 阻断） | ✓（本案不含） |
| 必须有表达形状构造的附图 | ✓（4.3） | ✓（7.3(10)，更严） | 不适用 |
| 图号写法 | 图1 | 图1 | 不适用（视图名称） |
| 六面视图体系 | 可选（六面视图） | 可选 | **核心** |
| 摘要附图 | 必需 | 必需 | 不适用 |
| 色彩 | 必要时可彩色 | 必要时可彩色 | 彩色常见 |

```ts
type FigureRuleSet = {
  readonly applicationType: ApplicationType
  readonly required: readonly RuleId[]
  readonly forbidden: readonly RuleId[]
  readonly relaxations: readonly { readonly rule: RuleId; readonly reason: string }[]
}
```

落地方式：不新建包，在 `patent-rule` 的附图 pack 里增加 `application` 维度（该包已有 `domains/*` 的分层先例，`pack.yaml` 带 `id`+`version`），由 C/F 两层读同一份数据。

### 7.2 外观设计是否单列模块——结论

**结论：不单列，暂不纳入本模块。**

证据：

1. **类型系统里没有设计**：`PatentType` 只有 `invention | utility_model`。外观设计不是"少一个 if"，而是缺整条申请文件形态（图片/照片为主、简要说明、视图名称体系）。
2. **已有一个局部能力**：`appearance_view` 图型能做六面视图排布（`appearance-view-sheet.ts:35` 的 `主视图/后视图/左视图/右视图/俯视图/仰视图`），但它只做"把调用方给的矢量片段按第一角投影排布并统一比例"，**不产生产品视图本身**。
3. **成文侧无对应模板**：`patent-document` 的 13 个模板里没有外观设计申请文件；`patent-filing` 的 draft 只区分两类。

因此：保留 `appearance` 域与 `appearance_view` 图型（它服务"发明/实用新型里的六面视图"），**外观设计整条产品线单独立项**。前置条件写进 §14。

---

## 8. 文档解析层：归属与边界（v2 新增）

用户把"文档解析器"列为 P0 模块。现实是：**格式解析已经不缺，缺的是专利结构化**。

### 8.1 现状能力盘点

| 能力 | 已有 | 位置 |
|---|---|---|
| DOCX → 文本 | ✓ | `document/docx-kit`（"DOCX to text projection over Node's standard library"） |
| PDF → 文本/页图 | ✓ | 会话工具 `pdf_read_page` / `pdf_scan`（pymupdf） |
| 图片 → 文字 | ✓ | `ocr_image`（本地）；`view_image`（本地视觉） |
| Office 渲染/转换 | ✓ | `document/tool-document`、`office-kit` |
| 说明书章节契约 | ✓（五部分顺序与标题唯一持有） | `patent-core` 的 `SPEC_PART_ORDER` / `SPEC_PART_HEADINGS` |
| 从图读语义 | ✓（提案级，无坐标） | `analyze_patent_figure`（`README.md:163`：carries no millimetre coordinates, is not a drawing to file） |
| **专利结构化（章节→特征/部件/关系）** | **✗** | — |

### 8.2 两级解析，分工写死

```
格式层（谁已有谁做）        结构化层（本仓缺口）
DOCX/PDF/MD/图片  ──────►  章节切分 ──► 特征/部件/关系 ──► EvidenceRef
document / 会话工具         patent 语义（B 层），以 SPEC_PART_* 为切分锚点
```

- **格式层不放进制图模块**。理由：它已被 `document` 包与会话工具覆盖，重复实现只会得到第二套 docx 解析（且质量更差）。
- **结构化层放 B 层**，但**不放进制图包**（`patent-tools/src/figure`）。理由：它服务于撰写、检索、答复全链路，不是制图专属；放进去会让绘图引擎依赖一个 NLP 层。

### 8.3 不重复建设的边界

| 不做 | 因为 |
|---|---|
| 新写 DOCX/PDF 解析器 | `docx-kit` 与 `pdf_read_page` 已覆盖；新写会得到第二套不兼容的段落编号 |
| 用 LLM 直接"读完整份说明书输出 JSON" | 无法定位到段落，`EvidenceRef.paragraph` 会变成编造；必须先有章节切分再逐段抽取 |
| 把图片当结构化来源 | C5：位图不推断几何；`analyze_patent_figure` 的产物明确"不是可出图的图"（`README.md:163`） |
| 在制图模块里缓存解析结果 | 解析结果属案卷，应落案卷目录（与 `.sati/*.json` 同级），否则同一案不同会话解析不一致 |

---

## 9. 说明书联动（v2 新增）

用户提案 §8 的"说明书联动"是差异化能力，且**与 v1 的标注回改共用一套机制**。

### 9.1 三类联动

| 操作 | 回查目标 | 现有判据（可直接用） |
|---|---|---|
| 改/移标号 | 说明书文字中的标记出现位置 | `spec-figure-marks.ts`（抽标记引用）、`validate_specification`（双向一致）、`numeral-store.specParagraphs` |
| 改部件名称 | 附图说明、具体实施方式的用词 | `figureDescriptions.ts`（附图说明文本）、术语一致检查 |
| 加/改图号 | 说明书的「图N」引用与附图说明条目 | `add_patent_figure_references`、`figures-index`、`numberedFigureDescriptions` |

### 9.2 共用 patch / digest 机制

```ts
/** 统一补丁通道：图面修正与说明书联动都走它。 */
type AnnotationPatch = {
  readonly version: 1
  /** 精确指定被修改的不可变 artifact，避免同 artifactDigest 的 chain 版本混用。 */
  readonly artifactRef: string
  readonly artifactDigest: string            // 图/文档任一变化即失效
  readonly ops: readonly PatchOp[]
  readonly unresolved: readonly { markId: string; reason: UnresolvedReason }[]
}

type PatchOp =
  | { op: 'move-annotation'; annotationId: AnnotationId; to: { viewId: ViewId; anchorId?: AnchorId; positionHintMm?: Point } }
  | { op: 'relabel'; componentId: ComponentId; name: string }
  | { op: 'remove-numeral'; groupId: AnnotationGroupId }
  | { op: 'set-view-name'; viewId: ViewId; name: string }

/** 联动查询的结果：只出建议，不改正文。 */
type SpecLinkFinding = {
  readonly kind: 'numeral-missing-in-spec' | 'numeral-missing-in-figure'
              | 'name-mismatch' | 'figure-ref-mismatch' | 'caption-purpose-mismatch'
  readonly locator: { figureNumber?: number; numeral?: string; paragraph?: string }
  readonly suggestion: string
  readonly severity: 'blocking' | 'advisory'
}
```

`move-annotation` 只能改变标号位置、目标视图或引线锚点；部件标注的 `componentId` 必须保持不变，关系、图与视图名标注的语义目标也不得改指他物。新增图、增删零件、改变部件归属或关系必须回到 B／C 层重新规划并取得语义审批，不走 `AnnotationPatch`。所有几何 patch 都经 Solver 重渲染，不直接改 SVG。

关键设计：**digest 绑定的对象从“图”扩展到“图＋说明书”**。patch 同时绑定 `artifactRef + artifactDigest`，名称或视图变化同时改变 `caseSemanticDigest`；重渲染产生新 artifactRef 和 deliveredSvgSha256，必须重新取得语义与交付审批，旧 patch、旧证据与旧 delivery receipt 均失效。系统能明确指出说明书尚未同步的段落，而不是静默通过。

### 9.3 边界：系统不改写说明书正文

**裁决：联动只产出 `SpecLinkFinding` 与 patch 建议，由人确认后执行。**

理由：说明书修改受《专利法》第三十三条（不得超出原说明书和权利要求书记载的范围）约束。自动改写正文，即使措辞"看起来等价"，也可能构成超范围修改；这是法律风险，不是工程质量问题。系统能做的是**把不一致定位到段落并按严重度排序**，不能替代理师下笔。

这条与用户提案一致（其 §3.4"不要把 AI 判断结果直接等同于法律合规结论"、"对于说明书没有明确记载的结构，系统应提出问题，而不是自动补齐"）。

---

## 10. 质量体系落位

### 10.1 Compliance 与 Consistency 分离（采纳）

用户提案 §5.2 的"Compliance Agent 与 Consistency Agent 分开"是对的，但要落成**判据分层**而不是两个 Agent：

| 维度 | 问的问题 | 判据性质 | 能否阻断 |
|---|---|---|---|
| Compliance（规范） | 这张图是否符合制图规范？ | 确定性（几何、字号、线宽、图号、着色） | 能 |
| Consistency-形式 | 标记/名称/图号在三处是否一致？ | 确定性（集合比对） | 能 |
| Consistency-语义 | 图是否忠实表达技术方案？ | 部分确定性（关系集合、覆盖）+ 部分只能人判 | 形式部分能，语义部分不能 |
| Technical expression | 是否清楚反映发明构思？ | 人的判断 | **不能**（`manual`） |

现状可复用：`compliance.ts` 的 5 个 check（`color-policy` / `caption-missing` / `char-height` / `stroke-width` / `abstract-figure-legibility`）、`check_patent_figure_consistency`、`check_claim_figure_coverage`。

### 10.2 权限模型（三档）

```ts
type Finding = {
  readonly check: string
  readonly severity: 'blocking' | 'advisory' | 'manual'
  readonly message: string
  readonly locator?: { figureNumber?: number; view?: string; numeral?: string; paragraph?: string }
}
```

- **blocking**：确定性判据命中即阻断（未支持部件、标记不一致、PCT 着色、图号缺失）。
- **advisory**：提示级，不改结论（留白偏小、引线接近剖面线、VLM 观感）。
- **manual**：机器不判，明确标注"需代理师确认"——**不得计入通过**。

与 v1 的四态对齐：`blocking` 命中 → `failed`；存在 `manual` → 整体 `not_assessed`；全通过 → `passed`；按图型/法域不适用 → `not_applicable`。

### 10.3 质量评分：从门禁改为排序信号（裁决）

用户提出"规范符合性 30% / 技术准确性 30% / 图形清晰度 15% / 跨图一致性 15% / 版面可读性 10%"，同时又说"关键规范错误应直接阻断交付，不能被其他项高分抵消"。

**这两句自相矛盾**：加权总分是补偿模型（一项低可被其他项高抵消），而阻断是不可补偿的。若把评分当门禁，就必然出现"未支持部件 0 分 × 30% = 扣 30 分，但其余 70 分仍过线"的场面。

**裁决**：

1. **评分不作为门禁**。门禁由 `blocking` 命中决定（二值）。
2. **评分降级为排序/优先级信号**，用于：①同一案多幅图之间的复核顺序；②批量案件的分诊（先审哪些）；③趋势监测（哪类图长期低分）。
3. **权重不写死**。权重没有规范出处（用户自己也写"内部模型，非法定标准"），因此配置化并**版本化进 artifact**——权重变了，历史分数不可比，必须能识别。
4. 若未来要用于门禁，前置条件是：评分维度全部有确定性判据（即 `manual` 项清零），否则评分里一定混入人的主观判断。

### 10.4 四态与确定性

四态（`passed` / `failed` / `not_assessed` / `not_applicable`）由 F 层产出，工具不得自行拼布尔值；下游（成文、评审）必须读 `status`。

确定性要求：渲染路径零时钟、零随机；`caseSourceDigest`、`caseSemanticDigest` 与 `figureSourceDigest` 分别规范化（键排序、数值格式、默认值展开、输入顺序）；引擎、后处理器、平台、可执行文件与**实际字体文件摘要**进入 `environmentDigest`。文字转路径后不依赖读端字体，但字体文件仍影响生成字节。

验收：同一 `environmentDigest` 下，同输入连续两次 SHA-256 相同；同 family 不同字体文件必须产生不同环境摘要；缺实际字体摘要时 `reproducibilityCheck` 为 `not_assessed`。跨平台、跨引擎或跨字体环境只承诺可重算，不承诺字节一致。

---

## 11. 人工介入三节点 → DSH 的真实机制

### 11.1 机制盘点（只写存在的）

| 机制 | 是什么 | 不是什么 |
|---|---|---|
| `user-approval` | 敏感工具动作前的**一次性**许可；`never` 策略下 fail-closed；请求与结果进会话审计日志（`README.md:9`） | **不是**业务签核，不承载"这张图我认可"的语义 |
| `tool-ask-user` / `user-questions` | 结构化提问（选项/自由文本），模型拿到答案后继续 | 不是审批流，无状态机 |
| `tool-present` | 把产物作为交付件呈现给用户（可选预览/打开） | 不产生"已确认"记录 |
| 工作台任务验收（专利工作台插件） | 用户对任务结果点"验收通过" | 不在核心仓，属插件能力，按部署而异 |
| `patent-workflow` 的 `approval-gate` | 工作流 manifest 里的一个阶段，映射为 `human-approval` 节点（`workflow-dag.ts:18-22`） | 只表达"此处需人"，具体交互由宿主决定 |
| 标注面板（`dsh-annotator`） | 在图面上画标注，产出 `.annot.json`（像素坐标 + anchor + 内容哈希） | 不是审批；且是外部插件，不是每个部署都有 |

### 11.2 三节点映射

| 用户节点 | v3.1 落点 | 通过条件 |
|---|---|---|
| 1 附图方案确认（图号／视图／表达内容） | `FigurePlan`＋结构化提问／工作流 `approval-gate`＋宿主签发 `figure-plan` receipt | receipt 绑定 `caseId + planDigest`；planDigest 排除自身与 approvalReceiptRef，规划变化即失效 |
| 2 语义与初版图纸确认 | PDIR 出图前取得 `figure-semantic` receipt；SVG 呈现与标注回改后取得 `figure-delivery` receipt | 前者绑定 `caseSemanticDigest`；后者同时绑定 `semanticDigest + artifactDigest + deliveredSvgSha256`，同一 artifactDigest 下换图也必须重新审批，二者不可互相替代 |
| 3 最终交付确认 | 确定性检查经注入能力重算；`build_patent_filing` 写盘后 read-back DOCX；`verify_patent_filing` 对最终路径复核 | 所有必需检查通过、receipt 有效、验收 ref → artifactRef 解析唯一，SVG／位图／PDF／DOCX 哈希一致，并输出内容寻址交付引用 |

执行边界：

1. `ApprovalReceipt` 由宿主审批服务签发并保存在可信存储，普通 JSON 中的 `approvalSource`、`generatedBy` 或 `approved` 字段都不是证据。`record_figure_review` 只负责触发宿主审批并记录 receipt ref。receiptRef 对不含自身的 canonical ApprovalReceipt 计算，保存在外部信封中，不作为被摘要字段。
2. `user-approval` 仍只解决“这个敏感动作能不能做”；`tool-present` 仍只负责呈现。二者不能被包装成产物审批。
3. 核心仓仍没有图面 approve 按钮，标注面板也属外部插件；v3 新增的是可验证 receipt 协议，v3.1 补全其摘要范围，不是假定某个 UI 已存在。没有面板时可看图并用文字描述修改。
4. 成文重检使用总方案 §4.5 的完整能力 seam。正式档缺少 `FigureVerification`、`AcceptanceArtifactReader` 或 `ApprovalReceiptVerifier` 任一提供方即 `setup_required`，不得复制检查器或退化为字段校验。
5. `user-confirmed` 依据使用 `evidence-confirmation` receipt，绑定 `caseId + evidenceDigest`；evidenceDigest 排除 EvidenceRef.confirmationReceiptRef。逐条 EvidenceAssessment 持久化到 `evidenceCheck.objects[]`，成文时重算来源完整性，不只检查聚合状态。

---

## 12. 关键流程

### 12.1 生成（含规划确认）

```mermaid
sequenceDiagram
  participant M as 模型/工具调用
  participant I as A Intake
  participant S as B 语义
  participant P as C 规划
  participant D as D PDIR
  participant R as E Renderer
  participant A as F Audit
  participant H as 宿主审批服务

  M->>I: 请求（说明书/结构输入/草图）
  I->>I: 格式归一、位图拒绝、来源指纹
  I->>S: 文本/结构
  S->>S: 章节切分 → 特征/部件/关系 + EvidenceRef
  S-->>M: 缺口提问（无依据的结构 → 问，不补）
  M->>P: 已确认的语义
  P->>P: DrawingTypeRegistry.resolve（确定性排序）
  P-->>M: FigurePlan 候选 + 排除原因
  M->>P: 用户确认规划（HITL 节点 1）
  P->>H: 请求 figure-plan receipt（caseId + planDigest）
  H-->>P: receiptRef
  P->>D: FigurePlan + DrawingStyle
  D->>D: compile → PDIR-S + caseSemanticDigest
  D->>H: 请求 figure-semantic receipt（出图前）
  H-->>D: receiptRef
  D->>D: Solver → PDIR-G（owner + 逐视图 anchors）
  D->>R: PDIR-G
  R->>R: 序列化（不改语义）
  R->>A: 产物
  A->>A: compliance + consistency（blocking/advisory/manual）
  A-->>M: DrawingArtifact + artifactRef（四态 + digest + evidence，待交付审批）
  M->>H: 初版图纸确认（呈现 deliveredSvgSha256 对应字节）
  H-->>A: figure-delivery receipt（semanticDigest + artifactDigest + deliveredSvgSha256）
  A-->>M: 验收记录（artifactRef + approvalReceiptRef），可进入成文门禁
```

### 12.2 标注与说明书联动

```mermaid
sequenceDiagram
  participant U as 用户（标注/提问）
  participant N as AnnotationBridge
  participant ST as ArtifactStore
  participant D as D PDIR
  participant L as SpecLink
  participant R as E Renderer

  U->>N: .annot.json（像素 + anchor + sha256）
  N->>ST: 取 DrawingArtifact
  ST-->>N: PDIR-S + digests
  N->>N: px → user unit → mm；锚点优先 data-dsh-entity
  alt 锚点不可解析
    N-->>U: unresolved（请指定部件）
  else 可解析
    N->>D: AnnotationPatch（绑定 artifactRef + artifactDigest + groupId）
    D->>D: 校验 patch 范围；经 Solver 重算，不改变部件或关系归属
    D->>R: 重渲染
    R-->>U: 新 artifactRef + 新 SVG 哈希（旧标注、旧证据与旧 delivery receipt 作废，重新审批）
    N->>L: 回查说明书/权项
    L-->>U: SpecLinkFinding（只建议，不改正文）
  end
```

### 12.3 多图交付

各图 artifact（含 PDIR-S＋digest）→ `assemble_patent_figures` 按图号排序、一页 1–2 幅、图号在各自正下方、不画页码 → 摘要附图 40×60 mm → 成文文档（页码由文书页脚承载）。拼版是**只读组合**，不得改写任何单图的 PDIR-G。

`build_patent_filing` 写盘后重新打开实际 DOCX，核对内嵌媒体与入文位图并追加 DOCX／媒体／PDF（如交付）哈希，先形成新 artifactRef，再形成指向它、带 `parentRecordDigest` 的新验收版本；`verify_patent_filing` 沿验收 ref → artifactRef 对最终路径再次复核并输出内容寻址交付引用。只在内存中检查待嵌入图片不算最终交付验收。

---

## 13. 扩展点

| 扩展 | 机制 | 不允许 |
|---|---|---|
| 新图型 | 新增 `DrawingTypePlugin` + 绑定已注册 `RendererAdapter` | 在工具入口加 if 分支 |
| 新渲染后端 | 实现 `RendererAdapter` + `determinism` 声明，进注册表 | 直接把第三方输出当交付物 |
| 新标注类型 | 扩展 `PatchOp`（封闭联合 + `assertNever`） | 让标注直接改写 SVG 文件 |
| 新法域 | 新增 `OfficeProfile` 数据（含条文出处） | 在 `compliance.ts` 里 `if (office === 'xx')` |
| 新体例 | 新增 `DrawingStyle` 数据 + 版本 | 改默认常量 |
| 新申请类型 | 扩 `ApplicationType` + `FigureRuleSet` 裁剪 | 在 `build_patent_filing` 里堆 if |
| 新导出格式 | 交付链末端加 exporter | 在渲染器里加格式分支 |

---

## 14. 路线（用户四阶段 × v1 M0–M4 → 统一为 M0–M5）

### 14.1 统一路线表

| 阶段 | 内容 | 覆盖用户阶段 | 依赖 | 可回滚点 |
|---|---|---|---|---|
| **M0 身份、标号事务与体例** | baseline corpus；五类 `GeometryOwner` 与 SVG 关联 id；跨进程原子标号分配；`DrawingStyle`；legacy artifact v1 与环境摘要；冻结 v2 schema 但不实例化 | 阶段一（体例部分） | T1a、v3.2 类型冻结 | 删除新增字段／文件；标号锁失败停止生成，不退回非原子写入 |
| **M1 PDIR 影子投影（双写）** | 逐图型无损 payload 与 `SourceContentRef`；`compile(input)` → PDIR-S；还原到现有 DOT/JSON；期望清单投影；实例化影子 artifact v2 | 阶段一（IR 部分） | M0、逐字段覆盖矩阵 | 删双写调用；不得用旧输入旁路伪造等价 |
| **M2 语义与规划** | 复用章节契约抽取部件／关系／EvidenceRef；来源完整性验证；逐对象 evidenceCheck；类型注册表；FigurePlan 与覆盖 `caseSemanticDigest` 的语义审批 | 阶段一（解析／规划／规则） | M1、语义审批通道 | 开关 `figurePlanning: 'legacy' \| 'ir'`；未审批 PDIR 不出图 |
| **M3 布局求解抽取** | 按图型分批把坐标决策搬进 Solver；LeaderSolver 唯一化；逐视图锚点与端子；删除 T2/T3 临时几何路径 | 阶段二（几何部分） | M1 | 开关 `figureLayoutSolver` |
| **M4 审计与证据** | 四态三档、验收版本链、真实工作流证据供给、成文能力重检、可信审批与最终 DOCX read-back；正式成文只接受 artifact v2，删除旧 JSON 通路 | 阶段二（一致性部分） | T1b/T2/T3、M2/M3 | 回退旧构建可恢复旧通路，但不得继承新构建的正式通过状态 |
| **M5 标注与说明书联动** | `AnnotationBridge`、三级坐标换算、受限 patch、`SpecLinkFinding`、经 Solver 重渲染并重新审批 | 阶段四（双向联动） | M0–M3；完成和正式交付另需 M4 | 删除 bridge 调用；新增图或增删零件回 B/C 层 |

止血轨道与架构主线并行：**T1a** 先修状态语义；**T1b** 只基于 LegacyDrawingArtifact v1 接验收制品、可信 receipt、三项注入能力和最终成文 read-back，不创建空 PDIR；**T2** 修端点与严格复核；**T3** 修净距与 legacy 关联子集。T1b 的 schema 落盘不等于证据链完成，T2/T3 未完成时 `annotationCheck` 保持 `not_assessed`，不得宣称正式附图已经可交付。详细依赖与验收以总方案 §6 为准。

### 14.2 各阶段验收与回滚

| 阶段 | 验收标准 | 回滚 |
|---|---|---|
| M0 | baseline corpus 剥离新增属性／包装后逐字节一致；五类 owner 合法且 annotation id 只从 owner 派生；两个真实进程并行分配不撞号；环境摘要包含实际字体文件；只写 legacy artifact v1 | 删字段／文件；锁失败停止生成 |
| M1 | corpus 全部输入经 PDIR 还原后与现状逐字节一致；逐字段覆盖矩阵无未映射项；无旧输入旁路 | 删双写 |
| M2 | quote 与来源可重读；真实原文挂到错误关系时语义审批不通过；未审批 PDIR 不出图；escape hatch 不参与新案规划 | 开关回退到“调用方直接给 figure_type” |
| M3 | 同一输入新旧模式等价（容差预先冻结）；多视图锚点独立；标号与引线按 groupId 关联；渲染器不作坐标决策 | 开关回退 |
| M4 | 未量测／跳过检查为 `not_assessed`；伪造 receipt、短摘要 ref、缺提供方均失败；最终 DOCX read-back 与最终核验通过 | 保留旧验收字段一版 |
| M5 | 标号 12 的引线移到同一部件另一可见锚点，目标部件不变且其余图元逐字节不变；跨视图不错用锚点；新 artifactRef 与 SVG 哈希触发重新审批；说明书未同步段落可定位；M4 未完成时不正式交付 | 删除 bridge |

### 14.3 用户四阶段 → 本路线

| 用户阶段 | 落地 | 说明 |
|---|---|---|
| 一 基础制图（P0/MVP） | M0 + M1 + M2（+ M4 的 form 部分） | 文档解析复用既有包，结构化在 M2；规划器在 M2 |
| 二 机械专利制图（P0） | M3 + 新增 `mechanical.*` 类型 | 三视图/剖视/局部放大已有基础（`views`/`details`/`sections`）；轴测/爆炸图缺 |
| 三 专业绘图扩展（P1） | 后续 | 前置：化学链路（§3.2-8）、软件界面图型、生物结构、CAD 导入 |
| 四 智能化制图（P2） | 后续 | 前置：M5 完成 + 稳定的 EvidenceRef 语料；"草图识别"受 C5 限制（草图只能作 `user-confirmed` 依据，不能作几何源） |

---

## 15. 硬约束不倒退（与提案的冲突点）

| v1 硬约束 | 提案中的冲突表述 | 以谁为准 | 说明 |
|---|---|---|---|
| 渲染白名单、确定性程序化 | "AI 可以辅助理解、布局和绘制" | **v1** | AI 可参与语义与规划，"绘制"必须是确定性管线 |
| 扩散模型/位图不进源 | "AI 图像生成模型只作草图生成、视觉参考" | **v1（更严）** | 连"草图"也不能作为几何来源；只能作 `user-confirmed` 的依据说明（人看后自己给结构） |
| evidence 溯源 | 提案有（§3.2），v1 无 | **提案**（升级为 C7） | 采纳并加硬门禁：无 evidence 不进图 |
| artifactDigest / 标注失效 | 提案有"版本管理"但无摘要绑定 | **v1** | 摘要绑定是"改图不换证据"的唯一防线 |
| `data-dsh-entity` | 提案无 | **v1** | 标注锚定的基础 |
| 体例版本化 | 提案有 Style 但无版本 | **v1** | 体例变更必须让旧证据失效 |
| 图面不画页码 | 提案 L6 提到"页面布局"、导出 PNG/PDF | **v1** | 页码属文档层（C4） |
| 不做加权总分门禁 | 提案 §6.3 给出 30/30/15/15/10 | **v1** | §10.3：评分只做排序信号 |

---

## 16. 不做清单

| 不做 | 理由 | 复议条件 |
|---|---|---|
| Go 重写核心 | 丢弃已验证的 1,278 用例；插件生态以 TS 分发 | 出现非 DSH 宿主且需要独立进程边界 |
| 独立制图子系统 | 无第二消费方（无包依赖） | 多用户 SaaS / 跨团队 / 独立扩缩容 |
| Python 绘图服务 | FreeCAD/Inkscape/Graphviz 已以子进程端口存在 | 需要 RDKit/OCCT 原生绑定且 TS 无等价 |
| LangGraph | `FlowGraph` + `approval-gate` + `retry.rewindTo` + worker 白名单已覆盖 | 需要跨进程持久化工作流 + 可视化编辑 |
| PostgreSQL | 会话 SQLite + 案卷文件即事实源 | 并发写超文件锁能力 / 跨机共享 |
| MinIO / 对象存储 | 产物在案卷目录，与沙箱策略一致 | 多地协作 / 大模型文件集中存储 |
| 三维参数化建模与约束求解 | 二维附图不需要；用户亦自述不必建完整三维 CAD | 装配图需自动生成爆炸视图 |
| RDKit 化学渲染 | 未安装，整条化学引擎未移植（`README.md:160-163`） | 化学案件成主力且 SMILES 来源可靠 |
| OpenCV 像素质检 | 已有确定性 SVG 量测；位图不得入源 | 需要对客户扫描件做质量评估（另一需求） |
| DXF 作为主产物 | 已有 `svg-to-dxf.ts`，但 DXF 是可编辑派生物 | 客户要求 CAD 可编辑交付 |
| 说明书正文自动改写 | 33 条超范围风险；只出定位建议 | 不设复议（法律边界） |
| 外观设计整条产品线 | `PatentType` 无 design；成文侧无模板 | 见 §14.3 阶段三前置；单独立项 |

---

## 17. 架构决策记录（ADR）

### ADR-001：PDIR 双层（语义 / 几何）

**状态**：已接受（2026-12-05）（v1 ADR-001 升级：采纳用户"PDIR"命名，保留双层）

**背景**：现在三条通路各自从工具 JSON 直接产出"带坐标的字符串"。要支持换体例、改标号、标注回改、跨图统一排布，必须有"图里有什么"的表示，且与"画在哪"分离。

**决策**：`PdirDocument / PdirFigure / DrawingView / Component / Relation / Annotation / Constraint` 构成 **PDIR-S（零坐标）**；逐图型无损 payload 保存全部语义输入。Solver 产出 **PDIR-G（全毫米＋五类 owner＋逐视图 anchors）**，渲染器只吃 PDIR-G。执行字段以总方案 §4.1–§4.2 为准。

**备选**：①直接出图（现状，无法回改）；②单层 PDIR（源与几何生命周期不同，改体例就要迁移历史数据）；③两层（本决策）。用户提的是②，我们判定②会在"换体例"时暴露：历史图无法重算，只能冻结。

**影响**：新增约 3 个纯函数模块；`dot-builder`/`vector-figure-build` 从"产字符串"退化为"产图元"；`Constraint` 只做检查不做求解（§3.2-11），避免引入 CAD 级求解器。

### ADR-002：渲染后端白名单

**状态**：已接受（2026-12-05）（v1 ADR-002，采纳用户 `RendererAdapter` 命名）

**背景**：参考方案列了 ELK+Draw.io、PlantUML/Typst、Schemdraw/build123d 多类后端。产物要进申请文件：毫米级控制、无灰度、无页码、图号可核验、转路径后不依赖字体。

**决策**：SVG 是唯一图面主产物；白名单只允许 `svg-emitter`／`graphviz`／`freecad-techdraw`，每条需 `determinism.sameInputSameOutput=true`＋`externalVersion`；Canvas 只做预览，服务端栅格化只做核验，扩散模型禁止。字节级确定性只在同一 `environmentDigest` 下承诺，环境摘要包含实际字体文件。

**备选**：Canvas 2D（不可复现、无 mm）；Typst/PlantUML（模板化、输出不可控）；ELK（若跑浏览器则破坏服务端确定性，跑 Node 与 Graphviz 能力重叠）——均否或暂缓。

**影响**：新增"后端准入"评审项；`graphviz-renderer.ts:133` 的版本探测必须落进 artifact（P-7）。

### ADR-003：标注坐标映射——身份是主键，坐标是辅助

**状态**：已接受（2026-12-05）（v1 ADR-003，不变）

**背景**：标注记 surface 像素（`annotation.ts:4-8`）；SVG 有自己的 viewBox/单位（`svg-viewport.ts:1-13`）；落版又按 `pageScale` 重排（`submission-page.ts:331`）。三套坐标今天无契约。

**决策**：图元写 `data-dsh-entity`，视图内图元写 `data-dsh-view`；标号与引线共享 `data-annotation-id="<groupId>"`，单个标注另写 `data-dsh-annotation="<owner.id>"`，后者只在 owner.kind 为 annotation 时存在且必须与 entity 相同，不在 Geometry 另存 annotationId。解析优先级 `entity/view/annotation → #id → bbox 反查 → unresolved`；坐标换算固定三级（px → user unit → mm）；patch 绑定 artifactRef 与 digest，图变了旧标注拒绝应用。

**备选**：纯坐标映射（一缩放就漂）；只让人重写输入（闭环不存在）。

**影响**：Graphviz 通路天然有 `<title>`=节点 id（`leader-line.ts:5-9`）；直绘图型**完全没有 id**（`vector-figure.ts:42-51`），是 M0 第一件事。

### ADR-004：形态——插件内演进 vs 独立包 vs 独立子系统

**状态**：已接受（2026-12-05）（v1 ADR-004 扩展：把"独立子系统"一并裁决）

**背景**：用户主张独立子系统（Go + Python + DB）。现实：16.6k 行引擎 + 8.8k 行工具 + 1,278 用例已在 `patent-tools`；**没有任何包依赖它**；编排、规则库、审批、存储都已有承载（§2.5）。

**决策**：**当前阶段留在插件内**，按四子目录（`intake` / `pdir` / `plan` / `assure`）+ `FigureEngine` 门面组织；不拆包、不做服务、不换语言。

**契约归属补充（2026-12-05）**：`DrawingArtifact` 内联 `PdirSemantic`，所以 PDIR-S/G 与共享纯类型（branded id、`Component`、`Relation`、`Annotation`、`DrawingView`、`GeometryOwner`、`Geometry`、`Shape`、`SourceContentRef`、`EvidenceRef`）放 `patent-core/src/figure/pdir.ts`，由 `patent-tools` 重导出并实现 `compile()`／`projectLegacy()`。`DrawingStyle`、渲染器实现与坐标解析留 `patent-tools`。这是包内分层，不触发独立契约包；触发条件仍是 `patent-core` 需要引用渲染器实现类型，或出现 Web UI、SDK、Python 运行时等新的 PDIR 消费方。

**备选与判据**：判据是"有无当前消费方"与"是否删得掉自有代码"。拆服务既不新增消费方，也不删任何代码，只增加部署与鉴权面。因此否决。

**触发条件**（写死，§3.3）：出现 DSH 外宿主 → 拆独立 TS 包；第二个 PDIR 消费方（Web UI、SDK、Python 运行时）或 `patent-core` 附图 schema 需要引用渲染器类型 → 拆独立契约包；多用户 SaaS → 才谈子系统+DB+对象存储；渲染规模 → 进程池；原生库需求 → 有限 Python 服务。

**影响**：短期零成本；代价是 `patent-tools` 承担两种发布节奏，用门面限制影响面。

### ADR-005：体例配置化并版本化

**状态**：已接受（2026-12-05；v1 ADR-005，采纳用户 `Style` 命名）

**背景**：现场体例来自基准图（S-1–S-12），代码里线宽 0.35/0.5 两套、字号来自 `Config.figureFontMm`、引线间距来自 `LEADER_GAP`、字宽比两套。

**决策**：`DrawingStyle` 显式数据，带 `id + version + basis + office`（基准图锚定：规范用 SVG 用户单位书写，必须换算 mm），进产物摘要。作用域为「所级基准 + 案级白名单覆盖」：内置法域基线随包发布，所级基准放工作区 `data/figure-styles/<office>.yml`，案级覆盖放案卷 `figure/style.yml`；三层按内置 → 所级 → 案级逐层深合并成 `ResolvedStyle`，案级只能改白名单字段，法域页边距与最小字高作为下限不可放宽。

**备选**：整份体例写进部署配置（现状延伸）——把"图面外观"与"部署环境"耦合，且无法按案覆盖。否。

**影响**：体例变更使旧证据失效（预期）；需一条升级指南与一次快照重录；解析链与 `overrides` 进入验收记录，案级偏离可复核。

### ADR-006：LLM / VLM 的权限

**状态**：已接受（2026-12-05）（v1 ADR-006；与用户"AI 定位"表述的冲突点在此裁定）

**决策**：①LLM 可做语义解析与规划候选，但规划与 PDIR 分别取得可信 `figure-plan`／`figure-semantic` receipt 后才绘制；②VLM 只做 advisory，不参与 `passed`，不驱动自动重绘；③生成式图像永不进本模块图源，草图只作可信 `user-confirmed` 依据。

**理由**：专利附图是法律文件的一部分，形式错误会导致补正；不可复现的判据不能写进交付证据。`analyze_patent_figure` 的产物自述"carries no millimetre coordinates, and is not a drawing to file"（`README.md:163`），这条边界必须保持。

**影响**：`analyze_patent_figure` 定位收紧为"读取与比对"；`compare_patent_figure_analysis` 结论仍需人确认。

### ADR-007：附图类型注册表，路由是纯函数

**状态**：已接受（2026-12-05）（v2 新增）

**背景**：v1 只有 `figure_type` 枚举且两套词汇（P-8）；用户提出三级分类与"类型分类器"，并有"不能一个图像模型包打天下"的判断。

**决策**：`DrawingTypeRegistry`（注册/能力声明/适用性判定/渲染器绑定）；`resolve()` 是纯函数排序，LLM 只解释不选择；`requires` 缺能力即 `not_applicable`；`rules` 把类型与规范判据绑定。

**备选**：LLM 直接分类（不可复现，同输入可能换管线）；保留单一枚举（无法表达"机械+电气+流程"同案并存）。

**影响**：需一张 `legacyType → DrawingTypeId` 映射表；`raw_dot`/`template` 标为逃生舱，不参与适用性判定。

### ADR-008：质量评分只做排序信号

**状态**：已接受（2026-12-05）（v2 新增）

**背景**：用户给 30/30/15/15/10 权重，同时要求关键错误不可被抵消。

**决策**：门禁由 `blocking` 二值决定；评分只用于复核顺序、批量分诊、趋势监测；权重配置化并进 artifact（版本化），不写死。

**理由**：加权总分是补偿模型，与"不可补偿的阻断"在数学上冲突；权重无规范出处（用户自述"内部模型"）。

**影响**：`ReviewReport` 里不出现"总分通过"字段；报告按 `severity` 排序，评分作为次级排序键。

---

## 18. 决策状态

ADR-001–008 均已于 2026-12-05 接受。原待决项按以下结论关闭，详细执行口径以总方案 §9.3 为准：

1. **主产物**：SVG 是图面主产物；DOCX／PDF 是派生交付物，必须进入最终哈希链。
2. **patch 边界**：只允许移动标号／引线、改部件名称、删除标号和改视图名；新增图、增删零件或改变语义目标回 B／C 层。
3. **VLM**：保留在读取、比对和评审环节作 advisory，不参与 `passed`，不驱动自动重绘。
4. **确定性**：同一 `environmentDigest` 承诺字节一致；跨环境只承诺可重算。
5. **标号并发**：M0 提供跨进程原子分配与真实双进程验收；锁失败停止生成。
6. **向视图体系**：本基线保留 `DrawingView.kind/name` 与第一角投影，不扩展完整字母／罗马数字自动命名体系；输入不足时报告缺能力，不编造名称。
7. **形态**：不做独立子系统、Go／Python 重写或新数据库；只有 §3.3 的触发条件成立才复议。
8. **持久化**：案卷文件、`.sati/*.json` 与内容寻址制品是事实源，会话只是执行通道。
9. **体例作用域**：所级基准＋案级白名单覆盖；所级由质控或制图负责人维护。
10. **基线外事项**：附图知识库、独立制图工作台和外观设计整条产品线均不在本实施基线，分别于 M5 后按总方案条件另行立项，不作为隐含待决事项。

**待拍板：无。**

---

## 附录 A：证据索引

| 结论 | 证据 |
|---|---|
| 工具参数面已是 DSL（11 图型、49 参数） | `packages/patent/patent-tools/src/tool/generate-patent-figure.ts:544-623`，`:547` |
| 矢量图型直绘、只接受 svg | 同文件 `:464-493` |
| DOT 图型经渲染器 | 同文件 `:495-532` |
| 引线仅对 SVG 且非矢量图型 | 同文件 `:220-221`，`:266-269` |
| `VectorFigureSpec` 无组件 id | `src/figure/vector-figure.ts:42-51` |
| 直绘片段契约（mm、黑色描边） | 同文件 `:1-15`；`:57`（0.35 mm） |
| 剖视线宽 0.5 mm、字号 3.5 mm | `src/figure/section-diagram.ts:222`、`:245` |
| 引线 `LEADER_GAP=10`、包围盒兜底 | `src/figure/leader-line.ts:151`、`:355-392`、`:1087` |
| Graphviz 节点 `<title>`=节点 id | 同文件 `:5-9` |
| 字宽/字高比常量（两套） | `src/figure/glyph-box.ts:17-21`；`src/figure/leader-line.ts:199-204` |
| 三坐标系换算 | `src/figure/svg-viewport.ts:1-13` |
| 法域画像与条文出处 | `src/figure/office-profile.ts:9-27` |
| 合规 check id | `src/figure/compliance.ts:19-25` |
| 复核必须在落版后、转路径前 | `src/figure/render-check-gate.ts:7-9` |
| 复核降级只记警告 | 同文件 `:49-56` |
| 落版入口与图号文本 | `src/figure/submission-page.ts:331`、`:472` |
| 索引只存分析结果 + 时间戳 | `src/figure/index-store.ts:20`；`src/tool/figure-output.ts:88-109` |
| 标号表跨进程不安全 | `src/figure/numeral-store.ts:11-13` |
| 标号表已有段落/权项字段 | 同文件 `:34-38` |
| 位图拒绝 | `src/figure/raster-input.ts:5-7` |
| WASM 同步不可中断与规模上限 | `src/figure/render-selector.ts:7-14`、`:45-50` |
| 附图配置项清单 | `src/config.ts:75-174`、`:223` |
| 分析侧图型词汇（12 值） | `src/tool/analyze-patent-figure.ts:42-54` |
| 生成侧图型词汇（11 值） | `src/tool/generate-patent-figure.ts:547` |
| 图型推断入口 | `src/tool/figure-input.ts:448` |
| 外观六面视图名 | `src/figure/appearance-view-sheet.ts:35` |
| 七层流水线的官方表述 | `docs/subsystems/patent-figures.md:9-20` |
| 页码归属文档层 | 同文件 `:29-31` |
| 化学引擎未移植、RDKit 未安装、分析产物非图 | `packages/patent/patent-tools/README.md:59`、`:160-163` |
| 实用新型照片门禁 / 发明提示 | `packages/patent/patent-filing/src/filing/engine.ts:499-512` |
| `PatentType` 仅两类 | `packages/patent/patent-core/src/claim-draft/index.ts:16` |
| 工作流图节点类型含 `human-approval` | `packages/patent/patent-workflow/src/flow-graph.ts:8-14` |
| manifest→DAG 桥接、审批门映射、有界回退 | `packages/patent/patent-workflow/src/workflow-dag.ts:1-14`、`:18-22` |
| 制图员 worker 与工具白名单 | `packages/patent/patent-workflow/src/worker-contract.ts:532-543` |
| 规则包可版本化、按域分层 | `packages/patent/patent-rule/assets/rules/base/pack.yaml:3-4`；`assets/rules/domains/{chemical,legal,mechanical,medical,software}` |
| 审批是工具级一次性许可、fail-closed | `packages/interaction/user-approval/README.md:12` |
| DOCX→文本投影能力 | `packages/document/docx-kit/package.json`（description） |
| 说明书章节契约与图号唯一持有 | `packages/patent/patent-document/src/document/draftConverter/specDraft.ts:1-9`；`packages/patent/patent-core/src/draft/figureDescriptions.ts:1-7` |
| **无包依赖 `patent-tools`** | `node -e` 扫描 `packages/patent/*/package.json` → `NONE`（§2.1） |
| 会话持久化为 SQLite kv facet | `packages/storage/storage-sqlite/package.json` |
| 标注坐标为 surface 像素 | `~/.dsh/profiles/desktop-runtime/node_modules/dsh-annotator/src/shared/annotation.ts:4-8` |
| 标注锚点含 `title` / `selector` / `bbox` | 同文件 `:35-44`；内容哈希 `:97-105` |
| 标注内联 SVG 才能拿到元素 | `.../dsh-annotator/src/client/figure-dom.ts:1-6` |
| 体例规范 S-1–S-12 与工作流 | `/Users/xujian/工作/01_专利申请/司书彬2件/01_一种废气吸附浓缩装置/02_撰写/附图/附图制图规范.md:11-44` |
| 程序化碰撞检测必须先于目视 | 同文件 `:33-44`、`:47-54` |
| 现场体例实值（5/2.4/2、30/34、黑体） | 同文件 `:16-19` |

## 附录 B：与既有计划、文档、知识库的关系

| 对象 | 关系 |
|---|---|
| `2026-11-30-patent-figure-optimization.md`（W/P 系列，PR-1..6 已合并） | 已合并的护栏是"不要重复实现"的基础（§2.4）；本文不重启其已裁决事项 |
| `2026-12-05-patent-figure-annotation-optimization.md`（A1–A6、A4A-1/2） | 本文为其提供承载结构：A1 → §10.2；A4A-1 → 总方案 §4.2 的逐视图 `anchors`＋五类 `owner`；A4A-2 → 总方案 §4.3 的 `DrawingStyle.leader.labelGapMm`。执行阶段与冲突裁决见[总方案](../.agents/plans/2026-12-05-patent-figure-program-plan.md) §6.4 与 §4 |
| `docs/subsystems/patent-figures.md` | 现状七层的权威描述；本文 §4 是对它的重新分层，落地后该页需同步 |
| `.design/input/user-architecture-proposal.md` | 本轮的输入提案；裁决见 §3，采纳与不采纳的分布见附录 C |
| 工作台知识库（体例先行 / 生成式文生图禁用 / FreeCAD-addons 无价值） | 分别固化为 ADR-005、C5+ADR-002、§3.2-7 |

## 附录 C：v2 变更记录

### C.1 被修正的 v1 结论

| v1 | v2 | 原因 |
|---|---|---|
| 4 层 IR（`FigureSemanticModel` 单层） | **PDIR 双层**（PDIR-S / PDIR-G）+ 用户命名 | 用户 `PDIR` 一词覆盖语义与几何，但两者生命周期不同；单层在"换体例"时无法重算历史图 |
| 无 evidence 层 | **`EvidenceRef` 硬门禁（C7）** | 用户 §3.2 指出"AI 不得擅自补充技术特征"；v1 只有原则没有判据 |
| 无类型体系 | **`DrawingTypeRegistry` 三级分类** | 用户最有价值的补强；同时修掉 P-8（两套词汇） |
| 无附图规划 | **`FigurePlan`（候选 + 排除 + 确认）** | 用户 L3 的核心；但改为确定性候选 + 人工确认，不做自主 Agent |
| 质量=四态 | **四态 + `blocking/advisory/manual` 三档权限** | 用户 Compliance/Consistency 分离是对的；但评分权重必须降为排序信号（ADR-008） |
| M0–M4（5 阶段） | **M0–M5（6 阶段）**，原 M2/M3/M4 → 新 M3/M4/M5 | 用户在 M1 与 M2 之间插入了"语义 + 规划"的真实缺口；不设该阶段，PDIR 就是空壳 |
| 未讨论形态 | **§3 冲突裁决表 + ADR-004 扩展** | 用户提案的形态主张（Go/独立服务/DB）必须逐项裁决，否则文档变成两份拼接 |

### C.2 被保留的 v1 结论

- 三条通路诊断、P-1…P-7 痛点、§2.4 既有护栏清单。
- 确定性渲染白名单、扩散模型不进源、artifactDigest、`data-dsh-entity`、体例版本化、图面不画页码。
- ADR-003（标注坐标）原样保留。
- M0 的两件事（体例先用现有数值、产物写身份）、M1 的"逐字节等价"门禁。
- 不拆包的结论升级为"不拆包 + 不做独立子系统"，判据未变（无消费方）。

### C.3 新增内容

§3 冲突裁决（11 项 + 五条触发条件）、§4.2 分层与代码落点表、§4.3 L2/L3 缺口表、§5.1 命名裁决表、§5.2 类型草案、§5.3 evidence、§5.4 坐标分家、§5.5 RendererAdapter、§6 类型体系与注册表、§7 申请类型路由与外观设计结论、§8 文档解析归属、§9 说明书联动、§10.3 评分裁决、§11 人工介入真实机制、§14 统一路线、§15 冲突点、§16 不做清单、ADR-007/008、§18.2 五个新问题。

### C.4 采纳 / 不采纳分布（对用户提案）

- **采纳（改造后）**：PDIR、三级类型体系 + 类型插件接口、规范规则库独立可版本化、标记管理器、三级校验（硬/专业/人工）、Compliance 与 Consistency 分离、三个 HITL 节点、evidence 溯源、SVG 为主格式、DXF 作为导出、FreeCAD 处理三维、说明书联动、四阶段顺序（语义→规划→IR→绘制→一致性）。
- **不采纳**：Go 核心、独立子系统形态、Python 绘图服务、LangGraph、PostgreSQL、MinIO、RDKit（暂缓）、OpenCV、加权总分门禁、三维参数化求解。
- **暂缓**：外观设计整条产品线、化学/生物类型、软件界面图型、CAD 导入、附图知识库。

### C.5 v3 独立评审修订

- PDIR-S 增加逐图型无损 payload、`SourceContentRef`、逐字段覆盖矩阵和案件／单图摘要；PDIR-G 增加五类 owner 与逐视图锚点。
- `raw_dot`／`template` 改为注册表中的 `escapeHatch` 兼容投影，不参与新案规划。
- 证据拆为 `sourceIntegrity` 与 `semanticSupport`，人工确认改为宿主签发的 plan／semantic／delivery receipt。
- 成文重检改为完整能力 seam，正式档缺提供方即 `setup_required`；新增完整 64 位摘要 ref、验收版本链、DOCX read-back 和最终交付复核。
- M0 增加跨进程标号事务；M5 删除 `add-figure` 等越权 patch；确定性承诺限定于同一 `environmentDigest`。
- ADR-001–008 全部接受，知识库、独立工作台和外观设计明确移出本实施基线。

### C.6 v3.1 独立复审修订

- delivery receipt 增加 deliveredSvgSha256，防止同一 artifactDigest 下换图复用审批；FigurePlan.planDigest 排除自身，receiptRef 移入外部信封。
- DrawingArtifact 不再反向包含验收记录；验收记录以完整 artifactRef 指向 legacy v1 或 PDIR v2，legacy inputContent 与 v2 geometryContent／supportingEvidence 提供可重读输入；build 追加 chain 时同时产生新 artifactRef 和新验收版本。
- DrawingView 与 Annotation 增加逐条 evidence，EvidenceAssessment 逐对象进入 evidenceCheck；evidence-confirmation receipt 绑定 caseId 与排除 confirmationReceiptRef 的 evidenceDigest。
- Geometry 删除重复的 annotationId，SVG 标注身份只从 owner 派生。
- T1b/M0 改用 LegacyDrawingArtifact v1，M1 才实例化 PDIR artifact v2；M5 完成和正式交付增加 M4 前置。

---

> 说明：本文只做设计与取证，未修改任何现有代码。行号对应 2026-12-05 工作区状态；实施前应以当时 HEAD 复核一次。
