(() => {
  if (window.__applygx) return;
  window.__applygx = true;
  const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;

  /* ---------- helpers ---------- */
  const clean = s => (s || '').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const text = n => clean(n?.innerText || n?.textContent);
  const first = (sels, min = 0) => {
    for (const s of sels) {
      try { const t = text(document.querySelector(s)); if (t.length > min) return t; } catch {}
    }
    return '';
  };
  const meta = p => document.querySelector(`meta[property="${p}"]`)?.content || '';

  // Parses HTML in an inert document (no scripts or images load)
  const htmlToText = html => {
    const parse = h => new DOMParser().parseFromString(
      String(h || '').replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• '),
      'text/html').body.textContent;
    let t = parse(html);
    if (/<\/?[a-z][\s\S]*>/i.test(t)) t = parse(t); // double-encoded HTML
    return clean(t);
  };

  /* ---------- job extraction ---------- */
  const SITES = [
    { re: /linkedin\.com/,
      title: ['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
      company: ['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
      desc: ['.jobs-description__content', '.jobs-box__html-content', '.show-more-less-html__markup', '.description__text', '#job-details'] },
    { re: /indeed\./,
      title: ['[data-testid="jobsearch-JobInfoHeader-title"]', 'h1.jobsearch-JobInfoHeader-title', 'h1'],
      company: ['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]', '.jobsearch-CompanyInfoContainer a'],
      desc: ['#jobDescriptionText'] },
    { re: /glassdoor\./,
      title: ['[data-test="job-title"]', 'h1'],
      company: ['[data-test="employer-name"]'],
      desc: ['[class*="JobDetails_jobDescription"]', '[data-test="jobDescriptionContent"]'] },
    { re: /reed\.co\.uk/,
      title: ['h1'],
      company: ['[itemprop="hiringOrganization"] [itemprop="name"]', '.gtmJobListingPostedBy'],
      desc: ['[itemprop="description"]', '.description'] },
    { re: /totaljobs\.|cv-library\./,
      title: ['h1'],
      company: ['[data-at="header-company-name"]', '.job-company-name'],
      desc: ['[data-at="job-ad-content"]', '.job-description', '#job-description'] },
    { re: /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com/,
      title: ['.posting-headline h2', 'h1'],
      company: ['.company-name', '.posting-headline .sort-by-time'],
      desc: ['.posting-page .content', '#content', '[data-qa="job-description"]'] }
  ];
  const GENERIC = [
    '[class*="job-description" i]', '[id*="job-description" i]', '[class*="jobdescription" i]', '[id*="jobdescription" i]',
    '[itemprop="description"]', '[class*="job-details" i]', 'article', 'main'
  ];
  const generic = () => {
    for (const s of GENERIC) {
      try { for (const n of document.querySelectorAll(s)) { const t = text(n); if (t.length > 400 && t.length < 20000) return t; } } catch {}
    }
    return text(document.body).slice(0, 8000);
  };

  const jsonLd = () => {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent);
        const stack = Array.isArray(data) ? [...data] : [data];
        while (stack.length) {
          const n = stack.shift();
          if (!n || typeof n !== 'object') continue;
          if (n['@graph']) stack.push(...[].concat(n['@graph']));
          if ([].concat(n['@type'] || []).includes('JobPosting')) return n;
        }
      } catch {}
    }
    return null;
  };

  const getJob = () => {
    const sel = String(getSelection() || '').trim();
    const site = SITES.find(s => s.re.test(location.href));
    const ld = jsonLd();
    let title = '', company = '', place = '', desc = '';

    if (site) { title = first(site.title); company = first(site.company); desc = first(site.desc, 250); }
    if (ld) {
      if (!title) title = String(ld.title || '');
      const org = ld.hiringOrganization;
      if (!company) company = typeof org === 'string' ? org : String(org?.name || '');
      const a = [].concat(ld.jobLocation || [])[0]?.address;
      place = [a?.addressLocality, a?.addressRegion].filter(v => typeof v === 'string').join(', ');
      if (!desc) desc = htmlToText(ld.description);
    }
    if (!desc) desc = generic();
    if (sel.length > 200) desc = sel; // highlighted text always wins

    if (!title) title = first(['h1']) || document.title;
    if (!company) company = meta('og:site_name') || location.hostname.replace(/^www\./, '');
    return {
      title: title.slice(0, 140), company: company.slice(0, 100), location: place,
      description: desc.slice(0, 12000), url: location.href.split('#')[0]
    };
  };

  const JOB_URL = /(linkedin\.com\/jobs|indeed\.|glassdoor\.|reed\.co\.uk\/jobs|totaljobs\.|cv-library\.|monster\.|ziprecruiter\.|workable\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|myworkdayjobs\.com)/i;
  const JOB_PATH = /\/(jobs?|careers?|vacanc(y|ies)|positions?|opportunit(y|ies))\/[^/]+/i;
  const looksLikeJob = () => JOB_URL.test(location.href) || JOB_PATH.test(location.pathname) || !!jsonLd();

  /* ---------- filling forms ---------- */
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const labelOf = el => {
    const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText : '';
    return [byFor, el.closest('label')?.innerText, el.getAttribute('aria-label'), el.placeholder, el.name, el.id,
      el.getAttribute('data-qa')].filter(Boolean).join(' ').toLowerCase();
  };
  const setValue = (el, v) => {
    if (el.isContentEditable) {
      el.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, v); return;
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); // works with React-style controlled inputs
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const findCoverField = () => {
    let best = null, top = 0;
    for (const el of document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')) {
      if (!visible(el)) continue;
      const lab = labelOf(el) + ' ' + (el.parentElement?.innerText || '').slice(0, 160).toLowerCase();
      let s = 0;
      if (/cover\s*letter|covering\s*letter|letter of motivation/.test(lab)) s += 10;
      else if (/motivation|why .*(role|company|us|you)|message to|additional (info|information)|introduction/.test(lab)) s += 4;
      if (el.tagName === 'TEXTAREA') s += 1;
      if (s > top) { top = s; best = el; }
    }
    return top >= 5 ? best : null;
  };
  const findFileInput = kind => {
    let best = null, top = -1;
    for (const el of document.querySelectorAll('input[type="file"]')) {
      const ctx = (labelOf(el) + ' ' + (el.closest('div, fieldset, section')?.innerText || '').slice(0, 200)).toLowerCase();
      let s = 0;
      if (kind === 'cover') { if (/cover/.test(ctx)) s += 5; else s -= 1; }
      else { if (/\b(cv|resume|résumé)\b/.test(ctx)) s += 5; if (/cover/.test(ctx)) s -= 3; }
      if (s > top) { top = s; best = el; }
    }
    return top >= 0 ? best : null;
  };
  const toFile = ({ name, type, dataUrl }) => {
    const bin = atob(dataUrl.split(',')[1]);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new File([u8], name, { type });
  };

  ext.runtime.onMessage.addListener((m, _sender, send) => {
    if (m.type === 'getJob') {
      send({ job: getJob(), isJob: looksLikeJob() });
    } else if (m.type === 'fillCover') {
      const el = findCoverField();
      if (el) { setValue(el, m.text); el.scrollIntoView({ block: 'center' }); }
      send({ ok: !!el });
    } else if (m.type === 'attach') {
      const input = findFileInput(m.kind);
      if (input) {
        const dt = new DataTransfer();
        dt.items.add(toFile(m.file));
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.scrollIntoView({ block: 'center' });
      }
      send({ ok: !!input });
    }
  });

  /* ---------- toolbar badge: tell the background when this looks like a job page ---------- */
  let lastKey = '';
  const timer = setInterval(() => tick(), 3000);
  function tick() {
    try {
      const isJob = looksLikeJob();
      const key = location.href + isJob;
      if (key === lastKey) return;
      lastKey = key;
      ext.runtime.sendMessage({ type: 'badge', job: isJob }).catch(() => {});
    } catch { clearInterval(timer); } // extension was reloaded
  }
  tick();
})();
