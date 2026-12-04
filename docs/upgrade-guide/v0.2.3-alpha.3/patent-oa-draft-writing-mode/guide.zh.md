---
kind: upgrade-guide
description: "专利 preset 的 draft 阶段在四条模型链上都注入三条答复写作模式，审查意见答复的修订轮在缺少上一轮权项制品时显式降级。"
---

# 专利撰写阶段获得写作模式，修订轮缺件显式降级

[English](guide.md) | 中文

## 变更

shipped `patent` preset 为 `stagePatterns.draft` 声明了三条答复写作模式（`wp-oa-novelty-separate`、`wp-oa-inventiveness-3step`、`wp-oa-clarity-support`）。`stagePatterns` 只按 stage id 键控，而 `draft` 同时存在于四条模型链——可专利性、审查意见答复、无效、复审——因此每条链的 `draft` 阶段提示词都以 `【本阶段写作模式】` 块结尾，内容由这三条模式编译而来。未声明映射的阶段保持原有提示词字节不变。

审查意见答复的 `draft` 指引同时改了修订轮规则。修订轮现在只认调用方传入的 `oa_previous_claims@digest` 制品引用。有该引用时，草稿须逐处列出修改前文本、修改后文本与原说明书或原权利要求书的记载依据，并给出权利要求 1 全文。没有该引用时，草稿按「本次未修改权利要求」陈述、给出权利要求 1 全文，并在正文末尾单列一行「缺少上一轮交付物，修改事实未核对」；不得据 `claims` 参数的行首编号推断修改，不得猜测上一轮内容，也不得写「删除前次答复中的进一步限定（如有）」这类附条件表述。

draft 提示词增加的篇幅约等于三条模式块——在 `patent_oa_response_v1` 中实测约 7.0k 字符，对照约 2.5k 字符的静态指引——四条链每次 `draft` 调用都会多付相应的输入 token。

## 迁移

1. 固定了 draft 阶段提示词内容或 token 预算的部署需计入追加的块；重新部署 `patent` preset 即可获得。不需要这些模式的部署从其 `writing-patterns` 行删除 `stagePatterns.draft`；schema 要求每阶段 3 到 5 条，只能整项保留或删除，不能只留 1 到 2 条。
2. 传入 `oa_previous_claims@digest` 的调用方保持既有的修改陈述；不传的调用方现在得到显式的缺件降级行，而非附条件的修订表述。
3. 只有在固定了组装后 draft 提示词的录制会话场景才需要重录；由 `patent/model-call` 事件重建的 keyless 回放脚本不受影响——该事件不记录提示词。

确认方式：一次 `patent_oa_response_v1` 运行的 draft 阶段结束时带 `【本阶段写作模式】` 块并列出三条模式 id；不带 `oa_previous_claims@digest` 启动的修订轮包含「缺少上一轮交付物，修改事实未核对」，且没有附条件的修改陈述。
