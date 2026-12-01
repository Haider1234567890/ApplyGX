'use strict';

/* ---------- tiny helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
// Builds DOM safely (text is never parsed as HTML)
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
};
const chip = (t, cls = '') => el('span', { class: 'chip ' + cls }, t);
const compact = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const fmtDate = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

let S = {};          // all stored data
let JOB = null;      // job detected on the active tab
const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];

async function load() {
  const r = await ext.storage.local.get(null);
  S = { ...structuredClone(DEFAULTS), ...r };
  S.profile = { ...DEFAULTS.profile, ...r.profile };
}
let rev = 0; // counts local edits, so a slow sync never overwrites newer changes
const SYNCED = ['apps', 'docs', 'profile', 'tombs'];
const save = (...keys) => {
  if (keys.some(k => SYNCED.includes(k))) { rev++; scheduleSync(); }
  return ext.storage.local.set(Object.fromEntries(keys.map(k => [k, S[k]])));
};
const openSite = p => ext.tabs.create({ url: SITE_URL + p });
const plans = () => S.account?.plans || PLANS;
const isPro = () => !!S.account?.unlimited;

let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3400);
}
const copy = async (txt, msg = 'Copied') => { await navigator.clipboard.writeText(txt); toast(msg); };

function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  return fn()
    .catch(async e => {
      if (e.code === 'OUT_OF_CREDITS') {
        await refreshAccount(); goPlan();
        toast("You've used all of today's applications. Top up or go Pro to keep going.", true);
      } else if (e.code === 'PRO_REQUIRED') { goPlan(); toast('That option is part of Pro.', true); }
      else if (e.code === 'SIGNED_OUT') { S.auth = null; renderConnect(); goPlan(); toast(e.message, true); }
      else toast(e.message, true);
    })
    .finally(() => { btn.disabled = false; btn.textContent = old; });
}

function showTab(n) {
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === n));
  $$('.pane').forEach(p => p.classList.toggle('on', p.id === 'tab-' + n));
}
const goPlan = () => { showTab('account'); $('#plan').scrollIntoView(); };
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

/* ---------- talking to the page ---------- */
const activeTab = async () => (await ext.tabs.query({ active: true, currentWindow: true }))[0];
async function toPage(msg) {
  const tab = await activeTab();
  if (!tab?.id) return null;
  try { return await ext.tabs.sendMessage(tab.id, msg); }
  catch {
    try { // tab was open before install: inject the content script now
      await ext.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      return await ext.tabs.sendMessage(tab.id, msg);
    } catch { return null; }
  }
}

/* ---------- AI + account ---------- */
const ck = t => (JOB?.url ? JOB.url + '|' + t : undefined);
const currentJob = () => ({
  title: $('#jTitle').value.trim(), company: $('#jCompany').value.trim(),
  description: $('#jDesc').value.trim(), url: JOB?.url || '', location: JOB?.location || ''
});
function cvText(id) {
  if (!id || id === 'master') return S.profile.masterCv || S.docs.find(d => d.type === 'cv' && d.text)?.text || '';
  return S.docs.find(d => d.id === id)?.text || '';
}

async function ai(task, args, tag) {
  const j = currentJob();
  const jobKey = j.url || (j.title + '|' + j.company) || j.description.slice(0, 200);
  const r = await ext.runtime.sendMessage({ type: 'ai', task, args, jobKey, label: (j.title + ' ' + j.company).trim(), cacheKey: ck(tag) });
  if (!r?.ok) { const e = new Error(r?.error || 'No response from the extension. Reload it and try again.'); e.code = r?.code; throw e; }
  if (r.account) { S.account = r.account; renderCredits(); renderPlan(); applyProLock(); }
  autoTrack();
  return r.text;
}

async function refreshAccount() {
  const r = await ext.runtime.sendMessage({ type: 'server', path: '/v1/account' }).catch(() => null);
  if (r?.ok) S.account = r.data;
  else if (r?.code === 'SIGNED_OUT') { S.auth = null; renderConnect(); }
  renderCredits(); renderPlan(); applyProLock();
}
window.addEventListener('focus', refreshAccount);

function renderCredits() {
  const p = $('#credits'), a = S.account;
  p.className = 'pill';
  if (a?.unlimited) { p.textContent = 'Pro · unlimited'; p.classList.add('pro'); return; }
  const n = a ? a.totalLeft : plans().freePerDay;
  p.textContent = `${n} ${n === 1 ? 'application' : 'applications'} left today`;
  p.classList.add(n === 0 ? 'out' : n <= 3 ? 'low' : 'ok');
}
$('#credits').onclick = goPlan;

function renderPlan() {
  const root = $('#plan'), a = S.account, P = plans();
  root.replaceChildren();
  const limit = a?.dailyLimit || P.freePerDay;
  const leftFree = a ? a.leftToday : limit;
  const hero = a?.unlimited
    ? el('div', { class: 'card hero' }, el('div', { class: 'big' }, '∞'),
        el('div', { class: 'grow' }, el('b', {}, 'Pro: unlimited applications'),
          el('div', { class: 'hint' }, `${a.jobsToday} job${a.jobsToday === 1 ? '' : 's'} worked on today`)))
    : el('div', { class: 'card hero' }, el('div', { class: 'big' }, a ? a.totalLeft : limit),
        el('div', { class: 'grow' }, el('b', {}, 'applications left today'),
          el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(100 * leftFree / limit)}%` })),
          el('div', { class: 'hint' }, `${leftFree} of ${limit} free today, refilled every midnight` + (a?.bonus ? `, plus ${a.bonus} from top-ups` : ''))));
  const tile = (name, price, text, btn, hot) => el('div', { class: 'tile' + (hot ? ' hot' : '') },
    el('b', {}, name), el('span', { class: 'price' }, price), el('span', { class: 'hint' }, text), btn);
  const go = label => el('button', { class: 'mini pri', onclick: () => openSite('/app#billing') }, label);
  root.append(hero,
    el('div', { class: 'tiles' },
      tile('Free', '£0', `${P.freePerDay} job applications every day`, null),
      tile('Top-up', `${P.topupPrice} once`, `${P.topupApps} more applications, used after your free ones`, go('Buy top-up')),
      tile('Pro', `${P.proPrice} / month`, 'Unlimited applications, plus advanced CV and letter tuning', go(a?.unlimited ? 'Manage plan' : 'Go Pro'), true)),
    el('p', { class: 'hint' }, 'You buy on the ApplyGX website' + (S.auth ? '.' : ', then connect your account above so it shows up here.') +
      ' One application is one job: analyzing it, improving your CV lines and writing letters for the same job all count once.'));
}
function renderConnect() {
  const root = $('#connect');
  root.replaceChildren();
  if (S.auth) {
    root.append(el('div', { class: 'card' }, el('h3', {}, 'Connected'),
      el('p', { class: 'hint' }, `Signed in as ${S.auth.email}. Your credits, jobs and CV match the website.`),
      el('div', { class: 'row' }, el('button', { class: 'mini pri', onclick: () => openSite('/app') }, 'Open dashboard'), el('button', { class: 'mini', onclick: disconnect }, 'Disconnect'))));
    return;
  }
  const code = el('input', { placeholder: 'ABCD2345', maxlength: '9', 'aria-label': 'Connect code', style: 'text-transform:uppercase;letter-spacing:2px' });
  root.append(el('div', { class: 'card' }, el('h3', {}, 'Connect your ApplyGX account'),
    el('p', { class: 'hint' }, 'Create a free account on the website to buy credits, sync your jobs and CV, and use the full dashboard. It shows you an 8-letter code to type here.'),
    el('button', { class: 'primary', onclick: () => openSite('/connect') }, 'Get my code on the website'),
    el('div', { class: 'row' }, code, el('button', { onclick: e => busy(e.currentTarget, 'Connecting…', async () => {
      const r = await ext.runtime.sendMessage({ type: 'connect', code: code.value.trim() });
      if (!r?.ok) throw new Error(r?.error || 'That code did not work.');
      S.auth = r.data.auth; S.account = r.data.account;
      renderConnect(); renderCredits(); renderPlan(); applyProLock(); toast('Connected');
      await syncNow();
    }) }, 'Connect'))));
}
async function disconnect() {
  await ext.runtime.sendMessage({ type: 'disconnect' });
  S.auth = null; S.account = null; renderConnect(); renderCredits(); renderPlan(); applyProLock();
  await refreshAccount(); toast('Disconnected');
}

/* ---------- sync with the website (only when connected) ---------- */
let syncTimer;
function scheduleSync() { if (!S.auth) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 800); }
async function syncNow() {
  if (!S.auth) return;
  const start = rev;
  const strip = ({ file, ...d }) => ({ ...d, hasFile: !!file }); // files never leave this browser
  const r = await ext.runtime.sendMessage({ type: 'server', path: '/v1/sync', body: { apps: S.apps, docs: S.docs.map(strip), tombs: S.tombs, profile: S.profile } }).catch(() => null);
  if (r?.code === 'SIGNED_OUT') { S.auth = null; renderConnect(); return; }
  if (!r?.ok) return;
  if (rev !== start) return scheduleSync(); // you edited while syncing: go again with the new edits
  const d = r.data, local = new Map(S.docs.map(x => [x.id, x]));
  S.docs = d.docs.map(x => ({ ...x, file: local.get(x.id)?.file }));
  S.apps = d.apps; S.tombs = [];
  if ((d.profile?.updated || 0) >= (S.profile.updated || 0)) S.profile = { ...DEFAULTS.profile, ...d.profile };
  await ext.storage.local.set({ docs: S.docs, apps: S.apps, tombs: [], profile: S.profile });
  loadSettings(); renderLibrary(); renderTracker(); renderQuick();
}

function applyProLock() {
  const pro = isPro();
  $$('[data-pro]').forEach(x => (x.disabled = !pro));
  $$('.prolock').forEach(x => x.classList.toggle('hidden', pro));
  $$('.pro-card').forEach(x => x.classList.toggle('locked', !pro));
}
$$('.go-pro').forEach(b => (b.onclick = goPlan));

/* ---------- JOB tab ---------- */
const SKILLS = ['JavaScript', 'TypeScript', 'Python', 'Java', 'C#', 'C++', 'Golang', 'Rust', 'PHP', 'Ruby', 'Swift', 'Kotlin', 'SQL', 'NoSQL',
  'React', 'Angular', 'Vue', 'Node.js', 'Next.js', 'HTML', 'CSS', 'GraphQL', 'REST', 'API', 'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes',
  'Terraform', 'CI/CD', 'Git', 'Linux', 'Agile', 'Scrum', 'Jira', 'Excel', 'Power BI', 'Tableau', 'Looker', 'Machine Learning',
  'Data Analysis', 'Statistics', 'ETL', 'Snowflake', 'Salesforce', 'HubSpot', 'SEO', 'Google Analytics', 'Copywriting',
  'Content Marketing', 'Social Media', 'Figma', 'Photoshop', 'UX', 'UI', 'Project Management', 'Stakeholder Management', 'Budgeting',
  'Forecasting', 'Negotiation', 'Customer Service', 'Account Management', 'Sales', 'B2B', 'CRM', 'Recruitment', 'Payroll',
  'Compliance', 'GDPR', 'Risk Management', 'Audit', 'Accounting', 'Xero', 'SAP', 'Leadership', 'Mentoring', 'Communication',
  'Problem Solving', 'Time Management', 'Teamwork', 'Presentation', 'Research', 'Microsoft Office', 'PowerPoint', 'Customer Success',
  'Operations', 'Supply Chain', 'Logistics', 'Lean', 'Six Sigma', 'Public Speaking', 'Training', 'Coaching'];
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// short acronyms (<=3 chars) are matched case-sensitively to avoid false hits
const hasTerm = (txt, term) => new RegExp(`(^|[^a-z0-9+#])${esc(term)}($|[^a-z0-9+#])`, term.length <= 3 ? '' : 'i').test(txt);

function renderSetup() { $('#setup').classList.toggle('hidden', !!cvText('master')); }
$('#goCv').onclick = () => { showTab('account'); $('#pCv').focus(); };

function renderQuick() {
  const d = $('#jDesc').value;
  const found = d.length > 100 ? SKILLS.filter(s => hasTerm(d, s)) : [];
  const cv = cvText('master');
  $('#quickSkills').classList.toggle('hidden', !found.length);
  $('#quickSkills .chips').replaceChildren(...found.map(s => chip(s, cv ? (hasTerm(cv, s) ? 'have' : 'miss') : '')));
  $('#quickLegend').textContent = cv ? 'Green: already on your CV. Amber: not on your CV yet.' : 'Add your CV in Account to see which of these you already cover.';
}

async function setJob(job) {
  JOB = job;
  $('#jTitle').value = job.title || '';
  $('#jCompany').value = job.company || '';
  $('#jDesc').value = job.description || '';
  renderQuick();
  await loadCached();
}

async function loadCached() {
  if (!JOB?.url) return;
  const { cache = {} } = await ext.storage.local.get('cache');
  const get = t => cache[JOB.url + '|' + t]?.text;
  try { if (get('analyze')) renderAnalysis(extractJSON(get('analyze'))); } catch {}
  try { if (get('bullets')) { const b = extractJSON(get('bullets')); renderBullets(b.bullets, b.alternatives); } } catch {}
  if (get('cover')) { $('#coText').value = get('cover'); $('#coOut').classList.remove('hidden'); }
}

function renderAnalysis(a) {
  const cv = cvText('master').toLowerCase();
  const root = $('#analysis');
  root.replaceChildren();
  const skillChip = s => chip(s, cv ? (cv.includes(String(s).toLowerCase()) ? 'have' : 'miss') : '');

  if (a.matchScore != null && !isNaN(Number(a.matchScore))) {
    const n = Math.max(0, Math.min(100, Number(a.matchScore)));
    root.append(el('div', { class: 'card score' }, el('b', {}, n + '%'),
      el('div', { class: 'meter' }, el('div', { class: 'bar' }, el('i', { style: `width:${n}%` })),
        el('span', { class: 'hint' }, 'How well your CV matches this job'))));
  }
  if (a.summary?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'The job in brief'),
    el('ul', { class: 'plain' }, a.summary.map(s => el('li', {}, s)))));
  if (a.requiredSkills?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'Skills they require'),
    el('div', { class: 'chips' }, a.requiredSkills.map(skillChip))));
  if (a.niceToHave?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'Nice to have'),
    el('div', { class: 'chips' }, a.niceToHave.map(s => chip(s)))));
  if (a.gaps?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'Not yet shown on your CV'),
    el('ul', { class: 'plain' }, a.gaps.map(s => el('li', {}, s)))));
  if (a.cvSuggestions?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'What to add to your CV'),
    el('ul', { class: 'tips' }, a.cvSuggestions.map(s => el('li', {},
      el('span', {}, el('span', { class: 'tag' }, s.section), s.tip),
      el('button', { class: 'mini', onclick: () => copy(s.tip) }, 'Copy'))))));
  if (a.keywords?.length) root.append(el('div', { class: 'card' }, el('h3', {}, 'Words to use in your CV'),
    el('div', { class: 'chips' }, a.keywords.map(k => chip(k))),
    el('button', { class: 'mini', onclick: () => copy(a.keywords.join(', '), 'Words copied') }, 'Copy these words')));

  root.append(el('div', { class: 'row' },
    el('button', { class: 'primary grow', onclick: () => { showTab('cv'); $('#btnBullets').click(); } }, 'Improve my CV lines'),
    el('button', { class: 'primary grow', onclick: () => { showTab('cover'); $('#btnCover').click(); } }, 'Write cover letter')));
}

$('#jDesc').addEventListener('input', renderQuick);
$('#btnAnalyze').onclick = e => busy(e.currentTarget, 'Analyzing…', async () => {
  const j = currentJob();
  if (j.description.length < 80) return toast('No job text found. Highlight it on the page, or paste it here.', true);
  if (!cvText('master')) toast('No CV saved yet, so there will be no match score.', true);
  renderAnalysis(extractJSON(await ai('analyze', { job: j, cv: cvText('master') }, 'analyze')));
});

/* ---------- Tracker ---------- */
const findApp = j => S.apps.find(a => (j.url ? a.url === j.url : a.title === j.title && a.company === j.company));
const newApp = (j, status) => ({ id: crypto.randomUUID(), title: j.title || 'Untitled role', company: j.company, location: j.location,
  url: j.url, status, added: Date.now(), updated: Date.now(), appliedOn: status === 'Applied' ? Date.now() : null, notes: '' });

async function autoTrack() { // jobs you use ApplyGX on are saved for you
  const j = currentJob();
  if ((!j.url && !j.title) || findApp(j)) return;
  S.apps.unshift(newApp(j, 'Saved'));
  await save('apps'); renderTracker();
}
$('#btnTrack').onclick = async () => {
  const j = currentJob();
  if (!j.title && !j.url) return toast('Open a job first.', true);
  if (findApp(j)) return toast('Already in your tracker');
  await autoTrack(); toast('Saved to your tracker');
};
$('#btnApplied').onclick = async () => {
  const j = currentJob();
  if (!j.title && !j.url) return toast('Open a job first.', true);
  let a = findApp(j);
  if (!a) { a = newApp(j, 'Applied'); S.apps.unshift(a); }
  else { a.status = 'Applied'; a.updated = Date.now(); a.appliedOn ||= Date.now(); }
  await save('apps'); renderTracker(); toast('Marked as applied');
};

function renderTracker() {
  $('#stats').replaceChildren(...STATUSES.map(s => el('div', { class: 'stat' }, el('b', {}, S.apps.filter(a => a.status === s).length), el('small', {}, s))));
  const apps = [...S.apps].sort((a, b) => b.updated - a.updated);
  $('#appList').replaceChildren(...(apps.length ? apps.map(appCard)
    : [el('div', { class: 'empty' }, el('b', {}, 'No jobs yet'), el('br'),
        'Open a job posting and press Save job or I\'ve applied on the Job tab.')]));
}
function appCard(a) {
  return el('div', { class: 'card app s-' + a.status },
    el('div', { class: 'head' },
      el('div', {}, el('b', {}, a.title),
        el('div', { class: 'hint' }, [a.company, a.location, a.appliedOn ? 'Applied ' + fmtDate(a.appliedOn) : 'Saved ' + fmtDate(a.added)].filter(Boolean).join(' · '))),
      el('select', { style: 'width:106px', 'aria-label': 'Status', onchange: async e => {
        a.status = e.target.value; a.updated = Date.now();
        if (a.status === 'Applied') a.appliedOn ||= Date.now();
        await save('apps'); renderTracker();
      } }, STATUSES.map(s => el('option', { value: s, selected: s === a.status }, s)))),
    el('input', { placeholder: 'Notes: who you spoke to, deadlines, salary…', value: a.notes || '', onchange: async e => { a.notes = e.target.value; a.updated = Date.now(); await save('apps'); } }),
    el('div', { class: 'row' },
      a.url && el('button', { class: 'mini', onclick: () => ext.tabs.create({ url: a.url }) }, 'Open job'),
      el('button', { class: 'mini danger', onclick: async () => { S.apps = S.apps.filter(x => x.id !== a.id); S.tombs.push({ id: a.id, updated: Date.now() }); await save('apps', 'tombs'); renderTracker(); } }, 'Remove')));
}

/* ---------- CV boost ---------- */
function fillCvSelects() {
  for (const id of ['#cvBase', '#coBase']) {
    const s = $(id), cur = s.value;
    s.replaceChildren(el('option', { value: 'master' }, 'My main CV (from Account)'),
      ...S.docs.filter(d => d.type === 'cv' && d.text).map(d => el('option', { value: d.id }, d.name)));
    if ([...s.options].some(o => o.value === cur)) s.value = cur;
  }
}
function renderBullets(list, alts) {
  const root = $('#bulletsOut');
  root.replaceChildren();
  if (!list?.length) return;
  root.append(el('div', { class: 'card' }, el('h3', {}, 'Your improved CV lines'),
    el('p', { class: 'hint' }, 'Paste these under the matching job in your CV. Check each one is true for you.'),
    el('ul', { class: 'bul' }, list.map((b, i) => el('li', {},
      el('span', {}, b, alts?.[i] ? el('span', { class: 'alt' }, 'Other wording: ' + alts[i]) : null),
      el('button', { class: 'mini', onclick: () => copy(b) }, 'Copy')))),
    el('div', { class: 'row' },
      el('button', { onclick: () => copy(list.map(b => '• ' + b).join('\n'), 'All lines copied') }, 'Copy all'),
      el('button', { onclick: () => addDoc('cv', 'CV lines – ' + (currentJob().company || currentJob().title || 'job'), list.map(b => '• ' + b).join('\n')) }, 'Save to library'))));
}
const advCv = () => (isPro() ? compact({ style: $('#cvStyle').value, alts: $('#cvAlts').checked }) : {});
$('#btnBullets').onclick = e => busy(e.currentTarget, 'Writing…', async () => {
  const j = currentJob();
  if (!j.description) return toast('Add a job description first.', true);
  const cv = cvText($('#cvBase').value);
  if (!cv) { showTab('account'); $('#pCv').focus(); return toast('Add your CV first so the lines can be tailored.', true); }
  const text = await ai('bullets', { job: j, cv, focus: $('#cvFocus').value.trim(), count: $('#cvCount').value, adv: advCv() }, 'bullets');
  const b = extractJSON(text);
  renderBullets(b.bullets, b.alternatives);
});

/* ---------- Letter ---------- */
const advCover = () => (isPro() ? compact({ length: $('#coLength').value, structure: $('#coStructure').value,
  manager: $('#coManager').value.trim(), voice: $('#coVoice').value.trim() }) : {});
$('#btnCover').onclick = e => busy(e.currentTarget, 'Writing…', async () => {
  const j = currentJob();
  if (!j.description) return toast('Add a job description first.', true);
  const cv = cvText($('#coBase').value);
  if (!cv) toast('No CV found, so the letter will be general.', true);
  const text = await ai('cover', { job: j, cv, tone: $('#coTone').value, name: S.profile.name, notes: $('#coNotes').value.trim(), adv: advCover() }, 'cover');
  $('#coText').value = text.trim();
  $('#coOut').classList.remove('hidden');
});
$('#coCopy').onclick = () => copy($('#coText').value, 'Letter copied');
$('#coSave').onclick = () => addDoc('cover', 'Letter – ' + (currentJob().company || currentJob().title || 'job'), $('#coText').value);
$('#coFill').onclick = () => fillPage($('#coText').value);
async function fillPage(txt) {
  const r = await toPage({ type: 'fillCover', text: txt });
  if (r?.ok) return toast('Filled into the page');
  await copy(txt, "Couldn't find a cover letter box here, so it was copied. Paste it in.");
}

/* ---------- Library ---------- */
let libFilter = 'all', editing = null;
async function addDoc(type, name, text) {
  S.docs.unshift({ id: crypto.randomUUID(), type, name, text, created: Date.now(), updated: Date.now() });
  await save('docs'); renderLibrary(); toast('Saved to your library');
}
const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });

function renderLibrary() {
  const docs = S.docs.filter(d => libFilter === 'all' || d.type === libFilter);
  $('#docList').replaceChildren(...(docs.length ? docs.map(docCard)
    : [el('div', { class: 'empty' }, el('b', {}, 'Nothing saved yet'), el('br'), 'Press Add document to save your CV.')]));
  fillCvSelects(); renderSetup();
}
function docCard(d) {
  return el('div', { class: 'card doc' },
    el('div', {}, el('b', {}, d.name),
      el('div', { class: 'hint' }, `${d.type === 'cv' ? 'CV' : 'Cover letter'} · ${fmtDate(d.created)}${d.file ? ' · file: ' + d.file.name : ''}`)),
    d.text ? el('p', { class: 'snip' }, d.text.slice(0, 140) + (d.text.length > 140 ? '…' : '')) : null,
    el('div', { class: 'row wrap' },
      d.file && el('button', { class: 'mini pri', onclick: () => attachDoc(d) }, 'Attach to page'),
      d.type === 'cover' && d.text && el('button', { class: 'mini pri', onclick: () => fillPage(d.text) }, 'Fill into page'),
      d.text && el('button', { class: 'mini', onclick: () => copy(d.text) }, 'Copy text'),
      el('button', { class: 'mini', onclick: () => downloadDoc(d) }, 'Download'),
      el('button', { class: 'mini', onclick: () => openForm(d) }, 'Edit'),
      el('button', { class: 'mini danger', onclick: () => delDoc(d.id) }, 'Delete')));
}
async function attachDoc(d) {
  const r = await toPage({ type: 'attach', kind: d.type, file: d.file });
  toast(r?.ok ? 'Attached to the upload box' : 'No upload box found on this page', !r?.ok);
}
function downloadDoc(d) {
  const a = document.createElement('a');
  a.href = d.file ? d.file.dataUrl : URL.createObjectURL(new Blob([d.text || ''], { type: 'text/plain' }));
  a.download = d.file ? d.file.name : d.name + '.txt';
  a.click();
}
async function delDoc(id) {
  if (!confirm('Delete this document?')) return;
  S.docs = S.docs.filter(d => d.id !== id);
  S.tombs.push({ id, updated: Date.now() });
  await save('docs', 'tombs'); renderLibrary();
}
function openForm(d) {
  editing = d?.id || null;
  $('#dName').value = d?.name || ''; $('#dType').value = d?.type || 'cv';
  $('#dText').value = d?.text || ''; $('#dFile').value = '';
  $('#dHint').textContent = d?.file ? `Current file: ${d.file.name}. Choose another to replace it.` : '';
  $('#docForm').classList.remove('hidden');
  $('#dName').focus();
}
const closeForm = () => { editing = null; $('#docForm').classList.add('hidden'); };
$('#libNew').onclick = () => openForm(null);
$('#dCancel').onclick = closeForm;
$('#libFilter').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  libFilter = b.dataset.f;
  $$('#libFilter button').forEach(x => x.classList.toggle('on', x === b));
  renderLibrary();
});
$('#dFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  if (!$('#dName').value) $('#dName').value = f.name.replace(/\.[^.]+$/, '');
  if (/^text\//.test(f.type) || /\.(txt|md)$/i.test(f.name)) { if (!$('#dText').value) $('#dText').value = await f.text(); $('#dHint').textContent = ''; }
  else $('#dHint').textContent = 'The file is what gets attached on application forms. Paste its words below so the AI can read it too.';
};
$('#dSave').onclick = async () => {
  const f = $('#dFile').files[0];
  if (f && f.size > 8e6) return toast('File too large (8 MB max).', true);
  let d = editing && S.docs.find(x => x.id === editing);
  if (!d) { d = { id: crypto.randomUUID(), created: Date.now() }; S.docs.unshift(d); }
  Object.assign(d, { name: $('#dName').value.trim() || 'Untitled', type: $('#dType').value, text: $('#dText').value.trim(), updated: Date.now() });
  if (f) d.file = { name: f.name, type: f.type || 'application/octet-stream', dataUrl: await readFile(f) };
  await save('docs'); closeForm(); renderLibrary(); toast('Saved');
};

/* ---------- Account ---------- */
function loadSettings() {
  $('#pName').value = S.profile.name;
  if (document.activeElement !== $('#pCv')) $('#pCv').value = S.profile.masterCv;
  $('#sTone').value = S.profile.tone; $('#coTone').value = S.profile.tone;
}
$('#sSave').onclick = async () => {
  Object.assign(S.profile, { name: $('#pName').value.trim(), masterCv: $('#pCv').value.trim(), tone: $('#sTone').value, updated: Date.now() });
  $('#coTone').value = S.profile.tone;
  await save('profile');
  renderSetup(); renderQuick(); toast('Saved');
};
$('#sWipe').onclick = async () => {
  if (!confirm('Delete everything saved in this browser (CVs, files, letters, jobs)? Anything synced to your ApplyGX account stays there.')) return;
  await ext.runtime.sendMessage({ type: 'disconnect' }).catch(() => {});
  const { installId } = await ext.storage.local.get('installId'); // keep it, or free credits would reset
  await ext.storage.local.clear();
  if (installId) await ext.storage.local.set({ installId });
  location.reload();
};

/* ---------- start ---------- */
(async function init() {
  await load();
  loadSettings(); renderCredits(); renderPlan(); renderConnect(); applyProLock(); renderLibrary(); renderTracker();
  refreshAccount().then(syncNow);
  const r = await toPage({ type: 'getJob' });
  if (r?.job) {
    await setJob(r.job);
    $('#jHint').textContent = r.isJob
      ? 'Found on ' + new URL(r.job.url).hostname + '. Fix anything that looks wrong before analyzing.'
      : 'This may not be a job page. Highlight the job text on the page and reopen this popup to use your selection.';
  } else {
    $('#jHint').textContent = 'Open a job posting to load it automatically, or paste the description above.';
  }
})();
