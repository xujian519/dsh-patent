# Agent Note: Loop replay and scheduled race testing

Status: proposed

English | [中文](2026-06-11-deterministic-and-stress-testing.zh.md)

## Problem

[Recorded scenarios](../../../../docs/testing.md) cover selected Session histories. A loop test can exercise a new event ordering without comparing the resulting conversation with a fresh replay. A single execution can also miss ordering-dependent inbox failures.

## Update 2026-08-30

A full-repo scan re-measured the premises. The `setTimeout` sleep debt is gone: the only remaining occurrences in `packages/*/tests` drive the webworker timer API under test, not synchronization sleeps, so proposal 1 has nothing left to ban. Proposals 2 and 3 remain unlanded, and the inbox wakeup race is still verified only by the original hand-run.

## Update 2026-09-13

Proposal 3 now has its own tracking item: [Issue #121](https://github.com/xujian519/dsh-patent/issues/121) carries the range, budget, failure-consumption, and negative-control decisions. Note that the Vitest 4 option names differ from this note's `--repeat`/`--shuffle` wording: repetition is the `test.repeats` option (the CLI has no `--repeat`), and random order is `--sequence.shuffle`.

## Update 2026-09-14

Proposal 3 is implemented. The nightly race-stress job runs the focused suite with repeats and shuffle via `pnpm run test:race-stress`; details are in `.agents/notes/implemented/testing/2026-09-14-race-stress-job.md`.

## Proposal

After each loop test, replay its committed log into a fresh Session and compare `deriveMessages()` with the original. Preserve the original failure if teardown and replay both fail.

Run the loop and inbox suites nightly with shuffled test order and repeated runs. Record the seed and iteration of each failure for reproduction. Follow the [CI reliability guidance](../../../skills/dsh-ci-test-reliability/SKILL.md) on observable synchronization and deterministic regression tests.

## Alternatives considered

**Ban every `setTimeout` in tests.** A timer can be the behavior under test or a failure deadline. A blanket ban cannot tell those uses from a sleep that guesses when a dependency is ready.

**Rely exclusively on recorded scenarios.** They verify specific transcripts. A shared replay check also covers new histories produced by unit tests.

## Acceptance criteria

- A deliberately divergent replay fails through the shared loop fixture.
- The scheduled job reports each failure, including its seed and iteration, even when later runs pass.

## Risks

Replay adds cost to every loop test. Repeated runs can expose a race without isolating it. Each failure still needs a deterministic regression.
