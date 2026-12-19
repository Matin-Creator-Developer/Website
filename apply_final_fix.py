from pathlib import Path
from datetime import datetime
import shutil
import re
import py_compile
import sys

p = Path("backup.py")
source = p.read_text(encoding="utf-8")

# 1) Make a safety copy.
safety = p.with_name(
    "backup.py.safety_" + datetime.now().strftime("%Y%m%d_%H%M%S")
)
shutil.copy2(p, safety)

# 2) Ensure re is imported.
if not re.search(r"^import re$", source, re.M):
    source = source.replace("import difflib\n", "import difflib\nimport re\n", 1)

# 3) Replace snapshot sorting and previous_snapshot.
pattern = r"def previous_snapshot\(\):.*?(?=\ndef make_changes\()"

replacement = r'''def snapshot_sort_key(path):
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
'''

source, count = re.subn(pattern, lambda m: replacement, source, count=1, flags=re.S)
if count != 1:
    sys.exit("STOP: previous_snapshot section not found. No changes applied.")

# 4) Replace retention function.
pattern = r"def retention\(\):.*?(?=\ndef replace_directory\()"

replacement = '''def retention():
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
'''

source, count = re.subn(pattern, lambda m: replacement, source, count=1, flags=re.S)
if count != 1:
    sys.exit("STOP: retention section not found. No changes applied.")

# 5) Replace the old snapshot naming lines in backup().
old = '''    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M")
    name = "s" + stamp
    snapshot = SNAPSHOTS / name
    temp = SNAPSHOTS / (".tmp_" + name)

    if snapshot.exists():
        raise RuntimeError("Snapshot already exists.")
'''

new = '''    now = datetime.now()
    base_name = "s(" + now.strftime("%Y-%m-%d") + ")_(" + now.strftime("%H-%M") + ")"
    name = base_name
    number = 2

    while (SNAPSHOTS / name).exists():
        name = f"{base_name}_({number})"
        number += 1

    snapshot = SNAPSHOTS / name
    temp = SNAPSHOTS / (".tmp_" + name)
'''

if old not in source:
    sys.exit("STOP: backup naming section not found. No changes applied.")
source = source.replace(old, new, 1)

# 6) Sort the list chronologically.
old = "    for p in sorted(SNAPSHOTS.iterdir()):"
new = "    for p in sorted(SNAPSHOTS.iterdir(), key=snapshot_sort_key):"

if old not in source:
    sys.exit("STOP: list_snapshots section not found. No changes applied.")
source = source.replace(old, new, 1)

# 7) Compile in memory before changing the real file.
try:
    compile(source, str(p), "exec")
except SyntaxError as e:
    sys.exit(f"STOP: syntax check failed at line {e.lineno}: {e.msg}. Original file untouched.")

# 8) Write and compile the actual file; restore on failure.
p.write_text(source, encoding="utf-8")

try:
    py_compile.compile(str(p), doraise=True)
except Exception:
    shutil.copy2(safety, p)
    sys.exit("ERROR: compilation failed. Original backup.py restored.")

print("Code updated and compiled successfully.")
print("Safety copy:", safety)

# 9) Archive old test snapshots only after successful code update.
snapshots = Path.home() / "backups" / "Website" / "snapshots"
archive_root = Path.home() / "backups" / "Website" / "archive"

if snapshots.exists():
    old_items = [
        item for item in snapshots.iterdir()
        if item.is_dir()
        and not item.name.startswith(".")
        and snapshot_sort_key(item)[0] != datetime.min
    ]

    if old_items:
        archive = archive_root / (
            "old_snapshots_" + datetime.now().strftime("%Y%m%d_%H%M%S")
        )
        archive.mkdir(parents=True, exist_ok=True)

        for item in old_items:
            shutil.move(str(item), str(archive / item.name))

        print(f"Archived {len(old_items)} old snapshots to:")
        print(archive)
    else:
        print("No old snapshots to archive.")

print("New naming format: s(YYYY-MM-DD)_(HH-MM)")
print("Duplicate names: _(2), _(3), _(4), ...")
print("Retention: 30 days.")
