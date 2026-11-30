---
kind: upgrade-guide
description: "Figure text-to-path is now on by default when Inkscape and subprocess are available; leader-line numerals declare font-family."
---

# Figure text-to-path is on by default

English | [中文](guide.zh.md)

## Change

`Config.figureTextToPath` now defaults to `true` instead of `false`. When the configuration omits the field, the figure generators wire the text-to-path step only if the host has both an Inkscape executable and the subprocess service; the resulting SVG carries outlines instead of `<text>`. A host without Inkscape keeps `<text>` and generation proceeds, so the default does not turn a missing optional tool into a failure.

An explicit `figureTextToPath: true` keeps the previous fail-loud contract: a missing Inkscape or subprocess service returns `setup_required` with install guidance. An explicit `false` keeps `<text>` and skips the step.

Leader-line numerals now also declare `font-family` on their `<text>` element, using the deployment's resolved DOT font (Config.dotFont or the platform CJK candidate). Omitting the font family keeps the previous output.

Affected: deployments that omitted `figureTextToPath` and relied on SVG output containing `<text>`; byte-for-byte comparisons or render hashes made on a host with Inkscape; non-SVG outputs that went through the SVG chain on such a host.

## Migration

1. To keep `<text>` and skip Inkscape, set `figureTextToPath: false` explicitly.
2. To make output independent of the host, install Inkscape and leave the field omitted, or pin the value in the deployment configuration.
3. Re-record any expected SVG bytes or render hashes produced on a host where the default now outlines text.

Confirm: with the field omitted and Inkscape available, a generated SVG contains no `<text>`; with `figureTextToPath: false` it keeps `<text font-family="…">`; with the field set to `true` and Inkscape missing, generation fails with `setup_required`.
