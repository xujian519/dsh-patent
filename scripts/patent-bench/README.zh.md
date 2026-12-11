# PatentBench 评测集

[English](README.md) | 中文

`run.ts` 用 PatSnap 发布的 PatentBench 公开数据集，对系统返回的排序结果打分。
指标严格按各数据集自带的定义实现，结果可与 PatentBench 排行榜比较；脚本不下载
任何数据，数据只留在操作者本机。

数据集采用 **CC BY-NC 4.0**（非商业）许可，不得提交进本仓库。

## 数据集

| `--dataset` | 任务 | 标准答案 | 指标 |
| --- | --- | --- | --- |
| `novelty` | 查新检索 | `pn_x ∪ pn_family_x`；加 `--collapsed` 时用同族扩展集 | `top@K`、`recall@K` |
| `fto` | 防侵权检索 | `related_patent_detail[].apno` | `hit rate@K`、`PRES@N` |
| `invalidity` | 无效证据检索 | `invalid_evidence_patent`（全集）与 `invalid_evidence_patent_role.primary_reference`（核心集） | 核心集/全集分别计算 Top-K 与全列表的 `Hit`/`Recall` |

默认截断位置随各数据集发布值：查新为 K = 1、3、5、10、20、50、100；FTO 为
K = N = 200；无效检索为 K = 5。

## 数据放置

把数据集 JSONL 下载到被忽略的工作目录：

```sh
mkdir -p .dsh-work/patent-bench/novelty
curl -L -o .dsh-work/patent-bench/novelty/test.jsonl \
  https://huggingface.co/datasets/PatSnap/novelty-search-bench/resolve/main/data/test.jsonl
```

用 `--data-dir` 换目录，用 `--file` 直接指定文件。仓库不提供下载步骤，因此运行
过程不访问网络。

## 结果文件

被测系统输出一个按样本 id 索引的 JSON 对象：

```json
{
  "1": ["CN123456A", "US7654321B2"],
  "2": ["EP3456789A1"]
}
```

样本 id：查新取记录的 `id`（缺省时依次回退到 `pn`、行号），FTO 取 `case_id`，
无效检索取 `data_id`。比对前会去掉首尾空白、转大写并去重。

## 运行

```sh
pnpm exec tsx scripts/patent-bench/run.ts \
  --dataset novelty \
  --results .dsh-work/patent-bench/results.json \
  --out .dsh-work/patent-bench/novelty-report.json
```

加 `--format json` 输出 JSON 而非 Markdown；`--k` 覆盖截断位置——查新可传逗号
分隔的多个值，FTO 与无效检索只接受一个值；`--pres-depth` 调整 FTO 的 PRES 深度。

## 计分模式

默认严格模式，与排行榜口径一致：没有提交结果的样本在每个适用指标上记 0 分，
分母是有标准答案的全部样本。`--allow-partial` 只对已提交样本求平均，仅供调试，
不要用它报告成绩。

按无效检索数据集的规定，没有核心文献的样本不计入核心指标的分母；返回列表为空
时所有适用指标记 0 分。

## 权利要求对比

`claim-charting.ts` 按 PatentAgentBench 附录 D.6 计算三个指标——SP-F1、CP-F1、
PB-AC，预测结果按 `data_id` 索引：

```sh
pnpm exec tsx scripts/patent-bench/claim-charting.ts \
  --results .dsh-work/patent-bench/claim-charting-results.json
```

每个案件对应一个 `{ claim_num, target_feature, compare_feature, is_public }` 列表。
`--matcher exact`（默认）要求归一化后字符串相等；`--matcher token --threshold 0.8`
改为按词元重合度对齐。榜单未公布其参考匹配器，因此不同匹配器得出的分数不可横向
比较，exact 匹配的结果是下界。

各案件分数在已计分案件上取平均后以 0–100 报告；没有预测的案件记 0，除非传
`--allow-partial`。

## 生成答卷

`draft.ts` 用案件自身的 `task_instruction` 与交底书启动一个 DSH profile，只额外
给出交付路径：

```sh
pnpm exec tsx scripts/patent-bench/draft.ts --case PD-0005
```

提示词里不添加任何结构要求：rubric 考的是案件要求的东西，若在这里塞进提纲，评的
就是评测脚本而不是模型。`--print-prompt` 只打印提示词而不运行。

`--repair` 为可选开关。首次生成后，它对交付的 Markdown 运行确定性 P0 检查——权利
要求引用基础错误，以及发明内容三要素、名称与摘要规则——再发一轮只列这些问题的
修复提示，并写出带修复前后清单的 `<案件>.check.json`。这些检查只针对中文，英文
答卷会跳过。不加 `--repair` 时，运行器不添加任何检查或结构要求。

## 撰写与 OA 答复

`rubric.ts` 按各数据集公布的权重聚合评审分数：

```sh
pnpm exec tsx scripts/patent-bench/rubric.ts --dataset oar --scores .dsh-work/patent-bench/oar-scores.json
pnpm exec tsx scripts/patent-bench/rubric.ts --dataset drafting --scores .dsh-work/patent-bench/drafting-scores.json
```

分数格式为 `{ "<案件 id>": { "<rubric_name 或 metric_id>": 0 | 0.5 | 1 | null } }`，
`null` 表示该条不适用。每条 rubric 都必须出现：缺少键表示该案件未评分，而未评分
案件按不通过计入。

- 撰写按 Eq.18 使用每条 rubric 的公布权重。公开集没有公布通过阈值，因此只有传
  `--threshold` 时才输出通过率。
- OA 答复按 Eq.19 使用公布的三个池（foundation 25%、amendment 20%、argument 55%）；
  某池无适用条目时按比例重分配。argument 池内先按适用的异议类型等分，再在类型内
  按条目等分，因为未公布更细的权重。其通过阈值为 80。

`judge.ts` 通过 DeepSeek Messages 接口生成该分数字文件：

```sh
pnpm exec tsx scripts/patent-bench/judge.ts --dataset drafting --case PD-0005 \
  --submissions .dsh-work/patent-bench/submissions \
  --model deepseek-flash --out .dsh-work/patent-bench/judge-drafting.json
```

- `--submissions <dir>` 放每个案件一份 `<案件 id>.md` 答卷。
- OAR 还需要 `--materials <dir>`，放 `<案件 id>.md` 形式的审查意见文本，因为数据集
  里审查意见是 PDF。
- 必须显式给 `--case` 或 `--limit`：每个被评案件都是一次计费请求。
- 需要 `DEEPSEEK_API_KEY`；`DEEPSEEK_BASE_URL` 可覆盖接口地址。

评审须返回 `{"scores": [0.5, 1, null, ...]}`，按标准列出顺序每条一个分数，从而
不必回显冗长的条目名。数组长度不符或分数越界时该案件判失败而不是猜分，只要有案件
失败，进程以非零码退出。

人工评审也可以直接写同样的文件；聚合层不关心分数字来自哪种评审。

## 已知限制

- 公开集只有 30–80 条，可用于回归与横向比较，不足以训练或微调。
- 查新、FTO、无效检索度量的都是检索召回，既取决于推理能力，也取决于可访问的
  专利库。报告分数时应同时注明数据源。
- 专利翻译需要官方评分器所用的 Python 指标栈（`sacrebleu`、`spacy`、`rouge`），
  本仓没有随附，因此这里不为其计分。
