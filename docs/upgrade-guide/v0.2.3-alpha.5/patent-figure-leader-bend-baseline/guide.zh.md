---
description: "附图体例新增所级引线折线与基准线策略，启用任一策略都会改变生成的引线几何。"
kind: upgrade-guide
---

# 引线折线与基准线策略

[English](guide.md) | 中文

## 变更

`DrawingStyle.leader` 新增两个所级字段：

- `bend: 'none' | 'single'` 允许一条引线折一次：指向段落到标号所在行，再由水平的运行段补齐最后一段标号净距。
- `baseline: 'none' | 'column'` 把一组标号排到一条共享基准线上；每条指向段止于基准线，运行段沿基准线走到该标号的槽位。该策略必须与 `bend: 'single'` 成对出现；样式解析把 `baseline: column` 配 `bend: none` 作为 `style_invalid_combination` 拒绝。

两者都缺省为 `none`，因此未在所级体例中设置时，生成的 SVG 及其字节保持不变。两个字段只能所级设置；案卷目录下的 `figure/style.yml` 会像现有的 `leader.strategy` 一样拒绝它们。

引线是折线时，其 SVG 分段带 `data-dsh-leader-part="point"` 与 `"run"`，运行段使用 `<groupId>-leader-run` 身份；复核的轴线角度判据既不约束 `run` 段、也不约束共享基准线的指向段（近平行与剖面线判据仍覆盖每一段），两条共线的 `run` 段不报 `leader-crossing`，`label-gap` 按 `data-annotation-id` 每条标注只量测一次。

公开 TypeScript 类型的形状有变：`LeaderSolveOptions` 新增必填的 `bend` 与 `baseline`；`LeaderTarget` 新增可选的 `clusterId`；`LeaderPlacement` 用 `path` 取代 `line`、用 `corridors` 加 `textBox` 取代 `occupied`，并新增可选的 `baseline`；`LabelGapMeasurement` 新增必填的 `annotationId`。构造这些选项或读取放置结果的代码会在编译期被点名；两个策略都保持 `none` 时，SVG 字节输出不变。

由于内置体例现在携带这两个字段，每次解析的 `ResolvedStyle.digest` 都会变化。旧版本已存储的 `styleRef` 摘要在核验时不会被复算，但跨版本比较摘要的部署会看到新值。

`verify_patent_figure` 现在返回可选的 `labelGaps` 数组，每条配对的引线标注一项 `{ text, gapMm }`。部署设置 `figureLeaderLabelGapMm` 后，超出 `figureLeaderLabelGapToleranceMm` 还会报 `label-gap`。

## 迁移

1. 保持当前图面时不需任何操作：缺省值关闭两个策略。
2. 需要启用某一策略时，在 `<figureStyleDir>/<office>.yml` 的 `leader` 下设置，例如 `leader: { bend: single, baseline: column }`。不要写进案级 `figure/style.yml`，该文件会拒绝这两个键。
3. 重新生成受影响的附图，并对产物运行 `verify_patent_figure`；对比变更前后的源图毫米 `labelGaps` 与 `leader-crossing` / `leader-angle` 发现。
4. 新构建的 `drawing_artifact` 会记录新的 `styleRef.digest`；固定旧摘要的外部记录需要同步更新。
5. 严格校验 `verify_patent_figure` 结果的消费方需要接受可选的 `labelGaps` 数组；数组缺失表示没有可配对的标注被量测。
6. 构造 `LeaderSolveOptions`、`LeaderTarget` 或 `LabelGapMeasurement`，或读取 `LeaderPlacement.line` / `.occupied` 的代码，需要改用上面列出的新成员；类型检查会逐处点名。
7. 回滚时删除这两个键并重新生成；此前的直线输出会逐字节恢复。
