# Patent process agent preset

English | [中文](patent-flow.zh.md)

The `patent-flow` agent preset composes a Chinese patent process-management agent on the DeepSeek Harness. This bundle declares it in `presets/patent-flow.patch.yml` and ships its seven procedure skills under `skills/patent-flow/`. It covers the lifecycle from pre-filing preparation through filing, acceptance, preliminary examination, publication, substantive examination, grant, reexamination, invalidation, PCT and foreign filing, annual fees, and deadlines. The legal baseline is the Patent Law (2020 amendment), the Implementing Regulations (2023 revision, in force 2024-01-20), and the Examination Guidelines (2026 revision, in force 2026-01-01).

## What it mounts

Beyond the standard rows a process docket needs (shell, filesystem, jobs, persistent reminders, skills, goals and the `/goal` command, plan mode, compaction, delegation, web, and the clock row that tells the model today's date), the preset mounts three patent procedure plugins:

- `@deepseek-ai/dsh-patent-deadline` — `patent_deadlines` computes the statutory and designated periods of a case from the delivery rules, the case facts, and the holiday calendar. It is the only date authority in this preset: priority windows, application-fee periods, substantive-examination requests, office-action responses, registration, annual fees with the six-month surcharge window, PCT entry, reexamination, invalidation evidence periods, and term-compensation dates all come from this tool.
- `@deepseek-ai/dsh-patent-fees` — `patent_fees` prices the fee items a case owes against the transcribed amounts in the shipped index, counting each item by its basis (per case, per claim, per page, per priority claim, per patent year, per late month) and applying a recorded fee reduction. A total is withheld while an applicable item is unverified or still needs a case fact, and the tool names what withholds it.
- `@deepseek-ai/dsh-patent-law` — `law_verify` decides a statute or guideline citation against the shipped index and reports an entry awaiting transcription as unverified instead of accepting it.

The preset also mounts `tool-document` because the host `skill-office` skills name the document tools; without that row their fallback can never yield a tool.

Against the shared row set, this preset deliberately omits five rows: `tool-plugin-market`, `present`, `tool-plugin-manager`, `tool-cordis`, and `openviking`. Each belongs to the deployment or plugin-authoring plane rather than to a patent procedure: the docket produces files in the case folder, installs no plugin, and keeps case facts on disk. `scripts/preset-mode-baseline.json` records each reason and holds this delivery mode to the shared set.

## Skills

Seven skills ship under `skills/patent-flow/`:

- `patent-flow-docket` — case folder, case registry, deadline table, append-only event log, status transitions, hand-over.
- `patent-flow-intake` — patentable-subject and procedural screening, filing-type choice, same-day invention/utility-model filing, confidentiality review, novelty grace period, priority layout, fee reduction.
- `patent-flow-filing` — document set, filing date and receipt, non-acceptance, application-fee period, priority claims and copies, divisional applications.
- `patent-flow-prosecution` — preliminary examination, publication and early publication, three-year substantive-examination request, office-action response, amendment limits, rejection.
- `patent-flow-grant-annuity` — registration, term and term compensation, annual fees and surcharges, termination and restoration, open license, evaluation report, annuity reduction.
- `patent-flow-contested` — reexamination, invalidation grounds and evidence period, patentee response and claim amendment, oral hearing, decisions and judicial review.
- `patent-flow-pct-foreign` — PCT international phase, 30/32-month entry into China, entry requirements and translations, priority and its restoration, Paris Convention, Hague designs, confidentiality review.

Each skill states the statutory anchor for a step and routes every date to `patent_deadlines`, every amount to `patent_fees`, and every citation to `law_verify`.

## Working model

The persona fixes the stage-first discipline: establish the patent type, filing or priority date, PCT entry, grant date, annuity year paid, and any pending reexamination or invalidation before answering; ask for missing facts rather than filling them with defaults. It separates general restoration under Implementing Regulations Article 6 from the special priority restoration under Article 36; it keeps the non-extendable designated periods of invalidation under Article 75; it requires confidentiality review before any foreign filing of an invention or utility model completed in China under Patent Law Article 19; and it forbids substituting a search summary for an opened official page.

The preset manages procedure, not substance. It does not draft claims or specifications, does not decide patentability, infringement, or invalidity, and does not file, pay, or waive rights on the user's behalf. Those steps route to the `patent` preset or to a patent attorney, and every filing, payment, or abandonment decision is confirmed through `ask_user_question`.

## Case folder

The docket follows the patent workspace convention: one case per subdirectory under a configurable working root, with `_case-registry.md`, `_docket.md`, and an append-only `_matter-log.md`. This preset adds `06-流程/` for the deadline table, fee table, official notices, payment receipts, and annuity ledger; the remaining directories keep the names the patent workspace layout defines. Every product carries source, version, approval, and timestamp metadata so a deadline or fee decision can be traced to a notice or receipt.

## Known limitations

- The shipped statute index is a mechanical transcription, not a legal review. `law_verify` decides existence, range, and proposition match against the transcribed text; an entry the index does not hold reports not indexed, and a guideline section the 2026 revision changed without a recorded replacement falls back to its 2023 text.
- The fee index carries Chinese official fees only. Foreign official fees and foreign-agent charges have no indexed amount and are reported as requiring a quote, never as an estimate.
- The annual-fee reduction ratios and eligibility standards come from the current fee-reduction rules; the preset requires an official page check before any reduction is relied on.
- The skills state procedure and deadlines, not examination outcomes. A case that needs a patentability, infringement, or invalidity opinion moves to the `patent` preset with its analysis skills.
