'use strict';
// ApplyGX website + API. No npm packages needed (Node 20+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const CFG = require('./lib/config');
const { db, persist, flush } = require('./lib/store');
const { PROMPTS, callAI } = require('./lib/ai');

const PUB = path.join(__dirname, 'public');
const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];
const TONES = ['professional', 'friendly', 'confident', 'concise', 'enthusiastic'];

/* ---------- small helpers ---------- */
const err = (status, message, code, extra) => Object.assign(new Error(message), { status, code, extra });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rnd = n => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' }); // free applications refill at UK midnight
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v, n) => (typeof v === 'string' ? v : '').slice(0, n);
const ipOf = req => (CFG.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '?';

const hits = new Map();
function limit(key, max, ms) {
  const t = now(), a = (hits.get(key) || []).filter(x => t - x < ms);
  if (a.length >= max) throw err(429, 'Too many attempts. Please wait a few minutes and try again.');
  a.push(t); hits.set(key, a);
}
setInterval(() => hits.clear(), 3600e3).unref();

/* ---------- accounts ---------- */
const blank = f => ({
  day: today(), dailyUsed: 0, jobs: {}, bonus: 0, pro: false, paid: [], history: [],
  apps: [], docs: [], tombs: [], profile: { name: '', masterCv: '', tone: 'professional', updated: 0 }, created: now(), ...f
});
const normEmail = v => {
  const e = str(v, 200).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw err(400, 'Enter a valid email address.');
  return e;
};
const pwCheck = p => { if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw err(400, 'Use a password of at least 8 characters.'); };
async function hashPw(pw) { const salt = rnd(16); return salt + ':' + (await scrypt(pw, salt, 64)).toString('hex'); }
async function checkPw(pw, stored) {
  const [salt, hash] = String(stored || ':').split(':');
  const h = (await scrypt(String(pw), salt, 64)).toString('hex');
  return h.length === hash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(hash));
}

function fresh(u) { // new day = free applications refill
  if (u.day !== today()) { u.day = today(); u.dailyUsed = 0; u.jobs = {}; persist(); }
  return u;
}
function anonAccount(req, id) {
  let a = db.anon[id];
  if (!a) {
    const ip = ipOf(req), d = today();
    const rec = (db.ips[ip] = db.ips[ip]?.day === d ? db.ips[ip] : { day: d, n: 0 });
    if (++rec.n > CFG.newInstallsPerIpPerDay) throw err(429, 'Too many new installs from this network today. Try again tomorrow, or create an account.');
    a = db.anon[id] = blank({ id, anon: true });
    persist();
  }
  return a;
}
const parseCookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(p => { const i = p.indexOf('='); return i > 0 ? [p.slice(0, i).trim(), decodeURIComponent(p.slice(i + 1).trim())] : null; }).filter(Boolean));

function authenticate(req) {
  const h = req.headers.authorization || '';
  let m;
  if ((m = h.match(/^Bearer (agx_[0-9a-f]{64})$/))) {            // browser extension, connected to an account
    const t = db.tokens[sha(m[1])], u = t && db.users[t.uid];
    if (!u) return null;
    t.last = now();
    return { u: fresh(u), via: 'token', th: sha(m[1]) };
  }
  if ((m = h.match(/^Install ([0-9a-f-]{36})$/i)) && UUID.test(m[1])) // browser extension, not connected (free tier)
    return { u: fresh(anonAccount(req, m[1].toLowerCase())), via: 'install' };
  const sid = parseCookies(req).sid, s = sid && db.sessions[sha(sid)]; // website
  if (s && s.exp > now() && db.users[s.uid]) return { u: fresh(db.users[s.uid]), via: 'cookie' };
  return null;
}
const need = a => { if (!a) throw err(401, 'Please log in.'); return a; };
const needUser = a => { need(a); if (a.u.anon) throw err(401, 'Please connect or create an ApplyGX account first.'); return a; };

function startSession(res, u) {
  const sid = rnd(32);
  db.sessions[sha(sid)] = { uid: u.id, exp: now() + 30 * 864e5 };
  res.setHeader('set-cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}${CFG.https ? '; Secure' : ''}`);
  persist();
}
const clearCookie = res => res.setHeader('set-cookie', `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${CFG.https ? '; Secure' : ''}`);

function status(u) {
  const left = Math.max(0, CFG.plans.freePerDay - u.dailyUsed);
  return {
    plan: u.pro ? 'pro' : 'free', unlimited: u.pro, anon: !!u.anon, dailyLimit: CFG.plans.freePerDay,
    jobsToday: Object.keys(u.jobs).length, leftToday: u.pro ? null : left, bonus: u.bonus,
    totalLeft: u.pro ? null : left + u.bonus, plans: CFG.plans
  };
}

/* ---------- auth endpoints ---------- */
async function signup(req, res, b) {
  limit('su:' + ipOf(req), 10, 3600e3);
  const email = normEmail(b.email); pwCheck(b.password);
  if (db.emails[email]) throw err(409, 'There is already an account with this email. Try logging in.');
  const u = blank({ id: crypto.randomUUID(), email, pass: await hashPw(b.password) });
  db.users[u.id] = u; db.emails[email] = u.id;
  startSession(res, u);
  return { ok: true };
}
async function login(req, res, b) {
  const email = normEmail(b.email);
  limit('li:' + ipOf(req), 30, 900e3); limit('le:' + email, 8, 900e3);
  const u = db.users[db.emails[email]];
  if (!u || !(await checkPw(b.password, u.pass))) throw err(401, 'Wrong email or password.');
  startSession(res, u);
  return { ok: true };
}
function logout(req, res) {
  const sid = parseCookies(req).sid; if (sid) delete db.sessions[sha(sid)];
  clearCookie(res); persist(); return { ok: true };
}
async function mail(to, subject, text) {
  if (!CFG.mail.key || !CFG.mail.from) throw err(503, `Password reset by email isn't set up yet. Please contact ${CFG.supportEmail}.`);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + CFG.mail.key, 'content-type': 'application/json' },
    body: JSON.stringify({ from: CFG.mail.from, to, subject, text })
  });
  if (!r.ok) throw err(502, 'Could not send the email. Please try again.');
}
async function forgot(req, b) {
  limit('fg:' + ipOf(req), 5, 3600e3);
  const email = normEmail(b.email);
  if (!CFG.mail.key) throw err(503, `Password reset by email isn't set up yet. Please contact ${CFG.supportEmail}.`);
  const id = db.emails[email];
  if (id) {
    const t = rnd(32); db.resets[sha(t)] = { uid: id, exp: now() + 3600e3 }; persist();
    await mail(email, `Reset your ${CFG.siteName} password`, `Use this link within 1 hour:\n\n${CFG.publicUrl}/login?reset=${t}\n\nIf you didn't ask for this, you can ignore this email.`);
  }
  return { ok: true }; // same answer whether or not the email exists
}
async function reset(req, b) {
  limit('rs:' + ipOf(req), 10, 3600e3);
  const r = db.resets[sha(str(b.token, 100))];
  if (!r || r.exp < now()) throw err(400, 'That reset link has expired. Ask for a new one.');
  pwCheck(b.password);
  const u = db.users[r.uid]; u.pass = await hashPw(b.password);
  delete db.resets[sha(b.token)];
  for (const [k, s] of Object.entries(db.sessions)) if (s.uid === u.id) delete db.sessions[k];
  persist(); return { ok: true };
}
async function changePassword(a, b) {
  if (!(await checkPw(b.current, a.u.pass))) throw err(401, 'Your current password is not right.');
  pwCheck(b.next); a.u.pass = await hashPw(b.next); persist(); return { ok: true };
}

/* ---------- connect the browser extension ---------- */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function connectCode(a) {
  limit('cc:' + a.u.id, 10, 600e3);
  for (const [k, c] of Object.entries(db.codes)) if (c.exp < now() || c.uid === a.u.id) delete db.codes[k];
  const code = Array.from({ length: 8 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  db.codes[code] = { uid: a.u.id, exp: now() + 600e3 };
  persist(); return { code, minutes: 10 };
}
function connectExchange(req, b) {
  limit('cx:' + ipOf(req), 20, 600e3);
  const code = str(b.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, ''), c = db.codes[code];
  if (!c || c.exp < now()) throw err(400, 'That code is wrong or has expired. Get a fresh one on the website.');
  const u = db.users[c.uid]; delete db.codes[code];
  const mine = Object.values(db.tokens).filter(t => t.uid === u.id);
  if (mine.length >= 10) throw err(400, 'You have 10 connected browsers. Disconnect one in your account first.');
  const token = 'agx_' + rnd(32);
  db.tokens[sha(token)] = { uid: u.id, name: str(b.name, 60) || 'Browser extension', created: now(), last: now() };
  persist();
  return { token, email: u.email, account: status(fresh(u)) };
}
const devices = a => Object.entries(db.tokens).filter(([, t]) => t.uid === a.u.id).map(([h, t]) => ({ id: h.slice(0, 16), name: t.name, created: t.created, last: t.last }));
function revoke(a, id) {
  const h = Object.keys(db.tokens).find(k => k.startsWith(id) && db.tokens[k].uid === a.u.id);
  if (h) { delete db.tokens[h]; persist(); }
  return { ok: true };
}

/* ---------- sync (jobs, documents, CV details) shared by website and extension ---------- */
const cleanApp = a => (a && UUID.test(a.id)) ? {
  id: a.id, title: str(a.title, 140) || 'Untitled role', company: str(a.company, 100), location: str(a.location, 100),
  url: /^https?:\/\//i.test(a.url) ? str(a.url, 600) : '', status: STATUSES.includes(a.status) ? a.status : 'Saved',
  added: +a.added || now(), updated: +a.updated || 0, appliedOn: +a.appliedOn || null, notes: str(a.notes, 1000)
} : null;
const cleanDoc = d => (d && UUID.test(d.id)) ? {
  id: d.id, type: d.type === 'cover' ? 'cover' : 'cv', name: str(d.name, 100) || 'Untitled', text: str(d.text, 60000),
  created: +d.created || now(), updated: +d.updated || 0, hasFile: !!d.hasFile
} : null;
const cleanProfile = p => ({ name: str(p.name, 80), masterCv: str(p.masterCv, 60000), tone: TONES.includes(p.tone) ? p.tone : 'professional', updated: +p.updated || 0 });

function sync(u, b) {
  const t0 = now();
  for (const t of (Array.isArray(b.tombs) ? b.tombs : []).slice(0, 500)) {
    if (!t || !UUID.test(t.id)) continue;
    u.tombs = u.tombs.filter(x => x.id !== t.id);
    u.tombs.push({ id: t.id, updated: +t.updated || t0 });
  }
  u.tombs = u.tombs.filter(t => t0 - t.updated < 90 * 864e5);
  const dead = it => u.tombs.some(t => t.id === it.id && t.updated >= (it.updated || 0));
  for (const [kind, clean, max] of [['apps', cleanApp, 2000], ['docs', cleanDoc, 200]]) {
    const map = new Map(u[kind].map(x => [x.id, x]));
    for (const raw of (Array.isArray(b[kind]) ? b[kind] : []).slice(0, max)) {
      const it = clean(raw); if (!it) continue;
      const cur = map.get(it.id);
      if (!cur || it.updated > cur.updated) map.set(it.id, it); // newest edit wins
    }
    u[kind] = [...map.values()].filter(it => !dead(it)).slice(0, max);
  }
  if (b.profile && typeof b.profile === 'object' && (+b.profile.updated || 0) > (u.profile.updated || 0)) u.profile = cleanProfile(b.profile);
  persist();
  return { apps: u.apps, docs: u.docs, profile: u.profile };
}

/* ---------- AI with credits ---------- */
async function generate(a, b) {
  const u = a.u, task = b.task;
  if (!PROMPTS[task]) throw err(400, 'Unknown task.');
  if (['interview', 'followup'].includes(task) && a.via === 'install') throw err(403, 'Interview prep and follow-up emails are on the ApplyGX website. Connect your account to use them here.', 'WEB_ONLY');
  const args = b.args && typeof b.args === 'object' ? b.args : {};
  args.job = args.job && typeof args.job === 'object' ? args.job : {};
  args.adv = args.adv && typeof args.adv === 'object' ? args.adv : {};
  args.cv = typeof args.cv === 'string' ? args.cv : '';
  if (Object.keys(args.adv).length && !u.pro) throw err(403, 'Advanced tuning is part of ApplyGX Pro.', 'PRO_REQUIRED', { account: status(u) });
  if (!b.jobKey) throw err(400, 'Missing job.');

  // One "application" = one job per day. Repeat requests for the same job are free.
  const key = sha(str(b.jobKey, 500));
  let charged = null;
  if (!(key in u.jobs)) {
    if (u.pro) charged = 'pro';
    else if (u.dailyUsed < CFG.plans.freePerDay) { u.dailyUsed++; charged = 'daily'; }
    else if (u.bonus > 0) { u.bonus--; charged = 'bonus'; }
    else throw err(402, "You've used all of today's applications.", 'OUT_OF_CREDITS', { account: status(u) });
    u.jobs[key] = 0;
  }
  if (u.jobs[key] >= CFG.maxCallsPerJob) throw err(429, 'That is a lot of requests for one job today. Try another job or come back tomorrow.');
  u.jobs[key]++;
  if (charged) { u.history.unshift({ t: now(), label: str(b.label, 90) || 'A job', task }); u.history = u.history.slice(0, 40); }
  persist();
  try {
    return { text: await callAI(task, args), account: status(u) };
  } catch (e) { // failed requests never cost a credit
    if (charged) {
      delete u.jobs[key]; u.history.shift();
      if (charged === 'daily') u.dailyUsed--;
      if (charged === 'bonus') u.bonus++;
    } else u.jobs[key]--;
    persist(); throw e;
  }
}

/* ---------- payments (Stripe, plain HTTPS) ---------- */
async function stripe(method, endpoint, params) {
  const r = await fetch('https://api.stripe.com/v1' + endpoint, {
    method, headers: { authorization: 'Bearer ' + CFG.stripe.key, 'content-type': 'application/x-www-form-urlencoded' },
    body: params ? new URLSearchParams(params) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('Stripe error', d?.error); throw err(502, 'The payment service had a problem. Please try again.'); }
  return d;
}
async function checkout(u, kind) {
  const pro = kind === 'pro', price = pro ? CFG.stripe.pro : CFG.stripe.topup;
  if (!['pro', 'topup'].includes(kind)) throw err(400, 'Unknown purchase.');
  if (!CFG.stripe.key || !price) throw err(503, 'Payments are not switched on yet.');
  if (pro && u.pro) throw err(400, 'You already have Pro.');
  const p = {
    mode: pro ? 'subscription' : 'payment', 'line_items[0][price]': price, 'line_items[0][quantity]': '1',
    success_url: CFG.publicUrl + '/app?paid=1#billing', cancel_url: CFG.publicUrl + '/app#billing',
    client_reference_id: u.id, 'metadata[kind]': kind, allow_promotion_codes: 'true'
  };
  if (u.customerId) p.customer = u.customerId; else p.customer_email = u.email;
  if (pro) p['subscription_data[metadata][account]'] = u.id;
  return { url: (await stripe('POST', '/checkout/sessions', p)).url };
}
async function portal(u) {
  if (!CFG.stripe.key || !u.customerId) throw err(400, 'No subscription found.');
  return { url: (await stripe('POST', '/billing_portal/sessions', { customer: u.customerId, return_url: CFG.publicUrl + '/app#billing' })).url };
}
function verifyStripe(raw, header) {
  if (!CFG.stripe.webhook) throw err(503, 'Webhook secret not set.');
  const parts = { v1: [] };
  String(header || '').split(',').forEach(kv => { const [k, v] = kv.split('='); if (k === 'v1') parts.v1.push(v); else parts[k] = v; });
  if (!parts.t || !parts.v1.length) throw err(400, 'Bad signature.');
  const expected = crypto.createHmac('sha256', CFG.stripe.webhook).update(parts.t + '.' + raw).digest('hex');
  const ok = parts.v1.some(v => v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected)));
  if (!ok || Math.abs(now() / 1000 - Number(parts.t)) > 300) throw err(400, 'Bad signature.');
}
function stripeEvent(ev) {
  const o = ev.data.object;
  if (ev.type === 'checkout.session.completed') {
    const u = db.users[o.client_reference_id];
    if (!u || u.paid.includes(o.id)) return;                        // unknown account, or already processed
    if (o.customer) u.customerId = o.customer;
    if (o.mode === 'payment' && o.payment_status === 'paid' && o.metadata?.kind === 'topup') { u.bonus += CFG.plans.topupApps; u.paid.push(o.id); }
    else if (o.mode === 'subscription') { u.pro = true; u.subId = o.subscription; u.paid.push(o.id); }
    persist();
  } else if (ev.type === 'customer.subscription.updated' || ev.type === 'customer.subscription.deleted') {
    const u = Object.values(db.users).find(x => x.subId === o.id);
    if (!u) return;
    u.pro = ev.type !== 'customer.subscription.deleted' && ['active', 'trialing'].includes(o.status);
    persist();
  }
}

/* ---------- your data ---------- */
const exportData = u => ({ email: u.email, created: u.created, profile: u.profile, apps: u.apps, docs: u.docs, history: u.history });
async function deleteAccount(a, res, b) {
  if (!(await checkPw(b.password, a.u.pass))) throw err(401, 'Password not right.');
  const u = a.u;
  if (u.subId && CFG.stripe.key) await stripe('DELETE', '/subscriptions/' + encodeURIComponent(u.subId)).catch(() => {});
  for (const [k, t] of Object.entries(db.tokens)) if (t.uid === u.id) delete db.tokens[k];
  for (const [k, s] of Object.entries(db.sessions)) if (s.uid === u.id) delete db.sessions[k];
  delete db.emails[u.email]; delete db.users[u.id];
  clearCookie(res); persist(); return { ok: true };
}

/* ---------- pages and files ---------- */
const TOKENS = {
  SITE: CFG.siteName, FREE: CFG.plans.freePerDay, TOPUP_APPS: CFG.plans.topupApps, TOPUP_PRICE: CFG.plans.topupPrice, PRO_PRICE: CFG.plans.proPrice,
  LINK_CHROME: CFG.links.chrome || '/install', LINK_FIREFOX: CFG.links.firefox || '/install', LINK_OPERA: CFG.links.opera || '/install',
  SUPPORT: CFG.supportEmail, URL: CFG.publicUrl, YEAR: new Date().getFullYear()
};
const htmlCache = {};
function page(name) {
  if (CFG.production && htmlCache[name]) return htmlCache[name];
  const html = fs.readFileSync(path.join(PUB, name + '.html'), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => String(TOKENS[k] ?? ''));
  return (htmlCache[name] = html);
}
const PAGES = { '/': 'index', '/login': 'login', '/signup': 'login', '/install': 'install', '/privacy': 'privacy', '/terms': 'terms' };
const MIME = { '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.zip': 'application/zip' };

function serveFile(res, pathname) {
  const f = path.normalize(path.join(PUB, decodeURIComponent(pathname).replace(/^\/+/, '')));
  if (!f.startsWith(PUB + path.sep) || f.endsWith('.html') || !fs.existsSync(f) || !fs.statSync(f).isFile()) return false;
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': /^\/(downloads|sw\.js)/.test(pathname) ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(f).pipe(res);
  return true;
}

/* ---------- HTTP ---------- */
const readBody = req => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', c => { size += c.length; if (size > 2e6) { reject(err(413, 'Request too large.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const sendJSON = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const sendHTML = (res, html) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(html); };
const redirect = (res, to) => { res.writeHead(302, { location: to }); res.end(); };

async function handle(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if (CFG.https) res.setHeader('strict-transport-security', 'max-age=31536000');
  // the browser extension calls the API from its own origin
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;

  if (m === 'GET') {
    if (p === '/health') return sendJSON(res, 200, { ok: true });
    if (p === '/app' || p === '/connect') {
      const a = authenticate(req);
      if (!a || a.via !== 'cookie') return redirect(res, '/login?next=' + encodeURIComponent(p));
      return sendHTML(res, page('app'));
    }
    if (PAGES[p]) {
      if ((p === '/login' || p === '/signup') && !url.searchParams.get('reset') && authenticate(req)?.via === 'cookie') return redirect(res, '/app');
      return sendHTML(res, page(PAGES[p]));
    }
    if (!p.startsWith('/v1/')) {
      try { if (serveFile(res, p)) return; } catch {}
      res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found');
    }
  }

  try {
    const raw = m === 'GET' ? '' : await readBody(req);
    if (p === '/v1/stripe-webhook' && m === 'POST') { verifyStripe(raw, req.headers['stripe-signature']); stripeEvent(JSON.parse(raw)); return sendJSON(res, 200, { received: true }); }
    let b = {};
    if (raw) { try { b = JSON.parse(raw); } catch { throw err(400, 'Bad request.'); } }
    if (b === null || typeof b !== 'object') b = {};

    // public endpoints
    if (m === 'POST' && p === '/v1/auth/signup') return sendJSON(res, 200, await signup(req, res, b));
    if (m === 'POST' && p === '/v1/auth/login') return sendJSON(res, 200, await login(req, res, b));
    if (m === 'POST' && p === '/v1/auth/forgot') return sendJSON(res, 200, await forgot(req, b));
    if (m === 'POST' && p === '/v1/auth/reset') return sendJSON(res, 200, await reset(req, b));
    if (m === 'POST' && p === '/v1/connect/exchange') return sendJSON(res, 200, connectExchange(req, b));

    const a = need(authenticate(req));
    if (a.via === 'cookie' && m !== 'GET' && req.headers.origin && req.headers.origin !== CFG.publicUrl) throw err(403, 'Bad origin.'); // CSRF guard

    if (m === 'GET' && p === '/v1/account') return sendJSON(res, 200, status(a.u));
    if (m === 'POST' && p === '/v1/generate') return sendJSON(res, 200, await generate(a, b));
    if (m === 'POST' && p === '/v1/connect/disconnect' && a.via === 'token') { delete db.tokens[a.th]; persist(); return sendJSON(res, 200, { ok: true }); }

    needUser(a);
    if (m === 'GET' && p === '/v1/me') return sendJSON(res, 200, { email: a.u.email, created: a.u.created, account: status(a.u), history: a.u.history.slice(0, 15), ...sync(a.u, {}) });
    if (m === 'POST' && p === '/v1/sync') return sendJSON(res, 200, sync(a.u, b));
    if (m === 'POST' && p === '/v1/auth/logout') return sendJSON(res, 200, logout(req, res));
    if (m === 'POST' && p === '/v1/auth/password') return sendJSON(res, 200, await changePassword(a, b));
    if (m === 'POST' && p === '/v1/connect/code') return sendJSON(res, 200, connectCode(a));
    if (m === 'GET' && p === '/v1/devices') return sendJSON(res, 200, devices(a));
    if (m === 'DELETE' && p.startsWith('/v1/devices/')) return sendJSON(res, 200, revoke(a, p.slice(12)));
    if (m === 'POST' && p === '/v1/checkout') return sendJSON(res, 200, await checkout(a.u, b.kind));
    if (m === 'POST' && p === '/v1/portal') return sendJSON(res, 200, await portal(a.u));
    if (m === 'GET' && p === '/v1/export') return sendJSON(res, 200, exportData(a.u));
    if (m === 'DELETE' && p === '/v1/me') return sendJSON(res, 200, await deleteAccount(a, res, b));
    throw err(404, 'Not found.');
  } catch (e) {
    if (!e.status) console.error(e);
    sendJSON(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on our side.', code: e.code, ...(e.extra || {}) });
  }
}

http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); try { sendJSON(res, 500, { error: 'Something went wrong on our side.' }); } catch {} }))
  .listen(CFG.port, () => console.log(`${CFG.siteName} running at ${CFG.publicUrl}${CFG.ai.mock ? '  (MOCK AI)' : ''}`));
process.on('SIGTERM', flush);
