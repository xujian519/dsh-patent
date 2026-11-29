# pdf-lib review for figure page numbers

| Item | Result |
| --- | --- |
| Version | `pdf-lib@1.17.1` |
| License | MIT |
| Runtime dependencies | `@pdf-lib/standard-fonts`, `@pdf-lib/upng`, `pako`, `tslib` |
| Module layout | `main: cjs/index.js`, `module: es/index.js`, `types: cjs/index.d.ts`; no `exports` map |
| Decision | Accepted for PR-1, conditional on the full build and CI checks below |

## Spike evidence

- A temporary ESM package imported `{ PDFDocument, StandardFonts, rgb }` through the repository's `tsx`; the import and top-level await succeeded.
- The spike created a 3-page PDF, loaded it, embedded Helvetica, drew `1/3`, `2/3`, and `3/3`, and saved the result. Reloading reported 3 pages. `pdftotext` extracted all three page numbers.
- `writeFileAtomic` accepts `string | Uint8Array` (`packages/util/atomic-write/src/index.ts:104`), so the stamped byte array can use the existing atomic write.

## Remaining checks owned by PR-1

- `pnpm run build:check` against the `patent-document` package under NodeNext resolution.
- `pnpm run build:artifacts` verifies the tsdown bundle.
- `pnpm run hygiene` verifies the workspace and NodeNext consumer checks.
- macOS and Windows CI, including the source-launch path that imports `patent-document`.
- Failure behavior for encrypted or corrupt PDFs: keep the PDF and return a warning.

## Rejection fallback

If the dependency fails the remaining checks, PR-1 degrades to DOCX-only page numbers and records the PDF limitation. That fallback needs product confirmation; it is not a silent default.
