---
kind: upgrade-guide
description: "显式选择的专利规则层与电学资产在缺失或为空时改为加载失败，不再用更少规则继续运行。"
---

# 显式专利规则层失败关闭

[English](guide.md) | 中文

## 变更

过去 `loadPatentFullRuleSet` 对缺失的生成物或并入规则文件只告警并跳过，`loadRulePack` 与 `additionalRuleDomains` 跳过缺失或为空的领域，`loadElectricalRuleSet` 在电学资产缺失时无警告地返回零规则，因此自定义 `rulesDir` 不完整或领域名拼错的部署仍以更少规则运行。现在 `loadPatentFullRuleSet` 对每个缺失的必需 `nuo-*.yaml` 或手写并入文件抛出 `PatentRuleAssetError`（列出全部缺失文件与候选目录）；清单 domain 与 `additionalRuleDomains` 缺失或为空使加载失败；显式 `patent-electrical` 与领域 scope 在资产或目录没有规则文件时失败；`rule_check` 把这些失败报为 `setup_required`。`RuleOutputGate` 结果携带可选 `assetWarnings` 暴露剩余可选层警告（如缺少 `activation-overrides.yaml`），patent-teams 在规则门禁报告这些警告时把任务门禁判为失败。

## 迁移

1. 使用自定义 `rulesDir` 时恢复完整的随包 `assets/rules/patent/` 文件集，包括全部 `nuo-*.yaml`、`current-law.yaml`、`mady-gap-rules.yaml`、`oa-response-form.yaml`，若使用 `patent-electrical` 还需 `electrical-section-h.yaml`。
2. 修复或移除拼错或为空的清单 `domains` 与 `additionalRuleDomains` 条目；每个声明的层都必须存在并至少加载一条规则。
3. 确认：profile 加载成功，所选 scope 的 `rule_check` 成功，缺失必需层时错误点名文件或层，且规则门禁对必需资产不再报告 `assetWarnings`。
