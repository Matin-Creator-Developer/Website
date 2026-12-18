/**
 * Matin Creator Developer â€” Cloudflare Worker
 * Bindings: BLOG_DB (D1), ASSETS (Assets)
 * Secrets/vars: MY_EMAIL, SESSION_SECRET, ADMIN_PANEL_PASSWORD,
 * GOOGLE_CLIENT_ID, RESEND_API_KEY (optional), EMAIL_FROM (optional),
 * ALLOWED_ORIGINS (optional comma-separated exact origins).
 * Default frontend origins: https://matin-mohammadi.ir and https://www.matin-mohammadi.ir
 * Article/comment bodies are plain text only; render them with textContent.
 * Run the SQL schema before deploying this Worker.
 */


// ─── Type definitions ────────────────────────────────────────────────
interface GooglePayload {
  aud?: string;
  email_verified?: string | boolean;
  sub?: string;
  email?: string;
  iss?: string;
  exp?: string | number;
  name?: string;
  picture?: string;
  [key: string]: unknown;
}

interface JWTPayload {
  alg?: string;
  exp?: number;
  iat?: number;
  sub?: string;
  email?: string;
  admin?: boolean;
  [key: string]: unknown;
}

interface Env {
  BLOG_DB: D1Database;
  MY_EMAIL: string;
  SESSION_SECRET: string;
  ADMIN_PANEL_PASSWORD: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  RESEND_API_KEY: string;
  EMAIL_FROM?: string;
  ALLOWED_ORIGINS?: string;
  ASSETS?: Fetcher;
  [key: string]: unknown;
}

interface Cookies {
  [key: string]: string | undefined;
}

// ─────────────────────────────────────────────────────────────────────

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const SESSION_COOKIE = "session";
const ADMIN_TOKEN_HEADER = "X-Admin-Token";
const nowISO = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const normEmail = v => String(v || "").trim().toLowerCase();
const text = (v, max=20000) => String(v ?? "").trim().slice(0, max);
const json = (data, status=200, headers={}) =>
  new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, "Cache-Control":"no-store", ...securityHeaders(), ...headers } });
const fail = (message, status=400) => json({ ok:false, error:message }, status);

const DEFAULT_ALLOWED_ORIGINS = [
  "https://matin-mohammadi.ir",
  "https://www.matin-mohammadi.ir"
];
function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const configured = String(env.ALLOWED_ORIGINS || "").split(",").map(x=>x.trim()).filter(Boolean);
  const allowed = configured.length ? configured : DEFAULT_ALLOWED_ORIGINS;
  return allowed.includes(origin) ? origin : null;
}
function securityHeaders() {
  return {
    "X-Content-Type-Options":"nosniff",
    "Referrer-Policy":"strict-origin-when-cross-origin",
    "X-Frame-Options":"DENY",
    "Permissions-Policy":"camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":"default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://backend.matin-mohammadi.ir https://accounts.google.com; frame-src https://accounts.google.com; upgrade-insecure-requests"
  };
}
function isSafePlainText(value) {
  // Article/comment bodies are plain text. The frontend must render via textContent.
  const v=String(value || "");
  return !/<\s*\/?\s*[a-z!][^>]*>/i.test(v) &&
    !/\bon[a-z]+\s*=/i.test(v) && !/javascript\s*:/i.test(v);
}
function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  return {
    ...(origin ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials":"true", "Vary":"Origin" } : {}),
    "Access-Control-Allow-Methods":"GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers":"Content-Type,Authorization,X-Admin-Token",
    "Access-Control-Max-Age":"86400"
  };
}
function b64u(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function unb64u(s) {
  s = s.replace(/-/g,"+").replace(/_/g,"/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), c=>c.charCodeAt(0));
}
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign","verify"]);
}
async function signJWT(payload, secret, ttlSeconds) {
  const header = b64u(new TextEncoder().encode(JSON.stringify({alg:"HS256",typ:"JWT"})));
  const body = b64u(new TextEncoder().encode(JSON.stringify({...payload, iat:Math.floor(Date.now()/1000), exp:Math.floor(Date.now()/1000)+ttlSeconds})));
  const input = `${header}.${body}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(input));
  return `${input}.${b64u(sig)}`;
}
async function verifyJWT(token, secret) {
  try {
    const [h,p,s] = String(token || "").split(".");
    if (!h || !p || !s) return null;
    const header = JSON.parse(new TextDecoder().decode(unb64u(h))) as JWTPayload;
    const payload = JSON.parse(new TextDecoder().decode(unb64u(p))) as JWTPayload;
    if (header.alg !== "HS256" || !payload.exp || payload.exp <= Math.floor(Date.now()/1000)) return null;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64u(s), new TextEncoder().encode(`${h}.${p}`));
    return ok ? payload : null;
  } catch { return null; }
}
function cookies(request: Request): Cookies {
  const out: Cookies = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0,i).trim()] = decodeURIComponent(part.slice(i+1).trim());
  }
  return out;
}
function cookieHeader(value: string, maxAge: number | string) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function bodyJSON(request: Request): Promise<Record<string, any> | null> {
  try { return await request.json(); } catch { return null; }
}
async function getSession(request: Request, env: Env) {
  if (!env.SESSION_SECRET) return null;
  return verifyJWT(cookies(request)[SESSION_COOKIE], env.SESSION_SECRET);
}
async function requireUser(request: Request, env: Env) {
  const s = await getSession(request, env);
  if (!s?.uid) return { error:fail("ط¨ط±ط§غŒ ط§ط¯ط§ظ…ظ‡ ظˆط§ط±ط¯ ط­ط³ط§ط¨ ط´ظˆغŒط¯.",401) };
  const user = await env.BLOG_DB.prepare("SELECT id,email,name,profile_pic,role,is_verified FROM users WHERE id=?").bind(s.uid).first();
  if (!user) return { error:fail("ط­ط³ط§ط¨ ع©ط§ط±ط¨ط±غŒ ظ¾غŒط¯ط§ ظ†ط´ط¯.",401) };
  return { user };
}
function isOwner(user: any, env: Env) { return normEmail(user?.email) === normEmail(env.MY_EMAIL); }
async function requireAdmin(request: Request, env: Env) {
  const auth = await requireUser(request, env);
  if (auth.error) return auth;
  if (!isOwner(auth.user, env)) return { error:fail("ط¯ط³طھط±ط³غŒ ظ…ط¯غŒط± ظ†ط¯ط§ط±غŒط¯.",403) };
  const token = request.headers.get(ADMIN_TOKEN_HEADER);
  const admin = token && env.SESSION_SECRET ? await verifyJWT(token, env.SESSION_SECRET) : null;
  if (!admin || admin.admin !== true || normEmail(admin.email) !== normEmail(env.MY_EMAIL)) {
    return { error:fail("ط§ط¨طھط¯ط§ ظˆط§ط±ط¯ ظ¾ظ†ظ„ ظ…ط¯غŒط±غŒطھ ط´ظˆغŒط¯.",401) };
  }
  return auth;
}
async function googleVerify(idToken: string, env: Env) {
  if (!env.GOOGLE_CLIENT_ID) throw new Error("GOOGLE_CLIENT_ID طھظ†ط¸غŒظ… ظ†ط´ط¯ظ‡ ط§ط³طھ.");
  const url = "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken);
  const res = await fetch(url);
  if (!res.ok) throw new Error("طھظˆع©ظ† ع¯ظˆع¯ظ„ ظ…ط¹طھط¨ط± ظ†غŒط³طھ.");
  const g = (await res.json()) as GooglePayload;
  if (g.aud !== env.GOOGLE_CLIENT_ID || g.email_verified !== "true" || !g.sub || !g.email) {
    throw new Error("ط§ط¹طھط¨ط§ط±ط³ظ†ط¬غŒ ط­ط³ط§ط¨ ع¯ظˆع¯ظ„ ظ†ط§ظ…ظˆظپظ‚ ط¨ظˆط¯.");
  }
  if (g.iss && !["accounts.google.com","https://accounts.google.com"].includes(g.iss)) throw new Error("Google issuer ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
  if (g.exp && Number(g.exp) * 1000 < Date.now()) throw new Error("طھظˆع©ظ† ع¯ظˆع¯ظ„ ظ…ظ†ظ‚ط¶غŒ ط´ط¯ظ‡ ط§ط³طھ.");
  return g;
}
async function notify(env: Env, userId: string, type: string, title: string, body: string, url: string | null = null) {
  await env.BLOG_DB.prepare(
    "INSERT INTO notifications(id,user_id,type,title,body,url) VALUES(?,?,?,?,?,?)"
  ).bind(id(),userId,type,title,body,url).run();
}
async function notifyOwner(env, type, title, body, url: string | null = null) {
  const owner = await env.BLOG_DB.prepare("SELECT id FROM users WHERE lower(email)=?").bind(normEmail(env.MY_EMAIL)).first();
  if (owner) await notify(env,owner.id,type,title,body,url);
}
async function sendEmail(env, to, subject, html) {
  if (!env.RESEND_API_KEY || !to) return;
  await fetch("https://api.resend.com/emails", {
    method:"POST",
    headers:{"Authorization":`Bearer ${env.RESEND_API_KEY}`,"Content-Type":"application/json"},
    body:JSON.stringify({from:env.EMAIL_FROM || "Matin Creator <onboarding@resend.dev>",to:[to],subject,html})
  });
}
function escapeHTML(s: unknown): string {
  const map: Record<string, string> = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
  return String(s ?? "").replace(/[&<>"']/g, c => map[c] ?? c);
}
function slugify(s: unknown) {
  return text(s,160).toLowerCase().normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-+|-+$/g,"").slice(0,140) || id().slice(0,8);
}
async function uniqueSlug(db: any, base: string, excludeId: string | null = null) {
  let slug=base, n=2;
  while (await db.prepare("SELECT id FROM articles WHERE slug=? AND id<>COALESCE(?, '')").bind(slug,excludeId).first()) slug=`${base}-${n++}`;
  return slug;
}
async function authorCounts(db, uid) {
  const f = await db.prepare("SELECT COUNT(*) n FROM follows WHERE author_id=?").bind(uid).first();
  const a = await db.prepare("SELECT COUNT(*) n FROM articles WHERE author_id=? AND status='approved' AND is_live=1").bind(uid).first();
  return { followers:Number(f?.n||0), articles:Number(a?.n||0) };
}
async function badgeProgress(db, user) {
  const counts=await authorCounts(db,user.id);
  return {
    ...counts, follower_target:1000, article_target:100,
    followers_percent:Math.min(100,Math.floor(counts.followers/10)),
    articles_percent:Math.min(100,counts.articles),
    eligible:counts.followers>=1000 || counts.articles>=100,
    verified:!!user.is_verified
  };
}
async function applyIdentity(rows: any[], env: Env, articleAuthorId: string | null = null) {
  return rows.map(r => ({
    ...r,
    is_site_owner:normEmail(r.email)===normEmail(env.MY_EMAIL),
    is_verified:!!r.is_verified,
    is_author: r.role==="author",
    is_article_author: articleAuthorId ? r.user_id===articleAuthorId : false
  })).map(({email,...safe})=>safe);
}
async function handleAPI(request, env) {
  const url=new URL(request.url), path=url.pathname, method=request.method;
  const db=env.BLOG_DB;
  if (!db) return fail("Binding ط¯غŒطھط§ط¨غŒط³ BLOG_DB طھظ†ط¸غŒظ… ظ†ط´ط¯ظ‡ ط§ط³طھ.",500);

  if (method==="POST" && path==="/api/auth/google") {
    const b=await bodyJSON(request);
    if (!b?.credential) return fail("طھظˆع©ظ† ع¯ظˆع¯ظ„ ط§ط±ط³ط§ظ„ ظ†ط´ط¯ظ‡ ط§ط³طھ.");
    try {
      const g=await googleVerify(b.credential,env);
      const email=normEmail(g.email);
      let user=await db.prepare("SELECT * FROM users WHERE google_id=? OR lower(email)=?").bind(g.sub,email).first();
      if (!user) {
        const uid=id();
        await db.prepare("INSERT INTO users(id,google_id,email,name,profile_pic) VALUES(?,?,?,?,?)")
          .bind(uid,g.sub,email,text(g.name,120)||email.split("@")[0],text(g.picture,1000)||null).run();
        user=await db.prepare("SELECT * FROM users WHERE id=?").bind(uid).first();
      } else {
        await db.prepare("UPDATE users SET google_id=?,name=?,profile_pic=?,updated_at=? WHERE id=?")
          .bind(g.sub,text(g.name,120)||user.name,text(g.picture,1000)||user.profile_pic,nowISO(),user.id).run();
        user=await db.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first();
      }
      const token=await signJWT({uid:user.id,email:user.email},env.SESSION_SECRET,60*60*24*30);
      return json({ok:true,user:{id:user.id,name:user.name,profile_pic:user.profile_pic,role:user.role,is_verified:!!user.is_verified,is_site_owner:isOwner(user,env)}},200,{
        "Set-Cookie":cookieHeader(token,60*60*24*30)
      });
    } catch(e: any) { return fail(e?.message || "ظˆط±ظˆط¯ ظ†ط§ظ…ظˆظپظ‚ ط¨ظˆط¯.", 401); }
  }
  if (method==="POST" && path==="/api/auth/logout") {
    return json({ok:true},200,{"Set-Cookie":cookieHeader("",0)});
  }
  if (method==="GET" && path==="/api/user/me") {
    const a=await requireUser(request,env); if(a.error)return a.error;
    const u=a.user, progress=await badgeProgress(db,u);
    const profile=await db.prepare("SELECT id,bio,status,is_live FROM author_profiles WHERE user_id=? ORDER BY created_at DESC LIMIT 1").bind(u.id).first();
    return json({ok:true,user:{...u,is_site_owner:isOwner(u,env),is_verified:!!u.is_verified},author_profile:profile,badge:progress});
  }
  if (method==="POST" && path==="/api/admin/login") {
    const b=await bodyJSON(request), s=await getSession(request,env);
    if (!s?.uid) return fail("ط§ط¨طھط¯ط§ ط¨ط§ ع¯ظˆع¯ظ„ ظˆط§ط±ط¯ ط´ظˆغŒط¯.",401);
    const u=await db.prepare("SELECT id,email FROM users WHERE id=?").bind(s.uid).first();
    if (!u || !isOwner(u,env) || !env.ADMIN_PANEL_PASSWORD || b?.password!==env.ADMIN_PANEL_PASSWORD) return fail("ط§ط·ظ„ط§ط¹ط§طھ ظˆط±ظˆط¯ ظ…ط¯غŒط± طµط­غŒط­ ظ†غŒط³طھ.",403);
    const token=await signJWT({admin:true,email:normEmail(u.email)},env.SESSION_SECRET,60*60*12);
    return json({ok:true,token});
  }

  if (method==="GET" && path==="/api/articles") {
    const limit=Math.min(50,Math.max(1,Number(url.searchParams.get("limit")||20)));
    const rows=await db.prepare(`SELECT a.id,a.title,a.slug,a.excerpt,a.cover_image,a.published_at,a.created_at,
      u.id author_id,u.name author_name,u.profile_pic author_pic,u.email,u.role,u.is_verified
      FROM articles a JOIN users u ON u.id=a.author_id
      WHERE a.status='approved' AND a.is_live=1 ORDER BY COALESCE(a.published_at,a.created_at) DESC LIMIT ?`).bind(limit).all();
    const out=rows.results.map(r=>({...r,is_site_owner:normEmail(r.email)===normEmail(env.MY_EMAIL),is_verified:!!r.is_verified}));
    return json({ok:true,articles:out.map(({email,...r})=>r)});
  }
  if (method==="GET" && path.startsWith("/api/article/")) {
    const slug=decodeURIComponent(path.slice("/api/article/".length));
    const a=await db.prepare(`SELECT a.*,u.id author_id,u.name author_name,u.profile_pic author_pic,u.email,u.role,u.is_verified
      FROM articles a JOIN users u ON u.id=a.author_id WHERE a.slug=? AND a.status='approved' AND a.is_live=1`).bind(slug).first();
    if(!a)return fail("ظ…ظ‚ط§ظ„ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    const cs=await db.prepare(`SELECT c.id,c.parent_id,c.content,c.created_at,u.id user_id,u.name,u.profile_pic,u.email,u.role,u.is_verified
      FROM comments c JOIN users u ON u.id=c.user_id WHERE c.article_id=? AND c.status='approved' ORDER BY c.created_at ASC`).bind(a.id).all();
    const comments=cs.results.map(c=>{const {email,...safe}=c; return {...safe,is_site_owner:normEmail(email)===normEmail(env.MY_EMAIL),is_verified:!!c.is_verified,is_author:c.role==="author",is_article_author:c.user_id===a.author_id};});
    const {email,...safeArticle}=a;
    const count=await db.prepare("SELECT COUNT(*) n FROM likes WHERE article_id=?").bind(a.id).first();
    const auth=await requireUser(request,env);
    let liked=false;
    if(!auth.error) liked=!!(await db.prepare("SELECT 1 FROM likes WHERE user_id=? AND article_id=?").bind(auth.user.id,a.id).first());
    return json({ok:true,article:{...safeArticle,is_site_owner:normEmail(a.email)===normEmail(env.MY_EMAIL),is_verified:!!a.is_verified},comments,likes:Number(count?.n||0),liked});
  }

  const auth=await requireUser(request,env);
  const adminPaths=path.startsWith("/api/admin/");
  if(adminPaths) {
    const ad=await requireAdmin(request,env); if(ad.error)return ad.error;
    if(method==="GET" && path==="/api/admin/stats") {
      const q=async sql=>(await db.prepare(sql).first())?.n||0;
      return json({ok:true,stats:{users:await q("SELECT COUNT(*) n FROM users"),articles:await q("SELECT COUNT(*) n FROM articles"),pending_articles:await q("SELECT COUNT(*) n FROM articles WHERE status='pending'"),pending_comments:await q("SELECT COUNT(*) n FROM comments WHERE status='pending'"),authors:await q("SELECT COUNT(*) n FROM author_profiles WHERE status='approved' AND is_live=1")}});
    }
    if(method==="GET" && path==="/api/admin/users") {
      const r=await db.prepare("SELECT id,email,name,profile_pic,role,is_verified,created_at FROM users ORDER BY created_at DESC LIMIT 300").all();
      return json({ok:true,users:r.results.map(u=>({...u,is_site_owner:isOwner(u,env),is_verified:!!u.is_verified}))});
    }
    if(method==="GET" && path==="/api/admin/articles") {
      const status=text(url.searchParams.get("status")||"pending",20);
      if(!["pending","approved","rejected","cancelled","all"].includes(status))return fail("ظˆط¶ط¹غŒطھ ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
      const r=await db.prepare(`SELECT a.*,u.name author_name,u.email FROM articles a JOIN users u ON u.id=a.author_id ${status==="all"?"":"WHERE a.status=?"} ORDER BY a.created_at DESC LIMIT 300`)
        .bind(...(status==="all"?[]:[status])).all();
      return json({ok:true,articles:r.results.map(a=>({...a,is_site_owner:normEmail(a.email)===normEmail(env.MY_EMAIL)}))});
    }
    if(method==="POST" && path==="/api/admin/article/status") {
      const b=await bodyJSON(request), status=text(b?.status,20);
      if(!["approved","rejected"].includes(status))return fail("ظˆط¶ط¹غŒطھ ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
      const a=await db.prepare("SELECT id,author_id,title FROM articles WHERE id=?").bind(text(b?.id,80)).first();
      if(!a)return fail("ظ…ظ‚ط§ظ„ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
      await db.prepare("UPDATE articles SET status=?,is_live=?,published_at=CASE WHEN ?='approved' THEN COALESCE(published_at,?) ELSE published_at END,updated_at=? WHERE id=?")
        .bind(status,status==="approved"?1:0,status,nowISO(),nowISO(),a.id).run();
      await notify(env,a.author_id,"article_"+status,"ظˆط¶ط¹غŒطھ ظ…ظ‚ط§ظ„ظ‡",`ظ…ظ‚ط§ظ„ظ‡ آ«${a.title}آ» ${status==="approved"?"طھط£غŒغŒط¯ ظˆ ظ…ظ†طھط´ط± ط´ط¯":"ط±ط¯ ط´ط¯"}.`);
      return json({ok:true});
    }
    if(method==="GET" && path==="/api/admin/comments") {
      const status=text(url.searchParams.get("status")||"pending",20);
      if(!["pending","approved","rejected","all"].includes(status))return fail("ظˆط¶ط¹غŒطھ ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
      const r=await db.prepare(`SELECT c.*,u.name,u.email,a.title article_title FROM comments c JOIN users u ON u.id=c.user_id JOIN articles a ON a.id=c.article_id ${status==="all"?"":"WHERE c.status=?"} ORDER BY c.created_at DESC LIMIT 300`)
        .bind(...(status==="all"?[]:[status])).all();
      return json({ok:true,comments:r.results.map(c=>({...c,is_site_owner:normEmail(c.email)===normEmail(env.MY_EMAIL)}))});
    }
    if(method==="POST" && path==="/api/admin/comment/status") {
      const b=await bodyJSON(request), status=text(b?.status,20);
      if(!["approved","rejected"].includes(status))return fail("ظˆط¶ط¹غŒطھ ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
      const c=await db.prepare("SELECT id,user_id FROM comments WHERE id=?").bind(text(b?.id,80)).first();
      if(!c)return fail("ط¯غŒط¯ع¯ط§ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
      await db.prepare("UPDATE comments SET status=? WHERE id=?").bind(status,c.id).run();
      await notify(env,c.user_id,"comment_"+status,"ظˆط¶ط¹غŒطھ ط¯غŒط¯ع¯ط§ظ‡",status==="approved"?"ط¯غŒط¯ع¯ط§ظ‡ ط´ظ…ط§ طھط£غŒغŒط¯ ط´ط¯.":"ط¯غŒط¯ع¯ط§ظ‡ ط´ظ…ط§ طھط£غŒغŒط¯ ظ†ط´ط¯.");
      return json({ok:true});
    }
    if(method==="GET" && path==="/api/admin/authors") {
      const r=await db.prepare(`SELECT p.*,u.name,u.email,u.profile_pic FROM author_profiles p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 300`).all();
      return json({ok:true,authors:r.results});
    }
    if(method==="POST" && path==="/api/admin/author/status") {
      const b=await bodyJSON(request), status=text(b?.status,20);
      if(!["approved","rejected"].includes(status))return fail("ظˆط¶ط¹غŒطھ ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
      const p=await db.prepare("SELECT id,user_id FROM author_profiles WHERE id=?").bind(text(b?.id,80)).first();
      if(!p)return fail("ط¯ط±ط®ظˆط§ط³طھ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
      await db.prepare("UPDATE author_profiles SET status=?,is_live=?,updated_at=? WHERE id=?").bind(status,status==="approved"?1:0,nowISO(),p.id).run();
      if(status==="approved") await db.prepare("UPDATE users SET role='author',updated_at=? WHERE id=?").bind(nowISO(),p.user_id).run();
      else await db.prepare("UPDATE users SET role='user',updated_at=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM author_profiles WHERE user_id=? AND status='approved' AND is_live=1)").bind(nowISO(),p.user_id,p.user_id).run();
      await notify(env,p.user_id,"author_"+status,"ط¯ط±ط®ظˆط§ط³طھ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ",status==="approved"?"ظ¾ط±ظˆظپط§غŒظ„ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ط´ظ…ط§ طھط£غŒغŒط¯ ط´ط¯.":"ط¯ط±ط®ظˆط§ط³طھ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ط´ظ…ط§ ط±ط¯ ط´ط¯.");
      return json({ok:true});
    }
    return fail("ظ…ط³غŒط± ظ…ط¯غŒط±غŒطھغŒ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
  }
  if(auth.error) return auth.error;
  const user=auth.user;

  if(method==="POST" && path==="/api/profile/create") {
    const b=await bodyJSON(request);
    if(isOwner(user,env)) { /* ظ…ط§ظ„ع© ظ…غŒâ€Œطھظˆط§ظ†ط¯ ظ†ظˆغŒط³ظ†ط¯ظ‡ ط¨ط§ط´ط¯ط› طھع¯ ظ…ط§ظ„ع© ط§ظˆظ„ظˆغŒطھ ط¯ط§ط±ط¯. */ }
    const existing=await db.prepare("SELECT id FROM author_profiles WHERE user_id=? AND status IN ('pending','approved') AND is_live IN (0,1) ORDER BY created_at DESC LIMIT 1").bind(user.id).first();
    if(existing)return fail("ط¨ط±ط§غŒ ط´ظ…ط§ ط¯ط±ط®ظˆط§ط³طھ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ظپط¹ط§ظ„غŒ ظˆط¬ظˆط¯ ط¯ط§ط±ط¯.");
    const pid=id();
    await db.prepare("INSERT INTO author_profiles(id,user_id,bio,status,is_live) VALUES(?,?,?,'pending',0)").bind(pid,user.id,text(b?.bio,1000)).run();
    await notifyOwner(env,"author_request","ط¯ط±ط®ظˆط§ط³طھ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ط¬ط¯غŒط¯",`${user.name} ط¯ط±ط®ظˆط§ط³طھ ظ¾ط±ظˆظپط§غŒظ„ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ط¯ط§ط¯ظ‡ ط§ط³طھ.`);
    return json({ok:true,id:pid,status:"pending"});
  }
  if(method==="GET" && path==="/api/profile/me") {
    const p=await db.prepare("SELECT * FROM author_profiles WHERE user_id=? ORDER BY created_at DESC LIMIT 1").bind(user.id).first();
    return json({ok:true,profile:p});
  }
  if(method==="POST" && path==="/api/profile/cancel") {
    const p=await db.prepare("SELECT id FROM author_profiles WHERE user_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1").bind(user.id).first();
    if(!p)return fail("ط¯ط±ط®ظˆط§ط³طھ ط¯ط± ط­ط§ظ„ ط§ظ†طھط¸ط§ط±غŒ ظ†ط¯ط§ط±غŒط¯.");
    await db.prepare("UPDATE author_profiles SET status='cancelled',is_live=0,updated_at=? WHERE id=?").bind(nowISO(),p.id).run();
    return json({ok:true});
  }
  if(method==="GET" && path==="/api/author/badge-progress") {
    const progress=await badgeProgress(db,user);
    return json({ok:true,badge:progress});
  }
  if(method==="POST" && path==="/api/author/badge-request") {
    if(isOwner(user,env))return fail("ظ…ط§ظ„ع© ط³ط§غŒطھ ظ†غŒط§ط²غŒ ط¨ظ‡ ط¯ط±ط®ظˆط§ط³طھ ظ†ط´ط§ظ† ظˆغŒعکظ‡ ظ†ط¯ط§ط±ط¯.");
    const p=await badgeProgress(db,user);
    if(!p.eligible)return json({ok:false,error:"ظ‡ظ†ظˆط² ظˆط§ط¬ط¯ ط´ط±ط§غŒط· ظ†غŒط³طھغŒط¯.",badge:p},403);
    if(user.is_verified)return json({ok:true,already_verified:true,badge:p});
    const type=p.followers>=1000?"followers":"articles";
    const count=type==="followers"?p.followers:p.articles;
    await db.batch([
      db.prepare("INSERT INTO special_badge_requests(id,user_id,qualification_type,count_snapshot,status,approved_at) VALUES(?,?,?,?, 'approved',?)").bind(id(),user.id,type,count,nowISO()),
      db.prepare("UPDATE users SET is_verified=1,verified_at=?,updated_at=? WHERE id=? AND is_verified=0").bind(nowISO(),nowISO(),user.id)
    ]);
    const updated={...user,is_verified:1};
    return json({ok:true,verified:true,badge:await badgeProgress(db,updated)});
  }
  if(method==="POST" && path==="/api/article/create") {
    if(user.role!=="author" && !isOwner(user,env))return fail("ط§ط¨طھط¯ط§ ط¨ط§غŒط¯ ظ¾ط±ظˆظپط§غŒظ„ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ط´ظ…ط§ طھط£غŒغŒط¯ ط´ظˆط¯.",403);
    const p=await db.prepare("SELECT id FROM author_profiles WHERE user_id=? AND status='approved' AND is_live=1").bind(user.id).first();
    if(!p && !isOwner(user,env))return fail("ظ¾ط±ظˆظپط§غŒظ„ ظ†ظˆغŒط³ظ†ط¯ع¯غŒ ظپط¹ط§ظ„ ظ†ط¯ط§ط±غŒط¯.",403);
    const b=await bodyJSON(request), title=text(b?.title,180), content=text(b?.content,100000);
    if(!title||!content)return fail("ط¹ظ†ظˆط§ظ† ظˆ ظ…طھظ† ظ…ظ‚ط§ظ„ظ‡ ط§ظ„ط²ط§ظ…غŒ ط§ط³طھ.");
    if(!isSafePlainText(content)) return fail("ظ…طھظ† ظ…ظ‚ط§ظ„ظ‡ ط¨ط§غŒط¯ ظ…طھظ† ط³ط§ط¯ظ‡ ط¨ط§ط´ط¯ط› HTML ظˆ ع©ط¯ ط§ط¬ط±ط§غŒغŒ ظ¾ط°غŒط±ظپطھظ‡ ظ†ظ…غŒâ€Œط´ظˆط¯.");
    const slug=await uniqueSlug(db,slugify(b?.slug||title));
    const aid=id();
    await db.prepare("INSERT INTO articles(id,author_id,title,slug,excerpt,content,cover_image,status,is_live) VALUES(?,?,?,?,?,?,?,'pending',0)")
      .bind(aid,user.id,title,slug,text(b?.excerpt,500),content,text(b?.cover_image,2000)||null).run();
    await notifyOwner(env,"article_pending","ظ…ظ‚ط§ظ„ظ‡ ط¬ط¯غŒط¯ ط¨ط±ط§غŒ ط¨ط±ط±ط³غŒ",`ظ…ظ‚ط§ظ„ظ‡ آ«${title}آ» ط§ط±ط³ط§ظ„ ط´ط¯.`,`/admin`);
    return json({ok:true,id:aid,slug,status:"pending"});
  }
  if(method==="POST" && path==="/api/article/update") {
    const b=await bodyJSON(request), aid=text(b?.id,80);
    const a=await db.prepare("SELECT * FROM articles WHERE id=? AND author_id=?").bind(aid,user.id).first();
    if(!a)return fail("ظ…ظ‚ط§ظ„ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    const title=text(b?.title,180), content=text(b?.content,100000);
    if(!title||!content)return fail("ط¹ظ†ظˆط§ظ† ظˆ ظ…طھظ† ظ…ظ‚ط§ظ„ظ‡ ط§ظ„ط²ط§ظ…غŒ ط§ط³طھ.");
    if(!isSafePlainText(content)) return fail("ظ…طھظ† ظ…ظ‚ط§ظ„ظ‡ ط¨ط§غŒط¯ ظ…طھظ† ط³ط§ط¯ظ‡ ط¨ط§ط´ط¯ط› HTML ظˆ ع©ط¯ ط§ط¬ط±ط§غŒغŒ ظ¾ط°غŒط±ظپطھظ‡ ظ†ظ…غŒâ€Œط´ظˆط¯.");
    const slug=await uniqueSlug(db,slugify(b?.slug||title),aid);
    await db.prepare("UPDATE articles SET title=?,slug=?,excerpt=?,content=?,cover_image=?,status='pending',is_live=0,updated_at=? WHERE id=?")
      .bind(title,slug,text(b?.excerpt,500),content,text(b?.cover_image,2000)||null,nowISO(),aid).run();
    await notifyOwner(env,"article_edit","ظˆغŒط±ط§غŒط´ ظ…ظ‚ط§ظ„ظ‡ ط¨ط±ط§غŒ ط¨ط±ط±ط³غŒ",`ظ…ظ‚ط§ظ„ظ‡ آ«${title}آ» ظˆغŒط±ط§غŒط´ ط´ط¯.`);
    return json({ok:true,slug,status:"pending"});
  }
  if(method==="POST" && path==="/api/article/cancel") {
    const b=await bodyJSON(request);
    const r=await db.prepare("UPDATE articles SET status='cancelled',is_live=0,updated_at=? WHERE id=? AND author_id=?").bind(nowISO(),text(b?.id,80),user.id).run();
    return json({ok:true,changes:r.meta?.changes||0});
  }
  if(method==="POST" && path==="/api/comment/create") {
    const b=await bodyJSON(request), aid=text(b?.article_id,80), content=text(b?.content,5000), parent=text(b?.parent_id,80)||null;
    const a=await db.prepare("SELECT id,author_id,title FROM articles WHERE id=? AND status='approved' AND is_live=1").bind(aid).first();
    if(!a)return fail("ظ…ظ‚ط§ظ„ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    if(!content)return fail("ظ…طھظ† ط¯غŒط¯ع¯ط§ظ‡ ط®ط§ظ„غŒ ط§ط³طھ.");
    if(!isSafePlainText(content)) return fail("ط¯غŒط¯ع¯ط§ظ‡ ط¨ط§غŒط¯ ظ…طھظ† ط³ط§ط¯ظ‡ ط¨ط§ط´ط¯ط› HTML ظˆ ع©ط¯ ط§ط¬ط±ط§غŒغŒ ظ¾ط°غŒط±ظپطھظ‡ ظ†ظ…غŒâ€Œط´ظˆط¯.");
    if(parent) {
      const pc=await db.prepare("SELECT id FROM comments WHERE id=? AND article_id=? AND status='approved'").bind(parent,aid).first();
      if(!pc)return fail("ط¯غŒط¯ع¯ط§ظ‡ ظˆط§ظ„ط¯ ظ…ط¹طھط¨ط± ظ†غŒط³طھ.");
    }
    const cid=id();
    await db.prepare("INSERT INTO comments(id,article_id,user_id,parent_id,content,status) VALUES(?,?,?,?,?,'pending')").bind(cid,aid,user.id,parent,content).run();
    await notifyOwner(env,"comment_pending","ط¯غŒط¯ع¯ط§ظ‡ ط¬ط¯غŒط¯ ط¨ط±ط§غŒ ط¨ط±ط±ط³غŒ",`ط¨ط±ط§غŒ ظ…ظ‚ط§ظ„ظ‡ آ«${a.title}آ» ط¯غŒط¯ع¯ط§ظ‡ ط¬ط¯غŒط¯ ط«ط¨طھ ط´ط¯ظ‡ ط§ط³طھ.`);
    if(a.author_id!==user.id) await notify(env,a.author_id,"comment_pending","ط¯غŒط¯ع¯ط§ظ‡ ط¬ط¯غŒط¯",`ط¨ط±ط§غŒ ظ…ظ‚ط§ظ„ظ‡ آ«${a.title}آ» ط¯غŒط¯ع¯ط§ظ‡ ط¬ط¯غŒط¯ ط«ط¨طھ ط´ط¯ظ‡ ط§ط³طھ.`);
    return json({ok:true,id:cid,status:"pending"});
  }
  if(method==="POST" && path==="/api/like/toggle") {
    const b=await bodyJSON(request), aid=text(b?.article_id,80);
    const a=await db.prepare("SELECT id FROM articles WHERE id=? AND status='approved' AND is_live=1").bind(aid).first();
    if(!a)return fail("ظ…ظ‚ط§ظ„ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    const existing=await db.prepare("SELECT 1 FROM likes WHERE user_id=? AND article_id=?").bind(user.id,aid).first();
    if(existing)await db.prepare("DELETE FROM likes WHERE user_id=? AND article_id=?").bind(user.id,aid).run();
    else await db.prepare("INSERT INTO likes(user_id,article_id) VALUES(?,?)").bind(user.id,aid).run();
    const c=await db.prepare("SELECT COUNT(*) n FROM likes WHERE article_id=?").bind(aid).first();
    return json({ok:true,liked:!existing,likes:Number(c.n)});
  }
  if(method==="POST" && path==="/api/follow/toggle") {
    const b=await bodyJSON(request), target=text(b?.author_id,80);
    if(target===user.id)return fail("ظ†ظ…غŒâ€Œطھظˆط§ظ†غŒط¯ ط®ظˆط¯طھط§ظ† ط±ط§ ط¯ظ†ط¨ط§ظ„ ع©ظ†غŒط¯.");
    const author=await db.prepare("SELECT id FROM users WHERE id=? AND (role='author' OR lower(email)=?)").bind(target,normEmail(env.MY_EMAIL)).first();
    if(!author)return fail("ظ†ظˆغŒط³ظ†ط¯ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    const existing=await db.prepare("SELECT 1 FROM follows WHERE follower_id=? AND author_id=?").bind(user.id,target).first();
    if(existing)await db.prepare("DELETE FROM follows WHERE follower_id=? AND author_id=?").bind(user.id,target).run();
    else await db.prepare("INSERT INTO follows(follower_id,author_id) VALUES(?,?)").bind(user.id,target).run();
    const c=await db.prepare("SELECT COUNT(*) n FROM follows WHERE author_id=?").bind(target).first();
    return json({ok:true,following:!existing,followers:Number(c.n)});
  }
  if(method==="GET" && path==="/api/notifications") {
    const r=await db.prepare("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100").bind(user.id).all();
    return json({ok:true,notifications:r.results});
  }
  if(method==="POST" && path==="/api/notifications/read") {
    const b=await bodyJSON(request);
    if(b?.all) await db.prepare("UPDATE notifications SET is_read=1 WHERE user_id=?").bind(user.id).run();
    else await db.prepare("UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?").bind(text(b?.id,80),user.id).run();
    return json({ok:true});
  }
  if(method==="POST" && path==="/api/push/subscribe") {
    const b=await bodyJSON(request), sub=b?.subscription;
    if(!sub?.endpoint)return fail("ط§ط´طھط±ط§ع© Push ظ†ط§ظ…ط¹طھط¨ط± ط§ط³طھ.");
    await db.prepare("INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth")
      .bind(id(),user.id,text(sub.endpoint,2000),text(sub.keys?.p256dh,500),text(sub.keys?.auth,500)).run();
    return json({ok:true,stored:true,note:"ط§ط´طھط±ط§ع© ط°ط®غŒط±ظ‡ ط´ط¯ط› ط§ط±ط³ط§ظ„ Push ظ†غŒط§ط²ظ…ظ†ط¯ ظ¾غŒط§ط¯ظ‡â€Œط³ط§ط²غŒ VAPID ط§ط³طھ."});
  }
  if(method==="GET" && path.startsWith("/api/author/")) {
    const target=decodeURIComponent(path.slice("/api/author/".length));
    const u=await db.prepare("SELECT id,name,profile_pic,email,role,is_verified FROM users WHERE id=?").bind(target).first();
    if(!u)return fail("ظ†ظˆغŒط³ظ†ط¯ظ‡ ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
    const counts=await authorCounts(db,u.id);
    const p=await db.prepare("SELECT bio FROM author_profiles WHERE user_id=? AND status='approved' AND is_live=1").bind(u.id).first();
    const {email,...safe}=u;
    return json({ok:true,author:{...safe,is_site_owner:normEmail(email)===normEmail(env.MY_EMAIL),is_verified:!!u.is_verified,bio:p?.bio||"",...counts}});
  }
  return fail("ظ…ط³غŒط± API ظ¾غŒط¯ط§ ظ†ط´ط¯.",404);
}

export default {
  async fetch(request, env) {
    const cors=corsHeaders(request,env);
    const origin=request.headers.get("Origin");
    const safeMethod=["GET","HEAD","OPTIONS"].includes(request.method);
    if(request.method==="OPTIONS") {
      if(origin && !allowedOrigin(request,env)) return new Response(null,{status:403,headers:securityHeaders()});
      return new Response(null,{status:204,headers:{...securityHeaders(),...cors}});
    }
    if(origin && !allowedOrigin(request,env)) return json({ok:false,error:"Origin ظ…ط¬ط§ط² ظ†غŒط³طھ."},403,securityHeaders());
    if(!safeMethod && !allowedOrigin(request,env)) return json({ok:false,error:"ط¨ط±ط§غŒ ط¯ط±ط®ظˆط§ط³طھ طھط؛غŒغŒط±ط¯ظ‡ظ†ط¯ظ‡طŒ Origin ظ…ط¹طھط¨ط± ط§ظ„ط²ط§ظ…غŒ ط§ط³طھ."},403,securityHeaders());

    const url=new URL(request.url);
    if(url.pathname.startsWith("/api/")) {
      try {
        const response=await handleAPI(request,env);
        const headers=new Headers(response.headers);
        for(const [k,v] of Object.entries(securityHeaders())) headers.set(k,v);
        for(const [k,v] of Object.entries(cors)) headers.set(k,v);
        return new Response(response.body,{status:response.status,headers});
      } catch(e) {
        return json({ok:false,error:"ط®ط·ط§غŒ ط¯ط§ط®ظ„غŒ ط³ط±ظˆط±.",detail:env.DEBUG==="true"?String(e):undefined},500,cors);
      }
    }
    if(url.pathname==="/admin" || url.pathname==="/admin.html") {
      const s=await getSession(request,env);
      if(!s?.uid)return new Response("Unauthorized",{status:401,headers:securityHeaders()});
      const u=await env.BLOG_DB.prepare("SELECT email FROM users WHERE id=?").bind(s.uid).first();
      if(!u || normEmail(u.email)!==normEmail(env.MY_EMAIL))return new Response("Forbidden",{status:403,headers:securityHeaders()});
    }
    if(env.ASSETS) {
      const response=await env.ASSETS.fetch(request);
      const headers=new Headers(response.headers);
      for(const [k,v] of Object.entries(securityHeaders())) headers.set(k,v);
      return new Response(response.body,{status:response.status,headers});
    }
    return new Response("Matin Creator Developer API is running.",{headers:{"content-type":"text/plain; charset=utf-8",...securityHeaders()}});
  }
};