---
kind: upgrade-guide
description: "装配体结构线稿现在解析为 mechanical.assembly 图型与载荷，而不再使用 mechanical.structure。"
---

# 装配体结构线稿改用 mechanical.assembly

[English](guide.md) | 中文

## 变更

`generate_structure_figure` 传入 `model_paths`（多零件装配体或分解图）时，体例解析改用 `mechanical.assembly`，不再使用 `mechanical.structure`，且工具拒绝少于两个文件的 `model_paths`。单模型 `model_path` 或目录批量仍为 `mechanical.structure`。

PDIR 编译现在识别 `mechanical.assembly`，使用 `assembly` 载荷：要求至少两个 `model_paths`、每个件号都给出 `callouts[].model`，并拒绝同时使用 `exploded` 与 `details`；`mechanical.structure` 的语义不变。`mechanical.assembly` 尚无 PDIR 求解器，`build_pdir_figure_artifact` 仍拒绝其正式构建，与 `mechanical.structure` 一致。

影响范围：依赖 `types.mechanical.structure` 覆盖来调整装配图体例的所级体例，以及以 `typeId: "mechanical.structure"` 编译装配体结构线稿输入的调用方。

## 迁移

1. 把装配图体例覆盖从所级体例文件的 `types.mechanical.structure` 移到 `types.mechanical.assembly`。
2. 单零件结构线稿继续用 `model_path`，装配图用至少两个零件的 `model_paths`，并为每个件号给出 `model` 下标。
3. 直接把装配体结构线稿输入编译进 PDIR 时传 `typeId: "mechanical.assembly"`。

确认：带 `model_paths` 的 `generate_structure_figure` 调用读取 `mechanical.assembly` 体例层；该输入的 PDIR 编译产出 `typeId: "mechanical.assembly"` 与 `assembly` 载荷；单模型调用仍产出 `mechanical.structure`。
