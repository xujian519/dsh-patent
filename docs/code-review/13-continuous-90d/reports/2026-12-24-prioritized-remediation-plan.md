# 2026-12-24 全量审阅问题优先级与修复方案

本报告基于固定审阅基线 `e017e55ee57` 与 2026-12-24 当前审阅台账，覆盖专利、文档、法律及直接共享调用链。当前没有生产修复落地，所有批次仍需人工批准；本报告只做问题梳理、优先级排序与修复设计。

## GitHub Issue 跟踪

总控 Issue：[xujian519/dsh-patent#1278](https://github.com/xujian519/dsh-patent/issues/1278)，Milestone：[90天持续审阅 · 2026-12-24 修复计划](https://github.com/xujian519/dsh-patent/milestone/11)。

| 层级 | 工作包 | Issue | 发现数 |
|---|---|---|---:|
| P0 | 文件系统与权限隔离 | [#1279](https://github.com/xujian519/dsh-patent/issues/1279) | 5 |
| P0 | 网络与浏览器隔离 | [#1280](https://github.com/xujian519/dsh-patent/issues/1280) | 4 |
| P0 | 数据丢失与资源耗尽 | [#1281](https://github.com/xujian519/dsh-patent/issues/1281) | 3 |
| P0 | 法条身份与门禁误判 | [#1282](https://github.com/xujian519/dsh-patent/issues/1282) | 7 |
| P0 | 权利要求与单位结论 | [#1283](https://github.com/xujian519/dsh-patent/issues/1283) | 3 |
| P1 | 门禁、证据与规则真值 | [#1284](https://github.com/xujian519/dsh-patent/issues/1284) | 30 |
| P1 | 工作流状态、租约与原子持久化 | [#1285](https://github.com/xujian519/dsh-patent/issues/1285) | 8 |
| P1 | 上游预算、取消与资源限额 | [#1286](https://github.com/xujian519/dsh-patent/issues/1286) | 10 |
| P2 | 专利域其余 Medium | [#1287](https://github.com/xujian519/dsh-patent/issues/1287) | 188 |
| P2 | 文档域其余 Medium | [#1288](https://github.com/xujian519/dsh-patent/issues/1288) | 31 |
| P2 | 法律域其余 Medium | [#1289](https://github.com/xujian519/dsh-patent/issues/1289) | 21 |
| P3 | 专利域 Low 批量硬化 | [#1290](https://github.com/xujian519/dsh-patent/issues/1290) | 348 |
| P3 | 文档域 Low 批量硬化 | [#1291](https://github.com/xujian519/dsh-patent/issues/1291) | 121 |
| P3 | 法律域 Low 批量硬化 | [#1292](https://github.com/xujian519/dsh-patent/issues/1292) | 35 |

## 1. 总账口径

- `findings.md` 共 814 个发现章节：High 22、Medium 286、Low–Medium 7、Low 499。
- 域分布：专利 F-PAT 596、文档 F-DOC 155、法律 F-LEG 63。
- `risk-register.md` 有 815 条风险行；High 风险行 21 条，其中 `F-LEG-018、F-LEG-019` 合并在一行，因此实际 High 发现为 22 项。
- 风险台账头部记录 816 项待处置：812 项新发现，加一项仍成立的文档历史测试缺口与三项历史专利纯测试缺口。
- 所有发现当前均为 `待批准` 或带限定条件的 `待批准`，批准语句只是后续实施授权入口，不代表已经修复。

## 2. 优先级分层

优先级按发布阻断程度和可造成的后果排序，不按严重度机械排序。F-PAT-337、F-PAT-342 虽标 Low，但会直接造成门禁误通过，因此升入 P1；四项带条件升级说明的 Medium 也先列入 P1。

| 层级 | 判定规则 | 发现数 | 领域分布 | 建议处理时点 |
|---|---|---:|---|---|
| P0 | 全部 High；可造成越权、数据丢失、错误法律/专利结论或 Host 阻塞 | 22 | 专利 14、法律 7、文档 1 | 立即，先于新功能或扩大自动执行 |
| P1 | 台账“建议优先”的 44 项非 High + 4 项条件升 High | 48 | 专利 46、文档 2、法律 0 | P0 收口后下一批 |
| P2 | 其余 Medium，按根因和模块分批 | 240 | 专利 188、文档 31、法律 21 | P0/P1 之后滚动修复 |
| P3 | 其余 Low–Medium 与 Low，按共享根因合并 | 504 | 专利 348、文档 121、法律 35 | 收口与硬化阶段 |

工作量估算：P0（S 8、S–M 3、M 11）；P1（XS 2、S 31、S–M 1、M 14）；P2（XS 24、S 144、S–M 20、M 50、L 1、未估 1）；P3（XS 228、S 247、S–M 6、M 23）。工作量是单批实现与聚焦回归的粗略规划值，不包含等待人工口径决定的时间。

## 3. P0 修复路线

P0 目标不是一次改完全部，而是按五个可独立回滚的工作包提交。每一项都必须先有失败回归，再修实现，再验证正常路径未回退。

### P0-1A 文件系统与权限隔离

- 覆盖：`F-PAT-160`、`F-PAT-194`、`F-PAT-224`、`F-PAT-248`、`F-PAT-272`。
- 修复方向：统一真实路径与目录身份、逐段 no-follow/目录句柄、只写新输出、读取/导出前做权限和范围校验。
- 验收重点：覆盖符号链接/硬链接/父目录替换、大小写与父段别名、输出覆盖、任意路径读写、只读导出写权限的回归与故障注入。

### P0-1B 网络与浏览器隔离

- 覆盖：`F-PAT-228`、`F-PAT-229`、`F-PAT-230`、`F-DOC-037`。
- 修复方向：按规范化 IP 分类并从 DNS 到实际连接固定地址，浏览器子资源和页面跳转同样过私网守卫；打印回退页移入无应用源权限的隔离上下文。
- 验收重点：覆盖 IPv4-mapped/compatible IPv6、DNS 重绑定、重定向/子资源、loopback 元数据、同源弹窗脚本权限的真实浏览器与网络桩测试。

### P0-2 数据丢失与资源耗尽

- 覆盖：`F-LEG-030`、`F-PAT-264`、`F-PAT-603`。
- 修复方向：SQLite 使用一致性备份 API 保留 WAL；所有读取先验大小、流式/有界加载；循环展开改为有界公式并拒绝超大区间。
- 验收重点：覆盖活跃 WAL 提交后安装、并发写快照、声明/实际大小与分块流、超大区间端点相等的超时/进程隔离测试。

### P0-3A 法条身份与门禁误判

- 覆盖：`F-PAT-161`、`F-LEG-018`、`F-LEG-019`、`F-LEG-034`、`F-LEG-035`、`F-LEG-036`、`F-LEG-058`。
- 修复方向：建立唯一的条/款/项/目与修正条身份文法，缺失索引或未识别不能回退成更宽有效条；law_verify 必须证明全部引用与命题已核验后才能通过。
- 验收重点：覆盖中文数字畸形/千位、修正条、项/款交叉、缺少 paragraphs 索引、未识别片段、零引用与真实成文门禁的真值表测试。

### P0-3B 权利要求与单位结论

- 覆盖：`F-PAT-363`、`F-PAT-364`、`F-PAT-474`。
- 修复方向：单位带维度解析并规范换算，区分合法大小写；从属权项先继承全部被引用链特征再做覆盖与风险评分。
- 验收重点：覆盖混合单位反转、mM/mm、mPa/MPa、不同量纲、嵌套从属链、缺独立权项特征的真值对照与不回归测试。

P0 执行顺序建议：先做 P0-1A 与 P0-1B，封住可实际触达的文件与网络边界；同时启动 P0-2，避免丢库、内存耗尽与事件循环阻塞；P0-3A 与 P0-3B 错开评审，因为它们会改变面向模型的法律与专利结论，必须配对照语料和误报回归。

条件升级观察项：`F-PAT-164`（图面返回写入启用后升 High）、`F-PAT-246`（若下游把 `status:'valid'` 当授权资格则升 High）、`F-PAT-379`（若下游据版本复核决定是否复核则升 High）、`F-PAT-464`（与 F-PAT-164 的联合成文校验接线）。这些项应先确认是否会在生产中进入授权/提交门禁，再决定是否并入 P0。

## 4. P1 修复路线

P1 共 48 项，建议按“先阻断错误通过，再修状态与证据，再修上游诊断”拆成小批次：

1. **门禁与证据真值**：优先处理 `F-PAT-337`、`F-PAT-342`、`F-PAT-331`、`F-PAT-329`、`F-PAT-339`、`F-PAT-345`、`F-PAT-347`、`F-PAT-344` 等会误放行或丢失证据的项；把“未评估/解析失败/证据为空”与“确认通过”分离。
2. **租约、幂等与恢复状态**：处理 `F-PAT-260` 至 `F-PAT-274` 中的任务输出、邮件交付租约、原子发布、检查点与最终验收问题；先定义状态机，再加并发屏障测试。
3. **上游预算、取消与二次通道**：处理 `F-PAT-305` 至 `F-PAT-309`、`F-PAT-318` 等取消、预算、PDF runner 与重试问题；统一 deadline 与 abort 结算，而不是逐个工具补检查。
4. **模型可见报告与安全资源**：处理 `F-DOC-044`、`F-PAT-266`、`F-PAT-271`、`F-PAT-288`、`F-PAT-301` 等外网加载、内存、扫描上限与报告截断问题。
5. **其余建议优先项**：按同一根因合并，例如集合比较、列表去重、版本摘要、布尔/否定语义；具体 48 项见附录 P1 清单。

P1 中 `F-PAT-164`、`F-PAT-246`、`F-PAT-379`、`F-PAT-464` 先问清业务口径。建议默认采用 fail-closed：未验证签名或联合复核不得产生可授权状态；若需要兼容旧回执，应以显式降级状态展示，并由产品确认迁移窗口。

## 5. P2 与 P3 批处理方案

P2 的 240 项 Medium 不应逐条开 PR。建议按共享根因聚成主题批次：

- **解析器与数值边界**：布尔/Markdown/日期/单位/页数/金额/时限的严格文法与范围检查，共享 helper，避免每处复制。
- **持久化与并发**：原子写、锁、缓存代次、取消监听、资源释放，先写故障注入与并发顺序测试。
- **模型可见输出与错误分类**：动态文本单行化、预览/渲染转义、稳定错误码、完整 schema 与截断标记。
- **上游与性能**：响应字节上限、分页/去重窗口、SQL 与内存路径一致性、流取消和超时传播。

P3 的 504 项以低风险硬化为主，但同根因应统一处理：优先批量修复参数校验、缓存/并发清理、字段投影、文档一致性与纯测试缺口；不要为每条 Low 单独引入框架或重构。P3 中若某个问题会从普通输入触发并导致错误通过，应回提到 P1/P2，而不是因标签 Low 推迟。

## 6. 依赖、顺序与人工决策

依赖原则：

- 先修共享身份与边界：真实路径身份、URL/DNS 固定、法条身份文法、数值/定时器校验、单行渲染编码。它们一次修好可关闭多个域的问题。
- 再修原子性和状态机：WAL 快照、原子发布、claim/lease、in-flight 代次、取消清理。
- 最后处理表面行为：提示词、UI 文案、渲染布局、文档生成与性能优化；不要把文案改动和核心状态机改动混在同一批。
- `F-LEG-018` 与 `F-LEG-019` 必须同批：收紧畸形中文数字与补千位支持相互依赖，不能只改一个导致合法条号漏检或畸形条号误判。

### 需要人工确认的口径

| 发现 | 严重度 | 当前待决策 | 问题 |
|---|---|---|---|
| F-PAT-164 | Medium | 待批准；接入图面返回写入后升为 High | 受管成文未执行已声明的返回记录联合校验，相关校验模块在生产路径无消费者 |
| F-DOC-021 | Medium | 待批准，需确认现有会话生效时机 | volatile 资源上限不作用于既有 Office、Excel、Rich 会话 |
| F-LEG-017 | Medium | 待批准，需确认非 1 总和归一化或拒绝 | 负权重、`NaN`、无穷或未归一化总和导致反向、恒值或非有限综合分 |
| F-LEG-016 | Medium | 待批准，需确认有说明是否算通过 | 物证缺失已说明原因时，评分承认说明但规则发现声称未说明 |
| F-PAT-173 | Low | 待批准，需确认保留公开导出或收窄文档 | README 承诺公开导出 `validateTrizAssets`，实际根入口不可导入 |
| F-PAT-175 | Low–Medium | 待批准，需确认整批拒绝或逐项未判定 | `rule-lock` 遇到混合数组会静默丢弃非字符串项，报告仍像完整检查 |
| F-PAT-176 | Medium | 待批准，需确认官方费率是否允许小数 | 费用资产接受小数百分数，计价时却按安全整数检查并抛伪溢出错误 |
| F-PAT-178 | Low | 待批准，需确认 pathEntries 是追加还是覆盖语义 | 自定义 ego `pathEntries` 时，可用性探测能看到 home local bin，而实际 spawn PATH 看不到 |
| F-PAT-187 | Medium | 待批准，当前固定随包装配不触发 | 可重绑定的附图端口绕过图片能力门发向会话当前模型，并误报实际模型 |
| F-PAT-212 | Medium | 待批准；需确认显式注入或收窄口径 | rule_check 承诺 pack 读取项目清单，默认生产路径实际只加载六条内置 base 规则 |
| F-PAT-214 | Low | 待批准；需确认不参与强制判定或仅警告 | effectiveFrom 尚未生效的规则直接参与 block 且没有资产警告，UTC 日期还造成东八区边界漂移 |
| F-PAT-246 | Medium | 待批准；若下游用作授权则升为 High | 旧审批回执只比调用方摘要就标 valid，未验证回执存在、签发者或签名 |

建议：对所有“畸形输入/缺失证据”默认 fail-closed 或明确未评估；只有业务明确允许的兼容行为才保留降级，并把降级写入结构化字段与模型报告。费用小数、现有会话资源上限、`pathEntries` 追加/覆盖、项目清单默认加载等产品语义需在对应批次开始前给出唯一口径。

每个批次的验收门禁：

1. 先为报告中的复现路径建立失败测试，再修实现；只读测试/纯测试缺口也必须有可执行的断言。
2. 运行聚焦测试、`pnpm run typecheck`、`pnpm run lint`、`pnpm run duplication`；涉及构建产物时再跑 `pnpm run build`。
3. 公开工具文本或模型可见结果变化同步更新键控 snapshot；涉及 Session/Agent Loop/SessionEventMap 时同步 TypeScript 与 Python SDK 预期输出。
4. 持久化/公开 API/配置语义变化同步 README、JSDoc，外部可见破坏性变化写 upgrade guide；每批单独回滚。
5. 每批结束把发现状态、风险行、决策记录和当日 runs 记录更新；验收只报告实际执行命令。

## 7. 推荐执行节奏

| 阶段 | 时间 | 目标 | 退出条件 |
|---|---|---|---|
| 0 | 立即至 2027-01-09 | P0-1 文件/网络隔离，P0-2 数据丢失/DoS | 22 项 High 均有 red-green 回归或明确不接受风险 |
| 1 | 2027-01-10 至 2027-01-31 | P0-3 法条/单位/权项结论，P1 门禁与状态 | P0 全关闭；P1 高影响批通过聚焦测试与 typecheck/lint |
| 2 | 2027-02-01 至 2027-02-28 | P1 余项、P2 按域主题批次 | 每个主题批次有回归证据与回滚点 |
| 3 | 2027-03-01 至 2027-03-22 | P2 收尾、P3 批量硬化与最终回归 | 未决项有负责人/风险接受记录，形成最终覆盖报告 |

如果目标按当前设置保持暂停，本计划作为恢复入口；恢复前不实施代码修改。若恢复，建议第一个动作是批准 P0-1A 与 P0-1B，或分别批准对应发现代码。

## 8. 全部发现逐项清单

以下 814 项均来自当前 `findings.md`，按 P0 → P1 → P2 → P3 排序；同一层内按域与编号排序。每一项都能回到正文定位、复现证据、最小修复建议与批准语句。

### P0（22 项）


| 发现 | 领域 | 严重度 | 工作量 | 建议批次 | 标题 |
|---|---|---|---|---|---|
| F-PAT-160 | PAT | High | M | PAT-B | F-PAT-160 工作区模式锁和模式记录按路径拼写区分同一物理目录 |
| F-PAT-161 | PAT | High | S | PAT-C | F-PAT-161 受管 delivery gate 把零引用或含未识别片段的 law_verify 记为无条件通过 |
| F-PAT-194 | PAT | High | S–M | PAT-AK | F-PAT-194 add_patent_figure_references 输出路径可覆盖原图并通过符号链接写出工作区 |
| F-PAT-224 | PAT | High | M | PAT-BO | F-PAT-224 传统留档按未规范化路径比较，别名可绕过复用/覆盖检查并登记案件外文件 |
| F-PAT-228 | PAT | High | M | PAT-BS | F-PAT-228 `paper_download` 的 IPv6 私网判断漏掉规范化后的 IPv4 映射与兼容地址 |
| F-PAT-229 | PAT | High | M | PAT-BT | F-PAT-229 URL 守卫解析 DNS 后按主机名再次 fetch，存在 DNS 重绑定窗口 |
| F-PAT-230 | PAT | High | M | PAT-BU | F-PAT-230 `paper_download` 的浏览器兜底直接打开记录页，绕过 URL 私网防护 |
| F-PAT-248 | PAT | High | S–M | PAT-CM | F-PAT-248 claims-spec 附图直接读取模型提供的任意路径，可越过会话目录嵌入本机图片或大文件 |
| F-PAT-264 | PAT | High | M | PAT-DC | F-PAT-264 电子案卷包、DOCX 与核对视图在大小校验前整文件读入，声明的内存预算可被普通大文件绕过 |
| F-PAT-272 | PAT | High | S | PAT-DK | F-PAT-272 案件与交换导出只要求 read 权限，却可向调用方指定的任意路径创建目录并复制完整案件内容 |
| F-PAT-363 | PAT | High | M | PAT-GX | F-PAT-363 混合单位区间忽略连接符前单位并直接比较裸数值，5mm 至 2cm 被改写成 2–5cm 并翻转新颖性结论 |
| F-PAT-364 | PAT | High | S | PAT-GY | F-PAT-364 新颖性单位归一先把多字母单位整体转小写，mM 碰撞为 mm、mPa 碰撞为 MPa 并制造破坏性重叠 |
| F-PAT-474 | PAT | High | M | PAT-LE | F-PAT-474 侵权覆盖把从属权利要求当独立权项判定，缺少独立权项特征时仍可据从属附加特征得出 literal 与高风险 |
| F-PAT-603 | PAT | High | S | PAT-QQ | F-PAT-603 权利要求超大引用区间的端点相等时，展开循环永不终止并永久阻塞 Host |
| F-DOC-037 | DOC | High | S–M | B15 | F-DOC-037 Web 打印回退把成品 HTML 写入同源弹窗，成品脚本获得应用源权限 |
| F-LEG-018 | LEG | High | S | LEG-C | F-LEG-018 中文数字解析接受零位置畸形并把它读成另一条有效条号 |
| F-LEG-019 | LEG | High | S | LEG-C | F-LEG-019 千位中文条号不在引用正则内，正式写法的《民法典》引用被静默忽略 |
| F-LEG-030 | LEG | High | M | LK-D | F-LEG-030 法律知识库安装直接复制主 `.db`，活跃 WAL 中已提交的数据不会进入输出库 |
| F-LEG-034 | LEG | High | S | PAT-OM | F-LEG-034 只写项不写款的法条引用在多款转录文本中放弃项定位，不存在的第 9 项仍被判 valid |
| F-LEG-035 | LEG | High | S | PAT-ON | F-LEG-035 显式款号的正文没有可解析项标记时 item 被静默忽略，不存在的第 9 项仍被理由声称一致而判 valid |
| F-LEG-036 | LEG | High | M | PAT-OO | F-LEG-036 随包法规索引均未记录 paragraphs，任意款号引用在 articleCitationFocus 中回退整条并被判 valid |
| F-LEG-058 | LEG | High | M | PAT-WF | F-LEG-058 刑法第133条之一/之二被折叠成第133条并判 valid，独立修正条在引用与索引中均不可表达 |


### P1（48 项）


| 发现 | 领域 | 严重度 | 工作量 | 建议批次 | 标题 |
|---|---|---|---|---|---|
| F-PAT-164 | PAT | Medium | M | PAT-F | F-PAT-164 受管成文没有执行图面返回联合校验，声明的版本与复核门禁只存在于无消费者模块 |
| F-PAT-246 | PAT | Medium | S–M | PAT-CK | F-PAT-246 旧审批回执仅比较调用方填写的摘要就被标成 valid，未验证存在性、签发者或签名 |
| F-PAT-260 | PAT | Medium | S | PAT-CY | F-PAT-260 质量门打回在输出上限检查前保存 output，超限内容绕过 maxTaskOutputChars |
| F-PAT-261 | PAT | Medium | M | PAT-CZ | F-PAT-261 邮箱交付租约没有 claim token，claim 不尊重有效租约且陈旧 settle 可清除或确认他人的交付 |
| F-PAT-262 | PAT | Medium | S | PAT-DA | F-PAT-262 退休成员 guard 把绝对 stateDir 当工作区相对路径拼接，默认部署下过滤与恢复拒绝同时失效 |
| F-PAT-263 | PAT | Medium | M | PAT-DB | F-PAT-263 成文先单独替换 DOCX、再单独替换交付记录，同路径并发调用可交叉发布并使两次调用都报告成功 |
| F-PAT-266 | PAT | Medium | M | PAT-DE | F-PAT-266 SVG 图号可见性只检查 text 元素与内联属性，tspan 或嵌入 CSS 隐藏的图号仍被判为合格证据 |
| F-PAT-267 | PAT | Medium | S | PAT-DF | F-PAT-267 最终验收的案级附图复核忽略 consistent=false，重算不一致但没有 issues 时会被当作通过 |
| F-PAT-268 | PAT | Medium | S | PAT-DG | F-PAT-268 物化续绑的最终内容复核复用扫描缓存，文件原地改写后仍可用旧摘要登记为新绑定 |
| F-PAT-270 | PAT | Medium | M | PAT-DI | F-PAT-270 物化先按路径 realpath 检查再按路径发布或复读，父目录替换为符号链接可越出工作区 |
| F-PAT-271 | PAT | Medium | M | PAT-DJ | F-PAT-271 本地案件包对对象和记录无大小、总量或数量上限，同步目录中的大文件会整份进入 Host 内存 |
| F-PAT-273 | PAT | Medium | S | PAT-DL | F-PAT-273 验收文件摘要校验不核对 case.figures 与 records 的对应关系，可声明错误图号/artifact 仍通过并误导父链 |
| F-PAT-274 | PAT | Medium | M | PAT-DM | F-PAT-274 空输出阶段已记为降级，质量账本仍把其通过信号计入，真实运行会生成自身无法验证的回执 |
| F-PAT-277 | PAT | Medium | S | PAT-DP | F-PAT-277 使用公开四要件的否定词会跨逗号作用并把后置否定当作肯定，明确载明的公开销售与展出被判为未发生 |
| F-PAT-280 | PAT | Medium | M | PAT-DS | F-PAT-280 共用规则引擎不识别“未提供/未公开”，明确否认的技术启示仍可满足 Must 级规则门 |
| F-PAT-281 | PAT | Medium | S | PAT-DT | F-PAT-281 多客体从权树的局部父项 0 被重映射为上一客体组的权项，跨主题引用仍无任何违规 |
| F-PAT-283 | PAT | Medium | S | PAT-DV | F-PAT-283 终稿换位审查只从“权利要求N”字面找依据，标准独立权项使覆盖缺口消失并把弱论证报成充分 |
| F-PAT-284 | PAT | Medium | S | PAT-DW | F-PAT-284 重复等同记录在核验中约定以首条为准，风险评分却采用任意一条肯定记录并计入覆盖 |
| F-PAT-288 | PAT | Medium | S | PAT-EA | F-PAT-288 禁止词扫描在第 200 次出现后直接停止，前面 200 个否定豁免项可让后面的明确红词完全消失 |
| F-PAT-291 | PAT | Medium | S | PAT-ED | F-PAT-291 摘要附图标记判定按名称是否含物理量词排除，“温度传感器1/压力传感器2”因此逃过括号错误和自动补括号 |
| F-PAT-299 | PAT | Medium | M | PAT-EL | F-PAT-299 评估身份明确排除结构化输入，但这些字段能改变违规结果，两次不同校验仍得到完全相同的 evaluated |
| F-PAT-301 | PAT | Medium | S | PAT-EN | F-PAT-301 人工审批理由最多展示两个 review_keys，实际披露工作流第三个产出被静默省略且不提示还有遗漏 |
| F-PAT-305 | PAT | Medium | S | PAT-ER | F-PAT-305 检索/元数据/法律状态工具只在第一通道后检查取消，CNIPR 回退阶段收到 abort 仍返回成功 |
| F-PAT-306 | PAT | Medium | M | PAT-ES | F-PAT-306 上游直接抛错时所述重试不会发生，第二通道也失败后还丢弃其诊断并泄漏非 PatentToolError |
| F-PAT-307 | PAT | Medium | M | PAT-ET | F-PAT-307 浏览器 PDF runner 的 ok 结果不核文件存在性或一专利一行，虚构路径可成功，重复/缺行还会制造负失败数 |
| F-PAT-308 | PAT | Medium | S | PAT-EU | F-PAT-308 PDF 回退下限把调用方的小预算放大到 1 秒，timeoutMs=1 实际 1005ms 后才返回超时 |
| F-PAT-309 | PAT | Medium | S | PAT-EV | F-PAT-309 PatSnap 解析链接与后续下载各自获得整份 timeoutMs，单腿预算在阶段切换处重新计时 |
| F-PAT-314 | PAT | Medium | S | PAT-FA | F-PAT-314 知识笔记幂等键以未转义竖线拼接字段，不同 project/title/content 三元组碰撞后第二条笔记被当成重复静默跳过 |
| F-PAT-317 | PAT | Medium | S | PAT-FD | F-PAT-317 计划信号对同一理由只保留首条，否定记录排在前面时会吞掉后面的明确主张并跳过分析阶段 |
| F-PAT-318 | PAT | Medium | S | PAT-FE | F-PAT-318 图节点总超时不包括完整重试退避，80ms 预算可先睡 500ms 再误报原节点错误 |
| F-PAT-319 | PAT | Medium | S | PAT-FF | F-PAT-319 检查点引用已删除/未知节点时默认降级后耗尽 active，并对 unfinished 图返回 completed=true |
| F-PAT-320 | PAT | Medium | S | PAT-FG | F-PAT-320 loadLatest 先按 stepIndex 排序，较早但步数更多的旧运行会压过刚完成的新运行成为“最新”检查点 |
| F-PAT-323 | PAT | Medium | S | PAT-FJ | F-PAT-323 回退信号只因前一短句含句界就拒绝新句肯定命中，明确“需要回退”可被静默漏掉 |
| F-PAT-328 | PAT | Medium | S | PAT-FO | F-PAT-328 工作流 whenOutputMatches 只验正则语法，不拦截嵌套量词，阶段输出可触发同步灾难性回溯 |
| F-PAT-329 | PAT | Medium | S | PAT-FP | F-PAT-329 一事不再理的集合比较按元素个数计数，重复理由或证据会把阻断误降为提示并放行 |
| F-PAT-331 | PAT | Medium | S | PAT-FR | F-PAT-331 spec-check 丢弃正式提交阻断的未评估项，legal-gaps 的形式检查可把缺图面证据的草案记成通过 |
| F-PAT-334 | PAT | Medium | S | PAT-FU | F-PAT-334 修改依据规范化删除小数点与数值符号，7.5 改成 75 会被视为完全未修改并通过 A33 |
| F-PAT-335 | PAT | Medium | S | PAT-FV | F-PAT-335 amendment-basis 把纯权项文本或旧 claims_draft 当成无修改，跳过真正答复正文中的修改后权利要求 |
| F-PAT-337 | PAT | Low | XS | PAT-FX | F-PAT-337 problem-check 只校验特征数组容器不校验元素，非字符串特征被静默丢弃后跳过问题复述阻断 |
| F-PAT-339 | PAT | Medium | S | PAT-FZ | F-PAT-339 引用文本同时含专利号和 D 标号时只校验专利号，伪造的 D9 可随真实专利号一起通过接地检查 |
| F-PAT-342 | PAT | Low | S | PAT-GC | F-PAT-342 novelty 接受空 assessments、无关特征与重复冲突记录，逐特征新颖性初判可无依据并标记 full 覆盖 |
| F-PAT-344 | PAT | Medium | M | PAT-GE | F-PAT-344 tighten 静默截断超长答复正文后再让模型“完整”重写，未见尾部被删除仍写入通过结果 |
| F-PAT-345 | PAT | Medium | S | PAT-GF | F-PAT-345 图领域 llmNode 只检 JSON 可解析不校验声明的 Schema，空对象或类型错误仍写成成功节点 |
| F-PAT-347 | PAT | Medium | XS | PAT-GH | F-PAT-347 图面分析 Schema 只拒绝空串不拒绝纯空白 refNumber，空白占位符被当作可用图面分析进入覆盖与形式门禁 |
| F-PAT-379 | PAT | Medium | M | PAT-HN | F-PAT-379 版本复核只比较少量 PDIR 字段，图型、视图、标注、约束与几何归属变化且摘要已变仍被判 unchanged |
| F-PAT-464 | PAT | Medium | S | PAT-KU | F-PAT-464 联合成文校验把任意一份草案更新当作完成复核，忽略 changes.requiredDraftReviews 指定的权项角色 |
| F-DOC-043 | DOC | Medium | M | B21 | F-DOC-043 XLSX 预览只限制压缩输入与单元格数，归档在预算检查前同步解压全部条目 |
| F-DOC-044 | DOC | Medium | S | B22 | F-DOC-044 Markdown 预览绕过本地路径重写器直接加载任意 HTTP(S) 图片，打开文档即触发外网与本机 GET |


### P2（240 项）


| 发现 | 领域 | 严重度 | 工作量 | 建议批次 | 标题 |
|---|---|---|---|---|---|
| F-PAT-159 | PAT | Medium | S | PAT-A | F-PAT-159 PFIE 空字符串被当作有效特征，结构一致性门禁因此误判为已有方案承接 |
| F-PAT-162 | PAT | Medium | M | PAT-D | F-PAT-162 本机恢复草稿的 editSequence 比较与替换没有跨进程串行化 |
| F-PAT-163 | PAT | Medium | 未估 | PAT-E | F-PAT-163 提交已持久化但结果引用未写入时，采用重放不会修复操作日志 |
| F-PAT-165 | PAT | Medium | S | PAT-G | F-PAT-165 专利工具与工作台接受空白审批密钥，部分读取选项允许无密钥信任签发方 |
| F-PAT-166 | PAT | Medium | S | PAT-H | F-PAT-166 共享兼容案件的操作编号未包含案件身份，相同 requestId 会在设备操作日志中跨案冲突 |
| F-PAT-167 | PAT | Medium | S | PAT-I | F-PAT-167 畸形或过宽的权利要求引用被解析为空，整项请求被误标为独立权利要求 |
| F-PAT-168 | PAT | Medium | S | PAT-J | F-PAT-168 采纳重命名候选会清除仍有未提交正文修改的恢复稿 |
| F-PAT-176 | PAT | Medium | S | PAT-R | F-PAT-176 费用百分比校验接受有限小数，但 `applyPercent` 将其当作安全整数并在计价时失败 |
| F-PAT-177 | PAT | Medium | M | PAT-S | F-PAT-177 文件工具自动绑定与显式绑定并发时，已改为他案的会话仍可继续访问先前推断的案件目录 |
| F-PAT-182 | PAT | Medium | S–M | PAT-Y | F-PAT-182 多审批门续跑总从基础运行重启，丢失最新恢复点并重复执行中间阶段 |
| F-PAT-184 | PAT | Medium | M | PAT-AA | F-PAT-184 后台任务在阶段内取消时报告失败并丢失全部恢复点 |
| F-PAT-185 | PAT | Medium | S | PAT-AB | F-PAT-185 claim_chart_build 装配遗漏取消信号，已取消调用仍会多次请求模型 |
| F-PAT-186 | PAT | Medium | S | PAT-AC | F-PAT-186 重复目标 ID 被当作多个独立证据，单份引文可让两个同名目标同时判为覆盖 |
| F-PAT-187 | PAT | Medium | S | PAT-AD | F-PAT-187 附图能力门检查配置路由，但可重绑定端口把图片实际发送到会话当前模型 |
| F-PAT-188 | PAT | Medium | S | PAT-AE | F-PAT-188 重复附图标记在警告前被静默去重，丢失同名组的后项且仍报无警告可用 |
| F-PAT-189 | PAT | Medium | S–M | PAT-AF | F-PAT-189 flexible_plan 没有普通取消续跑入口，并把取消渲染成等待审批 |
| F-PAT-190 | PAT | Medium | M | PAT-AG | F-PAT-190 flexible_plan 的 autoConfirm 用运行前旧快照覆盖并发新增的阶段 |
| F-PAT-191 | PAT | Medium | S–M | PAT-AH | F-PAT-191 多面板把不同面板的同名组件 ID 当成同一部件，两个不同部件获得同一标号 |
| F-PAT-193 | PAT | Medium | S–M | PAT-AJ | F-PAT-193 正式附图构建忽略规范化输入中的原案号，可把 A 案图形写成 B 案制品 |
| F-PAT-195 | PAT | Medium | S–M | PAT-AL | F-PAT-195 assemble_patent_figures 重新拼版只覆盖当前页，旧页和旧摘要附图仍留在交付目录 |
| F-PAT-196 | PAT | Medium | S | PAT-AM | F-PAT-196 结构线稿复用键遗漏线宽/字高下限，部署规则变化后仍返回旧警告 |
| F-PAT-197 | PAT | Medium | S | PAT-AN | F-PAT-197 结构图缓存命中直接沿用 indexed:true，索引丢失后不会补写却继续报告已索引 |
| F-PAT-199 | PAT | Medium | S | PAT-AP | F-PAT-199 PDF 续传信任 MANIFEST 的外部路径，可把输出目录外文件当作已下载专利 |
| F-PAT-200 | PAT | Medium | S–M | PAT-AQ | F-PAT-200 PDF 响应体读取没有字节上限，快速大流可耗尽内存后才做魔数校验 |
| F-PAT-201 | PAT | Medium | S | PAT-AR | F-PAT-201 附图形式聚合在缺少字高量测时静默略过 PCT/USPTO 法定下限 |
| F-PAT-202 | PAT | Medium | S | PAT-AS | F-PAT-202 申请审核的附图 finding 入参 schema 不接受复核器产出的 advisory/未评估标记 |
| F-PAT-203 | PAT | Medium | S | PAT-AT | F-PAT-203 项目规则包清单静默忽略非法 overrides 并接受空 domain |
| F-PAT-204 | PAT | Medium | M | PAT-AU | F-PAT-204 显式选择的规则层缺失或损坏时，门禁以较少规则继续运行 |
| F-PAT-205 | PAT | Medium | S | PAT-AV | F-PAT-205 激活评审覆盖的 `overrides` 容器类型错误时被静默当成空表 |
| F-PAT-207 | PAT | Medium | S | PAT-AX | F-PAT-207 “非显而易见”被计为显而易见，创造性反向结论可通过三步法与否定路径 |
| F-PAT-208 | PAT | Medium | M | PAT-AY | F-PAT-208 `structural_analysis` 把否定提及当作要素已满足，缺失即违规规则可被反向文本绕过 |
| F-PAT-209 | PAT | Medium | S | PAT-AZ | F-PAT-209 新颖性“四相同”两条规则合并后只实际要求技术方案与技术效果 |
| F-PAT-210 | PAT | Medium | S | PAT-BA | F-PAT-210 公知常识证据检查把“没有证据”“无任何教科书”当作已有证据 |
| F-PAT-211 | PAT | Medium | S | PAT-BB | F-PAT-211 技术问题提取在 120 字符处静默截断，尾部的解决手段逃过原子检查 |
| F-PAT-212 | PAT | Medium | S–M | PAT-BC | F-PAT-212 `rule_check(scope=pack)` 的模型说明承诺项目清单，生产路径实际只加载内置 base |
| F-PAT-213 | PAT | Medium | S | PAT-BD | F-PAT-213 `rule_check` 在领域过滤后没有可评估规则时仍返回无违规 |
| F-PAT-215 | PAT | Medium | M | PAT-BF | F-PAT-215 未提条款检查漏掉组合款号、第22条第4款和 A22.3 等常见引用 |
| F-PAT-216 | PAT | Medium | M | PAT-BG | F-PAT-216 驳回理由覆盖把“未涉及创造性”“未作回应”判为已经覆盖 |
| F-PAT-217 | PAT | Medium | M | PAT-BH | F-PAT-217 通知书解析忽略元否定，把“不涉及/并非”的驳回类型判成真实驳回 |
| F-PAT-218 | PAT | Medium | M | PAT-BI | F-PAT-218 通知书解析未隔离《专利法实施细则》，细则条款被误归为专利法驳回理由 |
| F-PAT-219 | PAT | Medium | S–M | PAT-BJ | F-PAT-219 引用文献正则漏掉带空格的 CN 号和德国、英国等其他常用专利局文献号 |
| F-PAT-221 | PAT | Medium | S–M | PAT-BL | F-PAT-221 笔记幂等 ID 直接拼接未转义字段，含分隔符的不同笔记发生确定性碰撞并被当成重复 |
| F-PAT-222 | PAT | Medium | M | PAT-BM | F-PAT-222 同内容并发首次保存时每次都报告新增，文件写入没有互斥幂等判定 |
| F-PAT-225 | PAT | Medium | S–M | PAT-BP | F-PAT-225 受管留档事件已提交但派生日志写入失败后，重放成功却不再修复 `_matter-log.md` |
| F-PAT-226 | PAT | Medium | M | PAT-BQ | F-PAT-226 多根扫描只去重词法路径，嵌套根和符号链接别名会重复计入同一案卷 |
| F-PAT-227 | PAT | Medium | S–M | PAT-BR | F-PAT-227 确认读取只用 O_NOFOLLOW，普通文件被并发替换为 FIFO 时会无限阻塞 |
| F-PAT-231 | PAT | Medium | M | PAT-BV | F-PAT-231 文献元数据响应完整读入内存且最多缓存 500 份，没有字节预算 |
| F-PAT-232 | PAT | Medium | S | PAT-BW | F-PAT-232 Teams 视图把历史加载失败显示成“本会话暂无团队记录”且不提供重试 |
| F-PAT-233 | PAT | Medium | S | PAT-BX | F-PAT-233 编辑后立即退出再进入会取消尚未触发的恢复稿写入，并清空本地草稿 |
| F-PAT-234 | PAT | Medium | S–M | PAT-BY | F-PAT-234 候选确认不展示所提交的路径、正文或来源版本，新建表单还能在暂存后改成另一份内容 |
| F-PAT-239 | PAT | Medium | S | PAT-CD | F-PAT-239 修订与审批在结果不确定后重试时换了新 requestId，绕过 Host 已有的幂等重放 |
| F-PAT-240 | PAT | Medium | S | PAT-CE | F-PAT-240 历史版本读取失败被折叠成空列表，界面静默隐藏版本选择和比较入口 |
| F-PAT-245 | PAT | Medium | M | PAT-CJ | F-PAT-245 托管提交发布后的取消和摘要读取失败仍被报告为命令失败，物化失败却又完全静默 |
| F-PAT-249 | PAT | Medium | M | PAT-CN | F-PAT-249 HTML/PDF 两个目标文件按先后覆盖发布，第二步失败会留下新旧版本混配 |
| F-PAT-250 | PAT | Medium | S–M | PAT-CO | F-PAT-250 修改对照合规检查不能识别独立/从属权项，既误拦仅从属修改又可能放过缺失的独权全文 |
| F-PAT-253 | PAT | Medium | M | PAT-CR | F-PAT-253 判例与法规 FTS 只取固定倍数 chunk 后按文档去重，单个长文档可挤满窗口并漏掉其他命中 |
| F-PAT-254 | PAT | Medium | S–M | PAT-CS | F-PAT-254 严格效力的 SQL 过滤把 SQLite 可归一化的非法日期当证据，错误行先占 limit 后被 JS 删除而漏掉有效法规 |
| F-PAT-255 | PAT | Medium | S | PAT-CT | F-PAT-255 节点类型别名展开是未接入查询的死代码，且原型同名类型会让解析器抛 TypeError |
| F-PAT-258 | PAT | Medium | S | PAT-CW | F-PAT-258 安装器先原子替换正式输出，再运行 fail-loud 组件验证，验证失败仍已丢失上一份可用库 |
| F-PAT-269 | PAT | Medium | S | PAT-DH | F-PAT-269 云端同步冲突被 isUbiquitous 未知提前降为 unknown，明确冲突不会进入保护状态 |
| F-PAT-358 | PAT | Medium | S | PAT-GS | F-PAT-358 数值范围、权项覆盖、模糊量与化学缺单位检查均不识别负号，负数被漏检或改写成正值 |
| F-PAT-359 | PAT | Medium | XS | PAT-GT | F-PAT-359 组合物出现“余量/补足”即跳过整条总和检查，下限已超过 100% 的不可实施配方仍被判无违规 |
| F-PAT-365 | PAT | Medium | M | PAT-GZ | F-PAT-365 数值单位按无边界前缀或到符号为止截断，mol/L、mg/kg、mPa·s 与 °F 被误读成更简单单位 |
| F-PAT-368 | PAT | Medium | S | PAT-HC | F-PAT-368 说明书权项引用正则漏掉“任意一项/任何一项”和无引导动词形式，常见引用语绕过正式提交阻断 |
| F-PAT-370 | PAT | Medium | S | PAT-HE | F-PAT-370 共享数值词表漏掉标准中文单位“摄氏度”，显式温度范围在规格检查中消失并在新颖性中降为弱发现 |
| F-PAT-374 | PAT | Medium | S | PAT-HI | F-PAT-374 摘要裸附图标记只在后接标点或空白时识别，壳体1与支架、壳体1连接于支架都逃过括号错误和自动补括号 |
| F-PAT-376 | PAT | Medium | XS | PAT-HK | F-PAT-376 图号格式规则不识别全角数字，“图 １”与“图 1”阻断结果相反且“图１A”不被识别为后缀图号 |
| F-PAT-377 | PAT | Medium | S | PAT-HL | F-PAT-377 共享标号词法只在捕获后做 NFKC，全角括号/裸标号与核心名称标号抽取漏掉“壳体（１０）”“壳体１０” |
| F-PAT-380 | PAT | Medium | S | PAT-HO | F-PAT-380 特征覆盖矩阵只取同端点的第一条 PDIR 关系，实际存在的后续关系类型或方向被误判为矛盾 |
| F-PAT-381 | PAT | Medium | S | PAT-HP | F-PAT-381 显式要求图示的特征仅有文字支持时仍返回 complete=true，矩阵摘要也报告待核实 0、矛盾 0 |
| F-PAT-382 | PAT | Medium | M | PAT-HQ | F-PAT-382 流程图环检测只用一次 DFS 回边并按节点集合去重，共享节点的未标注第二环完全漏报 |
| F-PAT-384 | PAT | Medium | S | PAT-HS | F-PAT-384 图号 metadata 扫描不剥离 XML 注释，注释中的示例标签被当成真实图号证据并误拒组装 |
| F-PAT-386 | PAT | Medium | S | PAT-HU | F-PAT-386 关系目标的标注取证被忽略目标关系，静默附上本图第一个部件的无关证据且不记借用 |
| F-PAT-388 | PAT | Medium | S | PAT-HW | F-PAT-388 说明书关系抽取忽略否定范围，未连接、不支撑、未相邻都被生成成正向 PDIR 关系 |
| F-PAT-389 | PAT | Medium | S | PAT-HX | F-PAT-389 关系抽取按首次部件出现顺序定向，不识别“由/被/受”被动句而把驱动、支撑、控制方向建反 |
| F-PAT-390 | PAT | Medium | M | PAT-HY | F-PAT-390 部件名抽取把宾语前的动词并入名称并制造假冲突，电机驱动转轴被读成“驱动转轴”而阻断抽取 |
| F-PAT-392 | PAT | Medium | S | PAT-IA | F-PAT-392 标注坐标到毫米时忽略 viewBox 原点与 meet 留白，非零原点或异宽高比会把落点整体偏移/拉伸 |
| F-PAT-393 | PAT | Medium | XS | PAT-IB | F-PAT-393 remove-numeral 只验证 groupId 存在，caption 与 view-name 等非标号标注组也可被补丁删除 |
| F-PAT-394 | PAT | Medium | S | PAT-IC | F-PAT-394 标注再渲染信任调用方 base 几何，不与 artifact.geometryContent 绑定即可篡改非标注轮廓 |
| F-PAT-399 | PAT | Medium | S | PAT-IH | F-PAT-399 preview_patent_figure 只验 PNG 签名与 IHDR 标签，零尺寸和超限实际像素仍以成功结果落盘 |
| F-PAT-405 | PAT | Medium | S | PAT-IN | F-PAT-405 独立权项检测把 2.1 子项当成新权项，并漏认裸引用中的“中任意一项”，答复计划据此选错修改动作 |
| F-PAT-409 | PAT | Medium | S | PAT-IR | F-PAT-409 response_diff 在两侧都无法解析时仍输出“两版权项文本一致，本次未修改”，把解析失败报成无修改 |
| F-PAT-412 | PAT | Medium | S | PAT-IU | F-PAT-412 英文日期回退按前三个字母猜月份并把 0001–0099 年映射成 19xx，非法证据日期被标为高可靠现有技术 |
| F-PAT-414 | PAT | Medium | S | PAT-IW | F-PAT-414 evaluate_evidence 的案件类型不归一也不校验闭集，前后空格或拼错会把侵权举证标准降为普通优势证据且仍匹配 EVI-020 |
| F-PAT-417 | PAT | Medium | S | PAT-IZ | F-PAT-417 等同核验只在手段/功能/效果三项全否时报矛盾，任一项不同却认定等同仍被风险评分计为已核验覆盖 |
| F-PAT-422 | PAT | Medium | S | PAT-JE | F-PAT-422 citation-check 对专利号做双向子串包含，伪造短前缀 CN1/CN12345 会被真实公开号 CN123456789A 判为全部接地 |
| F-PAT-435 | PAT | Medium | S | PAT-JR | F-PAT-435 Markdown 围栏扫描只按出现次序配对，字符/长度不一致会让代码示例内误阻断、代码块外真占位符降为 warning |
| F-PAT-441 | PAT | Medium | S | PAT-JX | F-PAT-441 DOCX 存在多个 word/document.xml 时提取器静默取首份，其他阅读器可能展示另一份正文 |
| F-PAT-449 | PAT | Medium | M | PAT-KF | F-PAT-449 OutputStore.save 会跟随 owner 目录链接写出 outputDirectory，保留和释放逻辑也操作根目录外文件 |
| F-PAT-450 | PAT | Medium | S | PAT-KG | F-PAT-450 工作根内的案卷目录符号链接可让默认产出目录越出 workRoot，生成工具会写到链接目标 |
| F-PAT-451 | PAT | Medium | S | PAT-KH | F-PAT-451 resolveRealPath 把悬空符号链接当成不存在路径，resolveConfinedPath 因此接受并写出工作区 |
| F-PAT-453 | PAT | Medium | S | PAT-KJ | F-PAT-453 JsonFileStore.load 按路径读取并跟随最终符号链接，存储目录内链接可返回根外 JSON 文件 |
| F-PAT-455 | PAT | Medium | M | PAT-KL | F-PAT-455 IPC 分类器用无边界子串命中单字和通用词，阀门/半导体结构等案件被错误排到固定建筑物或作业运输部 |
| F-PAT-458 | PAT | Medium | M | PAT-KO | F-PAT-458 runGraphWithCheckpoints 并发启动同一图时都先读不到 step0，再以同一 id 保存并覆盖对方恢复点 |
| F-PAT-462 | PAT | Medium | S | PAT-KS | F-PAT-462 附图导入与受管草案在 fstat 后调用无上限 readFile，文件打开后增长会先整份分配再报超限 |
| F-PAT-463 | PAT | Medium | S | PAT-KT | F-PAT-463 附图导入用非致命 UTF-8 解码并摘要解码文本，非法原始字节可与声明的 SHA-256 脱钩仍被接受 |
| F-PAT-466 | PAT | Medium | S | PAT-KW | F-PAT-466 交付复核用 `<image` 原文正则判断照片，注释与未实例化 defs 中的位图定义也会触发实用新型阻断 |
| F-PAT-467 | PAT | Medium | S | PAT-KX | F-PAT-467 domain_check 对 MECH/SOFT-DC-004 未声明摘要、标题和权项依赖，缺少输入时仍把未运行的宣传语规则计入 pass |
| F-PAT-469 | PAT | Medium | S | PAT-KZ | F-PAT-469 matter-log 否定检测只认紧邻单词，L1“尚未全部完成”等明确未完成陈述被投影为 done |
| F-PAT-476 | PAT | Medium | S | PAT-LG | F-PAT-476 claim-inputs 不认标准概括引用从属项，被并入前项并从 A26.4 覆盖条目中漏掉 |
| F-PAT-478 | PAT | Medium | S | PAT-LI | F-PAT-478 实施例覆盖矩阵用裸子串匹配数值特征，说明书中只有 110mm 时 10mm 仍被判已覆盖 |
| F-PAT-479 | PAT | Medium | S | PAT-LJ | F-PAT-479 构造层级冲突声明按顺序静默覆盖，同一子部件两个父节点可因输入顺序被误判通过 |
| F-PAT-480 | PAT | Medium | S | PAT-LK | F-PAT-480 图号顺序校验接受图0，说明书直接校验也未投影倒序附图说明错误 |
| F-PAT-484 | PAT | Medium | S | PAT-LO | F-PAT-484 visibleChars 把 ASCII 比较表达式当成 HTML 标签剔除，半角不等号使篇幅被少算并抬高评分 |
| F-PAT-487 | PAT | Medium | S | PAT-LR | F-PAT-487 对抗审查静默丢弃 formal/other 驳回理由，未按契约记为 unverified 或报告漏答 |
| F-PAT-489 | PAT | Medium | XS | PAT-LT | F-PAT-489 换位复核关键词表遗漏 formal，中文完整回应形式缺陷仍被判遗漏并降为 insufficient |
| F-PAT-490 | PAT | Medium | S | PAT-LU | F-PAT-490 换位复核把年份等任意四位数字当对比文件引用标记，只写申请年份也跳过未引用对比文件缺口 |
| F-PAT-492 | PAT | Medium | S | PAT-LW | F-PAT-492 patent_metadata 的 timeout 只传给第一通道，CNIPR 回退改用默认长期限并可能远超调用预算 |
| F-PAT-493 | PAT | Medium | XS | PAT-LX | F-PAT-493 patent_analysis_report 接受空串/纯空白权项，无文本权项仍获清晰度 100 分并生成已识别特征洞察 |
| F-PAT-496 | PAT | Medium | XS | PAT-MA | F-PAT-496 所级体例 types 接受已登记图型别名却按原始键保存，flowchart/cross_section 等覆盖静默不生效 |
| F-PAT-498 | PAT | Medium | XS | PAT-MC | F-PAT-498 拼版纸面净距下限借 mechanical.section 解析并应用单图型覆盖，与所级引线策略取值不一致 |
| F-PAT-499 | PAT | Medium | XS | PAT-MD | F-PAT-499 多权项仅拆出部分权项时 validateElements 仍通过，未拆权项在无效结论与区别特征中静默消失 |
| F-PAT-502 | PAT | Medium | S | PAT-MG | F-PAT-502 GroundednessHandler 不校验评分覆盖与取值，空分数、漏评特征和非法分数均回报全部特征依据充分 |
| F-PAT-503 | PAT | Medium | XS | PAT-MH | F-PAT-503 GroundednessHandler 将特征列表明文拼入指令区且绕过 prompt_char_limit，可注入打分指令并放大提示词 |
| F-PAT-505 | PAT | Medium | XS | PAT-MJ | F-PAT-505 resolveInventionTitle 把首个 Markdown 标题行剥去 # 后当作发明名称，标题可落成“技术领域/背景技术” |
| F-PAT-508 | PAT | Medium | XS | PAT-MM | F-PAT-508 buildOutput 只从 input.connections 还原连线，流程图 steps[].next 与状态图 transitions 在结果和索引中全部丢失 |
| F-PAT-512 | PAT | Medium | S | PAT-MQ | F-PAT-512 最小线宽量测把 data-dsh-hatch-group 当剖面线排除，实际却跳过零件轮廓并把细剖面线误判为最细内容线 |
| F-PAT-513 | PAT | Medium | XS | PAT-MR | F-PAT-513 clearanceMmForDrawingType 把规范图型 mechanical.plot 误写成 electrical.plot，曲线图正式制品净距下限被解析为 0 |
| F-PAT-514 | PAT | Medium | S | PAT-MS | F-PAT-514 isMirrorPair 把并排两个相同矩形当同一零件镜像两半，相同剖面线的相邻零件漏报 hatch-orientation-collision |
| F-PAT-516 | PAT | Medium | S | PAT-MU | F-PAT-516 scanSvg 不继承父 g 的 stroke-dasharray，结构后处理写出的隐藏线虚线被当成实线 |
| F-PAT-517 | PAT | Medium | S | PAT-MV | F-PAT-517 svgToDxf 不保留 stroke-dasharray，虚线隐藏线导出 DXF 后变成无形变的实线且无警告 |
| F-PAT-518 | PAT | Medium | S | PAT-MW | F-PAT-518 deriveClaimBindings 把否定权项关系抽成正向关系，案级关系覆盖与图中连边要求反向 |
| F-PAT-519 | PAT | Medium | XS | PAT-MX | F-PAT-519 pdirFigureSource 以整案组件/关系统计 CAD 证据，另一幅图的 CAD 来源可把本图提升为 cad-model 并通过结构表达门禁 |
| F-PAT-520 | PAT | Medium | XS | PAT-MY | F-PAT-520 状态图 initial 伪状态带非空 label 时仍分配标号，后续状态跳号且输出多出图上不可见的组件 |
| F-PAT-523 | PAT | Medium | XS | PAT-NB | F-PAT-523 结构图批量落版只按基准图号解析一次 caption，后续图仍标成图1且可见图号错误 |
| F-PAT-525 | PAT | Medium | S | PAT-ND | F-PAT-525 电路图纵向两脚元件的引脚取 hh 而非旋转后的 hw，导线端点落在元件本体内部 |
| F-PAT-526 | PAT | Medium | XS | PAT-NE | F-PAT-526 PDIR 的 readExplicitNumerals 绕过标号词法校验与全角归一，1.5/1a/100.5 与全角数字直接进入正式制品 |
| F-PAT-527 | PAT | Medium | S | PAT-NF | F-PAT-527 Graphviz 渲染产物 PNG/PDF 只验魔数，仅 8 字节签名 PNG 与仅 9 字节 PDF 头都会返回成功 |
| F-PAT-530 | PAT | Medium | XS | PAT-NI | F-PAT-530 runFreeCadScript 只判退出码 0 与目标文件存在，旧 manifest/几何文件会被当成本次 FreeCAD 结果 |
| F-PAT-532 | PAT | Medium | XS | PAT-NK | F-PAT-532 exportWithInkscape 不清理或校验目标是否本次新写，已有完整 PNG/PDF 会被当成本次导出结果返回成功 |
| F-PAT-533 | PAT | Medium | S | PAT-NL | F-PAT-533 外观视图 assertSafeSvgFragment 只拦 image 标签，feImage 滤镜与外部 use 仍可嵌入位图或外链 |
| F-PAT-536 | PAT | Medium | S | PAT-NO | F-PAT-536 FreeCAD PDIR 锚点把 callout 索引当零件索引传入 freeCadViewAnchors，缺省 callout 的跨模型装配锚点归属错位 |
| F-PAT-545 | PAT | Medium | XS | PAT-NX | F-PAT-545 preview_patent_figure 的 resolvePreviewDpi 用非引号感知首个 <svg 正则取画布，注释示例或属性内 > 会让合法预览被拒或按错误 DPI 放大导出 |
| F-PAT-556 | PAT | Medium | M | PAT-OI | F-PAT-556 内置说明书模板的 ### 小节被 sectionBodies 当章节边界，填满模板仍被判发明内容为空且语义抽取零部件 |
| F-PAT-558 | PAT | Medium | S | PAT-OP | F-PAT-558 patent-workflow 制品索引只用进程内 Map 锁，多进程并发写同一案卷时 24 次成功写入仅保留 3 条索引 |
| F-PAT-560 | PAT | Medium | M | PAT-OT | F-PAT-560 allowCasePath 开启后 flexible_plan 仍把路径形式案号当非法文件名，全部操作以 tool_execution_failed 拒绝 |
| F-PAT-566 | PAT | Medium | S | PAT-OZ | F-PAT-566 publishCurrentPointer 在交付 SVG 替换前先推进当前版本，commit 失败后新指针不回滚并与旧交付文件分叉 |
| F-PAT-567 | PAT | Medium | S | PAT-PB | F-PAT-567 evaluate_evidence 把仅精确到月的申请日/优先权日按月初参与现有技术比较，输出确定的 isPriorArt:false |
| F-PAT-568 | PAT | Medium | S | PAT-PC | F-PAT-568 public_use 对同一月级公开日期同时给出 dateDetermination.isPriorArt:true 与四要件 timeElement.met:false |
| F-PAT-569 | PAT | Medium | S | PAT-PD | F-PAT-569 extractLawKeywords 先按单字“是”切分使“是否”失效，常见长查询被切成带伪前缀关键词并漏检 |
| F-PAT-577 | PAT | Medium | S | PAT-PL | F-PAT-577 文献摘要 stripTags 把数学比较式当 XML 标签删除，压力/温度等关键阈值从命中摘要消失 |
| F-PAT-582 | PAT | Medium | S | PAT-PQ | F-PAT-582 XML helper 把注释中的伪标题、伪链接和伪 entry 当真实元素，arXiv 搜索结果可出现注释标题与伪造 PDF 链接 |
| F-PAT-583 | PAT | Medium | S–M | PAT-PR | F-PAT-583 xmlBlocks/xmlSelfClosing 在大量未闭合同名标签上呈二次方耗时，280KB 畸形 Atom 已阻塞事件循环约 1.26 秒 |
| F-PAT-588 | PAT | Medium | S | PAT-PW | F-PAT-588 LiteratureHttpClient 的 pacing 取消不回滚预约，已中止请求继续占用每 host 限速槽并拖慢后续正常请求 |
| F-PAT-589 | PAT | Medium | S | PAT-PX | F-PAT-589 AsyncResultCache 最后等待者取消后不撤下已中止的在途加载，后续同键调用继续加入死请求 |
| F-PAT-592 | PAT | Medium | S–M | PAT-QA | F-PAT-592 共享文件锁的接管 claim 不回收已退出接管者，接管中崩溃会让死锁永久无法恢复 |
| F-PAT-593 | PAT | Medium | S | PAT-QB | F-PAT-593 response-ledger 只检查必需源是否为数组，数组内条目全部缺少必需标识时仍把答复门判为通过 |
| F-PAT-598 | PAT | Medium | S | PAT-QL | F-PAT-598 patent-case-policy 仅因工作区只有一个已接管案件就把任意文件操作自动绑定到该案，无关会话被持久套用案件限制 |
| F-PAT-600 | PAT | Medium | S | PAT-QN | F-PAT-600 受管成文门禁只绑定说明书文本，权项、摘要或标题改动不会使 rule_check/law_verify 记录失效 |
| F-PAT-608 | PAT | Medium | M | PAT-QW | F-PAT-608 DOCX 附图扫描把 `mc:AlternateContent` 的 Choice 与 Fallback 都计为可见图，合法单图被判重图和图号错位 |
| F-PAT-610 | PAT | Medium | XS | PAT-QY | F-PAT-610 工作流结构化回退用普通对象查 routes，`constructor`/`__proto__` 等 gapId 让运行静默截断 |
| F-PAT-613 | PAT | Medium | M | PAT-RB | F-PAT-613 已确认阶段被 toManifest 过滤但后续 consumes 仍引用它，正常确认一步后依赖计划无法运行 |
| F-PAT-620 | PAT | Medium | S | PAT-RL | F-PAT-620 DOCX 表格投影只读取直接 w:tr/w:tc，内容控件包裹的数据行与单元格被静默丢弃 |
| F-PAT-622 | PAT | Medium | M | PAT-RN | F-PAT-622 电子申请参考图回退直接读取草案 figureFiles 路径，可越出会话目录读任意大小文件 |
| F-PAT-627 | PAT | Medium | XS | PAT-RU | F-PAT-627 对外文书合规检查的权项号与证据编号只识别 ASCII 数字，全角编号使证据/修改对照检查静默跳过或误报 |
| F-PAT-632 | PAT | Medium | XS | PAT-RZ | F-PAT-632 analyzeDocumentText 的权项与段号解析只识别 ASCII 数字，全角编号导致权项漏解析或从属关系误判 |
| F-PAT-645 | PAT | Medium | M | PAT-SP | F-PAT-645 writeDocumentExport 在第二次 realpath 检查与 writeFile 之间按路径重解析父目录，替换为符号链接可把新文件写到工作区外 |
| F-PAT-646 | PAT | Medium | M | PAT-SQ | F-PAT-646 patent-teams 的 withTeamLock 仅在进程内排队，多个正式宿主共享状态根时会并发改写 team.json 并丢失任务、成员或邮箱更新 |
| F-PAT-659 | PAT | Medium | S | PAT-TD | F-PAT-659 numberingOf 从 1 循环到模型 figureNumber 最大值，超大图号会同步生成海量缺号并卡死 Host |
| F-PAT-669 | PAT | Medium | S | PAT-TN | F-PAT-669 public-use 地域认定把英文代词 us 当美国，同时漏认 United States/英文 China 等明确英文地名 |
| F-PAT-670 | PAT | Medium | S | PAT-TO | F-PAT-670 public-use 使用方式指示符对英文词形边界处理错误，used/manufactured/published/sold 等常见形式被漏认 |
| F-PAT-671 | PAT | Medium | S | PAT-TP | F-PAT-671 public-use 可获取性英文指示符无法匹配 publicly/openly 等常见副词，publicly available 被判为未对公众开放 |
| F-PAT-672 | PAT | Medium | S | PAT-TQ | F-PAT-672 extractDateFromText 只取文本中首个日期，报告日期会覆盖真实公开使用日期并逆转现有技术结论 |
| F-PAT-673 | PAT | Medium | S | PAT-TR | F-PAT-673 public-use 片段回退不识别英文月份名日期，January 15, 2023 被判未提供公开日期 |
| F-PAT-674 | PAT | Medium | S | PAT-TS | F-PAT-674 public-use 可获取性把“仅对员工开放”和 open only to employees 判为对公众开放 |
| F-PAT-675 | PAT | Medium | S | PAT-TT | F-PAT-675 public-use 英文保密指示符漏认 confidentiality 名词形式，明示保密义务仍被判公众可获取 |
| F-PAT-676 | PAT | Medium | S | PAT-TU | F-PAT-676 public-use 对已解除或到期的保密义务仍按当前保密认定，明示向公众开放也被判不可获取 |
| F-PAT-677 | PAT | Medium | S | PAT-TV | F-PAT-677 public-use 地点仅识别少数城市且国内词优先，杭州公开销售被判缺失、在华申请加德国销售被误归国内 |
| F-PAT-679 | PAT | Medium | S | PAT-TX | F-PAT-679 evaluate_evidence 模型可见 render 只给四要件总览，缺失要件、逐项原因和 dateDetermination 对模型不可见 |
| F-PAT-680 | PAT | Medium | S | PAT-TY | F-PAT-680 assessProofStandard 忽略 public_use 四要件缺失，关键要件未满足的证据仍可达到优势证据与高度盖然性 |
| F-PAT-681 | PAT | Medium | S | PAT-TZ | F-PAT-681 证据规则把畸形 conditions 静默过滤为空数组，坏掉的 block 规则反而被判为全部满足 |
| F-PAT-682 | PAT | Medium | S | PAT-UA | F-PAT-682 evaluate_evidence 丢弃规则加载警告，规则资产缺失或损坏时模型只看到正常成功与空规则列表 |
| F-PAT-688 | PAT | Medium | M | PAT-UG | F-PAT-688 旧案预览无上限缓存 _matter-log.md 与 artifacts/index.json，16 MiB 日志已放大常驻内存并可持续增长至耗尽 Host |
| F-PAT-689 | PAT | Medium | M | PAT-UH | F-PAT-689 确认接管把任意大小普通文件整体读入并多重复制，32 MiB 文件峰值已近两倍且后续写对象继续放大 |
| F-PAT-690 | PAT | Medium | M | PAT-UI | F-PAT-690 案件对象存储在路径 lstat 守卫后重新按字符串发布，父目录换为符号链接可把对象写到工作区外 |
| F-PAT-703 | PAT | Medium | S | PAT-UV | F-PAT-703 团队任务自定义硬字段绕过占位识别，“本轮未做”仍获完成门禁通过 |
| F-PAT-704 | PAT | Medium | S–M | PAT-UW | F-PAT-704 团队成员名与团队名原样写入子代理 persona，可注入系统提示并触发模板变量错误 |
| F-PAT-705 | PAT | Medium | S | PAT-UX | F-PAT-705 团队状态投影用普通对象保存收件箱，`__proto__` 成员消息被确认后从 JSON 视图消失 |
| F-PAT-707 | PAT | Medium | S | PAT-UZ | F-PAT-707 analyzeDocumentText 把 2.1 子项识别成另一项权利要求 2，截断原从属权项并误报重复 |
| F-PAT-720 | PAT | Medium | S | PAT-VO | F-PAT-720 专利法紧凑引用 A22.x 回退截断超长款号与后续点段，law_verify 把畸形引用判成有效或更宽条文 |
| F-PAT-725 | PAT | Medium | S | PAT-VW | F-PAT-725 指南节正则没有右侧词边界，4.2A/4.2abc 被截成有效节 4.2 并由 law_verify 判为已核验 |
| F-PAT-727 | PAT | Medium | S | PAT-WC | F-PAT-727 完整法条正则没有右侧词边界，专利法第22条A 与第3款abc 被截成有效引用并逃避未识别 |
| F-PAT-729 | PAT | Medium | S | PAT-YF | F-PAT-729 费用索引静默忽略未知键，patenttypes/reducable 拼错会扩大专利类型并取消减缴 |
| F-PAT-730 | PAT | Medium | S | PAT-ABR | F-PAT-730 workflow manifest 的 maxRetries 只验非负整数，1e20 通过 fail-fast 校验并驱动实际无界重试 |
| F-PAT-736 | PAT | Medium | S | PAT-ABX | F-PAT-736 LiteratureHttpClient 的 GET 缓存键忽略 headers，不同 x-api-key 请求复用同一响应并可能跨租户泄漏 |
| F-PAT-745 | PAT | Medium | M | PAT-ACG | F-PAT-745 PatSnap PDF 直链不受 URL 安全守卫约束，外部响应可驱动 patent_pdf_download 访问 loopback/内网 |
| F-PAT-752 | PAT | Medium | XS | PAT-ACN | F-PAT-752 patent_pdf_download 模型可见 renderer 省略 retrievedAt 与重试诊断，来源时间和精确退避不可见 |
| F-PAT-753 | PAT | Medium | S | PAT-ACO | F-PAT-753 patent_metadata 模型可见 renderer 只给引证数量并省略优先权日等关键字段，现有技术引证明细不可见 |
| F-DOC-019 | DOC | Medium | S | B2 | F-DOC-019 交互式 HTML 预览漏打包浏览器仍会执行的经典脚本类型 |
| F-DOC-020 | DOC | Medium | M | B2 | F-DOC-020 Rich Markdown 语法门禁把嵌套或缩进代码示例误判为原始 HTML |
| F-DOC-021 | DOC | Medium | M | B3 | F-DOC-021 文档预览把 volatile 资源配置冻结在首次激活值 |
| F-DOC-023 | DOC | Medium | S | DOC-A | F-DOC-023 超过 80 字符名称的花括号占位符同时逃过模板残留报告与交付门禁 |
| F-DOC-024 | DOC | Medium | M | DOC-C | F-DOC-024 office-kit 会话释放与保存并发时，释放可先结束并被旧保存留下文件 |
| F-DOC-026 | DOC | Medium | S | B4 | F-DOC-026 样式资产未知字段与 `sections: null` 被静默忽略，拼写错误会让规则整体消失 |
| F-DOC-028 | DOC | Medium | S–M | B6 | F-DOC-028 XML 扫描器把非法属性和非法字符引用判为 well-formed，损坏 DOCX 静默丢失结构 |
| F-DOC-030 | DOC | Medium | S | B8 | F-DOC-030 `document_deliver` 与 `render_doc_template` 用原始 Session header 解析相对路径，工作目录切换后读写旧目录 |
| F-DOC-035 | DOC | Medium | S | B13 | F-DOC-035 模板 front matter 静默忽略未知元数据/变量字段，拼错 required 或 style 会取消规则 |
| F-DOC-036 | DOC | Medium | S–M | B14 | F-DOC-036 规范身份冲突时仍按相对拼写合并，同名不同文件在交付物列表静默消失 |
| F-DOC-038 | DOC | Medium | S–M | B16 | F-DOC-038 HTML 预览只加空 sandbox，成品仍会自动请求外部和本机地址 |
| F-DOC-039 | DOC | Medium | M | B17 | F-DOC-039 核验新鲜度以控制台首次读到的版本为基线，重开后放过漂移且重新核验后仍报陈旧 |
| F-DOC-061 | DOC | Medium | S | PAT-WR | F-DOC-061 法律与现有技术免责声明键不在选择映射内，legal-standard 全部渲染类别返回空免责声明 |
| F-DOC-076 | DOC | Medium | S | PAT-XH | F-DOC-076 DOCX 文本投影递归遍历深层 XML，约 8000 层合法结构抛出原生 RangeError 而非 problems |
| F-DOC-077 | DOC | Medium | M | PAT-XI | F-DOC-077 DOCX 文本投影同时遍历 mc:AlternateContent 的 Choice 与 Fallback，互斥正文被重复或直接拼接 |
| F-DOC-078 | DOC | Medium | M | PAT-XJ | F-DOC-078 DOCX 读取器按固定 w: 前缀匹配元素与属性，合法默认命名空间或自定义前缀文档被判为空正文 |
| F-DOC-079 | DOC | Medium | S | PAT-XK | F-DOC-079 DOCX 最终文本投影同时包含 moveFrom 与 moveTo 修订，移动的段落或词句被重复 |
| F-DOC-080 | DOC | Medium | M | PAT-XL | F-DOC-080 DOCX 文本投影静默丢弃 w:sym 可见符号，公式符号消失或文本粘连乃至误报 no-text |
| F-DOC-081 | DOC | Medium | M | PAT-XM | F-DOC-081 DOCX 投影把 w:vanish 隐藏文本当正文，空节被掩盖且字符预算和模型可见内容失真 |
| F-DOC-082 | DOC | Medium | S | PAT-XN | F-DOC-082 DOCX XML 部件与 ZIP UTF-8 名称用非 fatal 解码，非法或截断字节静默变成 U+FFFD 且 problems 为空 |
| F-DOC-096 | DOC | Medium | XS | PAT-YB | F-DOC-096 工作日历资产静默忽略 holiday/workday 等未知键，拼写错误会把节假日与调休日全部反转 |
| F-DOC-100 | DOC | Medium | M | PAT-YJ | F-DOC-100 DOCX 投影只收集正文与页眉页脚，脚注、尾注正文及引用标记被静默遗漏 |
| F-DOC-102 | DOC | Medium | M | PAT-YL | F-DOC-102 DOCX 文本投影不识别 Office Math 的 m:oMath/m:t，公式全部消失且纯公式段落被静默丢弃 |
| F-DOC-105 | DOC | Medium | M | PAT-YO | F-DOC-105 DOCX 表格投影忽略 gridSpan/gridBefore，合并表头与跨列数据被压成错误列数并造成值归属错位 |
| F-DOC-107 | DOC | Medium | L | PAT-YQ | F-DOC-107 DOCX 投影忽略 numPr 与 numbering.xml，Word 自动编号和项目符号被静默抹掉 |
| F-DOC-113 | DOC | Medium | S | PAT-YW | F-DOC-113 HTML 注释扫描不接受 abrupt-closing 形式，后续可见占位符和禁用词被降为引用文本并绕过阻断 |
| F-DOC-142 | DOC | Medium | M | PAT-AAE | F-DOC-142 anti_pattern 在原始源码匹配禁用词，HTML/Markdown 字符实体可把可见阻断词伪装成零 findings |
| F-DOC-149 | DOC | Medium | S | PAT-AAM | F-DOC-149 不可见格式字符可把阻断级禁用词与占位符拆分，解码可见文本后仍不会命中 |
| F-DOC-155 | DOC | Medium | M | PAT-AAS | F-DOC-155 DOCX altChunk 嵌入正文完全未进入投影，含禁用词或占位符的可见内容仍可被交付门禁报告为 checked 且零 findings |
| F-DOC-165 | DOC | Medium | S | PAT-ABG | F-DOC-165 HTML 标签扫描允许 `<` 或 `</` 后空白，浏览器可见文本被误判成 `<code>` 引用并绕过阻断门禁 |
| F-DOC-168 | DOC | Medium | M | PAT-ABJ | F-DOC-168 DOCX 投影被当成 Markdown 检查，Word 中字面三反引号可把可见阻断占位符降为 warn 并成功登记 |
| F-LEG-016 | LEG | Medium | S | LEG-A | F-LEG-016 物证已说明缺失原因时，规则发现仍声称“未说明原因” |
| F-LEG-017 | LEG | Medium | S | LEG-B | F-LEG-017 法律证据权重接受负数、NaN 与无穷值，综合分可能变成 NaN |
| F-LEG-020 | LEG | Medium | S | LK-A | F-LEG-020 法规检索带效力过滤时用结果上限作分页大小，小上限退化为逐行查询 |
| F-LEG-021 | LEG | Medium | S | LK-B | F-LEG-021 法律知识工具对案件类型过滤和相关度方向的说明与实际后端相反 |
| F-LEG-022 | LEG | Medium | S | LK-B | F-LEG-022 法律知识工具收到非法 asOf 时抛出无错误码的普通 Error |
| F-LEG-023 | LEG | Medium | S | LK-C | F-LEG-023 指导案例 SQLite 多词查询未拆词 OR，与内存后端返回不同集合 |
| F-LEG-024 | LEG | Medium | M | LEG-D | F-LEG-024 多个 `legal-law` 索引实例共用全局名称表，后加载的实例会让先加载实例的缓存失效 |
| F-LEG-026 | LEG | Medium | M | LEG-F | F-LEG-026 未识别引文扫描按 `raw` 全文重搜，续指命中会遮住别处的同名漏检 |
| F-LEG-028 | LEG | Medium | S | LEG-H | F-LEG-028 规则文件缺少合法 `rules` 数组时插件仍启动，两条关键通用检查静默消失 |
| F-LEG-033 | LEG | Medium | S | PAT-OL | F-LEG-033 法律证据判定器把未提供的可选布尔字段当作明确 false，多个证据类型对“未核实”和“否”输出同一负面事实 |
| F-LEG-037 | LEG | Medium | S | PAT-OQ | F-LEG-037 legal_knowledge_search 的模型可见 render 只返回计数摘要，命中 id 与正文对模型完全不可见 |
| F-LEG-048 | LEG | Medium | S | PAT-VN | F-LEG-048 SQLite 法规与司法解释行把文本型 expired='1' 丢弃，明确废止记录在检索和按 ID 读取时被判现行有效 |
| F-LEG-056 | LEG | Medium | S | PAT-WD | F-LEG-056 法律域正式条文正则同样缺少右侧词法终点，民法典第143条A 与第2款abc 被截成有效引用 |
| F-LEG-057 | LEG | Medium | S | PAT-WE | F-LEG-057 共享续指正则缺少右侧终点，第23条A 与第3款abc 被截成有效续指并在两域逃避未识别 |
| F-LEG-059 | LEG | Medium | M | PAT-WG | F-LEG-059 法律引用第四层“目”完全未建模，第143条第一款第一目与第一项第一目被截成款/项并判 valid |
| F-LEG-060 | LEG | Medium | S | PAT-WH | F-LEG-060 LegalKnowledge 生产服务不向 SQLite 引擎传 logger，缺表或查询损坏被静默折成空结果 |
| F-LEG-064 | LEG | Medium | S | PAT-WY | F-LEG-064 法律 manifest 允许不同法名共用同一正式标题，解析时后者覆盖别名并把全称引用核验成另一部法 |
| F-LEG-065 | LEG | Medium | S | PAT-YC | F-LEG-065 法律证据规则资产静默忽略未知键，severty 拼错会把 critical 规则降为 warning 且零警告 |
| F-LEG-075 | LEG | Medium | S | PAT-AAY | F-LEG-075 法条范围引用“第143条至第145条/第143—145条”不展开也不识别，中间条文完全消失 |
| F-LEG-076 | LEG | Medium | S | PAT-ABC | F-LEG-076 压缩并列条号“第143、144条/第143、144、145条”整体不可见，既不解析也不进入未识别 |
| F-LEG-077 | LEG | Medium | S | PAT-ABP | F-LEG-077 topicOverlap 与主题竞争者匹配不做 Unicode 宽度归一，全角 PCT 命题把默认拦截的误引降为 unmatched 警告 |


### P3（504 项）


| 发现 | 领域 | 严重度 | 工作量 | 建议批次 | 标题 |
|---|---|---|---|---|---|
| F-PAT-169 | PAT | Low | S | PAT-K | F-PAT-169 改写大小写后的小写下标直接用于原文选区，部分 Unicode 文本的查找定位错误 |
| F-PAT-170 | PAT | Low | S | PAT-L | F-PAT-170 慢候选采纳完成后不核对原选择，晚到回调会把界面切回旧文稿 |
| F-PAT-171 | PAT | Low–Medium | S | PAT-M | F-PAT-171 旧在途加载在 clear() 后完成仍写回缓存，复活失效前的结果 |
| F-PAT-172 | PAT | Low | S | PAT-N | F-PAT-172 TRIZ 启动校验接受纯空白原理、分离原则与信号文本 |
| F-PAT-173 | PAT | Low | S | PAT-O | F-PAT-173 README 承诺根入口导出 `validateTrizAssets`，实际包入口没有该导出 |
| F-PAT-174 | PAT | Low | S | PAT-P | F-PAT-174 法律索引与沿革文件读取失败绕过包内错误类型 |
| F-PAT-175 | PAT | Low–Medium | S | PAT-Q | F-PAT-175 `rule-lock` 混合输入静默丢弃非字符串引用，报告仍像完整锁定 |
| F-PAT-178 | PAT | Low | S | PAT-U | F-PAT-178 自定义 `pathEntries` 时 ego-browser 可用性探测与 spawn PATH 使用不同目录 |
| F-PAT-179 | PAT | Low | S | PAT-V | F-PAT-179 工作流运行记录重新加载时，证据收据 `args` 的自有 `__proto__` 键被静默丢弃 |
| F-PAT-180 | PAT | Low | S | PAT-W | F-PAT-180 制品索引只校验字段类型，明显损坏的元数据仍被当成可写索引继续追加 |
| F-PAT-181 | PAT | Low | S | PAT-X | F-PAT-181 重规划只按 32 位 FNV 哈希复用完成状态，碰撞的不同步骤会被直接跳过 |
| F-PAT-183 | PAT | Low | S–M | PAT-Z | F-PAT-183 计划编译事件把案卷号写成运行号，无法与同次工作流记录关联 |
| F-PAT-192 | PAT | Low | S–M | PAT-AI | F-PAT-192 多面板后续索引写入失败时，先前面板条目仍留在索引而结果声称整体未索引 |
| F-PAT-198 | PAT | Low | S | PAT-AO | F-PAT-198 共享 SVG 读取没有大小上限，下游限制执行前已把任意大文件完整读入内存 |
| F-PAT-206 | PAT | Low | S | PAT-AW | F-PAT-206 关键词与同义词匹配把大小写折叠后的下标用于原文否定窗口，边界否定会漏豁免 |
| F-PAT-214 | PAT | Low | S–M | PAT-BE | F-PAT-214 尚未到 `effectiveFrom` 的规则仍参与 block 且没有时间效力警告 |
| F-PAT-220 | PAT | Low | S | PAT-BK | F-PAT-220 同一文献重复出现时只保留首次出现的同句权项，后续明确关联的权项丢失 |
| F-PAT-223 | PAT | Low | S | PAT-BN | F-PAT-223 笔记上限按 Unicode 码位计数，成功结果 `charCount` 却按 UTF-16 单元报告 |
| F-PAT-235 | PAT | Low | S | PAT-BZ | F-PAT-235 多个恢复稿写入并发时，晚到的旧响应会覆盖最新保存状态 |
| F-PAT-236 | PAT | Low–Medium | S | PAT-CA | F-PAT-236 浏览器站点存储被禁用或配额耗尽会让文稿面板在初始化时直接崩溃 |
| F-PAT-237 | PAT | Low | S | PAT-CB | F-PAT-237 创建快照期间输入框仍可编辑，旧成功响应会清掉请求期间新输入的名称 |
| F-PAT-238 | PAT | Low | M | PAT-CC | F-PAT-238 导出没有幂等操作编号，15 秒超时后重试会把已成功写入变成路径冲突 |
| F-PAT-241 | PAT | Low | S | PAT-CF | F-PAT-241 说明书段落读取失败与“段落未找到”共用静默不可用态，用户无法重试或知道原因 |
| F-PAT-242 | PAT | Low | S | PAT-CG | F-PAT-242 两节点及更长的组件父子环没有根，整组部件会从 PDIR 树消失 |
| F-PAT-243 | PAT | Low | S | PAT-CH | F-PAT-243 组件高亮与问题区域包含被遮挡锚点，隐藏点会把定位框拉向无关区域 |
| F-PAT-244 | PAT | Low | S | PAT-CI | F-PAT-244 客户端、服务端与 API 的模块契约仍宣称“只读、不写案件”，与受管修订实现冲突 |
| F-PAT-247 | PAT | Low–Medium | S | PAT-CL | F-PAT-247 托管写错误丢失 patentCaseCode，等待同步、未接管或未知结果会被显示成“制品损坏” |
| F-PAT-251 | PAT | Low–Medium | S–M | PAT-CP | F-PAT-251 verify_deliverable 先 stat 后按路径重新读取，文件替换竞态可绕过普通文件/大小限制 |
| F-PAT-252 | PAT | Low | S | PAT-CQ | F-PAT-252 渲染输入尚未校验完就先创建输出目录，非法品牌或草案会遗留空目录 |
| F-PAT-256 | PAT | Low | S | PAT-CU | F-PAT-256 相似节点与关键词扩展的 limit 被分别应用在每种关系，实际返回可成倍超过声明上限 |
| F-PAT-257 | PAT | Low | S | PAT-CV | F-PAT-257 Wiki 目录扫描没有祖先/真实路径保护，自引用符号链接会作废整次卡片扫描 |
| F-PAT-259 | PAT | Low–Medium | S | PAT-CX | F-PAT-259 corpusInfo 打开旧数据库句柄后按路径重新 stat，原子替换时可把旧内容与新副本 mtime 拼在一起 |
| F-PAT-265 | PAT | Low–Medium | S–M | PAT-DD | F-PAT-265 目录案卷包先 lstat 再按路径 readFile，检查后换成符号链接会绕过拒绝并读入包外内容 |
| F-PAT-275 | PAT | Low | S | PAT-DN | F-PAT-275 事实黑板从损坏记录恢复时未校验确认规则集，字符串 entries 会被静默当成空规则并使原约束全部失效 |
| F-PAT-276 | PAT | Low | S | PAT-DO | F-PAT-276 事实黑板的锁定标志是公开可写字段，锁后赋回 false 即可继续修改证据与法条结论 |
| F-PAT-278 | PAT | Low | S | PAT-DQ | F-PAT-278 三段论校验只检查两个存在引用，空结论、空前提、角色互换与越界置信度仍会标成 validated |
| F-PAT-279 | PAT | Low | S | PAT-DR | F-PAT-279 证据可定位性用原始真值判断，纯空白的来源、日期或哈希被当成有效定位并漏报真实性缺口 |
| F-PAT-282 | PAT | Low | S | PAT-DU | F-PAT-282 权利要求撰写的模糊词检查按子串扫描，“约束件”和“左右两侧”被误报为不清楚 |
| F-PAT-285 | PAT | Low | S | PAT-DX | F-PAT-285 实施例覆盖矩阵允许同一权项重复出现并重复累计，工具对全为 full 的重复条目可不报任何违规 |
| F-PAT-286 | PAT | Low | S | PAT-DY | F-PAT-286 单目标新颖性覆盖在要素数组为空时返回 covered=true，把“无从判定”写成单篇已公开全部要素 |
| F-PAT-287 | PAT | Low | S | PAT-DZ | F-PAT-287 引用关系推导经 Map 静默覆盖重复权项号，生产消费者仍可能据此认为没有独立权利要求 |
| F-PAT-289 | PAT | Low | S | PAT-EB | F-PAT-289 空附图标记字符串会命中任意文本边界，实施例被写入并不存在的“图1”标记引用 |
| F-PAT-290 | PAT | Low | S | PAT-EC | F-PAT-290 空附图说明被写成“图1为”且标为非占位，完整度检查会把无描述章节当成已提供 |
| F-PAT-292 | PAT | Low | S | PAT-EE | F-PAT-292 规则告警文本只转义 XML 字符而不编码换行，匹配证据可拆出伪造标题和人工放行行 |
| F-PAT-293 | PAT | Low | S | PAT-EF | F-PAT-293 同义词表按小写键归一却直接覆盖同键条目，US/us 两组同义词静默只剩后一组 |
| F-PAT-294 | PAT | Low | S | PAT-EG | F-PAT-294 效果定量检查只在整句里找任意数字，图号和法条条号会掩盖无数据的效果断言，中文数量又会被误报 |
| F-PAT-295 | PAT | Low | S | PAT-EH | F-PAT-295 化学表征缺失按大小写敏感子串检查，FIRST/CLAIMS 中的 IR/MS 会被当成已有表征从而压掉整条警告 |
| F-PAT-296 | PAT | Low | S | PAT-EI | F-PAT-296 结构门禁把已传入但纯空白的制品文本直接跳过，规则要求“缺失即违规”时仍返回无违规 |
| F-PAT-297 | PAT | Low | S | PAT-EJ | F-PAT-297 表达质量报告以“处”展示绝对化和短语套话，实际只数不同词条，重复八次仍只报一处并只扣一次分 |
| F-PAT-298 | PAT | Low | S | PAT-EK | F-PAT-298 技术特征重要性把第 1 项之外的所有权项都视为从属，第二个独立权利要求被降为 medium |
| F-PAT-300 | PAT | Low | S | PAT-EM | F-PAT-300 内容充分性按含内部空白的字符串长度计分，两字母加一万空格即可把得分从 0.1 抬高到通过线 0.6 |
| F-PAT-302 | PAT | Low | S | PAT-EO | F-PAT-302 toJsonValue 承诺删除对象中的 undefined，却对共享引用含 undefined 的合法 DAG 抛出不可序列化错误 |
| F-PAT-303 | PAT | Low | S | PAT-EP | F-PAT-303 知识库摘要在代理对中间按 UTF-16 切片，产生孤立高代理项并把 801 个码点报成 802 字 |
| F-PAT-304 | PAT | Low | S | PAT-EQ | F-PAT-304 专利家族去重按选中专利号做 Set 过滤，同一 CN…A 重复出现时两条都保留但警告称已合并为一篇 |
| F-PAT-310 | PAT | Low | S | PAT-EW | F-PAT-310 下载成功后的 MANIFEST 追写失败被静默吞掉，结果仍显示成功且警告为空，续传证据实际没有写回 |
| F-PAT-311 | PAT | Low | S | PAT-EX | F-PAT-311 record=true 在 MANIFEST 续传命中时被忽略，已有 PDF 直接 skip 且既不补截图证据也不告警 |
| F-PAT-312 | PAT | Low | S | PAT-EY | F-PAT-312 PDF 取数时间是批处理后重新取钟而非文件落盘时间，同一文件首次与续传的 retrievedAt 可不同 |
| F-PAT-313 | PAT | Low | S | PAT-EZ | F-PAT-313 PDF 截图覆盖按最终下载 method 猜测，已有页面截图的 HTTP 回退篇同时返回 recorded 又被警告“没有页面截图” |
| F-PAT-315 | PAT | Low | S | PAT-FB | F-PAT-315 软件公开检查把任意中文括注或“采用模型”当成缩写全称，普通全大写标题又被当成未定义缩写 |
| F-PAT-316 | PAT | Low | S | PAT-FC | F-PAT-316 附图形式证据多于声明数量时被 max 静默吸收，缺少反向那种范围不一致提示 |
| F-PAT-321 | PAT | Low | S | PAT-FH | F-PAT-321 一个无关检查点文件损坏会让健康 graphId 的 list/loadLatest 整体失败，损坏隔离粒度是整个目录 |
| F-PAT-322 | PAT | Low | S | PAT-FI | F-PAT-322 节点降级后在循环/重跑中成功，旧 `<key>__degradation` 标记不清除，完成结果仍报告 critical 降级 |
| F-PAT-324 | PAT | Low | S | PAT-FK | F-PAT-324 结构化回退信号的 gapId 被截成 80 字后继续用于路由/修订身份，长 ID 前缀相同会串路或合并 |
| F-PAT-325 | PAT | Low | S | PAT-FL | F-PAT-325 结构化回退信号超过 32 条即静默丢弃余项，无截断标志，专用回退目标可同时消失 |
| F-PAT-326 | PAT | Low | S | PAT-FM | F-PAT-326 flexible-plan 修订留痕到 64 条后静默淘汰旧记录，并从截断数组重算 round 导致编号重复 |
| F-PAT-327 | PAT | Low | S | PAT-FN | F-PAT-327 持久化运行记录校验接受 completed=true 同时含 interrupted 或零阶段，加载方可把暂停运行读成已完成 |
| F-PAT-330 | PAT | Low | S | PAT-FQ | F-PAT-330 受理条件把空白理由计为有效援引，并把理由或证据标识为空的在先决定判定为理由不同 |
| F-PAT-332 | PAT | Low | S | PAT-FS | F-PAT-332 response-ledger 的稳定 findingId 省略区分字段，真实多缺陷会共享同一标识而无法独立销账 |
| F-PAT-333 | PAT | Low | XS | PAT-FT | F-PAT-333 legal-gaps 输入声明漏掉三个实际读取的状态键，插件无法准确判断其依赖与输入范围 |
| F-PAT-336 | PAT | Low | XS | PAT-FW | F-PAT-336 A24 标注用 in 判断普通对象，toString/constructor 等原型键会绕过校验并让过滤阶段抛出 TypeError |
| F-PAT-338 | PAT | Low | XS | PAT-FY | F-PAT-338 claim-breadth 把空白字符串计为有效并列下位，空证据记录可被判为概括范围通过 |
| F-PAT-340 | PAT | Low | XS | PAT-GA | F-PAT-340 claim-chart 接受重复的 chart_targets id，后续正文与目标映射静默覆盖为最后一个条目 |
| F-PAT-341 | PAT | Low | XS | PAT-GB | F-PAT-341 merge 用 String() 强转四路提取数组，null 与对象会变成“null”/“[object Object]”并被当作真实特征计入 PFIE |
| F-PAT-343 | PAT | Low | XS | PAT-GD | F-PAT-343 adversary-review 把弱论证的 passed 保持为 true，legal-gaps 将其显示为通过而非弱证据警告 |
| F-PAT-346 | PAT | Low | XS | PAT-GG | F-PAT-346 chart 证据预算按目标数均分后强制每目标至少 1 码点，目标多于预算时实际总长度突破 evidence_char_limit |
| F-PAT-348 | PAT | Low | XS | PAT-GI | F-PAT-348 SVG 路径平移正则忽略非法逗号和符号，畸形 path 被静默清洗后当作合法路径输出 |
| F-PAT-349 | PAT | Low | XS | PAT-GJ | F-PAT-349 图面渲染检查的元素属性读取只支持双引号，合法单引号 SVG 的几何与样式被当作缺失 |
| F-PAT-350 | PAT | Low | S | PAT-GK | F-PAT-350 渲染检查用 parseFloat 读取长度属性，带非法后缀的文本被静默接受且物理单位未按视口换算 |
| F-PAT-351 | PAT | Low | S | PAT-GL | F-PAT-351 渲染检查 transform 只扫描函数片段，尾随垃圾与未闭合函数被静默忽略或部分执行 |
| F-PAT-352 | PAT | Low | XS | PAT-GM | F-PAT-352 渲染检查行内 style 取首个声明，CSS 后写覆盖规则使隐藏或取消描边的图元仍被量测 |
| F-PAT-353 | PAT | Low | XS | PAT-GN | F-PAT-353 stroke-dasharray 用 split/Number 把空片段转换成 0，非法前后逗号与连续逗号被当作有效虚线 |
| F-PAT-354 | PAT | Low | XS | PAT-GO | F-PAT-354 渲染检查用大小写敏感比较 none，合法大写 stroke/display 声明被当作可见描边 |
| F-PAT-355 | PAT | Low | XS | PAT-GP | F-PAT-355 案卷日志与附图引用工具用 startsWith('..') 判断越界，误把案件内 `..draft.md` 等合法名称当作越界 |
| F-PAT-356 | PAT | Low | XS | PAT-GQ | F-PAT-356 质量账本只检查修订轮次是 number，负轮次/小数轮次仍可按“无待销账”判为 100 分通过 |
| F-PAT-357 | PAT | Low | S | PAT-GR | F-PAT-357 实用新型图面分析按数组下标回退，明确属于图2的分析被套到图1并改写缺陷图号 |
| F-PAT-360 | PAT | Low | S | PAT-GU | F-PAT-360 组合物百分数规则把效果提升等非组分百分比一并求和，正常开放式配方被误报下限超过 100% |
| F-PAT-361 | PAT | Low | S | PAT-GV | F-PAT-361 生物材料检查把任意“保藏”当成已公开保藏证明，低温保存或实验室保藏即可压掉缺保藏警告 |
| F-PAT-362 | PAT | Low | S | PAT-GW | F-PAT-362 软件披露用全文任意“数量/权重”等通用词压掉警告，训练数据与模型结构缺失被无关片段掩盖 |
| F-PAT-366 | PAT | Low | XS | PAT-HA | F-PAT-366 实施例编号遇一个中文过百标题就放弃整篇检查，阿拉伯过百标题又生成 2–99 的巨大假缺号 |
| F-PAT-367 | PAT | Low | S | PAT-HB | F-PAT-367 中药基源规则把全文任意千克/克数值当成药材用量，中药设备重量和辅料用量被误报为无基源处方 |
| F-PAT-369 | PAT | Low | XS | PAT-HD | F-PAT-369 发明内容把“现有技术方案”中的裸“技术方案”当成已给出方案，缺少技术方案时仍可整体通过 |
| F-PAT-371 | PAT | Low | XS | PAT-HF | F-PAT-371 序列表规则把设备“序列号”当成核苷酸/氨基酸序列，普通电子产品说明书被误报缺少独立序列表 |
| F-PAT-372 | PAT | Low | S | PAT-HG | F-PAT-372 有益效果规则按裸“对比/现有技术”判定，图像“对比度”和否定式“未与现有技术对比”都会消掉警告 |
| F-PAT-373 | PAT | Low | XS | PAT-HH | F-PAT-373 背景技术引证把裸“会议”当成非专利文献，会议系统与会议终端等技术对象被误报缺少出处 |
| F-PAT-375 | PAT | Low | S | PAT-HJ | F-PAT-375 效果定量规则不识别否定范围，“没有显著提高/未显著改善/提高并不成立”都被当成正向效果要求补数据 |
| F-PAT-378 | PAT | Low | XS | PAT-HM | F-PAT-378 图面用语尺寸规则漏掉基本单位米，带中文上下文的“长度10m”尺寸标注完全不告警 |
| F-PAT-383 | PAT | Low | S | PAT-HR | F-PAT-383 落版图号扫描只解码 `&amp;`，合法 XML 数字字符引用 `图&#49;` 被保留为实体文本而无法识别为图1 |
| F-PAT-385 | PAT | Low | S | PAT-HT | F-PAT-385 客户来图原始区域不校验坐标与宽高，负尺寸、零面积和 NaN 区域仍被接受并把特征判为 shown |
| F-PAT-387 | PAT | Low | XS | PAT-HV | F-PAT-387 证据供给只把部件/关系来源并入 document.sources，保留的视图证据来源缺失且跳过冲突检测 |
| F-PAT-391 | PAT | Low | XS | PAT-HZ | F-PAT-391 标注桥接按全局 id 取首个锚点，合法同 id 跨视图/部件的目标锚点被判为跨视图或缺失 |
| F-PAT-395 | PAT | Low | S | PAT-ID | F-PAT-395 无效宣告结论只清洗顶层 claimNo，引用数组中的 0、负数和小数权项号原样进入报告 |
| F-PAT-396 | PAT | Low | XS | PAT-IE | F-PAT-396 无效宣告 novelty 数组中的 null/数字/字符串被改造成空 targetId 的假对比文件，报告出现空小节且篇数虚增 |
| F-PAT-397 | PAT | Low | XS | PAT-IF | F-PAT-397 claim_lint 的 max_claims 接受负数、零、小数，仍返回通过并输出不存在的上限警告 |
| F-PAT-398 | PAT | Low | S | PAT-IG | F-PAT-398 SVG 根尺寸解析既不接受合法数字语法，也不拦截非有限溢出，Infinity 会穿过预览 dpi 与落版几何 |
| F-PAT-400 | PAT | Low | XS | PAT-II | F-PAT-400 patent_case_search 只 trim 判空而不归一 court，空白绕过无效组合校验，前后空格让有效法院检索零命中 |
| F-PAT-401 | PAT | Low | XS | PAT-IJ | F-PAT-401 law_search.level 不归一空白却进入精确等级过滤，前后空格让现行法规零命中并把无效值写入检索策略 |
| F-PAT-402 | PAT | Low | XS | PAT-IK | F-PAT-402 case-anchors 资产读取把缺失或错误类型的 source/stats 直接断言为对象，声明的 fail-loud 校验被绕过 |
| F-PAT-403 | PAT | Low | S | PAT-IL | F-PAT-403 语料元数据用 parseInt 接收尾随垃圾和小数，损坏 count 被报成真实规模且无效索引时间原样展示 |
| F-PAT-404 | PAT | Low | XS | PAT-IM | F-PAT-404 claim_lint 的多项从属择一判断漏掉已解析的“到/～/~”范围符，合法范围引用被误报为并列列举 |
| F-PAT-406 | PAT | Low | XS | PAT-IO | F-PAT-406 claim_lint 的特征部分只按全角逗号切分，ASCII 逗号的同一权项把前序“用于”误报为功能性限定 |
| F-PAT-407 | PAT | Low | XS | PAT-IP | F-PAT-407 共享权项引用解析漏掉“依据”引导语，同一从属权项在 claim-lint 被判独立、在 claim-chart 被判从属 |
| F-PAT-408 | PAT | Low | M | PAT-IQ | F-PAT-408 引用基础术语边界把上盖/内圈/小齿轮等起始字当截断符，又把整个谓语并入相邻名词并制造假缺口 |
| F-PAT-410 | PAT | Low | S | PAT-IS | F-PAT-410 claim-chart pin-cite 接受倒序段号范围，存在的有效范围也只验两端不核区间中段 |
| F-PAT-411 | PAT | Low | S | PAT-IT | F-PAT-411 loadClaimChart 只验证 rows/elements 是数组，损坏图表仍被当作有效对象并在下次渲染或重跑时抛 TypeError |
| F-PAT-413 | PAT | Low | XS | PAT-IV | F-PAT-413 evaluate_evidence 把负数和小数证据数量视为“已计数”，无效计数仍使 EVI-030 证明标准规则匹配 |
| F-PAT-415 | PAT | Low | XS | PAT-IX | F-PAT-415 evaluate_evidence 把空串和纯空白 claimRefs 当作已绑定结论，相关性升到 high 并消除未绑定告警 |
| F-PAT-416 | PAT | Low | XS | PAT-IY | F-PAT-416 assessProofStandard 用普通对象查证明标准，constructor/toString 等原型键绕过 unknown-standard 的失败关闭状态 |
| F-PAT-418 | PAT | Low | S | PAT-JA | F-PAT-418 evaluatePublicIntent 漏认 IPv6 本机/私网地址、末尾带点 localhost 与多类非公网 IPv4，受限来源被降为 unknown |
| F-PAT-419 | PAT | Low | S | PAT-JB | F-PAT-419 工作流证据账本接受重复 citationId，多份不同来源都登记为 D1 使稳定查找键不再唯一 |
| F-PAT-420 | PAT | Low | XS | PAT-JC | F-PAT-420 ClaimBinding 接受空串或纯空白 claimId/spanId 并建立绑定，无证据结论可被空标识伪装成已支持 |
| F-PAT-421 | PAT | Low | XS | PAT-JD | F-PAT-421 legal_knowledge_search 原样透传 court/caseType，前后空格或纯空白使真实判例和案件类型过滤零命中 |
| F-PAT-423 | PAT | Low | XS | PAT-JF | F-PAT-423 normalizeClaimSubject 用普通对象查别名，__proto__/constructor 穿过保护客体校验并在策略 JSON 中变成空对象 |
| F-PAT-424 | PAT | Low | M | PAT-JG | F-PAT-424 evaluate_legal_evidence 把未填写的佐证/程序等事实当成已确认失败，notAssessed 约定只在证人利害关系一项落实 |
| F-PAT-425 | PAT | Low | S | PAT-JH | F-PAT-425 视听资料仅凭自报 contentHash 就增加真实性分，hashVerified 为 false 或缺失时仍无未核验提示 |
| F-PAT-426 | PAT | Low | XS | PAT-JI | F-PAT-426 法律证据规则用普通对象查 GENERAL_CHECKS，YAML 检查名 constructor/__proto__ 绕过加载警告并在评估时抛 TypeError |
| F-PAT-427 | PAT | Low | XS | PAT-JJ | F-PAT-427 专利证据 PUBLIC_USE_CONDITIONS 被原型同名 YAML 条件绕过，constructor/toString 让规则无依据满足、__proto__ 使评估崩溃 |
| F-PAT-428 | PAT | Low | XS | PAT-JK | F-PAT-428 模板可选 number 变量把纯空白当作合法空值，校验无警告且占位符被替换成空白 |
| F-PAT-429 | PAT | Low | XS | PAT-JL | F-PAT-429 normalizeRelationKind 用普通对象查关系别名，原型同名输入返回函数或对象而非 unknown |
| F-PAT-430 | PAT | Low | XS | PAT-JM | F-PAT-430 figureContentKindForType 用普通对象查图型类别，原型同名 typeId 返回函数或对象而非 unknown |
| F-PAT-431 | PAT | Low | XS | PAT-JN | F-PAT-431 专利规则检查器用普通对象查同义词与维度，constructor/toString/__proto__ 关键词抛 TypeError 或返回非数组 |
| F-PAT-432 | PAT | Low | S | PAT-JO | F-PAT-432 bodyOpensWithLevel1Heading 只识别精确的 `# `，Setext 标题和前导空格 ATX 标题会被重复注入 H1 |
| F-PAT-433 | PAT | Low | S | PAT-JP | F-PAT-433 Markdown 渲染器把 metadata title 原样拼成 `# ` 标题，换行和 Markdown 控制符可注入额外章节 |
| F-PAT-434 | PAT | Low | S | PAT-JQ | F-PAT-434 document-deliver 与 patent-document 的 visibleText/标签扫描遇到引号内 `>` 提前结束标签，属性文本被算作正文并造成误判 |
| F-PAT-436 | PAT | Low | S | PAT-JS | F-PAT-436 Markdown 行内代码正则不允许内容含反引号，双反引号包裹含单个反引号的合法示例被误报为阻断 |
| F-PAT-437 | PAT | Low | S | PAT-JT | F-PAT-437 document-deliver 的 Markdown 标题锚点忽略合法前导空格和闭合井号，现有 H1 被报成未声明锚点 |
| F-PAT-438 | PAT | Low | S | PAT-JU | F-PAT-438 document-deliver 的 Markdown 片段链接只认裸 `](#…)`，尖括号包裹的合法目标漏掉坏链 |
| F-PAT-439 | PAT | Low | S | PAT-JV | F-PAT-439 document-deliver 的 headingSpans 只收 ATX 与 HTML heading，合法 Setext 标题不进入锚点集合导致真链接被报坏链 |
| F-PAT-440 | PAT | Low | XS | PAT-JW | F-PAT-440 document-deliver 的标题 slug 不解码 HTML 字符实体，实体符号被拼成 `amp` 等字母并误报真实锚点 |
| F-PAT-442 | PAT | Low | M | PAT-JY | F-PAT-442 DOCX 投影按文件名前缀收集所有 header/footer，未由关系或节引用的孤立部件也被当成真实页眉页脚 |
| F-PAT-443 | PAT | Low | XS | PAT-JZ | F-PAT-443 DOCX outlineLevel 用 Number() 宽松解析，空值/空白和十六进制文本都会制造错误标题层级 |
| F-PAT-444 | PAT | Low | XS | PAT-KA | F-PAT-444 DOCX Markdown 解析器先 trim 再识别标题，四空格缩进的 `#` 文本被错误提升为 Word 标题 |
| F-PAT-445 | PAT | Low | XS | PAT-KB | F-PAT-445 DOCX 表格转义只看管道前单字符，双反斜杠后的竖线被误当字面量并吞并后续单元格 |
| F-PAT-446 | PAT | Low | XS | PAT-KC | F-PAT-446 DOCX readZip 不核对实际解压字节数与中央目录声明大小，声明 1 字节实际 100 字节仍无问题 |
| F-PAT-447 | PAT | Low | S | PAT-KD | F-PAT-447 Poppler PNG 分帧器不验证 IHDR/尺寸/IEND 结构，畸形流会返回 0×0 图片或抛出原生 RangeError |
| F-PAT-448 | PAT | Low | S | PAT-KE | F-PAT-448 office-kit 的 readPng/readPdf 只检查魔数，仅有签名或首尾标记的截断产物仍被当作完整文件 |
| F-PAT-452 | PAT | Low | XS | PAT-KI | F-PAT-452 JsonFileStore.listIds 把目录名为 `.json` 的条目当作记录 id，检查点列表随即以 EISDIR 失败 |
| F-PAT-454 | PAT | Low | XS | PAT-KK | F-PAT-454 stripCodeFence 只取第一段小写围栏，示例加最终答案的模型输出会解析到旧示例或失败 |
| F-PAT-456 | PAT | Low | XS | PAT-KM | F-PAT-456 formatStandardsAsContext 无条件拼接 section 与 ipcDetail，随包实际卡片被格式化成 AA61/GG02 等无效 IPC 码 |
| F-PAT-457 | PAT | Low | XS | PAT-KN | F-PAT-457 ipc-standards 覆盖 YAML 的 standards 不是数组时直接抛原生 TypeError，畸形配置没有可定位错误 |
| F-PAT-459 | PAT | Low | XS | PAT-KP | F-PAT-459 返回记录只校验 change.figureId 唯一，两个不同 figId 占用同一图号与面板后缀仍通过持久化契约 |
| F-PAT-460 | PAT | Low | XS | PAT-KQ | F-PAT-460 validateFilingReviewReceipt 接受 unassessed 账本携带非零轮次和未清账计数，与可构建账本状态矛盾 |
| F-PAT-461 | PAT | Low | XS | PAT-KR | F-PAT-461 searchStandards 把负 limit 直接交给 slice，-1 反而返回除最后一条外的全部标准卡片 |
| F-PAT-465 | PAT | Low | S | PAT-KV | F-PAT-465 附图导入复用既有审批回执记录时只核元数据，不确认回执对象存在或可读，缺 blob 仍可进入交接 |
| F-PAT-468 | PAT | Low | XS | PAT-KY | F-PAT-468 compactPatentNumber 在剥离校验位前不先去分隔符，带连字符的 CN 申请号仍以 `.0` 被校验器拒绝 |
| F-PAT-470 | PAT | Low | XS | PAT-LA | F-PAT-470 附图说明电气标号完整性用子串 includes 判断，R1 被 R10 或图号中的 1 误认为已出现而漏掉组件说明 |
| F-PAT-471 | PAT | Low | XS | PAT-LB | F-PAT-471 resolveNodeTypes 用普通对象查节点类型别名，constructor/toString/__proto__ 让 patent_kg_query 抛出 TypeError |
| F-PAT-472 | PAT | Low | XS | PAT-LC | F-PAT-472 patent_analysis_report 在模型流忽略取消但正常结束时仍成功返回补分报告，未报 tool_aborted |
| F-PAT-473 | PAT | Low | XS | PAT-LD | F-PAT-473 generate_structure_figure 缓存命中时不检查已中止信号，取消后的调用仍成功返回旧产物 |
| F-PAT-475 | PAT | Low | XS | PAT-LF | F-PAT-475 TRIZ 方向声明的每条矛盾 1–3 条约束未在应用阶段执行，八条方向全部保留并生成八个候选 |
| F-PAT-477 | PAT | Low | XS | PAT-LH | F-PAT-477 receiptFromToolExecution 把内置文件写入工具 apply_patch 记为 write:false，证据收据读写分类失真 |
| F-PAT-481 | PAT | Low | XS | PAT-LL | F-PAT-481 patent_eval 把空串或纯空白必引法条算作已满足，零实际要求仍报告引用合规 100% 通过 |
| F-PAT-482 | PAT | Low | XS | PAT-LM | F-PAT-482 清晰度评分把“大约”同时匹配为“约”和“大约”，同一处模糊限定重复扣分 |
| F-PAT-483 | PAT | Low | S | PAT-LN | F-PAT-483 检索式评分把 AND/OR/NOT、括号与字段符号计入关键词，两个关键词加布尔词即可满分通过 |
| F-PAT-485 | PAT | Low | XS | PAT-LP | F-PAT-485 反套话检查清单把任意含“权”字词当成引用标记，专利权／权重令孤立特征论述误判通过 |
| F-PAT-486 | PAT | Low | XS | PAT-LQ | F-PAT-486 评审报告把提示级 advisory finding 计入未评估并渲染在“未评估”分组 |
| F-PAT-488 | PAT | Low | XS | PAT-LS | F-PAT-488 assessEvidenceIndependent 把空答复计划等同“无法评估”，非空通知书的所有遗漏理由被跳过 |
| F-PAT-491 | PAT | Low | XS | PAT-LV | F-PAT-491 换位复核关键词表用普通对象查驳回类型，constructor/toString/__proto__ 令两个检测函数抛 TypeError |
| F-PAT-494 | PAT | Low | S | PAT-LY | F-PAT-494 草稿复核账本不校验轮次顺序和唯一性，倒序/重复轮次会翻转“末轮仍存在”结论 |
| F-PAT-495 | PAT | Low | XS | PAT-LZ | F-PAT-495 patent_metadata 不校验 timeout 取值，负数/0 直接立即超时，超大值溢出后也在 1ms 超时 |
| F-PAT-497 | PAT | Low | XS | PAT-MB | F-PAT-497 build_pdir_figure_artifact 直接调用体例解析，体例错误以裸 StyleError 逃逸且不带工具错误码 |
| F-PAT-500 | PAT | Low | XS | PAT-ME | F-PAT-500 无行首编号的单条权利要求回退全文校验时接受 0/9 等虚构 claimNo |
| F-PAT-501 | PAT | Low | XS | PAT-MF | F-PAT-501 draft-review 的 featureId 只验非空字符串，换行可伪造下一轮复核清单、报告条目与账本编号 |
| F-PAT-504 | PAT | Low | XS | PAT-MI | F-PAT-504 findMalformedKey 的数组分支只验 Array.isArray，非字符串元素被 ProblemCheckHandler 静默丢弃后仍返回通过 |
| F-PAT-506 | PAT | Low | S | PAT-MK | F-PAT-506 章节扫描把代码围栏内的 # 行与无空格 #include 当标题，导致章节正文截断或技术方案串入下一节 |
| F-PAT-507 | PAT | Low | XS | PAT-ML | F-PAT-507 raw_dot 的 RAW_DOT_MAX_BYTES 用 UTF-16 length 检查，CJK/emoji 可超 200000 字节上限 2–3 倍 |
| F-PAT-509 | PAT | Low | XS | PAT-MN | F-PAT-509 recognize_chemical_structure 显式 mode=auto 未分派且空白 image_path 被接受，空调用返回不可用而非 invalid_tool_input |
| F-PAT-510 | PAT | Low | XS | PAT-MO | F-PAT-510 fit_to_page=false 不改写画布却返回假设的 caption/visibleFigureNumbers 并把合规核算当作已带图号 |
| F-PAT-511 | PAT | Low | XS | PAT-MP | F-PAT-511 render-check-scan 的 scanSvg 剥除 text 内标签但不解码 XML 实体，实体文字占位框严重放大且内容失真 |
| F-PAT-515 | PAT | Low | XS | PAT-MT | F-PAT-515 drawingComplianceChecks 仅在 figureCount>=2 时报告缺图号，CNIPA 单幅附图未标图号被漏报 |
| F-PAT-521 | PAT | Low | XS | PAT-MZ | F-PAT-521 insideRegion 未排除多边形边界点，轮廓/孔边界归属随边方向变化并违反严格内部契约 |
| F-PAT-522 | PAT | Low | XS | PAT-NA | F-PAT-522 引线坐标帧把合法恒等 scale(1) 当非恒等缩放，节点标号退化为内嵌并产生误导告警 |
| F-PAT-524 | PAT | Low | XS | PAT-NC | F-PAT-524 PDIR schema 校验用 in 查属性，把原型同名额外字段当作已声明字段而放行 |
| F-PAT-528 | PAT | Low | XS | PAT-NG | F-PAT-528 svg-annotate 的 decodeEntities 先解 &amp; 再解其他实体造成双重解码，非法数字引用抛原生 RangeError |
| F-PAT-529 | PAT | Low | XS | PAT-NH | F-PAT-529 parseGraphvizLayout 的 parseCenter 用宽松正则后直接 Number()，畸形 pos 1..2,3 被接受为 NaN 节点中心 |
| F-PAT-531 | PAT | Low | XS | PAT-NJ | F-PAT-531 withSvgIdentity 的 hasAttribute 正则在引号属性值内误匹配 data-dsh-entity= 而跳过写入身份 |
| F-PAT-534 | PAT | Low | XS | PAT-NM | F-PAT-534 标号映射用普通对象按组件 id 写入，__proto__ 组件的显式标号在生成、投影与 DOT 重建中丢失并被重编号 |
| F-PAT-535 | PAT | Low | XS | PAT-NN | F-PAT-535 readManifest 不校验 view.anchors 数组，缺失时抛原生 TypeError、字符串反而被接受 |
| F-PAT-537 | PAT | Low | XS | PAT-NP | F-PAT-537 电路图 junctionDot 用 count >= 2 判结点，两个连接共用同一元件端口也画实心结点，与 ≥3 条连线约定不符 |
| F-PAT-538 | PAT | Low | XS | PAT-NQ | F-PAT-538 svg-annotate 的 stripTags 不识别引号内 >，含 > 的属性值尾部落入可见文本并触发错误标号匹配 |
| F-PAT-539 | PAT | Low | XS | PAT-NR | F-PAT-539 FreeCAD manifest pathOwners 不校验零件下标上界，越界归属被静默降为视图级 owner |
| F-PAT-540 | PAT | Low | XS | PAT-NS | F-PAT-540 insertRootElement/insertSvgDocumentTitle 不跳过注释中的伪根标签，insertRootElement 也不识别根属性引号内 >，metadata/title 会被插入注释或属性中 |
| F-PAT-541 | PAT | Low | XS | PAT-NT | F-PAT-541 svg-caption-metadata 的 metadata/text/轮廓清理正则不识别属性引号内 >，自闭合 metadata 漏删且轮廓清理留下属性残片 |
| F-PAT-542 | PAT | Low | XS | PAT-NU | F-PAT-542 PDIR 图号写入链接受 0/负数/小数并产出可序列化但被读取器拒绝的 v2 artifact |
| F-PAT-543 | PAT | Low | XS | PAT-NV | F-PAT-543 PDIR 剖视图编译接受 (0,90] 外剖面线角度，prepare 报告零缺项零阻断而 build 才拒绝 |
| F-PAT-544 | PAT | Low | XS | PAT-NW | F-PAT-544 solveFigure 与 PDIR 内置求解路径不转换 provider 的 VectorFigureError，正式构建泄漏裸异常并丢失工具错误码 |
| F-PAT-546 | PAT | Low | XS | PAT-NY | F-PAT-546 findExecutable 对覆盖值、环境变量与相对 PATH 返回非绝对路径，版本探测和渲染在不同 cwd 下找不到已存在的可执行文件 |
| F-PAT-547 | PAT | Low | XS | PAT-NZ | F-PAT-547 findExecutable 只检查 existsSync，目录或不可执行文件会被当作渲染器并遮蔽 PATH 后续有效可执行文件 |
| F-PAT-548 | PAT | Low | XS | PAT-OA | F-PAT-548 resolveModelRoute 与 figureRoute 把显式空串或纯空白 provider/model 当作已配置，返回空白路由而非回退或 setup_required |
| F-PAT-549 | PAT | Low | S | PAT-OB | F-PAT-549 specificationParagraphs 对重复同名标题逐节重置序号，而 headingParagraph 只取首次标题，后节证据自产即被判 quote-outside-paragraph |
| F-PAT-550 | PAT | Low | XS | PAT-OC | F-PAT-550 headingParagraph 不识别缩进 Markdown 标题，extractFigureSemantics 按允许缩进的 sectionBodies 产出证据后被 verifyEvidenceSource 判 paragraph-unresolved |
| F-PAT-551 | PAT | Low | XS | PAT-OD | F-PAT-551 law_search 与 patent_case_search 不拒绝空或纯空白 query，空搜索穿透检索端口并作为成功零命中记录 |
| F-PAT-552 | PAT | Low | XS | PAT-OE | F-PAT-552 patent_kg_query、patent_case_anchors 与 patent_wiki_search 不捕获知识服务异常，原始 Error 逃逸且缺少 tool_execution_failed 分类 |
| F-PAT-553 | PAT | Low | S | PAT-OF | F-PAT-553 figureIndexStore 与 search_patent_figure 未校验索引条目标量字段，损坏条目可穿透为违反输出 schema 的成功结果 |
| F-PAT-554 | PAT | Low | XS | PAT-OG | F-PAT-554 chemistryIndexStore 条目校验不检查候选与核心标量，坏索引无警告加载后在 renderChemicalStructure 抛原生 TypeError |
| F-PAT-555 | PAT | Low | S | PAT-OH | F-PAT-555 共享索引存储对符号链接路径原子写入时替换链接本身，不更新真实索引目标并按别名分裂缓存 |
| F-PAT-557 | PAT | Low | XS | PAT-OJ | F-PAT-557 evaluate_evidence 接受空或纯空白 snippet 并返回中等相关性/合法性评分，缺失证据原文仍获得成功判定 |
| F-PAT-559 | PAT | Low | XS | PAT-OS | F-PAT-559 审批回执 reviewedAt 只用 Date.parse 验证，年份简写、英文日期与不存在的 2 月 30 日都通过 ISO 8601 校验 |
| F-PAT-561 | PAT | Low | XS | PAT-OU | F-PAT-561 FlexiblePlan.fromJSON 对合法 JSON null 泄漏原生 TypeError，绕过声明的 FlexiblePlanError 与文件诊断 |
| F-PAT-562 | PAT | Low | S | PAT-OV | F-PAT-562 损坏索引重写前的备份失败被静默吞掉，update 仍覆盖原文件导致可恢复内容丢失 |
| F-PAT-563 | PAT | Low | S | PAT-OW | F-PAT-563 createIndexStore.load 命中进程内缓存后永不校验磁盘，另一进程成功写入的附图或标号在长驻进程始终不可见 |
| F-PAT-564 | PAT | Low | S | PAT-OX | F-PAT-564 generate_structure_figure 复用只检查 DXF 非空与 SVG mtime，内容已变的交付文件仍返回缓存成功及旧复核摘要 |
| F-PAT-565 | PAT | Low | S | PAT-OY | F-PAT-565 readCurrentFigurePointerFile 只做浅层类型检查，错误面板后缀、伪摘要与 specification:null 会穿透并在工作台查询中抛裸 TypeError |
| F-PAT-570 | PAT | Low | S | PAT-PE | F-PAT-570 patent-case-policy 用 startsWith('..') 判断工作区越界，子目录 ..nested 绕过重叠工作区校验 |
| F-PAT-571 | PAT | Low | XS | PAT-PF | F-PAT-571 parseTemplate 不接受合法 UTF-8 BOM，Windows 编辑器保存的模板被判缺少 front matter |
| F-PAT-572 | PAT | Low | S | PAT-PG | F-PAT-572 RuleEngine 标题扫描把 HTML 注释与脚本中的伪标题当真实章节，可掩盖空节或把隐藏标题报成空节 |
| F-PAT-573 | PAT | Low | XS | PAT-PH | F-PAT-573 loadBrandFromPath 对畸形 documents 父容器静默当作无品牌覆盖，事务所署名与免责声明退回默认值 |
| F-PAT-574 | PAT | Low | XS | PAT-PI | F-PAT-574 结构图模型输入把 stat 的所有异常折叠为 file_not_found，权限错误与符号链接环被误报为路径不存在 |
| F-PAT-575 | PAT | Low | S | PAT-PJ | F-PAT-575 workbench_link_patent_case 的 2xx JSON 响应无对象校验，空体泄漏 TypeError、数组或标量被当作成功空列表 |
| F-PAT-576 | PAT | Low | S | PAT-PK | F-PAT-576 文献连接器把 200 JSON null/非对象当类型化响应，检索泄漏 TypeError 或返回假空结果 |
| F-PAT-578 | PAT | Low | S | PAT-PM | F-PAT-578 tool-literature 的 snippet 按 UTF-16 切断代理对，decodeEntities 又放行代理区实体生成非法 Unicode |
| F-PAT-579 | PAT | Low | S | PAT-PN | F-PAT-579 文献错误指导扫描整段错误文本，HTTP 400 的查询因含字面量 503 被误报为限流 |
| F-PAT-580 | PAT | Low | XS | PAT-PO | F-PAT-580 paper_download 与专利 PDF 兜底下载在非 2xx 或 HTML 响应时直接抛错，不取消未消费的响应流 |
| F-PAT-581 | PAT | Low | S | PAT-PP | F-PAT-581 tool-literature XML 属性解析只认紧邻双引号并按单词边界匹配属性名，合法 Atom 属性丢失或被前缀属性错取 |
| F-PAT-584 | PAT | Low | S | PAT-PS | F-PAT-584 arXiv 的 Atom 判定只搜索任意位置的 `<feed>`，HTML 状态页被当合法空 Feed 并缓存为零命中 |
| F-PAT-585 | PAT | Low | XS | PAT-PT | F-PAT-585 OpenAlex DOI fetch 把标识符原样拼入 URL 路径，`?`、`#`、`%` 等保留字符会截断记录地址并丢失 polite 参数 |
| F-PAT-586 | PAT | Low | XS | PAT-PU | F-PAT-586 文献 GET 缓存命中在检查取消信号之前返回，已中止的公开注册表搜索仍成功得到缓存结果 |
| F-PAT-587 | PAT | Low | S | PAT-PV | F-PAT-587 networkFetch 只把取消与超时信号转发给 fetchImpl，不强制结算，忽略信号的实现可在取消或超时后成功返回 |
| F-PAT-590 | PAT | Low | S | PAT-PY | F-PAT-590 知识库安装器的可预测 PID 临时路径放过悬空符号链接，安装跟随链接写到输出目录外并把成品留成符号链接 |
| F-PAT-591 | PAT | Low | S | PAT-PZ | F-PAT-591 工作流证据账本在 500 单元边界按 UTF-16 切片，收据摘要、哈希原文与持久化记录出现孤立代理项 |
| F-PAT-594 | PAT | Low | XS | PAT-QC | F-PAT-594 withFileLock 释放失败覆盖操作本身的返回值或领域异常，调用方无法区分已提交与未执行 |
| F-PAT-596 | PAT | Low | XS | PAT-QF | F-PAT-596 电子申请说明书解析用普通对象查章节映射，`<constructor>`/`<__proto__>` 被当作合法五部分章节 |
| F-PAT-597 | PAT | Low | XS | PAT-QK | F-PAT-597 patent_fees 计数与年度入口接受不安全整数，超大年度成功产出失真行、超大权项数延迟为金额溢出 |
| F-PAT-599 | PAT | Low | XS | PAT-QM | F-PAT-599 registerManagedTool 不拒绝同类别重复注册且 disposer 无归属守卫，释放旧注册会撤销仍在生效的声明 |
| F-PAT-601 | PAT | Low | XS | PAT-QO | F-PAT-601 专利期限送达记录不校验日期先后，电子进入日或邮寄实收日早于发文日仍被当送达日并提前全部期限 |
| F-PAT-602 | PAT | Low | S | PAT-QP | F-PAT-602 专利期限 designatedMonths 只验正整数不限制安全范围，超大月数溢出日期并返回 NaN 剩余天数与正常状态 |
| F-PAT-604 | PAT | Low | XS | PAT-QR | F-PAT-604 文书模板权项号列表只验整数，不安全数字被舍入成另一权项号并写入成品 |
| F-PAT-605 | PAT | Low | XS | PAT-QS | F-PAT-605 模板字段校验用普通对象和原型链查槽位，`constructor`/`__proto__` 绕过未知槽位拒绝 |
| F-PAT-606 | PAT | Low | S | PAT-QU | F-PAT-606 电子申请解析用 Number 宽松接受十六进制和科学计数法权项号、图号与图片尺寸 |
| F-PAT-607 | PAT | Low | XS | PAT-QV | F-PAT-607 DOCX 图号解析不解 XML 数字字符引用，`图&#49;` 会隐藏文档图号并绕过重复绘制门禁 |
| F-PAT-609 | PAT | Low | S | PAT-QX | F-PAT-609 持久化工作流证据账本只检查 digest 非空，内容哈希与账本摘要失配仍成功回读 |
| F-PAT-611 | PAT | Low | S | PAT-QZ | F-PAT-611 灵活计划增删重排不维护 consumes 依赖图，成功保存后在运行时才被判不可执行 |
| F-PAT-612 | PAT | Low | S | PAT-RA | F-PAT-612 PNG 像素身份不验证块 CRC，损坏的 IHDR 或 IDAT 仍被认定为与正常图片相同像素 |
| F-PAT-614 | PAT | Low | S | PAT-RC | F-PAT-614 交付记录 placements 不限制每个图号的主图与摘要落版唯一性，单图清单可声明两次主图并零问题验证 |
| F-PAT-615 | PAT | Low | XS | PAT-RD | F-PAT-615 writeZip 不限制 16 位条目计数，65535 项被读成 ZIP64、65536 项回绕为零并成功读成空归档 |
| F-PAT-616 | PAT | Low | S | PAT-RF | F-PAT-616 ZIP 读取只使用中央目录元数据，不与本地头核对名称、方法或校验值 |
| F-PAT-617 | PAT | Low | S | PAT-RG | F-PAT-617 DOCX 文本投影丢弃段落内 w:tab、w:br 与 w:cr，可见分隔被直接粘连 |
| F-PAT-618 | PAT | Low | XS | PAT-RH | F-PAT-618 电子申请 XML 的数值实体接受代理区与 XML 禁用控制字符，非法字符进入解析结果 |
| F-PAT-619 | PAT | Low | XS | PAT-RK | F-PAT-619 电子申请 XML 属性表用普通对象赋值，合法 `__proto__` 属性被吞掉且重复不报错 |
| F-PAT-621 | PAT | Low | XS | PAT-RM | F-PAT-621 电子申请标准版本用 DOCTYPE 子串 includes 识别，非官方相似 DTD 被认作标准 1.0 |
| F-PAT-623 | PAT | Low | XS | PAT-RO | F-PAT-623 电子交付提交回执的 receivedAt 只检查非空，任意日期垃圾仍把阶段标为 submitted |
| F-PAT-624 | PAT | Low | XS | PAT-RR | F-PAT-624 草案自带项号、附图号和表题前缀只匹配 ASCII 数字，全角数字绕过校验并在 HTML 与 DOCX 通道生成重复编号 |
| F-PAT-625 | PAT | Low | XS | PAT-RS | F-PAT-625 合规检查在正文阶段剥掉标题，仅在正文词表中的内部记录用语出现在标题时漏检 |
| F-PAT-626 | PAT | Low | XS | PAT-RT | F-PAT-626 对外文书合规检查用 Number 解析证据编号与权项号，超安全整数舍入后不同编号互相匹配并漏报 |
| F-PAT-628 | PAT | Low | XS | PAT-RV | F-PAT-628 analyzeDocumentText 在较小编号重复项后回退前号，后续连续权利要求/段落被误报缺号 |
| F-PAT-629 | PAT | Low | XS | PAT-RW | F-PAT-629 patent_fees 年费查询把其他专利类型的同名条目列为已过滤，与同时输出的年费行矛盾 |
| F-PAT-630 | PAT | Low | XS | PAT-RX | F-PAT-630 patent_fees 在适用费种因缺少输入尚未定价时把减缴说明成没有落在减缴范围内的费用项 |
| F-PAT-631 | PAT | Low | XS | PAT-RY | F-PAT-631 PatsnapChannel 在响应体读取阶段把调用方取消或超时包装成 invalid_response |
| F-PAT-633 | PAT | Low | XS | PAT-SB | F-PAT-633 无附图草案的 drawingDescriptions 段落通过校验但被 HTML、DOCX 与规范文本投影静默丢弃 |
| F-PAT-634 | PAT | Low | XS | PAT-SC | F-PAT-634 CNIPR 法律状态收据只拒绝解析少于 total 的情况，解析出多于 total 的重复记录仍按完整结果返回 |
| F-PAT-635 | PAT | Low | XS | PAT-SD | F-PAT-635 案件冲突分类的 insideCaseTree 只匹配小写 _patent-case，大小写别名把包内路径误分为外部候选 |
| F-PAT-636 | PAT | Low | XS | PAT-SE | F-PAT-636 CNIPR 检索计划把 0 到 1 之间的正数 limit 取整为 0 页，CniprChannel.search 因零页载荷误报页面结构变化 |
| F-PAT-637 | PAT | Low | XS | PAT-SG | F-PAT-637 无效理由标题的具备关系词依赖未归一 ground 精确匹配，尾随空白会丢失“不具备” |
| F-PAT-638 | PAT | Low | XS | PAT-SH | F-PAT-638 模板清单列出的 HTML 文件缺失时 resolveTemplate 抛出普通 Error，未使用 DocumentRenderError |
| F-PAT-639 | PAT | Low | XS | PAT-SI | F-PAT-639 format=html 覆盖已有同名交付时保留旧 PDF，输出目录出现新 HTML 配旧 PDF |
| F-PAT-640 | PAT | Low | XS | PAT-SK | F-PAT-640 CNIPR 搜索通道只检查命中不足，页面命中数多于 total 时仍返回不一致的 total 与 hits |
| F-PAT-641 | PAT | Low | XS | PAT-SL | F-PAT-641 CNIPR 搜索行的空 pnm 属性不回退到公开号标签，有效结果行被丢弃并触发整次检索 page_state |
| F-PAT-642 | PAT | Low | S | PAT-SM | F-PAT-642 analyzeDocumentText 不跳过 Markdown 围栏，代码示例中的标题、权项号与段号会切分章节或产生伪编号问题 |
| F-PAT-643 | PAT | Low | S | PAT-SN | F-PAT-643 readRecoveryDraft 不校验 maxBytes，超过 documentReadMaxBytes 的有效恢复稿仍被整份读取并返回 |
| F-PAT-644 | PAT | Low | M | PAT-SO | F-PAT-644 恢复稿崩溃遗留的临时文件既不用于恢复也不被清理，已写完草稿会丢失且清空后正文仍残留 |
| F-PAT-647 | PAT | Low | S | PAT-SR | F-PAT-647 renderChartMarkdown 只清洗 LF 而未处理 CR/CRLF，且 Gap List 未转义换行，Windows 引文或模型文本会拆坏 Markdown 表格并注入伪行 |
| F-PAT-648 | PAT | Low | M | PAT-SS | F-PAT-648 saveClaimChart 依次写 JSON 与 Markdown 无回滚，第二步失败时调用报错但结构化图表已被替换并与旧交付物不一致 |
| F-PAT-649 | PAT | Low | XS | PAT-ST | F-PAT-649 checkEffectQuantification 的 40 单元违规摘要在代理对中间截断，emoji 等补充平面字符生成孤立高代理项 |
| F-PAT-650 | PAT | Low | XS | PAT-SU | F-PAT-650 WikiCardLoader.formatAsContext 按 UTF-16 单元截断卡片正文，补充平面字符落在 maxChars 边界时生成孤立代理项 |
| F-PAT-651 | PAT | Low | XS | PAT-SV | F-PAT-651 truncateMaterialByParagraph 第一段超限时按 UTF-16 码元截断，模型材料生成孤立高代理项 |
| F-PAT-652 | PAT | Low | XS | PAT-SW | F-PAT-652 receiptFromToolExecution 的结果摘录按 UTF-16 单元截到 2000，边界 emoji 生成孤立代理项并进入收据与 EvidenceSpan |
| F-PAT-653 | PAT | Low | XS | PAT-SX | F-PAT-653 stageFlagAndPreview 的 executor 80 单元与 atom 2000 单元预览在代理对中间截断，阶段输出展示孤立高代理项 |
| F-PAT-654 | PAT | Low | XS | PAT-SY | F-PAT-654 patent-teams 状态投影把任务输出截到 300 单元、成员最新消息截到 200 单元，边界 emoji 生成孤立代理项并进入模型可见状态 |
| F-PAT-655 | PAT | Low | M | PAT-SZ | F-PAT-655 writeRunArtifacts 顺序写 Mermaid/计划选择/注入收据，第二步失败只返回“持久化失败”但已写副产物残留 |
| F-PAT-656 | PAT | Low | XS | PAT-TA | F-PAT-656 formatRuleResults 未转义规则名、问题与修改建议中的竖线和换行，自定义规则报告可被拆成伪表格行 |
| F-PAT-657 | PAT | Low | XS | PAT-TB | F-PAT-657 parseRetrySignals 按 UTF-16 单元截断 gapId/rationale/evidence，边界 emoji 生成孤立代理项并写入修订记录 |
| F-PAT-658 | PAT | Low | S | PAT-TC | F-PAT-658 exportCaseBackup/restoreCaseBackup 中途写入失败不回滚新目录，部分备份残留并阻断同名重试 |
| F-PAT-660 | PAT | Low | XS | PAT-TE | F-PAT-660 readClaimNumber 字符串分支直接 Number 且不校验安全整数/正数，超长数字返回 Infinity、9007199254740993 被舍入后进入从权树 |
| F-PAT-661 | PAT | Low | XS | PAT-TF | F-PAT-661 patent_analysis_report 的检索查询在 200 单元处直接截断，边界 emoji 生成孤立代理项进入模型可见策略 |
| F-PAT-662 | PAT | Low | XS | PAT-TG | F-PAT-662 verifyQuoteInSource 的不匹配原因按 50 单元截断引用，边界 emoji 生成孤立代理项进入模型重试错误 |
| F-PAT-663 | PAT | Low | XS | PAT-TH | F-PAT-663 RuleEngine 违规证据与重复引证消息在 80 单元截断，边界 emoji 生成孤立代理项进入规则反馈 |
| F-PAT-664 | PAT | Low | XS | PAT-TI | F-PAT-664 validateElements 的子串失败错误按 50 单元截断要素文本，边界 emoji 生成孤立代理项进入图表重试反馈 |
| F-PAT-665 | PAT | Low | XS | PAT-TJ | F-PAT-665 formatClaimDiffReport 的正文预览按 120 单元截断，边界 emoji 生成孤立代理项进入模型比对摘要 |
| F-PAT-666 | PAT | Low | XS | PAT-TK | F-PAT-666 platformCredibility 的后缀匹配把单标签 gov/edu 主机当官方高可信，又漏掉带尾点的合法 FQDN |
| F-PAT-667 | PAT | Low | XS | PAT-TL | F-PAT-667 formatSearchCoverage 的逐轮检索日志按 80 单元截断查询串，边界 emoji 生成孤立代理项进入模型覆盖报告 |
| F-PAT-668 | PAT | Low | XS | PAT-TM | F-PAT-668 inferEvidenceType 用裸子串 notariz 判定公证证据，普通网页 URL 的路径或查询词会误分类并切换类型专属检查 |
| F-PAT-678 | PAT | Low | XS | PAT-TW | F-PAT-678 public-use 从片段提取到精确日期仍标注“精度不足”并给 0.7，低于同值 docVersion 的 0.9 |
| F-PAT-683 | PAT | Low | XS | PAT-UB | F-PAT-683 law-core 文本重合按 UTF-16 码元生成二元组，补充平面文字产生伪 gram 并误给仅共享一字的命题非零支撑分 |
| F-PAT-684 | PAT | Low | S | PAT-UC | F-PAT-684 patent-case-policy 自动绑定把同目录物化文件当作整案命中，精确属于 A 的文件因 B 同目录而被判多案歧义 |
| F-PAT-685 | PAT | Low | XS | PAT-UD | F-PAT-685 evaluate_legal_evidence 摘要把 0.4975 显示为 0.50，却仍按未舍入原值提示评分偏低 |
| F-PAT-686 | PAT | Low | S | PAT-UE | F-PAT-686 evaluate_legal_evidence 行式摘要直接插入含换行的 evidenceId 与缺失原因，可伪造模型可见评分、警告和规则行 |
| F-PAT-687 | PAT | Low | XS | PAT-UF | F-PAT-687 接管媒体类型用普通对象查扩展名，.constructor 与 .proto__ 返回函数或原型对象而非 application/octet-stream |
| F-PAT-691 | PAT | Low | XS | PAT-UJ | F-PAT-691 原始 putValidation 端口绕过了便捷工厂的已通过无条件不变量，核心校验仍会持久化 passed 与非空 conditions |
| F-PAT-692 | PAT | Low | XS | PAT-UK | F-PAT-692 专利期限查询不校验无效宣告请求日与授权公告日先后，授权前两年提出的请求仍产出确定期限 |
| F-PAT-693 | PAT | Low | S | PAT-UL | F-PAT-693 可重复通知书按传入顺序编号，倒序导入时较早送达的后续审查意见被标成“第 2 份”且 ID 与时间倒置 |
| F-PAT-694 | PAT | Low | S | PAT-UM | F-PAT-694 申请费期限标签承诺“或受理通知起15日”路径，但查询模型没有受理通知输入且永远只计算申请日起两个月 |
| F-PAT-695 | PAT | Low | XS | PAT-UN | F-PAT-695 parseTemplate 只把 CRLF 归一为 LF，合法模板使用裸 CR 行结束符时被误报缺少 front matter |
| F-PAT-696 | PAT | Low | S | PAT-UO | F-PAT-696 文档交付的不可读建议在普通文件路径中匹配 DOCX 错误词，权限失败被误报为无效 docx 包 |
| F-PAT-697 | PAT | Low | S | PAT-UP | F-PAT-697 checkDocumentText 的行号索引只识别 LF，CR-only 文档第三行问题被定位成第一行 |
| F-PAT-698 | PAT | Low | XS | PAT-UQ | F-PAT-698 writing-patterns 特征匹配不归一或去重，重复同一技术特征会翻转模式推荐顺序 |
| F-PAT-699 | PAT | Low | S | PAT-UR | F-PAT-699 query_writing_patterns 的 Markdown 模式列表不转义 name/id 换行，模式资产可伪造额外匹配项 |
| F-PAT-700 | PAT | Low | S | PAT-US | F-PAT-700 writing-patterns XML 编译器不拒绝或转义控制字符，YAML 的 \0 可生成非法 XML 提示块 |
| F-PAT-701 | PAT | Low | S | PAT-UT | F-PAT-701 document_render 摘要把工作表名中的换行原样输出，模型可见文本可伪造页/区域结果行 |
| F-PAT-702 | PAT | Low | S | PAT-UU | F-PAT-702 公共 renderPdf 页选择不校验空数组、重复或负数，非法范围仍进入子进程参数 |
| F-PAT-706 | PAT | Low | XS | PAT-UY | F-PAT-706 analyzeDocumentText 只按 LF 切行，合法 CR-only 文稿的章节、权项与段号诊断全部静默丢失 |
| F-PAT-708 | PAT | Low | S–M | PAT-VA | F-PAT-708 patent_fees 超出补缴窗口的滞纳金没有应付金额却标记为“已核验” |
| F-PAT-709 | PAT | Low | XS | PAT-VB | F-PAT-709 公开 computeFees 接受空 triggers 并把零费用报告为完整合计，绕过工具入口的 no_triggers 拒绝 |
| F-PAT-710 | PAT | Low | XS | PAT-VC | F-PAT-710 PatsnapChannel 的 401/403/500 分支直接抛错，不取消未消费的响应体与超时资源 |
| F-PAT-711 | PAT | Low | S | PAT-VD | F-PAT-711 applyNuoRequestChannel 乱序释放多个挂载后遗留旧环境覆盖，进程不再回到原值 |
| F-PAT-712 | PAT | Low | XS | PAT-VE | F-PAT-712 CNIPR 空列表与全部号码不受理的早返回绕过调用方取消，已中止调用仍成功返回 |
| F-PAT-713 | PAT | Low | S | PAT-VF | F-PAT-713 ego-browser 可用性探测把同名目录判为可执行 CLI，缺失安装被报告为可用 |
| F-PAT-714 | PAT | Low | S | PAT-VG | F-PAT-714 公开 renderPdf 仅凭退出码与路径存在判成功，零字节或非 PDF 文件仍返回 ok:true |
| F-PAT-715 | PAT | Low | S | PAT-VH | F-PAT-715 Inkscape PDF 完整性检查只认尾部 startxref/%%EOF，无 PDF 头的任意文本仍判导出成功 |
| F-PAT-716 | PAT | Low | S | PAT-VI | F-PAT-716 Inkscape PNG 完整性只比对签名与 IEND，24 字节无 IHDR/CRC 的任意内容仍判导出成功 |
| F-PAT-717 | PAT | Low | S | PAT-VJ | F-PAT-717 findChrome 把目录和不可执行空文件当作可用 Chrome，缺失或坏配置被延迟成打印失败 |
| F-PAT-718 | PAT | Low | S | PAT-VK | F-PAT-718 renderPdf 在 try/catch 外删除旧目标，同名目录或清理失败以原生 SystemError 拒绝公开调用 |
| F-PAT-719 | PAT | Low | S | PAT-VL | F-PAT-719 verify_deliverable 逐条核对渲染直接拼接多行要求，可通过结果可伪造“证据齐备”项和违规章节 |
| F-PAT-721 | PAT | Low | S | PAT-VP | F-PAT-721 紧凑引用 A0/A00 跳过条号正数校验，嵌入句中的零条号引用完全从 findings 与 unrecognized 消失 |
| F-PAT-722 | PAT | Low | S | PAT-VR | F-PAT-722 未识别引用回退成《专利审查指南》节，lockProvisions 对任意文本输出 level:'section' 并可被格式化成伪指南引用 |
| F-PAT-723 | PAT | Low | S | PAT-VS | F-PAT-723 renderRuleLockReport 把多行法条原文直接插入列表与未判定段，可伪造独立“现行有效”锁定行 |
| F-PAT-724 | PAT | Low | S | PAT-VU | F-PAT-724 沿革加载器只按形状接受生效日，不存在的 2026-02-30 可进入时点查询与 RuleLock effectiveDate |
| F-PAT-726 | PAT | Low | S | PAT-VX | F-PAT-726 cnlaw 端点配置只验字符串，空地址与含换行地址可直接进入系统提示并声称本地法律库可用 |
| F-PAT-728 | PAT | Low | XS | PAT-YE | F-PAT-728 费用 applyPercent 用 Math.round 实现 half-up，负数半分向零偏置造成正负金额相差一分 |
| F-PAT-731 | PAT | Low | S | PAT-ABS | F-PAT-731 prompt_char_limit 没有业务上限，stage 传 1e20 可把整份长文直接送入模型并放大提示词与费用 |
| F-PAT-732 | PAT | Low | S | PAT-ABT | F-PAT-732 共享 callLlm 在 provider 收到 abort 后仍正常 resolve 时返回成功，GroundednessHandler 等 atom 忽略取消 |
| F-PAT-733 | PAT | Low | XS | PAT-ABU | F-PAT-733 共享 callLlm 解构 provider.callLLM 后裸调用丢失 this，方法型合法端口全部降级为模型失败 |
| F-PAT-734 | PAT | Low | XS | PAT-ABV | F-PAT-734 node-policy 的 sleep 在定时器正常到期后不移除 abort 监听，每次重试向调用方 signal 永久累积闭包 |
| F-PAT-735 | PAT | Low | XS | PAT-ABW | F-PAT-735 LiteratureHttpClient 的并发等待队列不复查已中止 signal，pace 让出期间取消后请求继续挂起并在释放后仍发出 |
| F-PAT-737 | PAT | Low | XS | PAT-ABY | F-PAT-737 公开 networkFetch 不校验重试次数与退避范围，可持续重试或把非法/超大等待压成约 1ms |
| F-PAT-738 | PAT | Low | XS | PAT-ABZ | F-PAT-738 公开 networkFetch 不校验 timeoutMs，负值禁用超时且 Infinity/超出32位定时器值被压成约1ms假超时 |
| F-PAT-739 | PAT | Low | XS | PAT-ACA | F-PAT-739 OpenAlex 反转摘要接受不安全位置，相邻大整数折叠后词语互相覆盖并从摘要静默消失 |
| F-PAT-740 | PAT | Low | XS | PAT-ACB | F-PAT-740 PatsnapChannel 的构造/逐调用 timeoutMs 不校验安全及定时器范围，负值/NaN/超大值在请求前泄漏原生 RangeError |
| F-PAT-741 | PAT | Low | XS | PAT-ACC | F-PAT-741 公开 buildCniprSearchScript 不校验 pages，NaN/Infinity 生成 null、小数/负数生成不合法页数回执 |
| F-PAT-742 | PAT | Low | XS | PAT-ACD | F-PAT-742 CNIPR 检索与法律状态页面总数解析把超长数字转成 Infinity，坏计数仍进入回执 |
| F-PAT-743 | PAT | Low | XS | PAT-ACE | F-PAT-743 PatSnap 计费头用 parseInt 宽松截断并丢弃重试前响应 amount，计费量少计且超安全值失真 |
| F-PAT-744 | PAT | Low | XS | PAT-ACF | F-PAT-744 PatsnapChannel.pdfLinks 把归一化为空的输入报成 not_found，而不可解析号码应为 invalid_number |
| F-PAT-746 | PAT | Low | S | PAT-ACH | F-PAT-746 patent_pdf_download 的 ego 捕获只接受 response.url 等于初始 pdfUrl，CDN 重定向后的 200 PDF 永远不入 seen |
| F-PAT-747 | PAT | Low | XS | PAT-ACI | F-PAT-747 交付 manifest 解析接受重复 figureNumber，与写入器不变量不一致且消费方静默取首条绑定 |
| F-PAT-748 | PAT | Low | XS | PAT-ACJ | F-PAT-748 patent_legal_status 丢弃 CNIPR 条目错误，全失败误报 empty、部分失败仍报 served 且无告警 |
| F-PAT-749 | PAT | Low | XS | PAT-ACK | F-PAT-749 patent_legal_status 归一化后未去重，重复别名触发重复上游请求并可挤掉 20 条上限内的真实号码 |
| F-PAT-750 | PAT | Low | XS | PAT-ACL | F-PAT-750 CniprChannel 不校验构造与逐调用 timeoutMs，负数和 NaN 变成约 1ms 假超时并触发 Node 警告 |
| F-PAT-751 | PAT | Low | S | PAT-ACM | F-PAT-751 专利法律状态、元数据、检索与 PDF 下载渲染未隔离动态换行，可伪造结果、字段、摘要与告警章节 |
| F-PAT-754 | PAT | Low | XS | PAT-ACP | F-PAT-754 AsyncResultCache 不校验 ttlMs，负数/NaN 静默禁用缓存，Infinity/超大值永久返回旧值 |
| F-PAT-755 | PAT | Low | XS | PAT-ACQ | F-PAT-755 parseRetryAfterHeader 的秒转毫秒可溢出为 Infinity 或非安全整数，下载失败结果给出“等待约 Infinitys”且 JSON 变 null |
| F-DOC-022 | DOC | Low | S | DOC-B | F-DOC-022 工具变量/品牌转换与 HTML 转义用普通对象赋值，名为 `__proto__` 的自有值被丢弃 |
| F-DOC-025 | DOC | Low | S | DOC-D | F-DOC-025 ZIP 解压预算恰好耗尽后仍可接受一条 1 字节条目，总量可超过上限 |
| F-DOC-027 | DOC | Low | S | B5 | F-DOC-027 样式与模板 YAML 语法错误直接抛出第三方 `YAMLParseError`，绕过公开错误类型 |
| F-DOC-029 | DOC | Low | S | B7 | F-DOC-029 ZIP 结束目录反向搜索接受注释内的伪签名，合法注释可使完整归档读失败 |
| F-DOC-031 | DOC | Low | M | B9 | F-DOC-031 `broken_anchor` 把注释/代码示例当真实链接，同时漏掉单引号 HTML 属性 |
| F-DOC-032 | DOC | Low | S | B10 | F-DOC-032 字数预算按 UTF-16 单元而非 Unicode 字符计数，emoji 等字符被算两字 |
| F-DOC-033 | DOC | Low | S | B11 | F-DOC-033 HTML 链接清洗允许斜杠加反斜线的协议相对地址，浏览器会解析为外部站点 |
| F-DOC-034 | DOC | Low | S | B12 | F-DOC-034 front matter 把以三横线开头的非分隔行当成结束，后续内容被静默变成正文 |
| F-DOC-040 | DOC | Low | S | B18 | F-DOC-040 预览与探测清理只丢弃晚到结果，远程读取本身从不取消 |
| F-DOC-041 | DOC | Low | S | B19 | F-DOC-041 小节选择器用全文字正则匹配 `section`，注释和脚本中的示例会成为可引用小节 |
| F-DOC-042 | DOC | Low | S | B20 | F-DOC-042 英文界面的小节引用硬编码中文全角括号 |
| F-DOC-045 | DOC | Low | S | B23 | F-DOC-045 Rich Markdown 按相同文本首次出现匹配原始 EOL，删除重复行会把前一条终止符套到未编辑行 |
| F-DOC-046 | DOC | Low | S | B24 | F-DOC-046 Rich controller 缓存首次注入的大小阈值，synced 配置更新后既有 Session 仍按旧上限保存 |
| F-DOC-047 | DOC | Low | XS | PAT-QD | F-DOC-047 模板同名变量仅在 get 中采用末定义，validate 与 applyDefaults 仍处理全部声明导致类型警告与默认值失真 |
| F-DOC-048 | DOC | Low | XS | PAT-QE | F-DOC-048 document 工具族的文件族表用普通对象，`.constructor`/`.proto__` 扩展名取到原型成员并绕过校验或泄漏 TypeError |
| F-DOC-049 | DOC | Low | XS | PAT-QG | F-DOC-049 文档交付的可见文本解码把 `&constructor;` 取成对象构造函数源码，字符预算被错误放大 |
| F-DOC-050 | DOC | Low | XS | PAT-RI | F-DOC-050 模板变量默认值不按声明类型校验，number/bool 的非法默认值零告警填入成品 |
| F-DOC-051 | DOC | Low | XS | PAT-RP | F-DOC-051 document_deliver 的 char_budget 只验正整数不限制安全范围，超大模型值直接进入预算核验 |
| F-DOC-052 | DOC | Low | S | PAT-SA | F-DOC-052 模板变量默认值在 HTML 输出中未转义，显式传值被转义而默认值可注入原始 HTML |
| F-DOC-053 | DOC | Low | XS | PAT-SF | F-DOC-053 doc-style 加载器在同目录出现同名样式文件时静默后者覆盖，未拒绝重复资产 |
| F-DOC-054 | DOC | Low | XS | PAT-SJ | F-DOC-054 render_doc_template 的 date 参数承诺写入 HTML metadata，实际 HTML、Markdown 与工具结果均丢失 |
| F-DOC-055 | DOC | Low | M | PAT-WK | F-DOC-055 TemplateStore 先把显式变量转义再交给 Marked，HTML 链接/图片 URL 中的 & 被二次编码并改变查询值 |
| F-DOC-056 | DOC | Low | S | PAT-WL | F-DOC-056 DOCX Markdown 解析只按 LF 切行，合法 CR-only 文稿的标题、列表、表格和代码围栏全部失真 |
| F-DOC-057 | DOC | Low | S | PAT-WM | F-DOC-057 DOCX 行内解析从一个更长星号串中切出 `**`，不支持的 ***x*** 与 ****x**** 会丢失星号并部分加粗 |
| F-DOC-058 | DOC | Low | S | PAT-WN | F-DOC-058 DOCX 行内代码只把单反引号当分隔符，合法双反引号代码被降为普通文本并丢失分隔符 |
| F-DOC-059 | DOC | Low | S | PAT-WO | F-DOC-059 DOCX 粗体解析不递归识别内部单反引号代码，`**a `b` c**` 把反引号原样写入 Word |
| F-DOC-060 | DOC | Low | XS | PAT-WP | F-DOC-060 DOCX 单反引号代码未执行 CommonMark 首尾空格归一，`` ` a ` `` 比 HTML 多保留空格 |
| F-DOC-062 | DOC | Low | S | PAT-WS | F-DOC-062 DOCX ATX 标题不剥离可选闭合井号序列，`# Title #` 在 Word 中保留井号且与 HTML 不一致 |
| F-DOC-063 | DOC | Low | XS | PAT-WT | F-DOC-063 DOCX ATX 标题只接受普通空格分隔，合法 tab 分隔的 `#\tTitle` 被降为含井号的普通段落 |
| F-DOC-064 | DOC | Low | S | PAT-WU | F-DOC-064 OfficeKit convertTo/recalculate 在 OutputStore 持久化期间忽略中止，已取消调用仍落盘并成功返回路径 |
| F-DOC-065 | DOC | Low | S | PAT-WV | F-DOC-065 DOCX 围栏缩进把 tab 当一列，四列缩进代码示例中的三个反引号被误当真实 fence 并吞掉原文 |
| F-DOC-066 | DOC | Low | S | PAT-WW | F-DOC-066 DOCX 列表解析先 trim 缩进，嵌套子列表被全部扁平化为同级项 |
| F-DOC-067 | DOC | Low | S | PAT-WX | F-DOC-067 render_doc_template 不核对 output_path 扩展名与 format，HTML 正文可成功写入 .docx 路径 |
| F-DOC-068 | DOC | Low | S | PAT-WZ | F-DOC-068 DOCX Markdown 非代码文本不解码字符引用，`&amp;` 与数字引用以字面实体写入 Word |
| F-DOC-069 | DOC | Low | S | PAT-XA | F-DOC-069 DOCX 粗体分隔符不校验左右贴合规则，`** text **` 被误加粗并删掉星号 |
| F-DOC-070 | DOC | Low | S | PAT-XB | F-DOC-070 DOCX 表格把合法 GFM 对齐分隔行 `\| :--- \| ---: \|` 当数据，Word 多出冒号连字符行且丢失对齐 |
| F-DOC-071 | DOC | Low | XS | PAT-XC | F-DOC-071 DOCX 无序列表不识别 `-\titem`/`*\titem` 的合法 tab 分隔符，Word 把列表标记写成正文 |
| F-DOC-072 | DOC | Low | S | PAT-XD | F-DOC-072 DOCX 缩进围栏不剥离开启行的公共缩进，`w:t` 写入多余前导空格 |
| F-DOC-073 | DOC | Low | M | PAT-XE | F-DOC-073 DOCX 列表项后的普通续行被拆成独立段落，Word 丢失列表归属 |
| F-DOC-074 | DOC | Low | S | PAT-XF | F-DOC-074 DOCX 把显式硬换行折叠为普通空格，反斜杠硬换行还会把反斜杠写入 Word |
| F-DOC-075 | DOC | Low | XS | PAT-XG | F-DOC-075 DOCX 围栏边界用 Unicode trim，全角空格和不换行空格被误当合法缩进或闭合后缀 |
| F-DOC-083 | DOC | Low | S | PAT-XO | F-DOC-083 文档交付把 HTML 注释、属性和脚本中的禁用词当引用正文并产生误导性 anti_pattern 警告 |
| F-DOC-084 | DOC | Low | S | PAT-XP | F-DOC-084 HTML 可见文本把 head/title 元数据和未实例化 template 内容计入正文预算 |
| F-DOC-085 | DOC | Low | XS | PAT-XQ | F-DOC-085 模板 frontmatter 不接受 UTF-8 BOM，合法 BOM 模板被误报缺少 YAML 元数据 |
| F-DOC-086 | DOC | Low | XS | PAT-XR | F-DOC-086 模板 frontmatter 只归一 CRLF，CR-only 模板被误判为缺少 YAML 元数据 |
| F-DOC-087 | DOC | Low | XS | PAT-XS | F-DOC-087 模板与样式 loader 在目录枚举失败时泄漏原生 EACCES，绕过各自公开错误类型 |
| F-DOC-088 | DOC | Low | XS | PAT-XT | F-DOC-088 模板与样式资产用宽松 UTF-8 读取，非法名称字节静默变成 U+FFFD 后仍成功加载 |
| F-DOC-089 | DOC | Low | S | PAT-XU | F-DOC-089 模板 loader 静默忽略符号链接资产，而样式 loader 会跟随链接，配置覆盖结果不一致 |
| F-DOC-090 | DOC | Low | XS | PAT-XV | F-DOC-090 OfficeKit readPng/readPdf 对缺失或不可打开的输出泄漏 ENOENT/EACCES，而非承诺的 invalid-output |
| F-DOC-091 | DOC | Low | M | PAT-XW | F-DOC-091 OfficeKit 对 ZIP 型 Office 转换输出只检查可读字节数，HTML 写入 .docx 目标仍被报告为成功 |
| F-DOC-092 | DOC | Low | S | PAT-XX | F-DOC-092 OfficeKit renderPng 不校验 Converter 返回的图片数量，maxImages=1 仍接收并返回两张图 |
| F-DOC-093 | DOC | Low | S | PAT-XY | F-DOC-093 OfficeKit renderPng 的图片路径只做词法 relative 检查，输出目录内祖先符号链接可读取外部 PNG |
| F-DOC-094 | DOC | Low | XS | PAT-XZ | F-DOC-094 parseTemplate 对正文执行全面 trim，首行缩进代码被截掉缩进并变成标题 |
| F-DOC-095 | DOC | Low | XS | PAT-YA | F-DOC-095 专利工作日历用宽松 UTF-8 读取，损坏字节静默污染 source 出处后仍成功加载 |
| F-DOC-097 | DOC | Low | S | PAT-YG | F-DOC-097 DOCX Markdown 不解释反斜杠标点转义，Word 显示多余反斜杠且与 HTML 可见文本不同 |
| F-DOC-098 | DOC | Low | S | PAT-YH | F-DOC-098 ZIP 读取忽略通用用途加密标志，标记为加密的 STORE/DEFLATE 条目仍作为明文成功返回 |
| F-DOC-099 | DOC | Low | M | PAT-YI | F-DOC-099 DOCX 围栏代码按每行独立段落写出，再投影固定用空行连接并丢弃空段落，代码换行数量被改写 |
| F-DOC-101 | DOC | Low | M | PAT-YK | F-DOC-101 DOCX 文本框内多个段落被递归 w:t 扁平拼接，并与紧邻宿主正文直接粘连 |
| F-DOC-103 | DOC | Low | S | PAT-YM | F-DOC-103 DOCX Markdown 表格强制行首竖线，省略外侧管道的合法 GFM 表格被降为段落或拆成孤立表头与数据 |
| F-DOC-104 | DOC | Low | M | PAT-YN | F-DOC-104 DOCX 标题识别不读取 styles.xml 与 basedOn 继承，自定义标题样式被投影成无层级正文 |
| F-DOC-106 | DOC | Low | XS | PAT-YP | F-DOC-106 document_deliver 的 Markdown/HTML 核验用宽松 UTF-8 解码，损坏字节被替换后仍报告 checked |
| F-DOC-108 | DOC | Low | S | PAT-YR | F-DOC-108 文档交付的 HTML 可见文本只解码六个命名实体，`&copy;`/`&mdash;` 等合法字符被按源码长度计入预算 |
| F-DOC-109 | DOC | Low | S | PAT-YS | F-DOC-109 XLSX 预览忽略 workbookView.activeTab，打开时始终选中第一张可见工作表 |
| F-DOC-110 | DOC | Low | S | PAT-YT | F-DOC-110 DOCX 文本投影把 ruby 注音读音拼到正文前，重复污染原句 |
| F-DOC-111 | DOC | Low | S | PAT-YU | F-DOC-111 HTML 可见文本把 textarea 内字面标签当真实标记剥离，字符预算可少算并错误放行 |
| F-DOC-112 | DOC | Low | S | PAT-YV | F-DOC-112 XLSX 预览用 fflate 按名对象解包，完全同名重复部件绕过歧义拒绝并静默择一 |
| F-DOC-114 | DOC | Low | M | PAT-YX | F-DOC-114 旧版 XLS 预览固定返回空 unsupportedFeatures，真实图表被静默省略而无提示 |
| F-DOC-115 | DOC | Low | S | PAT-YY | F-DOC-115 模板变量定义不 trim 首尾空白，默认值与按声明名传入的值都永远无法替换占位符 |
| F-DOC-116 | DOC | Low | S | PAT-YZ | F-DOC-116 list_doc_templates 把模板元数据换行原样拼入列表，可伪造额外模板和模型指令 |
| F-DOC-117 | DOC | Low | S | PAT-ZA | F-DOC-117 document_deliver 状态报告直接嵌入路径/原因换行，模型文本可伪造“已通过”核验行 |
| F-DOC-118 | DOC | Low | S | PAT-ZD | F-DOC-118 同一文件不同路径拼写的 unreadable_ack 未规范去重，第二条原因被静默忽略且零警告 |
| F-DOC-119 | DOC | Low | S | PAT-ZE | F-DOC-119 render_doc_template 成功状态与缺变量错误直接拼接路径/变量名换行，可伪造状态或指令行 |
| F-DOC-120 | DOC | Low | S | PAT-ZF | F-DOC-120 同一规范文件以不同格式重复声明时只保留首次拼写，`other` 在前会静默丢弃后续格式声明并跳过核验 |
| F-DOC-121 | DOC | Low | XS | PAT-ZG | F-DOC-121 DOCX 写出链对未配对 UTF-16 代理项静默替换为 U+FFFD，成稿内容与输入不一致 |
| F-DOC-122 | DOC | Low | XS | PAT-ZH | F-DOC-122 list_doc_templates 结构化结果包含变量说明，模型可见文本却完全丢弃每个变量的 description |
| F-DOC-123 | DOC | Low | XS | PAT-ZL | F-DOC-123 XLSX 单向冻结窗格把缺失轴写成 -1，FortuneSheet 滚动定位用负下标取宽高后丢失向上或向左滚动 |
| F-DOC-124 | DOC | Low | S | PAT-ZM | F-DOC-124 XLSX 预览完全忽略 indexed 调色板颜色，索引字体与填充消失且边框被误画成黑色 |
| F-DOC-125 | DOC | Low | XS | PAT-ZN | F-DOC-125 DOCX Markdown 不识别加号无序列表标记，标准列表被合并成带字面加号的普通段落 |
| F-DOC-126 | DOC | Low | S | PAT-ZO | F-DOC-126 DOCX Markdown 完全不识别有序列表，编号步骤被合并成保留字面序号的一个普通段落 |
| F-DOC-127 | DOC | Low | S | PAT-ZP | F-DOC-127 DOCX Markdown 只识别 ATX 标题，Setext H1/H2 被输出为带等号或连字符的普通段落 |
| F-DOC-128 | DOC | Low | S | PAT-ZQ | F-DOC-128 XLSX 预览静默忽略渐变填充，真实 gradientFill 在结果中无背景且没有未支持提示 |
| F-DOC-129 | DOC | Low | XS | PAT-ZR | F-DOC-129 HTML 数字字符引用的错误恢复不符浏览器，空码点与越界引用被按源码长度计字且代理区可生成孤立代理项 |
| F-DOC-130 | DOC | Low | S | PAT-ZS | F-DOC-130 HTML 扫描把所有 `/>` 都当自闭合空元素，非 void 的 script/style/code 等正文脱离范围并把 warn 误升级为 block |
| F-DOC-131 | DOC | Low | S | PAT-ZT | F-DOC-131 XLSX 主题色 tint 用 RGB 线性插值代替 HSL 亮度调整，实际渲染颜色与 Office/LibreOffice 不一致 |
| F-DOC-132 | DOC | Low | S | PAT-ZU | F-DOC-132 DOCX 标题不解析行内粗体与代码，ATX 标题中的 `**` 和反引号被原样写入 Word |
| F-DOC-133 | DOC | Low | S | PAT-ZV | F-DOC-133 XLS/XLSX 时长格式 `[h]:mm:ss` 被 FortuneSheet 格式化器变成空显示文本 |
| F-DOC-134 | DOC | Low | M | PAT-ZW | F-DOC-134 DOCX 行内解析缺少标准斜体与下划线强调，`*…*`、`_…_`、`__…__` 控制符全部原样进入正文 |
| F-DOC-135 | DOC | Low | M | PAT-ZX | F-DOC-135 DOCX Markdown 不解析行内链接，来源 URL 与 Markdown 标记作为普通文字进入 Word |
| F-DOC-136 | DOC | Low | XS | PAT-ZY | F-DOC-136 XLSX 负文本旋转角度原样传给 FortuneSheet，向上旋转的单元格在预览中被重置为水平 |
| F-DOC-137 | DOC | Low | XS | PAT-ZZ | F-DOC-137 XLSX `centerContinuous` 水平对齐被折叠成左对齐，跨列标题的居中语义在预览中丢失 |
| F-DOC-138 | DOC | Low | S | PAT-AAA | F-DOC-138 XLSX 下划线线型全部折叠为同一数值，双下划线与会计下划线差异在转换阶段丢失 |
| F-DOC-139 | DOC | Low | S | PAT-AAB | F-DOC-139 DOCX Markdown 把任何前导 `\|` 误认成表格，缺少 GFM 分隔行的普通表达式被拆列并加粗 |
| F-DOC-140 | DOC | Low | M | PAT-AAC | F-DOC-140 DOCX Markdown 不解析块级引用，连续 `>` 引文被合并为保留引用符号的普通段落 |
| F-DOC-141 | DOC | Low | S | PAT-AAD | F-DOC-141 XLSX 预览静默忽略单元格对角边框，上斜/下斜线与颜色在 borderInfo 中完全消失 |
| F-DOC-143 | DOC | Low | S | PAT-AAF | F-DOC-143 broken_anchor 不按 HTML 属性规则解码链接目标，编码的片段链接会漏报或误报 |
| F-DOC-144 | DOC | Low | M | PAT-AAG | F-DOC-144 DOCX Markdown 不解析图片语法，图片在 Word 中退化为字面 `![alt](path)` 且无未支持提示 |
| F-DOC-145 | DOC | Low | M | PAT-AAH | F-DOC-145 anti_pattern 按裸子串阻断法律与数学固定术语，“完全民事行为能力”和“绝对值”被误报并建议错误替换 |
| F-DOC-146 | DOC | Low | XS | PAT-AAI | F-DOC-146 XLSX 缺少可选 sheetFormatPr 时输出 defaultRowHeight:NaN，正常默认行高和数值契约同时失真 |
| F-DOC-147 | DOC | Low | S | PAT-AAJ | F-DOC-147 DOCX Markdown 不识别 thematic break，`---`/`***`/`___` 分隔符作为普通段落进入 Word |
| F-DOC-148 | DOC | Low | S | PAT-AAL | F-DOC-148 XLSX 字体与富文本 run 的上下标设置全部丢失，`m²`/化学式脚标退化成普通基线字符 |
| F-DOC-150 | DOC | Low | S | PAT-AAN | F-DOC-150 length_budget 对 Markdown 直接统计源码控制符，粗体、标题和链接目标膨胀可见字数并误报超预算 |
| F-DOC-151 | DOC | Low | S | PAT-AAO | F-DOC-151 DOCX Markdown 不识别普通缩进代码块，四空格/tab 代码被去缩进并与下一行合并成普通段落 |
| F-DOC-152 | DOC | Low | XS | PAT-AAP | F-DOC-152 DOCX 表格按所有正文行的最大宽度扩列，超出 GFM 表头列的单元格未忽略并造成错位 |
| F-DOC-153 | DOC | Low | M | PAT-AAQ | F-DOC-153 DOCX 行内解析不处理原始 HTML 标签，`<b>`/`<br>` 等源码原样进入 Word 且没有降级提示 |
| F-DOC-154 | DOC | Low | XS | PAT-AAR | F-DOC-154 document_deliver 的 unreadable_ack 可把目录等非普通文件登记为交付物 |
| F-DOC-156 | DOC | Low | XS | PAT-AAU | F-DOC-156 document_deliver 接受重复 P0 项并显示“P0 6 项通过”，同一结果又警告缺少五项 |
| F-DOC-157 | DOC | Low | XS | PAT-AAW | F-DOC-157 Markdown 标题下划线强调未按行内语法还原，`# _emphasis_` 的合法锚点被报成断链 |
| F-DOC-158 | DOC | Low | S | PAT-AAX | F-DOC-158 checkDocumentText 的 matches 数组先全量分配再截断，4 MiB 密集占位符文稿仍膨胀到约 83 MB 堆并阻塞约 298 ms |
| F-DOC-159 | DOC | Low | XS | PAT-AAZ | F-DOC-159 同一禁用词可重复声明为不同严重度与替换词，样式提示和交付检查同时给出冲突指令 |
| F-DOC-160 | DOC | Low | S | PAT-ABA | F-DOC-160 HTML 模板渲染不生成标题 id，检查器却把标题 slug 视为已声明锚点并放行失效目录链接 |
| F-DOC-161 | DOC | Low | S | PAT-ABB | F-DOC-161 broken_anchor 不解析 Markdown 引用式链接，`[go][target]` 指向 `[target]: #missing` 的死链完全漏报 |
| F-DOC-162 | DOC | Low | S | PAT-ABD | F-DOC-162 DOCX Markdown 不解析 GFM 删除线，`~~旧表述~~` 在 Word 中保留波浪线源码且没有删除语义 |
| F-DOC-163 | DOC | Low | S | PAT-ABE | F-DOC-163 DOCX Markdown 不解析 GFM 任务列表，已勾选与待办状态退化为字面 `[x]`/`[ ]` |
| F-DOC-164 | DOC | Low | S | PAT-ABF | F-DOC-164 HTML renderer 的 GFM 裸 URL 自动链接吞入中文句读与后续正文，href 和链接文字同时错误 |
| F-DOC-166 | DOC | Low | S | PAT-ABH | F-DOC-166 未闭合 HTML 开始标签被 visibleText 当正文，隐藏属性中的占位符被错误阻断 |
| F-DOC-167 | DOC | Low | S | PAT-ABI | F-DOC-167 broken_anchor 忽略 HTML base 元素，外部基准下的 `#fragment` 被误当同文档锚点 |
| F-DOC-169 | DOC | Low | M | PAT-ABK | F-DOC-169 HTML 可见文本扫描忽略 hidden、内联 display:none 与默认关闭的 details/dialog，隐藏子树仍阻断登记并膨胀字数预算 |
| F-DOC-170 | DOC | Low | S | PAT-ABL | F-DOC-170 DOCX 合成页眉/页脚标签与页眉文字被当作正文，body 字数预算无端膨胀 4 到 18 字 |
| F-DOC-171 | DOC | Low | M | PAT-ABM | F-DOC-171 HTML visibleText 把外来内容中的 CDATA 当声明整体跳过，SVG/MathML 可见文本被漏计并误报空节 |
| F-DOC-172 | DOC | Low | S | PAT-ABN | F-DOC-172 HTML visibleText 把 <?...?> 处理指令当可见正文，字数虚增、空节漏报并阻断隐藏占位符 |
| F-DOC-173 | DOC | Low | S | PAT-ABO | F-DOC-173 HTML visibleText 把空或非字母结束标签当正文，预算虚增、空节漏报并阻断隐藏占位符 |
| F-LEG-025 | LEG | Low | S | LEG-E | F-LEG-025 `legal-law` 整库同步和异步加载把单文件读取错误直接抛成普通 `Error` |
| F-LEG-027 | LEG | Low | S | LEG-G | F-LEG-027 引文判定表只转义竖线，命题换行会拆开 Markdown 行 |
| F-LEG-029 | LEG | Low | S | LEG-I | F-LEG-029 法律证据规则不检查重复 id，同一评估可产出多条同 id 发现 |
| F-LEG-031 | LEG | Low | S | LK-E | F-LEG-031 `related_laws` JSON 数组中的非字符串元素被渲染成伪法名 |
| F-LEG-032 | LEG | Low | S | PAT-OK | F-LEG-032 电子数据 hashVerified:false 仍因记录内容哈希获得净真实性加分，真实性 0.80/综合 0.775 仍为中等偏高 |
| F-LEG-038 | LEG | Low | XS | PAT-OR | F-LEG-038 legal-evidence 插件对已存在但不可读的规则路径抛裸 EISDIR/EACCES，与声明的 LegalEvidenceRuleAssetError 不一致 |
| F-LEG-039 | LEG | Low | S | PAT-PA | F-LEG-039 SQLite LIKE 兜底只对 ASCII 忽略大小写，非 ASCII 字母查询与内存后端返回相反结果 |
| F-LEG-040 | LEG | Low | XS | PAT-QH | F-LEG-040 法律知识检索把条号列宽松 Number 化为负数、小数、0 或 NaN，损坏行仍作为正常命中返回 |
| F-LEG-041 | LEG | Low | XS | PAT-QI | F-LEG-041 共享索引解析只按形状接受日期，非闰年 2 月 30 日与 13 月仍被记为已核验日期 |
| F-LEG-042 | LEG | Low | XS | PAT-QJ | F-LEG-042 共享索引导入接受超出安全整数范围的条号、款号与年度，精度丢失后不同输入无法区分 |
| F-LEG-043 | LEG | Low | XS | PAT-QT | F-LEG-043 法条命题截断按 UTF-16 切片，第 40 单元落在代理对时生成孤立高代理项 |
| F-LEG-044 | LEG | Low | S | PAT-RE | F-LEG-044 法规索引 paragraphs 只查重复不验证连续升序，倒序 `[2,1]` 加载成功并把款级引用退回整条误判 valid |
| F-LEG-045 | LEG | Low | XS | PAT-RJ | F-LEG-045 法律引用名表用普通对象查自定义法名，`constructor`/`__proto__` 被解析成函数或对象 |
| F-LEG-046 | LEG | Low | S | PAT-RQ | F-LEG-046 公共 resolveLawValidity 不验证 asOf，非法日历日期按字符串序判成 in-force 或 expired |
| F-LEG-047 | LEG | Low | S | PAT-VM | F-LEG-047 legal-law 整库异步加载在最后一次事件循环让出期间收到中止仍成功返回完整索引 |
| F-LEG-049 | LEG | Low | S | PAT-VQ | F-LEG-049 assertLegalLawIndexReadable 只用 statSync 检查 manifest，同名目录可让插件启动成功并在首次核验才报 EISDIR |
| F-LEG-050 | LEG | Low | S | PAT-VT | F-LEG-050 legal_knowledge_search 摘要把多行 query 原样嵌入正文，空结果仍可生成伪造命中数与效力结论行 |
| F-LEG-051 | LEG | Low | XS | PAT-VV | F-LEG-051 法律证据中英文 README 把证人利害关系未评估发现写成不存在的 LEGAL-EVI-GEN-007 |
| F-LEG-052 | LEG | Low | S | PAT-VY | F-LEG-052 SQLite 法规层级与司法解释类型直接断言闭集，BOGUS 等任意字符串穿透 search 与 getById |
| F-LEG-053 | LEG | Low | S | PAT-VZ | F-LEG-053 法律证据规则把非映射 weights 静默当作未配置，标量、数组与字符串权重配置无告警失效 |
| F-LEG-054 | LEG | Low | S | PAT-WA | F-LEG-054 legal-knowledge 安装器在裁剪或 VACUUM 失败后遗留整份 PID 临时库，正式输出未生成也不清理 |
| F-LEG-055 | LEG | Low | S | PAT-WB | F-LEG-055 内存法律检索把重复查询词重复计分，一词重复可与两个不同词命中打平并改变 limit 截断结果 |
| F-LEG-061 | LEG | Low | S | PAT-WI | F-LEG-061 法律证据引擎无资产时执行内置通用规则却不通过 getRules/getRulesByType 暴露，规则目录与 findings 自相矛盾 |
| F-LEG-062 | LEG | Low | S | PAT-WJ | F-LEG-062 getRules/getRulesByType 只复制数组不隔离规则对象，读取方修改返回项会直接改写引擎后续评估 |
| F-LEG-063 | LEG | Low | S | PAT-WQ | F-LEG-063 法律证据规则把纯空白 id/description 当有效规则，critical finding 携带不可对应规则的空白编号 |
| F-LEG-066 | LEG | Low | XS | PAT-YD | F-LEG-066 法律证据规则把畸形 conditions 当缺席并静默过滤非字符串项及 legalBasis |
| F-LEG-067 | LEG | Low | S | PAT-ZB | F-LEG-067 法律检索同分结果的内存后端按输入顺序、SQLite 按 id 排序，limit=1 时两后端返回不同首条 |
| F-LEG-068 | LEG | Low | S | PAT-ZC | F-LEG-068 法律检索空字符串过滤在内存与 SQLite 口径相反，`caseType:""` 一后端全命中另一后端为零 |
| F-LEG-069 | LEG | Low | XS | PAT-ZI | F-LEG-069 legal_knowledge_search 静默忽略与 scope 不匹配的过滤参数，调用方会把未过滤结果误当已筛选 |
| F-LEG-070 | LEG | Low | S | PAT-ZJ | F-LEG-070 法律检索分词把中英文终止标点留在词项内，带问号的查询零命中并丢失多词排序权重 |
| F-LEG-071 | LEG | Low | XS | PAT-ZK | F-LEG-071 法律检索分词丢弃所有单字符词项，真实存在的单字中文查询在内存与 SQLite 均返回零命中 |
| F-LEG-072 | LEG | Low | S | PAT-AAK | F-LEG-072 法律检索未做 Unicode 宽度归一，全角 `ＡＢＣ` 查询在内存与 SQLite 中都漏掉 ASCII `ABC` 记录 |
| F-LEG-073 | LEG | Low | S | PAT-AAT | F-LEG-073 法律与专利共享续指只接受单字连词，正式并列引用“第143条或者第144条、第145条”漏掉后续全部条号 |
| F-LEG-074 | LEG | Low | XS | PAT-AAV | F-LEG-074 未识别引文只返回前 10 种，法条核验报告却把这个截断数组长度写成文本中确有的“10 处” |
| F-LEG-078 | LEG | Low | XS | PAT-ABQ | F-LEG-078 公开法条判定 API 不验证 supportThreshold，零/负阈值把无关条文判 valid 且越界值生成不可能百分比 |
