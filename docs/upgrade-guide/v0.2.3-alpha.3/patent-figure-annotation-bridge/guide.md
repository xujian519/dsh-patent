---
kind: upgrade-guide
description: "Figure annotations gain a restricted patch contract, reversible coordinate conversion, re-solving, and mandatory reapproval."
---

# Figure annotation bridge

English | [中文](guide.zh.md)

## Change

The `./figure` entry now exports an annotation bridge. `createCoordinateSpace` converts annotator surface pixels to SVG user units and then to millimetres; `zoom`, `panPx`, and quarter-turn rotations are reversible. `bridgeAnnotationHints` turns pixel hints into an `AnnotationPatch` bound to one `artifactRef` and `artifactDigest`; the patch always carries an `unresolved` array.

A patch has four operations: `move-annotation`, `relabel`, `remove-numeral`, and `set-view-name`. A move keeps the target component and view unchanged, and rejects an anchor from another view, another component, or an occluded anchor. New figures, added or removed components, and changed ownership are outside the patch and return to planning and semantic approval. `assertAnnotationPatch` rejects a stale ref, a duplicate operation, an unknown target, or a narrow-mode move or removal.

`solveAnnotationPatch` keeps every non-annotation element identical and only translates or removes the patched annotation group. `renderAnnotatedFigure` serializes the new PDIR-G; it does not edit the old SVG. The old semantic confirmation is cleared. Narrow mode accepts only `relabel` and `set-view-name`, makes no geometry-stability promise, and reports `deliveryReceiptEligible: false`.

`buildPatchedDrawingArtifact` produces a new artifact with new checked and delivered SVG hashes. `buildApprovedPatchedArtifact` requires a fresh `figure-semantic` receipt. A previous `figure-delivery` receipt fails because the artifact digest, case semantic digest, and SVG hash all changed.

`findSpecLinkFindings` reports missing numerals, extra numerals, name mismatches, and a missing figure reference with a `章节#段落` locator. It returns findings only and never rewrites the specification.

## Migration

1. Existing tools are unchanged: no generation tool writes annotation patches, and the old annotation tool path remains available.
2. To apply a patch, read a v2 artifact and its `geometryContent`, resolve the style whose digest equals `styleRef.digest`, then call `bridgeAnnotationHints`, `assertAnnotationPatch`, `renderAnnotatedFigure`, and `buildPatchedDrawingArtifact` in that order.
3. Store the new PDIR-G and SVG as content-addressed evidence before building the artifact; `geometryContent.sha256` and `deliveredSvgSha256` must match the bytes.
4. Reissue both approvals. The old `figure-semantic` confirmation is cleared; the old `figure-delivery` receipt binds the old digests and fails verification.
5. Keep narrow mode for demos. It accepts only text and view-name changes and never produces a formal delivery receipt.
6. Treat specification findings as suggestions. A person confirms or edits the specification; the system does not write it.

Confirm: a moved numeral keeps its text and target component, every other PDIR-G element is byte-identical, the new artifact ref differs, and a receipt for the old artifact reports `digest-mismatch`.
