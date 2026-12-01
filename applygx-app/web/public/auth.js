'use strict';
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const rawNext = params.get('next') || '/app';
const next = /^\/(?!\/)[\w\-./?=&#%]*$/.test(rawNext) ? rawNext : '/app'; // same-site paths only
let mode = location.pathname === '/signup' ? 'signup' : 'login';

function say(text, ok) { const m = $('#msg'); m.textContent = text; m.className = 'msg' + (ok ? ' ok' : '') + (text ? '' : ' hidden'); }
function setMode(m) {
  mode = m; say('');
  document.querySelectorAll('#mode button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('#go').textContent = m === 'signup' ? 'Create my account' : 'Log in';
  $('#password').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('#forgot').classList.toggle('hidden', m === 'signup');
  document.title = (m === 'signup' ? 'Create account' : 'Log in') + ' – ApplyGX';
}
async function post(path, body) {
  const r = await fetch('/v1' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
  return d;
}

$('#mode').onclick = e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); };
$('#form').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#go'); btn.disabled = true; say('');
  try {
    await post(mode === 'signup' ? '/auth/signup' : '/auth/login', { email: $('#email').value, password: $('#password').value });
    location.href = next;
  } catch (err) { say(err.message); btn.disabled = false; }
};
$('#forgot').onclick = async e => {
  e.preventDefault();
  if (!$('#email').value) return say('Type your email above first, then press "Forgot your password?".');
  try { await post('/auth/forgot', { email: $('#email').value }); say('If that email has an account, a reset link is on its way.', true); }
  catch (err) { say(err.message); }
};

const resetToken = params.get('reset');
if (resetToken) {
  $('#form').classList.add('hidden'); $('#mode').classList.add('hidden'); $('#legal').classList.add('hidden');
  $('#resetForm').classList.remove('hidden');
  $('#resetForm').onsubmit = async e => {
    e.preventDefault();
    try {
      await post('/auth/reset', { token: resetToken, password: $('#newpw').value });
      history.replaceState(null, '', '/login');
      $('#resetForm').classList.add('hidden'); $('#form').classList.remove('hidden'); $('#mode').classList.remove('hidden');
      setMode('login'); say('Password changed. You can log in now.', true);
    } catch (err) { say(err.message); }
  };
}
setMode(mode);
