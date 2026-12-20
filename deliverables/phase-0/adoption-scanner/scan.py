#!/usr/bin/env python3
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

LOG_RE = re.compile(
    r"^- (?P<time>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})"
    r" \| UTC (?P<utc>\S+) \| (?P<action>\S+)"
    r" \| 产物 (?P<artifacts>.+?) \| 取代 (?P<supersedes>.+?)"
    r" \| (?P<approver>[^|]*?) \| (?P<changes>.+)$"
)
EXCLUDED_DIR_NAMES = {
    ".git", ".venv", "venv", "node_modules", "__pycache__", "site-packages",
    ".cache", ".mplcache", ".svelte-kit", "dist", "build", "_build",
}
BACKUP_RE = re.compile(r"备份|backup|旧版", re.IGNORECASE)
IGNORED_FILE_NAMES = {".DS_Store"}


def under_backup(relative: Path) -> bool:
    return any(BACKUP_RE.search(part) for part in relative.parts)


def is_excluded_dir(name: str, relative: Path) -> bool:
    if name.startswith("."):
        return True
    if name in EXCLUDED_DIR_NAMES:
        return True
    if relative.parts and relative.parts[0] == "_索引":
        return True
    if relative.parts and relative.parts[0] == "data":
        return True
    if relative.parts and relative.parts[0] == "99-临时文件夹":
        return True
    if relative.parts and relative.parts[0] == "_box_xfer":
        return True
    return under_backup(relative)


def digest_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: scan.py <patent-workspace>", file=sys.stderr)
        return 2
    root = Path(sys.argv[1]).resolve()
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2

    files = []
    excluded_files = 0
    excluded_dirs = 0
    for current, dirs, names in os.walk(root, followlinks=False):
        current_path = Path(current)
        relative_dir = current_path.relative_to(root)
        kept = []
        for name in dirs:
            relative = relative_dir / name
            if is_excluded_dir(name, relative):
                excluded_dirs += 1
            else:
                kept.append(name)
        dirs[:] = kept
        for name in names:
            path = current_path / name
            if path.is_symlink() or name in IGNORED_FILE_NAMES:
                excluded_files += 1
                continue
            files.append(path)

    logs = [p for p in files if p.name == "_matter-log.md"]
    manifests = [p for p in files if p.name == "workbench-case.json"]
    log_stats = Counter()
    artifact_refs = 0
    artifact_found = 0
    supersede_refs = 0
    supersede_found = 0
    logs_with_entries = 0
    for log in logs:
        text = log.read_text(errors="replace")
        entries = 0
        for line in text.splitlines():
            match = LOG_RE.match(line)
            if match is None:
                continue
            entries += 1
            for field in ("artifacts", "supersedes"):
                if match.group(field) == "—":
                    continue
                for raw in match.group(field).split("、"):
                    ref = raw.strip()
                    if not ref:
                        continue
                    target = Path(ref)
                    if not target.is_absolute():
                        target = log.parent / target
                    exists = target.exists()
                    if field == "artifacts":
                        artifact_refs += 1
                        artifact_found += int(exists)
                    else:
                        supersede_refs += 1
                        supersede_found += int(exists)
        if entries:
            logs_with_entries += 1
        log_stats["bytes"] += log.stat().st_size
        log_stats["entries"] += entries

    by_digest = defaultdict(list)
    total_bytes = 0
    extensions = Counter()
    for path in files:
        try:
            size = path.stat().st_size
            digest = digest_file(path)
        except OSError:
            excluded_files += 1
            continue
        total_bytes += size
        by_digest[digest].append(size)
        suffix = path.suffix.lower().lstrip(".") or "(none)"
        extensions[suffix] += 1

    duplicate_files = sum(len(items) - 1 for items in by_digest.values() if len(items) > 1)
    duplicate_bytes = sum(sum(sorted(items)[:-1]) for items in by_digest.values() if len(items) > 1)
    unique_bytes = total_bytes - duplicate_bytes
    result = {
        "scannerVersion": 1,
        "includedFiles": len(files),
        "includedBytes": total_bytes,
        "contentAddressedUniqueBytes": unique_bytes,
        "duplicateFiles": duplicate_files,
        "duplicateBytes": duplicate_bytes,
        "excludedDirectories": excluded_dirs,
        "excludedFiles": excluded_files,
        "matterLogs": len(logs),
        "matterLogBytes": log_stats["bytes"],
        "logsWithStructuredEntries": logs_with_entries,
        "logsWithoutStructuredEntries": len(logs) - logs_with_entries,
        "structuredEntries": log_stats["entries"],
        "artifactRefs": artifact_refs,
        "artifactRefsFound": artifact_found,
        "artifactRefsNotFound": artifact_refs - artifact_found,
        "supersedeRefs": supersede_refs,
        "supersedeRefsFound": supersede_found,
        "supersedeRefsNotFound": supersede_refs - supersede_found,
        "workbenchManifests": len(manifests),
        "topExtensions": extensions.most_common(12),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
