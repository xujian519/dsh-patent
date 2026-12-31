---
description: "Document-delivery studio for the [document agent preset](../../bundle/web-app/presets/document.patch.yml): a `conversation.view` tab (`document`, label 交付物) that lists the session's produced files, previews HTML/Markdown/text from the session's workspace and keeps the preview in step with the file, lists the quality gate the model claimed beside the machine check that actually ran, and offers open / reveal / preview-in-sidebar / print / request-changes actions. It also auto-switches a session to the studio once that session has registered a deliverable."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-document-studio

English | [中文](README.zh.md)

## Summary

Document-delivery studio for the [document agent preset](../../bundle/web-app/presets/document.patch.yml): a `conversation.view` tab (`document`, label 交付物) that lists the session's produced files, previews HTML/Markdown/text from the session's workspace and keeps the preview in step with the file, lists the quality gate the model claimed beside the machine check that actually ran, and offers open / reveal / preview-in-sidebar / print / request-changes actions. It also auto-switches a session to the studio once that session has registered a deliverable.


## Table of Contents

- [What it mounts](#what-it-mounts)
- [Prerequisites](#prerequisites)
- [Preview limits](#preview-limits)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## What it mounts

- **The studio view** — one entry in the `conversation.view` ring (id `document`, order 20). The tab appears for every session once the plugin is loaded; selecting it shows the studio in the center column.
- **The produced-file vocabulary** — a turn-scoped `ConversationNodeDefinition` (`documentDeliverables`) folding successful mutation `locations` (diff cards and generic edit cards) **and** `document_deliver` registration calls into turn data, plus a session-scoped view target (`documentDeliverables`) folding every turn in the window into one first-seen ordered list. A registration call augments a mutation-derived entry in place with its announced format and P0/P1 gate state, plus the machine-check outcome its result recorded — so shell/officecli-produced outputs (`.docx`, `.pptx`) appear in the studio once the agent registers them — a file a shell command produced carries no mutation call to derive, so its registration is the only way it enters the list — and old sessions degrade to the mutation-derived list with a "no gate record" badge. A machine verdict survives only while the newest entry carries one: a later mutation of the same file, and a later registration whose result had no readable check report, both withdraw it (the declaration was renewed, the verification was not). The derivation is the same vocabulary `ui-deliverables` uses; this package owns its own key so the studio works whether or not `ui-deliverables` is composed in.
- **One file, one row, however it was spelled** — a deliverable's identity is the Host-resolved canonical path (`identity`), not the string a call wrote: `out/report.html` written and `/work/out/report.html` registered are one row, and a later rewrite withdraws that row's verdict wherever it was recorded. `path` stays the declared spelling for display, because that is what the user recognises. Both are optional together: a log recorded before the Host wrote `identity` falls back to the declared spelling, and a row keyed by one is reachable by the other, so a session recorded across the change never splits one file into two rows.
- **The claim and the check, side by side** — the announced P0/P1 gate is the model's own claim, so its badge stays neutral and names the declared items (or their count when the list is long), and an expandable block lists every declared item under a "model claim, not a machine check" label. Only `checks.status === 'checked'` with no findings wears the success color; `unchecked` and `unreadable` read as their own degrade notes.
- **What the registration itself recorded** — beside the claim, a registered file shows the style its deterministic checks ran against and the warnings the declaration itself drew (an unknown gate id, for instance), one per line. Both describe the newest registration: a later entry that records neither replaces them, so an older registration's context never stands in for bytes it never described.
- **A refused registration says why** — when the harness refuses a `document_deliver` call, the reason its result recorded appears above the list, naming the files it refused, because that refusal is why a produced file still reads "no gate record". The fold settles it once a later registration is accepted, so a refusal that the agent fixed does not outlive the fix.
- **The stale-verdict marker** — a checked entry carries the Host file `version` observed when its bytes were checked, and the studio re-stats checked entries whenever the produced list changes (never on a timer). The badge shows the recorded verdict only when the current version equals that recorded version; a different version shows "file changed, not re-checked", and a missing recorded version or failed stat shows "cannot confirm the checked bytes" and never a pass. A new verdict replaces the comparison on the same mount. The same changed badge covers the withdrawal the fold itself observed: when a later mutation or a check-less registration takes a verdict away, the entry records that fact (`checksWithdrawn`) rather than merely losing the badge, so a reloaded session still says the bytes are unverified instead of reading as never-checked.
- **The empty state** — two tiers. An empty session with nothing on disk reads as "no delivered files yet"; an empty session whose workspace holds deliverable-shaped files (`md`, `html`, `pdf`, `docx`, `pptx`, two directory levels below the workspace root) that no registration recorded lists them as unregistered, so a missing registration never masquerades as a missing deliverable. The probe runs once when the list is empty and again only on the user's "scan workspace" action; a failed probe reports its own failure instead of claiming there is nothing.
- **The preview** — the pane subscribes to the selected file's `file` resource and re-reads when its version moves, so a rewrite reaches the screen without reselecting. Automatic refresh can be paused; the manual reload still reads the current bytes. A read takes one bounded byte window through the session's `remote.workspaceFiles.readBytes`, decoded as UTF-8 (a character the window cut in half is dropped whole; the window is the host's configured cap). Markdown renders as typeset text through `MarkdownText`; HTML is read completely, sanitized through the injected `documentStaticHtml` service (which strips scripts, event handlers, forms, controls, frames, templates, media, links and non-`data:` resource URLs and prepends a restrictive CSP while keeping inline styles and `data:` images), and rendered in a sandboxed iframe (`sandbox=""`, no scripts), while a file above `htmlPreviewMaxBytes` shows a handoff instead of building the frame; other text formats render as text; a format with no inline preview says so and offers the sidebar handoff. A file that disappears keeps its last content with a deletion note, and a read failure is localized from its Host code.
- **Follow latest** — the list selects the newest produced file, including a working draft that no registration names yet. Picking another file pauses following; the preview bar's toggle resumes it for the next new file, and a deleted selection falls back to the list.
- **The actions** — open with the OS default application, reveal the file in the OS file manager (`SessionOpenWorkspacePathRequest.action: 'reveal'`, gated on a loopback authority), preview in the right sidebar when that surface is composed (`ctx.sidebarRight.openResource` with a session file address, which is also how `.docx`/`.pptx`/`.pdf` get rendered), print / export PDF (re-reads the complete file through `remote.workspaceFiles.readBytes` without a range when the preview head was truncated — the host refuses a file above its full-file cap, which the studio reports as too large — then prints through the desktop bridge or the browser's print dialog, where "Save as PDF" exports, and a blocked popup is reported. The browser fallback first converts the file through the injected `documentStaticHtml` service: scripts, event handlers, forms, controls, frames, templates, media, links and non-`data:` resource URLs are removed and a restrictive CSP is placed first in `<head>`, while inline styles and `data:` images stay printable, so the popup never runs document scripts with the application origin), and request changes. A failed open or reveal reports a localized line beside the action instead of leaving the click silent.
- **The drafts it writes, never sends** — "request changes" inserts the selected file's machine findings (one line each, with the reported line number) into the session composer draft; a delivered HTML file's declared `data-doc-id` sections appear in a picker that inserts a reference block. While the selected file is stale, unverified, or has a withdrawn verdict, the action is disabled so old findings are not drafted. Both go through `ctx.conversation.input.setDraft`; submitting stays a human decision, and the view reports the insert rather than claiming the message was sent.
- **The auto-switch** — when the current session's preset is the document agent and its newest turn ended after a successful `document_deliver` registration or a deliverable-shaped working draft, the studio view is activated. The switch waits for `turn/end`, so the reply the user is reading is complete before the screen changes; a session that has produced nothing yet keeps the chat. The switch goes through `ctx.conversation.setActiveView`, which is the sanctioned cross-package channel (the per-session store handle is apply-local by design); the setter mounts with the session's conversation seat, so the switch retries for a bounded window, and each session entry switches at most once.

The shipped Web patch (`packages/bundle/web-app/cordis.patch.yml`) is the only composition that loads this package. Removing its one entry removes the tab, the vocabulary, the preview, and the auto-switch together.

## Prerequisites

The document agent preset (`document` in `packages/bundle/web-app/presets/`) is what a document session selects; the studio renders for every session regardless. The `workspaceFiles` Remote that serves the reads ships with the Web composition (`dsh-api-workspace-files`); no OpenDesign or other external process is required. The right-sidebar preview (`sidebarRight`, from `dsh-client-ui-sidebar-right`) is optional: without it the studio offers no handoff rather than holding the view pending.

## Preview limits

The Host half of this package embeds one setting in each served page; reload the browser page after changing YAML.

| Key | Default | Meaning |
|---|---|---|
| `htmlPreviewMaxBytes` | `8388608` (8 MiB) | Largest HTML file rendered inline; a larger file offers the sidebar handoff |

## Model Experience

None, as this package renders already logged delivery registrations and writes only the user's composer draft, without altering model requests, tool execution, or session events.

#### KV Cache effect

None. The package is client-only presentation.

## Known Limitations and Deferred Work

- **The preview is preview, not execution** — HTML renders with `sandbox=""`, so interactive artifacts (JS-driven decks, live dashboards) show their first paint but do not run. A renderer that trusts the session's own produced files is deferred.
- **PDF is silent export on desktop** — inside the desktop app (Electron), the print action goes through `window.desktop.printHtmlToPdf` (hidden-window rasterization + OS save dialog); outside the desktop shell it falls back to the browser print dialog.
- **A historical verdict without a recorded version is unconfirmed** — results recorded before check reports carried a `version` show "cannot confirm the checked bytes" instead of a pass; new registrations carry the version observed when their bytes were checked, so reopening a session compares against that recorded version rather than a first-render baseline.
- **Selection anchoring is degraded** — the sandboxed frame is cross-origin, so the parent cannot read a text selection inside it; the section picker inserts a reference by declared `data-doc-id` instead of by selected text. A measured selection path was not attempted in this batch.
- **Auto-switch fires on session entry, once per turn** — a deliberate tab pick back to chat survives until the user leaves and re-enters the session, at which point a session whose finished turn produced something switches again.
- **Binary formats are handed to the sidebar** — `.docx`, `.pptx`, and `.pdf` have no inline preview; they list with their badges and are rendered by the right-sidebar preview or the OS default application.
- **The list follows the session log window** — a long session whose early turns fall outside the loaded window loses those entries from the list; batch export and cross-session aggregation are the deferred workbench v2.

### Dev Note

None.
