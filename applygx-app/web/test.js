'use strict';
// Run with:  node test.js     (starts its own server in test mode, uses a temporary data folder)
const { spawn } = require('child_process');
const crypto = require('crypto');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8800 + Math.floor(Math.random() * 100), BASE = `http://localhost:${PORT}`;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'applygx-'));
const server = spawn('node', ['server.js'], { cwd: __dirname, env: { ...process.env, PORT, DATA_DIR: DIR, MOCK_AI: '1', PUBLIC_URL: BASE, STRIPE_WEBHOOK_SECRET: 'whsec_test' }, stdio: 'inherit' });

const ok = m => console.log('  ✔ ' + m);
async function call(p, { method, body, cookie, bearer, origin, raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = bearer;
  if (origin) headers.origin = origin;
  const r = await fetch(BASE + p, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const text = await r.text();
  let d; try { d = JSON.parse(text); } catch { d = text; }
  return { s: r.status, d, h: r.headers, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const hook = async ev => {
  const rawBody = JSON.stringify(ev), t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', 'whsec_test').update(t + '.' + rawBody).digest('hex');
  const r = await fetch(BASE + '/v1/stripe-webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body: rawBody });
  return r.status;
};
const gen = (auth, job, extra = {}, task = 'analyze') => call('/v1/generate', { ...auth, body: { task, jobKey: job, label: job, args: { job: { title: 't', description: 'x' }, cv: 'cv', ...extra } } });

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  console.log('Pages and files');
  let r = await call('/'); assert.equal(r.s, 200); assert.ok(!/\{\{/.test(r.d), 'unreplaced template tokens'); assert.ok(r.d.includes('10 applications a day') || r.d.includes('10 job applications'));
  ok('landing page renders with prices filled in');
  r = await call('/app'); assert.equal(r.s, 302); assert.ok(r.h.get('location').startsWith('/login')); ok('/app redirects to login when signed out');
  assert.equal((await call('/site.css')).s, 200); assert.equal((await call('/index.html')).s, 404); assert.equal((await call('/..%2fserver.js')).s, 404); assert.equal((await call('/%2e%2e/server.js')).s, 404); ok('static files served; .html and path traversal blocked');
  assert.equal(r.h.get('x-frame-options') || (await call('/')).h.get('x-frame-options'), 'DENY'); ok('security headers set');

  console.log('Accounts');
  const email = `test${Date.now()}@example.com`;
  r = await call('/v1/auth/signup', { body: { email, password: 'short' } }); assert.equal(r.s, 400);
  r = await call('/v1/auth/signup', { body: { email, password: 'longenough1' } }); assert.equal(r.s, 200); const cookie = r.cookie; assert.ok(cookie.startsWith('sid='));
  r = await call('/v1/auth/signup', { body: { email, password: 'longenough1' } }); assert.equal(r.s, 409); ok('sign up (weak password and duplicates rejected)');
  r = await call('/v1/me', { cookie }); assert.equal(r.d.email, email); assert.equal(r.d.account.totalLeft, 10); ok('new account has 10 free applications');
  assert.equal((await call('/app', { cookie })).s, 200); ok('/app opens when signed in');
  assert.equal((await call('/v1/auth/login', { body: { email, password: 'wrongwrong' } })).s, 401); ok('wrong password rejected');
  r = await call('/v1/me', { method: 'POST', body: {}, cookie, origin: 'http://evil.example' }); r = await call('/v1/sync', { body: {}, cookie, origin: 'http://evil.example' }); assert.equal(r.s, 403); ok('cross-site request blocked (CSRF guard)');
  assert.equal((await call('/v1/auth/forgot', { body: { email } })).s, 503); ok('password reset says so clearly when email is not configured');

  console.log('Connecting the extension');
  r = await call('/v1/connect/code', { body: {}, cookie }); assert.match(r.d.code, /^[A-Z2-9]{8}$/); const code = r.d.code;
  assert.equal((await call('/v1/connect/exchange', { body: { code: 'WRONGCOD' } })).s, 400);
  r = await call('/v1/connect/exchange', { body: { code: code.toLowerCase(), name: 'Opera GX' } }); assert.equal(r.s, 200); assert.match(r.d.token, /^agx_[0-9a-f]{64}$/); const tok = 'Bearer ' + r.d.token; assert.equal(r.d.email, email);
  assert.equal((await call('/v1/connect/exchange', { body: { code } })).s, 400); ok('8-letter code works once, then is used up');
  r = await call('/v1/devices', { cookie }); assert.equal(r.d.length, 1); assert.equal(r.d[0].name, 'Opera GX'); ok('connected browser listed in the account');

  console.log('Sync between extension and website');
  const A = crypto.randomUUID(), D = crypto.randomUUID(), t0 = Date.now();
  r = await call('/v1/sync', { bearer: tok, body: { apps: [{ id: A, title: 'Analyst', company: 'Acme', status: 'Applied', updated: t0, added: t0 }], docs: [{ id: D, type: 'cv', name: 'My CV', text: 'hello', updated: t0 }], profile: { name: 'Sam', masterCv: 'CV text', tone: 'friendly', updated: t0 } } });
  assert.equal(r.s, 200);
  r = await call('/v1/me', { cookie }); assert.equal(r.d.apps[0].title, 'Analyst'); assert.equal(r.d.docs[0].text, 'hello'); assert.equal(r.d.profile.name, 'Sam'); ok('extension data appears on the website');
  await call('/v1/sync', { cookie, body: { apps: [{ id: A, title: 'Analyst', company: 'Acme', status: 'Interview', updated: t0 + 5000, added: t0 }] } });
  await call('/v1/sync', { bearer: tok, body: { apps: [{ id: A, title: 'Analyst', company: 'Acme', status: 'Applied', updated: t0, added: t0 }] } }); // stale edit
  r = await call('/v1/sync', { bearer: tok, body: {} }); assert.equal(r.d.apps[0].status, 'Interview'); ok('the newest edit wins (a stale edit is ignored)');
  r = await call('/v1/sync', { cookie, body: { tombs: [{ id: D, updated: t0 + 9000 }] } }); assert.equal(r.d.docs.length, 0);
  r = await call('/v1/sync', { bearer: tok, body: { docs: [{ id: D, type: 'cv', name: 'My CV', text: 'hello', updated: t0 }] } }); assert.equal(r.d.docs.length, 0); ok('deleting on one side deletes everywhere');
  r = await call('/v1/sync', { cookie, body: { apps: [{ id: 'not-a-uuid', title: '<script>' }, { id: crypto.randomUUID(), title: 'x', url: 'javascript:alert(1)', status: 'Hacked', updated: 1 }] } });
  assert.ok(r.d.apps.every(a => a.url === '' && STAT.includes(a.status))); ok('bad data is cleaned (no javascript: links, unknown statuses)');

  console.log('Credits');
  const anon = { bearer: 'Install ' + crypto.randomUUID() };
  r = await call('/v1/account', anon); assert.equal(r.d.totalLeft, 10); assert.equal(r.d.anon, true); ok('extension works before connecting (free tier)');
  r = await gen(anon, 'j1', {}, 'interview'); assert.equal(r.s, 403); assert.equal(r.d.code, 'WEB_ONLY'); ok('interview prep is website-only for unconnected extensions');
  const user = { bearer: tok };
  for (let i = 1; i <= 10; i++) { r = await gen(user, 'job' + i); assert.equal(r.s, 200); }
  assert.equal(r.d.account.totalLeft, 0);
  r = await gen(user, 'job11'); assert.equal(r.s, 402); assert.equal(r.d.code, 'OUT_OF_CREDITS'); ok('10 jobs a day, the 11th is blocked');
  assert.equal((await gen({ cookie }, 'job3')).s, 200); ok('same job again is free, and website and extension share one balance');
  assert.equal((await gen(user, 'job1', { adv: { length: 'short' } }, 'cover')).d.code, 'PRO_REQUIRED'); ok('Pro tuning blocked on the free plan');
  assert.equal((await call('/v1/checkout', { cookie, body: { kind: 'topup' } })).s, 503); ok('checkout says payments are off when Stripe is not set up');
  // the webhook needs the user's id, which the API never exposes, so read it from the data file
  await new Promise(r => setTimeout(r, 2200));
  const db = JSON.parse(fs.readFileSync(path.join(DIR, 'db.json'), 'utf8')); const userId = db.emails[email];
  const forged = await fetch(BASE + '/v1/stripe-webhook', { method: 'POST', headers: { 'stripe-signature': 't=1,v1=deadbeef' }, body: '{}' }); assert.equal(forged.status, 400); ok('forged payment notification rejected');
  const top = { type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', customer: 'cus_1', client_reference_id: userId, metadata: { kind: 'topup' } } } };
  assert.equal(await hook(top), 200); assert.equal(await hook(top), 200);
  r = await call('/v1/account', user); assert.equal(r.d.bonus, 25); ok('£5 top-up adds 25 once (duplicate event ignored)');
  r = await gen(user, 'job12'); assert.equal(r.d.account.bonus, 24); ok('a new job uses a top-up credit');
  assert.equal(await hook({ type: 'checkout.session.completed', data: { object: { id: 'cs_2', mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', client_reference_id: userId } } }), 200);
  r = await call('/v1/generate', { bearer: tok, body: { task: 'cover', jobKey: 'p0', args: { job: {}, cv: 'c', adv: { length: 'short', manager: 'Ms Patel' } } } }); assert.equal(r.s, 200); assert.equal(r.d.account.unlimited, true); ok('Pro: advanced tuning works');
  for (let i = 0; i < 20; i++) assert.equal((await gen(user, 'pro' + i)).s, 200); ok('Pro: no daily limit');
  r = await gen(user, 'pi', {}, 'interview'); assert.equal(r.s, 200); ok('interview prep works for connected accounts');
  assert.equal(await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } }), 200);
  assert.equal((await call('/v1/account', user)).d.unlimited, false); ok('cancelled subscription drops Pro');

  console.log('Your account');
  r = await call('/v1/auth/password', { cookie, body: { current: 'nope', next: 'brandnewpass1' } }); assert.equal(r.s, 401);
  r = await call('/v1/auth/password', { cookie, body: { current: 'longenough1', next: 'brandnewpass1' } }); assert.equal(r.s, 200);
  assert.equal((await call('/v1/auth/login', { body: { email, password: 'brandnewpass1' } })).s, 200); ok('change password');
  r = await call('/v1/export', { cookie }); assert.equal(r.d.email, email); assert.ok(!JSON.stringify(r.d).includes('pass')); ok('data export (no password hash included)');
  r = await call('/v1/devices/' + (await call('/v1/devices', { cookie })).d[0].id, { cookie, method: 'DELETE' }); assert.equal(r.s, 200);
  assert.equal((await call('/v1/account', user)).s, 401); ok('disconnecting a browser stops its token working');
  assert.equal((await call('/v1/me', { cookie, method: 'DELETE', body: { password: 'wrong' } })).s, 401);
  assert.equal((await call('/v1/me', { cookie, method: 'DELETE', body: { password: 'brandnewpass1' } })).s, 200);
  assert.equal((await call('/v1/me', { cookie })).s, 401); assert.equal((await call('/v1/auth/login', { body: { email, password: 'brandnewpass1' } })).s, 401); ok('delete account removes everything');

  console.log('\nALL WEB TESTS PASSED');
})().catch(e => { console.error('\nFAIL:', e); process.exitCode = 1; }).finally(() => { server.kill(); setTimeout(() => process.exit(), 100); });
const STAT = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];
