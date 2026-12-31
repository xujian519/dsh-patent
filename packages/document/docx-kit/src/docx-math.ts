/**
 * Linear projection of Office Math (OMML) subtrees. Formulas keep their text,
 * operators, fractions, scripts, radicals, delimiters, n-ary signs, functions,
 * limits, and matrices as readable linear text; unknown math containers fall
 * back to their children in document order so no token silently disappears.
 */

import {
  isElement,
  isWordElement,
  MATH_NAMESPACE,
  resolvedChildren,
  wordAttribute,
} from './docx-xml.ts'
import { xmlAttribute, type XmlNode } from './xml.ts'

/** One pending item of the iterative linearizer. */
type MathTask = string | XmlNode

/**
 * Read a math-property value declared as `m:val` or `val`.
 * @param node - the property element.
 * @returns the declared value, or `undefined`.
 */
function mathPropertyValue(node: XmlNode): string | undefined {
  return xmlAttribute(node, MATH_NAMESPACE, 'val') ?? wordAttribute(node, 'val')
}

/**
 * Whether a math container has any effective child content.
 * @param node - the container element, when present.
 * @returns true when at least one effective child or non-whitespace text exists.
 */
function hasContent(node: XmlNode | undefined): boolean {
  return node !== undefined && resolvedChildren(node).length > 0
}

/**
 * Read one math child by local name.
 * @param node - the parent element.
 * @param localName - the math local name.
 * @returns the first matching child, or `undefined`.
 */
function mathChild(node: XmlNode, localName: string): XmlNode | undefined {
  return resolvedChildren(node).find(child => isElement(child, MATH_NAMESPACE, localName))
}

/**
 * Read all math children of one local name.
 * @param node - the parent element.
 * @param localName - the math local name.
 * @returns matching children in document order.
 */
function mathChildren(node: XmlNode, localName: string): readonly XmlNode[] {
  return resolvedChildren(node).filter(child => isElement(child, MATH_NAMESPACE, localName))
}

/**
 * Push a sequence of tasks so they are processed in reading order.
 * @param stack - the task stack.
 * @param tasks - tasks in reading order.
 */
function pushSequence(stack: MathTask[], tasks: readonly MathTask[]): void {
  for (let index = tasks.length - 1; index >= 0; index -= 1) stack.push(tasks[index] as MathTask)
}

/**
 * Wrap an optional node into a task list.
 * @param node - the node, when present.
 * @returns an empty list or the single node.
 */
function optional(node: XmlNode | undefined): readonly MathTask[] {
  return node === undefined ? [] : [node]
}

/**
 * Build the task sequence of one math element.
 * @param node - the math element.
 * @returns tasks in reading order; an empty list skips the element.
 */
function mathTasks(node: XmlNode): readonly MathTask[] {
  switch (node.localName) {
    case 't':
      return [node.text]
    case 'f':
      return ['(', ...optional(mathChild(node, 'num')), ')/(', ...optional(mathChild(node, 'den')), ')']
    case 'sSup':
      return [...optional(mathChild(node, 'e')), '^(', ...optional(mathChild(node, 'sup')), ')']
    case 'sSub':
      return [...optional(mathChild(node, 'e')), '_(', ...optional(mathChild(node, 'sub')), ')']
    case 'sSubSup':
      return [
        ...optional(mathChild(node, 'e')),
        '_(', ...optional(mathChild(node, 'sub')), ')^(',
        ...optional(mathChild(node, 'sup')), ')',
      ]
    case 'rad': {
      const degree = mathChild(node, 'deg')
      const prefix: readonly MathTask[] = hasContent(degree) ? ['√[', degree as XmlNode, ']('] : ['√(']
      return [...prefix, ...optional(mathChild(node, 'e')), ')']
    }
    case 'd': {
      const properties = mathChild(node, 'dPr')
      const beginNode = properties === undefined ? undefined : mathChild(properties, 'begChr')
      const endNode = properties === undefined ? undefined : mathChild(properties, 'endChr')
      const begin = beginNode === undefined ? '(' : mathPropertyValue(beginNode) ?? '('
      const end = endNode === undefined ? ')' : mathPropertyValue(endNode) ?? ')'
      const tasks: MathTask[] = [begin]
      mathChildren(node, 'e').forEach((body, index) => {
        if (index > 0) tasks.push(', ')
        tasks.push(body)
      })
      tasks.push(end)
      return tasks
    }
    case 'nary': {
      const properties = mathChild(node, 'naryPr')
      const chrNode = properties === undefined ? undefined : mathChild(properties, 'chr')
      const sign = chrNode === undefined ? '∫' : mathPropertyValue(chrNode) ?? '∫'
      const sub = mathChild(node, 'sub')
      const sup = mathChild(node, 'sup')
      const tasks: MathTask[] = [sign]
      if (hasContent(sub)) tasks.push('_(', sub as XmlNode, ')')
      if (hasContent(sup)) tasks.push('^(', sup as XmlNode, ')')
      tasks.push('(', ...optional(mathChild(node, 'e')), ')')
      return tasks
    }
    case 'func':
      return [...optional(mathChild(node, 'fName')), '(', ...optional(mathChild(node, 'e')), ')']
    case 'limLow':
      return [...optional(mathChild(node, 'e')), '_(', ...optional(mathChild(node, 'lim')), ')']
    case 'limUpp':
      return [...optional(mathChild(node, 'e')), '^(', ...optional(mathChild(node, 'lim')), ')']
    case 'm': {
      const tasks: MathTask[] = ['[']
      mathChildren(node, 'mr').forEach((row, rowIndex) => {
        if (rowIndex > 0) tasks.push('; ')
        mathChildren(row, 'e').forEach((cell, cellIndex) => {
          if (cellIndex > 0) tasks.push(', ')
          tasks.push(cell)
        })
      })
      tasks.push(']')
      return tasks
    }
    default:
      return resolvedChildren(node).filter(child => !isWordElement(child, 'rPr'))
  }
}

/**
 * Project one Office Math subtree to linear text.
 * @param node - the `m:oMath` or `m:oMathPara` element.
 * @returns the linearized formula.
 */
export function linearizeMath(node: XmlNode): string {
  let output = ''
  const stack: MathTask[] = [node]
  while (stack.length > 0) {
    const task = stack.pop() as MathTask
    if (typeof task === 'string') {
      output += task
      continue
    }
    if (isWordElement(task, 'del') || isWordElement(task, 'moveFrom')) continue
    if (task.namespace === MATH_NAMESPACE) {
      pushSequence(stack, mathTasks(task))
      continue
    }
    pushSequence(stack, resolvedChildren(task))
  }
  return output
}
