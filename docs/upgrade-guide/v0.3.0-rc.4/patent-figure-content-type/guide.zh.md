---
kind: upgrade-guide
description: "附图规则把位图容器与照片分开，按图型与证据判断实用新型结构表达，并在草案、PDIR、验收与预检之间贯通和交叉核对申请类型。"
---

# 图形内容、容器与申请类型

[English](guide.md) | 中文

## 变更

附图内容评估统一移到图型注册表的 `assessFigureContent`。实用新型中，效果/性能图型与流程、状态、时序图型即使图名改写也确定失败；结构图型（`mechanical.section`、`mechanical.assembly`、`mechanical.structure`、`electrical.circuit` 与原理示意图）只有在具备可定位的组件、视图或关系证据及线稿/CAD 来源证据时通过。缺证记 `not_assessed`，图名匹配只作线索。`validate_specification` 的 `utility_model_figure_content` 不再仅凭图名报出；缺结构证据时新增阻断的 `figure-structure-expression` 未评估项。`checkUtilityModelFigureContent` 签名保持兼容，新增可选 `figureAnalysis` 参数且只返回确定性违规。

位图容器不再直接当作照片。交付复核中，无内容证据的 `<image>` 报未评估的 `figure-raster-container`；只有 `figure_content`（或选项 `figureContent`）声明 `source=photo` 才报 `figure-photo`，实用新型照片需要 `photoExceptionConfirmed`。发现与 `verify_patent_figure` 输出为未评估条目增加 `not_assessed: true`。`build_patent_filing` 中，`.png/.jpg/.jpeg` 或 SVG 内嵌 `<image>` 属于位图容器：实用新型缺 `source=line-art` 时以 `filing_raster_container_unverified` 拒绝；`source=photo` 以 `filing_utility_model_photo` 拒绝，除非 `photoExceptionConfirmed` 为真；发明只报容器或照片提示。

规划项、PDIR 图、验收记录与预检输入写入 `FigureContentIdentity`（内容、来源、用途）；草案与 `FilingContent` 接受与 `figureFiles` 等长的可选 `figureContents`。草案、内容模型、PDIR artifact 与验收记录的申请类型相互交叉核对：冲突分别以 `filing_application_type_conflict` 或预检规则 `application_type_conflict` 拒绝，`verify_patent_figure` 拒绝与 artifact 不一致的 `patent_type`。验收记录新增可选 `applicationType` 与 `content` 字段；`utility_model` artifact 的 v2 验收记录若既无 `applicationType` 也无 `reviewCriteria.delivery.patentType`，按 `not_assessed` 要求补写申请类型；预检提供方输入新增 `figureContents`。

受影响：消费 `verify_patent_figure` 交付复核发现、`validate_specification` 规则号/未评估项 id、`build_patent_filing` 错误码及验收/预检读取方的代码。

## 迁移

1. 对已确认线稿（`source=line-art`）或照片（`source=photo`，需要时带 `photoExceptionConfirmed` 与依据）的图，给 `verify_patent_figure` 传 `figure_content`；否则把 `figure-raster-container` 按未评估处理，不再等待 `figure-photo`。
2. 更新 `<image>` 与位图文件的测试期望：容器产出 `figure-raster-container` 或 `filing_raster_container_unverified`，只有已声明照片才产出 `figure-photo` / `filing_utility_model_photo`。
3. 对已确认线稿或经确认照片例外的位图源补 `draft.figureContents`；校验实用新型时提供结构化 `figure_analysis`（`figureType`、组件类型、连接关系），使结构表达能通过。
4. 实用新型结构缺口按阻断的 `figure-structure-expression` 未评估项处理；`utility_model_figure_content` 只承载确定性的效果/流程失败。
5. 正式预检前统一草案、PDIR artifact 与验收记录的申请类型；处理 `application_type_conflict` 与 `filing_application_type_conflict`，不默认按发明推断。
