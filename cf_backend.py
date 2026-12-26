#!/usr/bin/env python3
"""
cf.py — دستیار Cloudflare Worker برای matrix-site (backend.matin-mohammadi.ir)
- pull : دانلود worker.js از Cloudflare
- push : آپلود worker.js محلی، با حفظ کامل D1 و secrets
"""
import json
import os
import re
import sys
import subprocess
from pathlib import Path

import requests
import typer
from rich.console import Console

app = typer.Typer(help="دستیار Cloudflare Worker برای backend.matin-mohammadi.ir 🚀")
console = Console()

HERE = Path(__file__).resolve().parent
CONFIG_FILE = HERE / ".cf_config"
WORKER_FILE = HERE / "worker.js"
BUILD_FILE = HERE / "dist" / "worker.js"
TS_FILE = HERE / "worker.ts"
BACKUP_FILE = HERE / "worker.js.bak"
WORKER_NAME = "my-website"
API_BASE = "https://api.cloudflare.com/client/v4"


def load_config():
    lines = [x.strip() for x in CONFIG_FILE.read_text(encoding="utf-8").splitlines() if x.strip()]
    if len(lines) < 2:
        console.print("[bold red]❌ .cf_config ناقصه (account_id و token لازمه)[/bold red]")
        raise SystemExit(1)
    return lines[0], lines[1]


def auth_headers(token):
    return {"Authorization": f"Bearer {token}"}


def extract_worker_js_from_multipart(raw: bytes) -> bytes:
    """استخراج بدنه‌ی worker.js از پاسخ multipart/form-data کلودفلر."""
    m = re.search(rb'name="worker\.js".*?\r\n\r\n(.*?)\r\n--[-\w]+', raw, re.S)
    if not m:
        raise RuntimeError("نتونستم worker.js رو از پاسخ multipart استخراج کنم")
    return m.group(1)


def fetch_worker_code(acc_id: str, token: str) -> bytes:
    url = f"{API_BASE}/accounts/{acc_id}/workers/scripts/{WORKER_NAME}"
    res = requests.get(url, headers=auth_headers(token))
    if res.status_code != 200:
        raise RuntimeError(f"خطا در دانلود worker: HTTP {res.status_code}\n{res.text[:500]}")
    return extract_worker_js_from_multipart(res.content)


def fetch_worker_settings(acc_id: str, token: str) -> dict:
    url = f"{API_BASE}/accounts/{acc_id}/workers/scripts/{WORKER_NAME}/settings"
    res = requests.get(url, headers=auth_headers(token))
    if res.status_code != 200:
        raise RuntimeError(f"خطا در دریافت settings: HTTP {res.status_code}\n{res.text[:500]}")
    data = res.json()
    if not data.get("success"):
        raise RuntimeError(f"API error: {data.get('errors')}")
    return data["result"]


def build_metadata_from_settings(settings: dict) -> dict:
    """
    ساخت متادیتای امن برای PUT:
    - compatibility_date و compatibility_flags عیناً حفظ می‌شن
    - bindings فقط با type و name (و برای d1 با database_id) فرستاده می‌شن
    - secret_text بدون مقدار فرستاده می‌شه => Cloudflare مقدار فعلی رو نگه می‌داره
    - assets و kv_namespace و ... هم به همین شکل
    """
    meta = {
        "main_module": "worker.js",
        "compatibility_date": settings.get("compatibility_date"),
        "compatibility_flags": settings.get("compatibility_flags", []),
        "bindings": [],
        "keep_bindings": ["secret_text"],
        "keep_assets": True,
    }
    for b in settings.get("bindings", []):
        btype = b.get("type")
        entry = {"type": btype, "name": b.get("name")}
        if btype == "d1":
            entry["id"] = b.get("database_id") or b.get("id")
        elif btype == "kv_namespace":
            entry["namespace_id"] = b.get("namespace_id") or b.get("id")
        elif btype in ("r2_bucket",):
            entry["bucket_name"] = b.get("bucket_name")
        elif btype in ("plain_text",):
            # plain_text مقدار داره، ولی ما مقدار رو نمی‌فرستیم تا از سرور حفظ بشه
            # (Cloudflare plain_text بدون value رو قبول نمی‌کنه، پس باید value هم باشه)
            # => برای plain_text مقدار فعلی رو از settings بگیر و بفرست
            if "text" in b:
                entry["text"] = b["text"]
        elif btype == "secret_text":
            # از metadata حذفش می‌کنیم تا Cloudflare مقدار فعلی رو حفظ کنه
            continue
        elif btype == "service":
            entry["service"] = b.get("service")
            entry["environment"] = b.get("environment", "production")
        elif btype == "analytics_engine":
            entry["dataset"] = b.get("dataset")
        elif btype in ("assets", "version_metadata"):
            pass
        else:
            # نوع ناشناخته: فقط همون چیزی که هست رو نگه دار
            for k, v in b.items():
                if k not in ("name", "type"):
                    entry[k] = v
        meta["bindings"].append(entry)

    # placement, usage_model و ... رو هم نگه دار
    for key in ("placement", "usage_model", "logpush", "observability"):
        if key in settings and settings[key]:
            meta[key] = settings[key]

    return meta


@app.command()
def pull():
    """دانلود worker.js از Cloudflare"""
    acc_id, token = load_config()
    console.print(f"[cyan]در حال دانلود {WORKER_NAME} ... ⏳[/cyan]")
    try:
        code = fetch_worker_code(acc_id, token)
    except Exception as e:
        console.print(f"[bold red]❌ {e}[/bold red]")
        raise typer.Exit(1)
    WORKER_FILE.write_bytes(code)
    console.print(f"[bold green]✅ ذخیره شد: worker.js ({len(code)} بایت)[/bold green]")
    console.print("[dim]نکته: worker.ts دست نخورد (نسخه‌ی TS جداست)[/dim]")


@app.command()
def check():
    """بررسی worker.js با TypeScript (فقط چک، چیزی آپلود نمی‌شه)"""
    if not TS_FILE.exists():
        console.print("[bold yellow]⚠️ worker.ts وجود نداره.[/bold yellow]")
        raise typer.Exit(1)

    tsc_bin = HERE / "node_modules" / ".bin" / "tsc"
    if not tsc_bin.exists():
        console.print("[bold red]❌ tsc پیدا نشد. اجرا کن: npm install --save-dev typescript @cloudflare/workers-types[/bold red]")
        raise typer.Exit(1)

    console.print("[cyan]🛡️ در حال بررسی worker.ts با TypeScript ...[/cyan]")
    proc = subprocess.run(
        [str(tsc_bin), "--noEmit"],
        cwd=str(HERE),
        capture_output=True, text=True,
    )
    if proc.returncode == 0:
        console.print("[bold green]✅ هیچ اروری پیدا نشد.[/bold green]")
    else:
        console.print("[bold yellow]🔎 گزارش TypeScript:[/bold yellow]")
        if proc.stdout:
            console.print(proc.stdout[:4000])
        if proc.stderr:
            console.print(f"[bold red]{proc.stderr[:1000]}[/bold red]")


@app.command()
def diff():
    """نشون دادن تفاوت بین worker.js محلی و نسخه‌ی روی سرور"""
    acc_id, token = load_config()
    if not WORKER_FILE.exists():
        console.print("[bold yellow]⚠️ worker.js محلی وجود نداره.[/bold yellow]")
        raise typer.Exit(1)
    console.print("[cyan]در حال دریافت نسخه‌ی سرور ...[/cyan]")
    remote = fetch_worker_code(acc_id, token).decode("utf-8", "replace")
    local = WORKER_FILE.read_text(encoding="utf-8", errors="replace")
    import difflib
    d = list(difflib.unified_diff(
        remote.splitlines(), local.splitlines(),
        fromfile="remote/worker.js", tofile="local/worker.js", lineterm=""
    ))
    if not d:
        console.print("[bold green]✅ فایل محلی با سرور یکیه.[/bold green]")
    else:
        for ln in d[:200]:
            if ln.startswith("+") and not ln.startswith("+++"):
                console.print(f"[green]{ln}[/green]")
            elif ln.startswith("-") and not ln.startswith("---"):
                console.print(f"[red]{ln}[/red]")
            else:
                console.print(ln)
        if len(d) > 200:
            console.print(f"[yellow]... و {len(d)-200} خط دیگه[/yellow]")


@app.command()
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


if __name__ == "__main__":
    app()
