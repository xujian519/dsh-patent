# 持续审阅风险台账

本页按影响与修复依赖汇总当前 812 项新发现、一项仍成立的文档历史测试缺口，以及三项历史专利纯测试缺口，共 816 项，不替代各发现的证据正文。状态更新于 2026-12-29：P0-1A 的 5 项已由 PR #1293 修复并合并，P0-1B 的 4 项已由 PR #1295 修复并合并，P0-2 的 3 项已由 PR #1296 修复并合并，P0-3A 的 7 项已由 PR #1299、PR #1300 与 PR #1305 修复并合并，P0-3B 的 3 项已由 PR #1313 修复并合并，P1-A 的 30 项已由 PR #1305 与 PR #1314 修复，P1-B 的 8 项与同根因 F-PAT-221 已由 PR #1315 修复并合并，P1-C 的 10 项已由 PR #1316 修复，P2-LEG 的 21 项与 P3-LEG 的 35 项已由 PR #1304 修复并合并；其余批次仍等待用户明确批准。

## 总体队列

| 顺序 | 发现 | 建议批次 | 严重度 | 当前影响 | 处置状态 |
|---:|---|---|---|---|---|
| 1 | F-LEG-018、F-LEG-019 | LEG-C | High | 畸形中文数字被读成另一条；千位正式条号同时绕过引用与未识别扫描 | 已修复（PR #1299） |
| 2 | F-PAT-160 | PAT-B | High | 同一物理目录的别名可绕过模式锁并读写不同模式记录 | 已修复（PR #1293） |
| 3 | F-PAT-161 | PAT-C | High | 零引用或含未识别片段的 law_verify 被登记为无条件通过，可满足成文门禁 | 已修复（PR #1305） |
| 4 | F-PAT-162 | PAT-D | Medium | 多宿主恢复稿写入可让旧 editSequence 覆盖较新草稿 | 待批准 |
| 5 | F-PAT-163 | PAT-E | Medium | 提交存在但结果引用缺失时，重放不会修复完成操作日志 | 待批准 |
| 6 | F-PAT-164 | PAT-F | Medium | 受管成文未执行已声明的返回记录联合校验，相关校验模块在生产路径无消费者 | 已修复（PR #1305） |
| 7 | F-PAT-165 | PAT-G | Medium | 专利工具与工作台接受空白审批密钥，部分直接读取路径还会在无密钥时信任签发方 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 8 | F-PAT-166 | PAT-H | Medium | 共享兼容案件的操作编号未包含案件身份，相同 requestId 可跨案触发全局操作冲突 | 待批准 |
| 9 | F-PAT-167 | PAT-I | Medium | 权利要求中的畸形或过宽引用被解析为空，整项被误分类为独立权利要求 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 10 | F-DOC-023 | DOC-A | Medium | 超过 80 字符或含花括号/换行的变量名与 `{{…}}` 同时逃过模板替换、残留报告与交付门禁 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 11 | F-DOC-024 | DOC-C | Medium | 会话释放与输出保存并发时，释放可先结束并留下该会话的转换文件 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 12 | F-PAT-168 | PAT-J | Medium | 编辑中的正文暂存重命名候选并采纳后，恢复稿被清除，未提交修改静默丢失 | 待批准 |
| 13 | F-DOC-021 | B3 | Medium | volatile 资源上限不作用于既有 Office、Excel、Rich 会话 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 14 | F-LEG-017 | LEG-B | Medium | 负权重、`NaN`、无穷或未归一化总和导致反向、恒值或非有限综合分 | 已修复（PR #1304） |
| 15 | F-LEG-020 | LK-A | Medium | 效力过滤把 `limit=1` 变成逐行 SQL 分页，实测 5,000 条失效前缀约 1.05 秒 | 已修复（PR #1304） |
| 16 | F-PAT-159 | PAT-A | Medium | PFIE 空白特征被当成有效 Solution，问题/认知缺方案的违规被漏报 | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 17 | F-LEG-023 | LK-C | Medium | 指导案例多词查询在 SQLite 为空、在内存命中 | 已修复（PR #1304） |
| 18 | F-DOC-019、F-DOC-020 | B2 | Low–Medium | 浏览器可执行的 legacy 脚本未打包；嵌套或缩进代码示例被 Rich 门禁误拒绝 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 19 | F-LEG-021、F-LEG-022 | LK-B | Medium | 工具对精确过滤和相关度方向说明错误；非法日期缺少稳定错误码 | 已修复（PR #1304） |
| 20 | F-LEG-016 | LEG-A | Medium | 物证缺失已说明原因时，评分承认说明但规则发现声称未说明 | 已修复（PR #1304） |
| 21 | F-DOC-007 | B1 | Medium | Office 成功路径删掉监听清理仍可能不被测试发现 | 待批准，纯测试 |
| 22 | F-PAT-169 | PAT-K | Low | 改写大小写后的小写下标直接用于原文选区，部分 Unicode 文本的查找会落到错误位置 | 待批准 |
| 23 | F-PAT-170 | PAT-L | Low | 慢候选采纳完成后不核对原选择，可能把用户拉回旧文稿或在新案件下显示旧成功提示 | 待批准 |
| 24 | F-DOC-022 | DOC-B | Low | 名为 `__proto__` 的自有模板变量或品牌键在工具参数转换/HTML 转义时被普通对象赋值吞掉 | 待批准 |
| 25 | F-DOC-025 | DOC-D | Low | ZIP 预算刚好耗尽后仍接受一条 1 字节条目，最终解压总量可以超过上限 1 字节 | 待批准，纯预算边界 |
| 26 | F-PAT-171 | PAT-M | Low–Medium | 旧在途加载在 `clear()` 后完成仍会写回缓存，覆盖失效后的新结果 | 待批准 |
| 27 | F-PAT-033 | PAT-T1 | Medium | 附图渲染器遗漏截止期 `dispose()` 时，现有成功、超时与取消用例不能发现残留监听 | 待批准，纯测试 |
| 28 | F-PAT-034 | PAT-T1 | Low | 新下载不再写入正确摘要时，现有续传测试仍可通过 | 待批准，纯测试 |
| 29 | F-PAT-037 | PAT-T1 | Medium | PDF 渲染遗漏宽限或监听清理时，现有成功、超时与取消用例不能发现 | 待批准，纯测试 |
| 30 | F-PAT-172 | PAT-N | Low | TRIZ 资产中的纯空白原理、分离原则或信号能逃过启动校验并进入模型输出 | 待批准 |
| 31 | F-PAT-173 | PAT-O | Low | README 承诺公开导出 `validateTrizAssets`，实际根入口不可导入 | 待批准，需确认保留公开导出或收窄文档 |
| 32 | F-PAT-174 | PAT-P | Low | 法律索引或沿革单文件读取失败以普通 `Error` 逃逸，绕过文档承诺的类型化资产错误 | 待批准 |
| 33 | F-PAT-175 | PAT-Q | Low–Medium | `rule-lock` 遇到混合数组会静默丢弃非字符串项，报告仍像完整检查 | 待批准，需确认整批拒绝或逐项未判定 |
| 34 | F-LEG-024 | LEG-D | Medium | 多个 `legal-law` 索引实例共用全局法律名表，后加载实例会让先加载实例的引文无法解析 | 已修复（PR #1304） |
| 35 | F-LEG-025 | LEG-E | Low | `legal-law` 整库同步/异步加载把单文件读取错误直接抛成普通 `Error` | 已修复（PR #1304） |
| 36 | F-LEG-026 | LEG-F | Medium | 已识别续指会在未识别扫描中遮住别处同名的未解析片段，报告可能漏报未核验文本 | 已修复（PR #1304） |
| 37 | F-LEG-027 | LEG-G | Low | 引文判定表的单元格含换行时会拆开 Markdown 行，模型可见表格可被重排 | 已修复（PR #1304） |
| 38 | F-LEG-028 | LEG-H | Medium | 法律证据规则缺少合法 `rules` 数组时插件仍启动，两条关键通用检查静默消失 | 已修复（PR #1304） |
| 39 | F-LEG-029 | LEG-I | Low | 法律证据规则不检查重复 id，同一评估可产出多条同 id 发现 | 已修复（PR #1304） |
| 40 | F-LEG-030 | LK-D | High | 法律知识库安装只复制主 `.db`，活跃 WAL 中已提交的 schema 和记录静默丢失 | 已修复（PR #1296） |
| 41 | F-LEG-031 | LK-E | Low | 指导性案例 `related_laws` 中 null、对象和数字被转成伪法名展示 | 已修复（PR #1304） |
| 42 | F-PAT-176 | PAT-R | Medium | 费用资产接受小数百分数，计价时却按安全整数检查并抛伪溢出错误 | 待批准，需确认官方费率是否允许小数 |
| 43 | F-PAT-177 | PAT-S | Medium | 文件工具自动绑定与显式/父会话绑定并发时，已绑定他案的会话仍可继续访问先前推断的案件目录 | 待批准 |
| 44 | F-PAT-178 | PAT-U | Low | 自定义 ego `pathEntries` 时，可用性探测能看到 home local bin，而实际 spawn PATH 看不到 | 待批准，需确认 pathEntries 是追加还是覆盖语义 |
| 45 | F-PAT-179 | PAT-V | Low | 工作流运行记录重载时，证据收据 `args` 的自有 `__proto__` 键被普通对象赋值吞掉 | 待批准 |
| 46 | F-PAT-180 | PAT-W | Low | 制品索引与 artifact body 仅弱校验元数据，坏 ref、错配 digest、负或失真 bytes 仍被接受 | 待批准 |
| 47 | F-PAT-181 | PAT-X | Low | 重规划只按 32 位 FNV 哈希复用完成状态，碰撞的不同步骤会被错误跳过 | 待批准 |
| 48 | F-PAT-182 | PAT-Y | Medium | 多审批门流程总从基础运行续跑，会回到旧门并重复执行两门之间的模型或检索阶段 | 待批准 |
| 49 | F-PAT-183 | PAT-Z | Low | 计划编译事件把案卷号写进运行号，无法与对应工作流结果和续跑记录关联 | 待批准 |
| 50 | F-PAT-184 | PAT-AA | Medium | 后台任务在模型或检索阶段内取消时报告失败、丢弃此前产出并不保存恢复点 | 待批准 |
| 51 | F-PAT-185 | PAT-AB | Medium | claim_chart_build 漏传取消信号，已取消调用仍会重试并请求模型 | 待批准 |
| 52 | F-PAT-186 | PAT-AC | Medium | 重复目标 ID 可让一份正文的引文同时证明两个同名目标均已覆盖 | 待批准 |
| 53 | F-PAT-187 | PAT-AD | Medium | 可重绑定的附图端口绕过图片能力门发向会话当前模型，并误报实际模型 | 待批准，当前固定随包装配不触发 |
| 54 | F-PAT-188 | PAT-AE | Medium | 重复附图标记在检查前被静默去重，丢失后项且仍返回无警告可用 | 待批准 |
| 55 | F-PAT-189 | PAT-AF | Medium | flexible_plan 取消后没有普通恢复入口，并被渲染成等待审批，普通再跑会从头覆盖恢复点 | 待批准 |
| 56 | F-PAT-190 | PAT-AG | Medium | flexible_plan 的 autoConfirm 用运行前旧快照覆盖并发新增或修改的阶段 | 待批准 |
| 57 | F-PAT-191 | PAT-AH | Medium | 多面板把不同面板的同 ID 组件当成同一部件，两个不同部件获得同一标号 | 待批准 |
| 58 | F-PAT-192 | PAT-AI | Low | 后续面板索引失败时前面条目不回滚，持久半套索引却返回 indexed:false | 待批准 |
| 59 | F-PAT-193 | PAT-AJ | Medium | 正式附图构建忽略规范化输入的原案号，可把 A 案图形写成 B 案制品 | 待批准 |
| 60 | F-PAT-194 | PAT-AK | High | add_patent_figure_references 可覆盖原图，并可经符号链接写出 workspaceRoot | 已修复（PR #1293） |
| 61 | F-PAT-195 | PAT-AL | Medium | 重新拼版减少页数或取消摘要后，旧页、旧 PDF/摘要仍留在交付目录 | 待批准 |
| 62 | F-PAT-196 | PAT-AM | Medium | 结构图复用键漏掉线宽/字高阈值，配置调严后仍复用旧警告 | 待批准 |
| 63 | F-PAT-197 | PAT-AN | Medium | 结构图缓存直接沿用 indexed:true，索引丢失后不补写却继续报告已索引 | 待批准 |
| 64 | F-PAT-198 | PAT-AO | Low | 共享 SVG 读取无上限，2 MB 等下游限制执行前已完整分配大文件 | 待批准 |
| 65 | F-PAT-199 | PAT-AP | Medium | PDF 续传信任 MANIFEST 路径/时间，可把目录外文件当已下载，非法 ts 使工具抛原生 RangeError | 待批准 |
| 66 | F-PAT-200 | PAT-AQ | Medium | PDF 响应体无字节上限，快速大流在超时前可耗尽进程内存 | 待批准 |
| 67 | F-PAT-201 | PAT-AR | Medium | 附图形式缺字高量测时静默略过 PCT/USPTO 法定下限，空 findings 仍可读成通过 | 待批准 |
| 68 | F-PAT-202 | PAT-AS | Medium | 申请审核附图 finding schema 拒绝 advisory/未评估标记，真实复核输出不能无损传入 | 待批准 |
| 69 | F-PAT-203 | PAT-AT | Medium | 项目规则包清单静默忽略非法 overrides 并接受空 domain，私有门禁可能少加载 | 已修复（PR #1319） |
| 70 | F-PAT-204 | PAT-AU | Medium | 显式规则域、内置规则文件或电学 scope 缺失损坏时，门禁以较少规则继续且可能无反例告警 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 71 | F-PAT-205 | PAT-AV | Medium | 激活覆盖的 overrides 容器类型错误时被静默当成空表，整份评审补丁不生效 | 已修复（PR #1319） |
| 72 | F-PAT-206 | PAT-AW | Low | Unicode 大小写折叠改变长度后复用下标，窗口边界的否定命中会被误判为肯定 | 待批准 |
| 73 | F-PAT-207 | PAT-AX | Medium | “非显而易见”被计为显而易见，创造性反向结论可通过三步法与互斥否定路径 | 待批准 |
| 74 | F-PAT-208 | PAT-AY | Medium | structural_analysis 忽略否定语境，明确缺少要素的反向文本仍通过关键规则 | 待批准 |
| 75 | F-PAT-209 | PAT-AZ | Medium | 新颖性四相同规则只要求方案与效果，缺技术领域或技术问题仍通过 | 已修复（PR #1319） |
| 76 | F-PAT-210 | PAT-BA | Medium | 公知常识证据检查把“没有证据”“无任何教科书”当作已有证据 | 已修复（PR #1319） |
| 77 | F-PAT-211 | PAT-BB | Medium | 技术问题文本在 120 字符处静默截断，尾部的解决手段逃过原子检查 | 待批准 |
| 78 | F-PAT-212 | PAT-BC | Medium | rule_check 承诺 pack 读取项目清单，默认生产路径实际只加载六条内置 base 规则 | 待批准；需确认显式注入或收窄口径 |
| 79 | F-PAT-213 | PAT-BD | Medium | 领域过滤后没有可评估规则时，rule_check 仍返回无违规成功结果 | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 80 | F-PAT-214 | PAT-BE | Low | effectiveFrom 尚未生效的规则直接参与 block 且没有资产警告，UTC 日期还造成东八区边界漂移 | 待批准；需确认不参与强制判定或仅警告 |
| 81 | F-PAT-215 | PAT-BF | Medium | 未提条款检查漏掉组合款号、第22条第4款与 A22.3 等常见引用，答复可夹带未提出条款 | 待批准 |
| 82 | F-PAT-216 | PAT-BG | Medium | 驳回理由覆盖把“未涉及创造性”“未作回应”当作已经回应 | 待批准 |
| 83 | F-PAT-217 | PAT-BH | Medium | 通知书解析忽略元否定，把明确不涉及的形式或创造性缺陷当成真实驳回 | 已修复（PR #1318） |
| 84 | F-PAT-218 | PAT-BI | Medium | 通知书解析未隔离专利法实施细则，细则第22/26/33条被误归为专利法驳回理由 | 已修复（PR #1318） |
| 85 | F-PAT-219 | PAT-BJ | Medium | 引文正则漏掉带空格的 CN 号与 DE、GB、FR、TW 等常用专利文献号 | 已修复（PR #1318） |
| 86 | F-PAT-220 | PAT-BK | Low | 同一文献后续出现的同句权项不并入首次文献条目，关联权项丢失 | 待批准 |
| 87 | F-PAT-221 | PAT-BL | Medium | 笔记 ID 未转义拼接字段，含竖线的不同笔记确定性碰撞并被当作重复丢弃 | 已修复（PR #1315） |
| 88 | F-PAT-222 | PAT-BM | Medium | 同内容并发首次保存全部报告新增，预检与写入之间无独占幂等提交 | 待批准 |
| 89 | F-PAT-223 | PAT-BN | Low | 笔记上限按码位计数，成功结果 charCount 却按 UTF-16 单元报告 | 待批准 |
| 90 | F-PAT-224 | PAT-BO | High | 留档按未规范化字符串比较路径，./、父段和大小写别名可绕过覆盖链并登记案卷外文件 | 已修复（PR #1293） |
| 91 | F-PAT-225 | PAT-BP | Medium | 受管事件提交后派生日志重建失败时，重放返回成功却不再修复视图 | 待批准 |
| 92 | F-PAT-226 | PAT-BQ | Medium | 多根扫描只去重词法路径，嵌套根和符号链接别名重复计入同一案卷 | 待批准 |
| 93 | F-PAT-227 | PAT-BR | Medium | 确认读取只拒绝最终符号链接，普通文件并发替换为 FIFO 会无限阻塞 | 待批准 |
| 94 | F-PAT-228 | PAT-BS | High | IPv6 私网判断漏掉 URL 规范化后的 IPv4 映射/兼容地址，paper_download 可回访本机 | 已修复（PR #1295） |
| 95 | F-PAT-229 | PAT-BT | High | URL 守卫解析 DNS 后按主机名二次 fetch，存在 DNS 重绑定到私网窗口 | 已修复（PR #1295） |
| 96 | F-PAT-230 | PAT-BU | High | 浏览器兜底直接打开记录页，未经过 URL 私网守卫，子资源也可进入内网 | 已修复（PR #1295） |
| 97 | F-PAT-231 | PAT-BV | Medium | 文献元数据响应无上限完整读入内存，500 条 LRU 也没有总字节预算 | 待批准 |
| 98 | F-DOC-026 | B4 | Medium | 样式资产未知字段与 sections:null 被静默忽略，拼写错误可让反模式等规则整体消失 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 99 | F-DOC-027 | B5 | Low | 样式 YAML 语法错误抛第三方 YAMLParseError，绕过公开 DocumentStyleError | 待批准 |
| 100 | F-DOC-028 | B6 | Medium | XML 扫描器接受未加引号属性和非法字符引用，损坏 DOCX 不报 malformed 并可产生非法 Unicode | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 101 | F-DOC-029 | B7 | Low | ZIP 反向搜索接受注释内伪 EOCD 签名，合法带注释归档被误判为过大或损坏 | 待批准 |
| 102 | F-DOC-030 | B8 | Medium | document_deliver 用原始 Session header 解析相对路径，切换工作目录后会登记旧目录或同名错误文件 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 103 | F-DOC-031 | B9 | Low | broken_anchor 把注释/代码示例当真实链接，注释伪 id 可遮住真实断链且单引号 href 漏检 | 待批准 |
| 104 | F-DOC-032 | B10 | Low | 字数预算按 UTF-16 单元计数，emoji 等补充平面字符被报告为两字 | 待批准 |
| 105 | F-DOC-033 | B11 | Low | HTML 链接清洗允许斜杠加反斜线的协议相对地址，浏览器解析为外部站点 | 待批准 |
| 106 | F-DOC-034 | B12 | Low | front matter 把三横线前缀的非分隔行当结束，后续 YAML 内容静默变成正文 | 待批准 |
| 107 | F-DOC-035 | B13 | Medium | 模板 front matter 忽略未知字段，拼错 style/required 会关闭样式免责声明和必填校验 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 108 | F-PAT-232 | PAT-BW | Medium | Teams 视图把历史加载失败显示成“暂无团队记录”，且无页内重试入口 | 待批准 |
| 109 | F-DOC-036 | B14 | Medium | 规范身份冲突时仍按相对拼写合并，同名不同文件从交付物列表消失并折叠元数据 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 110 | F-DOC-037 | B15 | High | Web 打印把成品 HTML 写入同源弹窗，成品脚本获得应用源权限 | 已修复（PR #1295） |
| 111 | F-DOC-038 | B16 | Medium | 空 sandbox HTML 预览仍自动请求外网和本机地址 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 112 | F-DOC-039 | B17 | Medium | 核验新鲜度以首次观察为基线，重开后可能把漂移文件显示为通过，重新核验后又持续报陈旧 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 113 | F-DOC-040 | B18 | Low | 预览和探测只忽略晚到结果，远程读取与扫描从不取消 | 待批准 |
| 114 | F-DOC-041 | B19 | Low | 小节选择器把注释和脚本示例中的 section 当真实小节 | 待批准 |
| 115 | F-DOC-042 | B20 | Low | 英文小节引用硬编码中文全角括号 | 待批准 |
| 116 | F-PAT-233 | PAT-BX | Medium | 编辑后立即退出再进入会取消待写恢复稿并清空本地草稿 | 待批准 |
| 117 | F-PAT-234 | PAT-BY | Medium | 候选确认不展示路径/正文/来源，新建表单可在暂存后改成另一份内容 | 待批准 |
| 118 | F-PAT-235 | PAT-BZ | Low | 并发恢复稿写入的旧响应会覆盖最新保存状态 | 待批准 |
| 119 | F-PAT-236 | PAT-CA | Low–Medium | 站点存储被禁用或配额耗尽会让只读文稿面板初始化崩溃 | 待批准 |
| 120 | F-PAT-237 | PAT-CB | Low | 创建快照期间可编辑输入，旧成功响应会清掉新输入名称 | 待批准 |
| 121 | F-PAT-238 | PAT-CC | Low | 导出无幂等编号，写后超时重试变成路径冲突而无法判断结果 | 待批准 |
| 122 | F-PAT-239 | PAT-CD | Medium | 修订与审批重试换新 requestId，绕过 Host 幂等重放并放大未知结果 | 待批准 |
| 123 | F-PAT-240 | PAT-CE | Medium | 历史版本读取失败折叠成空列表，版本与比较入口静默消失 | 待批准 |
| 124 | F-PAT-241 | PAT-CF | Low | 说明书段落读取失败与段落未找到共用无错误、无重试的不可用态 | 待批准 |
| 125 | F-PAT-242 | PAT-CG | Low | 多节点父子环没有根，整组组件从 PDIR 树消失 | 待批准 |
| 126 | F-PAT-243 | PAT-CH | Low | Host 问题区域与客户端高亮都并入被遮挡锚点，定位框会跨到无关区域 | 待批准 |
| 127 | F-PAT-244 | PAT-CI | Low | 客户端、服务端与 API 模块契约仍宣称只读且不写案件 | 待批准 |
| 128 | F-PAT-245 | PAT-CJ | Medium | 托管提交发布后取消或摘要读取失败仍报命令失败，普通物化失败却完全静默 | 待批准 |
| 129 | F-PAT-246 | PAT-CK | Medium | 旧审批回执只比调用方摘要就标 valid，未验证回执存在、签发者或签名 | 已修复（PR #1305） |
| 130 | F-PAT-247 | PAT-CL | Low–Medium | 托管写错误丢失 patentCaseCode，等待同步、未接管或未知结果会被显示成制品损坏 | 待批准 |
| 131 | F-PAT-248 | PAT-CM | High | claims-spec figureFiles 可读会话目录外任意图片/符号链接并嵌入交付，且无大小上限 | 已修复（PR #1293） |
| 132 | F-PAT-249 | PAT-CN | Medium | HTML/PDF 顺序发布，第二步失败会留下新旧版本混配并违背失败保留旧件承诺 | 待批准 |
| 133 | F-PAT-250 | PAT-CO | Medium | 修改对照合规检查不辨独立/从属权项，误拦仅从属修改且可漏掉独权全文 | 待批准 |
| 134 | F-PAT-251 | PAT-CP | Low–Medium | verify_deliverable 先 stat 后按路径重读，替换竞态可绕过普通文件与大小限制 | 待批准 |
| 135 | F-PAT-252 | PAT-CQ | Low | 渲染输入校验前先创建输出目录，非法品牌或草案会留下空目录 | 待批准 |
| 136 | F-PAT-253 | PAT-CR | Medium | 判例与法规 FTS 固定倍数候选被单份长文档占满，去重后漏掉其他命中 | 待批准 |
| 137 | F-PAT-254 | PAT-CS | Medium | 严格合法效力查询让 SQL 可归一化的非法日期先占 limit，再被 JS 删除而漏掉有效法规 | 待批准 |
| 138 | F-PAT-255 | PAT-CT | Medium | 节点类型别名展开未接入适配器/服务列表查询，原型同名类型经工具入口仍抛 TypeError | 待批准 |
| 139 | F-PAT-256 | PAT-CU | Low | 相似/引用扩展 limit 按每种关系重复应用，总返回量成倍超限 | 待批准 |
| 140 | F-PAT-257 | PAT-CV | Low | Wiki 扫描无祖先路径保护，符号链接环会作废整次卡片索引 | 待批准 |
| 141 | F-PAT-258 | PAT-CW | Medium | 安装器先替换正式数据库再做组件验证，验证失败已丢失上一份可用库 | 待批准 |
| 142 | F-PAT-259 | PAT-CX | Low–Medium | corpusInfo 打开旧句柄后按路径 stat，替换窗口可错配内容与 mtime | 待批准 |
| 143 | F-PAT-260 | PAT-CY | Medium | 质量门打回在 output 上限检查前写盘，超限内容绕过持久化资源预算 | 已修复（PR #1315） |
| 144 | F-PAT-261 | PAT-CZ | Medium | 邮箱租约无 claim 身份且可重复领取，陈旧结算可清除或确认后继交付 | 已修复（PR #1315） |
| 145 | F-PAT-262 | PAT-DA | Medium | 默认绝对 stateDir 使退休成员 guard 读错索引，列表过滤与冷恢复拒绝同时失效 | 已修复（PR #1315） |
| 146 | F-PAT-263 | PAT-DB | Medium | DOCX 与交付记录分两次发布且无共用锁，并发成文可交叉覆盖并使两次调用都成功 | 已修复（PR #1315） |
| 147 | F-PAT-264 | PAT-DC | High | 案卷包、DOCX、PDF 与核对视图在读入后甚至无上限地整文件加载，声明的内存预算可被绕过 | 已修复（PR #1296） |
| 148 | F-PAT-265 | PAT-DD | Low–Medium | 目录案卷包 lstat 后按路径重读，替换符号链接可绕过拒绝并纳入包外文件 | 待批准 |
| 149 | F-PAT-266 | PAT-DE | Medium | SVG 图号的 tspan 与嵌入 CSS 隐藏未识别，不可见图号仍获可见证据并可通过成文门禁 | 已修复（PR #1305） |
| 150 | F-PAT-267 | PAT-DF | Medium | 最终案级附图复核忽略 consistent=false，无 issues 的不一致结果会被错误视为通过 | 已修复（PR #1305） |
| 151 | F-PAT-268 | PAT-DG | Medium | 物化续绑最终复核命中扫描缓存，原地改写文件仍可被绑定为旧快照延续 | 已修复（PR #1305） |
| 152 | F-PAT-269 | PAT-DH | Medium | 明确同步冲突在 isUbiquitous 未知时被提前降为 unknown，冲突保护丢失 | 待批准 |
| 153 | F-PAT-270 | PAT-DI | Medium | 物化边界检查后按路径重新发布/读取，父目录换符号链接可越出工作区 | 已修复（PR #1315） |
| 154 | F-PAT-271 | PAT-DJ | Medium | 案件对象/记录无大小、总量和条目预算，大同步文件会整份进入 Host 内存 | 已修复（PR #1316） |
| 155 | F-PAT-272 | PAT-DK | High | 案件/交换导出只检查 read 权限，却可向任意调用方路径复制完整案卷内容 | 已修复（PR #1293） |
| 156 | F-DOC-043 | B21 | Medium | XLSX 预览只限制压缩输入与单元格数，同步解压全部条目可超出 Worker 内存预算 | 已修复（PR #1316） |
| 157 | F-DOC-044 | B22 | Medium | Markdown 预览绕过本地重写直接加载远程图片，打开文件即触发外网与本机 GET | 已修复（PR #1316） |
| 158 | F-DOC-045 | B23 | Low | Rich Markdown 恢复 EOL 按文本首次出现匹配，删除重复行会改写未编辑行的终止符 | 待批准 |
| 159 | F-DOC-046 | B24 | Low | Rich controller 缓存首次大小阈值，synced 配置变化对既有 Session 不生效 | 待批准 |
| 160 | F-PAT-273 | PAT-DL | Medium | 验收文件不核对 case.figures 与 records 对应，错误图号/artifact 仍可过校验并误导版本链 | 已修复（PR #1305） |
| 161 | F-PAT-274 | PAT-DM | Medium | 空输出阶段已降级但质量账本仍计通过；修订账本降级也会构建自身无法验证的回执 | 已修复（PR #1314） |
| 162 | F-PAT-275 | PAT-DN | Low | 事实黑板恢复不校验确认规则集，损坏 entries 会静默隐藏全部原约束 | 待批准 |
| 163 | F-PAT-276 | PAT-DO | Low | 公开可写的 locked 字段可解除黑板锁定并继续改写证据与法条结论 | 待批准 |
| 164 | F-PAT-277 | PAT-DP | Medium | 使用公开否定词跨逗号且漏掉后置否定，明确公开销售/展出被误判未发生 | 已修复（PR #1305） |
| 165 | F-PAT-278 | PAT-DQ | Low | 三段论只核对存在引用，空结论、空前提和错配来源仍标成 validated | 待批准 |
| 166 | F-PAT-279 | PAT-DR | Low | 证据定位使用原始真值，纯空白来源/日期/哈希漏报不可定位关键问题 | 待批准 |
| 167 | F-PAT-280 | PAT-DS | Medium | 共用规则引擎不识别“未提供/未公开”，明确否定仍满足 Must 级规则门 | 已修复（PR #1305） |
| 168 | F-PAT-281 | PAT-DT | Medium | 多客体从权局部父项 0 被映射到上一客体组，跨主题引用无违规 | 已修复（PR #1305） |
| 169 | F-PAT-282 | PAT-DU | Low | 模糊词按子串检查，“约束件”和“左右两侧”被误报为不清楚 | 待批准 |
| 170 | F-PAT-283 | PAT-DV | Medium | 标准独立权项不被终稿覆盖检查识别，少算缺口并把 weak 报成 strong | 已修复（PR #1305） |
| 171 | F-PAT-284 | PAT-DW | Medium | 重复等同记录核验取首条，风险评分任选肯定项并抬高覆盖度 | 已修复（PR #1305） |
| 172 | F-PAT-285 | PAT-DX | Low | 实施例覆盖矩阵重复累计同号权项，两条 full 可不报重复违规 | 待批准 |
| 173 | F-PAT-286 | PAT-DY | Low | 空要素的新颖性覆盖返回 covered=true，把无从判定写成已全部公开 | 待批准 |
| 174 | F-PAT-287 | PAT-DZ | Low | 引用关系推导覆盖重复权项号，消费者可误判没有独立权利要求 | 待批准 |
| 175 | F-PAT-288 | PAT-EA | Medium | 禁止词扫描第 200 次后停止，否定豁免项可让后续红词完全消失 | 已修复（PR #1314） |
| 176 | F-PAT-289 | PAT-EB | Low | 空附图标记匹配任意边界，实施例被写入不存在的“图1”引用 | 待批准 |
| 177 | F-PAT-290 | PAT-EC | Low | 空附图说明生成“图1为”并标非占位，完整度检查误认为已提供 | 待批准 |
| 178 | F-PAT-291 | PAT-ED | Medium | 摘要按名称含物理量词排除，“温度传感器1/压力传感器2”漏报无括号 | 已修复（PR #1314） |
| 179 | F-PAT-292 | PAT-EE | Low | 规则告警不编码证据换行，可拆出伪造标题与人工放行行 | 待批准 |
| 180 | F-PAT-293 | PAT-EF | Low | 同义词表小写归一后直接覆盖，US/us 两组仅保留后组且无告警 | 待批准 |
| 181 | F-PAT-294 | PAT-EG | Low | 效果定量检查把图号/法条号当数据，并误报中文数量表达 | 待批准 |
| 182 | F-PAT-295 | PAT-EH | Low | 化学表征按子串查 IR/MS，FIRST/CLAIMS 会压掉整条缺失警告 | 待批准 |
| 183 | F-PAT-296 | PAT-EI | Low | 结构门禁把已传纯空白制品当无违规，缺失即违规规则未运行 | 待批准 |
| 184 | F-PAT-297 | PAT-EJ | Low | 表达质量把不同词条数写成“处”，重复八次绝对化仍只报一处并只扣一次 | 待批准 |
| 185 | F-PAT-298 | PAT-EK | Low | 技术特征重要性只认权1为独立，第二个独立权利要求被降为 medium | 待批准 |
| 186 | F-PAT-299 | PAT-EL | Medium | 评估身份排除会改变判定的结构化输入，不同校验得到相同 evaluated | 已修复（PR #1305） |
| 187 | F-PAT-300 | PAT-EM | Low | 内容充分性把一万个内部空格计为有效长度，两字母文本跨过通过线 | 待批准 |
| 188 | F-PAT-301 | PAT-EN | Medium | 审批理由只展示两个 review_keys，第三项静默省略且无遗漏提示 | 已修复（PR #1314） |
| 189 | F-PAT-302 | PAT-EO | Low | toJsonValue 误把含 undefined 的共享对象 DAG 判成不可序列化 | 待批准 |
| 190 | F-PAT-303 | PAT-EP | Low | 知识摘要按 UTF-16 切开代理对，产生损坏字符并误报字数 | 待批准 |
| 191 | F-PAT-304 | PAT-EQ | Low | 专利家族去重漏删同号重复行，输出两条却警告称合并为一篇 | 待批准 |
| 192 | F-PAT-305 | PAT-ER | Medium | 检索、元数据与法律状态在 CNIPR 回退中收到取消仍返回成功 | 已修复（PR #1316） |
| 193 | F-PAT-306 | PAT-ES | Medium | 上游直接抛错时跳过承诺的重试，并丢失第二通道诊断和稳定错误码 | 已修复（PR #1316） |
| 194 | F-PAT-307 | PAT-ET | Medium | 浏览器 runner 的 ok 不核文件或一一对应，虚构路径成功且失败数可为负 | 已修复（PR #1316） |
| 195 | F-PAT-308 | PAT-EU | Medium | PDF 回退 1 秒下限把 timeoutMs=1 放大为实际 1005ms，预算承诺失效 | 已修复（PR #1316） |
| 196 | F-PAT-309 | PAT-EV | Medium | PatSnap 链接解析与下载各获整份 timeout，单腿实际耗时超声明预算 | 已修复（PR #1316） |
| 197 | F-PAT-310 | PAT-EW | Low | MANIFEST 追写失败被静默吞掉，成功结果无告警且续传证据丢失 | 待批准 |
| 198 | F-PAT-311 | PAT-EX | Low | record=true 在续传命中时被忽略，不补截图也不提示未生成证据 | 待批准 |
| 199 | F-PAT-312 | PAT-EY | Low | PDF retrievedAt 取批处理后时刻而非落盘时间，首次与续传对同一文件不一致 | 待批准 |
| 200 | F-PAT-313 | PAT-EZ | Low | 截图覆盖按最终 method 猜测，已有截图的 HTTP 回退篇同时被警告没有截图 | 待批准 |
| 201 | F-PAT-314 | PAT-FA | Medium | 知识笔记幂等键字段分隔有歧义，不同内容同 ID 后被当重复静默丢失 | 已修复（PR #1315） |
| 202 | F-PAT-315 | PAT-FB | Low | 软件缩写把任意中文括注/采用模型当全称，普通大写标题又被误报 | 待批准 |
| 203 | F-PAT-316 | PAT-FC | Low | 附图证据多于声明数量被 max 静默吸收，范围不一致无提示 | 待批准 |
| 204 | F-PAT-317 | PAT-FD | Medium | 计划信号去重只留首条，否定记录会吞掉后续明确主张并跳过分析 | 已修复（PR #1314） |
| 205 | F-PAT-318 | PAT-FE | Medium | 图节点总超时未约束重试退避，80ms 预算实际睡 500ms 并误报原错误 | 已修复（PR #1316） |
| 206 | F-PAT-319 | PAT-FF | Medium | 检查点未知节点被降级耗尽后，未执行真实入口却返回 completed=true | 已修复（PR #1315） |
| 207 | F-PAT-320 | PAT-FG | Medium | loadLatest 先比 stepIndex，较旧但更长的运行压过新运行成为最新 | 已修复（PR #1315） |
| 208 | F-PAT-321 | PAT-FH | Low | 一个无关检查点 JSON 损坏会让健康 graphId 的 list/loadLatest 整体失败 | 待批准 |
| 209 | F-PAT-322 | PAT-FI | Low | 节点降级后重跑成功仍保留旧 critical 标记，完成结果持续报告降级 | 待批准 |
| 210 | F-PAT-323 | PAT-FJ | Medium | 回退信号因前句句界拒绝后句肯定命中，明确“需要回退”被漏掉 | 已修复（PR #1305） |
| 211 | F-PAT-324 | PAT-FK | Low | 回退信号 gapId 截断80后仍用于路由，长ID前缀相同会串路或合并 | 待批准 |
| 212 | F-PAT-325 | PAT-FL | Low | 回退信号超过32条静默截断，无标志且专用路由可同时消失 | 待批准 |
| 213 | F-PAT-326 | PAT-FM | Low | flexible-plan 修订截到64后静默淘汰并从数组重算round，产生重复轮次 | 待批准 |
| 214 | F-PAT-327 | PAT-FN | Low | 持久化运行记录接受 completed=true 与 interrupted 并存，暂停可被读成完成 | 待批准 |
| 215 | F-PAT-328 | PAT-FO | Medium | 工作流回退正则不检查嵌套量词，病态模式可同步卡住执行器 | 已修复（PR #1316） |
| 216 | F-PAT-329 | PAT-FP | Medium | 一事不再理按数组长度比较重复理由/证据，本应阻断被降为提示并放行 | 已修复（PR #1314） |
| 217 | F-PAT-330 | PAT-FQ | Low | 空白理由被视为有效援引，空在先决定被判定为理由不同 | 待批准 |
| 218 | F-PAT-331 | PAT-FR | Medium | spec-check 丢弃正式提交阻断未评估项，filing 缺口汇总可把缺图面证据记成通过 | 已修复（PR #1305） |
| 219 | F-PAT-332 | PAT-FS | Low | 答复账本 stable findingId 省略区分字段，同权项多缺陷共享 ID 无法独立销账 | 待批准 |
| 220 | F-PAT-333 | PAT-FT | Low | legal-gaps 输入声明漏掉 revision_coverage、eligibility_verdict 与 problem_check_no_subject | 待批准 |
| 221 | F-PAT-334 | PAT-FU | Medium | 修改依据规范化删除小数点与数值符号，7.5→75 等数值修改直接零违规通过 | 已修复（PR #1305） |
| 222 | F-PAT-335 | PAT-FV | Medium | amendment-basis 把纯权项文本或旧 claims_draft 当成无修改，跳过答复正文里的修改后权利要求 | 已修复（PR #1305） |
| 223 | F-PAT-336 | PAT-FW | Low | A24 标注原型键绕过校验，prior-art-filter 对 toString 等输入抛 TypeError | 待批准 |
| 224 | F-PAT-337 | PAT-FX | Low | problem-check 静默丢弃特征数组非法元素，跳过问题复述阻断并误报通过 | 已修复（PR #1305） |
| 225 | F-PAT-338 | PAT-FY | Low | claim-breadth 把空白字符串计为并列下位，空证据记录可被判为通过 | 待批准 |
| 226 | F-PAT-339 | PAT-FZ | Medium | 混合引用时只校验专利号并忽略 D 标号，虚构 D9 可随真实专利号通过接地检查 | 已修复（PR #1305） |
| 227 | F-PAT-340 | PAT-GA | Low | chart_targets 重复 id 不报错，正文与目标映射静默覆盖为最后一个条目 | 待批准 |
| 228 | F-PAT-341 | PAT-GB | Low | merge 用 String() 强转提取数组，null/对象被当作真实特征计入 PFIE | 待批准 |
| 229 | F-PAT-342 | PAT-GC | Low | novelty 接受空/无关/冲突重复 assessments，并仍标记 evidence_coverage=full | 已修复（PR #1305） |
| 230 | F-PAT-343 | PAT-GD | Low | adversary-review 弱论证仍 passed=true，legal-gaps 显示通过而非弱证据警告 | 待批准 |
| 231 | F-PAT-344 | PAT-GE | Medium | tighten 静默截断超长正文，未送入模型的尾部被删除仍写入 draft_tightened | 已修复（PR #1314） |
| 232 | F-PAT-345 | PAT-GF | Medium | 图领域 llmNode 只检 JSON 可解析不验 Schema，空对象/类型错误仍记节点成功 | 已修复（PR #1305） |
| 233 | F-PAT-346 | PAT-GG | Low | chart 证据总预算因每目标保底 1 码点而被目标数量绕过 | 待批准 |
| 234 | F-PAT-347 | PAT-GH | Medium | 图面分析 Schema 放行纯空白 refNumber，空白占位被当作已评估图面证据 | 已修复（PR #1305） |
| 235 | F-PAT-348 | PAT-GI | Low | SVG 路径平移忽略非法逗号与符号，畸形 path 被静默清洗成合法输出 | 待批准 |
| 236 | F-PAT-349 | PAT-GJ | Low | 渲染检查元素属性读取只支持双引号，合法单引号 SVG 被当作几何/样式缺失 | 已修复（PR #1340） |
| 237 | F-PAT-350 | PAT-GK | Low | 渲染检查 parseFloat 放行非法长度后缀，物理单位也未按视口换算 | 已修复（PR #1340） |
| 238 | F-PAT-351 | PAT-GL | Low | transform 只扫描函数片段，尾随垃圾和未闭合函数被忽略或部分执行 | 已修复（PR #1340） |
| 239 | F-PAT-352 | PAT-GM | Low | 行内 style 取首个声明，CSS 后写 display:none/stroke:none 不生效仍被量测 | 已修复（PR #1340） |
| 240 | F-PAT-353 | PAT-GN | Low | stroke-dasharray 把前后/连续逗号解析成 0，非法虚线写法被静默接受 | 已修复（PR #1340） |
| 241 | F-PAT-354 | PAT-GO | Low | stroke/display 与 none 大小写敏感比较，合法 NONE 声明仍被量测 | 已修复（PR #1340） |
| 242 | F-PAT-355 | PAT-GP | Low | 案卷日志/附图引用工具以 startsWith('..') 判越界，误拒 `..draft` 等合法路径 | 待批准 |
| 243 | F-PAT-356 | PAT-GQ | Low | 质量账本、filing gates 与持久化 revision log 轮次校验不足，负/小数/不安全轮次仍被接受 | 待批准 |
| 244 | F-PAT-357 | PAT-GR | Low | 实用新型图面分析按数组下标回退，明确图2的分析被套到图1并改写定位 | 待批准 |
| 245 | F-PAT-358 | PAT-GS | Medium | 数值覆盖与化学缺单位检查都不识别负号，负温区被漏检或被改读成正区间 | 已修复（PR #1332） |
| 246 | F-PAT-359 | PAT-GT | Medium | 组合物只要出现“余量/补足”就跳过总和检查，下限超过 100% 仍判无违规 | 已修复（PR #1333） |
| 247 | F-PAT-360 | PAT-GU | Low | 组合物百分数规则把效果提升等非组分百分数一并求和，正常配方被误报 | 已修复（PR #1333） |
| 248 | F-PAT-361 | PAT-GV | Low | 任意“保藏”被当作公开保藏证明，低温保存或实验室保藏压掉缺保藏警告 | 已修复（PR #1333） |
| 249 | F-PAT-362 | PAT-GW | Low | 软件披露用全文任意“数量/权重”等通用词压掉训练数据与模型结构警告 | 已修复（PR #1335） |
| 250 | F-PAT-363 | PAT-GX | High | 混合单位区间忽略前置单位并比较裸数，5mm 至 2cm 被改写后翻转新颖性结论 | 已修复（PR #1313） |
| 251 | F-PAT-364 | PAT-GY | High | 新颖性单位归一整体转小写，mM 碰撞为 mm、mPa 碰撞为 MPa 并制造重叠 | 已修复（PR #1313） |
| 252 | F-PAT-365 | PAT-GZ | Medium | 单位按前缀或到符号为止截断，mol/L、mg/kg、mPa·s、°F 被误读 | 已修复（PR #1332） |
| 253 | F-PAT-366 | PAT-HA | Low | 实施例编号遇中文过百即放弃整篇，阿拉伯过百又生成 2–99 假缺号 | 已修复（PR #1333） |
| 254 | F-PAT-367 | PAT-HB | Low | 中药基源把设备重量和辅料用量当药材用量，正常文本被误报 | 已修复（PR #1333） |
| 255 | F-PAT-368 | PAT-HC | Medium | 权项引用正则漏掉“任意一项/任何一项”，禁止性错误绕过正式提交阻断 | 已修复（PR #1336） |
| 256 | F-PAT-369 | PAT-HD | Low | 发明内容把“现有技术方案”当成已给出方案，缺方案仍可整体通过 | 已修复（PR #1335） |
| 257 | F-PAT-370 | PAT-HE | Medium | 共享词表漏掉“摄氏度”，规格范围静默消失、新颖性降为无法判定 | 已修复（PR #1332） |
| 258 | F-PAT-371 | PAT-HF | Low | 序列表规则把设备“序列号”当核苷酸/氨基酸序列，普通电子产品说明书被误报 | 已修复（PR #1335） |
| 259 | F-PAT-372 | PAT-HG | Low | 有益效果规则按裸“对比/现有技术”判定，对比度和否定句消掉警告 | 已修复（PR #1335） |
| 260 | F-PAT-373 | PAT-HH | Low | 背景引证把裸“会议”当非专利文献，会议系统/终端被误报缺出处 | 已修复（PR #1335） |
| 261 | F-PAT-374 | PAT-HI | Medium | 摘要裸标号只在后接标点/空白时识别，壳体1与支架及连接句逃过括号阻断 | 已修复（PR #1336） |
| 262 | F-PAT-375 | PAT-HJ | Low | 效果定量规则不识别否定范围，没有显著提高/并不成立也触发补数据警告 | 已修复（PR #1335） |
| 263 | F-PAT-376 | PAT-HK | Medium | 图号空格规则漏掉全角数字，图 １ 与图 1 的正式阻断结果相反 | 已修复（PR #1329） |
| 264 | F-PAT-377 | PAT-HL | Medium | 共享标号正则在 NFKC 前只认 ASCII，全角括号/裸标号与核心名称标号抽取被漏掉 | 已修复（PR #1329） |
| 265 | F-PAT-378 | PAT-HM | Low | 图面用语尺寸规则漏掉基本单位米，长度10m 等尺寸标注完全不告警 | 已修复（PR #1336） |
| 266 | F-PAT-379 | PAT-HN | Medium | 版本复核漏比图型/视图/标注/约束/图号与几何归属，语义已变仍判 unchanged | 已修复（PR #1305） |
| 267 | F-PAT-380 | PAT-HO | Medium | 特征覆盖矩阵只取同端点首条关系，实际存在的关系类型或方向被误判为矛盾 | 已修复（PR #1339） |
| 268 | F-PAT-381 | PAT-HP | Medium | 必须图示的特征仅有文字支持仍 complete=true，摘要报告待核实/矛盾均为 0 | 已修复（PR #1339） |
| 269 | F-PAT-382 | PAT-HQ | Medium | 流程图环检测单次 DFS 且按节点集合去重，共享节点的未标注第二环漏报 | 待批准 |
| 270 | F-PAT-383 | PAT-HR | Low | 落版图号扫描不解码 XML 数字字符引用，图&#49; 与 &#22270;1 无法识别为图1 | 待批准 |
| 271 | F-PAT-384 | PAT-HS | Medium | 图号 metadata 扫描不剥离 XML 注释，注释示例成为幽灵图号并误拒组装 | 已修复（PR #1330） |
| 272 | F-PAT-385 | PAT-HT | Low | 客户来图原始区域不校验坐标/宽高，负尺寸、零面积和 NaN 仍被判 shown | 待批准 |
| 273 | F-PAT-386 | PAT-HU | Medium | 关系目标标注忽略目标关系，静默附上首部件无关证据且不记借用 | 已修复（PR #1338） |
| 274 | F-PAT-387 | PAT-HV | Low | 证据供给只登记部件/关系来源，保留的视图证据来源缺失且跳过冲突检测 | 待批准 |
| 275 | F-PAT-388 | PAT-HW | Medium | 说明书关系抽取忽略否定范围，未连接/不支撑/未相邻被建成正向 PDIR 关系 | 已修复（PR #1338） |
| 276 | F-PAT-389 | PAT-HX | Medium | 关系抽取不识别由/被/受被动句，驱动、支撑、控制方向被建反 | 已修复（PR #1338） |
| 277 | F-PAT-390 | PAT-HY | Medium | 部件名抽取把宾语前动词并入名称，驱动转轴/支撑底座制造假冲突并阻断 | 已修复（PR #1338） |
| 278 | F-PAT-391 | PAT-HZ | Low | 标注桥接按全局 id 取首个锚点，合法同 id 多视图/部件锚点被误拒 | 待批准 |
| 279 | F-PAT-392 | PAT-IA | Medium | 标注坐标到毫米忽略 viewBox 原点与 meet 留白，落点整体偏移/拉伸 | 待批准 |
| 280 | F-PAT-393 | PAT-IB | Medium | remove-numeral 只验 groupId 存在，caption/view-name 等非标号组也可被删除 | 待批准 |
| 281 | F-PAT-394 | PAT-IC | Medium | 标注再渲染信任调用方 base 几何，未绑定 geometryContent 即可篡改非标注轮廓 | 待批准 |
| 282 | F-PAT-395 | PAT-ID | Low | 无效宣告结论只清顶层 claimNo，引用数组的 0/负数/小数原样进入报告 | 待批准 |
| 283 | F-PAT-396 | PAT-IE | Low | 无效宣告 novelty 中 null/数字/字符串变成空 targetId 假对比文件，篇数虚增 | 待批准 |
| 284 | F-PAT-397 | PAT-IF | Low | claim_lint 的 max_claims 接受负数/零/小数，仍通过并输出不存在的上限警告 | 待批准 |
| 285 | F-PAT-398 | PAT-IG | Low | SVG 根尺寸解析漏合法数字语法且放过 Infinity，预览 dpi 变 0、落版几何含非有限值 | 待批准 |
| 286 | F-PAT-399 | PAT-IH | Medium | preview_patent_figure 接受 0×0 与超限实际 IHDR，绕过像素上限仍成功落盘 | 待批准 |
| 287 | F-PAT-400 | PAT-II | Low | patent_case_search 不归一 court，空白绕过组合校验，前后空格使有效法院检索零命中 | 待批准 |
| 288 | F-PAT-401 | PAT-IJ | Low | law_search.level 不归一空白，有效等级前后空格零命中且空白值写入检索策略 | 待批准 |
| 289 | F-PAT-402 | PAT-IK | Low | case-anchors 解析把缺失或错误类型的 source/stats 直接断言为必需对象 | 待批准 |
| 290 | F-PAT-403 | PAT-IL | Low | 语料元数据 parseInt 接受尾随垃圾与小数，并原样展示非法索引时间 | 待批准 |
| 291 | F-PAT-404 | PAT-IM | Low | claim_lint 漏认“到/～/~”范围符，已解析的多项从属范围引用被误报为并列 | 待批准 |
| 292 | F-PAT-405 | PAT-IN | Medium | 独立权项检测误判 2.1/任意一项，并把超安全编号舍入成另一权项进入答复计划 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 293 | F-PAT-406 | PAT-IO | Low | claim_lint 只按全角逗号切特征部分，ASCII 逗号前序的“用于”被误报 | 待批准 |
| 294 | F-PAT-407 | PAT-IP | Low | 共享引用解析漏“依据”引导语，同一从属权项在 claim-lint 与 claim-chart 身份相反 | 待批准 |
| 295 | F-PAT-408 | PAT-IQ | Low | 引用基础术语边界跳过上盖/内圈等起始字，又把谓语并入名词制造假缺口 | 待批准 |
| 296 | F-PAT-409 | PAT-IR | Medium | response_diff 在两侧都无法解析时仍宣称权项文本一致、本次未修改 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 297 | F-PAT-410 | PAT-IS | Low | pin-cite 接受倒序段号范围，正序范围也只验两端不查中段缺失 | 待批准 |
| 298 | F-PAT-411 | PAT-IT | Low | loadClaimChart 只验两个顶层数组，坏行或 targets=null 被接收并在下游抛 TypeError | 待批准 |
| 299 | F-PAT-412 | PAT-IU | Medium | 英文日期分支把非法月份按首三字母猜值，并把 0001–0099 年错映成 19xx 高可靠现有技术 | 已修复（PR #1317） |
| 300 | F-PAT-413 | PAT-IV | Low | evaluate_evidence 把负数/小数证据计数当作已计数并匹配 EVI-030 | 待批准 |
| 301 | F-PAT-414 | PAT-IW | Medium | evaluate_evidence 的 caseType 不归一/校验，空格或拼错会把侵权举证标准降级且仍匹配 EVI-020 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 302 | F-PAT-415 | PAT-IX | Low | evaluate_evidence 把空串/纯空白 claimRefs 当作已绑定，相关性升到 high 并消除告警 | 待批准 |
| 303 | F-PAT-416 | PAT-IY | Low | assessProofStandard 的原型同名标准绕过 unknown-standard，报告成已评估未达标 | 待批准 |
| 304 | F-PAT-417 | PAT-IZ | Medium | 等同三要素只拒绝三项全否，部分要件不同却认定等同仍被评分计为已核验覆盖 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 305 | F-PAT-418 | PAT-JA | Low | evaluatePublicIntent 漏认 IPv6、末尾带点 localhost 与多类非公网 IPv4，受限来源降为 unknown | 待批准 |
| 306 | F-PAT-419 | PAT-JB | Low | 工作流证据账本接受重复 citationId，多份不同来源都登记为 D1，查找键不唯一 | 待批准 |
| 307 | F-PAT-420 | PAT-JC | Low | ClaimBinding 接受空串/纯空白 claimId/spanId，空白占位可消除无证据结论 | 待批准 |
| 308 | F-PAT-421 | PAT-JD | Low | legal_knowledge_search 不归一 court/caseType，前后空格或纯空白使真实判例零命中 | 待批准 |
| 309 | F-PAT-422 | PAT-JE | Medium | citation-check 专利号双向包含，短前缀 CN1/CN12345 被真实公开号误判为接地 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 310 | F-PAT-423 | PAT-JF | Low | normalizeClaimSubject 原型同名值穿过客体校验，__proto__ 在策略 JSON 中变成空对象 | 待批准 |
| 311 | F-PAT-424 | PAT-JG | Low | evaluate_legal_evidence 把未填写的佐证/资质等输入当已确认失败，缺少 notAssessed | 待批准 |
| 312 | F-PAT-425 | PAT-JH | Low | 视听资料仅凭自报 contentHash 就加真实性分，未核验或 hashVerified=false 也无提示 | 待批准 |
| 313 | F-PAT-426 | PAT-JI | Low | 法律证据 GENERAL_CHECKS 原型同名检查绕过加载警告，评估时抛 TypeError | 待批准 |
| 314 | F-PAT-427 | PAT-JJ | Low | 专利证据 PUBLIC_USE_CONDITIONS 原型同名条件让未知规则 satisfied:true 或崩溃 | 待批准 |
| 315 | F-PAT-428 | PAT-JK | Low | 模板可选 number 变量把纯空白当合法数值，校验无警告并替换成空白 | 待批准 |
| 316 | F-PAT-429 | PAT-JL | Low | normalizeRelationKind 原型同名输入返回函数/对象而非 unknown | 待批准 |
| 317 | F-PAT-430 | PAT-JM | Low | figureContentKindForType 原型同名 typeId 返回函数/对象而非 unknown | 待批准 |
| 318 | F-PAT-431 | PAT-JN | Low | 专利规则检查器 synonymMap/claimDimensionPatterns 原型同名项抛 TypeError 或返回非数组 | 待批准 |
| 319 | F-PAT-432 | PAT-JO | Low | bodyOpensWithLevel1Heading 只认精确 #，Setext/缩进 ATX 正文标题被重复注入 H1 | 待批准 |
| 320 | F-PAT-433 | PAT-JP | Low | Markdown 渲染器原样拼接 metadata title，换行/Markdown 控制符可注入额外章节 | 待批准 |
| 321 | F-PAT-434 | PAT-JQ | Low | document-deliver 与 patent-document 的 visibleText/标签扫描遇引号内 > 提前截断，属性文本成为伪正文并误判合规 | 待批准 |
| 322 | F-PAT-435 | PAT-JR | Medium | Markdown 围栏只按次序配对，错配可使块外占位符降为 warn、示例内误 block | 待批准 |
| 323 | F-PAT-436 | PAT-JS | Low | 行内代码正则禁内容含反引号，双反引号合法示例里的占位符被误阻断 | 待批准 |
| 324 | F-PAT-437 | PAT-JT | Low | Markdown 标题扫描不认前导空格/闭合井号，真实现有标题锚点被报未声明 | 待批准 |
| 325 | F-PAT-438 | PAT-JU | Low | Markdown 片段链接只认裸 `](#)`，尖括号目标中的坏链完全漏报 | 待批准 |
| 326 | F-PAT-439 | PAT-JV | Low | headingSpans 不认 Setext 标题，指向合法标题的片段链接被报坏链 | 待批准 |
| 327 | F-PAT-440 | PAT-JW | Low | 标题 slug 不解码 HTML 实体，`&amp;` 被拼入 slug 并误报真实锚点 | 待批准 |
| 328 | F-PAT-441 | PAT-JX | Medium | DOCX 多个 word/document.xml 静默取首份，不同阅读器可能看到不同正文 | 待批准 |
| 329 | F-PAT-442 | PAT-JY | Low | DOCX 投影按文件名前缀收集 header/footer，孤立未引用部件进入正文投影 | 待批准 |
| 330 | F-PAT-443 | PAT-JZ | Low | DOCX outlineLevel 用 Number() 宽松解析，空值/空白与十六进制文本制造标题 | 待批准 |
| 331 | F-PAT-444 | PAT-KA | Low | DOCX Markdown 解析四空格缩进的 # 示例为真实 Word 标题 | 待批准 |
| 332 | F-PAT-445 | PAT-KB | Low | DOCX 表格只按单字符判断管道转义，双反斜杠后的竖线吞并后续列 | 待批准 |
| 333 | F-PAT-446 | PAT-KC | Low | DOCX readZip 不核对实际解压大小与声明，大小不符的包无问题返回 | 待批准 |
| 334 | F-PAT-447 | PAT-KD | Low | Poppler PNG 分帧器不验证 IHDR/尺寸/IEND/CRC，畸形或校验损坏流仍被成功返回 | 待批准 |
| 335 | F-PAT-448 | PAT-KE | Low | readPng/readPdf 只查魔数，仅签名或头尾标记的截断产物被判完整 | 待批准 |
| 336 | F-PAT-449 | PAT-KF | Medium | OutputStore.save 跟随 owner 目录链接，产物写出并由清理逻辑操作根目录外 | 待批准 |
| 337 | F-PAT-450 | PAT-KG | Medium | 工作根内案卷目录链接让默认产出目录越出 workRoot，生成工具写到链接目标 | 待批准 |
| 338 | F-PAT-451 | PAT-KH | Medium | resolveRealPath 把悬空链接当不存在，resolveConfinedPath 接受并写出工作区 | 待批准 |
| 339 | F-PAT-452 | PAT-KI | Low | JsonFileStore.listIds 把目录名 `.json` 当记录 id，检查点列表以 EISDIR 失败 | 待批准 |
| 340 | F-PAT-453 | PAT-KJ | Medium | JsonFileStore.load 跟随最终符号链接，存储目录内链接可读取根外 JSON | 待批准 |
| 341 | F-PAT-454 | PAT-KK | Low | stripCodeFence 只取第一段小写围栏，多示例输出解析旧示例或大写围栏失败 | 待批准 |
| 342 | F-PAT-455 | PAT-KL | Medium | IPC 子串命中阀门/结构等短词，真实报告把案件分到错误技术部 | 待批准 |
| 343 | F-PAT-456 | PAT-KM | Low | formatStandardsAsContext 重复拼接 section，实际卡片显示 AA61/GG02 | 待批准 |
| 344 | F-PAT-457 | PAT-KN | Low | IPC 标准覆盖 YAML 的 standards 非数组时抛原生 TypeError，错误不可定位 | 待批准 |
| 345 | F-PAT-458 | PAT-KO | Medium | 并发同图运行共享 g-0 恢复点，二者同 id 且后写覆盖先写状态 | 待批准 |
| 346 | F-PAT-459 | PAT-KP | Low | 返回记录 change 只验 figureId 唯一，重复图号与面板后缀仍通过契约 | 待批准 |
| 347 | F-PAT-460 | PAT-KQ | Low | 回执验证接受 unassessed 修订账本携带正轮次与未清账计数 | 待批准 |
| 348 | F-PAT-461 | PAT-KR | Low | searchStandards 负 limit 交给 slice，-1 返回除末条外全部卡片 | 待批准 |
| 349 | F-PAT-462 | PAT-KS | Medium | 附图与草案在 fstat 后无界 readFile，文件增长会先整份进内存再报超限 | 待批准 |
| 350 | F-PAT-463 | PAT-KT | Medium | 附图导入非致命 UTF-8 解码按文本算摘要，非法字节可与声明 SHA 脱钩 | 待批准 |
| 351 | F-PAT-464 | PAT-KU | Medium | 联合成文校验把任意草案更新当完成复核，忽略 requiredDraftReviews 角色 | 已修复（PR #1305） |
| 352 | F-PAT-465 | PAT-KV | Low | 导入复用审批回执记录只核元数据，缺 blob 仍进入交接 | 待批准 |
| 353 | F-PAT-466 | PAT-KW | Medium | 交付复核用 `<image` 原文正则，注释和未用 defs 也触发照片阻断 | 已修复（PR #1330） |
| 354 | F-PAT-467 | PAT-KX | Medium | domain_check 宣传语项缺摘要/标题/权项依赖，规则未跑仍报 pass | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 355 | F-PAT-468 | PAT-KY | Low | compactPatentNumber 未先去分隔符，带连字符 CN 申请号残留 `.0` 被拒 | 待批准 |
| 356 | F-PAT-469 | PAT-KZ | Medium | matter-log 否定只认紧邻词，“尚未全部完成”等未完成陈述投影为 done | 待批准 |
| 357 | F-PAT-470 | PAT-LA | Low | 附图电气标号用子串 includes，R1 被 R10 或图号中的 1 误认为已出现 | 待批准 |
| 358 | F-PAT-471 | PAT-LB | Low | resolveNodeTypes 原型键 constructor/toString/__proto__ 让 kg 查询抛 TypeError | 待批准 |
| 359 | F-PAT-472 | PAT-LC | Low | patent_analysis_report 忽略取消但正常结束的模型流仍返回成功补分报告 | 待批准 |
| 360 | F-PAT-473 | PAT-LD | Low | generate_structure_figure 缓存命中不检查取消，signal 已中止仍返回旧产物 | 待批准 |
| 361 | F-PAT-474 | PAT-LE | High | 从属权利要求不并入引用链特征，缺独立权项特征仍可按附加特征得出 literal 与 high | 已修复（PR #1313） |
| 362 | F-PAT-475 | PAT-LF | Low | TRIZ 方向 1–3 条限制未在应用阶段执行，8 条方向全部生成候选且零方向仍报 ok | 待批准 |
| 363 | F-PAT-476 | PAT-LG | Medium | claim-inputs 不认概括引用从属项，标准权项被并入前项并从 A26.4 覆盖条目中漏掉 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 364 | F-PAT-477 | PAT-LH | Low | receiptFromToolExecution 将内置 apply_patch 记为 write:false，证据收据读写分类失真 | 待批准 |
| 365 | F-PAT-478 | PAT-LI | Medium | 实施例覆盖矩阵按裸子串匹配数值，10mm 被说明书中的 110mm 误判为已覆盖 | 待批准 |
| 366 | F-PAT-479 | PAT-LJ | Medium | 构造层级同一子部件多个父节点按输入顺序静默覆盖，核验结论可因换序翻转 | 待批准 |
| 367 | F-PAT-480 | PAT-LK | Medium | 图号校验接受图0，validate_specification 也不报告倒序附图说明 | 待批准 |
| 368 | F-PAT-481 | PAT-LL | Low | patent_eval 把空串/空白必引法条算作已覆盖，报告引用合规 100% 通过 | 待批准 |
| 369 | F-PAT-482 | PAT-LM | Low | 清晰度评分把“大约”同时计为“约”和“大约”，同一处模糊限定重复扣分 | 已修复（PR #1337） |
| 370 | F-PAT-483 | PAT-LN | Low | 检索式评分把 AND/OR/NOT 与括号算作关键词，两词加操作符即可满分通过 | 待批准 |
| 371 | F-PAT-484 | PAT-LO | Medium | visibleChars 把 ASCII 比较表达式当 HTML 标签剔除，半角不等号使篇幅少算并抬高评分 | 已修复（PR #1330） |
| 372 | F-PAT-485 | PAT-LP | Low | 反套话检查清单把专利权／权重等含“权”词当引用标记，孤立特征论述误判通过 | 已修复（PR #1337） |
| 373 | F-PAT-486 | PAT-LQ | Low | 评审报告把已评估的 advisory 提示计入未评估并放进未评估分组 | 待批准 |
| 374 | F-PAT-487 | PAT-LR | Medium | 对抗审查静默丢弃 formal/other 等未映射驳回理由，不记 unverified 也不报漏答 | 待批准 |
| 375 | F-PAT-488 | PAT-LS | Low | assessEvidenceIndependent 把空答复计划等同无法评估，跳过全部遗漏理由检查 | 待批准 |
| 376 | F-PAT-489 | PAT-LT | Medium | 换位复核关键词表漏 formal，完整中文形式缺陷答复仍被判遗漏并降为 insufficient | 已修复（PR #1341） |
| 377 | F-PAT-490 | PAT-LU | Medium | 换位复核把年份等四位数字当对比文件引用，只写申请年份也跳过证据缺口 | 已修复（PR #1341） |
| 378 | F-PAT-491 | PAT-LV | Low | 换位复核关键词表原型键 constructor/toString/__proto__ 令检测函数抛 TypeError | 已修复（PR #1341） |
| 379 | F-PAT-492 | PAT-LW | Medium | patent_metadata 的 timeout 只传给第一通道，CNIPR 回退改用默认长期限 | 待批准 |
| 380 | F-PAT-493 | PAT-LX | Medium | patent_analysis_report 接受空串/纯空白权项，空文本仍得清晰度 100 分和已识别特征洞察 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 381 | F-PAT-494 | PAT-LY | Low | 草稿复核账本不校验轮次顺序/唯一性，倒序或重复轮次翻转末轮销账结论 | 待批准 |
| 382 | F-PAT-495 | PAT-LZ | Low | patent_metadata.timeout 不校验取值，负数/0 立即超时，超大值溢出后 1ms 超时 | 待批准 |
| 383 | F-PAT-496 | PAT-MA | Medium | 所级体例 types 接受已登记图型别名却按原键保存，flowchart/cross_section 等覆盖静默不生效 | 待批准 |
| 384 | F-PAT-497 | PAT-MB | Low | build_pdir_figure_artifact 直接解析体例，未知字段/YAML 错误以裸 StyleError 逃逸且无工具错误码 | 待批准 |
| 385 | F-PAT-498 | PAT-MC | Medium | 拼版纸面净距下限借 mechanical.section 解析并应用单图型覆盖，与所级 leader 策略取值不一致 | 待批准 |
| 386 | F-PAT-499 | PAT-MD | Medium | 多权项仅拆出部分权项时 validateElements 仍通过，未拆权项在无效结论与区别特征中静默消失 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 387 | F-PAT-500 | PAT-ME | Low | 无行首编号的单条权利要求回退全文校验时接受 0/9 等虚构 claimNo | 待批准 |
| 388 | F-PAT-501 | PAT-MF | Low | draft-review 的 featureId 只验非空，换行可伪造下一轮复核清单、报告条目与账本编号 | 待批准 |
| 389 | F-PAT-502 | PAT-MG | Medium | GroundednessHandler 不校验评分覆盖与取值，空分数/漏评/字符串分数均回报全部特征依据充分 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 390 | F-PAT-503 | PAT-MH | Medium | GroundednessHandler 特征列表明文拼入指令区且绕过 prompt_char_limit，可注入打分指令并放大提示词 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 391 | F-PAT-504 | PAT-MI | Low | findMalformedKey 数组分支只验 Array.isArray，非字符串项被丢弃后 ProblemCheckHandler 仍返回通过 | 待批准 |
| 392 | F-PAT-505 | PAT-MJ | Medium | resolveInventionTitle 把首个 Markdown 标题行当作发明名称，标题可落成技术领域/背景技术 | 待批准 |
| 393 | F-PAT-506 | PAT-MK | Low | 章节扫描把代码围栏内 # 行与无空格 #include 当标题，正文截断或技术方案串入下一节 | 待批准 |
| 394 | F-PAT-507 | PAT-ML | Low | raw_dot 的 200000 字节上限用 UTF-16 length 检查，CJK/emoji 输入可超限 2–3 倍 | 待批准 |
| 395 | F-PAT-508 | PAT-MM | Medium | buildOutput 只还原 block connections，流程图 steps.next 与状态图 transitions 结果和索引连接为空 | 待批准 |
| 396 | F-PAT-509 | PAT-MN | Low | recognize_chemical_structure 显式 auto 未分派且空白 image_path 被接受，空调用返回不可用而非输入错误 | 待批准 |
| 397 | F-PAT-510 | PAT-MO | Low | fit_to_page=false 不改写画布却返回假设图号/可见图号并把合规核算当作已带图号 | 待批准 |
| 398 | F-PAT-511 | PAT-MP | Low | render-check-scan 不解码 text 内 XML 实体，实体中文占位框较字面量放大近5倍且内容失真 | 待批准 |
| 399 | F-PAT-512 | PAT-MQ | Medium | 最小线宽量测把 data-dsh-hatch-group 当剖面线，反而跳过零件轮廓并把剖面线当最细内容线 | 待批准 |
| 400 | F-PAT-513 | PAT-MR | Medium | clearanceMmForDrawingType 把 mechanical.plot 误写成 electrical.plot，曲线图正式制品净距下限为0 | 待批准 |
| 401 | F-PAT-514 | PAT-MS | Medium | isMirrorPair 把并排两个相同矩形当同一零件，相同剖面线相邻件漏报 hatch-orientation-collision | 待批准 |
| 402 | F-PAT-515 | PAT-MT | Low | drawingComplianceChecks 仅 figureCount>=2 才报缺图号，CNIPA 单幅无图号合规警告漏报 | 待批准 |
| 403 | F-PAT-516 | PAT-MU | Medium | scanSvg 不继承父 g 的 stroke-dasharray，结构后处理写出的隐藏线虚线被当作实线参与线宽量测 | 待批准 |
| 404 | F-PAT-517 | PAT-MV | Medium | svgToDxf 忽略 stroke-dasharray，虚线隐藏线导出 DXF 变成连续实线且无警告 | 待批准 |
| 405 | F-PAT-518 | PAT-MW | Medium | deriveClaimBindings 把否定权项关系抽成正向关系，案级关系覆盖与图中连边要求反向 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 406 | F-PAT-519 | PAT-MX | Medium | pdirFigureSource 按整案组件/关系统计 CAD 证据，另一幅图的 cad-model 来源可把本图提升为 passed | 待批准 |
| 407 | F-PAT-520 | PAT-MY | Medium | 状态图 initial 伪状态带非空 label 时分配标号，后续状态跳号且输出多出图上不可见的组件 | 待批准 |
| 408 | F-PAT-521 | PAT-MZ | Low | insideRegion 未排除多边形边界点，轮廓/孔边界归属随边方向变化并违反严格内部契约 | 待批准 |
| 409 | F-PAT-522 | PAT-NA | Low | 引线坐标帧把合法恒等 scale(1) 当非恒等缩放，节点标号退化为内嵌并产生误导告警 | 待批准 |
| 410 | F-PAT-523 | PAT-NB | Medium | 结构图批量落版只按基准图号解析一次 caption，后续图仍标成图1且可见图号错误 | 待批准 |
| 411 | F-PAT-524 | PAT-NC | Low | PDIR schema 校验用 in 查属性，把原型同名额外字段当作已声明字段而放行 | 待批准 |
| 412 | F-PAT-525 | PAT-ND | Medium | 电路图纵向两脚元件引脚取 hh 而非旋转后的 hw，导线端点落在元件本体内部 | 待批准 |
| 413 | F-PAT-526 | PAT-NE | Medium | PDIR 的 readExplicitNumerals 绕过标号词法校验与全角归一，1.5/1a/100.5 与全角数字直接进入正式制品 | 已修复（PR #1329） |
| 414 | F-PAT-527 | PAT-NF | Medium | Graphviz 渲染产物 PNG/PDF 只验魔数，仅 8 字节签名 PNG 与仅 9 字节 PDF 头都会返回成功 | 待批准 |
| 415 | F-PAT-528 | PAT-NG | Low | svg-annotate 的 decodeEntities 先解 &amp; 造成双重解码，非法数字引用抛原生 RangeError | 待批准 |
| 416 | F-PAT-529 | PAT-NH | Low | parseGraphvizLayout 的 parseCenter 接受 1..2,3 为 NaN 节点中心，合法指数写法反被拒绝 | 待批准 |
| 417 | F-PAT-530 | PAT-NI | Medium | runFreeCadScript 只判退出码 0 与目标文件存在，旧 manifest/几何文件会被当成本次 FreeCAD 结果 | 待批准 |
| 418 | F-PAT-531 | PAT-NJ | Low | withSvgIdentity 的 hasAttribute 在引号属性值内误匹配 data-dsh-entity= 而跳过写入身份 | 待批准 |
| 419 | F-PAT-532 | PAT-NK | Medium | exportWithInkscape 不清理或校验目标是否本次新写，已有完整 PNG/PDF 会被当成本次导出结果返回成功 | 待批准 |
| 420 | F-PAT-533 | PAT-NL | Medium | 外观视图 assertSafeSvgFragment 只拦 image 标签，feImage 滤镜与外部 use 仍可嵌入位图或外链 | 待批准 |
| 421 | F-PAT-534 | PAT-NM | Low | 标号映射用普通对象按组件 id 写入，__proto__ 组件的显式标号在生成、投影与 DOT 重建中丢失并被重编号 | 待批准 |
| 422 | F-PAT-535 | PAT-NN | Low | readManifest 不校验 view.anchors 数组，缺失时抛原生 TypeError、字符串反而被接受 | 待批准 |
| 423 | F-PAT-536 | PAT-NO | Medium | FreeCAD PDIR 锚点把 callout 索引当零件索引传入 freeCadViewAnchors，缺省 callout 的跨模型装配锚点归属错位 | 待批准 |
| 424 | F-PAT-537 | PAT-NP | Low | 电路图 junctionDot 用 count >= 2 判结点，两个连接共用同一元件端口也画实心结点 | 待批准 |
| 425 | F-PAT-538 | PAT-NQ | Low | svg-annotate 的 stripTags 不识别引号内 >，含 > 的属性值尾部落入可见文本并触发错误标号匹配 | 待批准 |
| 426 | F-PAT-539 | PAT-NR | Low | FreeCAD manifest pathOwners 不校验零件下标上界，越界归属被静默降为视图级 owner | 待批准 |
| 427 | F-PAT-540 | PAT-NS | Low | insertRootElement/insertSvgDocumentTitle 不跳过注释伪根标签，insertRootElement 也不识别根属性引号内 >，metadata/title 被插入注释或属性 | 待批准 |
| 428 | F-PAT-541 | PAT-NT | Low | svg-caption-metadata 的 metadata/text/轮廓清理正则不识别属性引号内 >，自闭合 metadata 漏删且轮廓清理留下属性残片 | 待批准 |
| 429 | F-PAT-542 | PAT-NU | Low | PDIR 图号写入链接受 0/负数/小数并产出可序列化但被读取器拒绝的 v2 artifact | 待批准 |
| 430 | F-PAT-543 | PAT-NV | Low | PDIR 剖视图编译接受 (0,90] 外剖面线角度，prepare 报告零缺项零阻断而 build 才拒绝 | 待批准 |
| 431 | F-PAT-544 | PAT-NW | Low | solveFigure 与 PDIR 内置求解路径不转换 provider 的 VectorFigureError，正式构建泄漏裸异常并丢失工具错误码 | 待批准 |
| 432 | F-PAT-545 | PAT-NX | Medium | preview_patent_figure 的 resolvePreviewDpi 用非引号感知首个 <svg 正则取画布，注释示例或属性内 > 会让合法预览被拒或按错误 DPI 放大导出 | 已修复（PR #1330） |
| 433 | F-PAT-546 | PAT-NY | Low | findExecutable 对覆盖值、环境变量与相对 PATH 返回非绝对路径，版本探测和渲染在不同 cwd 下找不到已存在的可执行文件 | 待批准 |
| 434 | F-PAT-547 | PAT-NZ | Low | findExecutable 只检查 existsSync，目录或不可执行文件会被当作渲染器并遮蔽 PATH 后续有效可执行文件 | 待批准 |
| 435 | F-PAT-548 | PAT-OA | Low | resolveModelRoute 与 figureRoute 把显式空串或纯空白 provider/model 当作已配置，返回空白路由而非回退或 setup_required | 待批准 |
| 436 | F-PAT-549 | PAT-OB | Low | specificationParagraphs 对重复同名标题逐节重置序号，而 headingParagraph 只取首次标题，后节证据自产即被判 quote-outside-paragraph | 待批准 |
| 437 | F-PAT-550 | PAT-OC | Low | headingParagraph 不识别缩进 Markdown 标题，extractFigureSemantics 按允许缩进的 sectionBodies 产出证据后被 verifyEvidenceSource 判 paragraph-unresolved | 待批准 |
| 438 | F-PAT-551 | PAT-OD | Low | law_search 与 patent_case_search 不拒绝空或纯空白 query，空搜索穿透检索端口并作为成功零命中记录 | 待批准 |
| 439 | F-PAT-552 | PAT-OE | Low | patent_kg_query、patent_case_anchors 与 patent_wiki_search 不捕获知识服务异常，原始 Error 逃逸且缺少 tool_execution_failed 分类 | 待批准 |
| 440 | F-PAT-553 | PAT-OF | Low | figureIndexStore 与 search_patent_figure 未校验索引条目标量字段，损坏条目可穿透为违反输出 schema 的成功结果 | 待批准 |
| 441 | F-PAT-554 | PAT-OG | Low | chemistryIndexStore 条目校验不检查候选与核心标量，坏索引无警告加载后在 renderChemicalStructure 抛原生 TypeError | 待批准 |
| 442 | F-PAT-555 | PAT-OH | Low | 共享索引存储对符号链接路径原子写入时替换链接本身，不更新真实索引目标并按别名分裂缓存 | 待批准 |
| 443 | F-PAT-556 | PAT-OI | Medium | 内置说明书模板的 ### 小节被 sectionBodies 当章节边界，填满模板仍被判发明内容为空且语义抽取零部件 | 待批准 |
| 444 | F-PAT-557 | PAT-OJ | Low | evaluate_evidence 接受空或纯空白 snippet 并返回中等相关性/合法性评分，缺失证据原文仍获得成功判定 | 待批准 |
| 445 | F-LEG-032 | PAT-OK | Low | 电子数据 hashVerified:false 仍因记录内容哈希获得净真实性加分，真实性 0.80/综合 0.775 仍为中等偏高 | 已修复（PR #1304） |
| 446 | F-LEG-033 | PAT-OL | Medium | 法律证据判定器把未提供的可选布尔字段当作明确 false，多个证据类型对“未核实”和“否”输出同一负面事实 | 已修复（PR #1304） |
| 447 | F-LEG-034 | PAT-OM | High | 只写项不写款的法条引用在多款转录文本中放弃项定位，不存在的第 9 项仍被判 valid | 已修复（PR #1300） |
| 448 | F-LEG-035 | PAT-ON | High | 显式款号的正文没有可解析项标记时 item 被静默忽略，不存在的第 9 项仍被理由声称一致而判 valid | 已修复（PR #1300） |
| 449 | F-LEG-036 | PAT-OO | High | 法规索引缺失或拼错 paragraphs 时款级引用回退整条并被判 valid，未知键未被拒绝 | 已修复（PR #1300） |
| 450 | F-PAT-558 | PAT-OP | Medium | patent-workflow 制品索引只用进程内 Map 锁，多进程并发写同一案卷时 24 次成功写入仅保留 3 条索引 | 待批准 |
| 451 | F-LEG-037 | PAT-OQ | Medium | legal_knowledge_search 的模型可见 render 只返回计数摘要，命中 id 与正文对模型完全不可见 | 已修复（PR #1304） |
| 452 | F-LEG-038 | PAT-OR | Low | legal-evidence 插件对已存在但不可读的规则路径抛裸 EISDIR/EACCES，与声明的 LegalEvidenceRuleAssetError 不一致 | 已修复（PR #1304） |
| 453 | F-PAT-559 | PAT-OS | Low | 审批回执 reviewedAt 只用 Date.parse 验证，年份简写、英文日期与不存在的 2 月 30 日都通过 ISO 8601 校验 | 待批准 |
| 454 | F-PAT-560 | PAT-OT | Medium | allowCasePath 开启后 flexible_plan 仍拒绝路径形式案号，相关操作全部报 tool_execution_failed | 待批准 |
| 455 | F-PAT-561 | PAT-OU | Low | FlexiblePlan.fromJSON 遇到合法 JSON null 时泄漏原生 TypeError，缺少声明错误与文件诊断 | 待批准 |
| 456 | F-PAT-562 | PAT-OV | Low | 损坏索引备份失败被静默吞掉，update 仍覆盖原文件导致可恢复内容丢失 | 待批准 |
| 457 | F-PAT-563 | PAT-OW | Low | createIndexStore.load 命中缓存后不校验磁盘，另一进程成功写入的附图或标号在长驻进程始终不可见 | 待批准 |
| 458 | F-PAT-564 | PAT-OX | Low | generate_structure_figure 复用只检查 DXF 非空与 SVG mtime，内容已变文件仍返回缓存成功及旧复核摘要 | 待批准 |
| 459 | F-PAT-565 | PAT-OY | Low | readCurrentFigurePointerFile 浅层校验放过错误后缀、伪摘要与 specification:null，工作台查询抛裸 TypeError | 待批准 |
| 460 | F-PAT-566 | PAT-OZ | Medium | publishCurrentPointer 在交付 SVG 替换前先推进指针，commit 失败后新旧版本分叉且不回滚 | 待批准 |
| 461 | F-LEG-039 | PAT-PA | Low | SQLite LIKE 与法院包含过滤只对 ASCII 忽略大小写，非 ASCII 查询和 court 筛选与内存后端结果相反 | 已修复（PR #1304） |
| 462 | F-PAT-567 | PAT-PB | Medium | evaluate_evidence 把月级申请日/优先权日按月初比较，精度不足仍输出确定的 isPriorArt:false | 已修复（PR #1317） |
| 463 | F-PAT-568 | PAT-PC | Medium | public_use 对同一月级公开日期同时给出 dateDetermination.isPriorArt:true 与四要件 timeElement.met:false | 已修复（PR #1317） |
| 464 | F-PAT-569 | PAT-PD | Medium | extractLawKeywords 先按“是”切分使“是否”失效，长查询变成带伪前缀关键词并漏检 | 待批准 |
| 465 | F-PAT-570 | PAT-PE | Low | patent-case-policy 用 startsWith('..') 判断越界，子目录 ..nested 绕过重叠工作区校验 | 待批准 |
| 466 | F-PAT-571 | PAT-PF | Low | parseTemplate 不接受合法 UTF-8 BOM，Windows 编辑器保存的模板被判缺少 front matter | 待批准 |
| 467 | F-PAT-572 | PAT-PG | Low | RuleEngine 标题扫描把注释/脚本伪标题当真实章节，掩盖空节或误报隐藏标题 | 待批准 |
| 468 | F-PAT-573 | PAT-PH | Low | loadBrandFromPath 对畸形 documents 父容器静默退回默认品牌，署名与免责声明无告警 | 待批准 |
| 469 | F-PAT-574 | PAT-PI | Low | 结构图模型输入把 stat 非 ENOENT 异常折叠为 file_not_found，权限错误被报成路径不存在 | 待批准 |
| 470 | F-PAT-575 | PAT-PJ | Low | workbench_link_patent_case 的 2xx JSON 无对象校验，空体泄漏 TypeError、数组或标量误报成功 | 待批准 |
| 471 | F-PAT-576 | PAT-PK | Low | 文献连接器把任意 200 JSON 当类型化响应，null泄漏TypeError，1e309写出score: Infinity | 待批准 |
| 472 | F-PAT-577 | PAT-PL | Medium | 文献摘要 stripTags 把数学比较式当 XML 标签删除，关键压力/温度阈值从摘要消失 | 已修复（PR #1330） |
| 473 | F-PAT-578 | PAT-PM | Low | 文献 snippet 按 UTF-16 切断代理对，decodeEntities 放行代理区实体生成非法 Unicode | 待批准 |
| 474 | F-PAT-579 | PAT-PN | Low | 文献错误指导扫描整段文本，HTTP 400 查询含字面量 503 被误报为限流 | 待批准 |
| 475 | F-PAT-580 | PAT-PO | Low | paper_download 与专利 PDF 兜底下载在非 2xx/HTML 时抛错但不取消未消费的响应流 | 待批准 |
| 476 | F-PAT-581 | PAT-PP | Low | XML 属性解析只认紧邻双引号并误匹配前缀属性，合法 Atom 丢失或错取 PDF/分类 | 待批准 |
| 477 | F-PAT-582 | PAT-PQ | Medium | XML helper 把注释中的伪标题和伪链接当真实元素，arXiv 搜索结果出现错误标题与 PDF 链接 | 已修复（PR #1330） |
| 478 | F-PAT-583 | PAT-PR | Medium | xmlBlocks/xmlSelfClosing 对未闭合同名标签二次方扫描，280KB 畸形 Atom 阻塞约 1.26 秒 | 待批准 |
| 479 | F-PAT-584 | PAT-PS | Low | arXiv Atom 判定只搜任意 `<feed>`，HTML 状态页被当合法空 Feed 并缓存为零命中 | 待批准 |
| 480 | F-PAT-585 | PAT-PT | Low | OpenAlex DOI fetch 原样拼入路径，`?`、`#`、`%` 截断记录地址并丢失 polite 参数 | 待批准 |
| 481 | F-PAT-586 | PAT-PU | Low | GET 缓存命中先于取消检查返回，已中止的公开注册表搜索仍成功得到缓存结果 | 待批准 |
| 482 | F-PAT-587 | PAT-PV | Low | networkFetch 只转发取消与超时信号，不强制中止，忽略信号的 fetchImpl 可在取消或超时后成功返回 | 待批准 |
| 483 | F-PAT-588 | PAT-PW | Medium | LiteratureHttpClient pacing 取消不回滚预约，已中止请求继续占用每 host 限速槽并拖慢后续正常请求 | 待批准 |
| 484 | F-PAT-589 | PAT-PX | Medium | AsyncResultCache 最后等待者取消后不撤下已中止的在途加载，后续同键调用继续加入死请求 | 待批准 |
| 485 | F-PAT-590 | PAT-PY | Low | 知识库安装器可预测 PID 临时路径放过悬空符号链接，写到输出目录外并留下符号链接成品 | 待批准 |
| 486 | F-PAT-591 | PAT-PZ | Low | 工作流证据账本在 500 单元边界按 UTF-16 切片，收据摘要、哈希原文与持久化记录出现孤立代理项 | 待批准 |
| 487 | F-PAT-592 | PAT-QA | Medium | 共享文件锁的接管 claim 不回收已退出接管者，接管中崩溃会让死锁永久无法恢复 | 待批准 |
| 488 | F-PAT-593 | PAT-QB | Medium | response-ledger 只查必需源是否为数组，条目全缺标识时仍把答复门判为通过 | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 489 | F-PAT-594 | PAT-QC | Low | withFileLock 释放失败覆盖操作返回值或领域异常，调用方无法区分已提交与未执行 | 待批准 |
| 490 | F-DOC-047 | PAT-QD | Low | 模板同名变量仅 get 取末定义，validate/applyDefaults 仍处理全部声明导致类型警告与默认值失真 | 待批准 |
| 491 | F-DOC-048 | PAT-QE | Low | document 工具族文件扩展名表用普通对象，`.constructor`/`.proto__` 取到原型成员并绕过校验或泄漏 TypeError | 待批准 |
| 492 | F-PAT-596 | PAT-QF | Low | 电子申请说明书章节映射用普通对象，`<constructor>`/`<__proto__>` 被当作合法章节且 partId 违反类型契约 | 待批准 |
| 493 | F-DOC-049 | PAT-QG | Low | 文档交付可见文本解码把 `&constructor;` 取成对象构造函数源码，字符预算被错误放大 | 待批准 |
| 494 | F-LEG-040 | PAT-QH | Low | 法律知识检索把条号列宽松 Number 化为负数、小数、0 或 NaN，损坏行仍作为正常命中返回 | 已修复（PR #1304） |
| 495 | F-LEG-041 | PAT-QI | Low | 共享索引解析只按形状接受日期，非闰年 2 月 30 日与 13 月仍被记为已核验日期 | 已修复（PR #1304） |
| 496 | F-LEG-042 | PAT-QJ | Low | 共享索引导入接受超出安全整数范围的条号、款号与年度，精度丢失后不同输入无法区分 | 已修复（PR #1304） |
| 497 | F-PAT-597 | PAT-QK | Low | patent_fees 计数与年度入口接受不安全整数，超大年度成功产出失真行、超大权项数延迟为金额溢出 | 待批准 |
| 498 | F-PAT-598 | PAT-QL | Medium | patent-case-policy 单案工作区把任意文件操作自动绑定到该案，无关会话被持久套用案件限制 | 待批准 |
| 499 | F-PAT-599 | PAT-QM | Low | registerManagedTool 不拒绝同类重复注册且 disposer 无归属守卫，释放旧注册会撤销仍生效声明 | 待批准 |
| 500 | F-PAT-600 | PAT-QN | Medium | 受管成文门禁只绑定说明书文本，权项、摘要或标题改动不会使 rule_check/law_verify 记录失效 | 待批准 |
| 501 | F-PAT-601 | PAT-QO | Low | 专利期限送达记录不校验日期先后，电子进入日或邮寄实收日早于发文日仍被当送达日并提前全部期限 | 待批准 |
| 502 | F-PAT-602 | PAT-QP | Low | 专利期限范围未限制，超大月数/日数年数溢出为 NaN 日期并返回正常状态 | 待批准 |
| 503 | F-PAT-603 | PAT-QQ | High | 权利要求超大相等引用区间使 `n += 1` 无法推进，展开循环永久阻塞 Host 事件循环 | 已修复（PR #1296） |
| 504 | F-PAT-604 | PAT-QR | Low | 模板理由项 claimNos 接受不安全整数，超安全权项号被舍入或虚构后写入交付标题 | 待批准 |
| 505 | F-PAT-605 | PAT-QS | Low | 模板字段校验按原型链查 schema 并以普通对象承接，constructor/__proto__ 绕过未知槽位拒绝或静默丢失 | 待批准 |
| 506 | F-LEG-043 | PAT-QT | Low | 法条命题按 UTF-16 截断到 40 单元可拆开代理对，法核理由返回孤立高代理项 | 已修复（PR #1304） |
| 507 | F-PAT-606 | PAT-QU | Low | 电子申请解析用 Number 宽松接受十六进制/科学计数法权项号、图号和图片尺寸 | 待批准 |
| 508 | F-PAT-607 | PAT-QV | Low | DOCX 图号解析不解 XML 数字字符引用，实体编码图号可隐藏并绕过重复绘制门禁 | 待批准 |
| 509 | F-PAT-608 | PAT-QW | Medium | DOCX 附图扫描把 mc:AlternateContent 的 Choice 与 Fallback 都计数，合法单图被判重图和错位 | 待批准 |
| 510 | F-PAT-609 | PAT-QX | Low | 持久化证据账本只检查 digest 非空，不核对内容哈希与账本摘要，损坏或改写可成功回读 | 待批准 |
| 511 | F-PAT-610 | PAT-QY | Medium | 工作流结构化回退用普通对象查 routes，原型同名 gapId 会让运行静默提前结束并跳过后续阶段 | 待批准 |
| 512 | F-PAT-611 | PAT-QZ | Low | 灵活计划增删重排不维护 consumes 依赖图，成功保存后在运行时才被判不可执行 | 待批准 |
| 513 | F-PAT-612 | PAT-RA | Low | PNG 像素身份不验证块 CRC，损坏 IHDR/IDAT 仍被认定为与正常图片相同像素 | 待批准 |
| 514 | F-PAT-613 | PAT-RB | Medium | 已确认阶段被 toManifest 过滤但下游 consumes 仍引用它，正常确认后依赖计划无法运行 | 待批准 |
| 515 | F-PAT-614 | PAT-RC | Low | 交付记录 placements 不限制每图主图/摘要落版唯一性，单图清单可声明两次主图并零问题验证 | 待批准 |
| 516 | F-PAT-615 | PAT-RD | Low | writeZip 不限制 16 位条目计数，65535 读成 ZIP64、65536 回绕为零并成功读成空归档 | 待批准 |
| 517 | F-LEG-044 | PAT-RE | Low | 法规索引 paragraphs 只查重复不验证连续升序，倒序款号可回退整条并误判款级引用 valid | 已修复（PR #1304） |
| 518 | F-PAT-616 | PAT-RF | Low | ZIP 读取只用中央目录元数据，本地头名称/方法/校验值与之矛盾仍零问题返回 | 待批准 |
| 519 | F-PAT-617 | PAT-RG | Low | DOCX 文本投影丢弃 w:tab、位置 w:ptab、w:br、w:cr 与 w:t 前导空白，分隔粘连且代码缩进消失 | 待批准 |
| 520 | F-PAT-618 | PAT-RH | Low | 电子申请 XML 数值实体接受代理区与 XML 禁用控制字符，非法字符进入解析结果 | 待批准 |
| 521 | F-DOC-050 | PAT-RI | Low | 模板变量默认值不按声明类型校验，number/bool 非法默认值零告警填入成品 | 待批准 |
| 522 | F-LEG-045 | PAT-RJ | Low | 法律引用名表用普通对象查自定义法名，constructor/__proto__ 被解析成函数或对象 | 已修复（PR #1304） |
| 523 | F-PAT-619 | PAT-RK | Low | 电子申请 XML 属性表用普通对象赋值，合法 __proto__ 属性被吞掉且重复不报错 | 待批准 |
| 524 | F-PAT-620 | PAT-RL | Medium | DOCX 表格投影只读直接 w:tr/w:tc，内容控件包裹的数据行与单元格被静默丢弃 | 待批准 |
| 525 | F-PAT-621 | PAT-RM | Low | 电子申请标准版本用 DOCTYPE 子串识别，非官方相似 DTD 被认作标准 1.0 | 待批准 |
| 526 | F-PAT-622 | PAT-RN | Medium | 电子申请参考图回退直接读取草案 figureFiles 路径，可越出会话目录读任意大小文件 | 待批准 |
| 527 | F-PAT-623 | PAT-RO | Low | 电子交付提交回执 receivedAt 只检查非空，任意日期垃圾仍把阶段标为 submitted | 待批准 |
| 528 | F-DOC-051 | PAT-RP | Low | document_deliver 的 char_budget 只验正整数不限制安全范围，超大模型值直接进入预算核验 | 待批准 |
| 529 | F-LEG-046 | PAT-RQ | Low | 公共 resolveLawValidity 不验证 asOf，非法日历日期按字符串序判成 in-force 或 expired | 已修复（PR #1304） |
| 530 | F-PAT-624 | PAT-RR | Low | 草案项号/图号/表题前缀只匹配 ASCII 数字，全角数字绕过校验并在 HTML 与 DOCX 通道渲染成重复编号 | 待批准 |
| 531 | F-PAT-625 | PAT-RS | Low | 合规检查正文阶段先剥掉标题，仅在正文词表中的内部用语在模型可控标题中漏检且零告警 | 待批准 |
| 532 | F-PAT-626 | PAT-RT | Low | 合规检查用 Number 解析证据/权项编号，超安全整数舍入后不同编号互相匹配并漏报 | 待批准 |
| 533 | F-PAT-627 | PAT-RU | Medium | 合规检查的权项号与证据编号只识别 ASCII 数字，全角编号使证据/修改对照检查整体跳过或误报 | 已修复（PR #1329） |
| 534 | F-PAT-628 | PAT-RV | Low | analyzeDocumentText 在重复较小编号后回退前号，后续连续权项/段落被误报为缺号 | 待批准 |
| 535 | F-PAT-629 | PAT-RW | Low | patent_fees 年费查询把其他专利类型的同名条目列为已过滤，与同时输出的年费行矛盾 | 待批准 |
| 536 | F-PAT-630 | PAT-RX | Low | patent_fees 在适用费种未定价或仅部分定价时把减缴说明成无适用项/完全不给减缴金额 | 待批准 |
| 537 | F-PAT-631 | PAT-RY | Low | PatsnapChannel 在响应体读取阶段把调用方取消或超时包装成 invalid_response | 待批准 |
| 538 | F-PAT-632 | PAT-RZ | Medium | analyzeDocumentText 的权项与段号解析只识别 ASCII 数字，全角编号导致权项漏解析或从属关系误判 | 已修复（PR #1329） |
| 539 | F-DOC-052 | PAT-SA | Low | 模板变量默认值在 HTML 输出中未转义，显式传值被转义而默认值可注入原始 HTML | 待批准 |
| 540 | F-PAT-633 | PAT-SB | Low | 无附图草案的 drawingDescriptions 段落通过校验但被 HTML、DOCX 与规范文本投影静默丢弃 | 待批准 |
| 541 | F-PAT-634 | PAT-SC | Low | CNIPR 法律状态收据只拒绝解析少于 total，解析出多于 total 的重复记录仍返回完整记录 | 待批准 |
| 542 | F-PAT-635 | PAT-SD | Low | 案件冲突分类的 insideCaseTree 只匹配小写 _patent-case，大小写别名把包内路径误分为外部候选 | 待批准 |
| 543 | F-PAT-636 | PAT-SE | Low | CNIPR 检索计划把 0 到 1 之间的正数 limit 取整为 0 页，通道因零页载荷误报页面结构变化 | 待批准 |
| 544 | F-DOC-053 | PAT-SF | Low | doc-style 加载器在同目录出现同名样式文件时静默后者覆盖，未拒绝重复资产 | 待批准 |
| 545 | F-PAT-637 | PAT-SG | Low | 无效理由标题的具备关系词依赖未归一 ground 精确匹配，尾随空白会丢失“不具备” | 待批准 |
| 546 | F-PAT-638 | PAT-SH | Low | 模板清单列出的 HTML 文件缺失时 resolveTemplate 抛出普通 Error，未使用 DocumentRenderError | 待批准 |
| 547 | F-PAT-639 | PAT-SI | Low | format=html 覆盖已有同名交付时保留旧 PDF，输出目录出现新 HTML 配旧 PDF | 待批准 |
| 548 | F-DOC-054 | PAT-SJ | Low | render_doc_template 的 date 参数承诺写入 HTML metadata，实际 HTML、Markdown 与工具结果均丢失 | 待批准 |
| 549 | F-PAT-640 | PAT-SK | Low | CNIPR 搜索通道只检查命中不足，页面命中数多于 total 时仍返回不一致的 total 与 hits | 待批准 |
| 550 | F-PAT-641 | PAT-SL | Low | CNIPR 搜索行的空 pnm 属性不回退到公开号标签，有效结果行被丢弃并触发整次检索 page_state | 待批准 |
| 551 | F-PAT-642 | PAT-SM | Low | analyzeDocumentText 不跳过 Markdown 围栏，代码示例中的标题、权项号与段号会切分章节或产生伪编号问题 | 待批准 |
| 552 | F-PAT-643 | PAT-SN | Low | readRecoveryDraft 不校验 maxBytes，超过 documentReadMaxBytes 的有效恢复稿仍被整份读取并返回 | 待批准 |
| 553 | F-PAT-644 | PAT-SO | Low | 恢复稿崩溃遗留的临时文件既不用于恢复也不被清理，已写完草稿会丢失且清空后正文仍残留 | 待批准 |
| 554 | F-PAT-645 | PAT-SP | Medium | writeDocumentExport 在第二次 realpath 检查与 writeFile 之间按路径重解析父目录，替换为符号链接可把新文件写到工作区外 | 待批准 |
| 555 | F-PAT-646 | PAT-SQ | Medium | patent-teams 的 withTeamLock 仅在进程内排队，多个正式宿主共享状态根时会并发改写 team.json 并丢失任务、成员或邮箱更新 | 待批准 |
| 556 | F-PAT-647 | PAT-SR | Low | renderChartMarkdown 只清洗 LF 而未处理 CR/CRLF，且 Gap List 未转义换行，Windows 引文或模型文本会拆坏 Markdown 表格并注入伪行 | 待批准 |
| 557 | F-PAT-648 | PAT-SS | Low | saveClaimChart 依次写 JSON 与 Markdown 无回滚，第二步失败时调用报错但结构化图表已被替换并与旧交付物不一致 | 待批准 |
| 558 | F-PAT-649 | PAT-ST | Low | checkEffectQuantification 的 40 单元违规摘要在代理对中间截断，emoji 等补充平面字符生成孤立高代理项 | 待批准 |
| 559 | F-PAT-650 | PAT-SU | Low | WikiCardLoader.formatAsContext 按 UTF-16 单元截断卡片正文，补充平面字符落在 maxChars 边界时生成孤立代理项 | 待批准 |
| 560 | F-PAT-651 | PAT-SV | Low | 通用 LLM handler 按 UTF-16 单元截断材料，emoji 被拆成孤立高代理转义并丢后续字符 | 待批准 |
| 561 | F-PAT-652 | PAT-SW | Low | receiptFromToolExecution 的结果摘录按 UTF-16 单元截到 2000，边界 emoji 生成孤立代理项并进入收据与 EvidenceSpan | 待批准 |
| 562 | F-PAT-653 | PAT-SX | Low | stageFlagAndPreview 的 executor 80 单元与 atom 2000 单元预览在代理对中间截断，阶段输出展示孤立高代理项 | 待批准 |
| 563 | F-PAT-654 | PAT-SY | Low | patent-teams 状态投影把任务输出截到 300 单元、成员最新消息截到 200 单元，边界 emoji 生成孤立代理项并进入模型可见状态 | 待批准 |
| 564 | F-PAT-655 | PAT-SZ | Low | writeRunArtifacts 顺序写 Mermaid/计划选择/注入收据，第二步失败只返回“持久化失败”但已写副产物残留 | 待批准 |
| 565 | F-PAT-656 | PAT-TA | Low | formatRuleResults 未转义规则名、问题与修改建议中的竖线和换行，自定义规则报告可被拆成伪表格行 | 待批准 |
| 566 | F-PAT-657 | PAT-TB | Low | parseRetrySignals 按 UTF-16 单元截断 gapId/rationale/evidence，边界 emoji 生成孤立代理项并写入修订记录 | 待批准 |
| 567 | F-PAT-658 | PAT-TC | Low | exportCaseBackup/restoreCaseBackup 中途写入失败不回滚新目录，部分备份残留并阻断同名重试 | 待批准 |
| 568 | F-PAT-659 | PAT-TD | Medium | numberingOf 从 1 循环到模型 figureNumber 最大值，超大图号会同步生成海量缺号并卡死 Host | 待批准 |
| 569 | F-PAT-660 | PAT-TE | Low | readClaimNumber 字符串分支直接 Number 且不校验安全整数/正数，超长数字返回 Infinity、9007199254740993 被舍入后进入从权树 | 待批准 |
| 570 | F-PAT-661 | PAT-TF | Low | patent_analysis_report 的检索查询在 200 单元处直接截断，边界 emoji 生成孤立代理项进入模型可见策略 | 待批准 |
| 571 | F-PAT-662 | PAT-TG | Low | verifyQuoteInSource 的不匹配原因按 50 单元截断引用，边界 emoji 生成孤立代理项进入模型重试错误 | 待批准 |
| 572 | F-PAT-663 | PAT-TH | Low | RuleEngine 违规证据与重复引证消息在 80 单元截断，边界 emoji 生成孤立代理项进入规则反馈 | 待批准 |
| 573 | F-PAT-664 | PAT-TI | Low | validateElements 的子串失败错误按 50 单元截断要素文本，边界 emoji 生成孤立代理项进入图表重试反馈 | 待批准 |
| 574 | F-PAT-665 | PAT-TJ | Low | formatClaimDiffReport 的正文预览按 120 单元截断，边界 emoji 生成孤立代理项进入模型比对摘要 | 待批准 |
| 575 | F-PAT-666 | PAT-TK | Low | platformCredibility 的后缀匹配把单标签 gov/edu 主机当官方高可信，又漏掉带尾点的合法 FQDN | 待批准 |
| 576 | F-PAT-667 | PAT-TL | Low | formatSearchCoverage 的逐轮检索日志按 80 单元截断查询串，边界 emoji 生成孤立代理项进入模型覆盖报告 | 待批准 |
| 577 | F-PAT-668 | PAT-TM | Low | inferEvidenceType 用裸子串 notariz 判定公证证据，普通网页 URL 的路径或查询词会误分类并切换类型专属检查 | 待批准 |
| 578 | F-PAT-669 | PAT-TN | Medium | public-use 地域认定把英文代词 us 当美国，同时漏认 United States/英文 China 等明确英文地名 | 已修复（PR #1320） |
| 579 | F-PAT-670 | PAT-TO | Medium | public-use 使用方式指示符对英文词形边界处理错误，used/manufactured/published/sold 等常见形式被漏认 | 已修复（PR #1320） |
| 580 | F-PAT-671 | PAT-TP | Medium | public-use 可获取性英文指示符无法匹配 publicly/openly 等常见副词，publicly available 被判为未对公众开放 | 已修复（PR #1320） |
| 581 | F-PAT-672 | PAT-TQ | Medium | public-use 日期提取只取首个日期，报告日期覆盖真实公开使用日期并逆转现有技术结论 | 已修复（PR #1317） |
| 582 | F-PAT-673 | PAT-TR | Medium | public-use 片段回退不识别英文月份名日期，January 15, 2023 被判未提供公开日期 | 已修复（PR #1317） |
| 583 | F-PAT-674 | PAT-TS | Medium | public-use 可获取性把仅对员工开放、open only to employees 判为对公众开放 | 已修复（PR #1320） |
| 584 | F-PAT-675 | PAT-TT | Medium | public-use 英文保密指示符漏认 confidentiality agreement/obligation，明示保密仍判公众可获取 | 已修复（PR #1320） |
| 585 | F-PAT-676 | PAT-TU | Medium | public-use 对已解除或到期的保密义务仍按当前保密认定，覆盖明示公众开放 | 已修复（PR #1320） |
| 586 | F-PAT-677 | PAT-TV | Medium | public-use 地点仅识别少数城市且国内词优先，杭州公开销售判缺失、在华申请加德国销售误归国内 | 已修复（PR #1320） |
| 587 | F-PAT-678 | PAT-TW | Low | public-use 从片段提取精确日期仍称精度不足并给 0.7，低于同值 docVersion 的 0.9 | 待批准 |
| 588 | F-PAT-679 | PAT-TX | Medium | evaluate_evidence 模型可见文本只给四要件总览，缺失要件、逐项原因和 dateDetermination 不可见 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 589 | F-PAT-680 | PAT-TY | Medium | assessProofStandard 忽略 public_use 四要件缺失，关键要件未满足仍达到优势证据与高度盖然性 | 已修复（PR #1317） |
| 590 | F-PAT-681 | PAT-TZ | Medium | 证据规则把畸形 conditions 静默过滤为空数组，坏掉的 block 规则反而被判为全部满足 | 已修复（PR #1317） |
| 591 | F-PAT-682 | PAT-UA | Medium | evaluate_evidence 丢弃规则加载警告，规则资产缺失或损坏时模型只看到正常成功与空规则列表 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 592 | F-PAT-683 | PAT-UB | Low | law-core 文本重合按 UTF-16 码元生成二元组，补充平面文字产生伪 gram 并误给仅共享一字的命题非零支撑分 | 待批准 |
| 593 | F-PAT-684 | PAT-UC | Low | patent-case-policy 自动绑定把同目录物化文件当作整案命中，精确属于 A 的文件因 B 同目录而被判多案歧义 | 待批准 |
| 594 | F-PAT-685 | PAT-UD | Low | evaluate_legal_evidence 摘要把 0.4975 显示为 0.50，却仍按未舍入原值提示评分偏低 | 待批准 |
| 595 | F-PAT-686 | PAT-UE | Low | evaluate_legal_evidence 行式摘要直接插入含换行的 evidenceId 与缺失原因，可伪造模型可见评分、警告和规则行 | 待批准 |
| 596 | F-PAT-687 | PAT-UF | Low | 接管媒体类型用普通对象查扩展名，.constructor 与 .proto__ 返回函数或原型对象而非 application/octet-stream | 待批准 |
| 597 | F-PAT-688 | PAT-UG | Medium | 旧案预览无上限缓存 _matter-log.md 与 artifacts/index.json，16 MiB 日志已放大常驻内存并可持续增长至耗尽 Host | 待批准 |
| 598 | F-PAT-689 | PAT-UH | Medium | 确认接管把任意大小普通文件整体读入并多重复制，32 MiB 文件峰值已近两倍且后续写对象继续放大 | 待批准 |
| 599 | F-PAT-690 | PAT-UI | Medium | 案件对象存储在路径 lstat 守卫后重新按字符串发布，父目录换为符号链接可把对象写到工作区外 | 待批准 |
| 600 | F-PAT-691 | PAT-UJ | Low | 原始 putValidation 端口绕过了便捷工厂的已通过无条件不变量，核心校验仍会持久化 passed 与非空 conditions | 待批准 |
| 601 | F-PAT-692 | PAT-UK | Low | 专利期限查询不校验无效宣告请求日与授权公告日先后，授权前两年提出的请求仍产出确定期限 | 待批准 |
| 602 | F-PAT-693 | PAT-UL | Low | 可重复通知书按传入顺序编号，倒序导入时较早送达的后续审查意见被标成“第 2 份”且 ID 与时间倒置 | 待批准 |
| 603 | F-PAT-694 | PAT-UM | Low | 申请费期限标签承诺“或受理通知起15日”路径，但查询模型没有受理通知输入且永远只计算申请日起两个月 | 待批准 |
| 604 | F-PAT-695 | PAT-UN | Low | parseTemplate 只把 CRLF 归一为 LF，合法模板使用裸 CR 行结束符时被误报缺少 front matter | 待批准 |
| 605 | F-PAT-696 | PAT-UO | Low | 文档交付的不可读建议在普通文件路径中匹配 DOCX 错误词，权限失败被误报为无效 docx 包 | 待批准 |
| 606 | F-PAT-697 | PAT-UP | Low | checkDocumentText 的行号索引只识别 LF，CR-only 与 U+2028/U+2029 分隔文档的问题都被定位成第 1 行 | 待批准 |
| 607 | F-PAT-698 | PAT-UQ | Low | writing-patterns 特征匹配不归一或去重，重复同一技术特征会翻转模式推荐顺序 | 待批准 |
| 608 | F-PAT-699 | PAT-UR | Low | query_writing_patterns 的 Markdown 模式列表不转义 name/id 换行，模式资产可伪造额外匹配项 | 待批准 |
| 609 | F-PAT-700 | PAT-US | Low | writing-patterns XML 编译器不拒绝或转义控制字符，YAML 的 \0 可生成非法 XML 提示块 | 待批准 |
| 610 | F-PAT-701 | PAT-UT | Low | document_render 摘要把工作表名中的换行原样输出，模型可见文本可伪造页/区域结果行 | 待批准 |
| 611 | F-PAT-702 | PAT-UU | Low | 公共 renderPdf 页选择不校验空数组、重复或负数，非法范围仍进入子进程参数 | 待批准 |
| 612 | F-PAT-703 | PAT-UV | Medium | 团队任务自定义硬字段只用裸子串匹配，“本轮未做”仍通过完成门禁且 valid/degraded 自相矛盾 | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 613 | F-PAT-704 | PAT-UW | Medium | 团队成员名与团队名原样进入子代理系统 persona，可注入独立指令并因双花括号触发模板变量错误 | 待批准 |
| 614 | F-PAT-705 | PAT-UX | Medium | 团队状态投影用普通对象存收件箱，`__proto__` 成员的消息被确认后从 JSON 视图消失 | 待批准 |
| 615 | F-PAT-706 | PAT-UY | Low | analyzeDocumentText 只按 LF 切行，合法 CR-only 文稿的章节、权项与段号诊断全部静默丢失 | 待批准 |
| 616 | F-PAT-707 | PAT-UZ | Medium | analyzeDocumentText 把 2.1 子项识别成另一项权利要求 2，截断原从属权项并误报重复 | 已修复（分支 `fix/review-90d-p2-pat-claim-parsing`；PR #1357） |
| 617 | F-PAT-708 | PAT-VA | Low | patent_fees 超窗滞纳金或减缴比例缺失时 payable 为空却标记行“已核验”，部分合计又排除该“已核验”行 | 待批准 |
| 618 | F-PAT-709 | PAT-VB | Low | 公开 computeFees 接受空 triggers 或负数量，绕过工具入口拒绝 | 待批准 |
| 619 | F-PAT-710 | PAT-VC | Low | PatsnapChannel 的 401/403/500 分支直接抛错，不取消未消费的响应体与超时资源 | 待批准 |
| 620 | F-PAT-711 | PAT-VD | Low | applyNuoRequestChannel 乱序释放多个挂载后遗留旧环境覆盖，进程不再回到原值 | 待批准 |
| 621 | F-PAT-712 | PAT-VE | Low | CNIPR 空列表与全部号码不受理的早返回绕过取消，已中止调用仍成功返回 | 待批准 |
| 622 | F-PAT-713 | PAT-VF | Low | ego-browser 可用性探测把同名目录判为可执行 CLI，缺失安装被报告为可用 | 待批准 |
| 623 | F-PAT-714 | PAT-VG | Low | 公开 renderPdf 仅凭退出码与路径存在判成功，零字节或非 PDF 文件仍返回 ok:true | 待批准 |
| 624 | F-PAT-715 | PAT-VH | Low | Inkscape PDF 完整性检查只认尾部标记，无 PDF 头的任意文本仍判导出成功 | 待批准 |
| 625 | F-PAT-716 | PAT-VI | Low | Inkscape PNG 完整性只比对签名与 IEND，24 字节无 IHDR/CRC 的任意内容仍判导出成功 | 待批准 |
| 626 | F-PAT-717 | PAT-VJ | Low | findChrome 把目录和不可执行空文件当作可用 Chrome，缺失或坏配置被延迟成打印失败 | 待批准 |
| 627 | F-PAT-718 | PAT-VK | Low | renderPdf 在异常边界外删除旧目标，同名目录或清理失败以原生 SystemError 拒绝调用 | 待批准 |
| 628 | F-PAT-719 | PAT-VL | Low | verify_deliverable 逐条核对直接拼多行要求，可通过结果可伪造“证据齐备”项和违规章节 | 待批准 |
| 629 | F-LEG-047 | PAT-VM | Low | legal-law 整库异步加载在最后一次事件循环让出期间收到中止仍成功返回完整索引 | 已修复（PR #1304） |
| 630 | F-LEG-048 | PAT-VN | Medium | SQLite 法规与司法解释行丢弃文本型 expired='1'，已废止记录在检索与按 ID 读取时被判现行有效 | 已修复（PR #1304） |
| 631 | F-PAT-720 | PAT-VO | Medium | 专利法紧凑引用 A22.x 回退截断超长款号与后续点段，law_verify 把畸形引用判成有效或更宽条文 | 已修复（PR #1318） |
| 632 | F-PAT-721 | PAT-VP | Low | 紧凑引用 A0/A00 跳过条号正数校验，嵌入句中的零条号引用完全从 findings 与 unrecognized 消失 | 待批准 |
| 633 | F-LEG-049 | PAT-VQ | Low | assertLegalLawIndexReadable 仅用 statSync，manifest 同名目录可通过插件启动并在首次核验才报 EISDIR | 已修复（PR #1304） |
| 634 | F-PAT-722 | PAT-VR | Low | 未识别引用回退成《专利审查指南》节，lockProvisions 对任意文本输出 level:'section' | 待批准 |
| 635 | F-PAT-723 | PAT-VS | Low | renderRuleLockReport 直接插入多行法条原文，可伪造独立“现行有效”锁定行与未判定项 | 待批准 |
| 636 | F-LEG-050 | PAT-VT | Low | legal_knowledge_search 摘要把多行 query 原样嵌入，空结果仍可生成伪造命中数与效力结论行 | 已修复（PR #1304） |
| 637 | F-PAT-724 | PAT-VU | Low | 沿革加载器只按形状接受生效日，2026-02-30 可进入时点查询与 RuleLock effectiveDate | 待批准 |
| 638 | F-LEG-051 | PAT-VV | Low | 法律证据中英文 README 把证人利害关系未评估发现写成不存在的 LEGAL-EVI-GEN-007 | 已修复（PR #1304） |
| 639 | F-PAT-725 | PAT-VW | Medium | 指南节正则缺少右侧词边界，4.2A/4.2abc 被截成有效节 4.2 并由 law_verify 判为已核验 | 已修复（PR #1318） |
| 640 | F-PAT-726 | PAT-VX | Low | cnlaw 端点配置只验字符串，空地址与含换行地址可进入系统提示并伪造部署指令 | 待批准 |
| 641 | F-LEG-052 | PAT-VY | Low | SQLite 法规层级与司法解释类型直接断言闭集，BOGUS 等任意字符串穿透 search 与 getById | 已修复（PR #1304） |
| 642 | F-LEG-053 | PAT-VZ | Low | 法律证据规则把非映射 weights 静默当作未配置，标量、数组与字符串权重配置无告警失效 | 已修复（PR #1304） |
| 643 | F-LEG-054 | PAT-WA | Low | legal-knowledge 安装器在裁剪或 VACUUM 失败后遗留整份 PID 临时库，正式输出未生成也不清理 | 已修复（PR #1304） |
| 644 | F-LEG-055 | PAT-WB | Low | 内存法律检索把重复查询词重复计分，一词重复可与两个不同词命中打平并改变 limit 截断结果 | 已修复（PR #1304） |
| 645 | F-PAT-727 | PAT-WC | Medium | 完整法条正则没有右侧词边界，第22条A/第3款abc 被截成有效引用并逃避未识别 | 已修复（PR #1304、#1318） |
| 646 | F-LEG-056 | PAT-WD | Medium | 法律域正式条文正则同样缺少右侧终点，民法典第143条A/第2款abc 被截成有效引用 | 已修复（PR #1304） |
| 647 | F-LEG-057 | PAT-WE | Medium | 共享续指正则缺少右侧终点，第23条A/第3款abc 被截成有效续指并在两域逃避未识别 | 已修复（PR #1304） |
| 648 | F-LEG-058 | PAT-WF | High | 刑法第133条之一/之二被折叠成第133条并判 valid，独立修正条无法表达 | 已修复（PR #1299） |
| 649 | F-LEG-059 | PAT-WG | Medium | 法律引用第四层“目”完全未建模，第143条第一款第一目/第一项第一目被截成款/项并判 valid | 已修复（PR #1304） |
| 650 | F-LEG-060 | PAT-WH | Medium | LegalKnowledge 生产服务不向 SQLite 引擎传 logger，缺表或查询损坏被静默折成空结果 | 已修复（PR #1304） |
| 651 | F-LEG-061 | PAT-WI | Low | 法律证据引擎无资产时执行内置通用规则，却不在 getRules/getRulesByType 中暴露 | 已修复（PR #1304） |
| 652 | F-LEG-062 | PAT-WJ | Low | getRules/getRulesByType 只复制数组不隔离规则对象，读取方修改返回项会改写引擎后续评估 | 已修复（PR #1304） |
| 653 | F-DOC-055 | PAT-WK | Low | TemplateStore 先把显式变量转义再交给 Marked，HTML 链接/图片 URL 中的 & 被二次编码并改变查询值 | 待批准 |
| 654 | F-DOC-056 | PAT-WL | Low | DOCX Markdown 解析只按 LF 切行，合法 CR-only 文稿的标题、列表、表格和代码围栏全部失真 | 待批准 |
| 655 | F-DOC-057 | PAT-WM | Low | DOCX 行内解析从更长星号串切出 **，不支持的 ***x*** 与 ****x**** 丢星号并部分加粗 | 待批准 |
| 656 | F-DOC-058 | PAT-WN | Low | DOCX 行内代码只认单反引号，合法双反引号代码被降为普通文本并丢分隔符 | 待批准 |
| 657 | F-DOC-059 | PAT-WO | Low | DOCX 粗体解析不递归识别内部单反引号代码，粗体中的代码反引号原样写入 Word | 待批准 |
| 658 | F-DOC-060 | PAT-WP | Low | DOCX 单反引号代码未做 CommonMark 首尾空格归一，比 HTML 多保留空格 | 待批准 |
| 659 | F-LEG-063 | PAT-WQ | Low | 法律证据规则把纯空白 id/description 当有效规则，critical finding 携带不可对应规则的空白编号 | 已修复（PR #1304） |
| 660 | F-DOC-061 | PAT-WR | Medium | 法律与现有技术免责声明键不在选择映射内，legal-standard 全部渲染类别返回空免责声明 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 661 | F-DOC-062 | PAT-WS | Low | DOCX ATX 标题不剥离可选闭合井号序列，# Title # 在 Word 中保留井号且与 HTML 不一致 | 待批准 |
| 662 | F-DOC-063 | PAT-WT | Low | DOCX ATX 标题只接受普通空格分隔，合法 tab 分隔的 #\tTitle 被降为含井号普通段落 | 待批准 |
| 663 | F-DOC-064 | PAT-WU | Low | OfficeKit convertTo/recalculate 在 OutputStore 持久化期间忽略中止，已取消调用仍落盘并成功返回路径 | 待批准 |
| 664 | F-DOC-065 | PAT-WV | Low | DOCX 围栏缩进把 tab 当一列，四列缩进代码示例中的三个反引号被误当真实 fence 并吞掉原文 | 待批准 |
| 665 | F-DOC-066 | PAT-WW | Low | DOCX 列表解析先 trim 缩进，嵌套子列表被全部扁平化为同级项 | 待批准 |
| 666 | F-DOC-067 | PAT-WX | Low | render_doc_template 不核对 output_path 扩展名与 format，HTML 正文可成功写入 .docx 路径 | 待批准 |
| 667 | F-LEG-064 | PAT-WY | Medium | 法律 manifest 允许不同法名共用正式标题，后者覆盖别名并把全称引用核验成另一部法 | 已修复（PR #1304） |
| 668 | F-DOC-068 | PAT-WZ | Low | DOCX Markdown 非代码文本不解码字符引用，`&amp;` 与数字引用作为字面实体写入 Word | 待批准 |
| 669 | F-DOC-069 | PAT-XA | Low | DOCX 粗体分隔符不校验左右贴合规则，`** text **` 被误加粗并删掉星号 | 待批准 |
| 670 | F-DOC-070 | PAT-XB | Low | DOCX 表格分隔行语法不完整：冒号对齐行被当数据，列数与表头不匹配时又错误建表并删掉可见分隔行 | 待批准 |
| 671 | F-DOC-071 | PAT-XC | Low | DOCX 无序列表不识别 `-\titem`/`*\titem`，Word 把列表标记写成正文 | 待批准 |
| 672 | F-DOC-072 | PAT-XD | Low | DOCX 缩进围栏不剥离开启行公共缩进，`w:t` 写入多余前导空格 | 待批准 |
| 673 | F-DOC-073 | PAT-XE | Low | DOCX 列表项后的普通续行被拆成独立段落，Word 丢失列表归属 | 待批准 |
| 674 | F-DOC-074 | PAT-XF | Low | DOCX 把显式硬换行折叠为普通空格，反斜杠硬换行还泄漏反斜杠 | 待批准 |
| 675 | F-DOC-075 | PAT-XG | Low | DOCX 围栏边界用 Unicode trim，全角空格和 NBSP 被误当缩进或闭合后缀 | 待批准 |
| 676 | F-DOC-076 | PAT-XH | Medium | DOCX 文本投影递归遍历深层 XML，约 8000 层合法结构抛出原生 RangeError 而非 problems | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 677 | F-DOC-077 | PAT-XI | Medium | DOCX 文本投影同时遍历 mc:AlternateContent 的 Choice 与 Fallback，互斥正文被重复或粘连 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 678 | F-DOC-078 | PAT-XJ | Medium | DOCX 读取器按固定 `w:` 前缀匹配元素与属性，合法默认命名空间或自定义前缀文档被判为空正文 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 679 | F-DOC-079 | PAT-XK | Medium | DOCX 最终文本投影未处理 moveFrom、已删除行与段落标记，内容重复/残留且段边界错误 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 680 | F-DOC-080 | PAT-XL | Medium | DOCX 文本投影静默丢弃 `w:sym` 与专用连字符，符号或连字符消失、文本粘连甚至误报 no-text | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 681 | F-DOC-081 | PAT-XM | Medium | DOCX 投影把 `w:vanish` 隐藏文本当正文，空节被掩盖且字符预算与模型可见内容失真 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 682 | F-DOC-082 | PAT-XN | Medium | DOCX XML 部件与 ZIP UTF-8 名称用非 fatal 解码，非法或截断字节静默变成 U+FFFD 且 problems 为空 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 683 | F-DOC-083 | PAT-XO | Low | 交付门禁把 HTML 注释、属性和脚本中的禁用词当引用正文并产生误导性 anti_pattern 警告 | 待批准 |
| 684 | F-DOC-084 | PAT-XP | Low | HTML 可见文本把 head/title 元数据和未实例化 template 内容计入正文预算 | 待批准 |
| 685 | F-DOC-085 | PAT-XQ | Low | 模板 frontmatter 不接受 UTF-8 BOM，合法 BOM 模板被误报缺少 YAML 元数据 | 待批准 |
| 686 | F-DOC-086 | PAT-XR | Low | 模板 frontmatter 只归一 CRLF，CR-only 模板被误判为缺少 YAML 元数据 | 待批准 |
| 687 | F-DOC-087 | PAT-XS | Low | 模板与样式 loader 在目录枚举失败时泄漏原生 EACCES，绕过各自公开错误类型 | 待批准 |
| 688 | F-DOC-088 | PAT-XT | Low | 模板与样式资产用宽松 UTF-8 读取，非法名称字节静默变成 U+FFFD 后仍成功加载 | 待批准 |
| 689 | F-DOC-089 | PAT-XU | Low | 模板 loader 静默忽略符号链接资产，而样式 loader 会跟随链接，配置覆盖结果不一致 | 待批准 |
| 690 | F-DOC-090 | PAT-XV | Low | OfficeKit readPng/readPdf 对缺失或不可打开输出泄漏 ENOENT/EACCES，而非承诺的 invalid-output | 待批准 |
| 691 | F-DOC-091 | PAT-XW | Low | OfficeKit 对 ZIP 型 Office 转换输出只检查可读字节数，HTML 写入 .docx 目标仍被报告为成功 | 待批准 |
| 692 | F-DOC-092 | PAT-XX | Low | OfficeKit renderPng 不校验 Converter 返回的图片数量、索引与路径唯一性，超量/重复/缺口/同路径映射均通过 | 待批准 |
| 693 | F-DOC-093 | PAT-XY | Low | OfficeKit renderPng 的图片路径约束可被祖先符号链接或外部硬链接绕过，读取 scratch 外 PNG | 待批准 |
| 694 | F-DOC-094 | PAT-XZ | Low | parseTemplate 对正文执行全面 trim，首行缩进代码被截掉缩进并变成标题 | 待批准 |
| 695 | F-DOC-095 | PAT-YA | Low | 专利工作日历用宽松 UTF-8 读取，损坏字节静默污染 source 出处后仍成功加载 | 待批准 |
| 696 | F-DOC-096 | PAT-YB | Medium | 工作日历资产静默忽略 holiday/workday 等未知键，拼写错误会把节假日与调休日全部反转 | 已修复（分支 `fix/review-90d-p2-doc-remaining`；PR #1352） |
| 697 | F-LEG-065 | PAT-YC | Medium | 法律证据规则资产静默忽略未知键，severty 拼错会把 critical 规则降为 warning 且零警告 | 已修复（PR #1304） |
| 698 | F-LEG-066 | PAT-YD | Low | 法律证据规则把畸形 conditions 当缺席并静默过滤非字符串项及非字符串 legalBasis | 已修复（PR #1304） |
| 699 | F-PAT-728 | PAT-YE | Low | 费用 applyPercent 用 Math.round 实现 half-up，负数半分向零偏置造成正负金额相差一分 | 待批准 |
| 700 | F-PAT-729 | PAT-YF | Medium | 费用索引静默忽略未知键，patenttypes/reducable/reduction/tier/latePayement 拼错会扩大类型或丢失减免/年费/滞纳规则 | 待批准 |
| 701 | F-DOC-097 | PAT-YG | Low | DOCX Markdown 不解释反斜杠标点转义，Word 显示多余反斜杠且与 HTML 可见文本不同 | 待批准 |
| 702 | F-DOC-098 | PAT-YH | Low | ZIP 读取忽略加密标志，标记为加密的 STORE/DEFLATE 条目仍作为明文成功返回 | 待批准 |
| 703 | F-DOC-099 | PAT-YI | Low | DOCX 围栏代码每行写成独立段落再按固定空行投影，连续代码多出空行且零/一/多空行不可区分 | 待批准 |
| 704 | F-DOC-100 | PAT-YJ | Medium | DOCX 投影只收集正文与页眉页脚，脚注、尾注正文及引用标记被静默遗漏 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 705 | F-DOC-101 | PAT-YK | Low | DOCX 文本框内多个段落被递归 w:t 扁平拼接，并与紧邻宿主正文直接粘连 | 待批准 |
| 706 | F-DOC-102 | PAT-YL | Medium | DOCX 文本投影不识别 Office Math 的 m:oMath/m:t，公式全部消失且纯公式段落被静默丢弃 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 707 | F-DOC-103 | PAT-YM | Low | DOCX Markdown 表格强制行首竖线，省略外侧管道的合法 GFM 表格被降为段落或拆成孤立表头与数据 | 待批准 |
| 708 | F-DOC-104 | PAT-YN | Low | DOCX 标题识别不读取 styles.xml 与 basedOn 继承，自定义标题样式被投影成无层级正文 | 待批准 |
| 709 | F-DOC-105 | PAT-YO | Medium | DOCX 表格投影忽略 gridSpan/gridBefore，合并表头与跨列数据被压成错误列数并造成值归属错位 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 710 | F-DOC-106 | PAT-YP | Low | document_deliver 的 Markdown/HTML 核验用宽松 UTF-8 解码，损坏字节被替换后仍报告 checked | 待批准 |
| 711 | F-DOC-107 | PAT-YQ | Medium | DOCX 投影忽略 numPr 与 numbering.xml，Word 自动编号和项目符号被静默抹掉 | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 712 | F-DOC-108 | PAT-YR | Low | 文档交付的 HTML 可见文本只解码六个命名实体，`&copy;`/`&mdash;` 等合法字符被按源码长度计入预算 | 待批准 |
| 713 | F-DOC-109 | PAT-YS | Low | XLSX 预览忽略 workbookView.activeTab，打开时始终选中第一张可见工作表 | 待批准 |
| 714 | F-DOC-110 | PAT-YT | Low | DOCX 文本投影把 ruby 注音读音拼到正文前，重复污染原句 | 待批准 |
| 715 | F-DOC-111 | PAT-YU | Low | HTML 可见文本不按 RCDATA/raw-text 读取 textarea/xmp/plaintext，字面标签被剥离并少算预算 | 待批准 |
| 716 | F-DOC-112 | PAT-YV | Low | XLSX 预览用 fflate 按名对象解包，完全同名重复部件绕过歧义拒绝并静默择一 | 待批准 |
| 717 | F-DOC-113 | PAT-YW | Medium | HTML 注释扫描不接受 abrupt-closing 形式，后续可见占位符和禁用词被降为引用文本并绕过阻断 | 已修复（分支 `fix/review-90d-p2-doc-visible-gate`；PR #1349） |
| 718 | F-DOC-114 | PAT-YX | Low | 旧版 XLS 预览固定返回空 unsupportedFeatures，真实图表被静默省略而无提示 | 待批准 |
| 719 | F-DOC-115 | PAT-YY | Low | 模板变量定义不 trim 首尾空白，默认值与按声明名传入的值都永远无法替换占位符 | 待批准 |
| 720 | F-DOC-116 | PAT-YZ | Low | list_doc_templates 把模板元数据换行原样拼入列表，可伪造额外模板和模型指令 | 待批准 |
| 721 | F-DOC-117 | PAT-ZA | Low | document_deliver 状态报告直接嵌入路径/原因换行，模型文本可伪造“已通过”核验行 | 待批准 |
| 722 | F-LEG-067 | PAT-ZB | Low | 法律检索同分结果的内存后端按输入顺序、SQLite 按 id 排序，limit=1 时两后端返回不同首条 | 已修复（PR #1304） |
| 723 | F-LEG-068 | PAT-ZC | Low | 法律检索空字符串过滤在内存与 SQLite 口径相反，`caseType:""` 一后端全命中另一后端为零 | 已修复（PR #1304） |
| 724 | F-DOC-118 | PAT-ZD | Low | 同一文件不同路径拼写的 unreadable_ack 未规范去重，第二条原因被静默忽略且零警告 | 待批准 |
| 725 | F-DOC-119 | PAT-ZE | Low | render_doc_template 成功状态与缺变量错误直接拼接路径/变量名换行，可伪造状态或指令行 | 待批准 |
| 726 | F-DOC-120 | PAT-ZF | Low | 同一规范文件以不同格式重复声明时只保留首次拼写，`other` 在前会静默丢弃后续格式声明并跳过核验 | 待批准 |
| 727 | F-DOC-121 | PAT-ZG | Low | DOCX 写出链对未配对 UTF-16 代理项静默替换为 U+FFFD，成稿内容与输入不一致 | 待批准 |
| 728 | F-DOC-122 | PAT-ZH | Low | list_doc_templates 模型文本丢弃结构化摘要中的变量 description、模板 domain 与 version | 待批准 |
| 729 | F-LEG-069 | PAT-ZI | Low | legal_knowledge_search 静默忽略与 scope 不匹配的过滤参数和非法 asOf，调用方会把未筛选或参数错误结果误当有效检索 | 已修复（PR #1304） |
| 730 | F-LEG-070 | PAT-ZJ | Low | 法律检索分词把中英文终止标点并入词项，带标点的查询零命中并丢失多词排序权重 | 已修复（PR #1304） |
| 731 | F-LEG-071 | PAT-ZK | Low | 法律检索分词丢弃全部单字符词项，真实存在的单字中文查询在内存与 SQLite 均返回零命中 | 已修复（PR #1304） |
| 732 | F-DOC-123 | PAT-ZL | Low | XLSX 单向冻结把缺失轴写成 -1，FortuneSheet 用负下标取宽高后丢失向上或向左滚动定位 | 待批准 |
| 733 | F-DOC-124 | PAT-ZM | Low | XLSX 预览忽略 indexed 调色板颜色，索引字体与填充消失，索引边框被误画成黑色 | 待批准 |
| 734 | F-DOC-125 | PAT-ZN | Low | DOCX Markdown 不识别加号无序列表，标准列表被合并成保留字面加号的普通段落 | 待批准 |
| 735 | F-DOC-126 | PAT-ZO | Low | DOCX Markdown 完全不识别有序列表，编号步骤被合并成保留字面序号的一个普通段落 | 待批准 |
| 736 | F-DOC-127 | PAT-ZP | Low | DOCX Markdown 只识别 ATX 标题，Setext H1/H2 被输出成带等号或连字符的普通段落 | 待批准 |
| 737 | F-DOC-128 | PAT-ZQ | Low | XLSX 预览静默忽略全部非 solid 填充，渐变与图案底纹退化为无背景且无未支持提示 | 待批准 |
| 738 | F-DOC-129 | PAT-ZR | Low | HTML 数值字符引用词法与错误恢复不符浏览器：省略分号未解码、零/越界按源码计字、代理区生成孤立代理 | 待批准 |
| 739 | F-DOC-130 | PAT-ZS | Low | HTML 扫描对非 void 元素的自闭合斜线处理错误：开始标签误作空元素、`</script/>` 又无法关闭并吞掉后续可见正文 | 待批准 |
| 740 | F-DOC-131 | PAT-ZT | Low | XLSX 主题色 tint 用 RGB 线性插值代替 HSL 亮度调整，实际颜色与 Office/LibreOffice 不一致 | 待批准 |
| 741 | F-DOC-132 | PAT-ZU | Low | DOCX 标题不解析行内粗体与代码，ATX 标题中的 `**` 和反引号被原样写入 Word | 待批准 |
| 742 | F-DOC-133 | PAT-ZV | Low | XLS/XLSX 时长格式 `[h]:mm:ss` 被 FortuneSheet 格式化成空显示文本，底层数值仍在 | 待批准 |
| 743 | F-DOC-134 | PAT-ZW | Low | DOCX 行内解析缺少标准斜体与下划线强调，`*…*`、`_…_`、`__…__` 控制符原样进入正文 | 待批准 |
| 744 | F-DOC-135 | PAT-ZX | Low | DOCX Markdown 不解析行内链接，来源 URL 与方括号/圆括号语法原样进入 Word 且没有超链接关系 | 待批准 |
| 745 | F-DOC-136 | PAT-ZY | Low | XLSX 负文本旋转角度原样传给 FortuneSheet，向上旋转的单元格在预览中被重置为水平 | 待批准 |
| 746 | F-DOC-137 | PAT-ZZ | Low | XLSX 水平对齐映射不全：`centerContinuous` 折成左对齐，`shrinkToFit`/`indent`/`readingOrder` 也被无提示丢弃 | 待批准 |
| 747 | F-DOC-138 | PAT-AAA | Low | XLSX 双下划线与会计下划线全部折叠成 `un:1`，样式差异在转换阶段无提示丢失 | 待批准 |
| 748 | F-DOC-139 | PAT-AAB | Low | DOCX Markdown 把任何前导 `|` 误认成表格，缺少分隔行的普通表达式被拆列并加粗 | 待批准 |
| 749 | F-DOC-140 | PAT-AAC | Low | DOCX Markdown 不解析块级引用，连续 `>` 引文被合并为保留引用符号的普通段落 | 待批准 |
| 750 | F-DOC-141 | PAT-AAD | Low | XLSX 预览静默忽略单元格对角边框，上斜/下斜线与颜色在 borderInfo 中完全消失 | 待批准 |
| 751 | F-DOC-142 | PAT-AAE | Medium | anti_pattern 与 placeholder 在原始源码匹配，字符实体、HTML 标签/注释或 Markdown 强调拆分可把可见禁用词和占位符伪装成零 findings | 已修复（分支 `fix/review-90d-p2-doc-visible-gate`；PR #1349） |
| 752 | F-DOC-143 | PAT-AAF | Low | broken_anchor 不按 HTML 属性规则解码字符引用，编码的片段链接会漏报或错误比较锚点名 | 待批准 |
| 753 | F-DOC-144 | PAT-AAG | Low | DOCX Markdown 不解析图片语法，图片退化为字面 `![alt](path)` 且无媒体或未支持提示 | 待批准 |
| 754 | F-DOC-145 | PAT-AAH | Low | anti_pattern 裸子串误阻断“完全民事行为能力”“绝对值”等固定术语并建议错误替换 | 待批准 |
| 755 | F-DOC-146 | PAT-AAI | Low | XLSX 缺少可选 sheetFormatPr 时输出 defaultRowHeight:NaN，正常默认行高和数值契约失真 | 待批准 |
| 756 | F-DOC-147 | PAT-AAJ | Low | DOCX Markdown 不识别 thematic break，`---`/`***`/`___` 分隔符作为普通段落进入 Word | 待批准 |
| 757 | F-LEG-072 | PAT-AAK | Low | 法律检索未做 Unicode 规范/宽度/不可见格式归一，全角 `ＡＢＣ`、组合重音或含零宽字符的“合同”在双后端漏召回 | 已修复（PR #1304） |
| 758 | F-DOC-148 | PAT-AAL | Low | XLSX 字体与富文本 run 的上下标设置全部丢失，化学式和脚注标记退化为普通基线字符 | 待批准 |
| 759 | F-DOC-149 | PAT-AAM | Medium | 零宽、软连字符、方向控制与不可见分隔符可拆分阻断级禁用词与占位符，解码可见文本后仍逃过匹配 | 已修复（分支 `fix/review-90d-p2-doc-visible-gate`；PR #1349） |
| 760 | F-DOC-150 | PAT-AAN | Low | length_budget 对 Markdown 直接统计源码，粗体、标题和链接 URL 膨胀可见字数并误报超预算 | 待批准 |
| 761 | F-DOC-151 | PAT-AAO | Low | DOCX Markdown 不识别普通缩进代码块，四空格/tab 代码被去缩进并与下一行合并成普通段落 | 待批准 |
| 762 | F-DOC-152 | PAT-AAP | Low | DOCX 表格按所有正文行最大宽度扩列，超出 GFM 表头列的单元格未忽略并造成错位 | 待批准 |
| 763 | F-DOC-153 | PAT-AAQ | Low | DOCX 行内解析不处理原始 HTML 标签，`<b>`/`<br>` 等源码原样进入 Word 且无降级提示 | 待批准 |
| 764 | F-DOC-154 | PAT-AAR | Low | document_deliver 的 unreadable_ack 可登记目录，brief_ref 目录也静默通过存在性检查 | 待批准 |
| 765 | F-DOC-155 | PAT-AAS | Medium | DOCX altChunk 嵌入正文未进入投影，含禁用词或占位符的可见内容仍可被报告为 checked 且零 findings | 已修复（分支 `fix/review-90d-p2-docx-projection`；PR #1351） |
| 766 | F-LEG-073 | PAT-AAT | Low | 共享续指只认单字连词，“或者/以及”使后续全部条号漏解析并落入未识别 | 已修复（PR #1304） |
| 767 | F-DOC-156 | PAT-AAU | Low | 重复 P0 项被计为“6 项通过”，同一结果又警告缺少五项 | 待批准 |
| 768 | F-LEG-074 | PAT-AAV | Low | 未识别引文截断为前 10 种，报告却声称全文恰有“10 处”并隐藏其余项 | 已修复（PR #1304） |
| 769 | F-DOC-157 | PAT-AAW | Low | Markdown 标题下划线强调被当作 slug 字符，合法 `#emphasis` 锚点误报断链 | 待批准 |
| 770 | F-DOC-158 | PAT-AAX | Low | checkDocumentText 在显示截断前全量构造匹配对象，4 MiB 密集输入约 298 ms、83 MB 堆 | 待批准 |
| 771 | F-LEG-075 | PAT-AAY | Medium | 法条范围“第143条至第145条/第143—145条”不展开也不识别，中间或整段引用消失 | 已修复（PR #1304） |
| 772 | F-DOC-159 | PAT-AAZ | Low | 同一样式重复声明同一禁用词可给出冲突 severity 与替换建议，并重复计数 | 待批准 |
| 773 | F-DOC-160 | PAT-ABA | Low | HTML 模板不生成标题 id，门禁却把标题 slug 当已声明锚点并放行死链 | 待批准 |
| 774 | F-DOC-161 | PAT-ABB | Low | broken_anchor 不解析 Markdown 引用式链接，`[go][target]` 的坏片段链接完全漏报 | 待批准 |
| 775 | F-LEG-076 | PAT-ABC | Medium | 压缩并列条号“第143、144条/第143、144、145条”整体不可见，既漏解析也漏未识别 | 已修复（PR #1304） |
| 776 | F-DOC-162 | PAT-ABD | Low | DOCX Markdown 不解析 GFM 删除线，`~~旧表述~~` 在 Word 中保留波浪线且丢失删除语义 | 待批准 |
| 777 | F-DOC-163 | PAT-ABE | Low | DOCX Markdown 不解析 GFM 任务列表，已勾选与待办状态退化为字面 `[x]`/`[ ]` | 待批准 |
| 778 | F-DOC-164 | PAT-ABF | Low | HTML 裸 URL 自动链接吞入中文句读与后续正文，href 和链接文字同时错误 | 待批准 |
| 779 | F-DOC-165 | PAT-ABG | Medium | HTML `< code>`/`</ code>` 空格写错被误当引用标签，可见占位符从 block 降为 warn | 已修复（分支 `fix/review-90d-p2-doc-visible-gate`；PR #1349） |
| 780 | F-DOC-166 | PAT-ABH | Low | 未闭合 HTML 标签属性被 visibleText 当正文，浏览器不显示的占位符被错误阻断 | 待批准 |
| 781 | F-DOC-167 | PAT-ABI | Low | broken_anchor 忽略 HTML base，外部基准下的 `#fragment` 被误当同文档锚点 | 待批准 |
| 782 | F-DOC-168 | PAT-ABJ | Medium | DOCX 投影被当 Markdown 检查，Word 字面三反引号把可见阻断占位符降为 warn 并成功登记 | 已修复（分支 `fix/review-90d-p2-doc-visible-gate`；PR #1349） |
| 783 | F-DOC-169 | PAT-ABK | Low | HTML hidden/display:none 与关闭的 details/dialog 仍阻断登记并膨胀字数预算，违反浏览器可见文本 | 待批准 |
| 784 | F-DOC-170 | PAT-ABL | Low | DOCX 合成页眉/页脚标签与页眉文字被计入 body 字数预算，正常成品误报超限 | 待批准 |
| 785 | F-DOC-171 | PAT-ABM | Low | SVG/MathML CDATA 可见文本被 visibleText 当声明整体跳过，预算少计并误报空节 | 待批准 |
| 786 | F-DOC-172 | PAT-ABN | Low | HTML 处理指令被 visibleText 当可见正文，预算虚增、空节漏报并阻断隐藏占位符 | 待批准 |
| 787 | F-DOC-173 | PAT-ABO | Low | HTML 空/非字母结束标签被当正文，预算虚增、空节漏报并阻断隐藏占位符 | 待批准 |
| 788 | F-LEG-077 | PAT-ABP | Medium | 全角 PCT/DNA 命题漏掉主题竞争，默认 blocking mismatch 被降为 unmatched warning | 已修复（PR #1304） |
| 789 | F-LEG-078 | PAT-ABQ | Low | 公开 core/工具 options 不验证 supportThreshold，零或负阈值把无关条文判 valid 并使 blocked 变 false | 已修复（PR #1304） |
| 790 | F-PAT-730 | PAT-ABR | Medium | workflow manifest maxRetries 只验非负整数，1e20 通过校验并驱动实际无界重试循环 | 已修复（分支 `fix/review-90d-p2-pat-gates`；PR #1353） |
| 791 | F-PAT-731 | PAT-ABS | Low | prompt_char_limit 无业务上限，1e20 使 10 万字符原文完整进入模型提示词并放大费用 | 待批准 |
| 792 | F-PAT-732 | PAT-ABT | Low | 共享 callLlm 在 provider abort 后仍 resolve 时返回成功，GroundednessHandler 等 atom 忽略取消 | 待批准 |
| 793 | F-PAT-733 | PAT-ABU | Low | 共享 callLlm 解构 provider.callLLM 后裸调用丢失 this，方法型合法端口全部降级 | 待批准 |
| 794 | F-PAT-734 | PAT-ABV | Low | node-policy 正常到期的重试退避不移除 abort 监听，每次重试永久累积闭包 | 待批准 |
| 795 | F-PAT-735 | PAT-ABW | Low | LiteratureHttpClient 并发队列漏掉 microtask 间隙 abort，已取消 waiter 继续 pending 到槽位释放 | 待批准 |
| 796 | F-PAT-736 | PAT-ABX | Medium | LiteratureHttpClient GET 缓存忽略 headers，不同 x-api-key 请求复用同一响应并可跨租户泄漏 | 已修复（分支 `fix/review-90d-p2-pat-gates-b2`；PR #1354） |
| 797 | F-PAT-737 | PAT-ABY | Low | 公开 networkFetch 不校验 maxRetries/baseDelayMs/maxDelayMs，可无限重试或把负数/NaN/超大退避压成约1ms并产生 Node 警告 | 待批准 |
| 798 | F-PAT-738 | PAT-ABZ | Low | 公开 networkFetch 不校验 timeoutMs，负值禁用超时且 Infinity/溢出值被压成约1ms假超时 | 待批准 |
| 799 | F-PAT-739 | PAT-ACA | Low | OpenAlex 反转摘要接受不安全位置，相邻大整数折叠后词语互相覆盖并从摘要消失 | 待批准 |
| 800 | F-PAT-740 | PAT-ACB | Low | PatsnapChannel timeoutMs 负值/NaN/超大构造值在 fetch 前泄漏原生 RangeError | 待批准 |
| 801 | F-PAT-741 | PAT-ACC | Low | 公开 buildCniprSearchScript 不校验 pages，NaN/Infinity生成null、负数/小数生成非法页数回执 | 待批准 |
| 802 | F-PAT-742 | PAT-ACD | Low | CNIPR 检索/法律状态页面总数缺安全数值边界，超长数字变 Infinity，坏总数或 1e20/超安全页数进入结果 | 待批准 |
| 803 | F-PAT-743 | PAT-ACE | Low | PatSnap x-openapi-amount 宽松 parseInt 截断且失真，重试时还丢弃首次响应 amount，7+3 只报告3 | 待批准 |
| 804 | F-PAT-744 | PAT-ACF | Low | PatsnapChannel.pdfLinks 把空/空白/分隔符归一化结果报成 not_found，未发出请求却称源未返回 | 待批准 |
| 805 | F-PAT-745 | PAT-ACG | Medium | PatSnap/CNIPR/Google 浏览器专利 PDF 直链不受统一 URL 守卫约束，可驱动下载访问 loopback/内网 | 待批准 |
| 806 | F-PAT-746 | PAT-ACH | Low | ego CDP 捕获要求 response.url===初始 pdfUrl，合法 CDN 重定向后的 200 PDF 永远不入 seen | 待批准 |
| 807 | F-PAT-747 | PAT-ACI | Low | 交付 manifest 解析接受重复 figureNumber，与写入器不一致且消费者静默取首条绑定 | 待批准 |
| 808 | F-PAT-748 | PAT-ACJ | Low | patent_legal_status 丢弃 CNIPR 条目错误，全失败误报 empty、部分失败仍报 served 且无告警 | 待批准 |
| 809 | F-PAT-749 | PAT-ACK | Low | patent_legal_status 归一化后未去重，重复别名触发重复上游调用并可挤掉 20 条上限内的真实号码 | 待批准 |
| 810 | F-PAT-750 | PAT-ACL | Low | CniprChannel 不校验构造/逐调用 timeoutMs，负数和 NaN 变约1ms假超时并触发 Node 警告，Infinity 被静默钳到上限 | 待批准 |
| 811 | F-PAT-751 | PAT-ACM | Low | 法律状态/元数据/检索/PDF下载渲染未隔离动态换行，字段、路径、摘要、查询、错误与告警可伪造额外结果或章节 | 待批准 |
| 812 | F-PAT-752 | PAT-ACN | Medium | patent_pdf_download 模型 renderer 省略逐篇 retrievedAt、networkErrorCode 与精确 retryAfterMs，来源时间与重试诊断不可见 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 813 | F-PAT-753 | PAT-ACO | Medium | patent_metadata renderer 只展示引证数量，省略引证号/日期及优先权日、申请号等结构化信息，模型无法追溯现有技术 | 已修复（分支 `fix/review-90d-p2-pat-evidence`；PR #1356） |
| 814 | F-PAT-754 | PAT-ACP | Low | AsyncResultCache 不校验 ttlMs，负数/NaN 静默禁用缓存，Infinity/1e20 被接受并永久复用旧检索或元数据 | 待批准 |
| 815 | F-PAT-755 | PAT-ACQ | Low | parseRetryAfterHeader 秒转毫秒可溢出 Infinity 或非安全整数，downloadPdfFromUrl 输出“约 Infinitys”且 JSON retryAfterMs 变 null | 待批准 |

## 依赖与分批理由

LEG-C 的两个发现必须同批：F-LEG-018 收紧畸形数字后，F-LEG-019 必须让规范千位数字进入同一文法；否则要么继续错误接受，要么新增合法输入被全部漏掉的回归。该批同时修改法律、专利和共享续指，接受面高于其他批次，建议先实施并跑两域引用契约。

LEG-D 修多索引实例共享解析状态，属于同进程隔离问题。修复要保证每个 `LegalLawIndex` 的 manifest、法律名和解析规则相互独立；只把缓存 Promise 改成每次重新注册仍会保留并发实例的竞争。它应先用两个目录交错加载与并行加载测试锁定，再调整解析器持有方式。

LEG-E 只统一整库 loader 的读取错误类型，不影响按需索引的正确结果。异步取消必须以调用方 abort reason 结束，不能因包装 I/O 错误而破坏取消契约。

LEG-F 是专利与法律两个核验工具共用的区间归属问题。修复不能继续用字符串重搜猜测位置；解析器必须把真实候选区间传到未识别扫描，才能区分正文中同文但不同位置的引用。它应与 `LEG-C` 的数字正则改动协调验证，但两批修改点不同，可分别审批。

LEG-G 只改模型可见表格的单元编码，不改判定、处置或计数。共享 `cell` 是唯一出口，应同时覆盖两工具的命题、来源与说明文本，不能在各领域渲染器里分别补换行。

LEG-H 是证据规则资产的结构性失败关闭。部署可以明确写 `rules: []` 取消通用规则，但不能把漏字段、映射或标量误当成同样的主动清空；修复需把这个区别保留下来，避免合法自定义与损坏文件继续共用空规则集状态。

LEG-I 只处理规则身份重复，不改变规则算法或随包 YAML。重复 id 会让发现、计数与复核追踪失去唯一对应，建议按加载告警跳过后续重复项；它与 LEG-H 同读规则解析器，可分别批准、一起回归。

B3 与 LEG-B 都改变运行中配置语义，因此不与文案、测试或单模块修复混批。B3 建议下一次操作读取当前限额，已启动操作保持旧限额完成；LEG-B 建议非法字段回退默认、有效总和归一化。两项语义确认后再改代码。

LK-D 是当前唯一会静默漏掉整张已提交表或最新记录的安装数据完整性问题，应排在任何重新安装或分发新法律库之前。修复必须由 SQLite 自己读取主库和 WAL 的一致快照，不能靠同时复制 `-wal`/`-shm` 再猜恢复顺序，也不能要求调用方先关闭活跃写进程。

LK-E 只清洗持久行的 `related_laws` 数组，不改搜索或效力过滤；应与 LK-D 分开提交，因为一个是安装快照，一个是已有数据库的展示字段。

LK-A 只改变内部读取窗口和过滤方式，不改变结果集合，适合作为低行为风险的性能修复。LK-C 会扩大 SQLite 后端的多词召回，是预期行为变化，必须与 LK-A 分开验证。LK-B 只改模型说明和预期输入错误分类，可与两者独立发布。

PAT-A 应放在 PFIE 放量或依赖结构门禁之前：空字符串不是有效技术特征，解析器与一致性检查都要修。它与关键词、模型输出或候选状态隔离无关，是 PFIE 事实能否进入后续流程的前置正确性问题。

PAT-B 是 High 数据一致性发现，应在使用多宿主共享设备根或启用 managed-local 切换前处理。它与单个案件的短写锁不同，修复必须统一工作区真实身份，不能只给某一把锁补大小写处理。

PAT-C 是当前最直接的交付门禁绕过，应与 LEG-C 同时安排验证：LEG-C 修复引用识别覆盖，PAT-C 修复“未检查不能算通过”的门禁语义。只修其中一项仍会在零引用或未识别片段上留下错误放行路径。

PAT-F 是架构与正确性的共同缺口。受管成文生产路径已经把草案版本、规则与法条检查、验收、审批、交付记录和输出纳入各自的验证，但没有调用为图面返回记录准备的联合校验，也没有把 `latestReturn` 放进正式验证的输入引用。当前仓库尚无生产代码写入 `patent.figure.return`，所以现实触发面限于导入或实验案件；在启用返回写入前必须接通，否则 `draftStale` 或 `requiresDraftReview` 不会阻断成文。

PAT-G 单独处理审批配置的规范化与配对校验。它不是已有正常密钥的算法缺陷，而是错误配置应失败却形成的可预测空白密钥。修复时不能把真实密钥整体 `trim` 后另存，以免悄悄改变合法密钥的签名结果；应只拒绝空白值，并让签发、预检、受管与通用校验共享同一份解析后的签发配置。

PAT-H 处理跨案幂等命名空间。它不会读取或覆盖另一案件，操作日志的严格比较会把碰撞变成 `OPERATION_ID_CONFLICT`；风险是两个共享兼容案件只要使用了相同请求编号，就会互相阻断修订或审批，也允许已授权一方预测并占用常用编号。修复必须把案件身份放进共享路径的命令、提交与物化编号，并考虑旧编号的已提交操作重放兼容，不能只让浏览器生成更长的随机串。

PAT-I 只改文本分析得到的权利要求分类与引用诊断，不直接阻断保存或成文。当前类型只有 `independent`/`dependent` 两值，建议先把“正文存在从属引用表达”与“能否解析出有效条号”分开，保证任何明确写着“根据权利要求……”的权利要求都不会因数字范围错误变成独立权利要求；再决定是否新增引用问题类型报告反转、越界和超宽范围。该结果供模型和用户判断权利要求结构，不能把解析失败静默等同于法律上的独立。

PAT-J 是客户端编辑流程的数据丢失问题。服务端提交本身没有错误：重命名候选正确绑定已提交基础版本，问题只在界面允许把脏草稿留在恢复稿中，又在采纳另一个候选后清除它。最小修法是当草稿相对已提交正文有改动时禁止暂存重命名候选，并说明先保存正文；也可以设计同时保存正文与路径的原子候选，或把未提交内容迁移到新版本，但不能在用户不知情时删除恢复稿。

PAT-K 是纯客户端查找选区偏移，不会改正文，也不会影响 Host 保存或恢复稿。它排在低风险修复队列，适合随下一次编辑体验改动一起处理，但应使用原始文本上的正则匹配或带原文位置映射的大小写折叠，不能继续把小写副本下标直接传给原文 `setSelectionRange`。

PAT-L 是客户端晚到响应串扰。服务端采纳可能已正确提交，修复不应假装取消能回滚提交；目标是让旧组件的结果只刷新其原案件或安静结束，不能改变用户后来选择的案件、项目和文稿，也不能在新上下文中显示旧路径的提交提示。

PAT-N 只收紧随包 TRIZ 资产的启动校验：纯空白内容语义为空，应在加载时与现有多数畸形字段一样失败，不能静默生成缺少名称、说明或信号的模型可见目录。修复不应改写合法内容两端空格，当前随包资产也无需变更。

PAT-O 是文档与包入口不一致。若按建议补公开导出，只增加一个已经在内部测试使用的数据校验函数，不注册工具或改变插件运行；若维护者认为它只供内部使用，则应修正 README 并明确该能力不能由调用方复用。审批时需确认选择哪一侧。

PAT-P 只统一资产读取错误的类型和诊断，不改变合法配置或仍以同一文件内容决定的判定结果。底层 `ENOENT` / 权限错误继续保留为 `cause`，调用方据此定位路径，也能按包内错误类型拦截配置失败。

PAT-Q 涉及门禁对畸形输入的处置。当前行为由测试锁定为“过滤”，但它会让被过滤的条目在报告和 `unverified` 中同时消失。推荐整批拒绝；若产品希望保留部分结果，必须让每个被拒绝位置可见并明确报告不完整，不能继续静默缩短总数。

PAT-R 要先确认费用标准的业务口径：读取器与公开函数当前没有说明百分数只能是整数，因此建议修算术以支持有限小数并用精确十进制舍入；若官方规则确实只允许整数，则改为加载期拒绝并同步文档。两条路都不能继续让资产校验通过后由计算层报“安全整数溢出”。

PAT-S 是会话绑定与普通文件工具的并发授权窗口。修复应让锁内决策返回可判别结果并在最终放行前复核完整父子链，不能只把自动绑定改成抛错而继续遗漏父 Session 并发绑定；测试必须用屏障固定“先推断、后绑定、再恢复工具”的交错，而不是只并发两个同案调用。

PAT-U 只影响直接构造 `EgoBrowserSession` 并自定义 `pathEntries` 的调用。审批时先确定该选项是“额外目录”还是“替换默认目录”，然后让探测与 spawn 共用同一结果；当前插件配置未暴露此字段，内置部署触发面有限。

PAT-V 只修运行记录中外部键到字符串字典的构造方式，不改变运行状态机、证据摘要算法或工具参数内容。它与文档模板的 `__proto__` 变量问题根因相同，但位于独立包的持久化解析器，适合单包测试与提交。

PAT-W 修制品索引的语义校验，让损坏索引回到既有的“只读降级、写入拒绝覆盖”契约，不触碰已写入的制品正文，也不改变合法旧版与新版的摘要长度。

PAT-X 修重规划步骤身份碰撞，同时保留既有 FNV 任务记录兼容和 F-PAT-050 的重复步骤计数规则；复用判断必须同时比较哈希与规范化文本，不能把新步骤因位数碰撞当成已完成。

DOC-A 必须同时修渲染与交付检查共用的占位符表达式。只放宽模板替换而不改门禁，会继续漏过未替换内容；只扩大门禁而不让替换识别，会把本可填写的变量变成必然残留。两边应消费同一无长度断层的文法，并保持线性扫描和结果数量上限。

DOC-B 是格式间行为不一致：Markdown 与 DOCX 接受显式自有属性 `__proto__`，HTML 的转义副本却用普通对象赋值把它丢掉。修复只应更换安全映射容器，保留其他变量的 HTML 转义和自有属性语义。

DOC-C 影响会话销毁后的文件留存。输出目录权限是私有的，但生命周期承诺已经写进对外契约，且转换可能包含用户文档内容；修复应把释放与保存放进同一按所有者或全局提交队列，或发布可取消的释放代次，禁止释放完成后又有旧代次保存提交。单纯再次删除目录会与保存重试竞态，无法覆盖所有交错。

DOC-D 只超过解压预算 1 字节，通常不构成显著内存风险，但它证明上限不是严格不变量。修复应在调用 zlib 前单独拒绝 `remaining === 0` 的非零内容，并正确处理零长度条目，不能把 `maxOutputLength` 的下限 1 泄漏到总预算语义。

B2 合并两个输入兼容问题，但二者各有正反测试：脚本仍必须隔离且不读取不支持的类型；Rich 门禁仍必须拒绝真实原始 HTML，且缩进代码未编辑时必须保留原样。B1 是纯测试，可随时先行建立防线。

B14 与 B8 都涉及相对路径身份，但修复层不同：B8 先让登记在正确工作目录解析，B14 保证已经写入日志的两个不同规范身份永不因同拼写再次合并。B14 不能只调整 `seen` 的查找顺序；路径在多个身份并存时本来就是一对多，要继续兼容无身份旧记录又不把新身份串起来，必须把身份键与歧义拼写分开。

B15 是当前新发现里唯一的应用同源脚本执行路径，优先级高于其他客户端批次。修复边界在打印所用的文档准备和隔离，不应扩大到移除桌面静默导出；若复用侧栏的静态清理策略，应抽成共享能力并同时证明打印样式仍完整。真实浏览器金丝雀是合并门槛，jsdom 不能证明 about:blank 的 opener 权限。

B16 与 B15 都源于把成品 HTML 当成可信页面：B15 在可执行的同源弹窗中后果更重，B16 在空 sandbox iframe 中仍可自动联网。两项可共用静态清理/CSP 构件，却应分开审批和验证，因为 B15 要把打印变成纯静态文档，B16 只允许受限内联预览且不得发资源请求。

B17 改的是检查结论绑定的事实：核验发生时的字节版本必须进入可重放元数据。只在前端每次看到新对象就清空 baseline，会修掉“重新核验仍陈旧”，却仍无法发现重开前或系统外已经发生的改写；反过来只比较现存 stat 也仍会误报刚重新核验的版本。修复需要工具结果和 UI 同时支持核验版本，旧日志缺字段必须降级为未确认。

B18 是取消信号的适配缺口，不改变结果语义；与各业务错误处理分开实施。B19 和 B20 都在小节引用控件，B19 影响引用目标真实性，B20 只影响本地化格式，可以分别提交；B20 可在下一次语言资源整理时随低风险客户端修复落地。

PAT-BX 与 F-PAT-168 都属于未提交正文被清除，但触发点不同：F-PAT-168 是采纳一个不包含当前草稿的候选时主动 resetOnCommit；PAT-BX 只是退出编辑后在防抖窗口内重新进入，beginEditing 自己取消了 pending 写入。修复必须统一“退出编辑是否保留内存草稿”的状态机，不能只在提交路径保存草稿而继续让导航 reset。

PAT-BY 处理确认对象与可见表单不一致，和 F-PAT-170 的晚到回调不同：这里没有切换案件，Host 也正确提交了已暂存候选，问题是候选卡不展示提交值且表单仍可改动。修复应保存并显示不可变提交意图，不能靠 candidateId 或服务端事后返回路径让用户猜测。

PAT-BZ 只影响自动保存状态显示，服务端 editSequence 已保护最新正文；可与 PAT-BX 同一钩子文件分别修复和验证。PAT-CA 只增加存储失败降级，不改变正常浏览器的持久编辑身份；恢复稿写入失败时临时身份不能假装可跨刷新恢复。PAT-CB 是表单响应归属，可独立处理；PAT-CC 需要客户端和 Host 协议一起增加导出幂等身份，优先级低于防止覆盖或数据丢失的批次。

PAT-CD 不改 Host 协议：Host 已按 requestId 重放并拒绝复用给不同请求，缺口在客户端每次重试重新生成身份。修复必须区分业务终态与 TIMEOUT/NETWORK 的未知结果，并让请求指纹变化才旋转身份；仅提示用户再点一次会继续绕过现有保护。

PAT-CE 与 PAT-CF 都是辅助读取把失败压成无数据，但影响面不同：版本列表错误会让历史导航和并排比较整个消失，需要保留主图同时显示独立错误/重试；段落错误只影响当前问题的定位证据，需要把未找到与请求失败分开。两项可在数据 hooks 统一采用显式 load state，但分别验证 UI。

PAT-CG 是异常 PDIR-S 的客户端降级，不改变 Host 或图面几何；修复须保证每个部件恰出现一次，而不是只为有根树添环检测。PAT-CH 是纯定位框计算，应与可选锚点共享 visible 规则，不能把遮挡/未评估点用于视觉高亮。PAT-CI 只修注释与 API 契约，运行时不改；建议与 PAT-CD 同批审查，因为错误契约正是受控写权限容易被误解的地方。

PAT-CJ 要先建立提交后的结果协议，再谈重试细节：发布前取消可以中止，发布后只能报告已提交及物化状态。只删除 AbortError 分支仍会让制品摘要读取失败变成 rejected，也会继续把普通物化失败静默成完全成功，三条出口必须一起修。它与 PAT-CD 配合后，客户端才能在结果未知时复用 requestId 并查询同一提交。

PAT-CK 不改已有审批提交门禁，但版本复核目前把“调用方声称的摘要匹配”命名为 valid。修复需把 binding、existence 与 signature verification 分开，并使用配置的签发方/公钥或受管提交存储验证真实信封；没有验证器时不能靠调用方补摘要获得 confirmed。若短期不扩协议，至少改名成 unverified-binding，避免下游误用。

PAT-CL 只修失败分类与用户提示，不改变写入门禁；最省风险的实现是让 managed writer 复用读取路径已经建立的 PatentCaseProtocolError 映射和 details.patentCaseCode，删除两套逐渐漂移的兜底。它可与客户端 PAT-CD 的表驱动错误测试一起验证。

PAT-CM 是当前文档域新的 High 文件边界问题，应优先于一般格式/文案修复。修复要同时约束真实路径、文件类型与字节预算，并把越界路径作为输入错误关闭；仅做字符串前缀检查或读取失败后继续把路径交给 Chrome 仍会留下符号链接与资源加载窗口。

PAT-CN 要建立跨 HTML/PDF 的交付代次或可回滚发布，不能只交换两次 writeFileAtomic 的先后顺序；那样只会把混配方向反过来。故障注入必须覆盖两次发布和旧 PDF 清理之间每一处中断。PAT-CO 需要草案/模板显式提供权项类型，不能靠标题或首列文字猜独立状态；修复后应同时消除从属误报和独权漏报。

PAT-CP 是普通文件验证与读取分离造成的竞态，应让同一 descriptor 承担 fstat、限长读取、hash 和 HTML 解析；只再次 stat 仍无法绑定 hash 与实际检查字节。PAT-CQ 是低影响副作用清理，可推迟到渲染器输入验证整理时处理，不影响 PAT-CM/CN 的安全与一致性优先级。

PAT-CR 与 PAT-CS 都导致“合法结果被候选上限截掉”，但修复位置不同：FTS 问题要在 SQL 中对每文档取最优 chunk 后再 LIMIT；效力问题要让 SQL 的可验证日期规则与 JS 判定一致或在分页后继续补足。两者应共享高排名噪声/长文档占满窗口的回归形状，但不能只把 N 倍系数调大。

PAT-CT 同时删除未使用别名逻辑和普通对象原型查找，应让两个入口走同一实现；PAT-CU 是同一适配器的总预算计数。两项可一起修改适配器但分别测试，避免删掉别名后仍在每个别名上各用完整 limit，造成新的倍数放大。

PAT-CV 只影响本地 wiki 数据目录的扫描稳健性与边界，可采用祖先真实路径集合并保留非循环别名；是否需要拒绝根外链接要在修复时明确。PAT-CW 是安装发布顺序，应把组件验证前移到临时库；不能靠失败后第二次原子替换掩盖第一次已破坏旧库。PAT-CX 与已有数据库 generation token 相关，应统一文件身份采样规则，避免两处各自 stat 推断代次。

PAT-CY 只调整 `updateTask` 的验证顺序和复用方式，不改变质量门评分或任务状态机。上限必须约束“最终会保存的值”，否则禁止普通超限、允许打回超限仍会绕过配置。PAT-CZ 要把邮箱交付从时间戳推测升级为带所有权的租约；只让 claim 检查未到期会阻止立即重领，却不能让晚到的旧 settle 识别后继 claim，因此 claim token 与条件结算必须同批。PAT-DA 只统一路径解析，沿用现有绝对/相对规则即可；修复后要证明默认解析出的绝对 stateDir 真正保护 `list_agents` 与通用 `send_message` 两个入口，不能只过滤展示结果。

PAT-DB 是成对产物发布一致性，不能靠再次原子写 JSON 或失败后恢复解决两个成功调用交叉写；需要跨进程串行化或代次目录。PAT-DC 是实际分配发生在限制判断之前，优先于一般格式修复；只缩小某个公开限额仍会留下其他整文件读取入口，应统一有界读取与真实解压计数。PAT-DD 与 PAT-DC 同属文件读取，但前者是检查与使用分离的身份竞态，必须绑定同一描述符；把 lstat 再调用一次仍然存在第二次替换窗口。

PAT-DE 不能用再加几个内联属性特判掩盖，因为浏览器对 `<style>`、class 与 `tspan` 的级联决定实际可见性。建议复用渲染侧 SVG 事实来源或浏览器结果；无法完整解释的样式必须判为未评估。该修复只提高图号证据真实性，不改文档承载图号的既定模式。

PAT-DF 应抽取案级复核结果的唯一归一化入口，避免成文前和最终验收各自解释 `consistent`。修复不能只在返回列表前追加错误文本而遗漏稳定 code；测试必须让两个公开验证路径消费同一反例，证明结果一致。

PAT-DG 的缓存只能用于筛选候选，不能用于授权持久绑定。修复应把最终读取与身份核对绑定在同一打开句柄上；仅将缓存改为清空或加入 mtime 比较，仍会留下时间戳精度与检查后替换窗口。

PAT-DH 要让明确负向事实优先于未知元数据；不能把 `unknown` 简单替换为冲突，否则会把普通非同步目录也阻断。组合状态表需同时约束下载、上传与传输路径消费者。

PAT-DI 与 PAT-DG 都说明“先检查路径/缓存、后按路径使用”不安全，但修复点不同：PAT-DI 必须让父目录身份贯穿创建与读取，PAT-DG 必须重新读取字节摘要。只增加一次 realpath 或只清除缓存都不能关闭另一条窗口。

PAT-DJ 属于共享案件包读取预算，不能用调用方自行截断替代。预算须在对象写入、记录写入、快照扫描与同步适配器读取四个入口共同执行，并保持总量计数在遇到单文件超限时立即停止。

PAT-DK 是明确的权限能力错配，应先修于一般导出格式问题。新增导出根或独立 capability 时必须让服务端路径授权成为唯一入口，不能依赖调用方选择“安全路径”。

B21 只改客户端不可信归档读取预算，不影响合法工作簿。修复必须在工作线程同步解析入口引用同一累计预算，不能仅依赖外围 timeout 或最终单元格数。

B22 要区分聊天内容与离线文档预览的图片策略，不能在共享 primitive 中全局禁网而破坏已有聊天图片功能。文档预览应默认不产生远程请求，并把显式加载作为用户可见决定。

B23 属低风险字节保真，应与 reconcile/proof 一起修：proof 比较规范化文本，不会发现 EOL 被换到另一条重复行，因此需要新增身份与原始终止符的专门断言。

B24 只修运行配置代次，不改变阈值语义。若 controller 改为 getter，UI gate 与保存 gate 仍须指向同一配置源。

PAT-DL 是验收摘要层与记录层的集合一致性，不得依赖调用方保证。修复需在 core 统一入口证明映射，再让链与工具消费者复用该已证明视图。

`PAT-WZ` 与 DOCX 读取侧的 XML 解码分开处理：解码只作用于 Markdown 的非代码文本，必须在解析阶段完成；`options.title`、免责声明等直接传入的普通字符串保持字面值，交给现有 XML 转义只转义一次。代码片段中的实体也必须继续保持字面值。

`PAT-XA` 处理分隔符两侧字符的语义，不能通过裁剪内容规避；`PAT-XB` 同时需要表格模型和 OOXML 版式输出；`PAT-XC` 与列表缩进同属列宽计算但只决定标记后分隔。三项可与相同模块的旧账合并排期，但回归测试须分别证明非法粗体边界保真、合法对齐分隔行不成为数据、tab 分隔列表不退化。

`PAT-XD`/`PAT-XG` 与 PAT-WV 共用围栏列宽和 ASCII 边界 helper，但分别证明内容反缩进与 Unicode 空白不被当语法；`PAT-XE` 要与 PAT-WW 的嵌套层级分开保存活动容器和横向层级；`PAT-XF` 需要段内 break 节点，不应顺带改变文档化的普通软换行策略。

`PAT-XH` 是当前文档域新的不可信输入稳健性问题，应优先于一般 Markdown 显示修复。必须同时替换 `collectLines`、`elementsText` 与 `collectParagraphTexts` 的递归，保留文档顺序并用真实压缩小包验证；只在最外层捕获 `RangeError` 会掩盖实现错误，也修不了段落内部入口。

`PAT-XI` 是正文内容真实性问题，须与 PAT-QW 的附图分支选择遵循同一 Markup Compatibility 规则；只过滤名为 `mc:AlternateContent` 的固定前缀仍不完整，必须按命名空间 URI 识别并保证元素内互斥 run 也只投影一支。

`PAT-XJ` 是 XML/OOXML 命名空间的共同基础，宜先于 PAT-XI 落地：标记选择与 Choice Requires 判断都需要稳定的 URI/localName，若仍按 qname 字符串扫描，会继续出现合法文档空读和兼容分支选择错误。

`PAT-XK` 固定“接受全部修订”的只读口径，需同时处理行内 moveFrom 包装和段落/表格行属性标记；不能把重复文本简单去重，因为真实相邻重复段落必须保留，只能依据修订结构移除已移走的源。

`PAT-XL` 负责可见符号内容，需在 PAT-XJ 的命名空间模型和 PAT-XK 的最终视图之上处理 `w:sym`；无法可靠映射的字体码位必须显式报告投影缺口，不能用私有使用区字符或静默删除伪装成功。

`PAT-XM` 决定默认投影是 Word 常规视图而非 XML 原文集合，需解析样式继承后的 `w:vanish`；若保留搜索用的原始文本模式，必须显式选择，不能继续让交付门禁把隐藏文本当可见正文。

`PAT-XN` 是解码阶段的完整性问题，应早于 `PAT-XJ` 的命名空间解析和 `PAT-XM` 的样式求值：坏 UTF-8 必须先形成稳定读取问题，不能让替换字符继续参与结构、可见文本或预算判断。

`PAT-XO` 只纠正禁用词扫描的范围分类，必须保留可见 `code/pre/kbd/samp` 的引用降级和占位符现有策略；不能为了消掉属性误报而让正文 block 词也失去阻断。

`PAT-XP` 修正 HTML 可见正文的错误包含，需避免用全局删除 `title` 的简单规则破坏 fragment/SVG 上下文；标准 renderer 的 head/title 与惰性 template 必须使用真实成品回归。

`PAT-XQ` 只处理模板资产入口的 UTF-8 BOM 签名，不能顺手裁剪正文内部 FEFF 或普通前导空白；加载器与直接解析入口应共享同一归一行为。

`PAT-XR` 与 PAT-XQ 可共用一个资产文本归一 helper：先处理 BOM，再统一 CRLF/CR/LF；必须覆盖 frontmatter 与正文，不能只修 fence 检测。

`PAT-XS` 只补目录枚举的错误归属，不能吞掉部分不可读资产继续加载；模板递归与样式平面目录分别包装，保留底层 cause 和失败路径。

`PAT-XT` 在资产单文件读取边界先做严格 UTF-8 解码，再执行 PAT-XQ/PAT-XR 的 BOM/EOL 归一；不能把解码错误混成 YAML 语法错误或允许替换名称参与覆盖。

`PAT-XU` 是链接资产策略，不应与 PAT-XS 的目录枚举错误混淆：先决定链接是否受支持及根边界，再让模板与样式采用同一规则，禁止模板静默过滤。

`PAT-XV` 影响直接输出读取函数的错误边界，provider 当前已有外层包装；可按低优先级与 PAT-KD/PAT-KE 的 PNG/PDF 完整性修复同批处理，但必须先保留取消 reason 并确保 descriptor 始终关闭。

`PAT-XW` 为各 Office 输出格式补足身份验证；OOXML/ODF 需要安全有界 ZIP 检查，不能只测 `%PK` 魔数，也不能为了检查格式绕过压缩和条目预算。

`PAT-XX` 在读取图片文件前复核数量与索引，应与 PAT-KD/PAT-KE 的 PNG 完整性修复同批验证；页总数不等于本次图片数，不能错误要求 pageCount 等于 maxImages。

`PAT-XY` 是图片路径身份约束，必须基于真实目录句柄/realpath而非 `relative` 字符串；可与 PAT-XX 同批实现，但两者测试独立，不能因子数组长度校验通过而忽略祖先链接。

`PAT-XZ` 只去除 frontmatter 分隔符引入的边界换行，不能 trim Markdown 的水平空白；与 PAT-XQ/PAT-XR 的资产文本归一需明确分层，EOL 统一保留缩进与尾随硬换行。

`PAT-YA` 对工作日历资产执行严格 UTF-8 解码，失败必须是 `WorkCalendarError` 而不是替换字符；与 PAT-XT 采用同一编码原则但保留该包自己的错误类型和路径诊断。

`PAT-YB` 是当前期限域新的 Medium 资产校验问题，应优先于一般报告修复；未知键不能与合法省略混为一谈，错误须定位年度对象路径并阻止整个日历生效。

`PAT-YC` 是法律证据规则资产的封闭 schema 问题，必须区分合法别名、真正缺省值与近似拼写；含拼错字段的 critical 规则不能被当作缺省 warning 执行。

`PAT-YD` 是同一规则资产的字段类型校验，不应与 PAT-YC 的未知键混淆；它当前只丢声明性 conditions 元数据，不改可执行 check，仍需拒绝标量与混合坏项并保留合法数组。

`PAT-YE` 只修金额舍入对称性或明确拒绝负数，必须与 PAT-QP（F-PAT-176）的小数百分比有理数算法协调；不要为了修舍入重新引入乘法中间溢出。

`PAT-YF` 是费用资产的封闭 schema，应在加载期拒绝未知键并定位嵌套路径；不能把拼错后的 null/缺失当作合法的“全类型适用/未登记减缴范围”。

`PAT-YG` 是行内转义词法，需与表格管道奇偶和硬换行反斜杠共享状态；不能靠全局 replace 删除反斜杠，也不能在代码 span/围栏内解释转义。

`PAT-YH` 是加密策略失败关闭，与 PAT-RF 的双目录一致性互补：两处 flags 一致声明加密时也必须在解压前拒绝；真实密文未被本探针解密，不应把此项升级成保密性绕过。

`PAT-YI` 要同时修改代码块的数据模型、OOXML 写出与文本投影，单改 `extractDocxText` 的段落连接符会把普通段落分隔一起改坏；应与 PAT-RG 的 `w:br` 支持同批设计并独立测试。

`PAT-YJ` 面向外部 Word 文书内容完整性，修复时要按关系和正文引用筛选脚注/尾注，不能把 `word/footnotes.xml` 中的分隔符或孤立注释全部追加进模型上下文；与 PAT-JY 共享关系解析能力。

`PAT-YK` 应在 PAT-XI 选出唯一有效分支后处理文本框嵌套段落，不能把当前输出中的第二份文本误当作纯 Choice/Fallback 重复问题；它与 PAT-RG 的段内换行、PAT-XJ 的命名空间解析需共用有效树。

`PAT-YL` 要按结构化数学节点线性化 OMML，不能简单把所有 `m:t` 拼起来丢掉分数/上下标关系；它与 PAT-XL 的符号字体映射、PAT-XJ 的命名空间解析和 PAT-XI 的有效分支组合，但对复杂结构宁可报告未支持也不得静默清空。

`PAT-YM` 要按 GFM 的“合法表头紧跟列数匹配的分隔行”识别表格，外侧竖线逐行可选；需与 PAT-KB 的转义管道奇偶、PAT-XB 的冒号对齐共享词法，不能只放宽 `startsWith('|')` 而把普通含管道段落误吞成表格。

`PAT-YN` 需要解析 OPC styles 关系和 `basedOn` 有效值，循环或缺失引用须可诊断；与 PAT-XM 的 run 隐藏继承共享样式解析基础，但输出目标是段落标题层级。

`PAT-YO` 的验收不变量是逻辑列坐标而非物理 `<w:tc>` 数：横向 span 必须占位、gridBefore/After 必须补列、纵向合并需保留起始关系；与 PAT-RL 的控件单元格遍历组合，但保持复杂合并可诊断。

`PAT-YP` 必须让编码失败进入既有 unreadable reason 与 ack 流程，不能以 replacement character 继续 running checks；若 HTML 扩展 charset，先严格定义支持集，首选与写入契约一致的 fatal UTF-8。

`PAT-YQ` 需要计数器和编号定义状态，不能只读取当前段落的 numId 文本；须覆盖 startOverride、重新起号、多级回退、样式继承与缺失定义诊断，并与 PAT-YN 的样式解析共享结果。

`PAT-YR` 是标准命名实体表覆盖问题，优先使用维护中的解码器；与 PAT-QG 的无原型查表组合，但不能仅把六项表改成 Map 就宣称 HTML 命名引用已完整。

`PAT-YS` 要按 workbook 原始 sheet 顺序解析 activeTab，并处理 chartsheet/隐藏表占位与确定性回退；不能把 FortuneSheet 过滤后的 index 直接当 OOXML 索引。

`PAT-YT` 的默认正文只取 rubyBase；若产品还要读音检索，必须独立注释字段或明确语法，不能通过递归 `w:t` 把 rt 与正文拼接。

`PAT-YU` 要在 HTML 词法器进入 RCDATA 状态，而不是对剥离后的字符串特判；需与 PAT-YR 的实体解码分层，不能把 textarea 内容继续按普通标签扫描。

`PAT-YV` 必须在 fflate 合成为对象之前保留并检查每一条 ZIP 名称，完全同名与大小写变体走同一拒绝路径；不要只改 `parts` Map 构造器，因为那时重名已被覆盖。

`PAT-YW` 是阻断门禁问题：注释关闭规则错误会把后续可见内容整体降级为 quoted/markup，`visibleText` 与范围扫描必须共用浏览器一致词法；修复优先级高于纯计数偏差。

`PAT-YX` 要在 BIFF 层识别图表/绘图或可靠保守降级，不能继续对 XLS 硬编码空提示；需避免把单元格样式误报成图形内容。

`PAT-YY` 应把规范变量名统一到声明、默认值、传入键与占位符；规范后重名必须拒绝，且工具入口 key 若参与替换需采用同一 trim 规则。

`PAT-YZ` 的模型文本编码要与结构化 summary 一一对应，动态换行绝不能再造顶层模板条目或指令；优先输出 JSON 或全字段单行安全编码。

`PAT-ZA` 要保证每个 check 在模型文本中只有一个真实状态行，所有 path/reason/ack/warnings 走同一单行或 JSON 编码；结构化 presentation meta 不应被改写。

`PAT-ZB` 需要共享同分决胜规则并用领域 id 显式排序，不能依赖记录数组顺序；不要拿内存计数与 BM25 数值直接横比。 指导性案例的 `findRowsLikeAny` 多列 LIKE 查询当前没有 `ORDER BY`，修复时必须接入同一决胜键。

`PAT-ZC` 要先把可选过滤选项规范化为同一语义再分别构造 SQL 与内存条件；重点选择空串等价未过滤或显式拒绝，不能两种解释共用。

`PAT-ZD` 要在规范 identity 分组后处理同文件多条 ack：同原因可记录折叠，不同原因须可见冲突或拒绝，不能依赖 `find` 取首条。

`PAT-ZE` 要编码全部状态元数据与 residual/warnings 名称，只有正文区保留原文；每个物理状态行必须来自代码生成标签。

`PAT-ZF` 优先把同身份不同格式声明视为冲突并拒绝，至少要按最严格 reader 检查且顺序无关；不能在规范去重后丢弃另一种格式的检查要求。

`PAT-ZG` 在写 XML 前拒绝未配对代理项并定位输入，不得交给 TextEncoder 替换或静默 toWellFormed；合法代理对保持逐字一致。

`PAT-ZH` 要把变量 description、模板 domain 与 version 一并纳入模型内容并与 PAT-YZ 的单行编码组合，结构化 summary 保持原文；更新只看部分字段的旧预期。

`PAT-ZI` 要在调用引擎前校验 scope 与过滤器组合，拒绝或显式报告 ignoredFilters；不能让跨类别字段静默消失。

`PAT-ZJ` 要让句末问号、叹号、句点等终止标点成为词项边界，同时保留小数、日期、案号和有语义内部标点；内存评分与 SQLite LIKE 须共用归一规则，并用召回、同分与 limit 截断测试锁定。

`PAT-ZK` 要把 trigram 的 3-rune 下限与 LIKE 的最小词项长度分开，允许有语义的单字中文经 LIKE 命中；若产品不支持则工具和三个引擎必须明确报查询过短，不能伪装成零命中。

`PAT-ZL` 要按冻结类型为非参与轴写入有效非负焦点，避免 FortuneSheet 把 `-1` 当真实数组下标；直接验证转换后的范围和真实滚动定位结果。

`PAT-ZM` 要解析默认与自定义 indexedColors 并统一用于字体、填充和边框，保留 tint 与 64/65 自动色语义；不能用黑色兜底掩盖有效索引色。

`PAT-ZN` 要把 `+` 与 `-`/`*` 纳入同一无序列表标记解析并与空白分隔修复共用规则，确保 HTML 与 DOCX 的列表项一一对应。

`PAT-ZO` 要解析 CommonMark 有序标记并保留每条边界及序号，不能把小数的版本正文误判成列表；DOCX 至少逐项缩进输出，进一步可接 Word numbering。

`PAT-ZP` 要在块级识别紧邻段落的 Setext `=`/`-` underline 并映射到现有 H1/H2 写出，区分单独分隔线、围栏与普通文本，不能把 underline 泄露进标题。

`PAT-ZQ` 要明确全部非 solid 填充策略：渐变映射角度/路径/色标，图案映射 pattern/fg/bg，无法表达则加入可见 unsupportedFeatures；不能把渐变或 hatched pattern 静默当无背景。

`PAT-ZR` 要按 WHATWG 处理可选分号、最长数字串、零码点/代理区/越界恢复为 U+FFFD，并与命名实体共用维护中的解码器；预算须按浏览器实际可见字符计。

`PAT-ZS` 只对 HTML void 元素承认开始标签自闭合；pre/code/kbd/samp/script/style 的 `/>` 仍须打开内容范围，结束标签也须识别 `</script/>` 等浏览器容错形态，并与 Chrome DOM 对拍级别、行号、空章节和预算。

`PAT-ZT` 要在 HSL 亮度空间应用正负 tint 再回转 RGB，并用真实办公软件渲染颜色替换当前线性插值预期；覆盖字体、填充、边框与索引色组合。

`PAT-ZU` 要让 heading 块携带 parseInline runs 并由 headingXml 合并标题默认样式与行内 bold/code；直接 options.title 仍按纯文本处理，不能把控制符写入标题。

`PAT-ZV` 要让共享 formatCell 支持 elapsed-time 方括号格式并保留超过 24 小时语义，或至少回退显示与告警；不能把格式化器 undefined 变成静默空白，XLS/XLSX 同步覆盖。

`PAT-ZW` 要为 run 增加 italic 并用同一 delimiter-run 词法处理星号与下划线强调，保留 code/转义/词内规则；优先映射成熟解析器，覆盖斜粗体组合与 OOXML i/iCs。

`PAT-ZX` 要为链接增加显式行内节点并在 DOCX 生成 w:hyperlink 与外部关系，遵循既有 URL scheme 允许表；危险目标降级为 label，不能把图片需求混入同一修复。 修复范围还必须覆盖 angle/literal autolink 与 reference-style link，reference definition 不能在 Word 正文中泄漏。

`PAT-ZY` 要把 ExcelJS 的负角度转换成 FortuneSheet 接受的等价 rt（例如加 180），验证 -90..90 边界及 vertical/正角度回归，并用真实绘制结果确认向上旋转。

`PAT-ZZ` 要逐值映射中心连续/两端/填充等水平对齐，不能默认折叠成 left；无法表达的枚举须可见降级，并用 LibreOffice 对拍。

并在同一对齐映射器处理 shrinkToFit、indent、RTL readingOrder；FortuneSheet 不支持的语义须给出可见 unsupported，不得静默丢属性。

`PAT-AAA` 要逐值映射 double/singleAccounting/doubleAccounting 或显式报告 FortuneSheet 无法表达；覆盖普通与富文本 run，不能把所有非 none 枚举静默写成 un:1。

`PAT-AAB` 要延迟确认表格：只有表头后紧跟列数匹配的 GFM delimiter row 才提交 table/w:tbl；无分隔行的竖线文本回退普通段落，并与去外侧管道、转义/代码词法共享解析。

`PAT-AAC` 要增加引用容器并递归解析内部块，DOCX 消费 > 并保留缩进/样式与多段边界；优先复用成熟 block parser，不能只拼普通段落。

`PAT-AAD` 要映射 diagonal up/down/both、线型与颜色，或在无法表达时加入可见 unsupportedFeatures；不能只输出四边框并静默丢掉可见斜线。

`PAT-AAE` 要让 anti_pattern 与 placeholder 扫描解码后可见文本（含跨标签/注释节点拼接）并回映源码行号，保留引用 warn 与注释/属性/script 忽略；不能只在原串全局解码后搜。 Markdown raw HTML 注释也必须作为非可见范围忽略，不能把注释内占位符报成 block。

`PAT-AAF` 要先按 HTML 属性上下文解码一次 href/src/id/name，再做片段分类、百分号解码与锚点比较；`&amp;#35;` 不得二次解释为片段，detail 显示真实片段。 还必须按 URL 解析规则裁剪属性值边缘 ASCII 空白/C0，`href=" #missing "` 不能漏过。 URL 规范化还要移除片段任意位置的 ASCII tab/CR/LF，不能只做 trim。

`PAT-AAG` 要给图片独立 AST/受限资源解析与 DOCX media relationship，或至少显示 alt 和稳定 unsupported；不能与链接共用外链，也不能让 `![alt](path)` 原样作为 Word 正文。

`PAT-AAH` 要给中文禁用词可配置的词边界/术语豁免，不能裸子串误伤法定词；仍须基于 PAT-AAE 的可见文本并保留真正夸大结论的阻断。

`PAT-AAI` 要对可选 defaultRowHeight 做缺席/非法区分与有限正数校验，缺席采用明确20px默认，不能乘法产出 NaN 或依赖 FortuneSheet 的19px偶然回退。

`PAT-AAJ` 要按 CommonMark 优先级识别 thematic break 并映射为 DOCX 分隔段/边框，与 Setext、列表和围栏共享规则；不能把标记作为普通文字。

`PAT-AAK` 要为法律查询与索引比较统一 NFKC/宽度折叠，内存、SQLite LIKE/FTS 与 court 过滤同口径；保留原始展示文本，避免过度折叠语义符号。

查询规范还须去除明确的零宽/Default_Ignorable 格式字符后再匹配并同步影子列，普通空白和有语义格式符保留；测试 U+200B/U+2060/U+00AD。

`PAT-AAL` 要为 XLSX 整格字体和富文本 run 映射 superscript/subscript 或在无法表达时给可见提示；不得删除 vertAlign 后假装完整，也不用字符集不完整的 Unicode 上标替换原文。

`PAT-AAM` 要建立匹配骨架并保留原文偏移，从比较副本移除明确的零宽/默认 ignorable 字符；展示文本不改，普通空白与有语言语义的格式符需按明确策略处理。

`PAT-AAN` 要让 Markdown 预算先投影成可见正文，排除装饰符、链接目标和围栏标记，保留代码/alt 等可见字符；与等价 HTML 可见字数对拍，不能靠正则删字符近似。 同一投影也必须供 `empty_section` 使用，只有链接定义、空引用或分隔符的标题不能因源码非空而逃过空节诊断。

`PAT-AAO` 要按 CommonMark 列宽识别四空格/tab indented code，去掉规定缩进后逐行输出等宽代码块并保留内部空白；与 PAT-KA、F-DOC-065/094 的 trim/列宽规则共享。

`PAT-AAP` 要在分隔行确认时固定 table columnCount，正文不足补空、超出按 GFM 忽略或所有格式一致显式告警；tableXml不得再按最大正文行扩列。

`PAT-AAQ` 要按明确 raw HTML 子集把安全行内标签映射为 run/换行，未知/块级/脚本按策略降级并告警；不能正则粗暴删标签或误伤 `< 5` 与代码字面量。

`PAT-AAR` 要在进入 `unreadable_ack` 前把交付目标限定为解析后的普通文件；目录、FIFO、设备与指向目录的符号链接必须稳定拒绝，不能因错误文案提示 ack 就进入 `registered`。保留真正普通文件因权限、损坏、投影不完整或部署预算而 unreadable 的既有分类，并让目标预检与 `resolveUnreadableReports` 共用文件类型结论。 同一普通文件判定也要用于 `briefReferenceWarnings`：目录等非普通 brief 必须产生非阻断警告，不能只凭 `stat` 非空就视为有效。

`PAT-AAS` 要按主文档关系投影 `w:altChunk` 指向的包内替代格式正文，复用共享可见文本规则处理 HTML/RTF/纯文本；缺失、外部或损坏目标必须产生稳定 `DocxProblem`，不能让可见禁用词和占位符藏在 `problems:[]` 的 DOCX 后仍被交付门禁标成 `checked`。

`PAT-AAT` 要把两域共享续指的连接词扩展为明确的长优先集合，让“或者/以及”等合法并列引用完整进入 findings；单个畸形片段不得中止其后的合法 `、第N条`，同时保留句号、新法名和收窄层级的边界。

`PAT-AAU` 要在解析 P0 自述时拒绝或规范化重复 id，让结果数组、模型可见计数和警告共享同一唯一集合；未知项不得计作通过，正常六个唯一 id 的兼容行为保持不变。 扩展探针已确认五个未知自定义 id 仍被计入“6 项通过”，实现必须只统计清单内唯一已知项或直接拒绝未知项。 `gate.p1` 重复三项也会显示为“P1 3 项”，需共享去重/显式重复策略。

`PAT-AAV` 要把未识别引文的扫描总数、不同种类数和展示截断分开；报告必须让未列出的剩余项可见，不能用截断后的数组长度声称全文恰好只有 10 处。

`PAT-AAW` 要用真实 Markdown inline token 投影标题可见文本，只移除非字面强调分隔符；必须同时修复 `_em_`/`__strong__` 锚点误报和保留 `foo_bar`、转义、代码中的下划线。

`PAT-AAX` 要让确定性检查流式消费正则命中，仅在显示上限内创建草稿元数据；精确计数不能以先保存全部 `matches` 对象为代价，普通与密集输入的 findings、顺序和计数须保持不变。

`PAT-AAY` 要显式解析并限制法条起止范围，将合法升序成员逐个纳入核验；降序、畸形或紧凑未支持形态必须稳定进入未识别，不能让中间条文或整段范围静默消失。

`PAT-AAZ` 要在样式加载时拒绝或按明确规则合并重复 anti-pattern 词身份，按检查器相同的大小写口径处理；同一词不能同时下发冲突严重度/替换建议或产生重复 findings。 还必须拒绝 `word` 与 `replace` 规范化后相同的自替换，避免门禁建议“禁用词改用它自己”。

`PAT-ABA` 要让 HTML 渲染与锚点检查共享标题 slugger，在成品标题上输出可跳转的唯一 `id` 并保留显式锚点；不能继续检查一个实际不存在的目标。 覆盖范围包括 `renderHtml` 由 metadata title 手工注入的 H1，不能只注册 Marked heading renderer。

`PAT-ABB` 要用 CommonMark 解析后的引用式 link/image 目标做 broken_anchor，不能只匹配 `](#…)`；未定义/未使用的 reference 不得误报，定义块也不得冒充空节正文。

`PAT-ABC` 要解析共享 `第/条` 的离散条号压缩枚举并与展开列举产生相同身份集合；空项、缺尾或畸形列表必须稳定进入未识别，整段引用不能静默消失。

`PAT-ABD` 要为 GFM 删除线增加独立 strike run 并写出 OOXML 删除属性，正确处理转义、代码字面、未配对和与粗体/代码组合；不能把波浪线控制符当正文。

`PAT-ABE` 要把任务列表的 checked/unchecked 状态纳入 listItem 模型并输出可辨识复选框或 Word 控件；仅识别合法列表项开头，转义、代码和普通 `[x]` 文本保持字面。

`PAT-ABF` 要让 GFM 裸 URL 自动链接在 Unicode/中文句读与全角空白处终止，完整保留句外正文；只校正自动链接，不改显式链接目标或合法 IDN/百分号编码。 扩展探针确认 http/www 形态同样被污染而邮箱形态正确，测试必须逐类覆盖。 U+3000/U+00A0/U+2028 已能终止，修复只针对句读标点，不能破坏这些合法 Unicode 空白。

`PAT-ABG` 要按浏览器 HTML tokenizer 只允许 ASCII alpha 紧跟 `<` 或 `</`；元素名前的空白必须视为可见文本/恢复节点，不能让 `< code>` 伪造 quoted range 降级阻断。

`PAT-ABH` 要按 HTML tokenizer 的 EOF tag state 丢弃未完成标签，不能把属性源码回填可见文本；正常字面 `<` 仍保留，并与 F-DOC-165 共用真实 token 结果。

`PAT-ABI` 要解析第一个有效 `<base href>` 后的 URL 解析基准；只有目标确为当前文档时才能把 `#fragment` 交给本地 declaredAnchors，外部/未知基准不得误报或借本地 id 放行。

`PAT-ABJ` 要给 `checkDocumentText` 与 `checkDeliverable` 增加 DOCX 专属格式语义，禁止把纯文本投影中的字面 fence/反引号/Markdown 链接当语法；只有结构化 reader 证据能降级或识别结构。 扩展复核确认字面反引号禁用词也会从 block 降 warn，字面 Markdown 链接会产生假 broken_anchor。

`PAT-ABK` 要在 HTML 可见性树中排除 hidden/display:none 等不显示子树，遵守 `details` 默认仅显示 `summary`、`dialog` 仅在 `open` 时显示的原生状态，并让预算、占位符、禁用词、锚点与空节共享同一计算可见文本；不能继续把隐藏 body 文本当正文。

`PAT-ABL` 要让 DOCX sections 保留 main/header/footer/合成标签角色，按已声明 body-budget 口径排除非正文与 reader 标签；若决定计页眉页脚必须先改契约，任何情况下都不能把 `[页眉]`/`[页脚]` 标签算作文字。

`PAT-ABM` 要让 `visibleText` 使用带命名空间的 HTML token：普通 HTML 的 `<![CDATA[...]]>` 仍是不可见 bogus comment，SVG/MathML foreign content 中的 CDATA 字符数据按浏览器规则进入可见正文，并遵守 integration point；CDATA 内字符引用保持字面，不能先拼回再全局解码。预算、空节及其他可见文本消费者必须共享结果，以 Chrome `innerText` 对拍上述正反例。

`PAT-ABN` 要在 HTML 词法中把 `<?` 当作 bogus comment 起点，消费到首个 `>`（不识别引号）或 EOF，并将该范围同时排除出可见正文与占位符/禁用词断言范围；首个 `>` 后剩余尾部仍可见，Markdown 字面 `<?...>` 不受影响。预算、空节、引用范围和锚点扫描必须共享该 token 结果。

`PAT-ABO` 要按 HTML 结束标签入口处理 `</`：只有紧跟 ASCII 字母才进入真实结束标签，`</>` 被忽略，空白/数字/其他字符按 bogus comment 消费到首个 `>` 或 EOF，并整体排除可见正文与占位符/禁用词正文范围；首个 `>` 后尾文和 Markdown 字面保持可见，与 PAT-ABG 共享同一 tokenizer 规则。

`PAT-ABP` 要让命题支撑与竞争主题词比较共享 NFKC 和明确的拉丁大小写规范，覆盖 `topicOverlap`、`matchingTopic` 与 `topicShare`；全角 `ＰＣＴ`/`ＤＮＡ` 必须与 ASCII 主题词得到同一 valid/mismatch/unmatched 结论，默认策略不能从 `mismatch:block` 降为 `unmatched:warn`，原始引用与展示文本保持原样。

`PAT-ABQ` 要在 `law-core` 共享阈值解析中拒绝 `0`、负数、`NaN`、无穷、大于 `1` 与非 number，并与插件 Config 的 `0.0001..1` 边界统一；公开 `decideArticleCitation`、两域工具 options 与未来消费者必须在比较和生成理由前失败，零阈值不能把无关条文变成 `valid`。

`PAT-ABR` 要为 workflow manifest 的 `validation.maxRetries` 与 `stage.retry.maxRetries` 统一校验安全整数和明确业务上限，在 `validateWorkflowManifest` 阶段拒绝 `MAX_SAFE_INTEGER+1`、`1e20` 等值；执行器必须以该有限预算保证终止，不能由浮点精度失控或被超大重试次数耗尽资源。

`PAT-ABS` 要为 `prompt_char_limit` 建立公开硬上限并在 `readPromptCharLimit` 中拒绝越界/不安全整数，让所有 LLM handler 在模型调用前稳定降级；合法预算才可截断 specification、claims、PFE、prior art 与 source，不能用任意正有限数把整份材料放大进提示词。

`PAT-ABT` 要在共享 `callLlm` 的 await 成功后、构造成功结果前再次检查 signal，已中止时统一抛稳定取消异常，不解析晚到 JSON；`runStageOnce` 也要在接受 handler 正常返回、写入状态前复查，让所有内置 LLM atom 对不合作端口同样执行取消优先级。

`PAT-ABU` 要用 `provider.callLLM!(...)` 方法调用保留接收者，不能在 `resolveLlmCall` 解构后裸调用；class/对象方法端口应与直接调用结果一致，继续传播取消、保留普通失败降级，并让 `provider.llm.stream` 支路行为不变。

`PAT-ABV` 要让 `node-policy` 的 `sleep` 在正常定时器到期与 abort 两条路径都移除同一 abort 监听并清理 timer；真实 `runNodeWithPolicy` 任意重试次数完成后调用方 signal 的监听数必须回到调用前，取消广播也不能执行已结束等待的回调。

`PAT-ABW` 要在 pacing await 后和 `acquire` 入队前后复查 signal；已中止 waiter 必须立即移出队列并以原 reason 拒绝，注册 abort 监听后也要处理同步间隙，不能让 `LiteratureHttpClient` 的已取消请求挂到槽位释放或继续发起 fetch。

`PAT-ABX` 要让 `LiteratureHttpClient` 的缓存身份覆盖认证/响应变体请求头，至少按不可逆凭据摘要隔离 x-api-key/Authorization，正确支持 Vary 相关头；无法确认安全时凭据请求旁路缓存，绝不能让不同 key/租户/语言/范围上下文命中同一响应或把明文密钥放进键与日志。

`PAT-ABY` 要在 `networkFetch` 入口验证 `maxRetries` 为非负有限安全整数并受明确上限约束，同时校验退避毫秒为有限合法范围；非法值必须在任何 fetch/timer 前失败，不能靠调用方 abort 才能结束 Infinity/1e20 的持续重试。

`PAT-ABZ` 要在 `networkFetch` 的 fetch/timer 前验证 timeoutMs 为正有限安全整数并限制在 Node 32 位定时器范围内；0、负数、Infinity、溢出与 NaN 必须稳定拒绝，不能静默禁用超时、触发 TimeoutOverflowWarning 或以约 1ms 假超时回显原始巨大值。

`PAT-ACA` 要让 OpenAlex `fromInverted` 只接受非负安全整数位置，并对不安全/损坏索引不产出看似完整的摘要；相邻超安全位置在 JSON.parse 时已折叠，不能继续接受或静默覆盖合法词，正常稀疏反转摘要保持结果不变。

`PAT-ACB` 要在 `PatsnapChannel` 构造与逐调用入口验证 timeoutMs 为正有限安全整数且不超过 Node `AbortSignal.timeout` 上限，逐调用只能收紧默认值；非法 timeout 必须在 fetch/timer 前返回稳定 `PatsnapChannelError`，不能泄漏原生 RangeError，同时与 PAT-RY 的响应体取消/超时归因协同。

`PAT-ACC` 要在公开 `buildCniprSearchScript` 入口验证 pages 为正安全整数并限制在共享 planner 的页数上限内；NaN/Infinity 不得被 JSON.stringify 成 null，负数/小数/null 不得生成 completed 的非法 requested 回执，正常查询规划保持原结果。

`PAT-ACD` 要让 CNIPR `parseCniprSearchTotal` 只返回可精确表示的有限安全非负整数，超长/溢出/超出业务范围返回协议问题；`readCniprSearchPayload` 和通道不能把 Infinity 与正常 hits 一起返回，也不能经过 JSON 静默变 null。 `readSearchPages` 的 requested/read 同样必须验证安全整数、业务页数上限及 read≤requested，不能让 1e20/折叠值成为 completed。

`PAT-ACE` 要让 PatSnap `x-openapi-amount` 使用严格十进制整数词法、非负安全整数与业务上限校验，并安全累计多次响应；小数/指数/尾随垃圾不能借 parseInt 变成另一计费量，超安全/溢出值不能静默舍入，合法整数保持精确。

`PAT-ACF` 要让 `PatsnapChannel.pdfLinks` 在归一化为空、纯空白或纯分隔符时登记并返回 `invalid_number`，只有实际发出请求的合法号码在源缺失时才可为 `not_found`；结果仍按原始输入顺序一一对应，重复坏输入不得静默去重成另一个状态。

`PAT-ACG` 要让 `patent_pdf_download` 的 PatSnap/外部 PDF 直链接入与 `paper_download` 共用且完整的 URL 守卫：只允许受信协议/主机，逐跳拒绝 loopback、私网、link-local、元数据、IPv4-mapped IPv6 并固定 DNS；未知主机/私有地址在 fetch 与写盘前稳定失败，并保持响应体清理。 CNIPR `normalizeCniprPdfUrls` 也只能保留受信 pic.cnipr.com 主机并拒绝任意 URL 前缀拼接。 Google ego 提取器必须做精确 CDN host/https 校验，浏览器网络层逐请求拒绝私网与重定向目标。

`PAT-ACH` 要让 ego PDF 捕获按 CDP requestId 关联整个重定向链并读取最终 200 PDF 的响应体，不能要求最终 response.url 等于初始 pdfUrl；只接受从所选 PDF 导航派生的请求，同时逐跳复用 PAT-ACG 的 scheme/主机/私网校验，恶意或无关跳转仍拒绝。

`PAT-ACI` 要在持久化 `parseFigureDeliveryManifest` 的 v2/v3 figures 中强制正安全整数且 figureNumber 唯一，与写入器共享校验；重复图号在交付核验前稳定失败，不能由 `selectDeliveryBinding.find` 静默选首条并忽略另一份 artifact/验收证据。

`PAT-T1` 收口旧账复核确认的三项专利测试缺口：三个附图渲染器与 PDF 渲染的成功路径都要断言调用方信号的 abort 监听数回到调用前，再中止该信号确认已返回结果不受影响；新下载成功要读回清单，断言条目中的大小和 SHA-1 等于实际落盘字节。这三项当前实现均已有正确清理或摘要代码，补的是删掉关键语句时能够失败的回归防线，不改生产行为。F-DOC-007 属于文档域，继续由 B1 单独审批。

## 法律消费面盘点

法律能力对外有四个模型工具：`evaluate_legal_evidence`、`legal_law_verify`、`legal_knowledge_search`，以及法律预置复用的 `rule_check`/交付门禁。Web 法律预置与 SDK 法律预置由同一生成源维护；知识服务和查询工具在同一 isolate realm，法规与司法解释索引按引用按需加载。未发现法律专用客户端 UI 包；法律模式通过通用聊天、技能、文档模板和交付界面呈现。

已进入本轮审阅并标记进行中的主责包是 `legal-evidence`、`legal-law`、`legal-knowledge`、`knowledge-core`、`law-core` 和 `ui-sidebar-documentpreview`。共享索引资产在工作区从 `patent/patent-index-asset` 迁往 `law/index-asset`，当前在途重命名只改变依赖名称；待提交后刷新固定基线，不把工作区目录数变化计入覆盖结论。

法律预置的 `document_deliver` 前置门禁要求至少一条 `legal_law_verify` finding，因此 F-LEG-019 产生的零 finding 不能满足预置交付证据；它仍会误导直接调用核验工具的模型。后续新增法律工具或消费者时，应继续检查 isolate 归属、输入错误码和至少一条证据的条件。
