# Vendored VibeOffice Quire read-only preview assets

- Upstream: https://github.com/tcchen2026/VibeOffice
- Commit: 1b035e690c6ce64f56bdf487bde798eda06e271d
- License: Apache-2.0 (see LICENSE, oss-licenses.html, and the component license files)
- Copied paths: public/quire, public/common, public/fonts, public/icons, public/manifest.webmanifest, public/oss-licenses.html, public/oss-licenses.js, LICENSE
- Local patches:
  - quire/index.html: connect-src 'self' data: blob: https://vibeoffice.work ipc: https://ipc.localhost; -> connect-src 'self' data: blob:;
  - quire/index.html: insert <script src="./dsh-preview.js"></script> before </body>
  - common/suite.js: disable the service-worker registration/unregistration block
- Repository-owned bridge: `quire/dsh-preview.js` is preserved across vendor runs.

Re-sync from a VibeOffice checkout and verify the manifest:

```sh
node scripts/vendor-vibeoffice.mjs --source /path/to/VibeOffice
node scripts/vendor-vibeoffice.mjs --check
```
