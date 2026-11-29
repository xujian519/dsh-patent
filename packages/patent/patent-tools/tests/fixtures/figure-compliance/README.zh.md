# 附图合规样例

[English](README.md) | 中文

issue #994 跟踪的附图标注工作的黄金输入。每组记录期望图号、页码状态与渲染发现，使某一判据的改动可以对照同一份基线审阅。

期望是声明式的。需要落版结果的测试运行附图工具；只需要源证据的测试直接读取 SVG 或 PNG。

| 组 | 文件 | 期望图号 | 期望页码 | 期望发现 | 用途 |
| --- | --- | --- | --- | --- | --- |
| CNIPA 单幅 | `single-cnipa.svg` | 落版后「图1」 | 无 | 无 | CNIPA 单幅图号与图片零页码 |
| 三幅 | `three-figures/main-view.svg`、`three-figures/section-view.svg`、`three-figures/detail-view.svg` | 落版后「图1」「图2」「图3」 | 无 | 无 | 多幅图号顺序与图片零页码 |
| 八条引线 | `leaders-8.svg` | 落版后「图1」 | 无 | 无 `leader-crossing` | 引线角色与不交叉几何 |
| 结构多视图 | `structure-multiview.svg` | 落版后「图1」 | 无 | 无 | 一张图号覆盖多个视图 |
| 客户位图 | `customer-photo.png` | 图片内没有图号 | 无 | 成文门禁的位图图号 warning | 没有图内图号证据的位图路径 |
| 伪图号与有效图号证据 | `fake-caption.svg`、`metadata-caption.svg` | `metadata-caption.svg` 为「图1」；`fake-caption.svg` 无 | 无 | `fake-caption.svg` 无图号证据；`metadata-caption.svg` 通过 | 图号门禁的反例与正例 |

## 说明

- 所有 SVG 的 `width` 与 `height` 用毫米，并与 `viewBox` 一致，落版可以直接放置，不需要额外单位换算。
- `fake-caption.svg` 把图号藏在 XML 注释与 `<defs>` 里。图号门禁必须先剥掉这两处再匹配。
- `metadata-caption.svg` 带 `<metadata data-dsh-caption="图1"/>`。这是 Inkscape 文字转路径后必须保留的证据。
- `customer-photo.png` 是 1×1 位图占位。它的职责是覆盖位图分支，不承担图片内容审阅。
