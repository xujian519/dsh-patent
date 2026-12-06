---
kind: upgrade-guide
description: "附图包现在可以构造 PDIR-S 与 v2 附图制品；v2 仍是影子记录，交付不得使用。"
---

# PDIR v2 制品停留在影子阶段

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-tools/figure` 现在导出 `compilePdir`、`projectPdirInput`、`projectExpectation` 与 `buildDrawingArtifactV2`。编译器把受控附图输入提升为案件级 PDIR-S；投影重建旧工具输入；期望清单列出组件、关系、图注与评估问题；v2 构造器记录 PDIR、图型／体例／环境引用与三份案件和单图摘要。同一输入编译出的摘要相同；索引时间戳与输出路径不进入摘要。

PDIR 缺少 `semanticConfirmation` 时，v2 制品仍是影子记录；`isShadowDrawingArtifact` 返回 true，字段存在本身不等于审批。`buildApprovedDrawingArtifactV2` 按 `caseSemanticDigest` 校验 `figure-semantic` receipt 后才写入该确认；两个构造器都拒绝过期或格式错误的确认，`assertSemanticApproved` 是渲染前的检查。`generate_patent_figure` 与 `generate_structure_figure` 仍只写预览文件；正式 v2 通路是 `build_pdir_figure_artifact`（见[正式交付指南](../patent-figure-formal-delivery/guide.zh.md)）。`verify_patent_figure` 接受 v2 并写出版本 1 的验收记录；正式 `build_patent_filing` 要求 v2 并带 `geometryContent` 或 `supportingEvidence`。只用于复核的记录仍是影子制品；草稿与迁移继续使用 v1。

`enforceFigureEvidence` 曾按输入通路执行证据规则。`Config.figurePlanning` 缺省为 `legacy`：缺证据、来源完整性失败与语义未批都记 `advisory`，对象照常渲染；设为 `ir` 后同样的缺口升为 `blocking`，受影响对象被排除，缺少语义确认或逐对象证据报告时不出图。该开关与辅助模块已由[正式交付指南](../patent-figure-formal-delivery/guide.zh.md)删除；PDIR 通路现在是唯一正式通路。`findSemanticApprovalProblem` 返回本地确认问题而不抛错。图型注册表版本为 2，并同时承载申请类型规则（`drawingRuleSet`）；`typeRef` 摘要随版本变化，v2 记录应重新构造，不与版本 1 的摘要比较。

受影响：构造或持久化附图制品的库调用方，以及复制案件 `artifacts/` 目录的工具。

## 迁移

1. 把 v2 记录挡在交付之外。不要存入 `<caseDir>/artifacts/`，不要作为 `artifact_ref` 传入，也不要写进 `figure-acceptance.json`。
2. v2 只用于复核：把完整 PDIR 快照与解析后的 `styleRef`、`engine`、`configDigest`、`ruleVersion` 交给 `buildDrawingArtifactV2`，再读取 `artifactRef` 与 `artifactDigest` 做比较。已有可信审批时改用 `buildApprovedDrawingArtifactV2`，它校验 receipt 后写入语义确认，产物不再是影子制品。
3. 把 `isShadowDrawingArtifact === true` 读作「未审批」。PDIR 带 `semanticConfirmation` 时，仍要有覆盖 `caseSemanticDigest` 的 `figure-semantic` receipt，交付门禁才可能接受。
4. 正式交付改用 `build_pdir_figure_artifact`，草稿与迁移继续使用 v1。只用于复核的 v2 记录不得写进 `figure-acceptance.json`。
5. 确认：`verify_patent_figure` 能为 v2 制品写出版本 1 的验收记录；正式门禁要求 `geometryContent` 或 `supportingEvidence`；同一输入编译两次得到相同的 `artifactDigest`。
6. `figurePlanning` 开关已不存在；PDIR 通路是唯一正式通路。确认：缺少语义确认或逐对象证据报告的 PDIR 会被拒绝，而不是照常渲染。
