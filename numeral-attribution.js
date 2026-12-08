/*!
 * Numeral attribution beacon v1.2.0
 * Captures each acquisition visit, keeps unsent visits in localStorage, and
 * sends them with every lead-form submission. Spec: "Website specs" tab of the
 * Opportunity Attribution artifact. Docs: docs/numeral-attribution.md
 *
 * Release: bump VERSION below to match the new tag (it is sent as beacon_version).
 *
 * Mass delivery is OFF until the backend exists. Until then nothing is posted
 * and visits stay in localStorage. Set `mass.enabled` to true once Mass is live.
 */
(function (window, document) {
  'use strict';

  if (window.NumeralAttribution && window.NumeralAttribution.__loaded) return;

  var VERSION = '1.2.0';

  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  var CLICK_IDS = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid', 'li_fat_id', 'twclid', 'ttclid', 'rdt_cid', 'oppref'];
  // URL parameters that mark a new acquisition visit on their own.
  // campaign_id / ad_id: an explicit parameter wins, else HubSpot ad tracking's hsa_cam / hsa_ad
  // (already on Google, Bing and some LinkedIn ad URLs), else Google's utm_id for the campaign.
  var CAMPAIGN_ID_PARAMS = ['campaign_id', 'hsa_cam', 'utm_id'];
  var AD_ID_PARAMS = ['ad_id', 'hsa_ad'];
  var TRIGGER_KEYS = UTM_KEYS.concat(CAMPAIGN_ID_PARAMS, AD_ID_PARAMS, ['experiment_id'], CLICK_IDS);
  // Keys compared when deciding whether an internal hop is still the same visit.
  var PARAM_KEYS = TRIGGER_KEYS;

  var DEFAULTS = {
    source: 'numeral-website',
    eventType: 'demo_form_submitted',
    // Referrers from these hosts (and the page's own host, e.g. the webflow.io staging domain) are internal.
    // dashboard.numeralhq.com is where users land after Chili Piper; clicks back from it aren't new visits.
    // Other subdomains such as try.numeral.com (PartnerStack) count as referrers.
    internalHosts: ['numeral.com', 'www.numeral.com', 'numeralhq.com', 'www.numeralhq.com', 'dashboard.numeralhq.com'],
    visitsKey: 'website_visits',
    maxVisits: 50,
    dedupeWindowMs: 30 * 60 * 1000,
    // Watch submit events on every form that has a filled email input.
    autoCaptureForms: true,
    // Hidden input added to the form so other form handlers (e.g. Chili Piper) send the ID on.
    // OFF until Mass is live and Chili Piper maps it to Salesforce. To turn on: 'form_submission_id'.
    hiddenSubmissionIdField: null,
    // Field names never copied into the payload.
    excludeFieldPattern: /(password|passwd|captcha|turnstile|recaptcha|token|^cf-|credit|card|cvv|ssn)/i,
    mass: {
      enabled: false,
      endpoint: 'https://sales.numeralhq.com/api/webhooks/attribution'
    },
    debug: false
  };

  // ---------- small helpers ----------

  function merge(base, extra) {
    var out = {};
    var k;
    for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
    if (!extra) return out;
    for (k in extra) {
      if (!Object.prototype.hasOwnProperty.call(extra, k)) continue;
      var v = extra[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof RegExp) && base[k] && typeof base[k] === 'object') {
        out[k] = merge(base[k], v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  var config = merge(DEFAULTS, window.NumeralAttributionConfig);
  try {
    if (/[?&]numeral_attr_debug=1/.test(window.location.search)) config.debug = true;
  } catch (e) {}

  function log() {
    if (!config.debug || !window.console) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[numeral-attribution]');
    window.console.log.apply(window.console, args);
  }

  function uuid() {
    var c = window.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b);
    else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = [];
    for (var j = 0; j < 16; j++) h.push((b[j] + 0x100).toString(16).slice(1));
    return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') + '-' + h.slice(8, 10).join('') + '-' + h.slice(10).join('');
  }

  function nowIso() { return new Date().toISOString(); }

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
  }

  function isInternalHost(host) {
    if (!host) return false;
    if (host === window.location.hostname.toLowerCase()) return true;
    return config.internalHosts.indexOf(host) !== -1;
  }

  // ---------- storage ----------

  var storageOk = (function () {
    try {
      var k = '__numeral_attr_test__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return true;
    } catch (e) { return false; }
  })();

  function readList(key) {
    if (!storageOk) return [];
    try {
      var v = JSON.parse(window.localStorage.getItem(key) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }

  function writeList(key, list) {
    if (!storageOk) return false;
    try { window.localStorage.setItem(key, JSON.stringify(list)); return true; }
    catch (e) { log('storage write failed', e); return false; }
  }

  // ---------- visits ----------

  // Snapshot of how this page was reached, taken once at load.
  var landing = { href: window.location.href, search: window.location.search, referrer: document.referrer || '' };
  var currentVisit = null; // visit recorded on this page load, if any

  function buildVisit(href, search, referrer) {
    var p = new URLSearchParams(search || '');
    var v = { visit_id: uuid() };
    UTM_KEYS.forEach(function (k) { v[k] = p.get(k); });
    v.campaign_id = firstParam(p, CAMPAIGN_ID_PARAMS);
    v.ad_id = firstParam(p, AD_ID_PARAMS);
    CLICK_IDS.forEach(function (k) { v[k] = p.get(k); });
    v.referrer = referrer || null;
    v.landing_page_url = href;
    v.experiment_id = p.get('experiment_id');
    v.visited_at = nowIso();
    return v;
  }

  function firstParam(p, names) {
    for (var i = 0; i < names.length; i++) { var v = p.get(names[i]); if (v) return v; }
    return null;
  }

  function hasTriggerParam(search) {
    var p = new URLSearchParams(search || '');
    for (var i = 0; i < TRIGGER_KEYS.length; i++) if (p.get(TRIGGER_KEYS[i])) return true;
    var found = false;
    p.forEach(function (v, k) { if (v && k.indexOf('utm_') === 0) found = true; });
    return found;
  }

  function sameParams(a, b) {
    for (var i = 0; i < PARAM_KEYS.length; i++) {
      var k = PARAM_KEYS[i];
      if ((a[k] || null) !== (b[k] || null)) return false;
    }
    return true;
  }

  // Returns the reason a visit is skipped, or null when it should be recorded.
  function skipReason(visit, search, referrer, last) {
    var external = !referrer || !isInternalHost(hostOf(referrer));
    var params = hasTriggerParam(search);
    if (!params && !external) return 'internal navigation';
    if (last) {
      var age = Date.now() - Date.parse(last.visited_at);
      if (age >= 0 && age < config.dedupeWindowMs) {
        if (last.landing_page_url === visit.landing_page_url && (last.referrer || null) === (visit.referrer || null)) return 'reload of previous visit';
        // Internal hop that carries the same parameters (e.g. CTA redirect to /get-started?utm_...).
        if (!external && params && sameParams(last, visit)) return 'internal hop with same parameters';
      }
    }
    return null;
  }

  function capture() {
    var visit = buildVisit(landing.href, landing.search, landing.referrer);
    var visits = readList(config.visitsKey);
    var reason = skipReason(visit, landing.search, landing.referrer, visits[visits.length - 1]);
    if (reason) { log('visit skipped:', reason); return null; }
    visits.push(visit);
    if (visits.length > config.maxVisits) visits = visits.slice(visits.length - config.maxVisits);
    writeList(config.visitsKey, visits);
    currentVisit = visit;
    log('visit recorded', visit);
    return visit;
  }

  function setExperiment(experimentId) {
    if (!experimentId) return;
    var visits = readList(config.visitsKey);
    var target = currentVisit ? currentVisit.visit_id : (visits.length ? visits[visits.length - 1].visit_id : null);
    if (currentVisit) currentVisit.experiment_id = String(experimentId);
    for (var i = 0; i < visits.length; i++) {
      if (visits[i].visit_id === target) visits[i].experiment_id = String(experimentId);
    }
    writeList(config.visitsKey, visits);
  }

  function removeVisits(ids) {
    if (!ids.length) return;
    var set = {};
    ids.forEach(function (id) { set[id] = true; });
    var visits = readList(config.visitsKey).filter(function (v) { return !set[v.visit_id]; });
    writeList(config.visitsKey, visits);
  }

  // ---------- Webflow Optimize (tabled: uncomment when Optimize tests go live) ----------
  // Stores every experiment recorded on the current visit as one joined value in experiment_id:
  //   "experienceId:variationId|experienceId:variationId"
  // IDs, not names (names get edited). Mass decides which experiment counts.
  // Optimize doesn't replay variations recorded before a listener exists, and this file loads
  // async, so the head snippet buffers them in window.__numeralOptimizeQueue (see README).
  // Before enabling, check the field names against what wf.onVariationRecorded actually returns.
  //
  // function addExperiment(result) {
  //   var experienceId = result && result.experienceId;
  //   var variationId = result && result.variationId;
  //   if (!experienceId || !variationId) return;
  //   var pair = experienceId + ':' + variationId;
  //   var visits = readList(config.visitsKey);
  //   var target = currentVisit || visits[visits.length - 1];
  //   if (!target) return;
  //   var pairs = target.experiment_id ? String(target.experiment_id).split('|') : [];
  //   if (pairs.indexOf(pair) !== -1) return;
  //   pairs.push(pair);
  //   setExperiment(pairs.join('|'));
  // }

  // ---------- delivery ----------

  // POST to Mass. On any 2xx, drop the visits that were sent; otherwise keep them for the next submission.
  function sendToMass(payload) {
    if (!config.mass.enabled || typeof window.fetch !== 'function') return Promise.resolve(false);
    var body = JSON.stringify(payload);
    return window.fetch(config.mass.endpoint, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      // keepalive lets the request finish if the page navigates (Chili Piper, redirects); browsers cap it at 64KB.
      keepalive: body.length < 60000
    }).then(function (res) {
      var ok = res.status >= 200 && res.status < 300;
      if (ok) removeVisits((payload.visits || []).map(function (v) { return v.visit_id; }));
      log(ok ? 'Mass accepted' : 'Mass rejected; visits kept', payload.form_submission_id, res.status);
      return ok;
    }, function (err) { log('Mass unreachable; visits kept', err); return false; });
  }

  // ---------- forms ----------

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function formEmail(form) {
    var el = form.querySelector('input[type="email"]') || form.querySelector('input[name="email" i], input[name="Email"]');
    return el && el.value ? el.value.trim() : '';
  }

  function formFields(form) {
    var out = {};
    var els = form.elements || [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var name = el.name;
      if (!name || el.disabled) continue;
      var type = (el.type || '').toLowerCase();
      if (type === 'password' || type === 'file' || type === 'submit' || type === 'button' || type === 'reset') continue;
      if (config.excludeFieldPattern.test(name)) continue;
      if (name === config.hiddenSubmissionIdField) continue;
      if ((type === 'checkbox' || type === 'radio') && !el.checked) continue;
      var val = el.value == null ? '' : String(el.value);
      if (Object.prototype.hasOwnProperty.call(out, name)) out[name] = [].concat(out[name], val);
      else out[name] = val;
    }
    return out;
  }

  function formName(form) {
    return form.getAttribute('data-attribution-form-name') || form.getAttribute('data-name') || form.getAttribute('name') || form.id || null;
  }

  function formType(form) {
    var explicit = form.getAttribute('data-attribution-form-type');
    if (explicit) return explicit;
    var visible = form.querySelectorAll('input:not([type="hidden"]):not([type="submit"]), select, textarea');
    return visible.length <= 1 ? 'lead_form' : 'demo_request';
  }

  function ensureHiddenId(form, id) {
    var name = config.hiddenSubmissionIdField;
    if (!name) return;
    var input = form.querySelector('input[name="' + name + '"]');
    if (!input) {
      input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      form.appendChild(input);
    }
    input.value = id;
  }

  // Build one submission and (when enabled) send it to Mass. Returns the payload.
  function submit(opts) {
    opts = opts || {};
    var form = opts.form || null;
    // Already captured this submit (auto hook + manual call, or a double click): return that one.
    var prev = form && form.__numeralAttrPayload;
    if (prev && prev.email === (opts.email || formEmail(form)) && Date.now() - form.__numeralAttrAt < 60000) return prev;
    var id = opts.form_submission_id || (form && form.__numeralAttrId) || ('req_' + uuid().replace(/-/g, ''));
    if (form) { form.__numeralAttrId = id; ensureHiddenId(form, id); }

    var visits = readList(config.visitsKey);
    if (!storageOk) visits = [currentVisit || buildVisit(landing.href, landing.search, landing.referrer)];

    var fields = opts.fields || (form ? formFields(form) : {});
    // Spec fields first, then every form field at the top level, then visits last.
    var payload = {
      source: config.source,
      eventType: opts.eventType || config.eventType,
      form_submission_id: id,
      form_name: opts.form_name || (form ? formName(form) : null),
      form_type: opts.form_type || (form ? formType(form) : null),
      form_url: window.location.href,
      submitted_at: nowIso(),
      // Always present under this exact key, whatever the form calls its email input.
      email: opts.email || (form ? formEmail(form) : '') || fields.email || null
    };
    for (var name in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, name)) continue;
      // A form field can never overwrite a spec field (e.g. an input named "source").
      if (Object.prototype.hasOwnProperty.call(payload, name) || name === 'beacon_version' || name === 'visits') {
        if (name !== 'email') log('form field skipped, name is reserved:', name);
        continue;
      }
      payload[name] = fields[name];
    }
    payload.beacon_version = VERSION;
    payload.visits = visits;

    if (form) { form.__numeralAttrPayload = payload; form.__numeralAttrAt = Date.now(); }
    sendToMass(payload);
    log('submission captured', payload);
    return payload;
  }

  function formAccepted(form) {
    // Site handlers reject an email with setCustomValidity (the CTA's business-email check does);
    // checkValidity() also covers empty required fields.
    try { return typeof form.checkValidity !== 'function' || form.checkValidity(); } catch (e) { return true; }
  }

  function onSubmit(e) {
    try {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      if (form.getAttribute('data-attribution') === 'off') return;
      var email = formEmail(form);
      if (!EMAIL_RE.test(email)) return; // not a lead form
      var prev = form.__numeralAttrPayload;
      if (prev && prev.email !== email) form.__numeralAttrId = null; // a different person: new submission
      if (!form.__numeralAttrId) form.__numeralAttrId = 'req_' + uuid().replace(/-/g, '');
      // Hidden ID goes in now, before Chili Piper / Webflow read the form in this same submit.
      ensureHiddenId(form, form.__numeralAttrId);
      // Send after the site's own submit handlers have run, so rejected emails are never sent.
      setTimeout(function () {
        try { if (formAccepted(form)) submit({ form: form, email: email }); else log('form rejected; not sent'); }
        catch (err) { log('submit failed', err); }
      }, 0);
    } catch (err) { log('submit hook failed', err); }
  }

  // ---------- boot ----------

  try { capture(); } catch (e) { log('capture failed', e); }
  // Webflow Optimize (tabled): after capture(), so buffered variations land on this visit.
  // var optimizeQueue = window.__numeralOptimizeQueue || [];
  // for (var q = 0; q < optimizeQueue.length; q++) addExperiment(optimizeQueue[q]);
  // window.__numeralOptimizeQueue = { push: addExperiment }; // later variations come straight here
  if (config.autoCaptureForms) document.addEventListener('submit', onSubmit, true);

  window.NumeralAttribution = {
    __loaded: true,
    version: VERSION,
    config: config,
    capture: capture,
    submit: submit,
    setExperiment: setExperiment,
    getVisits: function () { return readList(config.visitsKey); },
    // Turn Mass delivery on at runtime (e.g. from the console when testing the backend).
    enableMass: function (endpoint) {
      config.mass.enabled = true;
      if (endpoint) config.mass.endpoint = endpoint;
    },
    reset: function () {
      if (!storageOk) return;
      try {
        window.localStorage.removeItem(config.visitsKey);
      } catch (e) {}
    }
  };
})(window, document);
