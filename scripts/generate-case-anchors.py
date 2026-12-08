#!/usr/bin/env python3
"""Generate the shipped case-anchor index from a cnlaw decision sidecar.

Reads ``data/vector_meta/patent_decisions.json`` as produced by the
``semantica-cnlaw`` ingest pipeline (``{"ids": [...], "meta": {...}}``) and
writes a deterministic, size-bounded selection to the patent-knowledge
package. Selection is mechanical: the anchor's proposition is the decision
summary the corpus already carries, grouped by normalized legal basis and
keyword-assigned subtopic. Nothing here is human-verified, and the emitted
file says so; a shipped anchor never becomes a rule's ``legalBasis``.

Usage::

    python3 scripts/generate-case-anchors.py --from \
        ~/projects/semantica-cnlaw/data/vector_meta/patent_decisions.json

The source path is required rather than defaulted so the corpus location
stays a per-machine input and never leaks into the repository.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

DEFAULT_OUT = Path(__file__).resolve().parent.parent / (
    "packages/patent/patent-knowledge/assets/case-anchors.json"
)

# 命题长度窗口：过短多是套话，过长不适合做索引条目。
MIN_PROPOSITION = 50
MAX_PROPOSITION = 300

# 每个（法条, 子主题）保留的条目数。
DEFAULT_PER_TOPIC = 30

# 法条标签：专利法第 22 条第 3 款 -> A22.3；细则第 23 条第 2 款 -> R23.2。
_STATUTE_RE = re.compile(r"专利法第\s*(\d+)\s*条(?:\s*第\s*([\d、,，和及\s]+?)\s*款)?")
_RULE_RE = re.compile(r"实施细则第\s*(\d+)\s*条(?:\s*第\s*([\d、,，和及\s]+?)\s*款)?")

# 主题名与子主题关键词。子主题按顺序匹配，命中即归入，一条命题只记一个子主题。
TOPICS: Dict[str, Tuple[str, List[Tuple[str, Tuple[str, ...]]]]] = {
    "A22.3": (
        "创造性",
        [
            ("技术启示", ("启示", "显而易见", "结合")),
            ("区别特征", ("区别技术特征", "区别特征")),
            ("实际解决的技术问题", ("实际解决的技术问题", "技术问题")),
            ("公知常识", ("公知常识", "常规技术手段", "惯用手段")),
            ("预料不到的技术效果", ("预料不到", "意想不到", "显著进步")),
            ("最接近的现有技术", ("最接近的现有技术", "最接近现有技术")),
        ],
    ),
    "A22.2": (
        "新颖性",
        [
            ("隐含公开", ("隐含", "直接地、毫无疑义")),
            ("数值范围", ("数值范围", "数值")),
            ("惯用手段的直接置换", ("惯用手段", "直接置换")),
            ("相同内容", ("相同", "同样的发明")),
        ],
    ),
    "A26.3": (
        "充分公开",
        [
            ("能够实现", ("能够实现", "无法实现", "不能实现", "实施")),
            ("实验数据", ("实验数据", "试验数据")),
        ],
    ),
    "A26.4": (
        "清楚与支持",
        [
            ("清楚", ("清楚",)),
            ("以说明书为依据", ("支持", "概括")),
            ("功能性限定", ("功能性限定", "功能限定", "功能特征")),
            ("必要技术特征", ("必要技术特征",)),
        ],
    ),
    "A33": ("修改超范围", [("原记载范围", ("超范围", "原说明书", "原权利要求书"))]),
    "A22.4": ("实用性", [("能够制造或使用", ("实用性", "再现", "积极效果"))]),
    "A9": ("重复授权", [("同样的发明创造", ("重复授权", "同样的发明创造"))]),
    "A2": ("技术方案", [("不属于技术方案", ("技术方案", "技术手段"))]),
    "A25": ("不授予专利权的客体", [("排除客体", ("智力活动", "疾病诊断", "动物和植物品种"))]),
    "A23.1": ("外观设计", [("相同或近似", ("整体视觉效果", "实质相同", "相同或近似"))]),
    "A23.2": ("外观设计", [("明显区别", ("明显区别", "整体视觉效果", "启示"))]),
}

# 无法归入上表时的兜底主题。
FALLBACK_TOPIC = "其他"


def normalize_basis(legal_basis: str) -> List[str]:
    """Return normalized statute labels such as ``A22.3`` or ``R23.2``."""
    labels: List[str] = []
    for match in _STATUTE_RE.finditer(legal_basis or ""):
        article = match.group(1)
        paragraphs = match.group(2)
        if paragraphs:
            for part in re.split(r"[、,，和及\s]+", paragraphs.strip()):
                if part.isdigit():
                    labels.append(f"A{article}.{part}")
        else:
            labels.append(f"A{article}")
    for match in _RULE_RE.finditer(legal_basis or ""):
        article = match.group(1)
        paragraphs = match.group(2)
        if paragraphs:
            for part in re.split(r"[、,，和及\s]+", paragraphs.strip()):
                if part.isdigit():
                    labels.append(f"R{article}.{part}")
        else:
            labels.append(f"R{article}")
    seen: set[str] = set()
    ordered: List[str] = []
    for label in labels:
        if label not in seen:
            seen.add(label)
            ordered.append(label)
    return ordered


# 命题自述主题的强关键词。法条组合（如 22.2+22.3）很常见，按 legal_basis
# 的第一个标签分组会把创造性命题放进新颖性组，所以主题先看命题本身。
TOPIC_MARKERS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("创造性", ("创造性", "非显而易见", "显而易见")),
    ("新颖性", ("新颖性",)),
    ("充分公开", ("公开不充分", "充分公开", "能够实现")),
    ("修改超范围", ("超范围",)),
    ("重复授权", ("重复授权", "同样的发明创造")),
    ("实用性", ("实用性",)),
    ("外观设计", ("外观设计", "整体视觉效果", "对比设计")),
    ("证据认定", ("公开时间", "真实性", "证明力", "证据链", "公证")),
)


def classify(basis: Iterable[str], proposition: str) -> Tuple[str, str]:
    """Return the (topic, subtopic) pair for one proposition."""
    labels = list(basis)
    topic = ""
    for name, markers in TOPIC_MARKERS:
        if any(marker in proposition for marker in markers):
            topic = name
            break
    if not topic:
        for label in labels:
            entry = TOPICS.get(label)
            if entry is not None:
                topic = entry[0]
                break
    topic = topic or FALLBACK_TOPIC

    # 子主题按主题对应的法条取，不按 legal_basis 的第一个标签取——否则创造性
    # 命题会拿新颖性的子主题去匹配。
    label = next((key for key, entry in TOPICS.items() if entry[0] == topic), None)
    entry = TOPICS.get(label) if label is not None else None
    for subtopic, keywords in (entry[1] if entry else []):
        if any(keyword in proposition for keyword in keywords):
            return topic, subtopic
    return topic, FALLBACK_TOPIC


def decision_order(decision_id: str) -> int:
    """Order by decision number, treating non-numeric ids as oldest."""
    return int(decision_id) if decision_id.isdigit() else -1


def relative_source(path: str) -> str:
    """Keep the trailing corpus-relative segments, dropping the local prefix."""
    parts = [part for part in re.split(r"[/\\]", path or "") if part]
    return "/".join(parts[-2:]) if len(parts) >= 2 else "/".join(parts)


def select(
    meta: Dict[str, dict], per_topic: int
) -> Tuple[List[dict], dict]:
    """Pick anchors deterministically and return them with selection stats."""
    seen_prefix: set[str] = set()
    buckets: Dict[Tuple[str, str], List[dict]] = {}
    scanned = 0
    skipped = {"type": 0, "short": 0, "long": 0, "duplicate": 0, "no_basis": 0}

    for record in meta.values():
        case_type = (record.get("case_type") or "").strip()
        if case_type not in ("无效", "复审"):
            skipped["type"] += 1
            continue
        proposition = (record.get("decision_points") or "").strip()
        if len(proposition) < MIN_PROPOSITION:
            skipped["short"] += 1
            continue
        if len(proposition) > MAX_PROPOSITION:
            skipped["long"] += 1
            continue
        basis = normalize_basis(record.get("legal_basis") or "")
        if not basis:
            skipped["no_basis"] += 1
            continue
        prefix = re.sub(r"\s+", "", proposition)[:24]
        if prefix in seen_prefix:
            skipped["duplicate"] += 1
            continue
        seen_prefix.add(prefix)

        topic, subtopic = classify(basis, proposition)
        decision_id = str(record.get("decision_id") or "").strip()
        anchor = {
            "id": decision_id or str(record.get("source_file") or ""),
            "basis": basis,
            "topic": topic,
            "subtopic": subtopic,
            "proposition": proposition,
            "decisionNumber": decision_id,
            "caseNumber": str(record.get("case_number") or "").strip(),
            "decisionType": case_type,
            "result": str(record.get("decision_result") or "").strip(),
            "inventionName": str(record.get("invention_name") or "").strip(),
            "sourcePath": relative_source(str(record.get("source_path") or "")),
        }
        buckets.setdefault((topic, subtopic), []).append(anchor)
        scanned += 1

    anchors: List[dict] = []
    for key in sorted(buckets):
        ordered = sorted(
            buckets[key], key=lambda item: decision_order(item["decisionNumber"]), reverse=True
        )
        anchors.extend(ordered[:per_topic])

    stats = {
        "scanned": scanned,
        "selected": len(anchors),
        "skipped": skipped,
        "perTopic": per_topic,
    }
    return anchors, stats


def main(argv: Optional[List[str]] = None) -> int:
    """Parse arguments, build the index, and write it to the output path."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="source", required=True, help="cnlaw patent_decisions.json")
    parser.add_argument("--out", dest="out", default=str(DEFAULT_OUT), help="output JSON path")
    parser.add_argument("--per-topic", type=int, default=DEFAULT_PER_TOPIC, help="anchors per topic")
    args = parser.parse_args(argv)

    source = Path(args.source).expanduser()
    if not source.is_file():
        print(f"输入不存在：{source}", file=sys.stderr)
        return 1
    with source.open(encoding="utf-8") as handle:
        payload = json.load(handle)
    meta = payload.get("meta") or {}
    if not isinstance(meta, dict):
        print("输入结构不符：meta 不是映射", file=sys.stderr)
        return 1

    anchors, stats = select(meta, args.per_topic)
    document = {
        "version": 1,
        "source": {
            "corpus": "semantica-cnlaw/patent_decisions.json",
            "records": len(meta),
            "selection": "deterministic keyword grouping over decision summaries; not human-verified",
            "note": "复审、无效决定不是法律渊源，条目只作说服性参考，不得作为规则依据引用",
        },
        "stats": stats,
        "anchors": anchors,
    }
    out = Path(args.out).expanduser()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(document, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(anchors)} anchors from {stats['scanned']} candidates)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
