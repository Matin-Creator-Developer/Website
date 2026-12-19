#!/usr/bin/env bash
set -euo pipefail

WORKDIR="${HOME}/matrix-site"
cd "$WORKDIR"

python3 - <<'PYEOF'
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path.home() / "matrix-site"
os.chdir(ROOT)

backup_dir = Path(tempfile.mkdtemp(prefix="matrix-site-backup-"))
backups = {}
committed = False

def run(command):
    print("\n▶", " ".join(map(str, command)), flush=True)
    subprocess.run(command, cwd=ROOT, check=True)

def backup_file(path):
    path = Path(path)
    if path in backups:
        return

    if path.exists():
        target = backup_dir / str(path.relative_to(ROOT))
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        backups[path] = target
    else:
        backups[path] = None

def cleanup_backups():
    shutil.rmtree(backup_dir, ignore_errors=True)

def rollback():
    print("\n⚠️ در حال بازگردانی فایل‌ها ...")
    for path, saved in reversed(list(backups.items())):
        if saved is None:
            if path.exists():
                path.unlink()
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(saved, path)
    cleanup_backups()
    print("✅ فایل‌های قبلی بازگردانده شدند.")

def replace_once(content, old, new, label):
    count = content.count(old)
    if count != 1:
        raise RuntimeError(
            f"الگوی مورد انتظار برای {label} باید دقیقاً یک‌بار باشد؛ تعداد: {count}"
        )
    return content.replace(old, new, 1)

try:
    required = [
        ".gitignore",
        "package.json",
        "tsconfig.json",
        "cf.py",
        "worker.ts",
    ]

    for name in required:
        if not (ROOT / name).is_file():
            raise RuntimeError(f"فایل ضروری پیدا نشد: {name}")

    # فقط تغییر شناخته‌شده‌ی فعلی cf.py مجاز است.
    status = subprocess.check_output(
        ["git", "status", "--porcelain"],
        cwd=ROOT,
        text=True
    ).splitlines()

    if sorted(status) != sorted([" M cf.py", "?? repair_and_publish.sh"]):
        raise RuntimeError(
            "وضعیت Git با وضعیت بررسی‌شده مطابقت ندارد. "
            f"تغییرات فعلی: {status}"
        )

    staged = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only"],
        cwd=ROOT,
        text=True
    ).strip()

    if staged:
        raise RuntimeError("فایل‌های staged قبلی وجود دارند؛ ابتدا آن‌ها را بررسی کن.")

    branch = subprocess.check_output(
        ["git", "branch", "--show-current"],
        cwd=ROOT,
        text=True
    ).strip()

    if not branch:
        raise RuntimeError("Git branch مشخص نیست.")

    remote = subprocess.check_output(
        ["git", "remote", "get-url", "origin"],
        cwd=ROOT,
        text=True
    ).strip()

    if "Matin-Creator-Developer/Website" not in remote:
        raise RuntimeError(f"آدرس origin غیرمنتظره است: {remote}")

    # تمام فایل‌هایی که ممکن است تغییر کنند، پیش از ویرایش بکاپ می‌شوند.
    backup_names = [
        ".gitignore",
        "package.json",
        "tsconfig.json",
        "cf.py",
        "package-lock.json",
        ".cf_config.example",
        "dist/worker.js",
    ]

    for name in backup_names:
        backup_file(ROOT / name)

    # 1. اصلاح .gitignore
    gitignore = """# Cloudflare credentials
.cf_config

# Local generated Worker files
worker.js
worker.js.bak
dist/

# Dependencies
node_modules/

# Local environment files
.env
.env.*
"""

    (ROOT / ".gitignore").write_text(gitignore, encoding="utf-8")

    # 2. اصلاح package.json
    package = json.loads(
        (ROOT / "package.json").read_text(encoding="utf-8")
    )

    package.setdefault("scripts", {})
    package["scripts"]["build"] = "tsc -p tsconfig.json"

    (ROOT / "package.json").write_text(
        json.dumps(package, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8"
    )

    # 3. اصلاح tsconfig.json
    tsconfig = json.loads(
        (ROOT / "tsconfig.json").read_text(encoding="utf-8")
    )

    options = tsconfig.setdefault("compilerOptions", {})
    options["noEmit"] = False
    options["noEmitOnError"] = True
    options["outDir"] = "dist"
    options["rootDir"] = "."

    (ROOT / "tsconfig.json").write_text(
        json.dumps(tsconfig, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8"
    )

    # 4. اصلاح cf.py بدون حذف تغییر فعلی --skip-check
    cf = (ROOT / "cf.py").read_text(encoding="utf-8")

    cf = replace_once(
        cf,
        'WORKER_FILE = HERE / "worker.js"',
        'WORKER_FILE = HERE / "dist" / "worker.js"',
        "مسیر فایل خروجی Worker"
    )

    cf = replace_once(
        cf,
        "    WORKER_FILE.write_bytes(code)",
        "    WORKER_FILE.parent.mkdir(parents=True, exist_ok=True)\n"
        "    WORKER_FILE.write_bytes(code)",
        "ساخت پوشه در pull"
    )

    # Build باید پیش از بررسی وجود فایل خروجی اجرا شود.
    push_start = cf.find("def push(")
    if push_start < 0:
        raise RuntimeError("تابع push در cf.py پیدا نشد.")

    check_pos = cf.find(
        "    if not WORKER_FILE.exists():",
        push_start
    )

    if check_pos < 0:
        raise RuntimeError("بررسی وجود Worker در تابع push پیدا نشد.")

    build_code = """    # Build واقعی TypeScript قبل از آپلود
    console.print("[cyan]در حال Build کردن Worker ...[/cyan]")
    build_proc = subprocess.run(
        ["npm", "run", "build"],
        cwd=str(HERE),
        capture_output=True,
        text=True,
    )
    if build_proc.returncode != 0:
        console.print("[bold red]❌ Build ناموفق بود؛ آپلود لغو شد.[/bold red]")
        if build_proc.stdout:
            console.print(build_proc.stdout[-4000:])
        if build_proc.stderr:
            console.print(build_proc.stderr[-4000:])
        raise typer.Exit(1)
    console.print("[bold green]✅ Build موفق بود.[/bold green]")

"""

    cf = cf[:check_pos] + build_code + cf[check_pos:]

    # شکست بکاپ باید جلوی ادامه‌ی Deploy را بگیرد.
    cf = replace_once(
        cf,
        'console.print("[bold yellow]⚠️ بکاپ نشد: {e}[/bold yellow]")',
        'console.print(f"[bold red]❌ بکاپ نشد: {e}[/bold red]")\n'
        '            raise typer.Exit(1)',
        "اجباری کردن بکاپ"
    )

    # تنظیمات حفظ Secretها و Assets
    cf = replace_once(
        cf,
        '        "bindings": [],',
        '        "bindings": [],\n'
        '        "keep_bindings": ["secret_text"],\n'
        '        "keep_assets": True,',
        "حفظ Secret و Assets"
    )

    # Binding نوع assets حذف نشود.
    cf = replace_once(
        cf,
        '        elif btype in ("assets", "version_metadata"):\n'
        '            # asset bindings رو CF از فیلد جدا مدیریت می‌کنه، اینجا نادیده بگیر\n'
        '            continue',
        '        elif btype == "version_metadata":\n'
        '            continue',
        "حفظ Binding مربوط به Assets"
    )

    (ROOT / "cf.py").write_text(cf, encoding="utf-8")

    # 5. فایل نمونه؛ هیچ مقدار واقعی داخل آن قرار نمی‌گیرد.
    example = (
        "YOUR_CLOUDFLARE_ACCOUNT_ID\n"
        "YOUR_CLOUDFLARE_API_TOKEN\n"
    )

    (ROOT / ".cf_config.example").write_text(
        example,
        encoding="utf-8"
    )

    print("\n✅ اصلاح فایل‌ها انجام شد.")

    # 6. نصب وابستگی‌ها و تولید lockfile
    run([
        "npm", "install",
        "--no-audit",
        "--no-fund"
    ])

    # 7. Build واقعی
    run(["npm", "run", "build"])

    output = ROOT / "dist" / "worker.js"
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError("خروجی dist/worker.js ساخته نشده یا خالی است.")

    print(f"\n✅ خروجی Build: {output} ({output.stat().st_size} bytes)")

    # 8. بررسی فایل‌های مجاز برای انتشار
    allowed = [
        ".gitignore",
        ".cf_config.example",
        "cf.py",
        "worker.ts",
        "package.json",
        "package-lock.json",
        "tsconfig.json",
    ]

    for name in allowed:
        if not (ROOT / name).is_file():
            raise RuntimeError(f"فایل لازم برای انتشار وجود ندارد: {name}")

    # فایل محرمانه هرگز نباید وارد Git شود.
    if ".cf_config" in subprocess.check_output(
        ["git", "check-ignore", ".cf_config"],
        cwd=ROOT,
        text=True
    ):
        print("✅ .cf_config همچنان Ignore است.")

    # 9. فقط فایل‌های مشخص‌شده stage می‌شوند.
    run(["git", "add", "--"] + allowed)

    staged_files = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only"],
        cwd=ROOT,
        text=True
    ).splitlines()

    if set(staged_files) != set(allowed):
        raise RuntimeError(
            f"فهرست فایل‌های Stage شده غیرمنتظره است: {staged_files}"
        )

    run(["git", "diff", "--cached", "--check"])

    print("\nفایل‌های آماده انتشار:")
    for name in staged_files:
        print(" •", name)

    # 10. Commit
    run([
        "git", "commit",
        "-m",
        "Prepare Cloudflare Worker source and build pipeline"
    ])
    committed = True

    # 11. Push
    run(["git", "push", "-u", "origin", branch])

    print("\n🎉 اصلاحات با موفقیت به GitHub ارسال شدند.")
    cleanup_backups()

except Exception as error:
    print(f"\n❌ خطا: {error}")

    if not committed:
        try:
            subprocess.run(
                ["git", "reset"],
                cwd=ROOT,
                check=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL
            )
            rollback()
        except Exception as rollback_error:
            print(f"❌ خطا در بازگردانی: {rollback_error}")
    else:
        print(
            "\n⚠️ Commit ساخته شده است؛ "
            "برای جلوگیری از حذف Commit، فایل‌ها بازگردانده نشدند."
        )
        cleanup_backups()

    sys.exit(1)

PYEOF
