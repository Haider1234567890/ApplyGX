if (typeof importScripts === 'function') importScripts('config.js'); // Chrome/Opera service worker (Firefox loads it via the manifest)

ext.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'badge' && sender.tab?.id) {
    const tabId = sender.tab.id;
    ext.action.setBadgeText({ tabId, text: m.job ? 'JOB' : '' });
    ext.action.setBadgeBackgroundColor({ tabId, color: '#ff2d5f' });
    return false;
  }
  if (m.type === 'ai') {
    serverCall('/v1/generate', { task: m.task, args: m.args, jobKey: m.jobKey, label: m.label })
      .then(async d => {
        if (m.cacheKey) await cacheSet(m.cacheKey, d.text);
        if (d.account) await ext.storage.local.set({ account: d.account });
        reply({ ok: true, text: d.text, account: d.account });
      }, e => reply({ ok: false, error: e.message, code: e.code }));
    return true; // async response
  }
  if (m.type === 'server' && ['/v1/account', '/v1/sync'].includes(m.path)) {
    serverCall(m.path, m.body)
      .then(async data => { if (m.path === '/v1/account') await ext.storage.local.set({ account: data }); reply({ ok: true, data }); },
        e => reply({ ok: false, error: e.message, code: e.code }));
    return true;
  }
  if (m.type === 'connect') { connect(m.code).then(data => reply({ ok: true, data }), e => reply({ ok: false, error: e.message })); return true; }
  if (m.type === 'disconnect') { disconnect().then(() => reply({ ok: true }), () => reply({ ok: true })); return true; }
  return false;
});

/* Anonymous install ID: lets the server count free daily applications before you connect an account. */
async function installId() {
  let { installId } = await ext.storage.local.get('installId');
  if (!installId) { installId = crypto.randomUUID(); await ext.storage.local.set({ installId }); }
  return installId;
}

async function serverCall(path, body) {
  const { auth } = await ext.storage.local.get('auth');
  const header = auth?.token ? 'Bearer ' + auth.token : 'Install ' + (await installId());
  let r;
  try {
    r = await fetch(SITE_URL + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', authorization: header },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error("Can't reach ApplyGX. Check your internet connection and try again.");
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && auth?.token) { // the account disconnected this browser
      await ext.storage.local.remove(['auth', 'account']);
      throw Object.assign(new Error('You were signed out of ApplyGX. Connect again in the Account tab.'), { code: 'SIGNED_OUT' });
    }
    if (d.account) await ext.storage.local.set({ account: d.account });
    throw Object.assign(new Error(d.error || `Server error ${r.status}`), { code: d.code });
  }
  return d;
}

const browserName = () => /OPR\//.test(navigator.userAgent) ? 'Opera' : /Firefox\//.test(navigator.userAgent) ? 'Firefox' : /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome';
async function connect(code) {
  let r;
  try {
    r = await fetch(SITE_URL + '/v1/connect/exchange', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: 'Browser extension (' + browserName() + ')' })
    });
  } catch { throw new Error("Can't reach ApplyGX. Check your internet connection and try again."); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'That code did not work.');
  await ext.storage.local.set({ auth: { token: d.token, email: d.email }, account: d.account });
  return { auth: { email: d.email }, account: d.account };
}
async function disconnect() {
  await serverCall('/v1/connect/disconnect', {}).catch(() => {});
  await ext.storage.local.remove(['auth', 'account']);
}

// Results are stored here (not in the popup) so they survive if the popup closes mid-request.
async function cacheSet(key, text) {
  const { cache = {} } = await ext.storage.local.get('cache');
  cache[key] = { text, ts: Date.now() };
  Object.keys(cache).sort((a, b) => cache[b].ts - cache[a].ts).slice(40).forEach(k => delete cache[k]);
  await ext.storage.local.set({ cache });
}
