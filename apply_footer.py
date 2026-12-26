#!/usr/bin/env python3
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
FA_FOOTER = (HERE / "fa.footer.html").read_text(encoding="utf-8")
EN_FOOTER = (HERE / "en.footer.html").read_text(encoding="utf-8")

# پیدا کردن فوتر قدیمی (از <footer ...> تا </footer>)
FOOTER_RE = re.compile(r'<footer[^>]*>.*?</footer>', re.DOTALL | re.IGNORECASE)

# فایل‌های HTML که باید فوتر بهشون اضافه بشه (به‌جز footer.html ها و 404)
for html_file in sorted(HERE.glob("*.html")):
    name = html_file.name
    if name.endswith(".footer.html") or name in ("fa.footer.html", "en.footer.html"):
        continue

    content = html_file.read_text(encoding="utf-8", errors="replace")
    is_en = name.startswith("en.")
    is_fa = name.startswith("fa.")

    if not (is_en or is_fa):
        print(f"⏭️  {name}: نه fa نه en (رد شد)")
        continue

    footer = EN_FOOTER if is_en else FA_FOOTER

    if FOOTER_RE.search(content):
        # حذف فوتر قدیمی
        new_content = FOOTER_RE.sub(footer, content, count=1)
        action = "🔄 جایگزین شد"
    else:
        # اضافه کردن فوتر قبل از </body>
        new_content = content.replace("</body>", footer + "\n</body>", 1)
        action = "➕ اضافه شد"

    html_file.write_text(new_content, encoding="utf-8")
    print(f"{action}: {name}")
