from pathlib import Path
from datetime import datetime
import re
import py_compile
import shutil
import sys

p = Path("backup.py")
source = p.read_text(encoding="utf-8")

# Create a timestamped safety copy before editing.
backup = p.with_name(
    "backup.py.pre_parentheses_" +
    datetime.now().strftime("%Y%m%d_%H%M%S")
)
shutil.copy2(p, backup)

# Replace previous_snapshot with chronological sorting
start = source.index("def previous_snapshot():")
end = source.index("\ndef make_changes(", start)

previous_code = '''def snapshot_sort_key(path):
    match = re.fullmatch(
        r"s\\((\\d{4}-\\d{2}-\\d{2})\\)_\\((\\d{2}-\\d{2})\\)(?:_\\((\\d+)\\))?",
        path.name
    )
    if match:
        date_part, time_part, number = match.groups()
        dt = datetime.strptime(
            date_part + "_" + time_part, "%Y-%m-%d_%H-%M"
        )
        return (dt, int(number or 1))

    # Support legacy snapshot names.
    legacy = re.fullmatch(
        r"s(\\d{4}-\\d{2}-\\d{2})_(\\d{2}-\\d{2})(?:-(\\d{2}))?",
        path.name
    )
    if legacy:
        date_part, time_part, seconds = legacy.groups()
        dt = datetime.strptime(
            date_part + "_" + time_part, "%Y-%m-%d_%H-%M"
        )
        return (dt, int(seconds or 0))

    old = re.fullmatch(r"(\\d{8})_(\\d{6})", path.name)
    if old:
        dt = datetime.strptime(path.name, "%Y%m%d_%H%M%S")
        return (dt, 0)

    return (datetime.min, 0)


def previous_snapshot():
    if not SNAPSHOTS.exists():
        return None
    items = [
        item for item in SNAPSHOTS.iterdir()
        if item.is_dir()
        and not item.name.startswith(".")
        and load_manifest(item)
    ]
    items.sort(key=snapshot_sort_key)
    return items[-1] if items else None
'''

source = source[:start] + previous_code + source[end:]

# Replace retention with support for new and legacy formats.
start = source.index("def retention():")
end = source.index("\ndef replace_directory(", start)

retention_code = '''def retention():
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

source = source[:start] + retention_code + source[end:]

# Change minute-based name and add (2), (3), ...
old = '''    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M")
    name = "s" + stamp
    snapshot = SNAPSHOTS / name
    temp = SNAPSHOTS / (".tmp_" + name)

    if snapshot.exists():
        raise RuntimeError("Snapshot already exists.")
'''

new = '''    now = datetime.now()
    stamp = now.strftime("%Y-%m-%d)_(%H-%M")
    base_name = "s(" + stamp + ")"
    name = base_name
    number = 2

    while (SNAPSHOTS / name).exists():
        name = f"{base_name}_({number})"
        number += 1

    snapshot = SNAPSHOTS / name
    temp = SNAPSHOTS / (".tmp_" + name)
'''

if old not in source:
    print("ERROR: Could not find the expected backup() naming section.")
    print("Original file is unchanged. Safety copy:", backup)
    sys.exit(1)

source = source.replace(old, new, 1)

# Make listing chronological rather than alphabetical.
old_list = '    for p in sorted(SNAPSHOTS.iterdir()):'
new_list = '''    for p in sorted(
        SNAPSHOTS.iterdir(), key=snapshot_sort_key
    ):'''

if old_list not in source:
    print("ERROR: Could not find the snapshot listing section.")
    print("Original file is unchanged. Safety copy:", backup)
    sys.exit(1)

source = source.replace(old_list, new_list, 1)

# Ensure the re module is imported.
if not re.search(r"^import re\\s*$", source, re.M):
    source = source.replace(
        "from pathlib import Path",
        "from pathlib import Path\\nimport re",
        1
    )

p.write_text(source, encoding="utf-8")

try:
    py_compile.compile(str(p), doraise=True)
except Exception:
    shutil.copy2(backup, p)
    print("ERROR: Compilation failed. Original backup.py restored.")
    print("Safety copy:", backup)
    raise

print("SUCCESS: Snapshot naming updated.")
print("Format: s(YYYY-MM-DD)_(HH-MM)")
print("Duplicates: _(2), _(3), _(4), ...")
print("Retention: 30 days, including legacy formats.")
print("Previous snapshots remain unchanged.")
print("Safety copy:", backup)
