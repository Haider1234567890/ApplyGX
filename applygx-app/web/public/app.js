'use strict';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { // builds DOM safely: text is never parsed as HTML
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
};
const B = document.body.dataset;
const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];
const fmt = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const uid = () => crypto.randomUUID();
const compact = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const parseJSON = t => JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
const h3 = t => el('h3', { style: 'margin:0' }, t);

let ME = null; // { email, account, history, apps, docs, profile }
const WS = { job: { title: '', company: '', url: '', description: '' }, cvId: 'master', out: {}, tab: 'analyze' };

async function api(path, body, method) {
  const r = await fetch('/v1' + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent('/app' + location.hash); throw new Error('Please log in again.'); }
  if (!r.ok) { const e = new Error(d.error || 'Something went wrong.'); e.code = d.code; e.data = d; throw e; }
  return d;
}
let toastT;
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => (t.className = 'toast'), 3600); }
const copy = async (txt, msg = 'Copied') => { await navigator.clipboard.writeText(txt); toast(msg); };
function busy(btn, label, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = label;
  return fn().catch(e => {
    if (e.code === 'OUT_OF_CREDITS') { if (e.data?.account) ME.account = e.data.account; location.hash = '#billing'; toast("You've used all of today's applications. Top up or go Pro to keep going.", true); }
    else if (e.code === 'PRO_REQUIRED') { location.hash = '#billing'; toast('That option is part of Pro.', true); }
    else toast(e.message, true);
  }).finally(() => { btn.disabled = false; btn.textContent = old; });
}
async function push(part) { const d = await api('/sync', part); ME.apps = d.apps; ME.docs = d.docs; ME.profile = d.profile; }
function cvText(id) {
  if (!id || id === 'master') return ME.profile.masterCv || ME.docs.find(d => d.type === 'cv' && d.text)?.text || '';
  return ME.docs.find(d => d.id === id)?.text || '';
}
const findApp = J => ME.apps.find(a => (J.url ? a.url === J.url : a.title === J.title && a.company === J.company));
async function autoTrack(status = 'Saved') {
  const J = WS.job; if (!J.title && !J.url) return null;
  let a = findApp(J);
  if (!a) {
    a = { id: uid(), title: J.title || 'Untitled role', company: J.company, location: '', url: J.url || '', status, added: Date.now(), updated: Date.now(), appliedOn: status === 'Applied' ? Date.now() : null, notes: '' };
    await push({ apps: [a] });
  }
  return a;
}

/* ---------- layout ---------- */
const NAV = [['overview', 'Overview'], ['workspace', 'Job workspace'], ['tracker', 'Tracker'], ['library', 'CV library'], ['billing', 'Plan and billing'], ['account', 'Account']];
const currentView = () => location.hash.slice(1).split('?')[0] || 'overview';
function renderSide() {
  const cur = currentView(), a = ME.account;
  $('#side').replaceChildren(
    el('a', { class: 'brand', href: '#overview' }, el('span', { class: 'logo' }), B.site),
    ...NAV.map(([id, label]) => el('a', { class: 'nv' + (id === cur ? ' on' : ''), href: '#' + id }, label)),
    el('span', { class: 'sp' }),
    el('a', { class: 'nv', href: '#billing' }, a.unlimited ? 'Pro · unlimited' : `${a.totalLeft} left today`),
    el('a', { class: 'nv', href: '#', onclick: async e => { e.preventDefault(); await api('/auth/logout', {}); location.href = '/'; } }, 'Log out'));
}
const VIEWS = {};
function route() {
  const v = VIEWS[currentView()] ? currentView() : 'overview';
  renderSide();
  const root = $('#view'); root.replaceChildren(); VIEWS[v](root);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
const head = (title, intro) => [el('h2', {}, title), el('p', { class: 'intro' }, intro)];

function hero() {
  const a = ME.account;
  return el('div', { class: 'card hero-card' },
    el('div', { class: 'big' }, a.unlimited ? '∞' : a.totalLeft),
    a.unlimited
      ? el('div', {}, h3('Pro: unlimited applications'), el('p', { class: 'hint', style: 'margin:6px 0 0' }, `${a.jobsToday} job${a.jobsToday === 1 ? '' : 's'} worked on today`))
      : el('div', { class: 'grow' }, h3('applications left today'),
          el('div', { class: 'bar', style: 'margin-top:10px' }, el('i', { style: `width:${Math.round(100 * a.leftToday / a.dailyLimit)}%` })),
          el('p', { class: 'hint', style: 'margin:8px 0 0' }, `${a.leftToday} of ${a.dailyLimit} free today, refilled every midnight` + (a.bonus ? `, plus ${a.bonus} from top-ups` : ''))));
}

/* ---------- connect the extension ---------- */
async function showConnect() {
  const m = $('#modal'), close = () => { m.replaceChildren(); document.removeEventListener('keydown', esc); };
  const esc = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc);
  const code = el('div', { class: 'code', 'aria-live': 'polite' }, '········');
  m.replaceChildren(el('div', { class: 'modal', onclick: e => { if (e.target.classList.contains('modal')) close(); } },
    el('div', { class: 'card' }, h3('Connect your browser'),
      el('p', { class: 'hint', style: 'margin:0' }, 'Open the extension, go to its Account tab, and type this code. It works for 10 minutes.'),
      code, el('button', { class: 'btn primary', onclick: close }, 'Done'))));
  try { code.textContent = (await api('/connect/code', {})).code; } catch (e) { code.textContent = ''; toast(e.message, true); }
}

/* ---------- overview ---------- */
VIEWS.overview = root => {
  const n = s => ME.apps.filter(a => a.status === s).length;
  const first = (ME.profile.name || '').split(' ')[0];
  root.append(...head(first ? `Hi ${first}` : 'Welcome', 'Your credits, jobs and tools in one place.'));
  const g = el('div', { class: 'gap' }); root.append(g);
  if (!cvText('master')) g.append(el('div', { class: 'card hero-card' }, el('div', { class: 'grow' }, h3('Start here: add your CV'),
    el('p', { class: 'hint', style: 'margin:6px 0 0' }, 'ApplyGX needs your CV to match and tailor things to each job.')), el('a', { class: 'btn primary', href: '#account' }, 'Add my CV')));
  g.append(hero(), el('div', { class: 'stats' }, STATUSES.map(s => el('div', { class: 'stat' }, el('b', {}, n(s)), el('span', {}, s)))));
  const recent = [...ME.apps].sort((a, b) => b.updated - a.updated).slice(0, 5);
  g.append(el('div', { class: 'cols' },
    el('div', { class: 'card gap' }, h3('Get the browser extension'),
      el('p', { class: 'hint', style: 'margin:0' }, 'Reads the job on any page, writes CV lines and letters, and attaches your CV in one click.'),
      el('div', { class: 'row' }, el('a', { class: 'btn sm', href: B.opera }, 'Opera GX'), el('a', { class: 'btn sm', href: B.chrome }, 'Chrome'), el('a', { class: 'btn sm', href: B.firefox }, 'Firefox')),
      el('p', { class: 'hint', style: 'margin:0' }, 'Already installed? Connect it so your credits and jobs match.'),
      el('div', {}, el('button', { class: 'btn sm', onclick: showConnect }, 'Connect my browser'))),
    el('div', { class: 'card gap' }, h3('Recent jobs'),
      recent.length ? el('div', { class: 'gap', style: 'gap:10px' }, recent.map(a => el('div', { class: 'row' }, el('div', { class: 'grow' }, el('b', {}, a.title), el('div', { class: 'hint tiny' }, [a.company, fmt(a.updated)].filter(Boolean).join(' · '))), el('span', { class: 'chip' }, a.status))))
        : el('p', { class: 'hint', style: 'margin:0' }, 'Nothing yet. Open the Job workspace, or use the extension on a job page.'),
      el('div', {}, el('a', { class: 'btn sm', href: '#workspace' }, 'Open job workspace')))));
};

/* ---------- job workspace ---------- */
async function run(task) {
  const J = WS.job;
  if ((J.description || '').trim().length < 80) return toast('Paste the job description first (at least a few lines).', true);
  const cv = cvText(WS.cvId);
  if ((task === 'bullets' || task === 'interview') && !cv) return toast('Add your CV first on the Account page.', true);
  const pro = ME.account.unlimited, v = id => $('#' + id)?.value.trim();
  const args = { job: { title: J.title, company: J.company, description: J.description }, cv, name: ME.profile.name };
  if (task === 'bullets') Object.assign(args, { focus: v('wsFocus'), count: v('wsCount'), adv: pro ? compact({ style: v('wsStyle'), alts: $('#wsAlts').checked }) : {} });
  if (task === 'cover') Object.assign(args, { tone: v('wsTone'), notes: v('wsNotes'), adv: pro ? compact({ length: v('wsLength'), structure: v('wsStructure'), manager: v('wsManager'), voice: v('wsVoice') }) : {} });
  if (task === 'followup') Object.assign(args, { kind: v('wsKind') });
  const jobKey = (J.url || (J.title + '|' + J.company)).trim() || J.description.slice(0, 200);
  const d = await api('/generate', { task, args, jobKey, label: (J.title + ' ' + J.company).trim() });
  ME.account = d.account; WS.out[task] = d.text; WS.tab = task;
  renderSide(); renderOut(); await autoTrack();
}
const sec = (title, ...kids) => el('div', { class: 'card gap', style: 'gap:10px' }, h3(title), ...kids);
const chipFor = (s, cv) => el('span', { class: 'chip ' + (cv ? (cv.includes(String(s).toLowerCase()) ? 'have' : 'miss') : '') }, s);

const RENDER = {
  analyze(raw) {
    const a = parseJSON(raw), cv = cvText(WS.cvId).toLowerCase(), out = el('div', { class: 'gap', style: 'gap:12px' });
    if (a.matchScore != null && !isNaN(+a.matchScore)) { const n = Math.max(0, Math.min(100, +a.matchScore)); out.append(el('div', { class: 'card row' }, el('b', { style: 'font-size:44px;letter-spacing:-2px' }, n + '%'), el('div', { class: 'grow' }, el('div', { class: 'bar' }, el('i', { style: `width:${n}%` })), el('span', { class: 'hint tiny' }, 'How well your CV matches this job')))); }
    if (a.summary?.length) out.append(sec('The job in brief', el('ul', { style: 'margin:0;padding-left:20px' }, a.summary.map(s => el('li', {}, s)))));
    if (a.requiredSkills?.length) out.append(sec('Skills they require', el('div', { class: 'chips' }, a.requiredSkills.map(s => chipFor(s, cv))), el('p', { class: 'hint tiny', style: 'margin:0' }, 'Green is on your CV. Amber is not yet.')));
    if (a.niceToHave?.length) out.append(sec('Nice to have', el('div', { class: 'chips' }, a.niceToHave.map(s => chipFor(s, '')))));
    if (a.gaps?.length) out.append(sec('Not yet shown on your CV', el('ul', { style: 'margin:0;padding-left:20px' }, a.gaps.map(s => el('li', {}, s)))));
    if (a.cvSuggestions?.length) out.append(sec('What to add to your CV', el('ul', { class: 'tips' }, a.cvSuggestions.map(s => el('li', {}, el('span', {}, el('b', { style: 'color:var(--red-soft)' }, s.section + ': '), s.tip), el('button', { class: 'btn sm', onclick: () => copy(s.tip) }, 'Copy'))))));
    if (a.keywords?.length) out.append(sec('Words to use in your CV', el('div', { class: 'chips' }, a.keywords.map(k => el('span', { class: 'chip' }, k))), el('div', {}, el('button', { class: 'btn sm', onclick: () => copy(a.keywords.join(', '), 'Words copied') }, 'Copy these words'))));
    return out;
  },
  bullets(raw) {
    const b = parseJSON(raw), list = b.bullets || [];
    return sec('Your improved CV lines', el('p', { class: 'hint tiny', style: 'margin:0' }, 'Paste these under the matching job in your CV. Check each one is true for you.'),
      el('ul', { class: 'tips' }, list.map((t, i) => el('li', {}, el('span', {}, t, b.alternatives?.[i] ? el('span', { class: 'other' }, 'Other wording: ' + b.alternatives[i]) : null), el('button', { class: 'btn sm', onclick: () => copy(t) }, 'Copy')))),
      el('div', { class: 'row' }, el('button', { class: 'btn sm', onclick: () => copy(list.map(t => '• ' + t).join('\n'), 'All lines copied') }, 'Copy all'),
        el('button', { class: 'btn sm', onclick: () => addDoc('cv', 'CV lines – ' + (WS.job.company || WS.job.title || 'job'), list.map(t => '• ' + t).join('\n')) }, 'Save to library')));
  },
  cover(raw) {
    const ta = el('textarea', { rows: '16', oninput: e => (WS.out.cover = e.target.value) }, raw.trim());
    return sec('Your cover letter', ta, el('div', { class: 'row' }, el('button', { class: 'btn sm', onclick: () => copy(ta.value, 'Letter copied') }, 'Copy'),
      el('button', { class: 'btn sm', onclick: () => addDoc('cover', 'Letter – ' + (WS.job.company || WS.job.title || 'job'), ta.value) }, 'Save to library')));
  },
  interview(raw) {
    const q = parseJSON(raw).questions || [];
    return el('div', { class: 'gap', style: 'gap:12px' }, q.map((x, i) => sec(`${i + 1}. ${x.q}`, el('p', { class: 'hint', style: 'margin:0' }, 'What they are checking: ' + x.why), el('p', { style: 'margin:0' }, el('b', {}, 'Answer outline: '), x.answer))));
  },
  followup(raw) {
    return sec('Your email', el('pre', { class: 'out' }, raw.trim()), el('div', {}, el('button', { class: 'btn sm', onclick: () => copy(raw.trim(), 'Email copied') }, 'Copy')));
  }
};
function renderOut() {
  const box = $('#out'); if (!box) return;
  const TABS = [['analyze', 'Match'], ['bullets', 'CV lines'], ['cover', 'Letter'], ['interview', 'Interview'], ['followup', 'Follow-up']];
  let body;
  const raw = WS.out[WS.tab];
  if (!raw) body = el('div', { class: 'card' }, el('p', { class: 'hint', style: 'margin:0' }, 'Paste a job on the left and press a button. Results appear here.'));
  else { try { body = RENDER[WS.tab](raw); } catch { body = el('p', { class: 'hint' }, 'Could not read that reply. Press the button again.'); } }
  box.replaceChildren(el('div', { class: 'tabs' }, TABS.map(([k, l]) => el('button', { class: WS.tab === k ? 'on' : '', onclick: () => { WS.tab = k; renderOut(); } }, l + (WS.out[k] ? ' ●' : '')))), body);
}
async function addDoc(type, name, text) {
  await push({ docs: [{ id: uid(), type, name, text, created: Date.now(), updated: Date.now() }] });
  toast('Saved to your library');
}

VIEWS.workspace = root => {
  const J = WS.job, pro = ME.account.unlimited;
  root.append(...head('Job workspace', 'Paste any job description to get a match score, improved CV lines, a cover letter, interview prep and follow-up emails. Each job uses one application, however many tools you run on it.'));
  const field = (label, ctl) => el('label', {}, label, ctl);
  const sel = (id, opts, o = {}) => el('select', { id, ...o }, opts.map(([v, t]) => el('option', { value: v }, t)));
  const tone = sel('wsTone', [['professional', 'Professional'], ['friendly', 'Friendly'], ['confident', 'Confident'], ['concise', 'Concise'], ['enthusiastic', 'Enthusiastic']]);
  tone.value = ME.profile.tone || 'professional';
  const go = (task, label, primary) => el('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: e => busy(e.currentTarget, 'Working…', () => run(task)) }, label);
  const lock = { disabled: !pro };
  const left = el('div', { class: 'gap' },
    el('div', { class: 'card gap' },
      el('div', { class: 'row' }, el('input', { class: 'grow', placeholder: 'Job title', value: J.title, oninput: e => (J.title = e.target.value) }), el('input', { class: 'grow', placeholder: 'Company', value: J.company, oninput: e => (J.company = e.target.value) })),
      el('input', { placeholder: 'Link to the job (optional)', value: J.url, oninput: e => (J.url = e.target.value) }),
      el('textarea', { rows: '11', placeholder: 'Paste the whole job description here…', oninput: e => (J.description = e.target.value) }, J.description),
      field('Which CV to use', el('select', { onchange: e => (WS.cvId = e.target.value) }, el('option', { value: 'master' }, 'My main CV (Account page)'), ME.docs.filter(d => d.type === 'cv' && d.text).map(d => el('option', { value: d.id, selected: WS.cvId === d.id }, d.name)))),
      go('analyze', 'Analyze and match to my CV', true),
      el('div', { class: 'row' }, el('button', { class: 'btn sm', onclick: async () => { await autoTrack(); toast('Saved to your tracker'); } }, 'Save job'),
        el('button', { class: 'btn sm', onclick: async () => { const a = await autoTrack('Applied'); if (a && a.status !== 'Applied') { a.status = 'Applied'; a.updated = Date.now(); a.appliedOn = Date.now(); await push({ apps: [a] }); } toast('Marked as applied'); } }, "I've applied"))),
    el('div', { class: 'card gap' }, h3('Write'),
      el('div', { class: 'row' }, field('How many CV lines', sel('wsCount', [['4', '4'], ['6', '6'], ['8', '8']])), el('label', { class: 'grow' }, 'Anything to stress?', el('input', { id: 'wsFocus', placeholder: 'e.g. teamwork, Excel' }))),
      go('bullets', 'Improve my CV lines'),
      el('div', { class: 'row' }, field('Letter tone', tone), el('label', { class: 'grow' }, 'Anything to add?', el('input', { id: 'wsNotes', placeholder: 'e.g. I can start in March' }))),
      go('cover', 'Write cover letter')),
    el('div', { class: 'card gap' }, h3('More tools'),
      go('interview', 'Interview prep: likely questions and answers'),
      el('div', { class: 'row' }, sel('wsKind', [['thanks', 'Thank-you after an interview'], ['chase', 'Chase up an application']], { class: 'grow' }), go('followup', 'Write email'))),
    el('div', { class: 'card gap pro-box' + (pro ? '' : ' pro-lock') }, el('div', { class: 'row' }, h3('Advanced tuning'), el('span', { class: 'tag' }, 'Pro'), pro ? null : el('a', { class: 'btn sm', href: '#billing', style: 'margin-left:auto' }, 'Unlock')),
      el('div', { class: 'row' }, el('label', { class: 'grow' }, 'CV line style', sel('wsStyle', [['', 'Balanced'], ['achievement', 'Results first (numbers)'], ['ats', "Packed with the job's keywords"], ['punchy', 'Short and punchy']], lock)),
        el('label', { class: 'grow' }, 'Letter length', sel('wsLength', [['', 'Standard (about 280 words)'], ['short', 'Short (about 150)'], ['detailed', 'Detailed (about 400)']], lock))),
      el('div', { class: 'row' }, el('label', { class: 'grow' }, 'Letter approach', sel('wsStructure', [['', 'Standard'], ['story', 'Tell a story'], ['achievement', 'Lead with achievements']], lock)),
        el('label', { class: 'grow' }, "Hiring manager's name", el('input', { id: 'wsManager', placeholder: 'e.g. Ms Patel', ...lock }))),
      el('label', { style: 'flex-direction:row;align-items:center;gap:8px;color:var(--text)' }, el('input', { id: 'wsAlts', type: 'checkbox', style: 'width:auto', ...lock }), 'Give me a second wording for each CV line'),
      el('label', {}, 'Match my writing voice', el('textarea', { id: 'wsVoice', rows: '3', placeholder: 'Paste a paragraph you have written, such as an old email', ...lock }))));
  root.append(el('div', { class: 'cols' }, left, el('div', { id: 'out' })));
  renderOut();
};

/* ---------- tracker ---------- */
async function moveApp(a, status) {
  if (a.status === status) return;
  a.status = status; a.updated = Date.now();
  if (status === 'Applied') a.appliedOn ||= Date.now();
  await push({ apps: [a] }); route();
}
VIEWS.tracker = root => {
  root.append(...head('Tracker', 'Every job you save or apply to. Drag a card between columns, or use the arrow buttons. Jobs you use ApplyGX on are added automatically.'));
  const t = el('input', { class: 'grow', placeholder: 'Job title' }), c = el('input', { class: 'grow', placeholder: 'Company' }), u = el('input', { class: 'grow', placeholder: 'Link (optional)' });
  root.append(el('div', { class: 'card row', style: 'margin-bottom:16px' }, t, c, u, el('button', { class: 'btn primary sm', onclick: async () => {
    if (!t.value.trim()) return toast('Add a job title.', true);
    await push({ apps: [{ id: uid(), title: t.value.trim(), company: c.value.trim(), url: /^https?:\/\//i.test(u.value) ? u.value.trim() : '', status: 'Saved', added: Date.now(), updated: Date.now(), notes: '' }] }); route();
  } }, 'Add job')));
  root.append(el('div', { class: 'board' }, STATUSES.map((s, si) => {
    const apps = ME.apps.filter(a => a.status === s).sort((a, b) => b.updated - a.updated);
    return el('div', { class: 'col', ondragover: e => { e.preventDefault(); e.currentTarget.classList.add('over'); }, ondragleave: e => e.currentTarget.classList.remove('over'),
      ondrop: e => { e.preventDefault(); const a = ME.apps.find(x => x.id === e.dataTransfer.getData('text/plain')); if (a) moveApp(a, s); } },
      el('h4', {}, el('span', {}, s), el('span', {}, apps.length)),
      apps.length ? apps.map(a => el('div', { class: 'job s-' + a.status, draggable: 'true', ondragstart: e => e.dataTransfer.setData('text/plain', a.id) },
        el('b', {}, a.title), el('span', { class: 'hint tiny' }, [a.company, a.appliedOn ? 'Applied ' + fmt(a.appliedOn) : 'Saved ' + fmt(a.added)].filter(Boolean).join(' · ')),
        el('input', { placeholder: 'Notes…', value: a.notes || '', 'aria-label': 'Notes', onchange: async e => { a.notes = e.target.value; a.updated = Date.now(); await push({ apps: [a] }); } }),
        el('div', { class: 'row', style: 'gap:6px' },
          si > 0 && el('button', { class: 'btn sm', 'aria-label': 'Move to ' + STATUSES[si - 1], onclick: () => moveApp(a, STATUSES[si - 1]) }, '←'),
          si < 4 && el('button', { class: 'btn sm', 'aria-label': 'Move to ' + STATUSES[si + 1], onclick: () => moveApp(a, STATUSES[si + 1]) }, '→'),
          a.url && el('a', { class: 'btn sm', href: a.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open'),
          el('button', { class: 'btn sm danger', style: 'margin-left:auto', onclick: async () => { await push({ tombs: [{ id: a.id, updated: Date.now() }] }); route(); } }, 'Remove'))))
        : el('p', { class: 'hint tiny', style: 'margin:6px 4px' }, 'Empty')
    );
  })));
};

/* ---------- library ---------- */
VIEWS.library = root => {
  root.append(...head('CV library', 'Keep your CVs and cover letters in one place. They sync with the browser extension, where you can also attach the original file to application forms.'));
  let editing = null;
  const name = el('input', { placeholder: 'Name, e.g. CV – Marketing' }), type = el('select', {}, el('option', { value: 'cv' }, 'CV'), el('option', { value: 'cover' }, 'Cover letter'));
  const text = el('textarea', { rows: '10', placeholder: 'Paste the text of your CV or letter here' });
  const list = el('div', { class: 'gap' });
  const draw = () => list.replaceChildren(...(ME.docs.length ? [...ME.docs].sort((a, b) => b.updated - a.updated).map(d => el('div', { class: 'card gap', style: 'gap:8px' },
    el('div', { class: 'row' }, el('b', { class: 'grow' }, d.name), el('span', { class: 'chip' }, d.type === 'cv' ? 'CV' : 'Cover letter')),
    el('p', { class: 'hint tiny', style: 'margin:0' }, (d.text ? d.text.slice(0, 160) + (d.text.length > 160 ? '…' : '') : 'No text yet.') + (d.hasFile ? '  📎 A file for this is stored in your browser extension.' : '')),
    el('div', { class: 'row' },
      el('button', { class: 'btn sm', onclick: () => copy(d.text, 'Copied') }, 'Copy'),
      el('button', { class: 'btn sm', onclick: () => { editing = d; name.value = d.name; type.value = d.type; text.value = d.text; name.focus(); window.scrollTo(0, 0); } }, 'Edit'),
      el('button', { class: 'btn sm danger', onclick: async () => { if (!confirm('Delete this document?')) return; await push({ tombs: [{ id: d.id, updated: Date.now() }] }); draw(); } }, 'Delete'))))
    : [el('p', { class: 'hint' }, 'Nothing saved yet. Add your CV above.')]));
  root.append(el('div', { class: 'card gap', style: 'margin-bottom:16px' }, el('div', { class: 'row' }, name, type), text,
    el('div', {}, el('button', { class: 'btn primary', onclick: async () => {
      if (!text.value.trim()) return toast('Paste some text first.', true);
      const d = editing ? { ...editing } : { id: uid(), created: Date.now() };
      Object.assign(d, { name: name.value.trim() || 'Untitled', type: type.value, text: text.value.trim(), updated: Date.now() });
      await push({ docs: [d] }); editing = null; name.value = text.value = ''; draw(); toast('Saved');
    } }, 'Save document'))), list);
  draw();
};

/* ---------- billing ---------- */
async function buy(kind, btn) {
  await busy(btn, 'Opening…', async () => { const d = await api(kind === 'portal' ? '/portal' : '/checkout', kind === 'portal' ? {} : { kind }); location.href = d.url; });
}
async function pollAccount() {
  const before = JSON.stringify([ME.account.bonus, ME.account.unlimited]);
  for (let i = 0; i < 6; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const d = await api('/me'); ME.account = d.account; ME.history = d.history;
    if (JSON.stringify([d.account.bonus, d.account.unlimited]) !== before) { toast('Your plan is updated. Thank you!'); break; }
  }
  if (currentView() === 'billing') route(); else renderSide();
}
VIEWS.billing = root => {
  const a = ME.account, P = a.plans;
  root.append(...head('Plan and billing', 'Free applications refill every midnight (UK time). Top-ups are used after your free ones. Pro removes the limit.'));
  const tile = (name, price, per, points, btn, hot) => el('div', { class: 'card plan' + (hot ? ' hot' : '') }, h3(name), el('div', { class: 'big', style: 'font-size:40px' }, price, per ? el('small', {}, per) : null), el('ul', {}, points.map(p => el('li', {}, p))), btn);
  root.append(el('div', { class: 'gap' }, hero(),
    el('div', { class: 'tiles' },
      tile('Free', '£0', '', [`${P.freePerDay} job applications a day`, 'Match, CV lines, letters, tracker'], null),
      tile('Top-up', P.topupPrice, ' once', [`${P.topupApps} extra applications`, 'Used after your free ones', 'Buy again any time'], el('button', { class: 'btn', onclick: e => buy('topup', e.currentTarget) }, 'Buy top-up')),
      tile('Pro', P.proPrice, ' / month', ['Unlimited applications', 'Advanced CV and letter tuning', 'Cancel any time'], a.unlimited ? el('button', { class: 'btn', onclick: e => buy('portal', e.currentTarget) }, 'Manage subscription') : el('button', { class: 'btn primary', onclick: e => buy('pro', e.currentTarget) }, 'Go Pro'), true)),
    el('p', { class: 'hint tiny' }, 'One application is one job. Analysing it, improving your CV lines and writing letters for the same job all count once. A failed request is never charged. Payments are handled securely by Stripe.'),
    el('div', { class: 'card gap' }, h3('Recent applications'),
      ME.history?.length ? ME.history.map(h => el('div', { class: 'row' }, el('span', { class: 'grow' }, h.label), el('span', { class: 'hint tiny' }, fmt(h.t)))) : el('p', { class: 'hint', style: 'margin:0' }, 'Jobs you use credits on will show here.'))));
  if (new URLSearchParams(location.search).get('paid')) { history.replaceState(null, '', '/app#billing'); toast('Payment received. Updating your plan…'); pollAccount(); }
};

/* ---------- account ---------- */
VIEWS.account = root => {
  root.append(...head('Account', 'Your details, your CV, and the browsers connected to your account.'));
  const name = el('input', { value: ME.profile.name || '' });
  const tone = el('select', {}, ['professional', 'friendly', 'confident', 'concise', 'enthusiastic'].map(t => el('option', { value: t, selected: t === ME.profile.tone }, t[0].toUpperCase() + t.slice(1))));
  const cv = el('textarea', { rows: '12', placeholder: 'Paste your CV here.' }, ME.profile.masterCv || '');
  const devices = el('div', { class: 'gap', style: 'gap:8px' }, el('p', { class: 'hint', style: 'margin:0' }, 'Loading…'));
  const drawDevices = async () => {
    const list = await api('/devices');
    devices.replaceChildren(...(list.length ? list.map(d => el('div', { class: 'row' }, el('span', { class: 'grow' }, d.name, el('span', { class: 'hint tiny' }, '  last used ' + fmt(d.last))),
      el('button', { class: 'btn sm danger', onclick: async () => { await api('/devices/' + d.id, null, 'DELETE'); drawDevices(); } }, 'Disconnect'))) : [el('p', { class: 'hint', style: 'margin:0' }, 'No browsers connected yet.')]));
  };
  const cur = el('input', { type: 'password', placeholder: 'Current password', autocomplete: 'current-password' }), nxt = el('input', { type: 'password', placeholder: 'New password (8+ characters)', autocomplete: 'new-password' });
  root.append(el('div', { class: 'gap' },
    el('div', { class: 'card gap' }, h3('Your details'), el('p', { class: 'hint', style: 'margin:0' }, `Signed in as ${ME.email}`),
      el('label', {}, 'Your name (goes at the bottom of letters)', name), el('label', {}, 'Usual letter tone', tone),
      el('label', {}, 'Your CV (as text)', cv, el('span', { class: 'hint tiny' }, 'Tip: open your CV, press Ctrl+A then Ctrl+C to copy everything, then paste it here.')),
      el('div', {}, el('button', { class: 'btn primary', onclick: async e => busy(e.currentTarget, 'Saving…', async () => { await push({ profile: { name: name.value.trim(), tone: tone.value, masterCv: cv.value.trim(), updated: Date.now() } }); toast('Saved'); }) }, 'Save my details'))),
    el('div', { class: 'card gap' }, h3('Connected browsers'), el('p', { class: 'hint', style: 'margin:0' }, 'Connect the extension to share your credits, jobs and CV with it.'), devices,
      el('div', {}, el('button', { class: 'btn sm', onclick: showConnect }, 'Connect a browser'))),
    el('div', { class: 'card gap' }, h3('Change password'), cur, nxt,
      el('div', {}, el('button', { class: 'btn sm', onclick: e => busy(e.currentTarget, 'Saving…', async () => { await api('/auth/password', { current: cur.value, next: nxt.value }); cur.value = nxt.value = ''; toast('Password changed'); }) }, 'Change password'))),
    el('div', { class: 'card gap' }, h3('Your data'), el('p', { class: 'hint', style: 'margin:0' }, 'Download everything we store about you, or delete your account. Deleting also cancels any Pro subscription.'),
      el('div', { class: 'row' },
        el('button', { class: 'btn sm', onclick: async () => { const d = await api('/export'); const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })), download: 'applygx-my-data.json' }); a.click(); } }, 'Download my data'),
        el('button', { class: 'btn sm danger', onclick: async () => {
          const pw = prompt('Type your password to permanently delete your account and all your data.'); if (!pw) return;
          try { await api('/me', { password: pw }, 'DELETE'); location.href = '/'; } catch (e) { toast(e.message, true); }
        } }, 'Delete my account')))));
  drawDevices().catch(() => {});
};

/* ---------- start ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
(async function init() {
  ME = await api('/me');
  route();
  if (location.pathname === '/connect') { history.replaceState(null, '', '/app' + location.hash); showConnect(); }
  if (new URLSearchParams(location.search).get('paid')) { history.replaceState(null, '', '/app#billing'); location.hash = '#billing'; pollAccount(); }
})();
