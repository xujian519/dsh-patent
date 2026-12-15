// @vitest-environment jsdom
/** Rich store update/forget preserves other tabs. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { createRichStore, emptyRichTabState } from '../src/client/rich/store.ts'

describe('Rich store', () => {
  it('merges per-tab patches and forgets only one tab', () => {
    const store = createRichStore().create()
    const first = brandString<TabId>('first')
    const second = brandString<TabId>('second')
    store.actions.update(first, { ready: true, dirty: true })
    store.actions.update(second, { ready: true })
    store.actions.update(first, { dirty: false })
    expect(store.getSnapshot().byTab[first]).toMatchObject({ ...emptyRichTabState(), ready: true, dirty: false })
    store.actions.forget(first)
    expect(store.getSnapshot().byTab[first]).toBeUndefined()
    expect(store.getSnapshot().byTab[second]).toMatchObject({ ready: true })
  })
})
