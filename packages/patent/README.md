---
description: "Native port of the Sati patent domain into harness plugins per the [historical migration plan](../../docs/sati-as-dsh-plugins-plan.md): no Sati process and no MCP bridge — the patent engines, tools, rule gates, and knowledge access run as `@deepseek-ai/dsh-patent-*` workspace packages."
kind: "package-group"
---

# patent/ — Sati patent-domain capability family

English | [中文](README.zh.md)

## Summary

The patent group is the native port of the Sati patent domain into harness plugins per the historical `docs/sati-as-dsh-plugins-plan.md`: no Sati process and no MCP bridge — the patent engines, tools, rule gates, and knowledge access run as `@deepseek-ai/dsh-patent-*` workspace packages. The table below maps each package's half, and child READMEs own each package contract.

## Packages

Native port of the Sati patent domain into harness plugins per the [historical migration plan](../../docs/sati-as-dsh-plugins-plan.md): no Sati process and no MCP bridge — the patent engines, tools, rule gates, and knowledge access run as `@deepseek-ai/dsh-patent-*` workspace packages.

| Package | Role | ctx key |
|---|---|---|
| [`patent-data/`](patent-data/README.md) | Patent data access: nuo-patent mapping/search provider + ego-browser subprocess provider. | `patentData` |
| [`patent-knowledge/`](patent-knowledge/README.md) | knowledge.db queries: case-law FTS, legal, wiki cards, knowledge graph + install command. | `patentKnowledge` |
| [`patent-core/`](patent-core/README.md) | Pure patent-domain library: ModelPort, atoms, checker, claim-chart, problem, evidence, reasoning, graph. | — |
| [`patent-core-host/`](patent-core-host/README.md) | Host and persistence adapters for `patent-core`: session cwd, case paths, JSON stores, checkpoints, claim-chart persistence, evidence rules, IPC standards. | — |
| [`patent-case/`](patent-case/README.md) | Portable patent-case protocol, deterministic projection, operation journal, immutable case-package storage, readable-file materialization and local binding reconciliation, rebuildable local index, storage and maintenance classification, explicit local quarantine and clearing, crash-left staging cleanup, primary bootstrap selection, complete local backups, backup activation, and cross-user exchange with return quarantine. | `patentCase` |
| [`patent-case-adoption/`](patent-case-adoption/README.md) | Read-only discovery, classification, adoption preview, and confirmed immutable adoption commits for legacy patent case directories. | — |
| [`patent-case-policy/`](patent-case-policy/README.md) | Managed case Session binding, model and network admission, ordinary file-tool guards, and external-change records. | `patentCasePolicy` |
| [`patent-case-tools/`](patent-case-tools/README.md) | Per-call managed case adapters: scoped workflow artifacts, candidate registration, and host-only writes. | — |
| [`patent-capabilities/`](patent-capabilities/README.md) | Neutral service keys, structural contracts, proof levels, and presentation keys shared by filing, tools, and proof-reporting consumers. | — |
| [`patent-workflow/`](patent-workflow/README.md) | Execution pipeline: workflow/flexible-plan/plantask state machines + HITL approval. | `patentWorkflow` |
| [`patent-tools/`](patent-tools/README.md) | Model-facing patent tool set (search/metadata/legal-status/case-search/draft/render/rule-check/triz-analysis). | (registers on `ctx.tools`) |
| [`patent-teams/`](patent-teams/README.md) | Durable multi-agent teams: captain-led members, dependency-aware tasks, mailbox messaging, shared-task scheduler. | `patentTeams` |
| [`patent-workbench/`](patent-workbench/README.md) | Read-only patent figure workbench Host service: confined case snapshots, immutable media and versions, located issues over Typert Remote. | `patentWorkbench` |
| [`patent-writing/`](patent-writing/README.md) | Managed patent-writing Host service: committed document and PDF material reads, deterministic text analysis, and staged document candidates over the public patent-case contract. | `patentWriting` |
| [`patent-rule/`](patent-rule/README.md) | Rule engine, compliance assets, output gates on `tools/post-execute`. | (policy plugin) |
| [`patent-document/`](patent-document/README.md) | Patent document rendering: templates, brand injection, PDF. | (registers on `ctx.tools`) |
| [`patent-filing/`](patent-filing/README.md) | CNIPA filing assembly: template-derived formatting, structured-content DOCX build, format and content assertions. | (registers on `ctx.tools`) |
| [`patent-deadline/`](patent-deadline/README.md) | Patent deadlines: period arithmetic, delivery dates, holiday roll-forward. | (registers on `ctx.tools`) |
| [`patent-law/`](patent-law/README.md) | Law index and citation checking: reference parsing, the source recorded per entry, the law_verify tool. | (registers on `ctx.tools`) |
| [`patent-fees/`](patent-fees/README.md) | Fee index and pricing: the items a case owes, fee reduction, annual-fee tiers and the surcharge rule, the patent_fees tool. | (registers on `ctx.tools`) |
| [`writing-patterns/`](writing-patterns/README.md) | Writing-pattern corpus, lexical selection, `<writing_skills>` compilation, quality scoring. | (registers on `ctx.tools` + section) |
| [`tool-literature/`](tool-literature/README.md) | Literature connectors: arXiv/OpenAlex/Semantic Scholar/Crossref. | (registers on `ctx.tools`) |
| [`methodology/`](methodology/README.md) | TRIZ 40 principles + 39x39 contradiction matrix. | (section + tool) |

Child READMEs own each package contract.

## Related documentation

- [Patent domain subsystem](../../docs/subsystems/patent.md) — domain model, evidence, and workflow contracts across the family.
