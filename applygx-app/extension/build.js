#!/usr/bin/env node
'use strict';
// Builds ready-to-install packages:
//   node build.js --site https://your-domain.com [--gecko-id applygx@your-domain.com]
// Output: dist/chrome-opera/ and dist/firefox/ (folders you can "Load unpacked"), plus .zip files,
// which are also copied to ../web/public/downloads so your website can offer them.
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const arg = n => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : null; };
const SITE = (arg('site') || 'http://localhost:8787').replace(/\/$/, '');
const GECKO = arg('gecko-id') || 'applygx@example.com';
const SRC = __dirname, OUT = path.join(SRC, 'dist'), DL = path.join(SRC, '..', 'web', 'public', 'downloads');
const FILES = ['background.js', 'content.js', 'config.js', 'popup.html', 'popup.css', 'popup.js', 'icons'];

const base = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
base.host_permissions = [new URL(SITE).origin + '/*'];

const targets = {
  'chrome-opera': m => m,
  firefox: m => ({
    ...m,
    background: { scripts: ['config.js', 'background.js'] },
    browser_specific_settings: { gecko: { id: GECKO, strict_min_version: '121.0' } }
  })
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(DL, { recursive: true });
for (const [name, tweak] of Object.entries(targets)) {
  const dir = path.join(OUT, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of FILES) fs.cpSync(path.join(SRC, f), path.join(dir, f), { recursive: true });
  const cfg = path.join(dir, 'config.js');
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/const SITE_URL = '.*?';/, `const SITE_URL = '${SITE}';`));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(tweak(structuredClone(base)), null, 2));
  const zip = path.join(OUT, `applygx-${name}.zip`);
  try {
    execSync(`zip -qr "${zip}" .`, { cwd: dir });
    fs.copyFileSync(zip, path.join(DL, `applygx-${name}.zip`));
    console.log(`built ${name}  ->  ${zip}`);
  } catch { console.log(`built ${name} folder (could not make a zip: install "zip", or zip the folder yourself)`); }
}
console.log(`\nSite address in the extension: ${SITE}`);
