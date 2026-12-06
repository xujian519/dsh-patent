---
kind: upgrade-guide
description: "附图标注新增受限补丁合同、可逆坐标换算、经 Solver 再求解与强制重新审批。"
---

# 附图标注桥

[English](guide.md) | 中文

## 变更

`./figure` 入口新增标注桥。`createCoordinateSpace` 把标注器 surface 像素换算为 SVG 用户单位，再换算为毫米；`zoom`、`panPx` 与 90 度整数倍旋转都可逆。`bridgeAnnotationHints` 把像素提示转换为绑定唯一 `artifactRef` 与 `artifactDigest` 的 `AnnotationPatch`；补丁始终携带 `unresolved` 数组。

补丁只有四类操作：`move-annotation`、`relabel`、`remove-numeral` 与 `set-view-name`。移动不改变目标部件与视图，并拒绝来自其他视图、其他部件或被遮挡的锚点。新增附图、增删零件与改变归属不进入补丁，仍回到规划与语义审批。`assertAnnotationPatch` 拒绝过期引用、重复操作、未知目标，以及窄模式下的移动或删除。

`solveAnnotationPatch` 原样保留全部非标注图元，只平移或删除补丁涉及的标注组。`renderAnnotatedFigure` 序列化新的 PDIR-G，不改写旧 SVG；旧语义确认被清除。窄模式只接受 `relabel` 与 `set-view-name`，不承诺几何稳定，并返回 `deliveryReceiptEligible: false`。

`buildPatchedDrawingArtifact` 产生带新 checked 与 delivered SVG 哈希的新制品。`buildApprovedPatchedArtifact` 要求新的 `figure-semantic` receipt。旧 `figure-delivery` receipt 因 artifactDigest、caseSemanticDigest 与 SVG 哈希同时变化而失效。

`findSpecLinkFindings` 报告缺标号、多标号、名称不一致与图号引用缺失，并给出 `章节#段落` 定位。它只返回发现，不改写说明书正文。

## 迁移

1. 现有工具不受影响：没有生成工具写标注补丁，旧标注工具通路仍可用。
2. 应用补丁时，读取 v2 artifact 与 `geometryContent`，解析摘要等于 `styleRef.digest` 的体例，然后依次调用 `bridgeAnnotationHints`、`assertAnnotationPatch`、`renderAnnotatedFigure` 与 `buildPatchedDrawingArtifact`。
3. 在构造新制品前，把新 PDIR-G 与 SVG 写入内容寻址证据；`geometryContent.sha256` 与 `deliveredSvgSha256` 必须与字节一致。
4. 重新取得两项审批。旧 `figure-semantic` 确认已清除；旧 `figure-delivery` receipt 绑定旧摘要，校验失败。
5. 演示只用窄模式。它只接受文字与视图名修改，不产生正式交付凭证。
6. 把说明书发现当作建议。由人确认或修改说明书，系统不代写正文。

确认方式：移动标号后文字与目标部件不变，其余 PDIR-G 图元逐字节一致，新 artifact 引用不同，旧制品上的 receipt 报 `digest-mismatch`。
