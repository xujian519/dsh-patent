# Agent Note: Duplication gate covers the legal domain and cross-domain clones

Status: implemented

English | [中文](2026-10-31-duplication-gate-legal-and-cross-domain.zh.md)

## Problem

The tightened duplication pass scanned one domain per jscpd invocation, and `packages/legal` was not among them. jscpd only compares files inside the roots of one invocation, so a clone whose two files sat in different tightened domains could not be reported at all. The repo-wide 60-token floor hid every pair the issue measured (largest 58 tokens). Legal therefore had no CI signal, and the legal/patent split — two domains that share `patent-core` and `patent-index-asset` — could grow two implementations of one semantic unnoticed.

## Decision

**`packages/legal` joins the tightened domains.** `TIGHTENED_DOMAINS` lists `packages/patent`, `packages/legal`, and `packages/document`. Each still runs as its own jscpd root, so reported paths stay stable.

**A second pass scans all three domains at once.** `crossDomainPairs` keeps only the pairs whose two paths resolve to different `packages/<group>` values. `pnpm run duplication` fails when this pass reports a pair the baseline does not accept, and when an accepted pair stops being reported.

**The baseline separates the two classes.** `scripts/duplication-baseline.json` holds `pairs` and `crossDomainPairs`. `readBaseline` rejects a file that lacks either list: an absent list is a broken baseline, not an empty acceptance list.

**The tightened passes read shared test modules.** Both tightened passes scan every file under `tests/` except per-case suites (`*.spec.ts`, `*.e2e.ts`): a helper, fixture, or harness module is shared code that a second copy silently forks, while a suite repeats the arrangement of the case it covers. The measured difference is large — 1,649 pairs with every test file scanned against 263 with shared test modules only — so the suites stay out and the shared modules are gated.

## Accepted pairs

The same-domain pairs sit in the baseline without per-pair rationale: parallel evaluators, search modules, schema declarations, tool scaffolding, and the shared test modules the tightened passes now read. The 2026-12-29 baseline records 248 same-domain pairs — 240 patent, 6 legal, 2 document — and 14 cross-domain pairs.

The cross-domain pairs are accepted for five reasons:

| Pair | Why accepted |
|---|---|
| `legal-evidence/src/engine.ts` ↔ `patent-core/src/evidence/engine.ts`; `legal-evidence/src/rule-set.ts` ↔ `patent-core/src/evidence/rule-set.ts` | Parallel domain engines. The legal engine judges 关联性/合法性/真实性 while the patent engine adds type-specific dimensions, proof standards, and burden allocation. Sharing a module would make one domain import the other's vocabulary. |
| `legal-evidence/src/tool/evaluate-evidence.ts` ↔ `patent-teams/src/tools.ts`, `patent-tools/src/tool/recognize-chemical-structure.ts`, `tool-literature/src/tool/paper-download.ts` | Tool declaration scaffolding — input schema, description, registration — not domain logic. |
| `legal-knowledge/src/shared/memory-store.ts` ↔ `patent-tools/src/review/report.ts` | A three-branch code-unit string comparator over each domain's own sort keys. |
| `legal-law/src/{baseline,index,verify,tool/law-verify}.ts` ↔ `patent-law/src/{baseline,index,verify,tool/law-verify}.ts` | Mirrored seam scaffolding over different corpora. Legal-law reads a 7,910-file corpus through a manifest and parses only the laws a citation names; patent-law runs a fixed baseline. The shared lines are directory resolution, error construction, and tool registration. |
| `document-deliver/src/tool.ts` ↔ `patent-tools/src/tool/{assemble-patent-figures,build-pdir-figure-artifact,import-cad-source}.ts`; `office-kit/src/outputs.ts` ↔ `patent-core-host/src/persist-utils.ts` | Nested JSON-schema object declarations in tool parameter schemas, and an `ENOENT` predicate over two different stores. |

2026-11-06 update: the `legal-law/src/types.ts` ↔ `patent-core/src/knowledge/article-decision.ts` pair dissolved when the citation decision rule moved to `@deepseek-ai/dsh-law-core` (see the law-core note).

2026-12-29 update: the `legal-law` ↔ `patent-law` `asset-location.ts` and `reference.ts` pairs and the `legal-knowledge` ↔ `patent-knowledge` `install.ts` and `types.ts` pairs dissolved into `@deepseek-ai/dsh-index-asset`, `@deepseek-ai/dsh-law-core`, and `@deepseek-ai/dsh-knowledge-core`.

## Alternatives considered

**Extract shared modules for the legal-law/patent-law mirror.** Rejected: the two seams already diverge in corpus access, verification decisions, and types (427 vs 236 lines in `baseline.ts`, 196 vs 487 in `verify.ts`). A shared package would have to carry both policies, coupling a 7,910-law lazy index to a fixed patent baseline for about 200 lines of scaffolding.

**Add only `packages/legal` and leave the cross-domain pass out.** Rejected: the issue's main finding is that legal↔patent clones are invisible, and the 60-token repo-wide floor cannot see them. Domain-internal coverage alone would not catch a new copy of `patent-law` inside `legal-law`.

**Replace the per-domain passes with the combined three-root pass.** Rejected: one combined invocation omits three patent-internal pairs that the single-root pass reports, so the baseline would go stale on pairs that never changed. The combined pass is used only to classify cross-domain pairs.

**Scan every test file in the tightened pass.** Rejected: per-case suites would add about 1,390 pairs to the baseline, most of them arrangement blocks that the case they belong to owns, and would bury the production clones the gate exists for.

## Consequences

The gate runs one extra jscpd invocation over the three domains; `pnpm run duplication` takes about six seconds locally. A new legal clone, a new legal↔patent clone, and a new clone inside a shared test module now fail CI instead of waiting for review.

The accepted cross-domain pairs are fixed scaffolding. A future change that makes one of them larger will fail the gate and ask for either a smaller clone or an explicit baseline update.
