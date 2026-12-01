# ApplyGX

A website with a dashboard, plus a browser extension for Opera GX, Chrome and Firefox.

```
web/         the website, dashboard and server (deploy this)
extension/   the browser extension (build it, then publish it to the stores)
```

**How the pieces fit:** the website holds accounts, takes payments (top-ups and Pro) and has the bigger tools (tracker board, interview prep, follow-up emails). The extension is the quick tool on the job page. Both use one account, so credits, saved jobs and your CV match everywhere. A browser extension works before connecting too, on the free 10-a-day tier.

## 1. Try it on your computer

Needs Node 20 or newer. No installs, no packages.

```
cd web
MOCK_AI=1 node server.js          # Windows PowerShell:  $env:MOCK_AI=1; node server.js
```
Open http://localhost:8787, create an account, and look around. `MOCK_AI=1` uses fake AI replies so you need no keys. For real replies set `ANTHROPIC_API_KEY`.

Load the extension: open `opera://extensions` (or `chrome://extensions`), switch on Developer mode, click **Load unpacked**, choose `extension/dist/chrome-opera`. For Firefox use `about:debugging#/runtime/this-firefox`, **Load Temporary Add-on**, then pick `extension/dist/firefox/manifest.json`. In the extension's Account tab, press "Get my code on the website" and type the code in.

Run the tests any time: `cd web && npm test`.

## 2. Put it online

**Recommended host: Render** (render.com). It's the simplest: connect a GitHub repo, set variables, done, with automatic HTTPS. The server needs a small **persistent disk** to keep accounts, which Render sells on its paid instance (a few pounds a month; check current pricing). Railway and Fly.io work the same way, and a cheap VPS works too (`docker build -t applygx web && docker run -p 8787:8787 -v applygx-data:/data --env-file web/.env applygx`).

Why a website and not an App Store / Google Play app: Apple and Google require their own in-app billing for subscriptions and digital credits and take 15–30%, and every update waits for a review. A website takes Stripe payments directly, updates instantly, and works on every device. The dashboard is also installable like an app (Chrome/Edge/Opera: install icon in the address bar; phones: Add to Home Screen). If you ever want store listings, this same site can be wrapped later.

**Steps**
1. Put the `web` folder in a GitHub repository (the contents of `web` at the repo's top level).
2. Render: **New → Blueprint**, choose the repo. It reads `render.yaml`. Fill in the variables listed in `web/.env.example`.
3. Add your domain in Render (Settings → Custom Domains). Set `PUBLIC_URL` to exactly `https://your-domain`.
4. Stripe (about 10 minutes):
   - Create product **"ApplyGX top-up"** at £5, one-off → copy its Price ID to `STRIPE_PRICE_TOPUP`.
   - Create product **"ApplyGX Pro"** at £25 per month, recurring → copy its Price ID to `STRIPE_PRICE_PRO`.
   - Developers → Webhooks → add endpoint `https://your-domain/v1/stripe-webhook` with events `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy the signing secret to `STRIPE_WEBHOOK_SECRET`.
   - Settings → Billing → **Customer portal** → switch on (powers "Manage subscription").
   - Test first with Stripe's test keys and card `4242 4242 4242 4242`, then swap in live keys.
5. AI: add `ANTHROPIC_API_KEY`. Remove `MOCK_AI`.
6. Optional but recommended: password-reset emails. Make a free Resend account (resend.com), verify your domain, set `RESEND_API_KEY` and `MAIL_FROM`.
7. Build the extension for your real address, then redeploy so the download links work:
   ```
   cd extension
   node build.js --site https://your-domain --gecko-id applygx@your-domain
   ```
   This writes the packages to `extension/dist` and copies the zips into `web/public/downloads`. Commit and redeploy.

## 3. Publish the extension

Until the stores approve it, people can install from your site's **/install** page (manual steps are written out there).

| Store | Package to upload | Cost |
|---|---|---|
| Opera add-ons (addons.opera.com) | `applygx-chrome-opera.zip` | Free |
| Chrome Web Store | `applygx-chrome-opera.zip` | One-off developer fee (about $5) |
| Firefox Add-ons (addons.mozilla.org) | `applygx-firefox.zip` | Free |

Reviews take from hours to a couple of weeks. You'll be asked to justify permissions (the extension reads job pages and talks to your site) and to link your privacy policy (`https://your-domain/privacy`). Firefox may also ask you to declare what data is collected: CV text and job text are sent to your server. When each listing is live, put its address in `LINK_OPERA`, `LINK_CHROME`, `LINK_FIREFOX` and the home page buttons switch to the store.

## 4. Change the rules in one place
Free applications per day, top-up size and the prices shown on the site are environment variables (`FREE_PER_DAY`, `TOPUP_APPS`, `TOPUP_PRICE_LABEL`, `PRO_PRICE_LABEL`). The real prices are the ones you set in Stripe. The AI prompts are in `web/lib/ai.js`.

## Before you launch
- Fill in `web/public/privacy.html` and `terms.html` (they're marked drafts with placeholders) and get them reviewed, especially the refund and 14-day cancellation wording for digital services.
- Set `SUPPORT_EMAIL`.
- Back up `/data` (the server keeps a copy per day for 14 days on the same disk, but keep one elsewhere too).
- Known gaps, worth doing as you grow: email verification at sign-up; moving `data/db.json` to Postgres once you have many users or more than one server; sign-in with Google; PDF/Word CV reading (today you paste the CV text; the extension stores the original file for attaching).

## What I could and couldn't check
Automatically tested: the whole server (accounts, passwords, sign-in, connect codes, sync, daily credits, top-ups, Pro, Stripe signature checks, security rules, page serving) and the extension's connection to it. I couldn't open Opera GX, Chrome or Firefox here, so the visual layout of the pages and the extension popup, and how each job site's page is read, haven't been seen on screen. Expect to adjust small things on first run. Real Stripe payments need your keys, so test mode first.
