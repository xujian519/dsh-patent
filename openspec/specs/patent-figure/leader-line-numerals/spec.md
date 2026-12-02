# patent-figure/leader-line-numerals Specification

## Purpose
Defines how block and hierarchy patent figures render reference numerals as a numeral with a leader line pointing to the component, how this can be disabled, and how non-vector output reports the limitation instead of silently dropping it.

## Requirements

### Requirement: Leader-line numerals are the default for block and hierarchy figures

Block diagrams and component hierarchy figures SHALL render reference numerals as a numeral placed outside the component connected by a leader line, by default, when producing vector output.

#### Scenario: Block diagram renders leader-line numerals

WHEN a block diagram is generated in SVG format without disabling leader lines
THEN the output contains a leader-line segment and an associated numeral labeled outside the component
AND the component label carries no embedded `(NN)` suffix, so each numeral appears exactly once.

#### Scenario: Hierarchy figure renders leader-line numerals

WHEN a component hierarchy is generated in SVG format
THEN its reference numerals are rendered with leader lines pointing to each component.

### Requirement: Diagonal leaders are preferred and angle problems are reported

Leader-line placement SHALL try 45° diagonal anchors before orthogonal anchors at each push step by default, and SHALL fall back to orthogonal anchors only when every diagonal position is occupied. A deployment MAY select `orthogonal-first` to keep the historical order. The render check SHALL report a leader within 15° of horizontal or vertical, or within 3° of another line no more than 3 mm away, as an advisory `leader-angle` finding.

#### Scenario: Unobstructed node gets a diagonal leader

WHEN a block diagram node has free space on a diagonal side
THEN its numeral is connected by a leader whose direction is at least 15° away from horizontal and vertical
AND the result carries no orthogonal-fallback warning.

#### Scenario: Orthogonal fallback is reported

WHEN every diagonal position around a node is occupied
AND an orthogonal position is free
THEN the numeral uses an orthogonal leader
AND the result carries one summary warning that the node fell back to an orthogonal leader.

#### Scenario: Near-axis or near-parallel leader is advisory

WHEN a leader runs within 15° of horizontal or vertical, or within 3° of a nearby drawn line
THEN `verify_patent_figure` reports `leader-angle` with `advisory: true`
AND the finding does not block delivery.

### Requirement: Leader-line numerals declare the drawing font

A leader-line numeral's `<text>` element SHALL declare the deployment's resolved DOT font as `font-family` when the generator resolves one, so the numeral does not fall back to an unrelated reader font. Omitting the font family SHALL preserve the historical output.

#### Scenario: Resolved font reaches the numeral

WHEN a block diagram is generated with a resolved DOT font of `PingFang SC`
THEN the leader-line numeral's `<text>` carries `font-family="PingFang SC"`
AND the component labels and geometry are unchanged.

### Requirement: Leaders leave hatching clear

A cross-section SHALL drop hatch segments within `figureLeaderClearanceMm` (default 0.5 mm) of any leader after all leaders are placed, because section lines SHALL not obstruct the clear recognition of reference lines (Guidelines Part I Chapter 1 §4.3). The render check SHALL report a leader that crosses a hatch line, or runs within 3 mm of and near-parallel to one, as an advisory `leader-over-hatch` finding, using the same hatch recognition as the adjacent-part check. Hatching that obstructs a main outline other than a leader SHALL stay a manual delivery-review item; the automatic check does not report it.

#### Scenario: Generation clears the leader corridor

WHEN a cross-section has a part label whose leader crosses the 45° hatching
THEN every drawn hatch segment stays at least the configured clearance away from that leader
AND setting the clearance to 0 keeps the historical hatching.

#### Scenario: Review reports a leader over hatching

WHEN an SVG has a leader crossing a recognised hatch line, or near-parallel to one within 3 mm
THEN `verify_patent_figure` reports `leader-over-hatch` with `advisory: true`
AND the finding does not block delivery.

### Requirement: Cross-section view names are drawn above the view

When a direct-draw figure is given an explicit `view_name`, the figure SHALL draw it centred above the drawing area as `<text data-dsh-role="view-name">`, and the canvas SHALL widen when the text is wider than the drawing. Omitting or blanking `view_name` SHALL add no in-figure text. Delivery review SHALL treat that role as a necessary word and keep it out of the wording check.

#### Scenario: View name appears above the drawing

WHEN a cross-section is generated with `view_name` set to `A-A`
THEN the SVG contains `data-dsh-role="view-name"` with the text `A-A` above the drawing area
AND the drawing is translated below the view name without changing its geometry.

#### Scenario: View name is not an annotation

WHEN the delivery review sees a `data-dsh-role="view-name"` text element
THEN it raises no `figure-wording` finding for that text.

### Requirement: Flowchart numerals keep embedded prefixes

Flowchart figures SHALL keep their conventional numeral prefix inside the step label.

#### Scenario: Flowchart unaffected by leader-line default

WHEN a flowchart is generated
THEN each step label retains its `NNN. ` prefix in place
AND no leader-line behavior is applied.

### Requirement: Leader-line numerals can be disabled

A caller SHALL be able to opt out of leader-line numerals and fall back to embedded numerals.

#### Scenario: Disabled for a block diagram

WHEN a block diagram is generated with leader lines disabled
THEN the reference numeral is embedded in the component label
AND no leader-line segment is emitted.

### Requirement: Reference annotation supports both placements

The existing SVG reference-annotation tool SHALL keep its inline placement by default and offer leader-line placement on request.

#### Scenario: Inline placement by default

WHEN references are appended to an existing SVG without requesting leader lines
THEN each matched text keeps the appended ` (NN)` suffix inline
AND no leader-line segment is emitted.

#### Scenario: Leader-line placement requested

WHEN references are appended to an existing SVG with leader lines requested
THEN the numerals are placed outside the matched text connected by leader lines
AND unmatched references are reported as warnings.

### Requirement: Non-vector output reports limitation

When leader-line numerals are requested but the output format cannot represent them, the call SHALL surface an informative warning and continue.

#### Scenario: PNG with leader lines enabled

WHEN a block diagram is generated in PNG format with leader lines enabled
THEN a warning is returned noting leader lines apply only to vector output
AND the PNG artifact is still produced.

### Requirement: Reference numerals share one lexicon

Generation and checking SHALL read reference-numeral tokens from one definition. A numeral that starts with a digit is 1–4 Arabic digits; a single letter suffix exists only for reading real filings, not for authoring.

#### Scenario: Suffixed numeral rejected at generation

WHEN `numerals` carries a value that starts with a digit but is not 1–4 plain digits, such as `1a` or `10-1`
THEN the tool fails with `invalid_tool_input` and names the offending component
AND no figure file is written.

#### Scenario: Letter-prefixed numeral still accepted with a warning

WHEN `numerals` carries a letter-prefixed placeholder such as `S101`
THEN the numeral is drawn as given
AND the figure-wording check warns that reference numerals must use Arabic digits.

#### Scenario: Real-world suffixed numeral is extracted for cross-figure checks

WHEN the claims or description reference a numeral with a letter suffix, such as `阀座(1a)`
THEN that token is extracted instead of skipped
AND a token absent from every figure is reported as missing rather than silently dropped.

#### Scenario: Four-digit numerals participate, date-context years do not

WHEN the referenced numeral has four digits
THEN it participates in cross-figure comparison
AND a four-digit number in the 1900–2099 range that follows date wording such as `申请日(2023)` is treated as a year, not as a reference numeral.

### Requirement: Section-diagram part labels are numeral slots

A cross-section part's `label` SHALL carry a reference numeral only. The drawing SHALL NOT render any other text from that field: text that is not a plain numeral, including a part name or a letter-suffixed numeral such as `12a`, is removed from the drawing data and reported in `warnings` with the part position. A part name belongs in the numeral table or component list; a part spanning several outlines places its single numeral through `labels[]`.

#### Scenario: Part name stays off the sheet

WHEN a cross-section passes `label: "壳体"`
THEN the emitted SVG contains no `壳体` text
AND the warning names the part and points at the numeral table and `labels[]`.

#### Scenario: Full-width numeral is normalized

WHEN a part passes `label: "１２"`
THEN the sheet carries `12`.

#### Scenario: Repeated numeral across outlines

WHEN two outlines carry the same numeral
THEN a warning reports how many outlines share it
AND suggests `labels[]` for one placement.
