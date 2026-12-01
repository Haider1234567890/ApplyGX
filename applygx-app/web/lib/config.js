'use strict';
const path = require('path');
const E = process.env;
const publicUrl = (E.PUBLIC_URL || 'http://localhost:' + (E.PORT || 8787)).replace(/\/$/, '');

module.exports = {
  port: +E.PORT || 8787,
  publicUrl,
  https: publicUrl.startsWith('https'),
  production: E.NODE_ENV === 'production',
  siteName: E.SITE_NAME || 'ApplyGX',
  supportEmail: E.SUPPORT_EMAIL || 'support@example.com',
  dataDir: E.DATA_DIR || path.join(__dirname, '..', 'data'),
  trustProxy: E.TRUST_PROXY === '1',
  ai: { key: E.ANTHROPIC_API_KEY, model: E.AI_MODEL || 'claude-sonnet-5-5', mock: E.MOCK_AI === '1' },
  stripe: { key: E.STRIPE_SECRET_KEY, webhook: E.STRIPE_WEBHOOK_SECRET, topup: E.STRIPE_PRICE_TOPUP, pro: E.STRIPE_PRICE_PRO },
  mail: { key: E.RESEND_API_KEY, from: E.MAIL_FROM },          // optional: password-reset emails
  // The plan rules. Real prices live in Stripe; these control limits and the wording on the site.
  plans: {
    freePerDay: +E.FREE_PER_DAY || 10,
    topupApps: +E.TOPUP_APPS || 25,
    topupPrice: E.TOPUP_PRICE_LABEL || '£5',
    proPrice: E.PRO_PRICE_LABEL || '£25'
  },
  links: { chrome: E.LINK_CHROME || '', firefox: E.LINK_FIREFOX || '', opera: E.LINK_OPERA || '' },
  maxCallsPerJob: 25,           // stops one job being used as a free chatbot
  newInstallsPerIpPerDay: 5     // slows down "reinstall for more free credits"
};
