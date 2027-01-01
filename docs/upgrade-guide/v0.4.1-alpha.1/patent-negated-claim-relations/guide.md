---
kind: upgrade-guide
description: "deriveClaimBindings no longer turns negated claim relations into positive case-relation bindings."
---

# Negated claim relations are not positive bindings

English | [中文](guide.zh.md)

## Change

`deriveClaimBindings` now detects local negation before a relation verb and skips generating a positive `CaseClaimRelationBinding` for negated clauses, including single negators (`不连接`, `未驱动`, `不相邻`, `不得连接`), modal forms (`不能`, `无法`, `不再`, `无需`, `不允许`, `未曾`), adverbs (`不直接电连接`), and connector forms (`不与壳体连接`). Double negation such as `并非不连接` and `不得不连接` remains positive, and names containing negation characters such as `不锈钢`, `无缝管`, and `无线模块` are masked so they are not read as negation. Figure numeral extraction strips more leading negation prefixes (`无法`, `不能直接`) before a relation verb. Persisted `case.claimBindings` and recomputed `claimRelationCheck` reports therefore no longer require figure edges for relations a claim denies.

## Migration

1. Recompute figure acceptance files and persisted `case.claimBindings` created from claims with negated relations; old records may contain positive bindings that are now absent.
2. Update fixtures that expected a negated clause to produce a relation binding or a missing-relation finding.
3. Confirm a negated clause produces no relation binding and raises no missing-edge finding, while a positive clause still produces its binding and fails when the figure lacks the edge.
