/**
 * Variable schema and validated resolution, rewritten from `domains/doctmpl/vars.go`
 * of the Go project Mady.
 *
 * `validatedResolve` keeps the upstream pipeline exactly: validate, apply
 * defaults, substitute, then report what is left. The warnings and the residual
 * placeholder list are the deterministic evidence a document gate reads, so
 * neither is dropped when the other is present.
 * @module @deepseek-ai/dsh-doc-template/vars
 */

import { placeholderBracePattern } from '@deepseek-ai/dsh-doc-style'

import {
  assertNever,
  type DocTemplate,
  type ResolveResult,
  type VarDefinition,
  type VarIssue,
  type VarSchema as VarSchemaContract,
} from './types.ts'

/**
 * The constraints of one template's variables, indexed for lookup.
 * A duplicate name keeps the last definition, as the upstream schema did.
 */
export class VarSchema implements VarSchemaContract {
  /** The definitions, in declaration order. */
  readonly definitions: readonly VarDefinition[]
  private readonly positionByName: ReadonlyMap<string, number>

  /**
   * @param definitions - the variable definitions, in declaration order.
   */
  constructor(definitions: readonly VarDefinition[]) {
    this.definitions = definitions
    const positions = new Map<string, number>()
    definitions.forEach((definition, position) => positions.set(definition.name, position))
    this.positionByName = positions
  }

  /**
   * Every declared variable name, in declaration order.
   * @returns the names.
   */
  names(): readonly string[] {
    return this.definitions.map(definition => definition.name)
  }

  /**
   * The names of the variables that must be supplied.
   * @returns the required names, in declaration order.
   */
  requiredNames(): readonly string[] {
    return this.definitions.filter(definition => definition.required).map(definition => definition.name)
  }

  /**
   * Find one variable definition.
   * @param name - the variable name.
   * @returns the definition, or `undefined` when the schema declares no such variable.
   */
  get(name: string): VarDefinition | undefined {
    const position = this.positionByName.get(name)
    return position === undefined ? undefined : this.definitions[position]
  }

  /**
   * Check the supplied variables against the schema. A missing required variable
   * is reported before its type, because an absent value has no type. Only an
   * own property counts as supplied: a prototype member such as `constructor`
   * is not a value.
   * @param vars - the supplied variables.
   * @returns one issue per problem, in declaration order; empty means valid.
   */
  validate(vars: Readonly<Record<string, string>>): readonly VarIssue[] {
    const issues: VarIssue[] = []
    for (const definition of this.definitions) {
      const value = Object.hasOwn(vars, definition.name) ? vars[definition.name] : undefined
      if (definition.required && (value === undefined || value.trim() === '')) {
        issues.push({ variable: definition.name, code: 'missing_required', message: '必填变量未提供' })
        continue
      }
      if (value === undefined || value === '') continue
      const issue = typeIssue(definition, value)
      if (issue !== undefined) issues.push(issue)
    }
    return issues
  }

  /**
   * Copy the supplied variables and fill in the declared defaults. An empty
   * default is no default, as upstream. The copy has no prototype, so a
   * variable named `__proto__` stays an ordinary key and reading a missing
   * variable never reaches a prototype member.
   * @param vars - the supplied variables.
   * @returns a new variable map; the input is not modified.
   */
  applyDefaults(vars: Readonly<Record<string, string>>): Record<string, string> {
    const resolved: Record<string, string> = Object.create(null) as Record<string, string>
    Object.assign(resolved, vars)
    for (const definition of this.definitions) {
      const declaredDefault = definition.default
      if (resolved[definition.name] === undefined && declaredDefault !== undefined && declaredDefault !== '') {
        resolved[definition.name] = declaredDefault
      }
    }
    return resolved
  }
}

/**
 * Build the schema of a template's variables.
 * @param definitions - the variable definitions, in declaration order.
 * @returns the schema.
 */
export function createVarSchema(definitions: readonly VarDefinition[]): VarSchema {
  return new VarSchema(definitions)
}

/**
 * Check one supplied value against its declared type.
 * @param definition - the variable definition.
 * @param value - the non-empty supplied value.
 * @returns the issue, or `undefined` when the value matches the declared type.
 */
function typeIssue(definition: VarDefinition, value: string): VarIssue | undefined {
  switch (definition.type) {
    case 'number':
      return Number.isFinite(Number(value.trim()))
        ? undefined
        : { variable: definition.name, code: 'invalid_type', message: `期望 number 类型，实际值: ${JSON.stringify(value)}` }
    case 'bool': {
      const normalized = value.trim().toLowerCase()
      return normalized === 'true' || normalized === 'false'
        ? undefined
        : { variable: definition.name, code: 'invalid_type', message: `期望 bool 类型 (true/false)，实际值: ${JSON.stringify(value)}` }
    }
    case 'string':
    case 'multiline':
      return undefined
    /* v8 ignore next 2 -- VAR_TYPES is closed and every variant is handled above. */
    default:
      return assertNever(definition.type)
  }
}

/**
 * Every distinct `{{name}}` placeholder in a text, in first-occurrence order.
 *
 * The name is the one a caller supplies: surrounding spaces are trimmed, so
 * `{{ case_id }}` reports `case_id`, which is also the name substitution looks
 * up — a residual name is therefore always a variable that would have filled it.
 * @param body - the text to scan.
 * @returns the placeholder names, without their braces.
 */
export function extractPlaceholders(body: string): readonly string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const match of body.match(placeholderBracePattern()) ?? []) {
    const name = placeholderName(match)
    if (seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

/**
 * The variable name one `{{…}}` placeholder carries.
 * @param placeholder - the matched placeholder, braces included.
 * @returns the trimmed name between the braces.
 */
function placeholderName(placeholder: string): string {
  return placeholder.slice(2, -2).trim()
}

/**
 * Substitute the supplied variables into a body. A placeholder with no supplied
 * value is left in place, so it is reported as residual rather than erased.
 * Only an own property of `vars` is a supplied value: a prototype member such
 * as `constructor` is not a variable and stays a placeholder.
 *
 * Substitution reads the same expression the residual report and the quality
 * gate read, so every brace form the gate rejects is one a variable can fill:
 * CJK names and padded names included.
 * @param body - the body to substitute into.
 * @param vars - the variables to substitute, keyed by trimmed name.
 * @returns the body with every supplied placeholder replaced.
 */
export function substitutePlaceholders(body: string, vars: Readonly<Record<string, string>>): string {
  return body.replace(placeholderBracePattern(), (placeholder: string) => {
    const name = placeholderName(placeholder)
    const value = Object.hasOwn(vars, name) ? vars[name] : undefined
    return value ?? placeholder
  })
}

/**
 * Resolve a template's variables in one pipeline: validate, apply defaults,
 * substitute, then report the residual placeholders.
 * @param template - the template whose body is resolved.
 * @param vars - the supplied variables.
 * @returns the resolved body, its non-blocking warnings, and its residual placeholders.
 */
export function validatedResolve(template: DocTemplate, vars: Readonly<Record<string, string>>): ResolveResult {
  const warnings = template.varSchema.validate(vars)
  const output = substitutePlaceholders(template.body, template.varSchema.applyDefaults(vars))
  return { output, warnings, residual: extractPlaceholders(output) }
}
