import json, os, re, sys, requests

sql = open(os.path.expanduser("~/matrix-site/schema.sql")).read()
statements = [s.strip() for s in re.split(r';\s*', sql) if s.strip()]

acc = os.environ["CLOUDFLARE_ACCOUNT_ID"]
db = os.environ["CLOUDFLARE_BLOG_DB_UUID"]
token = os.environ["CLOUDFLARE_API_TOKEN"]
url = f"https://api.cloudflare.com/client/v4/accounts/{acc}/d1/database/{db}/query"

ok = 0
fail = 0
for stmt in statements:
    r = requests.post(url, headers={"Authorization": f"Bearer {token}"}, json={"sql": stmt})
    j = r.json()
    if j.get("success"):
        ok += 1
    else:
        fail += 1
        print(f"❌ {stmt[:80]}... → {j.get('errors')}")

print(f"\n✅ {ok} دستور موفق، ❌ {fail} خطا")
