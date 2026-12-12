---
kind: upgrade-guide
description: "hasNegationContext now reads negation words after the last sentence boundary instead of discarding the whole window at the first boundary."
---

# Negation context stops at the last sentence boundary

English | [中文](guide.zh.md)

## Change

`hasNegationContext()` in `@deepseek-ai/dsh-patent-core` used to return false as soon as the lookback window contained any sentence boundary (period, semicolon, exclamation or question mark, newline, ellipsis, dash). That discarded negation words that sit after the boundary and still govern the match.

It now keeps the text after the last boundary in the window and searches only that part. `甲方案已公开。本发明不构成侵权` is negated; `本方案避免侵权。但需注意侵权风险` still is not. Callers see the same signature and the same return type; only the verdict for text with a boundary in the window can change.

## Migration

1. Re-run any recorded rule-match expectations that cover sentences with a boundary between a negation word and the match; matches that were previously reported without a negation context may now report one.
2. Keep `adjacentWords` for compound prefixes: they are still checked before the boundary rule, so `防窃听` after a period remains an exemption.
