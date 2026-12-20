# 附图输入到 PDIR 的逐图型覆盖矩阵

本矩阵是 M1 的开工前置：每个现行输入字段必须映射到 PDIR-S、PDIR-G、`SourceContentRef`、还原字段或 escape hatch。M1 的图型 payload 与 `projectLegacy()` 以此为准；矩阵不通过时 M1 停止。

## 判定规则

- 目标列不得为空或 `unmapped`。未映射字段使矩阵不通过，禁止用「保存整份旧输入后原样返回」代替 PDIR 往返。
- 默认值列：`input` 表示必填或由调用方给定；`expand` 表示缺省值必须在 PDIR 中展开为有效值；`preserve` 表示缺省语义由还原选项保留；`none` 表示无默认。
- 顺序列：`preserve` 表示数组顺序是还原的一部分；`set` 表示对象或集合无语义顺序；`sorted` 只用于摘要与索引的稳定视图，不改变还原顺序。
- `restored:` 前缀表示该字段不进入 PDIR，由调用参数、部署配置或旧输入的无损副本还原。
- `escape-hatch:` 只允许旧通路投影，M2 的新案 `resolve()` 不返回。
- 字段目标、默认值处理或顺序策略任一为空，矩阵不通过。

## 公共字段

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `figure_type` | `PDIR-S figure.typeId` | `input` | `n/a` | 注册表别名解析为规范 id；未知 id 失败 |
| `case_id` | `PDIR-S document.caseId` | `input` | `n/a` | 来自案卷持久元数据；与案卷目录不一致时失败 |
| `figure_number` | `PDIR-S figure.number` | `expand` | `n/a` | 缺省 1；决定标号系列起点 |
| `invention_name` | `restored:figure-description` | `preserve` | `n/a` | 只用于附图说明模板句，不进入图面 |
| `view_name` | `PDIR-S view.name` + `annotation(view-name)` | `expand` | `n/a` | 缺省用图型名；空白按缺省 |
| `numerals` | `PDIR-S component.numeral` | `input` | `set` | 显式号优先；冲突失败 |
| `numeral_start` | `restored:numeral-allocation` | `preserve` | `n/a` | 只影响未显式号部件的分配 |
| `numeral_step` | `restored:numeral-allocation` | `expand` | `n/a` | 缺省 2；最终号写入 `Component.numeral` |
| `figure_family` | `restored:numeral-scope` | `preserve` | `n/a` | 标号表作用域，不进入图面 |
| `style` | `restored:color-policy` | `expand` | `n/a` | 缺省 grayscale；只改图元外观，不改语义 |
| `filename` | `restored:output-name` | `preserve` | `n/a` | 清洗后影响输出路径 |
| `format` | `restored:output-format` | `expand` | `n/a` | 缺省 svg |
| `engine` | `restored:layout-engine` | `expand` | `n/a` | 缺省 dot |
| `page_size` | `restored:sheet-options` | `expand` | `n/a` | 缺省取部署配置 |
| `orient` | `restored:sheet-options` | `expand` | `n/a` | 缺省 portrait 或部署配置 |
| `dpi` | `restored:sheet-options` | `expand` | `n/a` | 缺省取部署配置 |
| `margin` | `restored:sheet-options` | `expand` | `n/a` | 缺省取部署配置 |
| `leader_lines` | `PDIR-S annotation(leader)` | `expand` | `n/a` | 开关本身还原；开启时生成的引线进入 annotation |
| `target_office` | `PDIR-S style.basis` | `expand` | `n/a` | 决定法域基线与落版；artifact 的 `styleRef` 记录 |
| `figure_count` | `restored:caption-policy` | `expand` | `n/a` | 缺省 1；决定是否逐幅图号 |
| `caption` | `PDIR-S annotation(caption).text` | `expand` | `n/a` | 缺省按目标法域生成 |
| `abstract_figure` | `restored:review-policy` | `expand` | `n/a` | 缺省 false；只影响可辨度核算 |
| `fit_to_page` | `restored:sheet-policy` | `expand` | `n/a` | 缺省 true |
| `caption_font_mm` | `PDIR-S annotation(caption).appearance` | `expand` | `n/a` | 缺省 4 |
| `caption_gap_mm` | `restored:sheet-options` | `expand` | `n/a` | 缺省 3 |
| `rotate_deg` | `restored:sheet-options` | `expand` | `n/a` | 缺省 0；只改落版朝向 |
| `sheet_index` | `restored:no-op` | `preserve` | `n/a` | 已弃用，传值不生效 |
| `sheet_total` | `restored:no-op` | `preserve` | `n/a` | 已弃用，传值不生效 |
| `sheet_number` | `restored:no-op` | `preserve` | `n/a` | 已弃用，传值不生效 |
| `sheet_font_mm` | `restored:no-op` | `preserve` | `n/a` | 已弃用，传值不生效 |
| `require_explicit_hatch` | `restored:validation-policy` | `expand` | `n/a` | 缺省 false；只影响校验 |
| `require_cutting_marks` | `restored:validation-policy` | `expand` | `n/a` | 缺省 false；只影响校验 |
| `persist_index` | `restored:side-effect` | `expand` | `n/a` | 缺省 true；不改变图面 |
| `export_dxf` | `restored:output-option` | `expand` | `n/a` | 缺省 false；附加产物 |
| `reuse` | `restored:cache-policy` | `expand` | `n/a` | 缺省 true；只影响剖切缓存 |
| `panels` | `PDIR-S figures[]` | `input` | `preserve` | 每面板一个 `PdirFigure`，共享标号系列 |
| `panels[].suffix` | `restored:panel-suffix` | `input` | `n/a` | 拼入文件名与图号后缀 |
| `panels[].figure_type` | `PDIR-S figure.typeId` | `input` | `n/a` | 缺省按面板唯一结构输入推断 |
| `panels[].numerals` | `PDIR-S component.numeral` | `input` | `set` | 面板显式号优先于顶层与家族种子 |

## flowchart

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `steps[].id` | `PDIR-S component.id` | `input` | `preserve` | 清洗后作为品牌化 `ComponentId` |
| `steps[].label` | `PDIR-S component.name` | `input` | `n/a` | 保留换行前的单行语义 |
| `steps[].shape` | `PDIR-S payload.flowchart.steps[].shape` | `expand` | `n/a` | 缺省 box；只影响符号 |
| `steps[].next` | `PDIR-S relation(kind=data_flow, direction=directed)` | `input` | `preserve` | 每条后继一条关系 |
| `steps[].next[].id` | `PDIR-S relation.target` | `input` | `n/a` | 未找到节点时失败 |
| `steps[].next[].label` | `PDIR-S relation.label` | `preserve` | `n/a` | 边标签；diamond 分支必填 |

## state_diagram

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `states[].id` | `PDIR-S component.id` | `input` | `preserve` | 清洗后作为品牌化 `ComponentId` |
| `states[].label` | `PDIR-S component.name` | `input` | `n/a` | initial 伪状态可留空，不参与标号 |
| `states[].kind` | `PDIR-S payload.state_diagram.states[].kind` | `expand` | `n/a` | 缺省 normal |
| `transitions[].from` | `PDIR-S relation.source` | `input` | `preserve` | 端点必须存在 |
| `transitions[].to` | `PDIR-S relation.target` | `input` | `n/a` | 端点必须存在 |
| `transitions[].label` | `PDIR-S relation.label` | `preserve` | `n/a` | 条件写在箭头上 |

## block_diagram

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `blocks[].id` | `PDIR-S component.id` | `input` | `preserve` | 清洗后作为品牌化 `ComponentId` |
| `blocks[].label` | `PDIR-S component.name` | `input` | `n/a` | 单行显示文本 |
| `blocks[].type` | `PDIR-S payload.block_diagram.blocks[].type` | `expand` | `n/a` | 缺省 default |
| `connections[].from` | `PDIR-S relation.source` | `input` | `preserve` | 端点必须存在 |
| `connections[].to` | `PDIR-S relation.target` | `input` | `n/a` | 端点必须存在 |
| `connections[].label` | `PDIR-S relation.label` | `preserve` | `n/a` | 连线说明 |
| `connections[].kind` | `PDIR-S relation.kind` | `expand` | `n/a` | 缺省 `data_flow`；`connects` 无向，其余有向；方向由类型默认值决定 |

## component_hierarchy

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `tree[].id` | `PDIR-S component.id` | `input` | `preserve` | 任意深度 |
| `tree[].label` | `PDIR-S component.name` | `input` | `n/a` | 单行显示文本 |
| `tree[].children` | `PDIR-S component.parent` | `preserve` | `preserve` | 子节点以 `parent` 指回；顺序保留用于还原 |

## raw_dot

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `dot` | `escape-hatch:dot.raw.dot` | `input` | `preserve` | 只允许旧通路投影；新案 `resolve()` 不返回 |
| `dot`（文件引用属性） | `rejected:external-file-reference` | `none` | `n/a` | `image`/`shapefile`/`fontpath` 等外部引用被拒绝，不进入 PDIR |

## template

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `template` | `escape-hatch:template.generic.template` | `input` | `n/a` | 只允许旧通路投影；新案 `resolve()` 不返回 |

## circuit

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `circuit.components[].id` | `PDIR-S component.id` | `input` | `preserve` | 只用于寻址，不写入图面 |
| `circuit.components[].kind` | `PDIR-S payload.circuit.components[].kind` | `input` | `n/a` | 符号种类 |
| `circuit.components[].label` | `PDIR-S component.name` | `preserve` | `n/a` | 简短中文或全大写缩写 |
| `circuit.components[].col` | `PDIR-S payload.circuit.components[].col` | `input` | `n/a` | 非负整数网格列 |
| `circuit.components[].row` | `PDIR-S payload.circuit.components[].row` | `input` | `n/a` | 非负整数网格行 |
| `circuit.connections[].from` | `PDIR-S relation(kind=electrical).source` | `input` | `preserve` | 端点必须存在 |
| `circuit.connections[].to` | `PDIR-S relation.target` | `input` | `n/a` | 端点必须存在 |
| `circuit.connections[].label` | `PDIR-S relation.label` | `preserve` | `n/a` | 连线说明 |
| `circuit.cell_width_mm` | `PDIR-S payload.circuit.cellWidthMm` | `preserve` | `n/a` | 缺省用图型默认 |
| `circuit.cell_height_mm` | `PDIR-S payload.circuit.cellHeightMm` | `preserve` | `n/a` | 缺省用图型默认 |

## plot

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `plot.series` | `PDIR-S payload.plot.series` | `input` | `preserve` | 多条序列 |
| `plot.series[].name` | `PDIR-S payload.plot.series[].name` | `preserve` | `n/a` | 序列名进入图例 |
| `plot.series[].points` | `PDIR-S payload.plot.series[].points` | `input` | `preserve` | 数据点，Solver 负责坐标变换 |
| `plot.series[].marker` | `PDIR-S payload.plot.series[].marker` | `expand` | `n/a` | 缺省 circle |
| `plot.x_label` | `PDIR-S payload.plot.xLabel` | `input` | `n/a` | 坐标轴标签 |
| `plot.y_label` | `PDIR-S payload.plot.yLabel` | `input` | `n/a` | 坐标轴标签 |
| `plot.x_unit` | `PDIR-S payload.plot.xUnit` | `preserve` | `n/a` | 轴单位 |
| `plot.y_unit` | `PDIR-S payload.plot.yUnit` | `preserve` | `n/a` | 轴单位 |
| `plot.x_range` | `PDIR-S payload.plot.xRange` | `preserve` | `preserve` | 两元素范围 |
| `plot.y_range` | `PDIR-S payload.plot.yRange` | `preserve` | `preserve` | 两元素范围 |
| `plot.tick_count` | `PDIR-S payload.plot.tickCount` | `preserve` | `n/a` | 刻度数 |
| `plot.show_grid` | `PDIR-S payload.plot.showGrid` | `preserve` | `n/a` | 网格开关 |
| `plot.data_source` | `PDIR-S payload.plot.dataSource` | `preserve` | `n/a` | 数据来源（领域复核核对曲线依据） |
| `plot.width_mm` | `restored:sheet-options` | `preserve` | `n/a` | 画布尺寸，不进入语义 |
| `plot.height_mm` | `restored:sheet-options` | `preserve` | `n/a` | 画布尺寸，不进入语义 |

## cross_section

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `sections`（对象） | `PDIR-S payload.cross_section` | `input` | `preserve` | 手写轮廓与标注 |
| `sections`（文件路径） | `SourceContentRef(application/json)` | `input` | `n/a` | 读入后按对象处理，原始文件摘要保留 |
| `sections.outline` | `PDIR-S payload.cross_section.outline` | `preserve` | `preserve` | 顶层轮廓点列 |
| `sections.parts` | `PDIR-S payload.cross_section.parts` | `input` | `preserve` | 零件顺序是材料区域匹配顺序 |
| `sections.parts[].label` | `PDIR-S component.name` | `preserve` | `n/a` | 零件名 |
| `sections.parts[].part_group` | `PDIR-S payload.cross_section.parts[].partGroup` | `preserve` | `n/a` | 同一零件的多个轮廓共用分组标识 |
| `sections.parts[].outline` | `PDIR-S payload.cross_section.parts[].outline` | `preserve` | `preserve` | 手写闭合轮廓 |
| `sections.parts[].anchor` | `PDIR-S payload.cross_section.parts[].anchor` | `preserve` | `n/a` | 材料区域匹配点 |
| `sections.parts[].holes` | `PDIR-S payload.cross_section.parts[].holes` | `preserve` | `preserve` | 模型切出的孔环 |
| `sections.parts[].hatch_segments` | `PDIR-S payload.cross_section.parts[].hatchSegments` | `preserve` | `preserve` | 模型切出的剖面线段 |
| `sections.parts[].hatch_segments[].from` | `PDIR-S payload.cross_section.parts[].hatchSegments[].from` | `input` | `preserve` | 线段起点 |
| `sections.parts[].hatch_segments[].to` | `PDIR-S payload.cross_section.parts[].hatchSegments[].to` | `input` | `preserve` | 线段终点 |
| `sections.parts[].hatch` | `PDIR-S payload.cross_section.parts[].hatch` | `expand` | `n/a` | 缺省 45°/3 毫米；`none` 表示不剖切 |
| `sections.parts[].stroke_width_mm` | `PDIR-S payload.cross_section.parts[].strokeWidthMm` | `preserve` | `n/a` | 覆盖 `DrawingStyle` |
| `sections.source` | `SourceContentRef(model/step or model/iges)` | `preserve` | `n/a` | 模型字节摘要必须可重读 |
| `sections.source.model_path` | `PDIR-S payload.cross_section.source.modelPath` | `input` | `n/a` | 工作区相对或绝对路径；模型字节摘要由案件级 `sources` 登记 |
| `sections.source.media_type` | `PDIR-S payload.cross_section.source.mediaType` | `expand` | `n/a` | 由扩展名推导；`.brep` 记为 `application/octet-stream` |
| `sections.source.plane.origin` | `PDIR-S payload.cross_section.source.plane.origin` | `input` | `preserve` | 平面内一点 |
| `sections.source.plane.normal` | `PDIR-S payload.cross_section.source.plane.normal` | `input` | `preserve` | 平面法向 |
| `sections.source.plane.reference` | `PDIR-S payload.cross_section.source.plane.reference` | `preserve` | `preserve` | 图面右向参考 |
| `sections.source.scale` | `PDIR-S payload.cross_section.source.scale` | `expand` | `n/a` | 缺省 1 |
| `sections.source.part_size_mm` | `PDIR-S payload.cross_section.source.partSizeMm` | `preserve` | `preserve` | 模型包围盒核对 |
| `sections.relations` | `PDIR-S figure.relations` | `input` | `preserve` | 装配关系；缺省时关系检查为 `not_assessed` |
| `sections.relations[].from` | `PDIR-S relation.source` | `input` | `preserve` | 引用 `parts[].label` 的零件标签；须唯一存在 |
| `sections.relations[].to` | `PDIR-S relation.target` | `input` | `n/a` | 引用 `parts[].label` 的零件标签；须唯一存在 |
| `sections.relations[].kind` | `PDIR-S relation.kind` | `input` | `n/a` | `supports`、`connects`、`coaxial`、`adjacent` |
| `sections.relations[].direction` | `PDIR-S relation.direction` | `expand` | `n/a` | 缺省按关系类型默认方向（`connects`、`coaxial`、`adjacent` 无向） |
| `sections.relations[].label` | `PDIR-S relation.label` | `preserve` | `n/a` | 关系说明 |
| `sections.labels` | `PDIR-S annotation(numeral)` | `preserve` | `preserve` | 标号与引线；注释只承载标号语义 |
| `sections.labels[].text` | `PDIR-S payload.cross_section.labels[].text` | `input` | `n/a` | 标号文字；同一值写入 `annotation.text` |
| `sections.labels[].at` | `PDIR-S payload.cross_section.labels[].at` | `input` | `n/a` | 仅作初始定位；标注补丁另写 `annotation.anchorHintMm` |
| `sections.labels[].from` | `PDIR-S payload.cross_section.labels[].from` | `preserve` | `n/a` | 引线起点提示 |
| `sections.centerlines` | `PDIR-S payload.cross_section.centerlines` | `preserve` | `preserve` | 中心线几何提示 |
| `sections.centerlines[].from` | `PDIR-S payload.cross_section.centerlines[].from` | `input` | `n/a` | 中心线起点 |
| `sections.centerlines[].to` | `PDIR-S payload.cross_section.centerlines[].to` | `input` | `n/a` | 中心线终点 |
| `sections.cutting_marks` | `PDIR-S payload.cross_section.cuttingMarks` | `preserve` | `preserve` | 剖切位置符号；字母另写一条 `annotation(text)` |
| `sections.cutting_marks[].id` | `PDIR-S payload.cross_section.cuttingMarks[].id` | `input` | `n/a` | 标记字母 |
| `sections.cutting_marks[].from` | `PDIR-S payload.cross_section.cuttingMarks[].from` | `input` | `n/a` | 剖切位置线起点 |
| `sections.cutting_marks[].to` | `PDIR-S payload.cross_section.cuttingMarks[].to` | `input` | `n/a` | 剖切位置线终点 |
| `sections.cutting_marks[].arrow` | `PDIR-S payload.cross_section.cuttingMarks[].arrow` | `input` | `n/a` | 投射方向 |
| `sections.break_lines` | `PDIR-S payload.cross_section.breakLines` | `preserve` | `preserve` | 断裂线 |
| `sections.break_lines[].from` | `PDIR-S payload.cross_section.breakLines[].from` | `input` | `n/a` | 断裂线起点 |
| `sections.break_lines[].to` | `PDIR-S payload.cross_section.breakLines[].to` | `input` | `n/a` | 断裂线终点 |
| `sections.break_lines[].style` | `PDIR-S payload.cross_section.breakLines[].style` | `preserve` | `n/a` | zigzag 或 wavy |
| `sections.break_lines[].amplitude_mm` | `PDIR-S payload.cross_section.breakLines[].amplitudeMm` | `preserve` | `n/a` | 振幅 |
| `sections.break_lines[].teeth` | `PDIR-S payload.cross_section.breakLines[].teeth` | `preserve` | `n/a` | 齿数 |
| `sections.label_font_size_mm` | `PDIR-S payload.cross_section.labelFontSizeMm` | `preserve` | `n/a` | 覆盖 `DrawingStyle` |
| `sections.stroke_width_mm` | `PDIR-S payload.cross_section.strokeWidthMm` | `expand` | `n/a` | 缺省 0.5 |
| `sections.thin_stroke_width_mm` | `PDIR-S payload.cross_section.thinStrokeWidthMm` | `expand` | `n/a` | 缺省 0.25 |
| `sections.padding_mm` | `restored:sheet-options` | `preserve` | `n/a` | 画布留白 |

## structure

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `model_path` | `PDIR-S payload.structure.modelPaths` | `input` | `preserve` | 单模型或目录批量；目录批量由工具展开 |
| `model_paths` | `PDIR-S payload.structure.modelPaths` | `input` | `preserve` | 装配体零件顺序即 `callouts[].model` 下标口径 |
| `views` | `PDIR-S payload.structure.views` | `preserve` | `preserve` | 缺省由部署配置决定 |
| `scale` | `PDIR-S payload.structure.scale` | `preserve` | `n/a` | TechDraw 投影比例 |
| `show_hidden` | `PDIR-S payload.structure.showHidden` | `preserve` | `n/a` | 隐藏线开关 |
| `line_width_mm` | `PDIR-S payload.structure.lineWidthMm` | `preserve` | `n/a` | 可见线线宽档位 |
| `hidden_line_style` | `PDIR-S payload.structure.hiddenLineStyle` | `preserve` | `n/a` | solid 或 dashed |
| `exploded` | `PDIR-S payload.structure.exploded` | `preserve` | `n/a` | 分解图 |
| `auto_centerlines` | `PDIR-S payload.structure.autoCenterlines` | `expand` | `n/a` | 缺省取部署 `structureFigureAutoCenterlines`（默认 true），编译时写入显式布尔值 |
| `callouts` | `PDIR-S payload.structure.callouts` | `preserve` | `preserve` | 件号顺序即组件顺序 |
| `callouts[].numeral` | `PDIR-S component.numeral` | `input` | `n/a` | 阿拉伯数字 |
| `callouts[].label` | `PDIR-S component.name` | `preserve` | `n/a` | 只进标号表，不进图面 |
| `callouts[].point3d` | `PDIR-S payload.structure.callouts[].point3d` | `preserve` | `n/a` | 模型 3D 锚点 |
| `callouts[].model` | `PDIR-S payload.structure.callouts[].model` | `preserve` | `n/a` | 件号所属零件下标 |
| `details` | `PDIR-S payload.structure.details` | `preserve` | `preserve` | 局部放大视图 |
| `details[].base` | `PDIR-S payload.structure.details[].base` | `input` | `n/a` | 基视图名 |
| `details[].center` | `PDIR-S payload.structure.details[].center` | `input` | `n/a` | 窗口圆心（模型坐标） |
| `details[].radius_mm` | `PDIR-S payload.structure.details[].radiusMm` | `input` | `n/a` | 窗口半径 |
| `details[].scale` | `PDIR-S payload.structure.details[].scale` | `preserve` | `n/a` | 放大倍数 |
| `details[].reference` | `PDIR-S payload.structure.details[].reference` | `preserve` | `n/a` | 窗口标号 |
| `centerlines` | `PDIR-S payload.structure.centerlines` | `preserve` | `preserve` | 视图中心线 |
| `centerlines[].view` | `PDIR-S payload.structure.centerlines[].view` | `input` | `n/a` | 必须是 views 之一 |
| `centerlines[].from` | `PDIR-S payload.structure.centerlines[].from` | `input` | `n/a` | 视图毫米坐标 |
| `centerlines[].to` | `PDIR-S payload.structure.centerlines[].to` | `input` | `n/a` | 视图毫米坐标 |

## assembly

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `model_paths` | `PDIR-S payload.assembly.modelPaths` | `input` | `preserve` | 装配体零件顺序即 `callouts[].model` 下标口径；至少两个零件 |
| `views` | `PDIR-S payload.assembly.views` | `preserve` | `preserve` | 缺省由部署配置决定 |
| `scale` | `PDIR-S payload.assembly.scale` | `preserve` | `n/a` | TechDraw 投影比例 |
| `show_hidden` | `PDIR-S payload.assembly.showHidden` | `preserve` | `n/a` | 隐藏线开关 |
| `line_width_mm` | `PDIR-S payload.assembly.lineWidthMm` | `preserve` | `n/a` | 可见线线宽档位 |
| `hidden_line_style` | `PDIR-S payload.assembly.hiddenLineStyle` | `preserve` | `n/a` | solid 或 dashed |
| `exploded` | `PDIR-S payload.assembly.exploded` | `preserve` | `n/a` | 分解图 |
| `auto_centerlines` | `PDIR-S payload.assembly.autoCenterlines` | `expand` | `n/a` | 缺省取部署 `structureFigureAutoCenterlines`（默认 true），编译时写入显式布尔值 |
| `callouts` | `PDIR-S payload.assembly.callouts` | `preserve` | `preserve` | 件号顺序即组件顺序 |
| `callouts[].numeral` | `PDIR-S component.numeral` | `input` | `n/a` | 阿拉伯数字 |
| `callouts[].label` | `PDIR-S component.name` | `preserve` | `n/a` | 只进标号表，不进图面 |
| `callouts[].point3d` | `PDIR-S payload.assembly.callouts[].point3d` | `preserve` | `n/a` | 模型 3D 锚点 |
| `callouts[].model` | `PDIR-S payload.assembly.callouts[].model` | `input` | `n/a` | 件号所属零件下标；装配体必填 |
| `details` | `PDIR-S payload.assembly.details` | `preserve` | `preserve` | 局部放大视图 |
| `details[].base` | `PDIR-S payload.assembly.details[].base` | `input` | `n/a` | 基视图名 |
| `details[].center` | `PDIR-S payload.assembly.details[].center` | `input` | `n/a` | 窗口圆心（模型坐标） |
| `details[].radius_mm` | `PDIR-S payload.assembly.details[].radiusMm` | `input` | `n/a` | 窗口半径 |
| `details[].scale` | `PDIR-S payload.assembly.details[].scale` | `preserve` | `n/a` | 放大倍数 |
| `details[].reference` | `PDIR-S payload.assembly.details[].reference` | `preserve` | `n/a` | 窗口标号 |
| `centerlines` | `PDIR-S payload.assembly.centerlines` | `preserve` | `preserve` | 视图中心线 |
| `centerlines[].view` | `PDIR-S payload.assembly.centerlines[].view` | `input` | `n/a` | 必须是 views 之一 |
| `centerlines[].from` | `PDIR-S payload.assembly.centerlines[].from` | `input` | `n/a` | 视图毫米坐标 |
| `centerlines[].to` | `PDIR-S payload.assembly.centerlines[].to` | `input` | `n/a` | 视图毫米坐标 |

## sequence_diagram

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `sequence.participants` | `PDIR-S component(kind=structure)` | `input` | `preserve` | 生命线顺序即显示顺序 |
| `sequence.participants[].id` | `PDIR-S component.id` | `input` | `n/a` | 品牌化 `ComponentId` |
| `sequence.participants[].label` | `PDIR-S component.name` | `input` | `n/a` | 参与者名 |
| `sequence.messages` | `PDIR-S relation(kind=message)` | `input` | `preserve` | 消息顺序即时间顺序 |
| `sequence.messages[].from` | `PDIR-S relation.source` | `input` | `n/a` | 参与者 id |
| `sequence.messages[].to` | `PDIR-S relation.target` | `input` | `n/a` | 参与者 id |
| `sequence.messages[].label` | `PDIR-S relation.label` | `input` | `n/a` | 消息文字 |
| `sequence.messages[].kind` | `PDIR-S payload.sequence.messages[].kind` | `expand` | `n/a` | 缺省 sync |
| `sequence.messages[].activate` | `PDIR-S payload.sequence.messages[].activate` | `expand` | `n/a` | 缺省 false |
| `sequence.box_width_mm` | `PDIR-S payload.sequence.boxWidthMm` | `preserve` | `n/a` | 参与者框宽 |
| `sequence.message_spacing_mm` | `PDIR-S payload.sequence.messageSpacingMm` | `preserve` | `n/a` | 消息间距 |
| `sequence.padding_mm` | `restored:sheet-options` | `preserve` | `n/a` | 画布留白 |

## appearance_view

| 字段 | 目标 | 默认值 | 顺序 | 说明 |
| --- | --- | --- | --- | --- |
| `appearance_views.views` | `PDIR-S view(kind=primary/auxiliary)` | `input` | `preserve` | 视图顺序是排布顺序 |
| `appearance_views.views[].name` | `PDIR-S view.name` | `input` | `n/a` | 六面视图名 |
| `appearance_views.views[].body` | `SourceContentRef(image/svg+xml)` | `input` | `n/a` | 调用方矢量片段 |
| `appearance_views.views[].width_mm` | `PDIR-S payload.appearance.views[].widthMm` | `input` | `n/a` | 原始宽度 |
| `appearance_views.views[].height_mm` | `PDIR-S payload.appearance.views[].heightMm` | `input` | `n/a` | 原始高度 |
| `appearance_views.views[].note` | `PDIR-S annotation(text)` | `preserve` | `n/a` | 视图注记 |
| `appearance_views.extras` | `PDIR-S view` | `preserve` | `preserve` | 附加视图 |
| `appearance_views.extras[].name` | `PDIR-S view.name` | `input` | `n/a` | 附加视图名 |
| `appearance_views.extras[].body` | `SourceContentRef(image/svg+xml)` | `input` | `n/a` | 附加视图片段 |
| `appearance_views.extras[].width_mm` | `PDIR-S payload.appearance.extras[].widthMm` | `input` | `n/a` | 原始宽度 |
| `appearance_views.extras[].height_mm` | `PDIR-S payload.appearance.extras[].heightMm` | `input` | `n/a` | 原始高度 |
| `appearance_views.cell_mm` | `restored:sheet-options` | `preserve` | `n/a` | 单元格尺寸 |
| `appearance_views.caption_gap_mm` | `restored:sheet-options` | `preserve` | `n/a` | 图号间距 |
| `appearance_views.caption_font_mm` | `PDIR-S payload.appearance.captionFontMm` | `preserve` | `n/a` | 视图名文字高度；缺省由体例决定 |
| `appearance_views.padding_mm` | `restored:sheet-options` | `preserve` | `n/a` | 画布留白 |
| `appearance_views.first_angle` | `PDIR-S view.projection` | `expand` | `n/a` | 缺省 true；false 时产生 `unsupported` issue |
