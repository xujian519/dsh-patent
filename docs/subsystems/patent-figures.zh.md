# 专利附图

[English](patent-figures.md) | 中文

附图子系统把受控的附图输入变成可提交的图：几何或 Graphviz 渲染、按目标法域落版、渲染复核、文字转路径，以及交给文档通道的位图。[dsh-patent-tools](../../packages/patent/patent-tools/README.zh.md) 负责生成与复核，[dsh-patent-document](../../packages/patent/patent-document/README.zh.md) 负责 claims-spec 的 HTML/PDF，[dsh-patent-filing](../../packages/patent/patent-filing/README.zh.md) 负责 DOCX 申请文件。[附图页码升级指南](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.zh.md) 列出用户可见的变化。

## 中国申请规则

| 规则 | 执行位置 |
| --- | --- |
| A4 幅面、25/25/15/15 毫米页边距、图号在图形正下方 | `figure/office-profile` 与 `figure/submission-page` |
| 两幅以上必须逐幅编号；CNIPA 单幅也编号 | `figureCaption` 与成文图号门禁 |
| 一般用黑色墨水；只有色彩承载技术内容时才用彩色 | `drawingComplianceChecks` 的色彩策略 |
| 缩小到三分之二仍能分辨 | 字高代理；可选的线宽代理 |
| 实用新型附图表示形状、构造；照片与位图被拒绝 | `build_patent_filing` 草案的 `patentType` |
| 权项中的附图标记加括号；裸标记给提示 | `claim-lint` 的 `mark-parentheses` |
| 一个标号对应一个部件，一个部件使用一个标号 | `validate_specification` 的术语/标号一致检查 |

## 七层管线

1. **输入** —— 结构化块、矢量几何或原始 DOT；`panels` 生成共享标号系列的多张面板。
2. **渲染** —— Graphviz 走内置 WASM 引擎或 `dot` 子进程；矢量图型直接构建 SVG 片段。
3. **落版** —— `buildSubmissionPage` 把图形放到法域幅面、绘制图号，并返回 `pageScale`、占位尺寸与字高。
4. **渲染复核** —— `checkFigureRendering` 量测穿字、净距、叠压、剖面线冲突、越界、字高、引线交叉与可选的线宽代理。
5. **文字转路径** —— 开启 `figureTextToPath` 时由 Inkscape 把 `<text>` 换成轮廓，图号 metadata 随图保留。
6. **导出** —— 宿主提供导出端口时，由 Inkscape 从落版 SVG 导出 png/pdf。
7. **文档** —— 成文通道把 SVG 栅格化后嵌入 DOCX；页码由文档层提供。

## 页码属于文档

任何附图图片都不画页码。DOCX 模板页脚逐页写 `PAGE` 域；`render_patent_document` 给 PDF 每页盖 `N/M`；HTML 预览件显示总页数，打印时隐藏该行。`sheet_number`、`sheet_index`、`sheet_total` 与 `sheet_font_mm` 已成为弃用空操作，下一版本删除。

## 图号证据

可见图号是图形下方的 `<text data-dsh-role="caption">`。落版页另写 `<metadata data-dsh-caption="图N"/>`；Inkscape 丢掉它时 `outlineSvgText` 会从原图补回，因此文字转路径后成文门禁仍能核验。`build_patent_filing` 对每张 `.svg` 检查两种形态；`captionInImage` 逐图声明图号已存在。位图无法读取，只给提示。`verify_patent_filing` 看不到嵌入图片里的图号。

## 引线交叉

标了 `data-dsh-role="leader"` 的线段两两比较：真正穿过或共线重叠报 `leader-crossing`，端点相接与 T 形相接不报，少于两条不报；超过 200 条降级为 `not-measured`。未标该角色的客户来图不在自动判定范围，须人工复核。生成产物带该角色，黄金样例断言零交叉。

## panels 与图1A

`target_office: 'cnipa'` 下，`panels` 输出会警告：中国申请建议每幅图使用一个整数图号，而 `FIG.1A/1B` 是美国式的局部视图写法。工具不会自动把面板拆成独立整数图号。需要 `图1A` 写法的调用方目前保留面板后缀，按客户约定排版；自动转换留作后续可选项。USPTO 输出保留面板后缀且不警告。

## 未评估项

- 评审路径的线宽：评审只消费证据、没有源 SVG，2/3 线宽代理在那里保持未评估。
- 嵌入 DOCX 图片内部的图号：验收器读 DOCX，不读图片字节。
- 未标 `data-dsh-role` 的客户 SVG：交叉、净距与角色只在生成产物上可量测。
- 图纸在技术上是否清楚：规则量测几何与排版，内容由审查员判断。

## 相关页面

- [专利子系统](patent.zh.md) —— 服务、工具与工作流 manifest。
- [dsh-patent-tools README](../../packages/patent/patent-tools/README.zh.md) —— 配置、附图工具与复核输出。
- [附图页码升级指南](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.zh.md) —— 页码、图号与成文门禁的迁移。
- [实用新型照片门禁](../upgrade-guide/v0.2.3-alpha.2/utility-model-figure-photos/guide.zh.md) —— 位图拒绝与 `patentType`。
