from __future__ import annotations

import difflib
import hashlib
import re
from pathlib import Path

ROOT = Path('/Users/xujian/projects/deepseek-harness')
OLD = ROOT / 'review-inputs/dsh-patent-workbench-v1.8'
NEW = ROOT / 'deliverables/DSH-专利撰写工作台-方案归档-V1.9-20261219'
OUT = ROOT / 'deliverables/V1.8至V1.9-逐段差异.md'

summaries = {
    '00-从这里开始.md': '更新 V1.9 状态、W1-0 与 W1a／W1b／W1c 阅读指引，保留原型限制。',
    '方案/01-产品需求.md': '新增 R23–R26，收紧 AI 自动编辑，补充专业规则、复审修改依据、程序证据和试用保障。',
    '方案/02-技术架构.md': '新增开工前 ADR、数据所有权、跨进程协调、持久化核实、AI 数据治理及运行保障。',
    '方案/03-实施与验收.md': '新增 E／F／G 验收材料与统一闸门，扩充 W1–W6 专业和非功能验收。',
    '方案/04-体验评审与W1界面基线.md': '将冻结范围收窄到 W1a，拆分后续交互约束，补充授权并发状态及原型证据限制。',
    '方案/05-W1开发计划.md': '新增 W1-0、分批完成条件、授权与恢复服务约定、T09–T16 及责任排期模板。',
    'SHA256SUMS.txt': '按 V1.9 实际文件重新计算校验值；两个原型文件的校验值保持不变。',
}

# Verify the V1.8 baseline before using it for comparison.
for line in (OLD / 'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
    expected, rel = line.split('  ', 1)
    actual = hashlib.sha256((OLD / rel).read_bytes()).hexdigest()
    assert actual == expected, f'V1.8 checksum mismatch: {rel}'

# Recompute the V1.9 archive checksums in the original manifest order.
manifest_lines: list[str] = []
for line in (OLD / 'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
    _, rel = line.split('  ', 1)
    digest = hashlib.sha256((NEW / rel).read_bytes()).hexdigest()
    manifest_lines.append(f'{digest}  {rel}')
(NEW / 'SHA256SUMS.txt').write_text('\n'.join(manifest_lines) + '\n', encoding='utf-8')

old_files = sorted(p.relative_to(OLD).as_posix() for p in OLD.rglob('*') if p.is_file())
new_files = sorted(p.relative_to(NEW).as_posix() for p in NEW.rglob('*') if p.is_file())
assert old_files == new_files, 'Archive file lists differ'

changed: list[str] = []
unchanged: list[str] = []
for rel in old_files:
    if (OLD / rel).read_bytes() == (NEW / rel).read_bytes():
        unchanged.append(rel)
    else:
        changed.append(rel)

expected_changed = set(summaries)
assert set(changed) == expected_changed, f'Unexpected changed files: {set(changed) ^ expected_changed}'
assert all(rel.startswith('原型/') for rel in unchanged), f'Unexpected unchanged files: {unchanged}'

parts = [
    '# DSH 专利撰写工作台｜V1.8 至 V1.9 逐段差异',
    '',
    '生成日期：2026-12-19。基线为完整保留的 V1.8 工作副本，修订稿为 V1.9。',
    '',
    '原方案按“一段一行”保存，以下 unified diff 的每个块即对应逐段修改。`−` 为 V1.8 原文，`+` 为 V1.9 修订内容。两个 HTML 原型逐字节一致，不重复展示。',
    '',
    '## 修改索引',
    '',
    '| 文件 | 修改重点 |',
    '|---|---|',
]
for rel in changed:
    parts.append(f'| `{rel}` | {summaries[rel]} |')
parts.extend(['', '## 逐段差异', ''])

for rel in changed:
    old_text = (OLD / rel).read_text(encoding='utf-8').splitlines(keepends=True)
    new_text = (NEW / rel).read_text(encoding='utf-8').splitlines(keepends=True)
    diff = list(difflib.unified_diff(old_text, new_text, fromfile=f'V1.8/{rel}', tofile=f'V1.9/{rel}', n=3))
    additions = sum(1 for line in diff if line.startswith('+') and not line.startswith('+++'))
    deletions = sum(1 for line in diff if line.startswith('-') and not line.startswith('---'))
    parts.extend([
        f'### `{rel}`',
        '',
        f'新增 {additions} 行，删除 {deletions} 行。',
        '',
        '```diff',
        ''.join(diff).rstrip('\n'),
        '```',
        '',
    ])

OUT.write_text('\n'.join(parts).rstrip() + '\n', encoding='utf-8')

# Validate archive checksums, local Markdown links and key cross-document decisions.
for line in (NEW / 'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
    expected, rel = line.split('  ', 1)
    assert hashlib.sha256((NEW / rel).read_bytes()).hexdigest() == expected, f'V1.9 checksum mismatch: {rel}'

link_pattern = re.compile(r'\[[^\]]+\]\(([^)]+)\)')
for doc in [NEW / '00-从这里开始.md', *sorted((NEW / '方案').glob('*.md'))]:
    text = doc.read_text(encoding='utf-8')
    assert text.endswith('\n') and not text.endswith('\n\n'), f'Invalid trailing newline: {doc}'
    for target in link_pattern.findall(text):
        if '://' in target or target.startswith('#'):
            continue
        clean_target = target.split('#', 1)[0]
        assert (doc.parent / clean_target).exists(), f'Broken link in {doc}: {target}'

all_text = '\n'.join((NEW / '方案' / name).read_text(encoding='utf-8') for name in [
    '01-产品需求.md', '02-技术架构.md', '03-实施与验收.md',
    '04-体验评审与W1界面基线.md', '05-W1开发计划.md',
])
for required in ['R23', 'R24', 'R25', 'R26', 'W1-0', 'W1a', 'W1b', 'W1c', 'T16', '未评估', '独立复跑']:
    assert required in all_text, f'Missing required decision: {required}'

print(f'Changed files: {len(changed)}')
print(f'Unchanged prototype files: {len(unchanged)}')
print(f'Diff: {OUT}')
for rel in changed:
    print(f'  {rel}')
