# Agent Note: 基于 Open CAD Studio 渲染的轻量附图草稿预览路线

Status: implemented

[English](2027-01-01-figure-draft-preview-ocs-rendering.md) | 中文

## 问题

专利附图的正式 PDIR 路线（附图规划 receipt、语义 receipt、PDIR 构建、验收、版本审阅、交付）在日常起草中很慢：每试一版图都要走一遍审批与证据链。经办人要求一条更轻的循环——先出草稿与预览，用户对话式修改，再定稿或继续修改——同时 PDIR 路线原样保留，用于正式交付。

最需要手工绘制的是二维工程图：客户 DWG/DXF 底图、机械剖视／结构／装配、电气电路与曲线图。Open CAD Studio 2026.53 提供 MCP stdio 服务与 `--serve` JSONL 自动化协议；仓库已在 `render_cad_base_drawing` 中把它作为外部进程调用。2027-01-01 探针测得正式单图路线的计算量约 0.35–0.5 秒，但至少有 5–6 个工具往返与 2 次审批，主要耗时在审批与返工。

经办人于 2027-01-01 确认的决策：

- Open CAD Studio 写出的 DWG/DXF 是中间态；最终交付仍是附图页（白底黑线，SVG/PDF/DOCX 嵌入）。
- 首期图型：客户 DWG/DXF 底图改画、`mechanical.section`、`electrical.circuit` 与 `mechanical.plot`；`mechanical.structure` 与 `mechanical.assembly` 仍走 FreeCAD 投影路线。
- 修改入口以对话为主：模型改结构化输入后重新渲染；可视化编辑后续再做。
- 3D 只为出线稿服务；投影路线仍用 FreeCAD，SolidCraft 若接入也导出 STEP 走同一投影路线。

## 决策

仓库在不变的 PDIR 路线旁交付一条草稿路线。草稿没有规划 receipt、没有语义 receipt、没有 PDIR 文档。

**状态与存储。** `figure/draft.ts` 的 `FigureDraft` 记录案卷 id、图号、规范图型 id、结构化输入、修订号、状态（`draft` 或 `finalized`）、草稿 SVG 摘要、预览路径、检查发现、冻结修订号摘要，以及可选的渲染上下文（全案图数、是否入图号、落版指标、渲染复核判据）。它存放在 `<caseDir>/figure-drafts/fig-<N>.json`；发布在文件锁内比较磁盘上的修订号并原子写入规范 JSON。每次渲染生成下一个修订号并拒绝过期基线；定稿冻结当前附图页摘要，之后的渲染把草稿重开为下一个修订号，冻结记录保持不变。

**工具。** `draft_patent_figure` 通过直绘 SVG 渲染器渲染矢量图型，通过 Open CAD Studio 渲染器渲染 `mechanical.section` / `electrical.circuit` / `mechanical.plot`（按输入形状分派），把矢量产物落版为附图页，把 `checkFigureRendering` 与 `drawingComplianceChecks` 的结果映射为草稿发现，经 Inkscape 端口导出预览 PNG，并以修订号守卫写入草稿。它接受可选的 `figure_count`，使多图案可正确编号与落图号。`finalize_patent_figure` 按冻结页与保存的上下文重算渲染复核、交付复核与形式合规，把冻结页写入 `figure-drafts/frozen/`，把 legacy v1 `drawing_artifact` 与 `evidenceGrade: 'draft'` 的版本 2 验收记录写入内容寻址存储，并把草稿状态置为 finalized。智能体定稿仅在阻断级发现为 0 时直接进行；存在阻断级发现时必须经宿主 `approval` 放行（`allowed-once`，输出 `approved_with_errors: true`）。取消映射为 `permission_cancelled`，审批服务不可用映射为 `setup_required`；过期修订号、已定稿草稿、被改动的附图页与格式非法的父验收引用均以结构化工具错误拒绝。`record_figure_review(scope=figure-delivery)` 签发交付 receipt 并返回新的验收引用，`build_patent_filing` 直接消费，不要求升级 PDIR；`parent_acceptance_ref` 把本图合并进案件级验收文件。受管案件作用域本期未启用定稿工具。

**draft 证据等级。** `FigureEvidenceGrade` 增加 `draft`。核验要求 legacy v1 制品的可重读输入携带冻结页 SVG 与 `draftFacts`（图号、图型 id、申请类型、标号、组件、合规输入），并核对 `draftFacts` 与制品及验收记录一致；随后按保存的渲染判据重算 `renderCheck`，并重算 `deliveryReview` 与 `compliance`，要求记录与重算逐项一致。`renderCheck` 保留诚实的四态报告：仅因 `not-measured` 未评估的报告仍为 `not_assessed`，由 draft 策略显式接受，阻断级发现仍判失败。合规重算使用保存的落版指标（含字高）与全案图数／图号事实；存在字高下限而缺少字高量测时显式记 `not_assessed`，不再静默通过。成文预检把 `draftFacts` 投影为图面分析与标号表。

**Open CAD Studio 绘制端口。** `figure/ocs-drawing-port.ts` 把结构化绘制图元（`line`、`polyline`、`circle`、`arc`、`text`、`hatch`）下降为 `DSH-` 角色图层（`DSH-INK`、`DSH-LEADER`、`DSH-NUMERAL`、`DSH-CENTERLINE`、`DSH-HATCH`、`DSH-ANNOTATION`、`DSH-CAPTION`）上的 `entities_create` 请求。`figure/cad-base-drawing-adapter-runtime.ts` 经 stdin/stdout 驱动 `--serve`，保存中间 DXF，以 `monochrome.ctb`、文字转曲与 `layer_attributes`（`data-layer` 分组）出竖版 A4 SVG，钉住版本 `2026.53`，并且只在底图出图校验与全部使用的角色图层都通过时接受页面。客户底图就地打开绘制，不改写原文件字节与原有图层；DWG 打开失败时回退到临时 DXF 导出。该端口是宿主外部工具边界，模型不直接看到 `ocs_*` 工具。

交付复核的整幅图框判据只统计带描边的闭合轮廓，Open CAD Studio 的白色页面背景与裁剪矩形不会被误判为图框。

## 考虑过的替代方案

- **把 Open CAD Studio 的 MCP 工具直接暴露给模型。** 上手最快，探索可用，但会绕开结构化输入、修订号守卫、角色标记与检查管线，每次运行不可复现；草稿路线不采用。
- **裁减或替换 PDIR 路线。** 经办人否决：PDIR 保留为正式交付与证据路线。
- **不设草稿层，直接把 Open CAD Studio 作为 PDIR 内的渲染器。** 仍保留草稿路线想避开的审批循环；否决。
- **导出 DXF 在 CAD 里改，而不是对话修改。** 经办人选择对话优先；直接改 CAD 暂缓。
- **草稿绘制复用 MCP stdio 客户端而不是 `--serve`。** `--serve` 在同一会话内提供行式 JSONL 请求、按实体带图层的 `entities_create`、DXF 保存与 SVG 出图，无需 MCP 客户端；因此选 `--serve` 并钉住 2026.53。
- **关闭 `text_as_outlines`。** 文字转曲是 Open CAD Studio 默认输出并让草稿附图页不依赖字体；渲染复核如实报告未量测的轮廓比较，draft 证据策略接受 `not-measured` 而不把它当作阻断缺陷。

## 后果

- 一次草稿迭代是一个工具往返，无需审批或 PDIR 文档；定稿额外做一次检查重算，仅在存在阻断级发现时需要代理人审批。
- 冻结附图页在后续修订中保持不变，已定稿草稿凭 `draft` 证据等级仍可与 PDIR 验收的附图区分。
- draft 证据等级放行不携带 PDIR 的 legacy v1 制品；需要完整五项检查 PDIR 证据的正式交付仍交给 `build_pdir_figure_artifact`。
- 共享的 `--serve` 会话启动辅助与草稿工具辅助让底图适配器与草稿端口共用同一协议实现；`cad-base-drawing-adapter-runtime.ts` 超过 800 行并在 `docs/TECH_DEBT.md` 登记接受。
- Open CAD Studio 转曲附图页的轮廓数超过两两比较上限时产生 `not-measured` 渲染报告；四态报告仍为 `not_assessed`，仅由 draft 证据策略接受。
- GPL-3.0 的 Open CAD Studio 始终作为外部进程：不链接、不捆绑、不进入桌面打包；缺少或版本不符时端口以安装指引失败。
- 草稿状态与冻结页是案卷目录文件；受管案件作用域在接入受管制品存储前保持拒绝定稿工具。
- 测试覆盖包括假 Open CAD Studio 端口测试、缺少二进制时跳过的真实 Open CAD Studio 端到端测试，以及冻结／重开／过期／篡改／审批／取消／渲染判据／图数／not-measured／字高的单元测试与录制工具 schema 的快照更新。
