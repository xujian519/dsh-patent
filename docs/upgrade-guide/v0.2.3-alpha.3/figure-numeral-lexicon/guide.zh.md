---
kind: upgrade-guide
description: "附图标记改为共用一套词法：数字开头的标号必须是 1–4 位纯数字，检查侧识别字母后缀与四位标号，missingRefs 变成字符串数组。"
---

# 附图标记共用一套词法

[English](guide.md) | 中文

## 变更

`generate_patent_figure` 及其 `panels` 子图不再接受「以数字开头但不是 1–4 位纯阿拉伯数字」的 `numerals` 值。`1a`、`10-1`、`1000a` 报 `invalid_tool_input` 并点名具体组件；此前这类值照常标注，只给一条警告。全角数字先归一，`１０` 与 `10` 是同一个标号。

字母前缀的占位标号（如 `S101`、`U1`）行为不变：按原样标注，由图面用语检查提示「附图标记应当使用阿拉伯数字」。

检查侧改读同一份词法。`extractClaimNumeralRefs` 接受单个字母后缀与四位标号，真实申请文件里的 `阀座(1a)` 因此进入比对，而不是被静默跳过。四位数字若落在 1900–2099 且前文是 `申请日` 这类日期语境，按年份处理并排除。

`check_patent_figure_consistency` 的 `missingRefs` 改为 `string[]`。原先是 `number[]`，按数字比较的调用方要改用字符串；渲染出的报告文本不变。

影响范围：传带字母后缀标号的调用方、把 `missingRefs` 当数字读的消费方，以及钉住旧抽取口径的预期输出。

## 迁移

1. 把 `1a` 这类后缀标号改为纯数字标号，子部件单独给号并单独配引线。
2. 把 `check_patent_figure_consistency` 的 `missingRefs` 按字符串读取，与 `'20'` 比较而不是 `20`。
3. `S101`、`U1` 占位标号只在图面确实这样画时保留，并继续接受那条用语警告。
4. 重新录制钉住旧抽取口径或数字型 `missingRefs` 的预期输出。

确认：`numerals: { cpu: '10a' }` 报 `invalid_tool_input`；`numerals: { cpu: '１０' }` 记下标号 `10`；权利要求写 `阀座(1a)` 而图中没有该号时，`missingRefs` 为 `['1a']`。
