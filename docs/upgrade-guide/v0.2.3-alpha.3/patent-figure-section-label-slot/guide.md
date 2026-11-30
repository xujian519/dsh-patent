---
kind: upgrade-guide
description: "A cross-section part's label is a numeral slot: part names and suffixed numerals are removed from the drawing and reported as warnings."
---

# Cross-section part labels hold numerals only

English | [中文](guide.zh.md)

## Change

`sections.parts[].label` is a numeral slot. The drawing carries only the Arabic numeral at that position; text that is not a plain numeral is removed from the drawing data and reported in `warnings`, naming the part. That covers a part name such as `壳体` and a letter-suffixed numeral such as `12a`, which generation-side numerals reject. Full-width digits are normalized, so `１２` draws `12`.

The removed text no longer reaches the drawing, so an SVG that used to contain a Chinese part name drawn from `label` now contains only the numeral — or no text when the part had no numeral. Put the part name in the numeral table or component list instead. A part that spans several outlines places one numeral through `labels[]`; when two outlines carry the same numeral the warning says how many share it.

Affected: cross-section callers that passed part names to `label`, and expected SVG output that pinned a Chinese text node drawn from that field.

## Migration

1. Move the part name to the numeral table or component list and give the outline its numeral in `label`.
2. For a part spanning several outlines, pass its numeral once through `labels: [{ text, at }]`.
3. Re-record expected SVG that pinned a text node drawn from `label`.

Confirm: `parts: [{ label: "壳体", … }]` emits no `壳体` text and returns a warning naming the part; `label: "12"` draws `12`.
