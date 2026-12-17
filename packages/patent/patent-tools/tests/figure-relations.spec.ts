import { describe, expect, it } from 'vitest'
import {
  copyRelationFields,
  defaultRelationDirection,
  normalizeRelationCore,
  normalizeRelationDirection,
  normalizeRelationKind,
  relationDataStatus,
} from '../src/figure/relations.ts'

describe('relations vocabulary', () => {
  it('normalizes relation kinds from aliases and rejects non-strings and unknown values', () => {
    expect(normalizeRelationKind('  mechanical  ')).toBe('connects')
    expect(normalizeRelationKind('electrical_connection')).toBe('electrical')
    expect(normalizeRelationKind('unknown')).toBe('unknown')
    expect(normalizeRelationKind(null)).toBe('unknown')
    expect(normalizeRelationKind(12)).toBe('unknown')
    expect(normalizeRelationKind('unrecognized')).toBe('unknown')
  })

  it('normalizes relation directions and returns undefined for unknown or non-string input', () => {
    expect(normalizeRelationDirection(' directed ')).toBe('directed')
    expect(normalizeRelationDirection('undirected')).toBe('undirected')
    expect(normalizeRelationDirection('sideways')).toBeUndefined()
    expect(normalizeRelationDirection(undefined)).toBeUndefined()
  })

  it('derives default directions from symmetry', () => {
    expect(defaultRelationDirection('connects')).toBe('undirected')
    expect(defaultRelationDirection('supports')).toBe('directed')
  })

  it('copies relation fields with and without a declared direction', () => {
    expect(copyRelationFields({ source: '1', target: '2', kind: 'connects', direction: 'directed' }))
      .toEqual({ source: '1', target: '2', kind: 'connects', direction: 'directed' })
    const withoutDirection = copyRelationFields({ source: '1', target: '2', kind: 'connects' })
    expect(withoutDirection).toEqual({ source: '1', target: '2', kind: 'connects' })
    expect('direction' in withoutDirection).toBe(false)
  })

  it('normalizes relation core fields and rejects empty endpoints', () => {
    expect(normalizeRelationCore({ source: ' 1 ', target: ' 2 ', kind: 'mechanical', direction: ' undirected ' }))
      .toEqual({ source: '1', target: '2', kind: 'connects', direction: 'undirected' })
    expect(normalizeRelationCore({ source: ' 1 ', target: ' 2 ', kind: 'connects' }))
      .toEqual({ source: '1', target: '2', kind: 'connects', direction: undefined })
    expect(normalizeRelationCore({ source: '  ', target: '2', kind: 'connects' })).toBeUndefined()
    expect(normalizeRelationCore({ source: '1', target: '', kind: 'connects' })).toBeUndefined()
  })

  it('classifies relation data availability by drawing type and escape hatch', () => {
    expect(relationDataStatus('software.flow', 0, true)).toBe('not_assessed')
    expect(relationDataStatus('mechanical.section', 0)).toBe('not_assessed')
    expect(relationDataStatus('mechanical.section', 1)).toBe('available')
    expect(relationDataStatus('mechanical.structure', 0)).toBe('not_assessed')
    expect(relationDataStatus('mechanical.assembly', 2)).toBe('available')
    expect(relationDataStatus('mechanical.plot', 0)).toBe('not_applicable')
    expect(relationDataStatus('appearance.view', 0)).toBe('not_applicable')
    expect(relationDataStatus('software.flow', 0)).toBe('available')
  })
})
