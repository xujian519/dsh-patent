/** Per-tab editable Rich Markdown draft, save, conflict, and close state. */
import { defineStore } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'

/** One failed save or serialization reported to the banner. */
export interface RichSaveFailure {
  readonly code: string
  readonly message: string
  readonly limit?: number
}

/** External version change observed while a draft cannot be discarded silently. */
export interface RichConflict {
  readonly metaVersion: string | null
  readonly baselineVersion: string
}

/** One tab's Rich Markdown state, projected for body and banner components. */
export interface RichTabState {
  readonly ready: boolean
  readonly baseBytes: Uint8Array<ArrayBuffer> | null
  readonly baseCanonical: string
  readonly baseVersion: string
  readonly baseAbsolutePath: string
  readonly draftBytes: Uint8Array<ArrayBuffer> | null
  readonly draftCanonical: string
  readonly draftRevision: number
  readonly serializedRevision: number
  readonly savedRevision: number
  readonly dirty: boolean
  readonly saving: boolean
  readonly serializing: boolean
  readonly serializationFailure: string | null
  /** Soft byte limit for a save refused only because maxBytes has no explicit override. */
  readonly serializationSoftLimit: number | null
  readonly saveFailure: RichSaveFailure | null
  readonly conflict: RichConflict | null
  readonly closeRequested: boolean
  readonly sizeOverride: boolean
  /** Incremented whenever a draft is discarded so mounted editors remount from fresh bytes. */
  readonly resetEpoch: number
}

/**
 * State of a tab whose bytes have not been opened in the Rich viewer yet.
 * @returns an empty Rich tab state.
 */
export function emptyRichTabState(): RichTabState {
  return {
    ready: false,
    baseBytes: null,
    baseCanonical: '',
    baseVersion: '',
    baseAbsolutePath: '',
    draftBytes: null,
    draftCanonical: '',
    draftRevision: 0,
    serializedRevision: 0,
    savedRevision: 0,
    dirty: false,
    saving: false,
    serializing: false,
    serializationFailure: null,
    serializationSoftLimit: null,
    saveFailure: null,
    conflict: null,
    closeRequested: false,
    sizeOverride: false,
    resetEpoch: 0,
  }
}

/** Every tab's Rich state, keyed by tab id. */
export interface RichState {
  byTab: Record<TabId, RichTabState>
}

/** Build the Rich Markdown store declaration. */
function defineRichStore() {
  return defineStore({
    init: (): RichState => ({ byTab: {} }),
    actions: {
      /**
       * Merge one tab's next projected state.
       * @param draft - store draft.
       * @param tabId - owning tab.
       * @param patch - fields to replace.
       */
      update: (draft, tabId: TabId, patch: Partial<RichTabState>) => {
        draft.byTab[tabId] = { ...(draft.byTab[tabId] ?? emptyRichTabState()), ...patch }
      },
      /**
       * Drop one closed tab's Rich state.
       * @param draft - store draft.
       * @param tabId - closed tab.
       */
      forget: (draft, tabId: TabId) => {
        const remaining: Record<TabId, RichTabState> = {}
        for (const [id, state] of Object.entries(draft.byTab) as [TabId, RichTabState][]) {
          if (id !== tabId) remaining[id] = state
        }
        draft.byTab = remaining
      },
    },
  })
}

/**
 * Declare the Rich Markdown store shared by its body and banner registrations.
 * @returns a store handle isolated per tab id.
 */
export function createRichStore(): ReturnType<typeof defineRichStore> {
  return defineRichStore()
}

/** Store handle type shared by the Rich body, banner, and controller. */
export type RichStore = ReturnType<typeof createRichStore>
