import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// BEACON_FILE=<path> runs the same suite against another copy, e.g. the minified one CI builds.
const FILE = process.env.BEACON_FILE ? new URL('../' + process.env.BEACON_FILE, import.meta.url) : new URL('../numeral-attribution.js', import.meta.url);
const SRC = readFileSync(FILE, 'utf8').replace(/__VERSION__/g, 'test');

const CLICK_IDS = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid', 'li_fat_id', 'twclid', 'ttclid', 'rdt_cid', 'oppref'];
const VISIT_KEYS = ['visit_id', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'campaign_id', 'ad_id', ...CLICK_IDS, 'referrer', 'landing_page_url', 'experiment_id', 'visited_at'];
const HIDDEN_ON = { hiddenSubmissionIdField: 'form_submission_id' };

// Load one page. `storage` carries localStorage between "page loads".
// By default Mass is switched on and every POST body lands in w.__sent. The default reply is 500,
// so visits stay stored unless a test passes its own fetch. Pass `config: {}` for the real defaults.
function load(url, { referrer, storage = {}, config, fetchImpl, status = 500, html, noStorage, preHandler } = {}) {
  const dom = new JSDOM(`<!doctype html><body>${html || ''}</body>`, { url, referrer: referrer || undefined, runScripts: 'outside-only' });
  const w = dom.window;
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
  if (noStorage) Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); } });
  w.NumeralAttributionConfig = config === undefined ? { mass: { enabled: true } } : config;
  w.__sent = [];
  w.__calls = [];
  w.fetch = fetchImpl || ((u, o) => { w.__calls.push([u, o]); w.__sent.push(JSON.parse(o.body)); return Promise.resolve({ status }); });
  if (preHandler) w.document.addEventListener('submit', preHandler, true);
  w.eval(SRC);
  return w;
}
const dump = (w) => { const o = {}; for (let i = 0; i < w.localStorage.length; i++) { const k = w.localStorage.key(i); o[k] = w.localStorage.getItem(k); } return o; };
const visits = (w) => w.NumeralAttribution.getVisits();
const tick = () => new Promise((r) => setTimeout(r, 10));

const FORM = `<form id="demo" data-name="request-demo-form">
  <input name="firstname" value="Ada"><input name="lastname" value="Lovelace">
  <input type="email" name="email" value="ada@brand.com"><input name="website" value="brand.com">
  <input type="hidden" name="cf-turnstile-response" value="secret">
  <input type="submit" value="Go"></form>`;

function submitForm(w, id = 'demo') {
  const form = w.document.getElementById(id);
  form.addEventListener('submit', (e) => e.preventDefault());
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  return form;
}

// ---------- visits ----------

test('records a paid visit with every spec field in spec order', async () => {
  const w = load('https://www.numeral.com/sales-tax?utm_source=linkedin&utm_medium=paid_social&utm_campaign=enterprise&campaign_id=00123&ad_id=00987&li_fat_id=abc', { referrer: 'https://www.linkedin.com/' });
  const [v] = visits(w);
  assert.deepEqual(Object.keys(v), VISIT_KEYS);
  assert.equal(v.utm_source, 'linkedin');
  assert.equal(v.campaign_id, '00123', 'leading zeros kept');
  assert.equal(v.li_fat_id, 'abc');
  assert.equal(v.gclid, null);
  assert.equal(v.referrer, 'https://www.linkedin.com/');
  assert.match(v.visit_id, /^[0-9a-f-]{36}$/);
});

test('reads campaign and ad IDs from HubSpot ad tracking parameters already on the ad URLs', async () => {
  // Real shape of a Google Ads landing URL from HubSpot (values shortened)
  const g = load('https://www.numeral.com/demo?utm_source=google&utm_medium=cpc&utm_id=22333451973&hsa_cam=22333451973&hsa_grp=176291987253&hsa_ad=744332933668&gclid=abc', { referrer: 'https://www.google.com/' });
  assert.equal(visits(g)[0].campaign_id, '22333451973');
  assert.equal(visits(g)[0].ad_id, '744332933668');
  // Google URL without hsa_*: utm_id still gives the campaign
  const u = load('https://www.numeral.com/?utm_source=google&utm_id=555&gclid=x', { referrer: 'https://www.google.com/' });
  assert.equal(visits(u)[0].campaign_id, '555');
  assert.equal(visits(u)[0].ad_id, null);
  // explicit parameters win
  const e = load('https://www.numeral.com/?campaign_id=1&hsa_cam=2&ad_id=3&hsa_ad=4', { referrer: 'https://x.com/' });
  assert.equal(visits(e)[0].campaign_id, '1');
  assert.equal(visits(e)[0].ad_id, '3');
});

test('records organic (external referrer, no params) and direct (no referrer)', async () => {
  const a = load('https://www.numeral.com/blog/x', { referrer: 'https://www.google.com/' });
  assert.equal(visits(a).length, 1);
  const b = load('https://www.numeral.com/');
  assert.equal(visits(b).length, 1);
  assert.equal(visits(b)[0].referrer, null);
});

test('internal navigation without params records nothing; other subdomains count as referrers', async () => {
  for (const ref of ['https://www.numeral.com/pricing', 'https://numeral.com/', 'https://www.numeralhq.com/']) {
    const w = load('https://www.numeral.com/demo', { referrer: ref });
    assert.equal(visits(w).length, 0, ref);
  }
  // PartnerStack link host
  const p = load('https://www.numeral.com/', { referrer: 'https://try.numeral.com/abc' });
  assert.equal(visits(p).length, 1);
  // webflow.io staging: its own pages are internal
  const st = load('https://numeral-hq.webflow.io/demo', { referrer: 'https://numeral-hq.webflow.io/' });
  assert.equal(visits(st).length, 0);
});

test('clicks back from the dashboard (where Chili Piper sends users) are not new visits', async () => {
  const w = load('https://www.numeral.com/pricing', { referrer: 'https://dashboard.numeralhq.com/' });
  assert.equal(visits(w).length, 0);
});

test('any utm_* parameter starts a visit, per spec', async () => {
  const w = load('https://www.numeral.com/?utm_partner=acme', { referrer: 'https://www.numeral.com/' });
  assert.equal(visits(w).length, 1);
});

test('reload within 30 minutes is skipped; after 30 minutes it is a new visit', async () => {
  const a = load('https://www.numeral.com/?utm_source=x', { referrer: 'https://x.com/' });
  const b = load('https://www.numeral.com/?utm_source=x', { referrer: 'https://x.com/', storage: dump(a) });
  assert.equal(visits(b).length, 1);
  const old = visits(b); old[0].visited_at = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  const c = load('https://www.numeral.com/?utm_source=x', { referrer: 'https://x.com/', storage: { website_visits: JSON.stringify(old) } });
  assert.equal(visits(c).length, 2);
});

test('email CTA redirect to /get-started carrying the same UTMs is the same visit', async () => {
  const a = load('https://www.numeral.com/?utm_source=google&gclid=g1', { referrer: 'https://www.google.com/' });
  const b = load('https://www.numeral.com/get-started?utm_source=google&gclid=g1', { referrer: 'https://www.numeral.com/', storage: dump(a) });
  assert.equal(visits(b).length, 1);
});

test('internal link with new UTMs is recorded', async () => {
  const a = load('https://www.numeral.com/', { referrer: 'https://www.google.com/' });
  const b = load('https://www.numeral.com/webinar?utm_source=banner', { referrer: 'https://www.numeral.com/', storage: dump(a) });
  assert.equal(visits(b).length, 2);
});

test('keeps at most 50 visits, dropping the oldest', async () => {
  let s = {};
  for (let i = 0; i < 55; i++) s = dump(load(`https://www.numeral.com/?utm_source=s${i}`, { referrer: 'https://x.com/', storage: s }));
  const list = JSON.parse(s.website_visits);
  assert.equal(list.length, 50);
  assert.equal(list[0].utm_source, 's5');
  assert.equal(list[49].utm_source, 's54');
});

test('only one key is written to localStorage', async () => {
  const a = load('https://www.numeral.com/demo?utm_source=x', { referrer: 'https://x.com/', html: FORM });
  submitForm(a);
  await tick();
  assert.deepEqual(Object.keys(dump(a)), ['website_visits']);
});

test('setExperiment tags the current visit', async () => {
  const w = load('https://www.numeral.com/lp?utm_source=x', { referrer: 'https://x.com/' });
  w.NumeralAttribution.setExperiment('exp_li_testimonial_vs_demo_b');
  assert.equal(visits(w)[0].experiment_id, 'exp_li_testimonial_vs_demo_b');
});

// ---------- submissions ----------

test('defaults: Mass off sends nothing and keeps visits; hidden field off adds nothing to the form', async () => {
  const w = load('https://www.numeral.com/demo?utm_source=x', { referrer: 'https://x.com/', html: FORM, config: {} });
  const form = submitForm(w);
  await tick();
  assert.equal(w.__calls.length, 0, 'no network call');
  assert.equal(visits(w).length, 1, 'visits kept');
  assert.equal(form.querySelector('input[name="form_submission_id"]'), null, 'form untouched');
});

test('submit sends the spec payload: JSON, application/json, keepalive, to the Mass endpoint', async () => {
  const a = load('https://www.numeral.com/blog/economic-nexus', { referrer: 'https://www.google.com/' });
  const b = load('https://www.numeral.com/demo?utm_source=linkedin&li_fat_id=z', { referrer: 'https://www.linkedin.com/', storage: dump(a), html: FORM });
  submitForm(b);
  await tick();
  const [url, opts] = b.__calls[0];
  assert.equal(url, 'https://sales.numeralhq.com/api/webhooks/attribution');
  assert.equal(opts.method, 'POST');
  assert.equal(opts.headers['Content-Type'], 'application/json');
  assert.equal(opts.keepalive, true);
  const p = b.__sent[0];
  assert.deepEqual(Object.keys(p).slice(0, 7), ['source', 'eventType', 'form_submission_id', 'form_name', 'form_type', 'form_url', 'submitted_at']);
  assert.equal(Object.keys(p).at(-1), 'visits');
  assert.equal(p.source, 'numeral-website');
  assert.equal(p.eventType, 'demo_form_submitted');
  assert.equal(p.form_name, 'request-demo-form');
  assert.equal(p.form_type, 'demo_request');
  assert.equal(p.email, 'ada@brand.com');
  assert.equal(p.firstname, 'Ada', 'form fields sit at the top level');
  assert.equal(p.website, 'brand.com');
  assert.ok(!('fields' in p), 'no nested fields object');
  assert.ok(!('cf-turnstile-response' in p), 'captcha token excluded');
  assert.deepEqual(Object.keys(p).slice(7), ['email', 'firstname', 'lastname', 'website', 'beacon_version', 'visits']);
  assert.equal(p.visits.length, 2);
  assert.equal(p.visits[0].referrer, 'https://www.google.com/', 'oldest first');
  assert.match(p.form_submission_id, /^req_[0-9a-f]{32}$/);
});

test('Mass 2xx clears the sent visits', async () => {
  const w = load('https://www.numeral.com/demo', { referrer: 'https://www.google.com/', html: FORM, status: 202 });
  submitForm(w);
  await tick();
  assert.equal(w.__sent[0].visits.length, 1);
  assert.equal(visits(w).length, 0);
});

test('Mass error keeps visits and the next submission sends them', async () => {
  const a = load('https://www.numeral.com/demo', { referrer: 'https://www.google.com/', html: FORM, status: 500 });
  submitForm(a);
  await tick();
  assert.equal(visits(a).length, 1);
  const b = load('https://www.numeral.com/get-started', { referrer: 'https://www.numeral.com/', storage: dump(a), html: FORM, status: 202 });
  submitForm(b);
  await tick();
  assert.equal(b.__sent[0].visits.length, 1);
  assert.equal(visits(b).length, 0);
});

test('Mass unreachable (network error) keeps visits', async () => {
  const w = load('https://www.numeral.com/demo', { referrer: 'https://www.google.com/', html: FORM, fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) });
  submitForm(w);
  await tick();
  assert.equal(visits(w).length, 1);
});

test('nothing new since the last accepted submission: sends visits: []', async () => {
  const a = load('https://www.numeral.com/', { referrer: 'https://www.google.com/', html: FORM, status: 202 });
  submitForm(a);
  await tick();
  const b = load('https://www.numeral.com/get-started', { referrer: 'https://www.numeral.com/', storage: dump(a), html: FORM, status: 202 });
  submitForm(b);
  await tick();
  assert.deepEqual(b.__sent[0].visits, []);
});

test('double submit of the same form is captured once', async () => {
  const w = load('https://www.numeral.com/demo', { referrer: 'https://www.google.com/', html: FORM });
  submitForm(w); submitForm(w);
  await tick();
  assert.equal(w.__sent.length, 1);
});

test('ignores forms without a valid email and forms opted out', async () => {
  const w = load('https://www.numeral.com/', {
    html: `<form id="search"><input name="q" value="tax"></form>
      <form id="off" data-attribution="off"><input type="email" name="email" value="a@b.com"></form>`
  });
  submitForm(w, 'search'); submitForm(w, 'off');
  await tick();
  assert.equal(w.__sent.length, 0);
});

test('single email field form is typed lead_form', async () => {
  const w = load('https://www.numeral.com/', { html: `<form id="cta" class="simple-cta-form" data-name="Email Form"><input type="email" name="email" value="a@brand.com"><input type="submit"></form>` });
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent[0].form_type, 'lead_form');
});

test('opted-out form can still be captured manually with submit()', async () => {
  const w = load('https://www.numeral.com/', { html: `<form id="cta" data-attribution="off"><input type="email" name="email" value="a@brand.com"></form>` });
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent.length, 0, 'auto hook ignores it');
  const p = w.NumeralAttribution.submit({ form: w.document.getElementById('cta') });
  assert.equal(w.__sent.length, 1);
  assert.equal(p.form_type, 'lead_form');
});

test('manual submit() from a site handler plus the auto hook produce one submission', async () => {
  const w = load('https://www.numeral.com/', { html: `<form id="cta"><input type="email" name="email" value="a@brand.com"></form>` });
  let id;
  w.document.addEventListener('submit', (e) => { e.preventDefault(); id = w.NumeralAttribution.submit({ form: e.target }).form_submission_id; }, true);
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent.length, 1);
  assert.equal(w.__sent[0].form_submission_id, id);
});

test('still captures when an earlier site handler calls preventDefault + stopPropagation (simple-cta-form)', async () => {
  const w = load('https://www.numeral.com/', {
    html: `<form id="cta" class="simple-cta-form"><input type="email" name="email" value="a@brand.com"></form>`,
    preHandler: (e) => { e.preventDefault(); e.stopPropagation(); }
  });
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent.length, 1);
});

test('email rejected by the site (setCustomValidity) is not sent; the corrected one is, with the same ID', async () => {
  const w = load('https://www.numeral.com/?utm_source=x', {
    referrer: 'https://x.com/',
    html: `<form id="cta" class="simple-cta-form" novalidate><input type="email" name="email" value="me@gmail.com"></form>`,
    // mimics the footer CTA handler: business-email check via setCustomValidity
    preHandler: (e) => {
      e.preventDefault(); e.stopPropagation();
      const input = e.target.querySelector('input[type="email"]');
      input.setCustomValidity(/gmail\.com$/.test(input.value) ? 'Please enter a valid business email.' : '');
    }
  });
  const form = w.document.getElementById('cta');
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent.length, 0, 'rejected email not sent');
  const firstId = form.__numeralAttrId;
  form.querySelector('input').value = 'me@brand.com';
  submitForm(w, 'cta');
  await tick();
  assert.equal(w.__sent.length, 1);
  assert.equal(w.__sent[0].email, 'me@brand.com');
  assert.equal(w.__sent[0].form_submission_id, firstId);
  assert.equal(w.__sent[0].visits.length, 1, 'visits still there for the accepted submission');
});

test('hidden field, when switched on, is in the form before later submit handlers (Chili Piper) read it', async () => {
  const w = load('https://www.numeral.com/demo', { html: FORM, config: { ...HIDDEN_ON, mass: { enabled: true } } });
  let seen = null;
  w.document.getElementById('demo').addEventListener('submit', (e) => { seen = new w.FormData(e.target).get('form_submission_id'); });
  submitForm(w);
  await tick();
  assert.match(seen, /^req_/);
  assert.equal(w.__sent[0].form_submission_id, seen);
  assert.equal(Object.keys(w.__sent[0]).filter((k) => k === 'form_submission_id').length, 1);
});

test('localStorage unavailable: sends a visit built from the current page', async () => {
  const w = load('https://www.numeral.com/demo?utm_source=x', { referrer: 'https://x.com/', html: FORM, noStorage: true });
  submitForm(w);
  await tick();
  assert.equal(w.__sent.length, 1);
  assert.equal(w.__sent[0].visits[0].utm_source, 'x');
});

test('loading the script twice does not double-record or double-bind', async () => {
  const w = load('https://www.numeral.com/?utm_source=x', { referrer: 'https://x.com/', html: FORM });
  w.eval(SRC);
  assert.equal(visits(w).length, 1);
  submitForm(w);
  await tick();
  assert.equal(w.__sent.length, 1);
});

test('a form field can never overwrite a spec field', async () => {
  const w = load('https://www.numeral.com/', {
    html: `<form id="f"><input type="email" name="email" value="a@brand.com"><input name="source" value="evil"><input name="visits" value="x"><input name="company" value="Brand"></form>`
  });
  submitForm(w, 'f');
  await tick();
  const p = w.__sent[0];
  assert.equal(p.source, 'numeral-website');
  assert.ok(Array.isArray(p.visits));
  assert.equal(p.company, 'Brand');
});

test('email is always under the key email, even when the input has another name', async () => {
  const w = load('https://www.numeral.com/', { html: `<form id="f"><input type="email" name="Work-Email" value="a@brand.com"><input name="company" value="Brand"></form>` });
  submitForm(w, 'f');
  await tick();
  assert.equal(w.__sent[0].email, 'a@brand.com');
  assert.equal(w.__sent[0]['Work-Email'], 'a@brand.com');
});
