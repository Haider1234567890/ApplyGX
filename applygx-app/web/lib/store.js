'use strict';
// A small JSON-file database. Fine for a launch (one server, a persistent disk).
// Replace this module with Postgres/SQLite when you outgrow it; the rest of the app only uses `db`.
const fs = require('fs');
const path = require('path');
const CFG = require('./config');

fs.mkdirSync(CFG.dataDir, { recursive: true });
const FILE = path.join(CFG.dataDir, 'db.json');

let db = { users: {}, anon: {}, emails: {}, tokens: {}, sessions: {}, resets: {}, codes: {}, ips: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}

let dirty = false;
const persist = () => { dirty = true; };
function flush() {
  if (!dirty) return;
  dirty = false;
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(FILE + '.tmp', FILE);
}
setInterval(flush, 2000).unref();

// one backup copy per day, keeping the last 14
setInterval(() => {
  try {
    flush();
    const stamp = new Date().toISOString().slice(0, 10);
    const bak = path.join(CFG.dataDir, `backup-${stamp}.json`);
    if (!fs.existsSync(bak) && fs.existsSync(FILE)) fs.copyFileSync(FILE, bak);
    fs.readdirSync(CFG.dataDir).filter(f => f.startsWith('backup-')).sort().slice(0, -14).forEach(f => fs.unlinkSync(path.join(CFG.dataDir, f)));
  } catch {}
}, 6 * 3600e3).unref();

['SIGINT', 'SIGTERM'].forEach(s => process.on(s, () => { flush(); process.exit(0); }));
module.exports = { db, persist, flush };
