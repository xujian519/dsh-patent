# DSH Patent

[![CI](https://github.com/xujian519/dsh-patent/actions/workflows/ci-fork.yml/badge.svg)](https://github.com/xujian519/dsh-patent/actions/workflows/ci-fork.yml) [![Status: developer preview](https://img.shields.io/badge/status-developer_preview-orange)](SAFETY.md) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Node.js ^24.22.3 || >=26.13.1](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-339933?logo=nodedotjs&logoColor=white)](package.json) [![pnpm 11.28.5](https://img.shields.io/badge/pnpm-11.28.5-F69287?logo=pnpm&logoColor=white)](package.json) [![Upstream: DeepSeek Harness](https://img.shields.io/badge/upstream-DeepSeek_Harness-1f6feb)](https://github.com/deepseek-ai/deepseek-harness)

English | [中文](README.md)

**DSH Patent** is the patent-and-legal-practice fork of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The upstream harness by [DeepSeek AI](https://deepseek.com) treats every part of the product as a plugin — the model adapter, the tool registry, the session log, the agent loop itself, each replaceable from configuration. The fork keeps that **everything-is-a-plugin** architecture, powered by [Cordis](https://github.com/cordiverse/cordis) ([design paper](https://arxiv.org/abs/2608.25512)), and adds full-chain patent figure engineering, a structured invention representation, deterministic quality gates, and end-to-end Chinese patent filing on top of it.

Upstream documentation: [https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

At a glance: **30 patent/legal domain packages · 159 built-in skills · 13 figure tools · 4,583 TypeScript tests · 1,824 docs in Chinese and English**.

> **Developer preview.** This fork iterates rapidly and **will make compatibility-breaking changes**. Outputs are drafting assistance, **not formal legal advice**. Read the [safety notice](SAFETY.md) before running the project.

## What makes it different

### Patent figures: full-chain engineering from CAD models to submittable sheets

Figures are the most heavily engineered part of this fork: **13 dedicated figure tools and 20 figure submodules** cover the entire production lifecycle. That depth of engineering is rare among open-source patent tools.

- **Real CAD projection**: local FreeCAD (TechDraw) projects STEP/IGES/BREP 3D models into isometric/multiview black-and-white line art, with reference numerals anchored to real projected vertices — not schematic boxes; 10 more CAD-specific modules handle binding, component registries, geometry confirmation, geometry facts, and waivers;
- **Layered PDIR artifact**: a case-level semantic layer (PDIR-S) is separated from a millimeter-precise coordinate layer (PDIR-G) where only the Solver may write coordinates; `build_pdir_figure_artifact` compiles the deliverable figure artifact;
- **Bidirectional text-figure consistency**: the figure-reference table stays number-by-number consistent with the specification and claims (Rule 21(2) of the Implementing Regulations); `check_claim_figure_coverage` deterministically checks that claim features appear on the figures, leaving semantic judgment to human review;
- **Visual defect review**: `verify_patent_figure` catches defects only visible on the drawing — numerals crossed by lines, intersecting leader lines, text below minimum height;
- **Multimodal understanding and search**: `analyze_patent_figure` recognizes structural/flowchart/circuit/block/schematic/exploded/section drawings and drafts figure descriptions; `search_patent_figure` retrieves figures by technical feature, component, or numeral;
- **Jurisdiction-aware sheet assembly**: `assemble_patent_figures` places figure numbers per target jurisdiction (图1 / Fig. 1 / FIG. 1; numbered per sheet in China, unnumbered for PCT/USPTO single sheets), and after human approval issues a content-addressed receipt before filing-package read-back verification and electronic delivery checks.

### Patent mode and Legal mode, shipped with the Web UI

| Agent preset | Covers |
|---|---|
| **Patent Mode** (专利模式) | Disclosure analysis, prior-art search, novelty and inventive-step analysis, claim and specification drafting, office-action responses, invalidation, reexamination, and infringement comparison — with 16 patent skills and a 9-item pre-delivery quality gate |
| **Legal Mode** (法律模式) | 130 legal skills across 13 practice areas (litigation, employment, corporate, commercial, IP, AI/data compliance, …), including drafting from 105 official PRC Supreme People's Court document templates; statute-citation verification, evidence assessment, case and regulation lookup, legal-service quality gates |
| **Patent Flow** (专利流程) | 7 workflow skills — intake, filing, prosecution, contested proceedings, docketing, grant and annuities, PCT and foreign filing — covering the full application lifecycle |

Base presets (chat / standard / minimal) are also included. The patent preset ships a **benchmark-driven self-evolution loop**: agent state is optimized against a private rubric, rolled back when the score does not improve, with versioned whole-state snapshots kept fully isolated from real matters. All presets ship with the Web UI bundle.

### The PFIE quad: a structured representation of the invention

Disclosures are parsed into a **PFIE quad** — Problem, Insight, Feature, Effect — used as the shared intermediate representation across search, drafting, and review:

- Every insight **must carry a verbatim source anchor** and is confirmed by the inventor before it feeds downstream steps;
- Semantic relation review follows the Problem–Insight–Solution–Effect ([PISE](reports/2026-12-22-pfie-pise-implementation-plan.md)) approach: the three relations insight⇒solution, solution⊨problem, and solution⇒effect each get a supported / gap / uncertain verdict, with quotes located programmatically;
- Invention exploration candidates (clarify / decompose / evaluate / extend) are isolated from the fact layer; they enter a new run only after the inventor confirms them and adds supporting evidence.

Design and implementation: the [patent-mode design doc](docs/patent-mode-design.md) (Chinese).

### Quality gates are code, not prompts

- **Statute-citation verification**: `law_verify` / `legal_law_verify` check each citation with six verdicts, including proposition-level "cited proposition does not match";
- **Pre-delivery gate**: 9 mandatory checks — citation verification, search evidence chain, no mental arithmetic on deadlines or fees, bidirectional figure-reference consistency, and figure review;
- **Approval gates**: workflow approvals cannot be self-declared by the model; they go through the approval service;
- **Filing review**: `filing_review` runs eight fixed checks and produces content-addressed receipts;
- **Deterministic evidence scoring**: relevance / legality / authenticity scored by procedure against the eight evidence categories of the PRC Civil Procedure Law — no model calls;
- **Adversarial examiner, three-layer isolation**: office-action responses are cross-examined by an independent "opposing examiner" model that reads only the office action and the claims — never your own reasoning artifacts — with an output leak scan; disagreements are reported as agreement / disagreement / missed_by_baseline;
- **Verbatim anchor checks**: specification quotes produced by the model must match the source text character-for-character with coordinates filled back in; failure to locate fails the stage;
- **Deterministic rules and checklists**: 71 checker rules (47 scenario + 24 reasoning-pattern) and three domain defect checklists totaling 91 items (30/28/33), each either machine-judged or explicitly left to a human; a deterministic **slop engine** scores claims and responses on five dimensions against a 43-point rubric, with length budgets calibrated on 10 real response drafts.

### End-to-end Chinese patent filing

- **CNIPA drafting and electronic delivery**: DOCX format assertions on draft applications → verification of the official WORD-to-XML filing package → a three-stage electronic-delivery report, ending at "ready for manual submission";
- **Multi-source search**: Google Patents keyword/boolean search, CNIPR full text and legal status, and a PatSnap channel, with three-channel fallback for PDF retrieval;
- **Deterministic deadlines and fees**: service and period rules under the Implementing Regulations, holiday rollover, PCT 30/32-month terms, and official/annuity fee quotes (amounts only ever transcribed, disclosed as verified / unverified / unrecorded).

### Drafting knowledge base

- **Statute assets**: 18 statute YAML files ship with the packages, covering four layers — law, administrative regulation, departmental rule, and judicial interpretation (Patent Law, Implementing Regulations, Examination Guidelines, Infringement Interpretations I/II, …);
- **Legal corpus**: 30,000+ invalidation and reexamination decisions, the Examination Guidelines, and a knowledge graph install via guided bootstrap; inventive-step analysis pulls a four-step, source-traceable evidence pack from the corpus;
- **TRIZ**: 40 inventive principles, the 39×39 Altshuller matrix, and separation principles, shipped as read-only lookup assets;
- **18 writing patterns**: embodiment matrices, pre-embedded Article 33 amendments, Markosh subordinate alternatives, numeric-range fallbacks, and more — matched deterministically, so the same query always yields the same result.

### Multi-agent teams

A 14-role patent team catalog (including illustrator and document specialist) with 12 team-scheduling tools, so a matter can be staffed and dispatched by role.

### Built-in workflows

`patent_workflow_run` ships 9 workflows: disclosure analysis → novelty → inventive step → patentability → office-action response → invalidation → reexamination → infringement analysis → filing pre-check, with approval gates and review fallback. Workflows run on a BSP graph engine: per-superstep checkpoints survive crashes, reducers merge deterministically, and unavailable dependencies degrade data-level instead of failing the run. The full tool surface is in the [tool catalog](docs/tool-catalog.md).

### Platform: Web UI, desktop, and SDK

- **Web UI**: 75 UI plugin packages — a patent workbench (PDIR-S component tree, four-state checks, issue-to-source lookup), a hosted writing session (staged candidates, snapshots, export, DOCX extraction), a delivery studio that shows the model's claimed quality gates **side by side** with actual machine checks, browser-based approvals with remote pairing;
- **Desktop app**: an Electron shell packaged for macOS (Intel / Apple Silicon), Windows (x64 / ARM64), and Linux, with stable / develop / nightly auto-update channels; an unsigned GitHub Release path exists for environments without code-signing;
- **Python SDK**: `deepseek-harness-sdk` (high-level turns API + subprocess JSON-RPC) plus a runtime wheel that needs no system Node.js;
- **Auditability and safety**: model-visible means logged — every model request is reconstructable from the session event log; file writes are confined to the workspace; approvals fail closed, are single-use, and are written to the audit log;
- **Engineering discipline**: 4,583 TypeScript test files, nightly race-stress runs, 16 performance benchmark scenarios, 27 CI workflows, dual-format SBOM in-tree, and telemetry that can be disabled.

## Real screenshots

Captured from real runs: the figure workbench shows a desensitized demo case; the Legal-mode session and the headless output are real model rounds reading the demo disclosure.

![Figure workbench — PDIR component tree and per-item checks](assets/workbench.jpg)

*Figure workbench: figure versioning, item-by-item checks (leader-line rules, text-vs-line conflicts, semantic layer left to human review) and the PDIR component tree.*

![Legal-mode session — real model round](assets/legal-session.jpg)

*Legal Mode: a real model round reads the disclosure and summarizes it in three sentences.*

![Real headless output](assets/headless-terminal.png)

*Headless — real command-line output of `pnpm dsh --profile headless`.*

<a id="run"></a>

## Quick start

| Requirement | Version | Notes |
|---|---|---|
| Node.js | `^24.22.3 \|\| >=26.13.1` | Pinned by `engines` in [`package.json`](package.json). |
| pnpm | `11.28.5` | Pinned by `packageManager`. |
| DeepSeek API key | — | From [platform.deepseek.com](https://platform.deepseek.com/). Required for model calls, not for boot. Enter it in the Web UI (**Settings → Models**) or set `DEEPSEEK_API_KEY` in the environment (a root `.env` also works). |

<a id="run-from-source"></a>

### 1. Build and launch the Web UI

Fork capabilities are built from this repository; the published upstream package does not include them.

```sh
git clone https://github.com/xujian519/dsh-patent.git
cd dsh-patent
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` prepares the repository artifacts; `pnpm dsh web` serves those built artifacts without rebuilding. The Web UI starts at `http://127.0.0.1:3080` and opens in your default browser. Pass `--no-open` to run the server without opening a browser; an SSH launch prints the host URL only, because the SSH client or editor owns the local forwarded address.

### 2. Run your first patent task

1. Start the Web UI as above and open **Settings → Models** to enter your DeepSeek API key.
2. Open a matter: create a folder under your work root (`workbenchCaseRoot`; for example `~/patent-work/<case-number>/`) with a `_matter-log.md` inside. One repository holds many matters — do not open a separate project per matter.
3. Create a task and select the **Patent Mode** (专利模式) agent preset.
4. Describe the work, for example: *"Read the disclosure document in this workspace and list the technical problem, the inventive concept, the key technical features, and the technical effects."*

The matter folder and `_matter-log.md` are the truth source; the workbench ledger (SQLite under `~/.dsh/workbench`) stores metadata and `workspace_path` only. The full first-run path is in the [patent quick start](docs/user/guide/patent-quickstart.md); the design rationale is [ADR-001](docs/adr/ADR-001-matter-folder-index.md).

### Headless, without the Web UI

Set `DEEPSEEK_API_KEY` in the environment (a root `.env` also works), then:

```sh
export DEEPSEEK_API_KEY=YOUR_KEY   # required
pnpm dsh --profile headless "List the key technical features of the disclosure in this workspace"
```

### About the upstream package

`npx @deepseek-ai/dsh web` installs the upstream release, which does **not** include this fork's patent or legal capabilities. Patent features require a build from this repository.

## Documentation

| Document | Covers |
|---|---|
| [Patent quick start](docs/user/guide/patent-quickstart.md) | The full first-run path for patent work |
| [Patent-mode design](docs/patent-mode-design.md) | Presets, skills, gates, and the HITL flow design (Chinese) |
| [Tool catalog](docs/tool-catalog.md) | Parameters and behavior of every patent/legal tool |
| [Web UI guide](docs/user/guide/index.md) | Matter workbench, presets, settings |
| [ADR-001: matter folder index](docs/adr/ADR-001-matter-folder-index.md) | Why the matter folder is the truth source and what the ledger stores |
| [Architecture](docs/architecture.md) | Profiles, bundles, plugins, and the core package table |
| [Development guide](docs/development.md) | Build, test tiers, doc gates; `pnpm run dev:web` for rebuild-on-edit and `make help` for Make targets |
| [AGENTS.md](AGENTS.md) | Conventions for coding agents working in this repository |
| [Safety notice](SAFETY.md) | Experimental status, sandbox limitations, responsible use |
| [Upstream docs](https://deepseek-harness.github.io/deepseek-harness/) | The harness this fork builds on |

## Community and support

- Report bugs and request features in this repository's [Issues](https://github.com/xujian519/dsh-patent/issues).
- For the upstream DeepSeek Harness, use [upstream Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions) and the [Discord community](https://discord.gg/4MrtZUhpxg); the upstream WeChat community group and the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic belong to the upstream ecosystem.

## Contact the author

- Email: [xujian519@gmail.com](mailto:xujian519@gmail.com)
- WeChat: `ipactions` (专利律师老徐), or scan the code below:

<p align="center">
  <img src="assets/wechat-qrcode.jpeg" alt="WeChat QR code: 专利律师老徐" width="220">
</p>

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Before pushing, run the checks from [AGENTS.md](AGENTS.md) that match your change, for example `pnpm run typecheck`, `pnpm run lint`, or `pnpm run test`.

## Citation

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## License

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
