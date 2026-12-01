// Shared by the popup and the background script.
// Your website address. `node build.js --site https://your-domain` sets this for you.
const SITE_URL = 'http://localhost:8787';

// Works in Chrome, Opera GX, Edge (chrome.*) and Firefox (browser.*)
const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;

// Shown until the server answers (the server decides the real numbers)
const PLANS = { freePerDay: 10, topupApps: 25, topupPrice: '£5', proPrice: '£25' };

const DEFAULTS = {
  profile: { name: '', masterCv: '', tone: 'professional', updated: 0 },
  docs: [],      // saved CVs and cover letters (files stay in this browser)
  apps: [],      // tracker
  tombs: [],     // ids deleted here, so the website can delete them too
  cache: {},     // AI results per job URL (written by background.js)
  account: null, // plan and credits as last reported by the server
  auth: null     // set when connected to an ApplyGX account
};

function extractJSON(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The AI reply was not in the expected format. Try again.');
  return JSON.parse(t.slice(a, b + 1));
}
