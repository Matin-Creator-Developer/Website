#!/data/data/com.termux/files/usr/bin/bash
# این اسکریپت timestamp رو توی همه‌ی HTMLها آپدیت می‌کنه

cd ~/matrix-site
TS=$(date +%s)

for f in *.html; do
    [ -f "$f" ] || continue
    sed -i "s|script\.js?v=[0-9]*|script.js?v=$TS|g" "$f"
    sed -i "s|style\.css?v=[0-9]*|style.css?v=$TS|g" "$f"
done

echo "✅ timestamp: $TS"
echo "✅ همه‌ی HTMLها آپدیت شدن"
