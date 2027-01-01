---
kind: upgrade-guide
description: "Equivalence verification now requires all three similarity elements and no inventive effort as a conjunction, and risk scoring counts only fully satisfied triplets."
---

# Equivalence requires every statutory element

English | [中文](guide.zh.md)

## Change

Previously `findEquivalenceContradictions` reported a contradiction only when means, function, and effect were all denied, so a triplet marking equivalence while any one of the three was different passed validation, and `scoreInfringement` counted the element as equivalent whenever `isEquivalent` was true. Now all requirements are checked as a conjunction: same means, same function, same effect, and no inventive effort. Any failed means/function/effect requirement produces a `doe-without-common-element` contradiction whose detail names the failed elements; `scoreInfringement` uses the same predicate, so a triplet with any failed requirement or `inventiveEffortRequired: true` never counts toward equivalent coverage.

## Migration

1. Review stored or generated equivalence records: records that claim equivalence while any basic requirement is false now produce contradictions and no longer raise the coverage ratio or risk level.
2. Update callers or tests that expected only the all-three-false case to report a contradiction or expected partial requirement failures to count as verified coverage.
3. Confirm that only triplets with all three similarities true and inventive effort false count as equivalent, while each partial failure is reported with the specific failed element names.
