---
kind: upgrade-guide
description: "A directly drawn figure with `view_name` now carries that name above the drawing area, so its SVG is taller and may be wider than before."
---

# `view_name` is drawn above the drawing area

English | [中文](guide.zh.md)

## Change

`generate_patent_figure` used `view_name` only for the SVG document title and the figure-description sentence. A directly drawn figure — a cross-section, a circuit layout, a structured view — now also draws the name as one centred text line above the drawing area, carrying `data-dsh-role="view-name"`.

The canvas grows by that header: the height gains the font size plus half of it as the gap, and the width grows if the name is wider than the drawing. The drawing itself is unchanged, only shifted down and centred. A blank `view_name` still adds no text.

Affected: callers that pass `view_name` and compare generated SVG against expected output, against page-fill ratios, or against the position of drawn geometry.

## Migration

1. Re-record expected SVG produced with `view_name`: the new output has the `view-name` text node and a `<g transform>` that shifts the former body down and right.
2. To keep the previous figure with no in-figure text, omit `view_name` or pass a blank string; the document title then falls back to the figure type.
3. Leave delivery review alone: it already exempts `view-name` text from the required-wording and ink-extent checks.

Confirm: a cross-section generated with `view_name: "A-A"` contains one `<text … data-dsh-role="view-name">A-A</text>` above the drawing; the same call without `view_name` contains none.
