# Attribution-window annotation corpus

English | [中文](README.zh.md)

Annotated mechanical-claim sentences for the attribution window in `src/figure/hierarchy-check.ts`, plus the pre-registered decision rule and measurements for issue #1034.

## Corpus

- 72 sentences: 36 positives (18 short-modifier, 18 long-modifier) and 36 hard negatives (12 claim references, 12 figure or procedural numbers, 12 non-ownership relations).
- `corpus.json` is the source of record. `hierarchy-attribution-corpus.spec.ts` loads it and asserts every number in the tables below.
- The sentences are constructed on 2026-12-07 from common Chinese mechanical-claim wording. No client case text is included. The corpus measures the window's mechanical behavior; it does not estimate how often long modifiers occur in filed claims.
- `edges` is the figure hierarchy declared for the sentence. `attributions` lists the structural ownership pairs the sentence actually asserts; a hard negative has an empty array.

## Annotation rules

- A pair `(parent, child)` is an attribution when the noun phrase carrying `child` is a part of, mounted on, or formed on the component carrying `parent`, directly or through an unstated intermediate component.
- Comparisons, parallelism, contact, relative position, dimensions, material equality, claim references, figure numbers, and procedural numbers are not attributions.
- Both endpoints must appear in `edges`, and `parent` differs from `child`.
- A sentence may assert no attribution, one, or several.

Short positive:

```json
{
  "text": "所述机架1的导轨11上滑动安装有滑座。",
  "edges": [{ "parent": "1", "child": "11" }],
  "attributions": [{ "parent": "1", "child": "11" }]
}
```

Long positive (missed by the 8-character window):

```json
{
  "text": "所述机架1的沿水平方向平行延伸的导轨2上滑动安装有滑块。",
  "edges": [{ "parent": "1", "child": "2" }],
  "attributions": [{ "parent": "1", "child": "2" }]
}
```

Claim-reference hard negative (the numeral pair is not ownership):

```json
{
  "text": "2. 根据权利要求1所述的装置2，其特征在于，所述导轨3的横截面为矩形。",
  "edges": [
    { "parent": "5", "child": "1" },
    { "parent": "5", "child": "2" },
    { "parent": "5", "child": "3" }
  ],
  "attributions": []
}
```

## Pre-registered decision rule

Recorded before the measurement on 2026-12-07:

- Compare the shipped 8-character window with the 40-character window used in the earlier corpus scan.
- Adopt 40 characters only if all three conditions hold:
  1. recall on true attributions rises by at least 20 percentage points;
  2. precision does not fall;
  3. the wider window adds at most 2 false positives across all 72 sentences.
- Otherwise keep 8 characters and record the reason here.

## Results

The matcher is the production `attributionCandidates`, run with the sentence's declared nodes and the tested window. A returned pair is a true positive when it appears in `attributions`, otherwise a false positive. A listed pair the matcher does not return is a false negative. Precision and recall are micro-averaged over all cases.

Re-measured on 2026-12-09 after the claim-reference prefix guard (W2-13): the matcher no longer counts a numeral pair whose parent follows 「权利要求」 as an attribution.

| Window | True positives | False positives | False negatives | Precision | Recall |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8 | 18 | 21 | 18 | 46.2% | 50.0% |
| 40 | 36 | 24 | 0 | 60.0% | 100.0% |

| Category | 8 (TP / FP / FN) | 40 (TP / FP / FN) |
| --- | --- | --- |
| Short-modifier positives | 18 / 0 / 0 | 18 / 0 / 0 |
| Long-modifier positives | 0 / 0 / 18 | 18 / 0 / 0 |
| Claim-reference negatives | 0 / 5 / 0 | 0 / 7 / 0 |
| Figure or procedural negatives | 0 / 4 / 0 | 0 / 5 / 0 |
| Non-ownership negatives | 0 / 12 / 0 | 0 / 12 / 0 |
| Total | 18 / 21 / 18 | 36 / 24 / 0 |

## Decision

Keep the 8-character window. The 40-character window passes the recall and precision conditions but adds 3 false positives, one over the pre-registered cap of 2. Those additions are claim-reference and figure/procedural-reference pairs; they would turn into findings that ask the user to redraw a correct figure or amend a correct claim.

The corpus does prove that the 8-character window misses every constructed long-modifier attribution. It cannot show that this sentence shape is frequent enough in filed claims to accept the extra false positives. The claim-reference prefix guard now removes most claim-number false positives, but a figure/procedural-number guard still needs its own annotated corpus and measurement before a wider window ships.

Reproduce the tables with:

```sh
pnpm vitest run packages/patent/patent-tools/tests/hierarchy-attribution-corpus.spec.ts
```
