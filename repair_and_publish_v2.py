#!/usr/bin/env python3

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

BACKUP_DIR = Path(tempfile.mkdtemp(prefix="matrix-site-safe-"))
BACKUPS = {}
COMMITTED = False

FILES_TO_BACKUP = [
    ".gitignore",
    "package.json",
    "tsconfig.json",
    "cf.py",
    "package-lock.json",
    ".cf_config.example",
]

PUBLISH_FILES = [
    ".gitignore",
    ".cf_config.example",
    "cf.py",
    "worker.ts",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
]


def run(command):
    print("\n▶", " ".join(map(str, command)), flush=True)
    subprocess.run(command, cwd=ROOT, check=True)


def backup_file(name):
    path = ROOT / name

    if path in BACKUPS:
        return

    if path.exists():
        target = BACKUP_DIR / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        BACKUPS[path] = target
    else:
        BACKUPS[path] = None


def rollback():
    print("\n⚠️ بازگردانی تغییرات ...")

    subprocess.run(
        ["git", "reset", "--quiet"],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    for path, saved in reversed(list(BACKUPS.items())):
        if saved is None:
            if path.exists():
                path.unlink()
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(saved, path)

    shutil.rmtree(BACKUP_DIR, ignore_errors=True)
    print("✅ فایل‌های قبلی بازگردانده شدند.")


def replace_once(content, old, new, label):
    count = content.count(old)

    if count != 1:
        raise RuntimeError(
            f"{label}: انتظار یک الگو داشتم، ولی {count} مورد پیدا شد."
        )

    return content.replace(old, new, 1)


def check_git():
    if not (ROOT / ".git").exists():
        raise RuntimeError("پوشه Git پیدا نشد.")

    remote = subprocess.check_output(
        ["git", "remote", "get-url", "origin"],
        cwd=ROOT,
        text=True,
    ).strip()

    if "Matin-Creator-Developer/Website" not in remote:
        raise RuntimeError(f"GitHub origin غیرمنتظره است: {remote}")

    staged = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only"],
        cwd=ROOT,
        text=True,
    ).splitlines()

    if staged:
        raise RuntimeError(
            f"تغییرات Stage شده قبلی وجود دارند؛ ابتدا بررسی‌شان کن: {staged}"
        )

    branch = subprocess.check_output(
        ["git", "branch", "--show-current"],
        cwd=ROOT,
        text=True,
    ).strip()

    if not branch:
        raise RuntimeError("Branch فعلی Git مشخص نیست.")

    return branch


def repair_gitignore():
    content = """# Cloudflare credentials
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

    (ROOT / ".gitignore").write_text(content, encoding="utf-8")


def repair_package():
    path = ROOT / "package.json"
    package = json.loads(path.read_text(encoding="utf-8"))

    package.setdefault("scripts", {})
    package["scripts"]["build"] = "tsc -p tsconfig.json"

    package.setdefault("devDependencies", {})
    package["devDependencies"].setdefault(
        "typescript", "^5.6.3"
    )
    package["devDependencies"].setdefault(
        "@cloudflare/workers-types", "^5.20261216.1"
    )

    path.write_text(
        json.dumps(package, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def repair_tsconfig():
    config = {
        "compilerOptions": {
            "target": "ES2022",
            "module": "ESNext",
            "moduleResolution": "bundler",
            "lib": ["ES2022"],
            "types": ["@cloudflare/workers-types"],
            "strict": False,
            "noImplicitAny": False,
            "noEmit": False,
            "noEmitOnError": True,
            "outDir": "dist",
            "rootDir": ".",
            "skipLibCheck": True,
            "esModuleInterop": True,
            "resolveJsonModule": True,
            "allowJs": True,
            "forceConsistentCasingInFileNames": True,
        },
        "include": ["worker.ts"],
        "exclude": ["node_modules", "dist"],
    }

    (ROOT / "tsconfig.json").write_text(
        json.dumps(config, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def repair_cf():
    path = ROOT / "cf.py"
    cf = path.read_text(encoding="utf-8")

    # worker.js برای pull و diff باقی می‌ماند.
    # فایل Deploy از خروجی TypeScript ساخته می‌شود.
    cf = replace_once(
        cf,
        'WORKER_FILE = HERE / "worker.js"',
        'WORKER_FILE = HERE / "worker.js"\n'
        'BUILD_FILE = HERE / "dist" / "worker.js"',
        "تعریف مسیر Build",
    )

    # Secretها با keep_bindings حفظ می‌شوند.
    cf = replace_once(
        cf,
        '        "bindings": [],',
        '        "bindings": [],\n'
        '        "keep_bindings": ["secret_text"],\n'
        '        "keep_assets": True,',
        "تنظیم حفظ Secret و Assets",
    )

    # assets و version_metadata از Bindingها حذف نمی‌شوند.
    pattern = (
        r'        elif btype in \("assets", "version_metadata"\):\n'
        r'            #.*\n'
        r'            continue'
    )

    cf, count = re.subn(
        pattern,
        '        elif btype in ("assets", "version_metadata"):\n'
        '            pass',
        cf,
        count=1,
    )

    if count != 1:
        raise RuntimeError(
            "بخش Bindingهای assets/version_metadata پیدا نشد."
        )

    # جایگزینی کامل push برای جلوگیری از باقی‌ماندن منطق قدیمی.
    start = cf.find("@app.command()\ndef push(")
    end = cf.find("\n\nif __name__ == \"__main__\":", start)

    if start < 0 or end < 0:
        raise RuntimeError("محدوده تابع push پیدا نشد.")

    new_push = r'''@app.command()
def push(
    skip_check: bool = typer.Option(
        False,
        "--skip-check",
        help="چک جداگانه TS را رد کن؛ Build همچنان انجام می‌شود",
    ),
):
    """Build و آپلود نسخه TypeScript به Cloudflare با بکاپ اجباری."""

    if not TS_FILE.exists():
        console.print("[bold red]❌ worker.ts وجود ندارد.[/bold red]")
        raise typer.Exit(1)

    # ۱. بررسی جداگانه TypeScript
    if not skip_check:
        tsc_bin = HERE / "node_modules" / ".bin" / "tsc"

        if not tsc_bin.exists():
            console.print(
                "[bold red]❌ TypeScript نصب نیست. npm install اجرا کن.[/bold red]"
            )
            raise typer.Exit(1)

        console.print("[cyan]در حال بررسی TypeScript ...[/cyan]")

        proc = subprocess.run(
            [str(tsc_bin), "--noEmit"],
            cwd=str(HERE),
            capture_output=True,
            text=True,
        )

        if proc.returncode != 0:
            console.print("[bold red]❌ خطای TypeScript؛ Deploy لغو شد.[/bold red]")
            if proc.stdout:
                console.print(proc.stdout[:4000])
            if proc.stderr:
                console.print(proc.stderr[:4000])
            raise typer.Exit(1)

        console.print("[bold green]✅ بررسی TypeScript موفق بود.[/bold green]")

    # ۲. Build واقعی
    console.print("[cyan]در حال ساخت dist/worker.js ...[/cyan]")

    build = subprocess.run(
        ["npm", "run", "build"],
        cwd=str(HERE),
        capture_output=True,
        text=True,
    )

    if build.returncode != 0:
        console.print("[bold red]❌ Build ناموفق؛ آپلود لغو شد.[/bold red]")
        if build.stdout:
            console.print(build.stdout[-5000:])
        if build.stderr:
            console.print(build.stderr[-5000:])
        raise typer.Exit(1)

    if not BUILD_FILE.is_file() or BUILD_FILE.stat().st_size == 0:
        console.print("[bold red]❌ خروجی Build معتبر نیست.[/bold red]")
        raise typer.Exit(1)

    console.print(
        f"[green]✅ Build آماده است: {BUILD_FILE} "
        f"({BUILD_FILE.stat().st_size} bytes)[/green]"
    )

    # ۳. دریافت تنظیمات اتصال
    acc_id, token = load_config()

    # ۴. بکاپ اجباری؛ شکست آن باید Deploy را متوقف کند.
    console.print("[cyan]در حال بکاپ از نسخه فعلی Cloudflare ...[/cyan]")

    try:
        current = fetch_worker_code(acc_id, token)
        BACKUP_FILE.parent.mkdir(parents=True, exist_ok=True)
        BACKUP_FILE.write_bytes(current)
    except Exception as e:
        console.print(f"[bold red]❌ بکاپ ناموفق بود: {e}[/bold red]")
        raise typer.Exit(1)

    console.print(
        f"[green]✅ بکاپ ذخیره شد: {BACKUP_FILE} "
        f"({len(current)} bytes)[/green]"
    )

    # ۵. دریافت تنظیمات فعلی
    console.print("[cyan]در حال خواندن تنظیمات Worker ...[/cyan]")

    try:
        settings = fetch_worker_settings(acc_id, token)
        meta = build_metadata_from_settings(settings)
    except Exception as e:
        console.print(f"[bold red]❌ دریافت تنظیمات ناموفق بود: {e}[/bold red]")
        raise typer.Exit(1)

    console.print(
        f"[dim]compatibility_date: {meta.get('compatibility_date')}[/dim]"
    )

    console.print(
        f"[dim]bindings: "
        f"{[b.get('name') + ':' + b.get('type') for b in meta['bindings']]}[/dim]"
    )

    # ۶. آپلود خروجی Build
    code = BUILD_FILE.read_bytes()

    url = (
        f"{API_BASE}/accounts/{acc_id}/workers/scripts/{WORKER_NAME}"
    )

    files = {
        "metadata": (
            None,
            json.dumps(meta),
            "application/json",
        ),
        "worker.js": (
            "worker.js",
            code,
            "application/javascript+module",
        ),
    }

    console.print(f"[cyan]در حال آپلود ({len(code)} bytes) ...[/cyan]")

    try:
        res = requests.put(
            url,
            headers=auth_headers(token),
            files=files,
            timeout=120,
        )
        result = res.json()
    except Exception as e:
        console.print(f"[bold red]❌ خطای ارتباط با Cloudflare: {e}[/bold red]")
        console.print(f"[yellow]بکاپ موجود است: {BACKUP_FILE}[/yellow]")
        raise typer.Exit(1)

    if res.ok and result.get("success"):
        console.print("[bold green]🔥 Worker با موفقیت Deploy شد.[/bold green]")
        console.print("[dim]بررسی: curl https://backend.matin-mohammadi.ir/[/dim]")
    else:
        console.print(
            f"[bold red]❌ آپلود ناموفق بود — HTTP {res.status_code}[/bold red]"
        )
        try:
            console.print_json(data=result)
        except Exception:
            console.print(res.text)

        console.print(f"[yellow]بکاپ موجود است: {BACKUP_FILE}[/yellow]")
        raise typer.Exit(1)
'''

    cf = cf[:start] + new_push + cf[end:]

    path.write_text(cf, encoding="utf-8")


def main():
    global COMMITTED

    if not (ROOT / "worker.ts").is_file():
        raise RuntimeError("worker.ts پیدا نشد.")

    branch = check_git()

    print("✅ Git و فایل منبع بررسی شدند.")

    for name in FILES_TO_BACKUP:
        backup_file(name)

    print("✅ بکاپ فایل‌های محلی گرفته شد.")

    repair_gitignore()
    repair_package()
    repair_tsconfig()
    repair_cf()

    example = (
        "YOUR_CLOUDFLARE_ACCOUNT_ID\n"
        "YOUR_CLOUDFLARE_API_TOKEN\n"
    )

    (ROOT / ".cf_config.example").write_text(
        example,
        encoding="utf-8",
    )

    print("\n✅ فایل‌های پروژه اصلاح شدند.")

    # نصب وابستگی‌ها
    run(["npm", "install", "--no-audit", "--no-fund"])

    # Build
    run(["npm", "run", "build"])

    output = ROOT / "dist" / "worker.js"

    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError("dist/worker.js ساخته نشده یا خالی است.")

    print(
        f"\n✅ Build موفق: {output} "
        f"({output.stat().st_size} bytes)"
    )

    # اطمینان از Ignore بودن فایل‌های حساس و تولیدی
    for name in [".cf_config", "worker.js", "dist", "node_modules"]:
        result = subprocess.run(
            ["git", "check-ignore", "-q", name],
            cwd=ROOT,
        )

        if result.returncode != 0:
            raise RuntimeError(f"{name} در .gitignore نیست.")

    print("✅ فایل‌های محرمانه و خروجی Build در Git نادیده گرفته می‌شوند.")

    # Stage فقط فایل‌های مجاز
    for name in PUBLISH_FILES:
        if not (ROOT / name).is_file():
            raise RuntimeError(f"فایل لازم موجود نیست: {name}")

    run(["git", "add", "--"] + PUBLISH_FILES)

    staged = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only"],
        cwd=ROOT,
        text=True,
    ).splitlines()

    if set(staged) != set(PUBLISH_FILES):
        raise RuntimeError(f"فهرست فایل‌های Stage شده غیرمنتظره است: {staged}")

    run(["git", "diff", "--cached", "--check"])

    # کنترل نهایی عدم انتشار فایل محرمانه
    forbidden = {
        ".cf_config",
        "worker.js",
        "worker.js.bak",
    }

    if forbidden.intersection(staged):
        raise RuntimeError("فایل محرمانه یا خروجی محلی در Stage دیده شد.")

    print("\nفایل‌های آماده انتشار:")
    for name in sorted(staged):
        print(" •", name)

    # Commit
    run([
        "git",
        "commit",
        "-m",
        "Repair Worker TypeScript build and deployment pipeline",
    ])

    COMMITTED = True

    # Push
    run(["git", "push", "-u", "origin", branch])

    print("\n🎉 اصلاحات با موفقیت به GitHub ارسال شدند.")
    shutil.rmtree(BACKUP_DIR, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"\n❌ خطا: {error}")

        if not COMMITTED:
            rollback()
        else:
            print(
                "\n⚠️ Commit محلی انجام شده، اما ادامه عملیات شکست خورد. "
                "Commit حفظ شده است."
            )
            shutil.rmtree(BACKUP_DIR, ignore_errors=True)

        sys.exit(1)
