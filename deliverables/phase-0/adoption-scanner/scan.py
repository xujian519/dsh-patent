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
    if name.startswith(".") or name in EXCLUDED_DIR_NAMES:
        return True
    if relative.parts and relative.parts[0] in {"_索引", "data", "99-临时文件夹", "_box_xfer"}:
        return True
    return under_backup(relative)


def excluded_tree_stats(path: Path) -> tuple[int, int, int]:
    directories = 1
    files = 0
    total_bytes = 0
    stack = [path]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        if entry.is_symlink():
                            files += 1
                        elif entry.is_dir(follow_symlinks=False):
                            directories += 1
                            stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            files += 1
                            total_bytes += entry.stat(follow_symlinks=False).st_size
                    except OSError:
                        files += 1
        except OSError:
            files += 1
    return directories, files, total_bytes


def digest_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def validate(result: dict, extension_total: int) -> list[str]:
    failures = []
    if extension_total != result["includedFiles"]:
        failures.append("extension counts do not sum to includedFiles")
    if result["contentAddressedUniqueBytes"] > result["includedBytes"]:
        failures.append("unique bytes exceed included bytes")
    if result["duplicateBytes"] != result["includedBytes"] - result["contentAddressedUniqueBytes"]:
        failures.append("duplicate bytes do not reconcile with unique bytes")
    if result["artifactRefsFound"] + result["artifactRefsNotFound"] != result["artifactRefs"]:
        failures.append("artifact reference counts do not reconcile")
    if result["supersedeRefsFound"] + result["supersedeRefsNotFound"] != result["supersedeRefs"]:
        failures.append("supersede reference counts do not reconcile")
    if (result["logsWithStructuredEntries"] + result["logsWithoutStructuredEntries"]
            + result["unreadableMatterLogs"] != result["matterLogs"]):
        failures.append("matter log counts do not reconcile")
    if result["duplicateFiles"] < 0 or result["excludedFiles"] < 0 or result["excludedBytes"] < 0:
        failures.append("negative counter")
    if sum(item["files"] for item in result["preview"]) + result["unassignedFiles"] != result["includedFiles"]:
        failures.append("candidate preview file counts do not sum to includedFiles")
    if sum(item["bytes"] for item in result["preview"]) + result["unassignedBytes"] != result["includedBytes"]:
        failures.append("candidate preview bytes do not sum to includedBytes")
    return failures


def candidate_area_kind(root: Path, owner: Path, has_manifest: bool) -> str:
    relative = owner.relative_to(root)
    top = relative.parts[0] if relative.parts else ""
    if top == "04-审查意见":
        return "office-action"
    if top in {"02-复审无效", "02-无效诉讼"}:
        return "reexamination-or-invalidation"
    if has_manifest:
        return "figure-workbench"
    if any((owner / name).is_dir() for name in ("04-撰写", "05-答复", "05-交付")):
        return "authored-work"
    return "generic"


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: scan.py <patent-workspace>", file=sys.stderr)
        return 2
    root = Path(sys.argv[1]).resolve()
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2

    files = []
    direct_excluded_files = 0
    excluded_directories = 0
    excluded_tree_files = 0
    excluded_bytes = 0
    for current, dirs, names in os.walk(root, followlinks=False):
        current_path = Path(current)
        relative_dir = current_path.relative_to(root)
        kept = []
        for name in dirs:
            path = current_path / name
            relative = relative_dir / name
            if path.is_symlink():
                direct_excluded_files += 1
                continue
            if is_excluded_dir(name, relative):
                directory_count, file_count, byte_count = excluded_tree_stats(path)
                excluded_directories += directory_count
                excluded_tree_files += file_count
                excluded_bytes += byte_count
            else:
                kept.append(name)
        dirs[:] = kept
        for name in names:
            path = current_path / name
            if path.is_symlink() or name in IGNORED_FILE_NAMES:
                direct_excluded_files += 1
                continue
            files.append(path)

    included_paths = []
    by_digest = defaultdict(list)
    total_bytes = 0
    extensions = Counter()
    unreadable_files = 0
    file_sizes = {}
    for path in files:
        try:
            size = path.stat().st_size
            digest = digest_file(path)
        except OSError:
            unreadable_files += 1
            continue
        included_paths.append(path)
        file_sizes[path] = size
        total_bytes += size
        by_digest[digest].append(size)
        suffix = path.suffix.lower().lstrip(".") or "(none)"
        extensions[suffix] += 1

    logs = [p for p in included_paths if p.name == "_matter-log.md"]
    manifests = [p for p in included_paths if p.name == "workbench-case.json"]
    manifest_roots = {p.parent for p in manifests}
    log_stats = Counter()
    artifact_refs = 0
    artifact_found = 0
    supersede_refs = 0
    supersede_found = 0
    logs_with_entries = 0
    unreadable_logs = 0
    log_details = {}
    for log in logs:
        local_artifact_refs = 0
        local_artifact_found = 0
        local_supersede_refs = 0
        local_supersede_found = 0
        try:
            text = log.read_text(errors="replace")
        except OSError:
            unreadable_logs += 1
            log_details[log.parent] = {
                "bytes": 0,
                "entries": 0,
                "artifactRefsMissing": 0,
                "supersedeRefsMissing": 0,
                "unreadable": True,
            }
            continue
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
                        local_artifact_refs += 1
                        local_artifact_found += int(exists)
                    else:
                        local_supersede_refs += 1
                        local_supersede_found += int(exists)
        if entries:
            logs_with_entries += 1
        log_stats["bytes"] += log.stat().st_size
        log_stats["entries"] += entries
        artifact_refs += local_artifact_refs
        artifact_found += local_artifact_found
        supersede_refs += local_supersede_refs
        supersede_found += local_supersede_found
        log_details[log.parent] = {
            "bytes": log.stat().st_size,
            "entries": entries,
            "artifactRefsMissing": local_artifact_refs - local_artifact_found,
            "supersedeRefsMissing": local_supersede_refs - local_supersede_found,
            "unreadable": False,
        }

    candidate_roots = sorted(log_details, key=lambda path: str(path.relative_to(root)))
    candidate_files = Counter()
    candidate_bytes = Counter()
    candidate_children = {owner: set() for owner in candidate_roots}
    unassigned_files = 0
    unassigned_bytes = 0
    for path in included_paths:
        owner = next((parent for parent in path.parents if parent in log_details), None)
        if owner is None:
            unassigned_files += 1
            unassigned_bytes += file_sizes[path]
            continue
        candidate_files[owner] += 1
        candidate_bytes[owner] += file_sizes[path]
        relative = path.relative_to(owner)
        if len(relative.parts) > 1:
            candidate_children[owner].add(relative.parts[0])

    preview = []
    for index, owner in enumerate(candidate_roots, 1):
        details = log_details[owner]
        preview.append({
            "previewId": f"preview_{index:03d}",
            "areaKind": candidate_area_kind(root, owner, owner in manifest_roots),
            "files": candidate_files[owner],
            "bytes": candidate_bytes[owner],
            "childWorkspaces": len(candidate_children[owner]),
            "matterLogBytes": details["bytes"],
            "structuredEntries": details["entries"],
            "artifactRefsMissing": details["artifactRefsMissing"],
            "supersedeRefsMissing": details["supersedeRefsMissing"],
            "hasWorkbenchManifest": owner in manifest_roots,
            "unreadableMatterLog": details["unreadable"],
            "requiresUserConfirmation": True,
        })

    duplicate_files = sum(len(items) - 1 for items in by_digest.values() if len(items) > 1)
    duplicate_bytes = sum(sum(sorted(items)[:-1]) for items in by_digest.values() if len(items) > 1)
    unique_bytes = total_bytes - duplicate_bytes
    result = {
        "scannerVersion": 1,
        "includedFiles": len(included_paths),
        "includedBytes": total_bytes,
        "contentAddressedUniqueBytes": unique_bytes,
        "duplicateFiles": duplicate_files,
        "duplicateBytes": duplicate_bytes,
        "excludedDirectories": excluded_directories,
        "excludedFiles": direct_excluded_files + excluded_tree_files + unreadable_files,
        "excludedBytes": excluded_bytes,
        "directlyExcludedFiles": direct_excluded_files,
        "prunedDirectoryFiles": excluded_tree_files,
        "unreadableFiles": unreadable_files,
        "unreadableMatterLogs": unreadable_logs,
        "matterLogs": len(logs),
        "matterLogBytes": log_stats["bytes"],
        "logsWithStructuredEntries": logs_with_entries,
        "logsWithoutStructuredEntries": len(logs) - logs_with_entries - unreadable_logs,
        "structuredEntries": log_stats["entries"],
        "artifactRefs": artifact_refs,
        "artifactRefsFound": artifact_found,
        "artifactRefsNotFound": artifact_refs - artifact_found,
        "supersedeRefs": supersede_refs,
        "supersedeRefsFound": supersede_found,
        "supersedeRefsNotFound": supersede_refs - supersede_found,
        "workbenchManifests": len(manifests),
        "topExtensions": extensions.most_common(12),
        "candidateRoots": len(candidate_roots),
        "unassignedFiles": unassigned_files,
        "unassignedBytes": unassigned_bytes,
        "preview": preview,
    }
    failures = validate(result, sum(extensions.values()))
    result["validation"] = {"passed": not failures, "failures": failures}
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
