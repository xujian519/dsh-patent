# W4-1d 回源核对（figure 生成与结构图）

- 日期：2026-12-15
- 基线：`origin/master`（2026-12-15，含 #1189 规划、W4-4 #1193 与上游 rc.2 同步）
- 范围：原第 24 批的 `G-W5R1-S5`（figure 生成与结构图，14 条）
- 方法：逐条在当前树核对源码与测试，不以注释承诺或旧记录结论为准

## 1. 结论

- `G-W5R1-S5` 的 14 条在回源时已全部由 W5 修复轮及后续提交闭合，本批无源码改动，只补回源记录与台账收口。
- 14 条均有可定位的当前实现与回归测试；2 条为纯文档/契约修正（S5-13 中心线坐标帧说明、S5-14 `figure_analysis` schema 接受完整输出），其余 12 条均有对应行为用例。

## 2. 逐条状态

| 编号 | 发现 | 回源状态 | 证据（当前树） | 本批处理 |
|---|---|---|---|---|
| W4-1d-01 | `numerals` 未命中组件变保留号 | fixed | `figure/primitives/dot-builder.ts:209-241` 的 `assignNumerals` 只登记本图组件上的显式标号，未命中 id 不写入占用表；`tests/figure-dot-builder.spec.ts:50` 覆盖未命中组件显式标号不占用自动分配序列 | 复核确认，无改动 |
| W4-1d-02 | 显式 `figure_type` 时多余结构输入不拒不用 | fixed | `tool/figure-input.ts:524` 的 `assertInputsMatchFigureType` 在显式图型下拒绝本图型不使用的结构/矢量字段（含 panels 面板）；`tests/figure-generate-tool.spec.ts:200` 覆盖显式图型与多余输入拒绝 | 复核确认，无改动 |
| W4-1d-03 | `figure_family` 读索引字段抛裸 `TypeError` | fixed | `figure/index-store.ts:90-91` 要求 `figureFamily` 缺省或为字符串，`validateEntry` 落盘读取前校验；`tests/index-store.spec.ts:208,267` 覆盖旧条目缺省与非字符串条目丢弃 | 复核确认，无改动 |
| W4-1d-04 | panels 参数校验先于标号分配且失败占号 | fixed | `tool/figure-panels.ts:136-165` 先在进程内预分配并用顺序占位标号构建每个面板 DOT，失败在 `allocateFigureNumerals` 提交前暴露；`tests/figure-generate-tool.spec.ts:436` 断言面板构建失败时不调用标号分配 | 复核确认，无改动 |
| W4-1d-05 | `build-pdir` 案号绝对路径放行 | fixed | `tool/build-pdir-figure-artifact.ts:184-212` 的 `resolveCase` 将案卷限制在工作目录或 `workRoot` 内，越界报 `invalid_tool_input`；`tests/figure-pdir-artifact-tool.spec.ts:404,455` 覆盖无法解析案号与绝对路径拒绝 | 复核确认，无改动 |
| W4-1d-06 | `figureInputSha256` 无读取方 | fixed | `tool/generate-patent-figure.ts:296` 返回规范化输入摘要；`figure/pdir/artifact-build.ts:600-623` 的 `readFigureInputJson` 校验文件字节摘要并在生成后被改动时拒绝；`tests/figure-pdir-artifact-tool.spec.ts:111,122,186,197,363` 与 `figure-generate-tool.spec.ts:1465` 覆盖正反向与摘要不匹配 | 复核确认，无改动 |
| W4-1d-07 | panels 无法进 PDIR 通路 | fixed | `tool/figure-panels.ts:362-366` 为每个面板写出带 `panel_suffix` 的规范化输入；`tool/build-pdir-figure-artifact.ts:222-227` 读取并校验后缀，按 `fig-N<suffix>` 建图、`figN<suffix>` 命名源文件与交付物；测试见 `figure-pdir-artifact-tool.spec.ts:137-197` 与 `figure-generate-tool.spec.ts:1443-1465` | 复核确认，无改动 |
| W4-1d-08 | 四视图只返回最后一个 `layout` | fixed | `tool/generate-structure-figure.ts:241,292,501` 改为返回 `layouts` 数组逐项输出；`tests/structure-figure-tool.spec.ts:289-295` 断言多视图各自的 path 与 office | 复核确认，无改动 |
| W4-1d-09 | 批量结构图放行 `centerlines` | fixed | `tool/structure-render.ts:136-137` 对目录批量且提供 centerlines 报 `invalid_tool_input`，描述同步在 `generate-structure-figure.ts:156,179`；`tests/structure-figure-tool.spec.ts:717-732` 断言拒绝文案 | 复核确认，无改动 |
| W4-1d-10 | `analyze` 空 JSON 零警告 + 合成附图说明 | fixed | `tool/analyze-patent-figure.ts:495-499` 对无法解析或无可识别附图字段输出警告并归为 `unknown`/空组件，不再合成附图说明；`tests/analyze-patent-figure.spec.ts:77-82` 断言空对象警告且无伪造描述 | 复核确认，无改动 |
| W4-1d-11 | `image_path` 无工作区约束/大小上限 | fixed | `tool/analyze-patent-figure.ts:158,609,684-700` 使用 `resolveConfinedPath` 将相对路径限制在工作区、拒绝非普通文件，并设 20 MiB 默认上限；`tests/analyze-patent-figure.spec.ts:151-159` 覆盖越界、超限与目录拒绝 | 复核确认，无改动 |
| W4-1d-12 | 件号无词法/唯一性校验 | fixed | `tool/figure-input.ts:761-795` 校验显式标号（数字开头须 1–4 位纯数字、键非空）；`figure/primitives/dot-builder.ts:224-231` 对同号重复占用报 `conflicting_numeral`；`tests/figure-dot-builder.spec.ts:73-74`、`figure-generate-tool.spec.ts:1551,1913,1935` 与 `numeral-token.spec.ts` 覆盖 | 复核确认，无改动 |
| W4-1d-13 | `centerlines` 文档与帧事实相反 | fixed | `tool/generate-structure-figure.ts:144,156,179` 说明中心线坐标按视图 SVG 自身坐标（原点左下、与 `assembly.viewBounds` 同帧）并在批量模式拒绝；`tool/structure-render.ts:253-258` 按视图名过滤后写入该视图 | 复核确认，无改动 |
| W4-1d-14 | `figure-schemas` 窄化 | fixed | `tool/internal/figure-schemas.ts:42-90` 的 `FIGURE_ANALYSIS_INPUT_SCHEMA` 接受 `analyze_patent_figure` 完整输出（组件名称/类型/描述、连接、置信度、imagePath、warnings、drawingStatus 等），读取方无需手工裁剪 | 复核确认，无改动 |

## 3. 本批修改范围

- 无源码或测试改动；仅新增 `reports/patent-quality-w4-1d-recheck.md` 并更新 `reports/patent-quality-p2-register.md` 的 `G-W5R1-S5`、第 24 批记录与 §8 统计。

## 4. 验证记录

- 聚焦回归：`pnpm exec vitest run` 运行 `figure-dot-builder`、`figure-generate-tool`、`structure-figure-tool`、`index-store`、`figure-pdir-artifact-tool`、`figure-pdir-artifact-build`、`analyze-patent-figure`、`figure-input`、`figure-numerals-wiring`、`figure-vector-figure-build`、`figure-coverage-matrix`、`figure-pdir-compile`、`numeral-token` 共 13 文件 / 416 用例通过。

## 5. 对台账的影响

- `G-W5R1-S5` 的 14 条全部转 fixed（均为回源确认既有修复，无本批修复）。
- p2-register §8：已修/已闭合 106 → 120，仍 open 估算 374 → 360。
