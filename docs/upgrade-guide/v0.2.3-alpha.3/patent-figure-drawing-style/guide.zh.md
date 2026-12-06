---
kind: upgrade-guide
description: "附图线宽、字号与引线默认值从模块常量改为可配置的四层体例。"
---

# 附图体例改为可配置

[English](guide.md) | 中文

## 变更

附图体例现在按四层解析：内置法域基线、图型默认、可选的所级文件、可选的案级文件。内置两层仍来自模块常量。

`Config.figureStyleDir` 指定所级文件目录，缺省为相对工作区根的 `data/figure-styles`。每个目标法域一个文件：`<dir>/cnipa.yml`、`<dir>/pct.yml` 或 `<dir>/uspto.yml`，文件的 `office` 必须与文件名一致。`extends` 指向另一个已知的 `{id, version}`，且必须同法域。缺省目录不存在不算错误；显式配置的目录不可读时体例解析失败。

案级可用 `caseStyleFile` 传入的案级文件覆盖白名单字段；默认案卷布局把它放在 `data/cases/<caseId>/figure/style.yml`，即案卷目录的 `figure/style.yml`。白名单为 `lineWidthsMm`、`fonts`、`hatch`、`leader.labelGapMm`、`leader.toleranceMm`、`leader.clearanceMm`、`leader.pushStepMm`、`leader.pushLimitMm` 与 `sheet.marginsMm`。`floors`、`terminal`、`leader.paperGapMinMm`、`leader.requireLeaderLines` 与 `leader.strategy` 只能所级设置。案级页边距与字高只能收紧所级值。

解析结果带 `id`、`version`、`basis`、继承 `chain`、SHA-256 `digest` 与案级 `overrides`。这些字段成为 artifact 的 `styleRef`；体例变化使旧附图证据失效。

未知字段、未知或循环 `extends`、跨法域父体例、白名单外覆盖、低于所级下限的取值都以 `StyleError` 失败，并点名文件与字段路径。解析器每次解析体例时读取目录；插件加载不预读。

## 迁移

1. 部署级下限继续放在 `figureFontMm`、`figureMinFontMm`、`figureMinCharHeightMm`、`figureMinStrokeWidthMm` 与 `figureMinSheetFillRatio`；它们仍是配置默认值与渲染/复核下限。
2. 把所级偏离写入 `data/figure-styles/<office>.yml`。从内置基线出发，只写变化的叶子：

   ```yaml
   id: firm-cnipa
   version: 1
   basis: Firm drafting standard 2026
   office: cnipa
   lineWidthsMm:
     outline: 0.5
   fonts:
     bodyMm: 3.5
   ```

3. 案级偏离写入 `figure/style.yml`，只列与所级文件不同的叶子。
4. 对每个法域与图型各解析一次确认：两次调用返回相同 `digest`，非法 `extends` 抛 `StyleError`。
5. 回滚：删除 `figureStyleDir` 与案级 `figure/style.yml`，或把 `figureStyleDir` 指向空目录。内置基线与图型默认随即生效。
