---
kind: upgrade-guide
description: "Figure numeral tokens now share one lexicon: digit-leading numerals must be 1–4 plain digits, checking reads letter suffixes and four-digit tokens, and missingRefs becomes a string array."
---

# Figure numeral tokens share one lexicon

English | [中文](guide.zh.md)

## Change

`generate_patent_figure` and its `panels` entries now reject a `numerals` value that starts with a digit but is not 1–4 plain Arabic digits. `1a`, `10-1`, and `1000a` fail with `invalid_tool_input` and name the component; they used to be drawn as given and only warned. Full-width digits are normalized first, so `１０` and `10` are the same numeral.

Letter-prefixed placeholders such as `S101` and `U1` keep their previous behavior: the numeral is drawn as given and the figure-wording check warns that reference numerals must use Arabic digits.

Checking now reads the same lexicon from one module. `extractClaimNumeralRefs` accepts a single letter suffix and four-digit tokens, so a real filing that writes `阀座(1a)` is compared instead of silently skipped. A four-digit number in 1900–2099 that follows date wording such as `申请日(2023)` is treated as a year and excluded.

`check_patent_figure_consistency` reports `missingRefs` as `string[]`. It was `number[]`, so a consumer that compared against numbers must switch to strings; the rendered report text is unchanged.

Affected: callers that pass letter-suffixed numerals, consumers that read `missingRefs` as numbers, and expected outputs that pinned a three-digit-only extraction.

## Migration

1. Replace suffixed numerals such as `1a` with a plain numeral, and give the sub-part its own numeral and leader line.
2. Read `missingRefs` from `check_patent_figure_consistency` as strings; compare with `'20'`, not `20`.
3. Keep `S101` and `U1` placeholders only where the drawing genuinely uses them, and accept the wording warning as before.
4. Re-record expected output that pinned the old extraction or the numeric `missingRefs` array.

Confirm: a call with `numerals: { cpu: '10a' }` fails with `invalid_tool_input`, a call with `numerals: { cpu: '１０' }` records numeral `10`, and a claim text `阀座(1a)` yields `missingRefs: ['1a']` when no figure carries it.
