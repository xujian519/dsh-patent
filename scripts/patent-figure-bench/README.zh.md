# 专利附图引擎基准

[English](README.md) | 中文

`run.ts` 用可复现的合成正常样例与压力样例测量专利附图引擎：Graphviz WASM 与 CLI、Inkscape 文字转路径与 PNG 导出、Chromium 无头栅格化、`render_figures.py` 批量出件、Python 成文构建/验收，以及 TypeScript 渲染复核、剖面孔洞与中文图例折行通路。它记录正确率、最近秩 P95 耗时、峰值内存、包体、许可证、平台支持和各引擎的既定回退方式。

记录在案的决策与对照数据位于[专利附图引擎瓶颈验证记录](../../.agents/notes/implemented/architecture/2026-12-19-patent-figure-engine-bottleneck-validation.zh.md)。该决策没有新增产品依赖。

## 运行

```sh
pnpm exec tsx scripts/patent-figure-bench/run.ts --out .dsh-work/patent-figure-bench/report.json
```

`--format json` 以 JSON 输出报告，默认输出 Markdown。`--only <csv>` 按样例 ID 子串筛选，`--runs <n>` 仅用于诊断覆盖调用次数；不要报告由 `--runs` 得出的数值，默认次数与已记录基线一致。

每个样例都在独立的 Node 工作进程中运行，并使用私有临时目录。POSIX 宿主由父进程用 `ps` 轮询工作进程树的峰值 RSS，并取该采样与工作进程自身 `process.resourceUsage().maxRSS` 的较大值；Windows 回退到工作进程值。P95 对所有实测调用使用最近秩。进程内 TypeScript 样例在实测循环前执行一次不计时预热（记为 `warmupMs`）；子进程样例保留每次真实启动成本。

## 样例

| 场景 | 正常样例 | 压力样例 | 量测对象 |
| --- | --- | --- | --- |
| 大流程分层图 | 20 个节点 | 1000 个节点 | 经 `buildFlowchartDOT` 的 Graphviz WASM 与 CLI SVG 渲染 |
| 强制导向流程 | 20 个节点 | 200 个节点 | Graphviz WASM 与 CLI 的 `fdp` 渲染及同步上限 |
| 密集标注 | 20 条引线/文字/轮廓 | 200 条引线/文字/轮廓（复核上限） | `checkFigureRendering` 的引线交叉与净距判定 |
| 复杂孔洞 | 20 个孔 | 环归并 200 环；剖面线校验与落版 120 个孔 | `parseSectionGeometry`、`readHatchGeometry`、`buildSectionDiagram` 与渲染复核 |
| 中文折行 | 6 条短图例 | 40 条长图例 | 使用 `textWidthMm` 的曲线图图例折行 |
| 字体度量正确率 | 20 条中文与混排字符串 | — | 估算宽度对照 Inkscape 墨迹框 |
| Inkscape 文字转路径 | 20 个节点 | 150 个节点 | `outlineSvgText`，含 2,000,000 字节 SVG 产物体积上限 |
| 栅格化 | 3 倍比例下的 20 节点 SVG | — | Chromium 截图对照 Inkscape PNG 导出，只替换栅格化环节 |
| 多图栅格化 | 1 张 SVG | 8 张 SVG | 3 倍比例下的 `render_figures.py` 批量出件 |
| Python 成文 | 1 张 PNG 附图 | 8 张 PNG 附图 | `buildFiling` 与独立 `verifyFiling` |

## 判定规则

只有压力样例 P95 不低于 250 毫秒，且达到正常样例 P95 的三倍时，正常/压力样例对才计为已复现瓶颈。只有复现瓶颈才比较候选替换，每次只更换一个环节；栅格化对比只更换 SVG 栅格化器，SVG 与 3 倍目标比例保持不变。若收益不足以抵消安装成本、平台支持、回退行为和产物兼容性，则保留现有实现，不新增依赖。

## 记录环境

最近一次记录使用 macOS arm64、Node v24.22.3、Graphviz 16.1.0、Inkscape 1.4.4、Google Chrome 159，以及带 python-docx、lxml、Pillow 的 Python 3.12。[决策记录](../../.agents/notes/implemented/architecture/2026-12-19-patent-figure-engine-bottleneck-validation.zh.md)列出实测数值、许可证、平台支持、回退方式与限制。

## 已知限制

- 输入是合成固定常量，不含真实案件文件；本基准覆盖引擎成本与确定性检查，不覆盖法律正确性或人工视觉签认。
- 复杂孔洞样例只覆盖纯 TypeScript 的几何、剖面线校验、落版与渲染复核通路，不在此测量 FreeCAD 投影；真实 FreeCAD 渲染仍由专用 CI 通路负责。
- 进程树峰值是多进程 RSS 采样之和，多进程浏览器中的共享页会抬高 Chromium 的报告峰值。
