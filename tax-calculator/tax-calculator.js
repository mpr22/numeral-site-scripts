/*
 * Numeral sales tax calculator (numeral.com/sales-tax-calculator).
 *
 * Markup lives in Webflow; this script only wires it up. It looks for:
 *   [data-taxcalc="root"]         section; data-endpoint = the tax-rate Worker URL (no trailing slash)
 *   [data-taxcalc="form"]         the form (a Webflow form block: its own submit handler is stopped)
 *   [data-taxcalc="amount|state|zip|error"]
 *   [data-taxcalc="rate|rate-label|price|tax|total"]   results card
 *   .arrow-button                 the Arrow Button component next to the ZIP field (submits)
 *   [data-taxcalc="state"] option the state dropdown; each option has data-rate (percent) and
 *                                 data-local ("none" or "varies"). Edit rates there, in Webflow.
 * Map (its own section, built like the Coverage page):
 *   [data-taxcalc="map"]          the .coverage-map_svg-holder the map draws into
 *   [data-taxcalc="tooltip"]      the .coverage-map_tooltip, with tooltip-title / tooltip-text inside
 *   [data-taxcalc="breadcrumb"], [data-taxcalc="hint"]   the two .coverage-map-legend pills
 *
 * State view: picking a state shows its base rate from the dropdown's data.
 * ZIP view: submitting a ZIP asks the Worker, which calls the Numeral Tax Engine.
 * The map loads topojson-client and us-atlas from jsDelivr once it is near the viewport.
 */
(() => {
  if (typeof window === 'undefined' || window.__numeralTaxCalc) return;
  window.__numeralTaxCalc = true;

  const TOPOJSON_URL = 'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm';
  const STATES_URL = 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-albers-10m.json';
  const COUNTIES_URL = 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/counties-albers-10m.json';
  const MAP_W = 975, MAP_H = 610; // us-atlas albers files are pre-projected to this box
  const DEFAULT_AMOUNT = 10000;   // cents, matches the $100.00 placeholder
  const COLORS = { land: '#ffffff', border: '#cbd5e1', selected: '#464A70', county: '#5b5f86' };

  const FIPS = {
    '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC',
    '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY',
    '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT',
    '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH',
    '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT',
    '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI', '56': 'WY',
  };

  // ---------------------------------------------------------------------------
  // Pure helpers (exported on window.NumeralTaxCalc for tests)
  // ---------------------------------------------------------------------------

  // "$1,234.5" → 123450 cents. Empty → default. Invalid → null.
  function parseAmount(text) {
    const s = String(text == null ? '' : text).replace(/[$,\s]/g, '');
    if (!s) return DEFAULT_AMOUNT;
    if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
    const cents = Math.round(parseFloat(s) * 100);
    return cents > 0 && cents <= 10000000000 ? cents : null;
  }

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const formatMoney = cents => money.format(cents / 100);

  // 0.06 → "6%", 0.0725 → "7.25%", 0.06875 → "6.875%"
  function formatRate(decimal) {
    const pct = Math.round(decimal * 100 * 1000) / 1000;
    return `${pct}%`;
  }

  // State dropdown options → { MI: { name, rate (decimal), local: 'none'|'varies' } }
  function readStateRates(options) {
    const out = {};
    options.forEach(opt => {
      const code = (opt.value || '').toUpperCase();
      const rate = parseFloat(opt.getAttribute('data-rate'));
      if (!code || isNaN(rate)) return;
      out[code] = {
        name: opt.textContent.trim(),
        rate: rate / 100,
        local: opt.getAttribute('data-local') === 'none' ? 'none' : 'varies',
      };
    });
    return out;
  }

  function stateSummary(info) {
    const local = info.local === 'none' ? 'No local sales tax' : 'Local rates vary';
    if (info.rate === 0) return info.local === 'none' ? 'No sales tax' : `No state sales tax · ${local}`;
    return `${formatRate(info.rate)} state rate · ${local}`;
  }

  function zipSummary(r) {
    return `${formatRate(r.totalRate)} combined rate · State ${formatRate(r.stateRate)} · Local ${formatRate(r.localRate)}`;
  }

  function errorMessage(status, code, stateName) {
    const c = String(code || '').toLowerCase();
    if (status === 429) return 'Too many lookups. Please try again in a minute.';
    if (c.includes('zip_state_mismatch')) return `That ZIP code isn't in ${stateName || 'the selected state'}.`;
    if (c.includes('malformed_address') || c === 'invalid_zip') return 'We couldn’t find that ZIP code.';
    return 'Something went wrong looking up that rate. Please try again.';
  }

  // Fit a bbox [x0, y0, x1, y1] into a container aspect ratio, with padding → viewBox [x, y, w, h]
  function fitBox(b, aspect, pad = 0.12) {
    let w = (b[2] - b[0]) * (1 + pad * 2), h = (b[3] - b[1]) * (1 + pad * 2);
    if (w / h > aspect) h = w / aspect; else w = h * aspect;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    return [cx - w / 2, cy - h / 2, w, h];
  }

  // GeoJSON geometry (already projected) → SVG path data + bbox
  function geomToPath(geom) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    let d = '';
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    polys.forEach(poly => poly.forEach(ring => {
      ring.forEach(([x, y], i) => {
        d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
        if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
      });
      d += 'Z';
    }));
    return { d, bbox: b };
  }

  window.NumeralTaxCalc = { parseAmount, formatMoney, formatRate, readStateRates, stateSummary, zipSummary, errorMessage, fitBox, geomToPath };

  // ---------------------------------------------------------------------------
  // Map
  // ---------------------------------------------------------------------------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STYLE = `
    .taxcalc-svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
    .taxcalc-svg path { vector-effect: non-scaling-stroke; transition: fill 0.2s ease; }
    .taxcalc-svg .tc-state { fill: ${COLORS.land}; stroke: ${COLORS.border}; stroke-width: 0.75; cursor: pointer; }
    .taxcalc-svg .tc-state:hover { fill: #f1f5f9; }
    .taxcalc-svg .tc-state.is-selected { fill: ${COLORS.selected}; }
    .taxcalc-svg .tc-county { fill: none; stroke: ${COLORS.county}; stroke-width: 0.5; pointer-events: none; }
    .ncg-zoom { position: absolute; left: 1rem; top: 1rem; display: flex; flex-direction: column; gap: 0.375rem; z-index: 4; }
    .ncg-zoom button {
      width: 2.25rem; height: 2.25rem; display: grid; place-items: center; padding: 0;
      background: #fff; color: #475569; border: 1px solid #e2e8f0; border-radius: 0.5rem;
      font: 400 1.125rem/1 system-ui, sans-serif; cursor: pointer; transition: background 0.15s, color 0.15s;
      box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1);
    }
    .ncg-zoom button:hover { background: #f8fafc; color: #1e293b; }
    .ncg-zoom button:disabled { opacity: 0.4; cursor: default; }
    [data-taxcalc="breadcrumb"] button { all: unset; cursor: pointer; color: #475569; }
    [data-taxcalc="breadcrumb"] button:hover { color: #0f172a; }
    [data-taxcalc="breadcrumb"] strong { color: #0f172a; font-weight: 500; }
    [data-taxcalc="breadcrumb"] .tc-sep { margin: 0 0.375rem; color: #94a3b8; }
    [data-taxcalc="root"].is-loading .taxcalc-results { opacity: 0.6; }`;

  function createMap(host, { onStateClick, onReset }) {
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'taxcalc-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Map of U.S. states');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    host.prepend(svg);
    const statesG = document.createElementNS(SVG_NS, 'g');
    const countiesG = document.createElementNS(SVG_NS, 'g');
    svg.append(statesG, countiesG);

    const zoomUi = document.createElement('div');
    zoomUi.className = 'ncg-zoom'; // same controls as the Coverage page globe
    zoomUi.innerHTML = '<button type="button" aria-label="Zoom in">+</button><button type="button" aria-label="Zoom out">−</button>';
    host.appendChild(zoomUi);
    const [zoomIn, zoomOut] = zoomUi.querySelectorAll('button');

    const tooltip = document.querySelector('[data-taxcalc="tooltip"]');
    if (tooltip) tooltip.style.display = 'none'; // ships visible with placeholder text
    const shapes = {};  // MI → { el, bbox, fips }
    let topojson = null, countiesTopo = null, view = [0, 0, MAP_W, MAP_H], anim = 0, tipAnchor = null;

    const aspect = () => (host.clientWidth || MAP_W) / (host.clientHeight || MAP_H);
    const fullView = () => fitBox([0, 0, MAP_W, MAP_H], aspect(), 0.03);

    function setView(v) {
      view = v;
      svg.setAttribute('viewBox', v.map(n => n.toFixed(2)).join(' '));
      const scale = MAP_W / v[2];
      zoomIn.disabled = scale >= 12;
      zoomOut.disabled = v[2] >= fullView()[2] - 0.5;
      placeTooltip();
    }

    function animateTo(target, ms = 650) {
      cancelAnimationFrame(anim);
      if (reduceMotion) return setView(target);
      const from = view.slice(), t0 = performance.now();
      const ease = t => 1 - Math.pow(1 - t, 3);
      const step = now => {
        const t = Math.min(1, (now - t0) / ms), k = ease(t);
        setView(from.map((f, i) => f + (target[i] - f) * k));
        if (t < 1) anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    }

    function zoomBy(factor) {
      const full = fullView();
      const w = Math.min(full[2], Math.max(MAP_W / 12, view[2] / factor));
      const h = w / aspect();
      const cx = view[0] + view[2] / 2, cy = view[1] + view[3] / 2;
      animateTo([cx - w / 2, cy - h / 2, w, h], 300);
    }
    zoomIn.addEventListener('click', () => zoomBy(1.5));
    zoomOut.addEventListener('click', () => zoomBy(1 / 1.5));

    function placeTooltip() {
      if (!tooltip || !tipAnchor) return;
      const px = (tipAnchor[0] - view[0]) / view[2] * host.clientWidth;
      const py = (tipAnchor[1] - view[1]) / view[3] * host.clientHeight;
      Object.assign(tooltip.style, {
        left: `${Math.max(8, Math.min(host.clientWidth - 8, px))}px`,
        top: `${Math.max(56, py - 12)}px`,
        transform: 'translate(-50%, -100%)',
      });
    }

    function showTooltip(title, text, bbox) {
      if (!tooltip) return;
      const t = tooltip.querySelector('[data-taxcalc="tooltip-title"]');
      const s = tooltip.querySelector('[data-taxcalc="tooltip-text"]');
      if (t) t.textContent = title;
      if (s) s.textContent = text;
      tipAnchor = [(bbox[0] + bbox[2]) / 2, bbox[1]];
      tooltip.style.display = 'flex';
      placeTooltip();
    }
    function hideTooltip() { tipAnchor = null; if (tooltip) tooltip.style.display = 'none'; }

    async function load() {
      const [tj, topo] = await Promise.all([
        import(TOPOJSON_URL),
        fetch(STATES_URL).then(r => r.json()),
      ]);
      topojson = tj;
      tj.feature(topo, topo.objects.states).features.forEach(f => {
        const code = FIPS[String(f.id).padStart(2, '0')];
        if (!code) return;
        const { d, bbox } = geomToPath(f.geometry);
        const el = document.createElementNS(SVG_NS, 'path');
        el.setAttribute('d', d);
        el.setAttribute('class', 'tc-state');
        el.setAttribute('data-state', code);
        el.addEventListener('click', () => onStateClick(code));
        statesG.appendChild(el);
        shapes[code] = { el, bbox, fips: String(f.id).padStart(2, '0') };
      });
      setView(fullView());
      new ResizeObserver(() => setView(view)).observe(host);
    }

    async function drawCounties(code) {
      countiesG.innerHTML = '';
      const shape = shapes[code];
      if (!shape || !topojson) return;
      if (!countiesTopo) countiesTopo = await fetch(COUNTIES_URL).then(r => r.json());
      const mesh = topojson.mesh(countiesTopo, countiesTopo.objects.counties,
        (a, b) => a !== b && String(a.id).slice(0, 2) === shape.fips && String(b.id).slice(0, 2) === shape.fips);
      const el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('class', 'tc-county');
      el.setAttribute('d', mesh.coordinates.map(line => line.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')).join(''));
      countiesG.appendChild(el);
    }

    return {
      load,
      bbox: code => shapes[code] && shapes[code].bbox,
      selectState(code) {
        Object.values(shapes).forEach(s => s.el.classList.remove('is-selected'));
        const s = shapes[code];
        if (!s) { countiesG.innerHTML = ''; hideTooltip(); animateTo(fullView()); return; }
        s.el.classList.add('is-selected');
        animateTo(fitBox(s.bbox, aspect(), 0.35));
        drawCounties(code).catch(() => {});
      },
      showTooltip,
      hideTooltip,
      reset() { onReset(); },
    };
  }

  // ---------------------------------------------------------------------------
  // Page controller
  // ---------------------------------------------------------------------------
  function init() {
    const root = document.querySelector('[data-taxcalc="root"]');
    if (!root) return;
    const $ = name => document.querySelector(`[data-taxcalc="${name}"]`);
    const form = $('form'), amountEl = $('amount'), stateEl = $('state'), zipEl = $('zip'), errorEl = $('error');
    const out = { rate: $('rate'), price: $('price'), tax: $('tax'), total: $('total') };
    const rateLabel = $('rate-label');
    const arrow = $('submit') || root.querySelector('.arrow-button');
    const mapHost = $('map'), crumb = $('breadcrumb'), hint = $('hint');
    const endpoint = (root.getAttribute('data-endpoint') || '').replace(/\/+$/, '');
    const rates = readStateRates(document.querySelectorAll('[data-taxcalc="state"] option[data-rate]'));
    if (!form || !stateEl || !zipEl) return;

    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    let lastZipResult = null, inflight = null, map = null;

    const setError = msg => {
      if (!errorEl) return;
      errorEl.textContent = msg || '';
      errorEl.style.display = msg ? 'block' : 'none'; // hidden by default in Webflow
    };
    const set = (el, text) => { if (el) el.textContent = text; };

    function showResults(amount, rate, tax, label) {
      set(rateLabel, label);
      set(out.rate, formatRate(rate));
      set(out.price, formatMoney(amount));
      set(out.tax, formatMoney(tax));
      set(out.total, formatMoney(amount + tax));
    }

    function renderCrumb(code, zip) {
      if (!crumb) return;
      const info = code && rates[code];
      if (!info) { crumb.textContent = 'United States'; return; }
      crumb.innerHTML = '';
      const us = document.createElement('button');
      us.type = 'button';
      us.textContent = 'United States';
      us.addEventListener('click', resetAll);
      const sep = () => Object.assign(document.createElement('span'), { className: 'tc-sep', textContent: '›' });
      crumb.append(us, sep());
      if (zip) {
        const st = document.createElement('button');
        st.type = 'button';
        st.textContent = info.name;
        st.addEventListener('click', () => { zipEl.value = ''; showState(code); });
        crumb.append(st, sep(), Object.assign(document.createElement('strong'), { textContent: zip }));
      } else {
        crumb.append(Object.assign(document.createElement('strong'), { textContent: info.name }));
      }
    }

    function showState(code) {
      lastZipResult = null;
      setError('');
      const info = rates[code];
      renderCrumb(code);
      if (hint) hint.textContent = info ? 'Enter a zip code to zoom in' : 'Select a state or enter a zip code';
      if (map) map.selectState(code);
      if (!info) return;
      const amount = parseAmount(amountEl && amountEl.value) || DEFAULT_AMOUNT;
      showResults(amount, info.rate, Math.round(amount * info.rate), info.local === 'none' ? 'Total tax rate' : 'State tax rate');
      const bbox = map && map.bbox(code);
      if (bbox) map.showTooltip(info.name, stateSummary(info), bbox);
    }

    function resetAll() {
      stateEl.value = '';
      zipEl.value = '';
      lastZipResult = null;
      setError('');
      renderCrumb(null);
      if (map) { map.selectState(null); map.hideTooltip(); }
      if (hint) hint.textContent = 'Select a state or enter a zip code';
      set(rateLabel, 'Total tax rate');
      Object.values(out).forEach(el => set(el, '–'));
    }

    async function lookup() {
      const code = stateEl.value;
      const zip = zipEl.value.trim();
      const amount = parseAmount(amountEl && amountEl.value);
      if (amount == null) return setError('Enter an amount, like 100 or 49.99.');
      if (!rates[code]) return setError('Select a state.');
      if (!zip) return showState(code);
      if (!/^\d{5}$/.test(zip)) return setError('Enter a 5-digit ZIP code.');
      if (!endpoint) return setError('Live ZIP lookups aren’t connected yet.');

      setError('');
      root.classList.add('is-loading');
      const ticket = inflight = {};
      try {
        const res = await fetch(`${endpoint}/tax-rate?state=${code}&zip=${zip}&amount=${amount}`);
        const data = await res.json().catch(() => ({}));
        if (ticket !== inflight) return; // a newer lookup started
        if (!res.ok) return setError(errorMessage(res.status, data.code || data.error, rates[code].name));
        lastZipResult = { code, zip, amount };
        showResults(data.amount, data.totalRate, data.taxAmount, 'Total tax rate');
        renderCrumb(code, zip);
        if (hint) hint.textContent = 'Rates shown are for general merchandise';
        const bbox = map && map.bbox(code);
        const place = data.city ? `${data.city}, ${code} ${zip}` : `${rates[code].name} ${zip}`;
        if (bbox) map.showTooltip(place, zipSummary(data), bbox);
      } catch (e) {
        if (ticket === inflight) setError(errorMessage(0));
      } finally {
        if (ticket === inflight) root.classList.remove('is-loading');
      }
    }

    // Stop Webflow's form-block handler (it listens on document) and run ours instead.
    form.addEventListener('submit', e => {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();
      lookup();
    }, true);

    // The arrow is a div styled like the site's Arrow Button, so wire up keyboard use too.
    if (arrow) {
      arrow.addEventListener('click', e => { e.preventDefault(); lookup(); });
      arrow.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lookup(); }
      });
    }
    // With no submit button in the form, Enter doesn't submit it on its own.
    [amountEl, zipEl].forEach(el => el && el.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); lookup(); }
    }));
    stateEl.addEventListener('change', () => { zipEl.value = ''; showState(stateEl.value); });
    zipEl.addEventListener('input', () => { zipEl.value = zipEl.value.replace(/\D/g, '').slice(0, 5); });
    let amountTimer = 0;
    if (amountEl) amountEl.addEventListener('input', () => {
      clearTimeout(amountTimer);
      amountTimer = setTimeout(() => {
        if (lastZipResult) lookup();               // re-quote: tax isn't always linear in amount
        else if (rates[stateEl.value]) showState(stateEl.value);
      }, 500);
    });

    if (mapHost) {
      const start = () => {
        map = createMap(mapHost, {
          onStateClick: code => { stateEl.value = code; zipEl.value = ''; showState(code); },
          onReset: resetAll,
        });
        map.load().then(() => { if (rates[stateEl.value]) showState(stateEl.value); })
          .catch(e => console.warn('[tax-calculator] map failed to load', e));
      };
      if (!('IntersectionObserver' in window)) start();
      else {
        const io = new IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting) return;
          io.disconnect();
          start();
        }, { rootMargin: '600px 0px' });
        io.observe(mapHost);
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
