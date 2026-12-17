import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { GeneratePatentFigureInput } from '../src/tool/figure-input.ts'
import type {
  BlockDiagramBlock,
  BlockDiagramConnection,
  FlowchartStep,
  HierarchyNode,
  StateNode,
  StateTransition,
} from '../src/figure/dot-builder.ts'
import type {
  AppearanceFigureJson,
  CircuitFigureJson,
  PlotFigureJson,
  SectionFigureJson,
  SequenceFigureJson,
} from '../src/figure/vector-figure-build.ts'

/** 覆盖矩阵的机械门禁：每个现行输入字段有目标、默认值与顺序策略。 */

type CircuitComponentJson = CircuitFigureJson['components'][number]
type CircuitConnectionJson = CircuitFigureJson['connections'][number]
type PlotSeriesJson = PlotFigureJson['series'][number]
type SectionPartJson = SectionFigureJson['parts'][number]
type SectionSourceJson = NonNullable<SectionFigureJson['source']>
type SectionLabelJson = NonNullable<SectionFigureJson['labels']>[number]
type SectionCuttingMarkJson = NonNullable<SectionFigureJson['cutting_marks']>[number]
type SectionBreakLineJson = NonNullable<SectionFigureJson['break_lines']>[number]
type SectionRelationJson = NonNullable<SectionFigureJson['relations']>[number]
type SequenceParticipantJson = SequenceFigureJson['participants'][number]
type SequenceMessageJson = SequenceFigureJson['messages'][number]
type AppearanceViewJson = AppearanceFigureJson['views'][number]
type AppearanceExtraJson = NonNullable<AppearanceFigureJson['extras']>[number]
type FlowchartNextObject = Extract<FlowchartStep['next'][number], { id: string }>

const TOP_LEVEL_KEYS = ([
  'figure_type', 'steps', 'states', 'transitions', 'circuit', 'plot', 'sections', 'sequence',
  'appearance_views', 'blocks', 'connections', 'tree', 'template', 'dot', 'panels', 'case_id',
  'figure_number', 'invention_name', 'view_name', 'numerals', 'numeral_start', 'numeral_step',
  'figure_family', 'style', 'filename', 'format', 'engine', 'page_size', 'orient', 'dpi', 'margin',
  'leader_lines', 'target_office', 'figure_count', 'sheet_index', 'sheet_total', 'sheet_number',
  'caption', 'abstract_figure', 'fit_to_page', 'caption_font_mm', 'caption_gap_mm', 'sheet_font_mm',
  'rotate_deg', 'require_explicit_hatch', 'require_cutting_marks', 'persist_index', 'export_dxf', 'reuse',
] as const) satisfies readonly (keyof GeneratePatentFigureInput)[]
type MissingTopLevel = Exclude<keyof GeneratePatentFigureInput, typeof TOP_LEVEL_KEYS[number]>
const topLevelComplete: MissingTopLevel extends never ? true : never = true

const FLOWCHART_KEYS = ['id', 'label', 'shape', 'next'] as const satisfies readonly (keyof FlowchartStep)[]
const FLOWCHART_NEXT_KEYS = ['id', 'label'] as const satisfies readonly (keyof FlowchartNextObject)[]
const STATE_KEYS = ['id', 'label', 'kind'] as const satisfies readonly (keyof StateNode)[]
const TRANSITION_KEYS = ['from', 'to', 'label'] as const satisfies readonly (keyof StateTransition)[]
const BLOCK_KEYS = ['id', 'label', 'type'] as const satisfies readonly (keyof BlockDiagramBlock)[]
const CONNECTION_KEYS = ['from', 'to', 'label', 'kind'] as const satisfies readonly (keyof BlockDiagramConnection)[]
const TREE_KEYS = ['id', 'label', 'children'] as const satisfies readonly (keyof HierarchyNode)[]
const CIRCUIT_KEYS = (['components', 'connections', 'cell_width_mm', 'cell_height_mm'] as const) satisfies readonly (keyof CircuitFigureJson)[]
const CIRCUIT_COMPONENT_KEYS = (['id', 'kind', 'label', 'col', 'row'] as const) satisfies readonly (keyof CircuitComponentJson)[]
const CIRCUIT_CONNECTION_KEYS = ['from', 'to', 'label'] as const satisfies readonly (keyof CircuitConnectionJson)[]
const PLOT_KEYS = ([
  'series', 'x_label', 'y_label', 'x_unit', 'y_unit', 'x_range', 'y_range',
  'tick_count', 'show_grid', 'width_mm', 'height_mm',
] as const) satisfies readonly (keyof PlotFigureJson)[]
const PLOT_SERIES_KEYS = ['name', 'points', 'marker'] as const satisfies readonly (keyof PlotSeriesJson)[]
const SECTION_KEYS = ([
  'outline', 'parts', 'source', 'relations', 'labels', 'centerlines', 'cutting_marks', 'break_lines',
  'label_font_size_mm', 'stroke_width_mm', 'thin_stroke_width_mm', 'padding_mm',
] as const) satisfies readonly (keyof SectionFigureJson)[]
const SECTION_PART_KEYS = (['label', 'part_group', 'outline', 'anchor', 'holes', 'hatch_segments', 'hatch', 'stroke_width_mm'] as const) satisfies readonly (keyof SectionPartJson)[]
const SECTION_SOURCE_KEYS = (['model_path', 'plane', 'scale', 'part_size_mm'] as const) satisfies readonly (keyof SectionSourceJson)[]
const SECTION_PLANE_KEYS = (['origin', 'normal', 'reference'] as const) satisfies readonly (keyof SectionSourceJson['plane'])[]
const SECTION_LABEL_KEYS = ['text', 'at', 'from'] as const satisfies readonly (keyof SectionLabelJson)[]
const SECTION_MARK_KEYS = ['id', 'from', 'to', 'arrow'] as const satisfies readonly (keyof SectionCuttingMarkJson)[]
const SECTION_BREAK_KEYS = (['from', 'to', 'style', 'amplitude_mm', 'teeth'] as const) satisfies readonly (keyof SectionBreakLineJson)[]
const SECTION_RELATION_KEYS = (['from', 'to', 'kind', 'direction', 'label'] as const) satisfies readonly (keyof SectionRelationJson)[]
const SEQUENCE_KEYS = (['participants', 'messages', 'box_width_mm', 'message_spacing_mm', 'padding_mm'] as const) satisfies readonly (keyof SequenceFigureJson)[]
const SEQUENCE_PARTICIPANT_KEYS = ['id', 'label'] as const satisfies readonly (keyof SequenceParticipantJson)[]
const SEQUENCE_MESSAGE_KEYS = (['from', 'to', 'label', 'kind', 'activate'] as const) satisfies readonly (keyof SequenceMessageJson)[]
const APPEARANCE_KEYS = (['views', 'extras', 'cell_mm', 'caption_gap_mm', 'caption_font_mm', 'padding_mm', 'first_angle'] as const) satisfies readonly (keyof AppearanceFigureJson)[]
const APPEARANCE_VIEW_KEYS = (['name', 'body', 'width_mm', 'height_mm', 'note'] as const) satisfies readonly (keyof AppearanceViewJson)[]
const APPEARANCE_EXTRA_KEYS = (['name', 'body', 'width_mm', 'height_mm'] as const) satisfies readonly (keyof AppearanceExtraJson)[]

const MATRIX = readFileSync(new URL('../src/figure/contracts/coverage-matrix.md', import.meta.url), 'utf8')

type MatrixRow = {
  readonly field: string
  readonly target: string
  readonly defaultValue: string
  readonly order: string
  readonly note: string
}

const ROWS: readonly MatrixRow[] = MATRIX.split('\n')
  .map(line => /^\| `([^`]+)` \| (.*?) \| (.*?) \| (.*?) \| (.*?) \|$/.exec(line))
  .filter((match): match is RegExpExecArray => match !== null)
  .map(match => ({
    field: match[1] as string,
    target: (match[2] as string).trim().replace(/^`|`$/g, ''),
    defaultValue: (match[3] as string).trim().replace(/^`|`$/g, ''),
    order: (match[4] as string).trim().replace(/^`|`$/g, ''),
    note: (match[5] as string).trim(),
  }))

const FIELDS = new Set(ROWS.map(row => row.field))

/** 字段本身或其子路径已登记。 */
function mapped(path: string): boolean {
  return FIELDS.has(path)
    || [...FIELDS].some(field => field.startsWith(`${path}.`) || field.startsWith(`${path}[].`))
}

/** 断言一组键在给定前缀下都有矩阵行。 */
function expectKeys(prefix: string, keys: readonly string[]): void {
  for (const key of keys) {
    const path = prefix === '' ? key : `${prefix}.${key}`
    expect(mapped(path), `${path} 缺少覆盖矩阵行`).toBe(true)
  }
}

describe('附图输入覆盖矩阵', () => {
  it('covers every top-level input key', () => {
    expect(topLevelComplete).toBe(true)
    expectKeys('', TOP_LEVEL_KEYS)
  })

  it('covers every drawing-type field', () => {
    expectKeys('steps[]', FLOWCHART_KEYS)
    expectKeys('steps[].next[]', FLOWCHART_NEXT_KEYS)
    expectKeys('states[]', STATE_KEYS)
    expectKeys('transitions[]', TRANSITION_KEYS)
    expectKeys('blocks[]', BLOCK_KEYS)
    expectKeys('connections[]', CONNECTION_KEYS)
    expectKeys('tree[]', TREE_KEYS)
    expectKeys('circuit', CIRCUIT_KEYS)
    expectKeys('circuit.components[]', CIRCUIT_COMPONENT_KEYS)
    expectKeys('circuit.connections[]', CIRCUIT_CONNECTION_KEYS)
    expectKeys('plot', PLOT_KEYS)
    expectKeys('plot.series[]', PLOT_SERIES_KEYS)
    expectKeys('sections', SECTION_KEYS)
    expectKeys('sections.parts[]', SECTION_PART_KEYS)
    expectKeys('sections.source', SECTION_SOURCE_KEYS)
    expectKeys('sections.source.plane', SECTION_PLANE_KEYS)
    expectKeys('sections.labels[]', SECTION_LABEL_KEYS)
    expectKeys('sections.cutting_marks[]', SECTION_MARK_KEYS)
    expectKeys('sections.break_lines[]', SECTION_BREAK_KEYS)
    expectKeys('sections.relations[]', SECTION_RELATION_KEYS)
    expectKeys('sequence', SEQUENCE_KEYS)
    expectKeys('sequence.participants[]', SEQUENCE_PARTICIPANT_KEYS)
    expectKeys('sequence.messages[]', SEQUENCE_MESSAGE_KEYS)
    expectKeys('appearance_views', APPEARANCE_KEYS)
    expectKeys('appearance_views.views[]', APPEARANCE_VIEW_KEYS)
    expectKeys('appearance_views.extras[]', APPEARANCE_EXTRA_KEYS)
  })

  it('has a section for every drawing type', () => {
    for (const type of [
      'flowchart', 'state_diagram', 'block_diagram', 'component_hierarchy', 'raw_dot',
      'template', 'circuit', 'plot', 'cross_section', 'sequence_diagram', 'appearance_view',
    ]) {
      expect(MATRIX).toContain(`## ${type}`)
    }
  })

  it('leaves no field unmapped and gives every row a default and order policy', () => {
    expect(ROWS.length).toBeGreaterThan(0)
    for (const row of ROWS) {
      expect(row.target, `${row.field} 缺目标`).not.toBe('')
      expect(row.target, `${row.field} 被标为未映射`).not.toContain('unmapped')
      expect(['input', 'expand', 'preserve', 'none'], `${row.field} 的默认值策略`).toContain(row.defaultValue)
      expect(['preserve', 'set', 'sorted', 'n/a'], `${row.field} 的顺序策略`).toContain(row.order)
      expect(row.note, `${row.field} 缺说明`).not.toBe('')
    }
  })

  it('expands or preserves every known default', () => {
    for (const field of [
      'figure_number', 'numeral_step', 'style', 'format', 'engine', 'figure_count',
      'fit_to_page', 'caption_font_mm', 'caption_gap_mm', 'rotate_deg',
    ]) {
      const row = ROWS.find(candidate => candidate.field === field)
      expect(row, `${field} 缺少矩阵行`).toBeDefined()
      expect(['expand', 'preserve'], `${field} 必须处理缺省值`).toContain(row?.defaultValue)
    }
  })

  it('preserves every ordered array', () => {
    for (const field of [
      'steps[].id', 'states[].id', 'transitions[].from', 'blocks[].id', 'connections[].from',
      'tree[].id', 'circuit.components[].id', 'circuit.connections[].from', 'plot.series',
      'sections.parts', 'sections.labels', 'sections.cutting_marks', 'sections.break_lines',
      'sequence.participants', 'sequence.messages', 'appearance_views.views', 'appearance_views.extras',
    ]) {
      const row = ROWS.find(candidate => candidate.field === field)
      expect(row, `${field} 缺少矩阵行`).toBeDefined()
      expect(row?.order, `${field} 必须保留数组顺序`).toBe('preserve')
    }
  })
})
