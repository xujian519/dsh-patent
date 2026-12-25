---
kind: upgrade-guide
description: "Claim-reference parsing now accepts only safe positive integers, reports unsafe-range defects, and expands ranges with a bounded iteration count."
---

# Claim references require safe positive integers

English | [中文](guide.zh.md)

## Change

Claim-reference parsing, claim-lint, claim-chart derivation, and line-start claim numbering now parse decimal numbers as safe positive integers before any numeric comparison or range expansion. A range whose endpoints are above `Number.MAX_SAFE_INTEGER`, non-finite, zero, or otherwise unrepresentable no longer rounds into another claim number or spins in a range loop. Unsafe endpoints are omitted from `refersTo` while any safe endpoint is retained, and the expression records `{ kind: 'unsafe-range', raw }` in `referenceDefects`.

`ClaimReferenceDefect` gains the `unsafe-range` variant, claim-chart output schemas accept it as a `reference-range` problem, and `claim_lint` reports an error saying the number is outside the safely representable range. Unsafe line-start numbers are treated as non-claim text, and unsafe cross-references are omitted. Valid references and legal ranges (span up to 1000) keep their previous expansion and defects.

## Migration

1. Valid claim references and valid ranges need no change.
2. Consumers that exhaustively switch on `ClaimReferenceDefect.kind` or validate `claim-chart` JSON must handle `unsafe-range`.
3. If a produced claim text uses an oversized number, correct it to the intended claim number; the parser now reports the defect instead of expanding or hanging.
