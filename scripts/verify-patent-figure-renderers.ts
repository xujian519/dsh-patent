/**
 * Keep the patent figure renderers free of layout decisions.
 *
 * A renderer turns an already-solved millimetre layout into bytes: SVG markup, a
 * Graphviz or Inkscape subprocess call, a FreeCAD projection. Choosing where a
 * label, terminal, view or page element sits belongs to the layout and solver
 * layers, so that one solved figure keeps the same coordinates whatever adapter
 * writes it and a style or label change never requires a renderer edit. The
 * module list below names the adapters for the three `RendererAdapterId` values
 * plus their shared subprocess plumbing.
 *
 * Three syntax-level signals identify a renderer that has started deciding
 * geometry again: importing a layout or solver module, a module-level spacing,
 * font or page constant, and arithmetic over a primitive's position fields. A
 * coordinate literal pair such as `{ x: 1, y: 2 }` is the fourth: that is a
 * placement chosen inline instead of carried in from the layout. Reading a
 * coordinate into `fmt()` or a template stays legal — that is serialization.
 *
 * Delivery-format converters (`svg-to-dxf`) and post-processors that measure ink
 * to reject a failed conversion are not renderers under this gate: they consume
 * coordinates a layout already fixed and perform no placement of their own.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import ts from 'typescript'

const GATE = 'verify-patent-figure-renderers'
const root = resolve(import.meta.dirname, '..')
const FIGURE_DIR = 'packages/patent/patent-tools/src/figure'

/**
 * Renderer adapters and their shared plumbing, keyed by repository-relative path
 * with the role each plays. A key whose file disappears fails the gate, so a
 * rename cannot silently shrink the checked corpus.
 */
export const RENDERER_MODULES: Readonly<Record<string, string>> = {
  'packages/patent/patent-tools/src/figure/primitives/vector-figure.ts': 'svg-emitter: SVG shell around a solved millimetre body',
  'packages/patent/patent-tools/src/figure/primitives/vector-layout.ts': 'svg-emitter: serializes solved millimetre primitives',
  'packages/patent/patent-tools/src/figure/graphviz-renderer.ts': 'graphviz: dot CLI subprocess',
  'packages/patent/patent-tools/src/figure/viz-wasm-renderer.ts': 'graphviz: in-process WASM engine',
  'packages/patent/patent-tools/src/figure/render-selector.ts': 'graphviz: engine selection and format routing',
  'packages/patent/patent-tools/src/figure/freecad-renderer.ts': 'freecad-techdraw: freecadcmd subprocess',
  'packages/patent/patent-tools/src/figure/subprocess-render.ts': 'shared subprocess plumbing for external renderers',
  'packages/patent/patent-tools/src/figure/inkscape-renderer.ts': 'inkscape subprocess: text-to-path and page export',
}

/**
 * Renderer candidates on disk, found by file name: any `*renderer*.ts` under the
 * figure directory. A rename or a new adapter therefore has to be registered in
 * {@link RENDERER_MODULES}; the list may hold more (shared plumbing), never less.
 * @param repositoryRoot - absolute repository root.
 * @returns repository-relative POSIX paths, sorted.
 */
export function discoverRendererModules(repositoryRoot: string = root): string[] {
  return (readdirSync(join(repositoryRoot, FIGURE_DIR), { recursive: true }) as string[])
    .filter(name => name.endsWith('.ts') && /renderer/i.test(basename(name)))
    .map(name => `${FIGURE_DIR}/${name.replaceAll('\\', '/')}`)
    .sort()
}

/**
 * @param discovered - renderer files found on disk.
 * @param registered - the renderer list.
 * @returns the discovered paths the list does not name.
 */
export function unregisteredRenderers(
  discovered: readonly string[],
  registered: Readonly<Record<string, string>>,
): string[] {
  return discovered.filter(file => !(file in registered))
}

/** One renderer position that decides geometry instead of serializing it. */
export interface RendererViolation {
  /** Repository-relative path, in POSIX separators. */
  readonly file: string
  /** One-based line number. */
  readonly line: number
  /** Which rule the position broke. */
  readonly what: string
  /** The offending source text, trimmed. */
  readonly text: string
}

/** Module specifiers that carry layout or solver decisions into a renderer. */
const LAYOUT_IMPORT = [
  /(?:^|\/)solver\//,
  /(?:^|\/)[\w-]+-layout(?:\.ts)?$/,
  /(?:^|\/)[\w-]+-diagram(?:\.ts)?$/,
  /(?:^|\/)vector-figure-build(?:\.ts)?$/,
  /(?:^|\/)submission-[\w-]+(?:\.ts)?$/,
  /(?:^|\/)drawing-type(?:\.ts)?$/,
  /(?:^|\/)drawing-style(?:\.ts)?$/,
  /(?:^|\/)geometry-owner(?:\.ts)?$/,
]

/** Module-level constant names that place or size something on the page. */
const LAYOUT_CONSTANT = /(MARGIN|PADDING|SPACING|OFFSET|GAP|FONT|PAGE|SCALE|LINE_HEIGHT|CANVAS)/i

/** Position fields of a solved primitive; arithmetic over them moves the drawing. */
const COORDINATE_NAMES = new Set(['x', 'y', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'dx', 'dy', 'widthMm', 'heightMm'])

/** Operators that turn two coordinates into a new one. */
const ARITHMETIC_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
])

/** A coordinate pair literal needs both members of one of these. */
const COORDINATE_PAIRS: readonly (readonly [string, string])[] = [
  ['x', 'y'],
  ['cx', 'cy'],
  ['x1', 'y1'],
  ['x2', 'y2'],
]

/**
 * Whether a number-valued expression is a literal or arithmetic over literals.
 * @param node - a constant's initializer or an object member value.
 * @returns true when the expression carries a fixed numeric value.
 */
function isNumericValue(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node)) return true
  if (ts.isParenthesizedExpression(node)) return isNumericValue(node.expression)
  if (ts.isPrefixUnaryExpression(node)) {
    return node.operator === ts.SyntaxKind.PlusToken || node.operator === ts.SyntaxKind.MinusToken
      ? isNumericValue(node.operand)
      : false
  }
  if (ts.isBinaryExpression(node)) {
    return ARITHMETIC_OPERATORS.has(node.operatorToken.kind)
      && isNumericValue(node.left)
      && isNumericValue(node.right)
  }
  return false
}

/**
 * Whether an expression names a coordinate position, looking through parentheses
 * and `as` assertions.
 * @param node - one side of an arithmetic expression.
 * @returns true when the value is a primitive position field or variable.
 */
function namesCoordinate(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
    return namesCoordinate(node.expression)
  }
  if (ts.isIdentifier(node)) return COORDINATE_NAMES.has(node.text)
  if (ts.isPropertyAccessExpression(node)) return COORDINATE_NAMES.has(node.name.text)
  return false
}

/**
 * Module specifier text when a node loads a module.
 * @param node - import, export-from, or dynamic import candidate.
 * @returns the literal specifier, or undefined for another node.
 */
function moduleSpecifierOf(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const specifier = node.moduleSpecifier
    return specifier !== undefined && ts.isStringLiteral(specifier) ? specifier.text : undefined
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const [specifier] = node.arguments
    return specifier !== undefined && ts.isStringLiteral(specifier) ? specifier.text : undefined
  }
  return undefined
}

/**
 * Object literal members that form a coordinate pair, covering shorthand and
 * quoted keys.
 * @param node - an object literal expression.
 * @returns the pair names present, or undefined when the literal places nothing.
 */
function coordinatePair(node: ts.ObjectLiteralExpression): readonly [string, string] | undefined {
  const members = new Map<string, ts.Expression>()
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue
    const name = property.name
    const key = ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined
    if (key === undefined) continue
    members.set(key, ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer)
  }
  return COORDINATE_PAIRS.find(([first, second]) => {
    const a = members.get(first)
    const b = members.get(second)
    return a !== undefined && b !== undefined && isNumericValue(a) && isNumericValue(b)
  })
}

/**
 * Find every layout decision in one renderer source file.
 * @param file - repository-relative path; files outside {@link RENDERER_MODULES} are not renderers.
 * @param sourceText - the file's contents.
 * @returns one violation per offending position, in source order.
 */
export function findRendererViolations(file: string, sourceText: string): RendererViolation[] {
  const posix = file.replaceAll('\\', '/')
  if (RENDERER_MODULES[posix] === undefined) return []
  const source = ts.createSourceFile(posix, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const lines = sourceText.split('\n')
  const violations: RendererViolation[] = []

  const record = (node: ts.Node, what: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line
    violations.push({ file: posix, line: line + 1, what, text: (lines[line] ?? '').trim() })
  }

  const visit = (node: ts.Node): void => {
    const specifier = moduleSpecifierOf(node)
    if (specifier !== undefined && LAYOUT_IMPORT.some(pattern => pattern.test(specifier))) {
      record(node, `imports layout module \`${specifier}\``)
    }
    if (ts.isVariableStatement(node) && ts.isSourceFile(node.parent)) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue
        if (!LAYOUT_CONSTANT.test(declaration.name.text) || !isNumericValue(declaration.initializer)) continue
        record(declaration, `declares layout constant \`${declaration.name.text}\``)
      }
    }
    if (ts.isBinaryExpression(node) && ARITHMETIC_OPERATORS.has(node.operatorToken.kind)) {
      const left = namesCoordinate(node.left)
      const right = namesCoordinate(node.right)
      if (left || right) record(node, 'computes a coordinate from a solved position')
    }
    if (ts.isObjectLiteralExpression(node)) {
      const pair = coordinatePair(node)
      if (pair !== undefined) record(node, `places a coordinate pair \`${pair.join('/')}\` inline`)
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return violations
}

/**
 * Scan the renderer adapters named in {@link RENDERER_MODULES} with an injected reader.
 * @param read - reads one repository-relative file; defaults to the filesystem under `repositoryRoot`.
 * @param repositoryRoot - absolute repository root used by the default reader.
 * @returns every violation found, in module-list order.
 * @throws when the list no longer names an existing renderer, which would let the gate pass by scanning nothing.
 */
export function scanModules(
  read?: (file: string) => string,
  repositoryRoot: string = root,
): RendererViolation[] {
  const reader = read ?? (file => readFileSync(resolve(repositoryRoot, file), 'utf8'))
  const violations: RendererViolation[] = []
  for (const file of Object.keys(RENDERER_MODULES)) {
    const text = reader(file)
    if (text.trim() === '') throw new Error(`${GATE}: ${file} is empty; the renderer list is stale.`)
    violations.push(...findRendererViolations(file, text))
  }
  return violations
}

/**
 * Scan the renderer adapters named in {@link RENDERER_MODULES} from disk.
 * @param repositoryRoot - absolute repository root.
 * @returns every violation found, in module-list order.
 * @throws Error when a renderer-looking file on disk is missing from the list.
 */
export function scanRepository(repositoryRoot: string = root): RendererViolation[] {
  const unregistered = unregisteredRenderers(discoverRendererModules(repositoryRoot), RENDERER_MODULES)
  if (unregistered.length > 0) {
    throw new Error(`${GATE}: ${unregistered.join(', ')} look like renderers but are not in RENDERER_MODULES; register each with its role.`)
  }
  return scanModules(undefined, repositoryRoot)
}

/**
 * CLI entry. Exits non-zero when a renderer decides layout.
 * @param repositoryRoot - absolute repository root; the default is this checkout.
 */
export function main(repositoryRoot: string = root): void {
  const violations = scanRepository(repositoryRoot)
  if (violations.length === 0) {
    console.log(`${GATE}: ${String(Object.keys(RENDERER_MODULES).length)} renderers serialize without deciding layout.`)
    return
  }
  console.error(`${GATE}: a patent figure renderer is deciding layout; solved millimetre coordinates belong to the layout/solver layer.\n`)
  for (const violation of violations) {
    console.error(`  ${violation.file}:${String(violation.line)} ${violation.what}`)
    console.error(`    ${violation.text}`)
  }
  console.error('\nMove the placement into the figure layout or solver module and pass the solved value in.')
  process.exitCode = 1
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main()
