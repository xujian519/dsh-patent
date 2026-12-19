# Agent Note: FreeCAD PDIR projection, specialist checks, coverage matrix, and version review

Status: implemented

[English](2026-12-19-patent-freecad-projection-and-version-review.md) | 中文

## Problem

正式附图构建仍拒绝 `mechanical.structure` 与 `mechanical.assembly`，确定性复核缺少面向软件、电路和曲线图型的专项检查，权项特征缺少说明书支持与图面证据的合并视图，附图修订也缺少只读方式区分排版变化与技术变化、核验宣称的原始披露。外观设计（E3）按计划不在本批范围。

## Decision

通过注入的投影端口把现有 FreeCAD 结构渲染器接入正式 PDIR 求解器。`solveFreeCadProjection` 把投影视图 SVG 与其 manifest 映射为 PDIR-G 版本 2：每条路径带模型归属，每个视图保留锚点及其 `visible`、`occluded` 或 `not_assessed` 可见性，分解图的零件归属、局部放大视图的来源视图/窗口/比例、中心线与隐藏线线型一并进入几何。模型文件摘要写入 `PdirDocument.sources` 与 `figureSourceDigest`，渲染失败映射为 `FigureSolverError`。部署开关 `mechanicalStructureEnabled` 与 `mechanicalAssemblyEnabled` 默认 `false`，与 `generate_structure_figure` 的直接门禁独立；工具的 `capabilities` 与 `prepare` 分开报告 FreeCAD 与 Graphviz 就绪。

D3 确定性专项检查作为复核面的公开 API 加入，不修改求解器也不调用模型。`checkDiagramSpecialty` 与 `DIAGRAM_SPECIALTY_PROFILES` 覆盖 `software.flow`、`software.state`、`system.block`、`software.sequence`、`electrical.circuit` 与 `mechanical.plot`，提供逐图型检查与明确限制。发现把提示性工程疑点与确定性矛盾分开；调用方确认的例外记录后不阻断，能力档案避免以一种图型受支持推定另一种受支持。

D4 `buildFeatureCoverageMatrix` 使用五类行状态（`no_figure_needed`、`shown`、`text_only`、`pending_verification`、`contradiction`）与证据行，把权项特征关联到说明书段落、图号/视图、部件/关系与证据。缺少 `FigurePlan`、说明书、客户来图原始区域或确认时给出明确 `degraded` 原因与 `complete: false`；`figureNeeded: false` 的特征不被强行配图。该能力经工作台 Remote 方法 `readCoverageMatrix` 暴露，并由可选能力配置控制。

E2 `reviewFigureVersion` 只对照两个不可变快照。差异区分仅排版坐标或呈现变化、标号变化、零件与关系增删改以及几何变化；只有技术变化设置 `technicalChanged`。宣称来自原始披露的引文必须在原始材料中逐字定位；旧回执绑定的语义或制品摘要与当前版本不一致时报告失效。该能力通过只读的 `compareFigureVersions` 暴露，liveshare 把两个新增工作台方法都归类为 owner-only。

## Alternatives considered

**让 `generate_structure_figure` 充当正式机械求解器。** 否决理由：预览输出没有 PDIR-G 归属、类型化几何与模型来源摘要；正式构建需要求解器专用端口与显式部署开关。

**把专项检查并入共享求解器或对每条提示性发现阻断。** 否决理由：这些检查是领域复核提示与已确认例外；求解器必须保持纯布局职责，工程疑点不能变成虚假技术矛盾。

**要求每个特征都必须对应一张图。** 否决理由：有些权项特征只需要文字支持；在缺少规划/说明书/客户确认时强行配图或声称完整覆盖等于伪造证据。

**把任何几何或排版变化都视为技术变化，或直接信任宣称的原始文字。** 否决理由：纯重排必须可与技术修改区分；宣称的原始材料没有原始披露逐字定位就不能接受。

**在本批同时实现外观设计支持。** 延后：E3 需要独立申请类型、绘图规则与验收口径；`appearance.view` 仍是仅排版的预览，系统不宣称支持外观设计申请。

## Consequences

- `mechanical.structure` 与 `mechanical.assembly` 的正式构建经 `mechanicalStructureEnabled` 与 `mechanicalAssemblyEnabled` 使用 FreeCAD，二者默认 `false`；缺少 FreeCAD 或开关未开启时显式失败，模型文件变化时模型摘要会使旧审批失效。
- `./figure/checks` 导出 D3 专项检查、D4 覆盖矩阵与 E2 版本复核；工作台新增 `readCoverageMatrix` 与 `compareFigureVersions`，以及 `coverageMatrix`、`mechanicalStructure`、`mechanicalAssembly` 能力配置。
- D3/D4/E2 行为均为确定性且只读；缺失证据、缺少规划/说明书、未确认客户区域与失效回执都保持显式状态，不报告为通过。
- 外观设计（E3）与原生 XML 输出（C4）继续保持未支持/延期。
