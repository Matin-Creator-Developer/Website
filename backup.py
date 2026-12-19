#!/usr/bin/env python3
import os
import json
import shutil
import hashlib
import argparse
import difflib
import re
from pathlib import Path
from datetime import datetime, timedelta

PROJECT = Path(__file__).resolve().parent
ROOT = Path.home() / "backups" / "Website"
SNAPSHOTS = ROOT / "snapshots"
LATEST = ROOT / "latest"
LOGS = ROOT / "logs"
LOG = LOGS / "backup.log"
RETENTION_DAYS = 30

EXCLUDED_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv",
    "venv", ".pytest_cache", ".mypy_cache", "dist"
}

GREEN = "\033[92m"
RED = "\033[91m"
YELLOW = "\033[93m"
CYAN = "\033[96m"
RESET = "\033[0m"

def secure(path):
    path.mkdir(parents=True, exist_ok=True)
    try:
        path.chmod(0o700)
    except OSError:
        pass

def log(message):
    secure(LOGS)
    line = f"[{datetime.now().astimezone().isoformat(timespec='seconds')}] {message}"
    print(line)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")
    try:
        LOG.chmod(0o600)
    except OSError:
        pass

def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def copy_project(destination):
    destination.mkdir(parents=True, exist_ok=True)

    for current, dirs, files in os.walk(PROJECT, followlinks=False):
        base = Path(current)
        dirs[:] = [
            d for d in dirs
            if d not in EXCLUDED_DIRS and not (base / d).is_symlink()
        ]

        relative = base.relative_to(PROJECT)
        target_dir = destination / relative
        target_dir.mkdir(parents=True, exist_ok=True)

        for name in files:
            src = base / name
            if src.is_symlink() or name == ".DS_Store":
                continue
            if name in {"backup.py.previous", "backup.py.buggy"}:
                continue
            if src.suffix in {".pyc", ".pyo"}:
                continue

            target = destination / src.relative_to(PROJECT)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
            try:
                target.chmod(0o600)
            except OSError:
                pass

    for current, dirs, files in os.walk(destination):
        try:
            Path(current).chmod(0o700)
        except OSError:
            pass

def file_map(folder):
    result = {}
    for p in folder.rglob("*"):
        if not p.is_file():
            continue
        if p.name in {"manifest.json", "CHANGES.txt"}:
            continue
        if "DIFFS" in p.parts:
            continue
        result[str(p.relative_to(folder))] = p
    return result

def load_manifest(folder):
    path = folder / "manifest.json"
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("files", {})
    except Exception:
        return {}

def write_manifest(folder):
    entries = {}
    for name, path in file_map(folder).items():
        entries[name] = {
            "size": path.stat().st_size,
            "sha256": digest(path)
        }

    data = {
        "project": PROJECT.name,
        "created_at": datetime.now().astimezone().isoformat(),
        "files_count": len(entries),
        "files": entries
    }
    (folder / "manifest.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )

def snapshot_sort_key(path):
    name = path.name

    # New format: s(YYYY-MM-DD)_(HH-MM) or ...(2)
    match = re.fullmatch(
        r"s\((\d{4}-\d{2}-\d{2})\)_\((\d{2}-\d{2})\)(?:_\((\d+)\))?",
        name
    )
    if match:
        date_part, time_part, number = match.groups()
        dt = datetime.strptime(
            date_part + "_" + time_part, "%Y-%m-%d_%H-%M"
        )
        return (dt, int(number or 1))

    # Previous format with seconds.
    match = re.fullmatch(
        r"s(\d{4}-\d{2}-\d{2})_(\d{2}-\d{2})-(\d{2})",
        name
    )
    if match:
        date_part, time_part, seconds = match.groups()
        dt = datetime.strptime(
            date_part + "_" + time_part, "%Y-%m-%d_%H-%M"
        )
        return (dt, int(seconds))

    # Older format without the leading s.
    if re.fullmatch(r"\d{8}_\d{6}", name):
        dt = datetime.strptime(name, "%Y%m%d_%H%M%S")
        return (dt, 0)

    return (datetime.min, 0)


def previous_snapshot():
    if not SNAPSHOTS.exists():
        return None

    items = [
        item for item in SNAPSHOTS.iterdir()
        if item.is_dir()
        and not item.name.startswith(".")
        and snapshot_sort_key(item)[0] != datetime.min
        and load_manifest(item)
    ]
    items.sort(key=snapshot_sort_key)
    return items[-1] if items else None

def make_changes(folder, previous):
    current = load_manifest(folder)
    old = load_manifest(previous) if previous else {}

    new_files = sorted(set(current) - set(old))
    deleted = sorted(set(old) - set(current))
    edited = sorted(
        name for name in set(current) & set(old)
        if current[name]["sha256"] != old[name]["sha256"]
    )

    lines = [
        f"SNAPSHOT: {folder.name}",
        f"CREATED: {datetime.now().astimezone().isoformat()}",
        f"BASELINE: {'NO - compared with previous snapshot' if previous else 'YES - initial reference snapshot'}",
        "",
        f"EDITED ({len(edited)}):",
        *[f"[EDITED] {x}" for x in edited],
        "",
        f"NEW ({len(new_files)}):",
        *[f"[NEW] {x}" for x in new_files],
        "",
        f"DELETED ({len(deleted)}):",
        *[f"[DELETED] {x}" for x in deleted],
    ]

    (folder / "CHANGES.txt").write_text(
        "\n".join(lines) + "\n", encoding="utf-8"
    )

    diffs = folder / "DIFFS"
    diffs.mkdir(exist_ok=True)

    if previous:
        now_map = file_map(folder)
        old_map = file_map(previous)

        for name in edited:
            try:
                before = old_map[name].read_text(encoding="utf-8").splitlines(True)
                after = now_map[name].read_text(encoding="utf-8").splitlines(True)
            except (UnicodeDecodeError, OSError):
                continue

            diff = difflib.unified_diff(
                before, after,
                fromfile=f"previous/{name}",
                tofile=f"current/{name}"
            )
            content = "".join(diff)
            if content:
                safe_name = name.replace("/", "__") + ".diff"
                (diffs / safe_name).write_text(content, encoding="utf-8")

    print("\n" + CYAN + "CHANGE REPORT" + RESET)
    for name in edited:
        print(YELLOW + "[EDITED] " + RESET + name)
    for name in new_files:
        print(GREEN + "[NEW] " + RESET + name)
    for name in deleted:
        print(RED + "[DELETED] " + RESET + name)

    if not edited and not new_files and not deleted:
        print("No changes detected.")

    return len(edited), len(new_files), len(deleted)

def retention():
    cutoff = datetime.now() - timedelta(days=RETENTION_DAYS)
    removed = 0

    if not SNAPSHOTS.exists():
        return

    for item in SNAPSHOTS.iterdir():
        if not item.is_dir() or item.name.startswith("."):
            continue

        created = snapshot_sort_key(item)[0]
        if created == datetime.min:
            continue

        if created < cutoff:
            shutil.rmtree(item)
            removed += 1
            log(f"Expired snapshot removed: {item.name}")

    log(f"Retention cleanup complete. Removed: {removed}")

def replace_directory(staging, target):
    old = target.with_name(target.name + ".old")
    if old.exists():
        shutil.rmtree(old)
    if target.exists():
        target.rename(old)
    try:
        staging.rename(target)
    except Exception:
        if old.exists() and not target.exists():
            old.rename(target)
        raise
    if old.exists():
        shutil.rmtree(old)

def backup():
    secure(ROOT)
    secure(SNAPSHOTS)
    secure(LOGS)

    now = datetime.now()
    base_name = "s(" + now.strftime("%Y-%m-%d") + ")_(" + now.strftime("%H-%M") + ")"
    name = base_name
    number = 2

    while (SNAPSHOTS / name).exists():
        name = f"{base_name}_({number})"
        number += 1

    snapshot = SNAPSHOTS / name
    temp = SNAPSHOTS / (".tmp_" + name)

    previous = previous_snapshot()
    log("Starting backup.")

    try:
        copy_project(temp)
        write_manifest(temp)
        temp.rename(snapshot)
        make_changes(snapshot, previous)

        latest_temp = ROOT / ".latest_tmp"
        if latest_temp.exists():
            shutil.rmtree(latest_temp)

        copy_project(latest_temp)
        write_manifest(latest_temp)
        replace_directory(latest_temp, LATEST)

        log(f"Snapshot created: {name}")
        log("Latest updated.")
        retention()

        print("\nSnapshot:", snapshot)
        print("Latest:", LATEST)
    except Exception:
        if temp.exists():
            shutil.rmtree(temp, ignore_errors=True)
        log("ERROR: Backup failed.")
        raise

def list_snapshots():
    if not SNAPSHOTS.exists():
        print("No snapshots.")
        return
    for p in sorted(SNAPSHOTS.iterdir(), key=snapshot_sort_key):
        if not p.is_dir() or not p.name.startswith("s"):
            continue
        manifest = load_manifest(p)
        print(f"{p.name} | {len(manifest)} files")

def restore(name):
    snapshot = (SNAPSHOTS / name).resolve()
    if snapshot.parent != SNAPSHOTS.resolve() or not snapshot.is_dir():
        raise ValueError("Invalid snapshot name.")

    manifest = load_manifest(snapshot)
    if not manifest:
        raise ValueError("Snapshot manifest missing or empty.")

    print(f"Snapshot: {name}")
    print(f"Files: {len(manifest)}")
    print("Existing files will be overwritten; extra files will remain.")

    if input("Type RESTORE to continue: ") != "RESTORE":
        print("Cancelled.")
        return

    print("Creating safety backup...")
    backup()

    restored = 0
    for relative in manifest:
        rel = Path(relative)
        if rel.is_absolute() or ".." in rel.parts:
            raise ValueError("Unsafe path in manifest.")

        source = snapshot / rel
        target = PROJECT / rel
        if not source.is_file():
            raise ValueError(f"Missing file: {relative}")

        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        restored += 1

    log(f"Restored {restored} files from {name}.")
    print(f"Restore complete: {restored} files.")

def show_diff(name):
    folder = SNAPSHOTS / name / "DIFFS"
    if not folder.is_dir():
        raise ValueError("No DIFFS folder for this snapshot.")

    for path in sorted(folder.glob("*.diff")):
        print("\n" + CYAN + str(path.name) + RESET)
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.startswith("+++") or line.startswith("---"):
                print(CYAN + line + RESET)
            elif line.startswith("+"):
                print(GREEN + line + RESET)
            elif line.startswith("-"):
                print(RED + line + RESET)
            else:
                print(line)

def main():
    parser = argparse.ArgumentParser(description="Website backup manager")
    commands = parser.add_subparsers(dest="cmd", required=True)

    commands.add_parser("backup")
    commands.add_parser("list")

    r = commands.add_parser("restore")
    r.add_argument("snapshot")

    d = commands.add_parser("diff")
    d.add_argument("snapshot")

    args = parser.parse_args()

    if args.cmd == "backup":
        backup()
    elif args.cmd == "list":
        list_snapshots()
    elif args.cmd == "restore":
        restore(args.snapshot)
    elif args.cmd == "diff":
        show_diff(args.snapshot)

if __name__ == "__main__":
    main()
