---
kind: upgrade-guide
description: "结构线稿现在默认为可见圆柱绘制自动中心线，新增圆柱 manifest 与摘要输出，并把中心线冲突报告为阻断级渲染发现。"
---

# 结构线稿新增自动中心线

[English](guide.md) | 中文

## 变更

`generate_structure_figure` 的 `auto_centerlines` 缺省取 `Config.structureFigureAutoCenterlines`，该配置默认值现为 `true`。每个普通投影视图都会为可见圆柱特征（通孔、盲孔、轴）绘制细点划线中心线：先试初始候选，冲突时改用缩短候选，仍有冲突则跳过该组并告警，冲突对象包括文字、引线、其他图线与画布边界。iso、分解图与局部放大视图不画，手工 `centerlines` 保持不变。新渲染的 manifest 增加逐视图 `cylinders` 记录；仅当 manifest 带 `cylinders` 时工具结果才给出 `cylinderSummary`，因此旧录制 manifest 省略该字段，规范输出保持不变。

`verify_patent_figure` 新增两条阻断级发现：中心线穿过引线或端子报 `centerline-crosses-leader`，中心线与其他描边线段共线重叠超过 0.2 毫米报 `centerline-overlap`。严格生成（`figureFailOnRenderFindings`）因此可能因冲突的手工中心线失败。

正式 `mechanical.structure` 与 `mechanical.assembly` 构建接受图输入中的 `auto_centerlines`，并序列化为 PDIR-S 载荷 `autoCenterlines`。`build_pdir_figure_artifact` 为新编译输入写入部署默认值；已持久化且缺少 `autoCenterlines` 的载荷保持关闭，不渲染自动中心线。被接受的自动线段写成 PDIR-G `centerline` 图元。

受影响：比较结构 manifest 或结果的调用方、启用严格渲染发现检查的部署，以及 PDIR 载荷的生产方与读取方。

## 迁移

1. 若要保持原有结构图不变，逐次传 `auto_centerlines: false`，或设置 `Config.structureFigureAutoCenterlines: false`。
2. 为新增的 `cylinders` 字段与 `cylinderSummary` 更新 manifest 与结果期望；缺少摘要视为旧版 manifest。
3. 严格渲染下，按新增发现移动或移除冲突的手工中心线；自动中心线自身会缩短或跳过。
4. PDIR 生产方选择取值时应显式写入 `auto_centerlines` 或 `autoCenterlines`；读取方应接受该可选字段，并让缺失的旧载荷保持关闭。
5. 用圆柱模型确认：默认输出含中心线与 `cylinderSummary`，`auto_centerlines: false` 不画自动线但保留几何并仍报告圆柱数据，`verify_patent_figure` 对冲突中心线报出新错误码。
