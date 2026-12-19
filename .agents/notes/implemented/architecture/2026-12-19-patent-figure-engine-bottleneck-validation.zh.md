# Agent Note: Patent figure engine bottleneck validation

Status: implemented

[English](2026-12-19-patent-figure-engine-bottleneck-validation.md) | 中文

## Problem

专利附图管线依赖 Graphviz WASM 与 CLI、Inkscape、Chromium 和 Python 成文引擎。在考虑用空间索引、成熟几何库、实际字体度量、独立栅格化或 OCR 替换任何环节之前，需要可复现的正常与压力样例，以确认是否真的存在瓶颈、瓶颈有多大、每个引擎的安装成本，以及引擎不可用时管线如何回退。

## Decision

保留全部现有引擎，不引入新依赖。可复现基准位于 [scripts/patent-figure-bench](../../../../scripts/patent-figure-bench/README.zh.md)：它在合成正常与压力样例上测量正确率、最近秩 P95 耗时、峰值内存、包体与安装大小、许可证、平台支持和既有回退方式。只有压力样例 P95 不低于 250 毫秒且达到正常样例 P95 的三倍时，正常/压力样例对才计为已复现瓶颈；只有复现瓶颈才比较候选替换，每次只更换一个环节。

### 实测环境与引擎成本

2026-12-19 记录于 macOS arm64（版本 27.3.0），使用 Node v24.22.3、PingFang SC、Graphviz 16.1.0、Inkscape 1.4.4、Google Chrome 159.0.8154.59 与 Python 3.12.14。

| 引擎 | 版本 | 许可证 | 平台 | 实测大小 | 回退 |
| --- | --- | --- | --- | ---: | --- |
| Graphviz WASM（`@viz-js/viz`） | 3.31.0 | MIT | macOS、Linux、Windows | 4.8 MiB | 将 `figureRenderer` 切到 `cli`；png/pdf 与超限 DOT 已经走 CLI。 |
| Graphviz dot CLI | 16.1.0 | EPL-2.0 | macOS、Linux、Windows | 8.2 MiB | WASM 渲染 SVG；CLI 格式需安装 dot 或设置 `graphvizExecutable` / `DSH_GRAPHVIZ_DOT`。 |
| Inkscape CLI | 1.4.4 | GPL-3.0-or-later | macOS、Linux、Windows | 644.6 MiB（macOS 应用包） | 关闭 `figureTextToPath`；png/pdf 导出退回直接渲染结果并给出警告。 |
| Chromium / Google Chrome | 159.0.8154.59 | BSD-3-Clause（Chromium）；Google 构建另受 Google Chrome 条款约束 | macOS、Linux、Windows | 1438.6 MiB | 设置 `chromePath`；SVG 路径只需 Chrome，HTML 回退另需 pymupdf。 |
| Python 成文引擎 | Python 3.12.14 | PSF-2.0（Python）；MIT（python-docx）；BSD-3-Clause（lxml）；MIT-CMU（Pillow）；AGPL-3.0 或商业许可（pymupdf，仅 HTML 回退） | macOS、Linux、Windows | 34.2 MiB（docx 2.2、lxml 19.0、Pillow 13.1） | 设置 `pythonPath` / `DSH_PYTHON_PATH`，或在 `DSH_PRIMARY_RUNTIME` 安装随包运行时。 |

### 瓶颈结果

| 场景 | 正常样例 | 压力样例 | 正常 P95 | 压力 P95 | 峰值内存 | 结果 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 大流程，Graphviz WASM dot | 20 节点 | 1000 节点 | 1.66 ms | 33.0 ms | 173.5 MiB | 未复现；92,907 字符的 DOT 在生产中走 CLI。 |
| 大流程，Graphviz CLI dot | 20 节点 | 1000 节点 | 109 ms | 124 ms | 165.0 MiB | 未复现。 |
| 强制导向流程，Graphviz WASM fdp | 20 节点 | 200 节点 | 4.75 ms | 791 ms | 145.1 MiB | 已复现（166.5 倍）；现有 20,000 字符强制导向上限约束同步调用。 |
| 强制导向流程，Graphviz CLI fdp | 20 节点 | 200 节点 | 103 ms | 461 ms | 147.3 MiB | 已复现（4.47 倍），但 CLI 受子进程期限约束。 |
| 密集标注，渲染复核 | 各 20 | 各 200（上限） | 3.01 ms | 107 ms | 162.2 MiB | 未复现；低于 250 ms 下限。 |
| 复杂孔洞，环归并 | 20 孔 | 200 孔 | 0.31 ms | 9.72 ms | 129.7 MiB | 未复现。 |
| 复杂孔洞，剖面线校验 | 20 孔 | 120 孔 | 0.42 ms | 1.01 ms | 121.9 MiB | 未复现。 |
| 复杂孔洞，剖视落版与复核 | 20 孔 | 120 孔 | 4.45 ms | 10.3 ms | 171.7 MiB | 未复现。 |
| 中文图例折行 | 6 条 | 40 条 | 0.20 ms | 1.57 ms | 120.7 MiB | 未复现；低于 250 ms 下限。 |
| Inkscape 文字转路径 | 20 节点 | 150 节点 | 563 ms | 1125 ms | 458.0 MiB | 压力样例触发 2,000,000 字节 SVG 产物体积上限失败；本机最小失败样例为 62 节点（61 节点以 1,992,625 字节通过；62 节点反例样例耗时 696 ms）。 |
| 多图栅格化，`render_figures.py` | 1 张 SVG | 8 张 SVG | 926 ms | 6948 ms | 1686.0 MiB | 已复现（7.51 倍）。 |
| Python 成文构建 | 1 张 PNG | 8 张 PNG | 206 ms | 211 ms | 197.6 MiB | 未复现。 |
| Python 成文验收 | 1 张 PNG | 8 张 PNG | 79.0 ms | 82.6 ms | 170.2 MiB | 未复现。 |

中文宽度估算对照 Inkscape 墨迹框：中文字符串最大绝对误差 4.28%，平均绝对误差 1.92%。拉丁字母与标点混排出现最高 16.57% 的低估，以及窄字形 `i` 4.8 倍的高估；多数标号的估算偏宽，单次 20 字符串 Inkscape 查询本身 P95 为 479 ms。

### 单环节栅格化对照

针对已复现的多图栅格化瓶颈，只更换 SVG 栅格化环节：同一张 20 节点 SVG 与 3 倍目标比例分别由 Chromium 无头模式与 Inkscape PNG 导出渲染。Chromium P95 为 1572 ms（峰值 1495 MiB，1449×6744 像素）；Inkscape P95 为 668 ms（峰值 280 MiB，1448×6744 像素），P95 低 57.5%，两侧产物均正确。

保留当前栅格化器。改用 Inkscape 会把 645 MiB 的 GPL-3.0 应用变成每次 SVG 成文的硬依赖，它无法服务需要 pymupdf（AGPL-3.0 或商业许可）的 HTML 回退，两者的抗锯齿像素不同而需要重验金样，且成文与文档路径已经需要 Chromium。Chromium 的 1.5 GiB 进程树峰值是上界，因为共享浏览器页在每个进程 RSS 中都会重复计入。

### 保留行为与限制

超过 61 节点的大流程图在 Inkscape 完成转换后会触发 SVG 产物体积检查失败；回退方式为设置 `figureTextToPath=false` 或拆分附图，2,000,000 字节上限保持不变。Graphviz 保留现有同步 DOT 上限，因为 200 节点强制导向样例复现了事件循环风险。Python 成文构建与验收在 8 图下仍保持快速。`analyze_patent_figure` 继续使用已配置的图片输入模型路由，不引入 OCR 依赖。

## Alternatives considered

**为密集标注引入空间索引。** 未采纳：200 条引线/200 个轮廓上限下 P95 为 107 ms，低于 250 ms 下限；超过上限时复核已经降级为 `not-measured`。没有复现用户可见延迟时引入空间索引只会增加复杂度。

**为复杂孔洞引入成熟几何库。** 未采纳：200 孔环归并 P95 为 9.72 ms，120 孔剖视落版 P95 为 10.3 ms；纯 TypeScript 点入多边形判定已经足够，也避免新增几何依赖。

**为中文宽度改用实际字体度量。** 未采纳：对照宿主字体，中文墨迹框最大误差 4.28%、平均 1.92%；SVG 图纸不声明 `font-family`，基于字体文件的度量会依赖具体机器，仍无法描述最终读取成品字体的阅读器。整批 20 字符串的 Inkscape 查询耗时 479 ms，而当前估算对多数标号偏宽，不会轻易造成误放行。

**把 Inkscape 作为生产栅格化器。** 在单环节对照后未采纳：虽然本机每图 P95 低 57.5% 且峰值内存更低，但它给每次 SVG 成文增加 645 MiB 的硬依赖，无法服务 HTML 回退，并会改变渲染像素。

**引入 OCR 提取附图文字。** 未采纳：管线没有 OCR 环节，也未复现 OCR 瓶颈；`analyze_patent_figure` 使用已配置的图片输入模型路由，引入 OCR 会新增依赖以及一份需要与模型结果对账的识别输出。

**调整 Graphviz 同步 DOT 上限。** 未采纳：分层 WASM 在 1000 节点时很快（33.0 ms），但强制导向 200 节点在仅 12,918 个 DOT 字符时已达 791 ms；提高 20,000 字符的强制导向上限会让单次同步调用更久阻塞事件循环，而 CLI 回退已经存在。

## Consequences

- 不新增包或外部引擎依赖；现有回退方式与上限继续作为受支持行为。
- 基准记录了每个保留引擎的安装大小与许可证，正常与压力夹具均确定性生成，后续引擎变更可用同一批样例重测。
- 62 节点文字转路径上限成为明确的实测限制；后续若要修改 SVG 字节上限或字形轮廓化，需要重新跑基准而不是做未量测的调整。
- 基准通过 `pnpm exec tsx scripts/patent-figure-bench/run.ts` 按需运行，不进入默认 CI 门禁；单元测试覆盖统计、报告组装和夹具有效性，不要求安装真实引擎。
- Windows 没有 POSIX `ps` 进程树轮询，峰值内存回退到工作进程报告的 RSS。
