import { describe, expect, it } from 'vitest'
import { readClaimNumber, readParent } from '../src/atoms/handlers/builtin/claim-json.ts'

describe('claim number JSON readers', () => {
  it('accepts only safe positive integers from numbers and decimal strings', () => {
    expect(readClaimNumber(2)).toBe(2)
    expect(readClaimNumber(' 2 ')).toBe(2)
    expect(readClaimNumber(0)).toBeUndefined()
    expect(readClaimNumber(-1)).toBeUndefined()
    expect(readClaimNumber(1.5)).toBeUndefined()
    expect(readClaimNumber(9007199254740992)).toBeUndefined()
    expect(readClaimNumber('0')).toBeUndefined()
    expect(readClaimNumber('9007199254740993')).toBeUndefined()
    expect(readClaimNumber('9'.repeat(400))).toBeUndefined()
    expect(readClaimNumber('x')).toBeUndefined()
    expect(readClaimNumber(null)).toBeUndefined()
  })

  it('uses the same safe bounds for parent citations', () => {
    expect(readParent('2')).toBe(2)
    expect(readParent([1, '2'])).toEqual([1, 2])
    expect(readParent([1, 0])).toBeUndefined()
    expect(readParent(['9007199254740993'])).toBeUndefined()
    expect(readParent([])).toBeUndefined()
  })
})
