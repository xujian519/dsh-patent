# patent-figure/submission-spec Specification

## Purpose
Defines how patent figure output complies with submission specifications (page size, resolution, margin, orientation) through configuration and per-call override. These requirements constrain the Graphviz page, dpi, orientation, and margin attributes. The target-office default and document-layer page numbers are separate axes owned by the figure annotation plan.

## Requirements

### Requirement: Submission layout is configurable

The deployment SHALL be able to set page size, resolution, margin, and orientation through configuration, and the renderer SHALL apply them to the figure output.

#### Scenario: A4 portrait at 300 DPI configured

WHEN page size A4, 300 DPI, portrait orientation, and a margin are configured
THEN the emitted diagram declares the corresponding page, size, dpi, and margin attributes.

#### Scenario: Landscape orientation configured

WHEN landscape orientation is configured
THEN the emitted DOT declares `orientation=landscape`.

### Requirement: Per-call override takes precedence

An individual figure-generation call SHALL be able to override the configured page size, resolution, and orientation.

#### Scenario: Call overrides page size

WHEN a figure-generation call passes a page size different from the configured value
THEN the emitted diagram uses the call-provided page size.

#### Scenario: Call overrides resolution

WHEN a figure-generation call passes a resolution different from the configured value
THEN the emitted output is rendered at the call-provided resolution.

#### Scenario: Call overrides margin

WHEN a figure-generation call passes a margin different from the configured value
THEN the emitted diagram uses the call-provided margin.

### Requirement: Unconfigured Graphviz layout attributes are unchanged

When no page, dpi, orientation, or margin parameters are supplied, the emitted Graphviz diagram SHALL contain no layout attributes and match its pre-existing output. This requirement does not constrain the target-office default or document-layer page numbering.

#### Scenario: No parameters, no layout attributes

WHEN figure generation runs with no page, dpi, orientation, or margin specified
THEN the emitted diagram contains no new layout attributes
AND the output matches the pre-existing behavior.

#### Scenario: Target-office default is a separate axis

WHEN figure generation applies its configured target office
THEN submission layout may add a page, caption, and margins for that office
AND those attributes are outside this requirement's unconfigured-behavior guarantee.

### Requirement: Rotation follows the target office's orientation rule

`rotate_deg` SHALL keep clockwise semantics and rotate the drawing about the printable-area centre, for both `generate_patent_figure` and `generate_structure_figure`. Under CNIPA a clockwise 90° turn leaves the top of the drawing on the right while a landscape drawing requires the top at the left (270°), and a 180° turn leaves it upside down; both SHALL return an actionable warning without altering the requested rotation. PCT and USPTO SHALL return no rotation warning.

#### Scenario: CNIPA with a 90° turn

WHEN a CNIPA call passes `rotate_deg: 90`
THEN the sheet is rotated 90° clockwise as requested
AND a warning says the top faces right and asks for 270.

#### Scenario: CNIPA with a 180° turn

WHEN a CNIPA call passes `rotate_deg: 180`
THEN a warning reports that the drawing is upside down.

#### Scenario: Non-CNIPA offices do not warn

WHEN a PCT or USPTO call passes any supported rotation
THEN no rotation warning is returned.

#### Scenario: Structure views rotate too

WHEN `generate_structure_figure` passes `rotate_deg`
THEN every view is placed with that rotation
AND the placed width and height swap for 90 and 270.

### Requirement: Laid-out character height uses the smallest measured font

The submission layout SHALL measure the smallest `font-size` declared by a `<text>` element in the drawing (excluding the caption, legacy page-number, and view-name roles), convert it to millimetres through the viewport, and use the smaller of that value and the declared body font size when reporting `charHeightMm` and `reducedCharHeightMm`. Units without a resolvable absolute length (`em`, `%`, `ex`, `ch`, `rem`) SHALL be skipped. Without any measurable text the declared body font size SHALL be used. When `figureMinCharHeightMm` is configured, the compliance check SHALL apply it to CNIPA as well and use the larger of it and the office's statutory minimum.

#### Scenario: A 9 pt edge label is measured at 9 pt

WHEN a Graphviz drawing declares a 10 pt body font and contains a 9 pt edge label
THEN the laid-out `charHeightMm` is computed from 9 pt, not 10 pt.

#### Scenario: CNIPA internal char-height floor

WHEN `figureMinCharHeightMm` is set and the laid-out char height is below it
THEN a `char-height` warning cites《专利审查指南》第一部分第一章 4.3 and the configured floor
AND without the configuration CNIPA still reports no char-height finding.

#### Scenario: Structure line art uses the same floor

WHEN `generate_structure_figure` lays out a view with `figureMinCharHeightMm` configured
THEN the laid-out view's char height is checked against the same floor
AND a below-floor view returns the same `char-height` warning.

### Requirement: Structure views accept declared centre lines

`generate_structure_figure` SHALL accept `centerlines`, each entry giving a rendered view name and two millimetre endpoints in that view's own SVG frame (the frame of the manifest `bbox`), and SHALL draw them as thin dash-dot lines over the projection. A view name outside the requested `views`, a non-finite endpoint, an endpoint without exactly two coordinates, or coincident endpoints SHALL be rejected as `invalid_tool_input`. The deployment default for hidden-line style SHALL come from `figureHiddenLineStyle` when the call omits `hidden_line_style`.

#### Scenario: Axis centre line is drawn on one view

WHEN a structure figure is generated for `front` and `right` with a centre line for `front`
THEN the `front` SVG contains a `data-dsh-role="centerline"` group with dash-dot segments
AND the `right` SVG is unchanged.

#### Scenario: Invalid centre line is rejected

WHEN a centre line names a view outside `views`, has one coordinate, or repeats its start point as the end point
THEN the tool rejects the call with `invalid_tool_input`.

### Requirement: Delivery review states constraints per patent type and office

`verify_patent_figure` SHALL accept `target_office` and `patent_type` for its delivery review, and every finding SHALL carry `advisory: true` when it is advisory. A raster/photo finding is blocking for a utility model, whose drawings must show the claimed shape and structure, and advisory for an invention. A landscape finding cites the Chinese orientation rule and is blocking for CNIPA (the default) and advisory for the other offices.

#### Scenario: Utility-model photo blocks

WHEN a utility model's SVG contains `<image>` and the delivery review runs
THEN the photo finding carries no `advisory` flag.

#### Scenario: Invention photo is advisory

WHEN an invention's SVG contains `<image>` and the delivery review runs
THEN the photo finding carries `advisory: true`.

#### Scenario: Landscape for a non-CNIPA office is advisory

WHEN a landscape SVG is reviewed with `target_office: "pct"`
THEN the orientation finding is advisory
AND it does not cite the Chinese orientation rule.
