# Agent Note: 基于 Open CAD Studio 渲染的轻量附图草稿预览路线

Status: proposed

[English](2027-01-01-figure-draft-preview-ocs-rendering.md) | 中文

## 问题

专利附图的正式 PDIR 路线（附图规划 receipt、语义 receipt、PDIR 构建、验收、版本审阅、交付）在日常起草中很慢：每试一版图都要走一遍审批与证据链。经办人要求一条更轻的循环——先出草稿与预览，用户对话式修改，再定稿或继续修改——同时 PDIR 路线原样保留，用于正式交付。

最需要手工绘制的是二维工程图：客户 DWG/DXF 底图、机械剖视／结构／装配、电气电路与曲线图。Open CAD Studio 2026.53（本机已安装，GPL-3.0）提供 MCP stdio 服务（`--mcp --headless`，22 个工具）与 `--serve` 自动化协议；仓库已在 `render_cad_base_drawing` 中把它作为外部进程调用。2027-01-01 探针经 MCP 依次执行 `ocs_new`、`ocs_run`（`LINE`、`CIRCLE`、`TEXT`）、`ocs_query`（3 个实体）与 `ocs_save`（DXF AC1032），再经 `--serve` 把这幅 DXF `plot` 成 A4 SVG 页（单色、文字转曲）：该 SVG 不含 `<text>` 与 `<image>`，可进入现有渲染复核与落版。

经办人于 2027-01-01 确认的决策：

- Open CAD Studio 写出的 DWG/DXF 是中间态；最终交付仍是附图页（白底黑线，SVG/PDF/DOCX 嵌入）。
- 首期图型：客户 DWG/DXF 底图改画、机械类（`mechanical.section`、`mechanical.structure`、`mechanical.assembly`）、电气电路与曲线图（`electrical.circuit`、`mechanical.plot`）。
- 修改入口以对话为主：模型改结构化输入后重新渲染；可视化编辑后续再做。
- 3D 只为出线稿服务；投影路线仍用 FreeCAD，SolidCraft 若接入也导出 STEP 走同一投影路线。

## 提案

在不变的 PDIR 路线旁新增一条草稿路线。草稿没有规划 receipt、没有语义 receipt、没有 PDIR 文档：一份草稿就是结构化附图输入加一个修订号，经渲染器注册表渲染成草稿 SVG 与预览 PNG，并在预览旁报告快速检查结果。用户对话式修改；每次渲染生成下一个修订号，过期修订号被拒绝。定稿冻结一个修订号并产出附图页，已定稿的附图页可直接进入正式交付；之后的修改会把草稿重开为新修订号，冻结的修订号保持不变，交付需要完整证据链时仍可把冻结草稿交给正式 PDIR 构建。

草稿状态与工具：

- `FigureDraft` 记录案卷 id、图号、图型 id、结构化输入、修订号、状态（`draft` 或 `finalized`）、草稿 SVG 摘要、预览路径、检查发现，以及每个冻结修订号附图页的摘要。它存放在案卷相对目录下的独立位置，从不写 PDIR 文档、验收记录或 receipt。
- `draft_patent_figure` 创建草稿，或按变更后的输入渲染下一个修订号；返回预览、发现与修订号。对已定稿草稿请求修改会将其重开为新修订号，冻结的修订号及其附图页保持不变。
- `finalize_patent_figure` 冻结一个修订号，经现有落版布局产出附图页，拒绝过期修订号，并把附图页标记为可供正式交付直接消费；已定稿草稿始终可与 PDIR 验收的附图区分。

Open CAD Studio 绘制端口：

- 该端口是与 Inkscape、FreeCAD 端口同型的宿主外部工具端口；模型只见专利工具，不直接见 `ocs_*`。
- 结构化附图输入下降为 Open CAD Studio 命令序列；端口先保存 DXF（中间态），再经现有 `--serve` 默认配置把它 plot 成 SVG（A4、`monochrome.ctb`、5% 窗口外扩、文字转曲），并执行与 `render_cad_base_drawing` 相同的暂存文件校验与原子改名。
- 绘制角色承载在带固定前缀的 DXF 图层名上（墨线、引线、标号、中心线、剖面线、标注），使 plot 出的 SVG 保留渲染复核要量的角色。plot 是否保留这些图层名，由端口的黄金样本在接线前确认。

P0（只读探针，不算 PR、不合并到主干）已于 2027-01-01 在 `/tmp` 副本上对真实案卷 `2026-LXDS-UM-002` 图 1 执行。正式 PDIR 路线的计算量很小：prepare 约 10 ms、build 约 180 ms、verify 在 SVG 模式约 40 ms、案件模式含验收写盘约 120 ms、assemble 落版约 37 ms——每图约 0.35–0.5 秒；直绘（`generate_patent_figure`）约 31 ms。正式单图路线至少 5–6 个工具往返与 2 次审批；真实案卷的时间耗在返工上（33 项「同号异名」阻断 build，改动后 semantic digest 变化使已签 receipt 失效，会话审批策略也曾暂停路线）。主要耗时是往返、审批与返工，而非计算，因此草稿层以工具往返计量：一次草稿迭代是一个工具往返、无审批，耗时作为次级回归线。

按落地顺序排列的 PR 计划：

- **P1——草稿模型与存储。** 草稿状态（含从已定稿重开）、修订号守卫、案卷目录下的持久化。触及 `packages/patent/patent-tools/src/figure/draft*.ts` 与案卷存储辅助模块。不依赖任何 PR，从主干分支。
- **P2——草稿渲染工具。** 基于现有渲染器的 `draft_patent_figure`：注册表查找、渲染、`checkFigureRendering` 与 `compliance` 发现、经现有预览端口出预览 PNG、修订号守卫。触及工具注册与接线文件。依赖 P1。
- **P3——Open CAD Studio 绘制端口。** 协议驱动、命令下降、图层角色约定、类型化失败、钉住 2026.53 版本、对真实二进制的黄金样本测试。本 PR 记录协议选型：复用仓库的 `packages/mcp/mcp-client` 走 MCP stdio，还是用 `--serve`/`--batch` 脚本；并固定 `DSH-` 图层前缀（例如 `DSH-INK`、`DSH-LEADER`），且绝不改写客户底图原有图层。只含自有模块，在 P4 接线。不依赖 P1、P2，从主干分支。
- **P4——草稿工具接入首批图型。** 把 P3 接入草稿渲染器注册表，覆盖 `mechanical.section`、`electrical.circuit`、`mechanical.plot` 与客户底图改画来源（由端口打开 DWG/DXF，在底图上绘制编辑后的输入）。依赖 P2 与 P3。
- **P5——定稿、重开与交接。** `finalize_patent_figure`：冻结修订号、经落版布局产出附图页、把附图页标记为可供正式交付直接消费、之后的修改重开为新修订号、拒绝过期修订号，并提供可选的正式 PDIR 构建交接。依赖 P4。

依赖图：P1 → P2 → P4 → P5；P3 从主干分支并在 P4 汇入。P1/P2 与 P3 触及不相交的文件，开工后可以并行。

每个新增或变更面向模型工具的 PR，都在文件清单中带上仓库门禁项：`@deepseek-ai/dsh-patent-case-policy` 的 managed admission 声明、recorded tool schema、tool-catalog 文档、README 双语配对及其检查。SolidCraft 仍为延后项：不在 P1–P5 内；若接入，它导出 STEP 走现有 FreeCAD 投影路线，作为单独的变更。

### 验证

- **P1** 单元：修订号守卫、状态迁移、从已定稿重开、定稿拒绝。实跑：不适用，纯存储变更。性能：不适用，无渲染路径。
- **P2** 单元：夹具输入的渲染与发现；过期修订号拒绝。实跑：一份真实案卷说明书经 `draft_patent_figure` 产出带发现的草稿预览 PNG。性能：一次草稿迭代是一个工具往返、无审批，对照实测正式路线的至少 5–6 个往返与 2 次审批；次级回归线为草稿从创建到预览的工具耗时超过 150 ms 即失败（实测 PDIR 计算基线 0.35–0.5 秒的三分之一；参考直绘约 31 ms 加渲染复核约 40 ms，预览导出另测）。
- **P3** 单元：命令下降、图层角色映射、错误分类、黄金 DXF 与 SVG 夹具。实跑：真实 Open CAD Studio 2026.53 绘制黄金输入、保存 DXF、plot 出 SVG，SVG 墨迹留在页内、四边留白为正、不含 `<text>`，且保留每个 `DSH-` 角色图层。性能：开发机上单次绘制-保存-出图超过 30 秒即失败。
- **P4** 单元：逐图型命令下降与检查发现。实跑：每个图型各一张真实附图完成绘制、保存 DXF、plot 出 A4 SVG 页，并通过 `checkFigureRendering` 与 `compliance` 且无 error 级发现；角色上的 `not_assessed` 计为失败，直到 P3 黄金样本证明该角色图层能在 plot 后保留。性能：沿用 P2 的逐图型草稿耗时预算。
- **P5** 单元：冻结、重开、过期拒绝、冻结附图页摘要。实跑：对话修改一次再定稿产出冻结的附图页；定稿后请求修改重开为新修订号且冻结附图页保持不变；过期修订号被拒绝；已定稿附图页进入正式交付；可选 PDIR 交接能到达构建工具。性能：定稿耗时不超过 P2 草稿耗时的两倍。

## 备选方案

- **把 Open CAD Studio 的 MCP 工具直接暴露给模型。** 上手最快，探索可用，但绘制会绕开结构化输入、修订号、角色标记与检查管线；每次运行不可复现，且模型在直接驱动原始 CAD 命令。草稿路线不采用；仍可作为可选的探索工具。
- **裁减或替换 PDIR 路线。** 经办人否决：PDIR 保留为正式交付与证据路线。
- **不设草稿层，直接把 Open CAD Studio 作为 PDIR 内的渲染器。** 仍然保留草稿路线想避开的重量级审批循环；否决。
- **导出 DXF 在 CAD 里改，而不是对话修改。** 经办人选择对话优先；直接改 CAD 暂缓。

## 验收标准

- `draft_patent_figure` 对一份附图输入在单个工具往返内返回预览 PNG、草稿 SVG 与检查发现，不带任何审批 receipt 或 PDIR 文档，且在耗时预算内。
- 对话式修改产出新的修订号；渲染过期修订号被拒绝。
- 首期四个图型经 Open CAD Studio 渲染出已保存的 DXF 与 A4 SVG 页，页上带角色图层并通过渲染复核与合规检查且无 error 级发现。
- `finalize_patent_figure` 冻结修订号、产出附图页并标记为可供正式交付直接消费；之后的修改把草稿重开为新修订号且冻结附图页保持不变；冻结草稿始终可与 PDIR 验收的附图区分。
- 渲染复核在 Open CAD Studio 页面上量测到每个角色；`not_assessed` 的角色计为失败，直到 P3 黄金样本确认该角色图层在 plot 后保留。
- 现有 PDIR 工具与测试不变。

## 风险

- **Open CAD Studio 的 GPL-3.0。** 仓库依赖外部进程边界；不得链接、捆绑或在应用内分发该二进制。任何桌面打包前重新核查。
- **plot 丢失角色数据。** 若 SVG plot 不保留图层名，渲染复核会失去它在生成 SVG 上量测的角色；P3 黄金样本必须确认映射，兜底方案在 plot 前于 DXF 上量测角色。
- **外部绘制产物的检查盲区。** 已有局限说明写明：无 `data-dsh-role` 的客户 SVG 在交叉与净距上保持未量测；在图层角色约定落地并验证前，Open CAD Studio 产物受同一局限约束。
- **无头行为。** 没有编辑器运行时 `ocs_sessions` 会拉起桌面编辑器；端口总是传 `--headless` 并设置 `OCS_MCP_HEADLESS`，钉住 2026.53，版本不匹配时以安装指引失败。
- **渲染器之间的体例漂移。** 草稿产物必须从单一的 `style-defaults.ts` 取线宽、字号与端子规则，使 Open CAD Studio 绘出的图与所级体例一致。
- **草稿被误当交付附图。** 已定稿附图页进入正式交付但不带 PDIR receipt；状态与冻结修订号摘要使已定稿草稿仍可与 PDIR 验收的附图区分，需要完整证据时仍走正式构建。
