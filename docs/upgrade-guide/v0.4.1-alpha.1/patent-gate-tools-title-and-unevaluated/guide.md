---
kind: upgrade-guide
description: "rule_check now fails when no rule is evaluable, adds unevaluated for dual-input-only runs, and domain_check accepts title and marks advertising items manual without their inputs."
---

# Patent gate tools fail closed when inputs are missing

English | [中文](guide.zh.md)

## Change

`rule_check` previously returned success with `blocked: false` and rendered “无违规” when scope or domain filtering left no evaluable rule, and when a scope contained only skipped dual-input rules without a parsed notice. It now throws `PatentToolError` with code `invalid_tool_input` when zero rules apply to the scope. When only dual-input rules apply and none was evaluated, the result carries `unevaluated: true` and renders “未评估” instead of “无违规”; callers must not read that result as passing.

`domain_check` adds an optional `title` input and rule-level dependencies for advertising rules: `commercial-language` needs `claims`, `abstract_commercial_advertising` needs `abstract`, and `title_prohibited_word` needs `title`. When an input is missing, the affected checklist item (including `MECH-DC-004` and `SOFT-DC-004`) is `manual` with a reason naming the missing input and unexecuted rules; it no longer passes merely because those rules found nothing.

## Migration

1. Update scripts and model prompts that call `rule_check` to treat a thrown `invalid_tool_input` error as a configuration problem: check `scope`, rule domain, and rule assets instead of retrying the same input.
2. When handling a `rule_check` result, check `unevaluated === true` (and the rendered “未评估”) before treating an empty `violations` list as clean; provide `notice` to evaluate dual-input rules.
3. Pass `title` (along with `claims` and `abstract`) to `domain_check` when those parts of the application are available, and review every `manual` item with its reason.
4. Confirm: a scope with no evaluable rules raises the error; a notice-bearing dual-input run reports evaluated or skipped rules rather than `unevaluated`; a `domain_check` run with full inputs can pass `MECH-DC-004` and `SOFT-DC-004`, while omitting `title` reports them manual with “未执行规则：title_prohibited_word”.
