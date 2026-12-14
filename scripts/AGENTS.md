# AGENTS.md — Repository scripts

Gate scripts invoke pnpm shell-free, normalize repository-relative glob paths to `/` at ingestion, and keep platform adaptation in the gate that needs it instead of a shared platform layer. Source-ownership gates use syntax-aware discovery, guard against an empty or narrowed corpus, and test every admitted/excluded form that changes their detection boundary.

Script specs run concurrently; own every port, temporary path, and child process through teardown ([execution model](../docs/testing.md#how-specs-execute), [reliability skill](../.agents/skills/dsh-ci-test-reliability/SKILL.md)).

Compiler invocations go through [typescript-compiler.ts](typescript-compiler.ts) (`tsc-compat`; selection and CLI rules in [development.md](../docs/development.md#typescript-project-layout)). Inside a script, resolve the compiler once at command start with `resolveCommandCompiler`, launch steps with `implementationArgs`, leave `CI`/experimental switch reading to `resolveCompilerSelection`, and put any implementation difference in that module's table rather than branching in callers.

Test skips are budgeted. [`test-skip-baseline.json`](test-skip-baseline.json) records how many cases skip on each platform, and [`verify-test-skips`](verify-test-skips.ts) fails a run above its platform's count, because a skipped suite reads green: the FreeCAD STEP → TechDraw chain has no non-interactive install, so the lane that can never run it looked covered. Skips differ per platform — each runs what the others cannot — so raise a budget deliberately with `--update` when the new skip is intended, never by widening a suite silently.
