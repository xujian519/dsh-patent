import { describe, expect, it, vi } from 'vitest'
import { apply as applyHost } from '../src/index.ts'
import { apply as applyClient, inject } from '../src/client/index.ts'
import { WritingView } from '../src/client/WritingView.tsx'
import { NS, en, zh } from '../src/client/locales.ts'

describe('ui-patent-writing plugin entries', () => {
  it('host entry apply is a no-op plugin body', () => {
    expect(() => { applyHost() }).not.toThrow()
  })

  it('client apply registers dictionaries, remote API, and the conversation view slot', () => {
    const registerDictionary = vi.fn<(ns: string, dictionaries: Record<string, unknown>) => () => void>(() => () => {})
    const bind = vi.fn(() => (key: string) => `t:${key}`)
    const effect = vi.fn((fn: () => unknown) => fn())
    type Registration = {
      name: string
      id: string
      order: number
      locale: string
      label: () => string
      inject: () => { api: unknown }
    }
    let registration: Registration | undefined
    const registerSlot = vi.fn<(definition: Registration) => () => void>(() => () => {})
    const injectSlot = vi.fn((_name: string, fn: () => unknown) => fn())
    registerSlot.mockImplementation((definition) => {
      registration = definition
      return () => {}
    })
    const ctx = {
      effect,
      locale: { register: registerDictionary, bind },
      remote: { patentWriting: {} },
      slots: { inject: injectSlot, register: registerSlot },
    }
    applyClient(ctx as never)
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote:patentWriting', 'uiResponsive'])
    expect(effect).toHaveBeenCalledWith(expect.any(Function), 'ui-patent-writing: dictionaries')
    expect(registerDictionary).toHaveBeenCalledOnce()
    const [namespace, dictionaries] = registerDictionary.mock.calls[0] ?? ['', {}]
    expect(namespace).toBe(NS)
    expect(dictionaries).toMatchObject({ zh, en })
    for (const locale of ['ja', 'es', 'fr', 'de', 'ru', 'pt']) {
      expect(Object.keys(dictionaries)).toContain(locale)
    }
    expect(bind).toHaveBeenCalledWith(NS)
    expect(injectSlot).toHaveBeenCalledWith('conversation.view', expect.any(Function))
    expect(registerSlot).toHaveBeenCalledWith(registration, WritingView)
    expect(registration).toMatchObject({ name: 'conversation.view', id: 'patent-writing', order: 41, locale: NS })
    expect(registration?.label()).toBe('t:view.writing')
    expect(registration?.inject().api).toBeDefined()
  })
})
