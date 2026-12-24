# CAD source contract fixtures

English | [中文](README.zh.md)

These files freeze the field meanings, reference relationships, and digest algorithms for T01. They are not case data ready for delivery. Each JSON file keeps one trailing newline for repository portability; content-addressed digests are calculated over the canonical JSON bytes described below, without the newline. Future `serialize*` functions also return canonical strings, and byte storage must not add formatting characters.

## Samples

- `bundle-cad-studio-authored.json`: contains an `.FCStd` feature document, a parameter file, and a STEP export; its evidence level is `authored`.
- `bundle-step-export-only.json`: contains only STEP; its limitation states explicitly that the modeling process cannot be rebuilt from this bundle.
- `registry-sample.json`: stable identities, names, aliases, and statuses for two components. The registry does not store numerals.
- `binding-sample.json`: references a specific registry version and binds components to opaque CAD objects and anchor rules; it contains no latest resolution result.
- `state-assembled.json`: derives an assembled state from the authored source and records author-supplied joint values and the actual derived export.

## Field ownership

`Host` means generated, calculated, or written by host rules; `provider` means reported by an external tool and still verified by the host; `author` means configuration supplied by a user or agent and does not constitute approval; `human confirmation` can only be produced by a receipt issued by an authorized subject. These samples contain no human confirmation conclusions.

### `cad_source_bundle`

| Field | Owner | Rule |
| --- | --- | --- |
| `schemaVersion`, `scope` | Host | Written from the format version and current scope; a caller cannot declare itself into another case. |
| `evidenceLevel` | Host | Determined from the modeling sources and exports actually included; a provider declaration does not determine the evidence level. |
| `provider.providerId`, `provider.adapterVersion`, `provider.kernel` | Provider | Reported by the adapter and CAD kernel; manual import uses `manual-import`. |
| `sourceFiles[].role`, `format`, `encoding`, `nameHint` | Provider | Describe file purpose and encoding; `nameHint` is display-only, never used for path resolution, and scripts never execute. |
| `exportFiles[].format`, `unit`, `options` | Provider | Export settings; the host checks agreement with media type, actual bytes, and projection requirements. |
| All `content.ref`, `sha256`, `mediaType` fields | Host | Compute sha256 over actual raw bytes, allocate the ref through the current storage backend, and validate mediaType against the published allowlist. |
| `geometryIdentity.algorithm`, `value` | Provider | Comparison method and result, used only to explain changes; neither replaces an exact file digest nor approval. |
| `limitations` | Host | Written from the evidence level and may include provider statements; `export-only` must state that the modeling process cannot be rebuilt. |

### `cad_component_registry` and the numeral table

| Field | Owner | Rule |
| --- | --- | --- |
| `schemaVersion`, `scope` | Host | Version and scope are written by the host. |
| `components[].componentId` | Host | Created on first registration and never changes with name, aliases, status, numeral, or figure number. |
| `components[].name`, `aliases`, `status` | Author | Modified through registration operations to form new versions. |
| numeral assignment | Author request, host commit | The separate numeral table stores `componentId → numeral`. Registry JSON contains no numeral, avoiding two mutable copies of the fact. |

### `cad_binding_table`

| Field | Owner | Rule |
| --- | --- | --- |
| `schemaVersion`, `scope` | Host | Version and scope are written by the host. |
| `componentRegistry` | Host | References the immutable registry version selected when saving the mapping, never a movable current pointer. |
| `rows[].componentId` | Author selection, host check | Must exist in the referenced registry version. |
| `rows[].providerId` | Author | Explicitly selects the resolving provider; there is no fallback to another provider. |
| `rows[].cadObject` | Provider | Opaque object reference in the provider namespace; the host does not parse its internal syntax or substitute face, edge, or coordinate identifiers. |
| `rows[].role` | Author | Part, subassembly, or feature. |
| `rows[].anchorRules[]` | Author | Stable `ruleId`, closed rule kind, and parameters; candidate coordinates are written only to later resolution snapshots. |

### `cad_state_manifest`

| Field | Owner | Rule |
| --- | --- | --- |
| `schemaVersion`, `scope` | Host | Version and scope are written by the host. |
| `stateType`, `authorParameters` | Author | The author selects the assembled, working, or exploded state and joint values; this is not a factual or legal conclusion. |
| `parentBundle` | Host | Immutable reference to the actual parent source. |
| `provider` | Provider | Adapter and version that performed the derivation. |
| `derivedExport` | Host | Computes a digest over the actual derived model bytes and allocates a reference. |

## Digest reproduction

Canonical JSON uses UTF-8, sorts object keys by Unicode code point, contains no extra whitespace, and uses `ensure_ascii=false`. Current sample digests:

| Resource | Canonical JSON sha256 |
| --- | --- |
| `cad_component_registry` | `aceba41bd8c1a9b15a53dc950dc27f6758ab32c3294e82ba22a01abdd1246877` |
| authored `cad_source_bundle` | `a5597e8b76f5d8f407f840da4b1c7baf60980c4cc8550bf22b5be7865aaeeb16` |
| export-only `cad_source_bundle` | `2267db0a3347cd341863a34f685d2caa5d6f0c03b3fc05b061b8b955b9cd77fe` |
| `cad_binding_table` | `3400ce34b433302aaeb216dc01c4c752cfae32320be9ef8f1a540c7cdc365f64` |
| `cad_state_manifest` | `972d40036d6202744a396f05a811dfb9d839821f952441b9d207a879d4f8dc33` |

The samples do not copy raw model bytes into the repository, but the following definitions make the file references reproducible:

| Raw bytes | Definition | sha256 |
| --- | --- | --- |
| FCStd placeholder | `PK\x03\x04fixture-fcstd-bracket-v1\xff\x00` | `c6fe2137386f4840e115f95c1c752c1b2de973e2df823582a75200fe08314dc8` |
| parameter placeholder | `{"height":40,"length":120,"width":80}` | `4d7274c2f2888bfa20c4e58116aa63118b0ec06bbb711d7e21425a1ec76552d2` |
| STEP placeholder | byte literal below | `f3223e0ef0af857f19df26dc2cb5d60717deac94b75ba349923da7a966035ae1` |
| assembled STEP placeholder | byte literal below | `e3c77334f6b5d08d8e22e0acc85bcf11dfbb9c253af6a7bbe1d423c726bc1b57` |

The complete raw-byte definitions follow and are interpreted as Python bytes literals:

```python
FCSTD = b"PK\x03\x04fixture-fcstd-bracket-v1\xff\x00"
PARAMS = b'{"height":40,"length":120,"width":80}'
STEP = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION('fixture bracket','2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
ASSEMBLED_STEP = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION('fixture assembled bracket','2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
```

These bytes are digest and binary round-trip test material, not importable CAD files. T02/T05 use real FreeCAD exports to verify formats and cannot treat synthetic STEP as geometric evidence.
