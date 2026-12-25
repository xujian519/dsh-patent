---
kind: upgrade-guide
description: "Managed filing now requires a rule_check record whose scope covers the patent-drafting rule domains, so records from the default patent scope or without a scope token no longer authorize build_patent_filing."
---

# Managed filing requires a rule_check with a drafting-covering scope

English | [中文](guide.zh.md)

## Change

Managed `build_patent_filing` previously accepted a current input-bound `rule_check` record for the draft text without checking which rule domains that run evaluated. A `rule_check` call that omitted `scope` (the default `patent` scope loads only four general compliance rules), or an older `case.validation` record without a `scope` input reference, therefore satisfied the filing gate while leaving the drafting rules unchecked. The gate now also requires the record's input references to carry the `patent-drafting` scope token, which `rule_check` adds for `patent-drafting` and for every scope that evaluates all drafting rule domains: `patent-full`, the domain scopes (`patent-electrical`, `patent-mechanical`, `patent-chemical`, `patent-software`, `patent-medical`, `patent-legal`), and the answer, invalidation, and reexamination case scopes. The default `patent` scope and `pack` do not qualify.

Dual-input rules are judged by their declared domain. Built-in office-action response rules (`PR-OA-008`, `PR-OA-009`) belong to `patent_oa_response`, outside the drafting domains, so a run that lists them in `dualInputSkipped` — with or without `dualInputNoticeIssue` — remains `passed` for a scope that covers the drafting domains. A skipped dual-input rule whose domain is in the drafting set is recorded as `not_assessed` with `dual-input-unassessed`.

## Migration

1. For each managed draft that will be filed, run `rule_check` on the draft's exact full text with `scope: "patent-drafting"` (or another scope listed above, such as the role's domain scope), then run `law_verify` on the same text.
2. Do not reuse `case.validation` records created before this change or records from calls that omitted `scope`; re-run both checks on the current draft instead.
3. Confirm: a `build_patent_filing` that failed with `DEPENDENCY_STALE` naming `rule_check` succeeds after the two re-runs, while a filing that still relies on the default `patent` scope stays denied.
