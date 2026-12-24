# CAD 来源契约样例

[English](README.md) | 中文

这些文件固定 T01 的字段含义、引用关系和摘要算法，不是可直接交付的案件数据。JSON 文件为便于携带各保留一个末尾换行；内容寻址摘要按下文所列规范化 JSON 字节计算，不包含换行。未来 `serialize*` 函数也输出规范化字符串，写入字节存储时不得额外加入格式字符。

## 样例

- `bundle-cad-studio-authored.json`：有 `.FCStd` 特征文档、参数文件和 STEP 导出，证据水平为 `authored`。
- `bundle-step-export-only.json`：只有 STEP，限制说明明确为“不能从此包重建建模过程”。
- `registry-sample.json`：两个部件的稳定身份、名称、别名和状态。登记表不保存 numeral。
- `binding-sample.json`：引用指定登记版本，把部件绑定到不透明 CAD 对象和锚点规则；没有“最近一次解析结果”。
- `state-assembled.json`：从 authored 来源派生装配状态，记录作者给出的关节值和实际派生导出。

## 字段归属

`宿主` 表示由宿主生成、计算或按规则写入；`提供方` 表示外部工具报告，宿主仍需校验；`作者` 表示用户或代理提供的配置，不构成审批；`人工确认` 只能由有权限主体签发的回执产生。这组样例没有人工确认结论。

### `cad_source_bundle`

| 字段 | 归属 | 规则 |
| --- | --- | --- |
| `schemaVersion`, `scope` | 宿主 | 由格式版本和当前作用域写入，调用方不能把自己声明成另一个案件。 |
| `evidenceLevel` | 宿主 | 根据实际包含的建模源和导出文件判定；提供方声明不决定证据水平。 |
| `provider.providerId`, `provider.adapterVersion`, `provider.kernel` | 提供方 | 适配器和 CAD 内核报告；人工导入使用 `manual-import`。 |
| `sourceFiles[].role`, `format`, `encoding`, `nameHint` | 提供方 | 描述文件用途和编码；`nameHint` 只供展示，不参与路径解析，脚本永不执行。 |
| `exportFiles[].format`, `unit`, `options` | 提供方 | 导出设置；宿主核对其与媒体类型、实际字节和投影要求一致。 |
| 所有 `content.ref`, `sha256`, `mediaType` | 宿主 | 对实际原始字节计算 sha256，由当前存储后端分配 ref，并按已发布白名单验证 mediaType。 |
| `geometryIdentity.algorithm`, `value` | 提供方 | 比较方法和结果，只用于解释变化，不代替精确文件摘要或审批。 |
| `limitations` | 宿主 | 根据证据水平写入，并可并入提供方声明；`export-only` 必须表明不能重建建模过程。 |

### `cad_component_registry` 与标号表

| 字段 | 归属 | 规则 |
| --- | --- | --- |
| `schemaVersion`, `scope` | 宿主 | 版本和作用域由宿主写入。 |
| `components[].componentId` | 宿主 | 首次登记时创建，此后不随名称、别名、状态、标号或图号变化。 |
| `components[].name`, `aliases`, `status` | 作者 | 可经登记操作修改并形成新版本。 |
| numeral 分配 | 作者请求、宿主提交 | 由独立标号表保存 `componentId → numeral`。登记 JSON 不含 numeral，避免两份可改事实。 |

### `cad_binding_table`

| 字段 | 归属 | 规则 |
| --- | --- | --- |
| `schemaVersion`, `scope` | 宿主 | 版本和作用域由宿主写入。 |
| `componentRegistry` | 宿主 | 引用保存映射时选定的不可变登记版本，不指向可移动当前指针。 |
| `rows[].componentId` | 作者选择、宿主核对 | 必须存在于所引用的登记版本。 |
| `rows[].providerId` | 作者 | 明确选择解析提供方，不回退到其他提供方。 |
| `rows[].cadObject` | 提供方 | 提供方命名空间内的不透明对象引用；宿主不解析内部语法，也不用面、边或坐标代替。 |
| `rows[].role` | 作者 | 零件、子装配或特征。 |
| `rows[].anchorRules[]` | 作者 | 稳定 `ruleId`、封闭规则类型及参数；候选坐标只写入后续解析快照。 |

### `cad_state_manifest`

| 字段 | 归属 | 规则 |
| --- | --- | --- |
| `schemaVersion`, `scope` | 宿主 | 版本和作用域由宿主写入。 |
| `stateType`, `authorParameters` | 作者 | 作者指定装配、工作或爆炸状态及关节值；这不是事实或法律结论。 |
| `parentBundle` | 宿主 | 指向实际父来源的不可变引用。 |
| `provider` | 提供方 | 执行派生的适配器和版本。 |
| `derivedExport` | 宿主 | 对实际派生的模型原始字节计算摘要并分配引用。 |

## 摘要复算

规范化 JSON 使用 UTF-8、对象键按 Unicode code point 排序、无多余空白、`ensure_ascii=false`。当前样例摘要：

| 资源 | 规范化 JSON sha256 |
| --- | --- |
| `cad_component_registry` | `aceba41bd8c1a9b15a53dc950dc27f6758ab32c3294e82ba22a01abdd1246877` |
| authored `cad_source_bundle` | `a5597e8b76f5d8f407f840da4b1c7baf60980c4cc8550bf22b5be7865aaeeb16` |
| export-only `cad_source_bundle` | `2267db0a3347cd341863a34f685d2caa5d6f0c03b3fc05b061b8b955b9cd77fe` |
| `cad_binding_table` | `3400ce34b433302aaeb216dc01c4c752cfae32320be9ef8f1a540c7cdc365f64` |
| `cad_state_manifest` | `972d40036d6202744a396f05a811dfb9d839821f952441b9d207a879d4f8dc33` |

样例没有把原始模型字节复制进仓库，但以下定义使文件引用可复算：

| 原始字节 | 定义 | sha256 |
| --- | --- | --- |
| FCStd 占位 | `PK\x03\x04fixture-fcstd-bracket-v1\xff\x00` | `c6fe2137386f4840e115f95c1c752c1b2de973e2df823582a75200fe08314dc8` |
| 参数占位 | `{"height":40,"length":120,"width":80}` | `4d7274c2f2888bfa20c4e58116aa63118b0ec06bbb711d7e21425a1ec76552d2` |
| STEP 占位 | 下方字节字面量 | `f3223e0ef0af857f19df26dc2cb5d60717deac94b75ba349923da7a966035ae1` |
| 装配 STEP 占位 | 下方字节字面量 | `e3c77334f6b5d08d8e22e0acc85bcf11dfbb9c253af6a7bbe1d423c726bc1b57` |

原始字节的完整定义如下，均按 Python bytes 字面量解释：

```python
FCSTD = b"PK\x03\x04fixture-fcstd-bracket-v1\xff\x00"
PARAMS = b'{"height":40,"length":120,"width":80}'
STEP = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION('fixture bracket','2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
ASSEMBLED_STEP = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION('fixture assembled bracket','2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
```

这些字节是摘要和二进制往返测试材料，不是可导入的 CAD 文件。T02/T05 使用真实 FreeCAD 导出验证格式，不能把合成 STEP 当作几何证据。
