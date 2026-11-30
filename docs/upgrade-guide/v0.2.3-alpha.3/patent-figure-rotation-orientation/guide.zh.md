---
kind: upgrade-guide
description: "附图旋转在中国法域下按朝向给出提示；generate_structure_figure 新增 rotate_deg；verify_patent_figure 按申请类型与目标法域分级照片与横放发现。"
---

# 附图旋转按朝向给出提示

[English](guide.md) | 中文

## 变更

`rotate_deg` 仍是顺时针语义，并绕可绘图区中心旋转。`generate_structure_figure` 新增同一字段，横长的结构视图不必再在工具外先旋转。

中国法域下，顺时针 `90` 使图顶朝右，而横放的附图要求图顶朝左（即 `270`）；`180` 使图形倒置。两者都新增可操作提示，并仍按调用方给的角度落版——工具不会静默改角度。PCT 与 USPTO 不给旋转提示。`rotate_deg` 的描述改为横放时推荐 `270`，此前推荐 `90`。

`verify_patent_figure` 的 `delivery_review` 新增 `target_office` 与 `patent_type` 两个入参，发现条目带可选的 `advisory` 标志：提示级发现只报告、不阻断交付。`patent_type: "utility_model"` 时位图/照片（`<image>`）发现为阻断级，因为实用新型附图必须表示形状、构造；发明（缺省）仍为提示级。横向发现引用中国指南的朝向要求，在 `cnipa`（缺省）下阻断，在 `pct`、`uspto` 下降为提示。

影响范围：中国法域下传 `rotate_deg: 90` 的调用方（新增提示，产物不变）、原先在外部旋转的 `generate_structure_figure` 调用方，以及需要读取 `advisory` 的 `verify_patent_figure` 结果消费方。

## 迁移

1. 中国申请里横放的附图改传 `rotate_deg: 270`，不再用 `90`。
2. 实用新型或非中国法域复核时，把 `target_office` 与 `patent_type` 传给 `verify_patent_figure`，让发现级别与申请一致。
3. 把带 `advisory: true` 的发现当作报告项，其余发现当作阻断项。

确认：中国法域下 `rotate_deg: 90` 返回含 `图顶朝右` 的提示，落版文件仍含 `rotate(90)`；同一张图传 `target_office: "pct"` 不给旋转提示；实用新型的照片发现没有 `advisory` 标志，发明的有 `advisory: true`。
