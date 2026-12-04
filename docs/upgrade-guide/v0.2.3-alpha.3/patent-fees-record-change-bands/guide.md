---
kind: upgrade-guide
description: "patent_fees prices a record change by a new changeType input and splits the single record-change item into party (200 CNY) and agency (0 CNY) bands."
---

# Record-change fees are priced by band

English | [中文](guide.zh.md)

## Change

`patent_fees` carried one `record-change-fee` item at 200 CNY for every bibliographic change, so a change of the patent agency or the agent appointment was also quoted 200 CNY although that band has been suspended since 2018-08-01 (财税〔2018〕37号 item 3, 国家知识产权局公告第272号 item 1). The call now names the band, and the index carries one item per band.

Input and line fields, before → after:

```text
changeType                   (absent)          -> "party" | "agency"
lines[].id  record-change-fee (200)             -> record-change-fee-party (200)
                                                -> record-change-fee-agency (0, suspended)
lines[].notes                []                 -> repeats the index item's note
pending[].requiredInput      (other facts)      -> "changeType" when the band is missing
```

`changeType: "party"` prices a change of the inventor, applicant, or patentee; `"agency"` prices a change of the patent agency or the agent appointment at 0 CNY, and its line carries the suspension statement in `notes`. Naming `record-change` without `changeType` returns no record-change line: the report lists `record-change-fee` under `pending` with `requiredInput: "changeType"` and withholds the total. The two bands are never added together and neither is guessed. `RecordChangeType` and `RECORD_CHANGE_TYPES` are exported from `@deepseek-ai/dsh-patent-fees`.

The index now carries 20 items, of which 18 have transcribed verified amounts.

## Migration

1. Add `changeType: "party"` or `"agency"` to every `patent_fees` call whose `triggers` includes `record-change`. A call without it reports pending and no total.
2. Replace consumers that match the `record-change-fee` line id: the lines are now `record-change-fee-party` or `record-change-fee-agency`. `record-change-fee` survives only as the pending id.
3. Re-record expected outputs that pin the fee item count (`19` → `20`, verified `17` → `18`) or a 200 CNY quote for an agency-only change.
4. Confirm with `pnpm exec vitest run packages/patent/patent-fees/tests`; a `patent_fees` call with `triggers: ["record-change"]` and no `changeType` lists `changeType` under pending, and one with `"agency"` prices 0.00 with the suspension note.
