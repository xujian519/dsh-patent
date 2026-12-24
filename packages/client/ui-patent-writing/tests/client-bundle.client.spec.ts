// @vitest-environment jsdom
/**
 * Built tsdown client artifact: module-loader handoff, manifest id, exports,
 * stylesheet metadata, and mounting into real slot, locale, and Remote services.
 * Skips when `lib/client.js` is not built.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { NS, zh } from '../src/client/locales.ts'

const PLUGIN_ID = '@deepseek-ai/dsh-client-ui-patent-writing'

interface Handoff {
  id: string
  factory: (require: (spec: string) => unknown) => Record<string, unknown>
  meta?(): {
    stylesheets?: Readonly<Record<string, {
      text(context: { asset(reference: string): string }): string
    }>>
  }
}

type Win = { __ModuleLoader__?: { load(handoff: Handoff): void } }

function readBundle(): string | undefined {
  try {
    return readFileSync(resolve('packages/client/ui-patent-writing/lib/client.js'), 'utf8')
  } catch {
    return undefined
  }
}

afterEach(() => {
  delete (window as Win).__ModuleLoader__
  for (const element of document.querySelectorAll('style')) element.remove()
})

describe('ui-patent-writing built client artifact', () => {
  const code = readBundle()

  async function loadArtifact() {
    let handoff: Handoff | undefined
    ;(window as Win).__ModuleLoader__ = { load: (value) => { handoff = value } }
    // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- 测试在本包内加载刚构建的 bundle，参数来自本包构建产物。
    new Function(code!)()
    expect(handoff).toBeDefined()
    const modules = new Map<string, unknown>([
      ['react', await import('react')],
      ['react/jsx-runtime', await import('react/jsx-runtime')],
    ])
    const exports = handoff!.factory((spec) => {
      if (!modules.has(spec)) throw new Error(`unexpected require: ${spec}`)
      return modules.get(spec)
    })
    return { handoff: handoff!, exports }
  }

  it.skipIf(code === undefined)('hands off with the manifest id, exports, and module CSS', async () => {
    const { handoff, exports } = await loadArtifact()
    expect(handoff.id).toBe(PLUGIN_ID)
    expect(exports.apply).toBeTypeOf('function')
    expect(exports.inject).toEqual(['slots', 'locale', 'remote', 'remote:patentWriting', 'uiResponsive'])
    const sheets = Object.values(handoff.meta?.().stylesheets ?? {})
    expect(sheets.length).toBeGreaterThan(0)
    expect(sheets.every(sheet => sheet.text({ asset: reference => reference }).length > 0)).toBe(true)
  })

  it.skipIf(code === undefined)('mounts into real slot, locale, and Remote services and disposes', async () => {
    const { exports } = await loadArtifact()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SlotRegistry)
    const slots = ctx.slots
    slots.register({
      name: 'root',
      children: { 'conversation.view': { kind: 'list', scope: 'session' } },
    }, (_props: { renderSlot?: unknown }) => null)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    ctx.provide('uiResponsive', {} as never)
    locale.setLocale('zh')
    new TestRemote(ctx, {
      patentWriting: {
        listAuthorizedMatters: async () => ({ ok: true, value: [] }),
        openCase: async () => ({ ok: false, error: { code: 'writing/case-unreadable', message: 'none', details: {} } }),
        listDocuments: async () => ({ ok: true, value: [] }),
        readDocument: async () => ({ ok: false, error: { code: 'writing/document-not-found', message: 'none', details: {} } }),
        listMaterials: async () => ({ ok: true, value: { materials: [], total: 0, truncated: false } }),
        openMaterial: async () => ({ ok: false, error: { code: 'writing/material-not-found', message: 'none', details: {} } }),
      },
    })
    const fiber = ctx.plugin(exports as { apply: (context: Context) => void; inject: string[] })
    await fiber.await()
    const entry = slots.entries('conversation.view').find(item => item.options.id === 'patent-writing')
    expect(entry).toMatchObject({
      options: { id: 'patent-writing', order: 41 },
      locale: NS,
    })
    expect(entry?.component).toBeTypeOf('function')
    expect(locale.bind(NS)('view.writing')).toBe(zh['view.writing'])
    await fiber.dispose()
    expect(slots.entries('conversation.view')).toHaveLength(0)
  })
})
