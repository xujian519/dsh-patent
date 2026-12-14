# W4-1b 回源核对（solver 与 annotation）

- 日期：2026-12-14
- 基线：`origin/master`（2026-12-14）
- 范围：原第 24 批的 `G-W5R1-S2`（11 条）与 `G-W5R2-U2`（7 条），共 18 条
- 方法：逐条在当前树核对源码与测试，不以注释承诺或旧记录结论为准；先复现疑点，再修源码并按规范补测试

## 1. 结论

- `G-W5R1-S2` 11 条：回源时 7 条已由 W5 修复轮与后续提交 fixed；4 条仍有真实缺口或残余（S2-1 的遮挡边界与剖视锚点偏移、S2-2 的标注归属错配、S2-5 的位置提示参照点与锚点重解、S2-7 的 JSDoc/异常口径），本批全部修复并补测试。
- `G-W5R2-U2` 7 条：回源时 1 条（隐式锚点遮挡）已由 Wave 1 修复并有测试；其余 6 条在本批补强断言时暴露或确认了源码问题（section 锚点坐标、view-target + anchorId 语义分裂、`set-view-name` 同 id 冲突、positionHint 参照点与旧 anchorId），全部修复并补测试。
- W4-1b 的 18 条名义条目现已全部闭合，无「前提不成立」条目；其中 `G-W5R1-S2` 的 S2-2 原 `reports/patent-quality-figure-p2-audit.md` 判为 stale，但回源证明标注重排后 owner 错配仍可复现，不能沿用该 stale 结论。

## 2. 逐条状态

### 2.1 S2 `solver` 与 `annotation`（11 条）

| 编号 | 发现 | 回源状态 | 证据（当前树） | 本批处理 |
|---|---|---|---|---|
| W4-1b-01 | 直绘锚点恒 `visible` | open（残余）→ fixed | 既有修复在 `common.ts:385-435` 按后绘制实心图元判 `occluded`；但 `anchorVisibility` 以本部件最后一个图元为界，剖视零件后绘制的文字/引线/端子会把边界推到遮挡件之后，实测重叠零件锚点仍为 `visible`；同时剖视锚点未加画布偏移（见 16）。修后边界取覆盖锚点的最后一个本部件图元；重解重叠零件测试断言 `visibility: 'occluded'` | 修 `common.ts:385-410`；`section-layout.ts:1252` 偏移；测试 `figure-solver-providers.spec.ts:597` 与 `:674` |
| W4-1b-02 | section `annotationIds` 用 kind 反推顺序 | open → fixed | 原 `section.ts` 按 `kind === 'numeral'` / `kind === 'text'` 过滤取 id；`figure-solver-providers.spec.ts` 的倒序标号用例未断言 owner，反向 annotations 下 `3` 的文字实际归属 `4` 的标注 | `section.ts:22-50,109-113` 按 kind 与文本配对并把已删除标注过滤出布局；测试 `figure-solver-providers.spec.ts:454` 断言标号与剖切符号 owner，另加删除标注重解用例 `:512` |
| W4-1b-03 | leader 左右候选文本框比文字高 0.315×字号 | fixed | `leader.ts:439-441` 左右候选框高改取 `GLYPH_ASCENT_RATIO + GLYPH_DESCENT_RATIO`，与文字框一致；`figure-solver-leader.spec.ts:105-113` 比较放置框与字形框上下界，`figure-solver-leader.spec.ts:547-553` 固定比例 | 复核确认，无改动 |
| W4-1b-04 | leader 与 `glyph-box` 两套文字比例 | fixed | `leader.ts:184-204` 的 `leaderTextWidth`/`leaderTextRect` 直接委托 `textWidthMm`/`glyphBox`；`:321-328` 的标号度量共用同一组字形比例；`figure-solver-leader.spec.ts:541-553` | 复核确认，无改动 |
| W4-1b-05 | 移动标注不重跑放置、不校验画布 | open（残余）→ fixed | 画布拒绝已在 `bridge.ts:378-390`；但位置提示在剖视重解里被当成载荷坐标左基线（`section-layout` 原 `centerFromOrigin`），与补丁求解的画布文字原点（`solver/annotation.ts:122,138`）不一致；按锚点移动后也未在重解中落位，且锚点移动会残留旧 `anchorHintMm`。现统一为画布文字图元原点 `common.ts:673-718`，支持锚点目标落位，锚点移动清旧提示 `bridge.ts:416-442`；测试 `figure-solver-providers.spec.ts:423,531,597` 与 `figure-annotation-bridge.spec.ts:319,1029` | 修 `common.ts:673-740`、`solver/annotation.ts:115`、`bridge.ts:416-442`、`section-layout.ts`（移除载荷坐标换算）；加端到端与跨路径用例 |
| W4-1b-06 | Graphviz 失败统一 `layout-invalid` | fixed | `graphviz.ts:35-37,74-80` 把 `GraphvizLayoutRenderError` 映射为 `renderer-not-installed`/`render-failed`/`aborted`，`:84-88` 只把布局解析失败记为 `layout-invalid`；`figure-solver-graphviz.spec.ts:490-507` 断言渲染失败类别与未知错误降级 | 复核确认，无改动 |
| W4-1b-07 | `annotation/artifact` JSDoc 承诺未实现 | open → fixed | 原 `artifact.ts` 的 `@throws PatchedArtifactError` 承诺「旧语义确认未清除」但实现只在 `buildDrawingArtifactV2` 抛 `FigureArtifactError`，且未校验源图存在、`buildApprovedPatchedArtifact` 漏 `SemanticApprovalError`；与当前 JSDoc 不一致 | `artifact.ts:57-66,100-102` 增加源图校验并改正错误分类；`figure-annotation-bridge.spec.ts:662` 覆盖缺失源图、过期确认与非法审批引用 |
| W4-1b-08 | 无显式身份时 6mm 最近标号可能误选 | fixed | `bridge.ts:325-341` 命中半径内多候选不再按最近距离猜而返回 `target-ambiguous`；`figure-annotation-bridge.spec.ts` 的「leaves a positional hint unresolved when two annotations share the hit radius」与「keeps the nearest annotation when several texts compete」覆盖多候选与唯一候选 | 复核确认，无改动 |
| W4-1b-09 | `spec-link` 同标号后者覆盖 | fixed | `spec-link.ts:48-63` 对同图重复标号报 blocking `numeral-duplicate-in-figure`；`figure-annotation-bridge.spec.ts:767` | 复核确认，无改动 |
| W4-1b-10 | `spec-link` 只比首次出现且严格相等 | fixed | `spec-link.ts:77-92,134-148` 收集每个标号全部段落命中并逐处比对（同名同段去重），标号归一后比较；`figure-annotation-bridge.spec.ts:747` 比较后段名称不一致 | 复核确认，无改动 |
| W4-1b-11 | `validate` 不校验覆盖与画布包含 | fixed | `validate.ts:193-325` 计算形状包围盒，`:335-373` 校验锚点完全在画布内、图元至少与画布相交，`:396,415` 接入；`figure-solver.spec.ts:483-506` 覆盖越界锚点、完全越界图元与部分越界放行 | 复核确认，无改动 |

### 2.2 U2 `figure-solver-*` / `figure-annotation-*` 测试轮（7 条）

| 编号 | 发现 | 回源状态 | 证据（当前树） | 本批处理 |
|---|---|---|---|---|
| W4-1b-12 | `positionHint` 无端到端几何断言且旧 `anchorId` 时被忽略 | open → fixed | 原 bridge 用例只断 `ops[0]` 形状；`solver/annotation.ts:115` 在旧目标仍带 `anchorId` 且给出 `positionHintMm` 时误抛 `target-missing`。现修条件并加 bridge→render 端到端用例与直接求解旧锚点用例；断言文字原点与整组平移 | 修 `solver/annotation.ts:115`；`figure-annotation-bridge.spec.ts:319,1309` |
| W4-1b-13 | `positionHint` 参照点两套语义 | open → fixed | 原 `section-layout.ts` 把 `anchorHintMm` 当载荷坐标左基线（`centerFromOrigin`），与补丁求解的画布文字原点 `solver/annotation.ts:122,138` 两套；剖视实验同一提示在重解与补丁求解得到不同坐标。现统一为画布毫米文字图元原点，并记录在 `pdir.ts:182-189`、`contracts.ts:24`；剖视重解与补丁求解跨路径用例断言文字与引线一致 | 修 `common.ts:673-740`、`section-layout.ts`（删除旧换算）；`figure-solver-providers.spec.ts:423,531` |
| W4-1b-14 | 隐式锚点遮挡无用例 | fixed | `annotation-check.ts:296-301` 对未声明 `anchorId` 的遮挡命中记 blocking `leader-target-not-visible`；`figure-annotation-check.spec.ts:263-270` 已断言隐式遮挡的 `status` 与 `targetVisibility: 'occluded'`（Wave 1 修复已覆盖） | 复核确认，无改动 |
| W4-1b-15 | view-target + anchorId 语义分裂 | open → fixed | `bridge.ts:260-263` 原接受 view-target 的锚点提示，`assertOp` 也放行，但 `moveAnnotation` 不更新 view 目标且求解器按无锚点抛错。现 bridge 在 `resolveHint` 对无部件目标的锚点提示记 `anchor-unresolved`，`assertOp` 在 `:361-365` 拒绝并禁止同时给两种目标；`figure-annotation-bridge.spec.ts:983` 覆盖 | 修 `bridge.ts:260-271,358-364`；测试 `figure-annotation-bridge.spec.ts:983` |
| W4-1b-16 | provider 锚点坐标零断言 | open → fixed | 原用例只断锚点数量/可见性/部分 y；加断言后暴露 `section-layout.ts` 锚点未加画布偏移（`anchors.push` 在计算 `offset` 前，输出锚点在画布外）。现偏移锚点 `section-layout.ts:1252`，并给电路、剖视、时序、Graphviz 锚点加绝对坐标断言 | 修 `section-layout.ts:1252-1279`；`figure-solver-providers.spec.ts:347,398,854`、`figure-solver-graphviz.spec.ts:293-302` |
| W4-1b-17 | 坐标只测往返不测绝对方向 | open → fixed | `figure-annotation-coordinates.spec.ts:36-62` 原只断往返；现断言 zoom/pan 后的绝对像素→用户单位→毫米值，以及顺时针 90° 的绝对旋转结果 `(37,5)` → `(74,10)`，再保留往返断言 | 补断言 `figure-annotation-coordinates.spec.ts:36-62` |
| W4-1b-18 | `set-view-name` 同 id 冲突无用例 | open → fixed | 原 `setViewName` 在已有同生成 id 的其他标注时仍追加，产生重复 `annotation id`。现 `bridge.ts:458-466` 校验冲突并在 `assertOp` 与 `setViewName` 两处拒绝；`figure-annotation-bridge.spec.ts:1101` 覆盖同 id 的 `text`、`view-name+figure`、`view-name+other-view` 冲突，`:1069-1097` 覆盖合法再次改名 | 修 `bridge.ts:458-490`；测试 `figure-annotation-bridge.spec.ts:1101` |

## 3. 本批修改范围

源码与契约文档：

- `packages/patent/patent-tools/src/figure/solver/providers/common.ts`：锚点遮挡边界取覆盖锚点的最后一个本部件图元；新增 `applyAnnotationPlacements`，在 `toFigureLayout` 中按画布文字原点提示或目标锚点平移标注图元。
- `packages/patent/patent-tools/src/figure/solver/providers/section.ts`：按 kind 与文本配对标注，过滤已删除标注，生成与布局槽位一致的 `annotationIds`。
- `packages/patent/patent-tools/src/figure/primitives/section-layout.ts`：移除载荷坐标的 `anchorHintMm` 换算；剖视锚点加画布偏移。
- `packages/patent/patent-tools/src/figure/solver/annotation.ts`：目标仍带旧 `anchorId` 且给出 `positionHintMm` 时不再误抛。
- `packages/patent/patent-tools/src/figure/annotation/bridge.ts`：view-target 锚点拒绝、两种移动目标互斥、锚点移动清旧提示、view 目标写提示、`set-view-name` id 冲突拒绝。
- `packages/patent/patent-tools/src/figure/annotation/artifact.ts`：增加源图存在校验并修正 JSDoc 的异常分类（含 `SemanticApprovalError`）。
- `packages/patent/patent-core/src/figure/pdir.ts`、`packages/patent/patent-tools/src/figure/solver/contracts.ts`、`packages/patent/patent-tools/src/figure/contracts/coverage-matrix.md`：`anchorHintMm`/`annotationIds` 语义同步。
- `docs/subsystems/patent-figures.md`、`docs/subsystems/patent-figures.zh.md`、`docs/subsystems/patent-figures.i18n.yaml`：标注桥移动与重解语义同步。

测试：

- `packages/patent/patent-tools/tests/figure-solver-providers.spec.ts`：端点锚点/落点断言、剖视锚点与重排 owner、删除标注重解、位置提示与锚点跨路径一致、不可用锚点失败、无文字/无引线落位、重叠零件遮挡。
- `packages/patent/patent-tools/tests/figure-annotation-bridge.spec.ts`：positionHint 端到端与旧 anchorId、旧锚点残留清理、view-target 锚点与双目标拒绝、view-name id 冲突、缺失源图/过期确认/非法审批引用。
- `packages/patent/patent-tools/tests/figure-annotation-coordinates.spec.ts`：绝对方向与缩放平移断言。
- `packages/patent/patent-tools/tests/figure-solver-graphviz.spec.ts`：Graphviz 锚点绝对坐标断言。

## 4. 剩余范围与已知约束

- W4-1b 18 条已全部闭合，无 deferred 或 not reproducible 条目。
- `solveAnnotationPatch` 与提供方重解都按补丁平移标注组，不重新求解引线避让或碰撞；这与 `solveAnnotationPatch` 的既有契约一致，画布只要求锚点完全在内、图元至少相交（`validate.ts:335-373`），完全在画布外仍拒绝。
- `annotation.anchorHintMm` 的坐标定义为画布毫米文字图元原点；后续若引入新的直绘图型标注，应沿用同一语义。

## 5. 对台账的影响

- `G-W5R1-S2` 的 11 条全部转 fixed（其中 7 条为回源确认既有修复，4 条本批修复；S2-1/S2-5 含残余修复）。
- `G-W5R2-U2` 的 7 条全部转 fixed（1 条回源确认既有修复，6 条本批修复/补测）。
- p2-register §8：已修/已闭合 69 → 87，仍 open 估算 411 → 393。
