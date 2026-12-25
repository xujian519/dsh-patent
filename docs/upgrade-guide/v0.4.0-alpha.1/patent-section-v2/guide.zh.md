---
kind: upgrade-guide
description: "`mechanical.section` 的 typeRef 升至版本 2，支持可选的 `solid` 涂黑与 even-odd 孔洞保护；旧 v1 剖视制品仍可读取。"
---

# 剖视图 typeRef 版本 2 与涂黑

[English](guide.md) | 中文

## 变更

`mechanical.section` 的图型插件版本与新生成制品的 `typeRef.version` 从 `1` 升至 `2`。当前 schema 的 `SectionHatch` 在既有 hatch 对象与 `'none'` 之外接受显式 `'solid'` 变体；手工 `generate_patent_figure` 剖视与 `sections.source` CAD 切剖都接受它，来源路径不生成剖面线线段。涂黑零件用带 `fill-rule="evenodd"` 的黑色填充路径渲染，`holes` 保持空心；`Geometry` 增加可选的 `fillRule: 'evenodd'` 字段。既有 hatch 对象与 `'none'` 的 SVG 字节保持不变。

历史 `mechanical.section` v1 制品继续可读：`assertDrawingArtifactV2` 按 artifact 声明的版本解析 typeRef 与载荷 schema，因此旧 v1 fixture 仍通过校验，而篡改载荷、摘要、typeRef 版本，或在 v1 下携带仅 v2 允许的涂黑变体都会被拒绝。`figurePayloadSchemaForVersion` 向其他校验方公开保留的 schema。新生成的 `mechanical.section` 制品即使 hatch 未变也携带 typeRef 版本 2。

结构投影/构建 API 增加可选的 `structureEdgePolicy`，`build_pdir_figure_artifact` 则以 `structure_edge_policy.drop_edge_kinds` 接受同一策略；它按模型边类别标注 `outline`、`curve` 或 `seam`，并只允许删除非技术类别 `seam`。未提供该选项时 SVG 与几何输出逐字节保持旧行为。启用后每个受影响视图将原投影与处理后 SVG 作为内容寻址的 `SourceContentRef` 存入 `supportingEvidence`，构建结果在 `projectionSvgs` 中返回引用和删除统计。

随包专利预设现在启用 `cadSourcesEnabled`，向模型提供 `import_cad_source`、`register_cad_component`、`save_cad_binding_table` 与 `resolve_cad_mapping`，使文档中的 CAD 来源流程可实际调用。未设置该开关的部署保持原工具面。导入、登记与绑定表工具无需桥接即可使用；在挂载 `patentCadSources` 提供方前，映射解析报告 `setup_required`。既有手工 `model_path` 构建不受影响。

## 迁移

1. 把断言 `mechanical.section` `typeRef.version === 1` 或固定 typeRef 摘要的代码更新为对新构建接受 `2`。校验历史制品时使用 `figureTypeRefForVersion` / `figurePayloadSchemaForVersion`，不要只用当前 schema 替代历史校验。
2. 仅在法域与体例允许时采用涂黑：传 `hatch: 'solid'`；不启用时保留 hatch 对象或 `'none'`，得到旧外观。
3. 如需在编程 API 中做线稿轮廓清理，传 `structureEdgePolicy: { dropEdgeKinds: ['seam'] }`；在 `build_pdir_figure_artifact` 中传 `structure_edge_policy: { drop_edge_kinds: ['seam'] }`。不传时保持旧投影不变。
4. 如需保持原专利工具面，把 `cadSourcesEnabled` 设为 `false`；否则先挂载 CAD 提供方桥接再调用 `resolve_cad_mapping`。
5. 运行 `pnpm run typecheck` 以及 `figure-artifact-v2`、`figure-section-solid`、`figure-pdir-electrical-mechanical`、`figure-freecad-pdir` 与真实 FreeCAD 投影测试；确认 v1 剖视 fixture 仍通过校验，涂黑 hatch 输出 `fill-rule="evenodd"` 且孔中心不在填充区域内。
