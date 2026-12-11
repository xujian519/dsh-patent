---
kind: upgrade-guide
description: "The conflicting-application stage now reports confirmed conflicts in `conflicting_application_confirmed` and leaves the caller's candidate list in `conflicting_applications` unchanged."
---

# Conflicting-application results move out of the candidate key

English | [中文](guide.zh.md)

## Change

The `conflicting-application` atom used to write its confirmed list back into `conflicting_applications`, the same state key it reads candidates from. Workflow-run output therefore carried one key whose meaning depended on whether the stage had run, a rewound or retried stage judged only the entries it had already confirmed, and the evidence ledger recorded unvetted candidates as used conflicts.

Now the atom writes `conflicting_application_confirmed` and leaves `conflicting_applications` as the caller supplied it. Affected: clients that read `conflicting_applications` from `patent_workflow_run` results or `patent/workflow-run` session events to get confirmed conflicts, and the evidence ledger, which now builds `CA-n` receipts from `conflicting_application_confirmed`.

Two related stage outcomes changed in the same release. `claim-lint` degrades with `[claim-lint] 答复正文没有「修改后权利要求」段…` instead of linting the whole response body when an answer carries no claims section; it recognizes a `**权利要求全文**` heading. `extract` sets a degradation marker when full-mode output is not a JSON object, keeping the raw text in `extraction_result`. `amendment-basis` now finds the same italic or bold claims heading and stops the section at the next `一、`/`（一）`-style heading, so A33 compares the claims rather than the whole response.

## Migration

1. Where you read confirmed conflicts, read `conflicting_application_confirmed` instead of `conflicting_applications`.
2. Keep supplying candidates in `conflicting_applications`; the stage no longer overwrites that key.
3. If a downstream check or ledger step read `conflicting_applications` for used conflicts, switch it to `conflicting_application_confirmed`; candidates alone no longer produce conflict receipts.
4. Confirm on a rerun of an OA or invalidation workflow: every candidate remains in `conflicting_applications`, the confirmed entries appear under `conflicting_application_confirmed`, and a response without a claims section records `claim_lint` as a degraded step.
