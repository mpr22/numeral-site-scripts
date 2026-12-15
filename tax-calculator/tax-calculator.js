/*
 * Numeral sales tax calculator (numeral.com/sales-tax-calculator).
 *
 * Markup lives in Webflow; this script only wires it up. It looks for:
 *   [data-taxcalc="root"]         section; data-endpoint = the tax-rate Worker URL (no trailing slash)
 *   [data-taxcalc="form"]         the form (a Webflow form block: its own submit handler is stopped)
 *   [data-taxcalc="amount|state|zip"]   the three fields
 *   [data-taxcalc="rate|rate-label|price|tax|total"]   results card
 *   [data-taxcalc="submit"]       the arrow next to the ZIP field (falls back to .arrow-button)
 *   [data-taxcalc="state"] option the state dropdown; option values are state codes ("CA"). Base rates
 *                                 are built in (STATE_RATES below): Webflow strips custom attributes
 *                                 from <option>s on publish. data-rate / data-local still override.
 * Errors show under the field they belong to, the same way as the /demo form: a .form-field-error
 * slot is added to the field's wrapper (.coverage-form_field). The look comes from the site-wide
 * head code.
 *
 * Map: a globe in the Coverage globe's colours, zoomed in on the U.S.
 *   [data-taxcalc="map"]          the .coverage-map_svg-holder the globe draws into
 *   [data-taxcalc="tooltip"]      the .coverage-map_tooltip, with tooltip-title / tooltip-text inside
 *   [data-taxcalc="breadcrumb"], [data-taxcalc="hint"]   the two .coverage-map-legend pills
 *
 * State view: picking a state shows its base rate from the dropdown's data.
 * ZIP view: submitting a ZIP asks the Worker, which calls the Numeral Tax Engine.
 * The map loads d3-geo, topojson-client, us-atlas and world-atlas from jsDelivr once it is near
 * the viewport.
 */
(() => {
  if (typeof window === 'undefined' || window.__numeralTaxCalc) return;
  window.__numeralTaxCalc = true;

  const D3_GEO_URL = 'https://cdn.jsdelivr.net/npm/d3-geo@3.1.1/+esm';
  const TOPOJSON_URL = 'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm';
  const STATES_URL = 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json';
  const COUNTIES_URL = 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/counties-10m.json';
  const WORLD_LO_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json';
  const WORLD_HI_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';
  // ZIP areas (Census 2010 ZCTAs, simplified; one TopoJSON per state) ship in this repo next to
  // the script, so they load from the same pinned commit: .../tax-calculator/zips/CA.json
  const SCRIPT_SRC = (document.currentScript && document.currentScript.src) || '';
  const ZIPS_BASE = /\/tax-calculator\/tax-calculator(\.min)?\.js(\?.*)?$/.test(SCRIPT_SRC)
    ? SCRIPT_SRC.replace(/tax-calculator(\.min)?\.js(\?.*)?$/, 'zips/')
    : 'https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@main/tax-calculator/zips/';
  const DEFAULT_AMOUNT = 10000;   // cents, matches the $100.00 placeholder

  // Same palette as the Coverage globe (coverage/coverage-globe.js)
  const COLORS = {
    ocean: '#dfe6f0',
    land: '#ffffff',
    hover: '#f1f5f9',
    border: '#cbd5e1',
    graticule: 'rgba(145, 146, 162, 0.18)',
    rim: '#cbd5e1',
    shade: 'rgba(71, 85, 105, 0.10)',
    stateHover: '#e6e9f2',
    selected: '#464a70',
    selectedHover: '#525780',
    county: '#5b5f86',
    // once a ZIP is picked it becomes the dark shape and its state goes soft around it
    stateSoft: '#dcdfeb',
    countySoft: '#b4b9d0',
    zipLine: 'rgba(255, 255, 255, 0.16)',
    zipLineSoft: 'rgba(70, 74, 112, 0.16)',
    zipHover: '#5d6292',
    zipHoverSoft: '#c6cadf',
  };
  const USA_ID = '840'; // world-atlas id; the states layer draws the U.S. instead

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

  // What the amount field shows while typing: "1234.5" → "$1,234.5", "" stays empty
  function formatAmountInput(text) {
    let s = String(text == null ? '' : text).replace(/[^\d.]/g, '');
    if (!s) return '';
    const dot = s.indexOf('.');
    let whole = dot < 0 ? s : s.slice(0, dot);
    const frac = dot < 0 ? null : s.slice(dot + 1).replace(/\./g, '').slice(0, 2);
    whole = whole.replace(/^0+(?=\d)/, '').slice(0, 9);
    whole = (whole || (frac != null ? '0' : '')).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return '$' + whole + (frac != null ? '.' + frac : '');
  }
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const formatMoney = cents => money.format(cents / 100);

  // 0.06 → "6%", 0.0725 → "7.25%", 0.06875 → "6.875%"
  function formatRate(decimal) {
    const pct = Math.round(decimal * 100 * 1000) / 1000;
    return `${pct}%`;
  }

  // State dropdown options → { MI: { name, rate (decimal), local: 'none'|'varies' } }
  // State base rates (percent) and whether local rates apply (1) or not (0).
  // Tax Foundation, July 1, 2026; CA, UT and VA include their mandatory statewide
  // local add-ons. MN, NJ, MO and NM use the exact statutory rate (the table rounds).
  // Webflow drops custom attributes on <option>s when it publishes, so the
  // data-rate / data-local attributes are only an optional override.
  const STATE_RATES = {
    AL: [4, 1], AK: [0, 1], AZ: [5.6, 1], AR: [6.5, 1], CA: [7.25, 1], CO: [2.9, 1], CT: [6.35, 0],
    DE: [0, 0], DC: [6, 0], FL: [6, 1], GA: [4, 1], HI: [4, 1], ID: [6, 1], IL: [6.25, 1], IN: [7, 0],
    IA: [6, 1], KS: [6.5, 1], KY: [6, 0], LA: [5, 1], ME: [5.5, 0], MD: [6, 0], MA: [6.25, 0], MI: [6, 0],
    MN: [6.875, 1], MS: [7, 1], MO: [4.225, 1], MT: [0, 0], NE: [5.5, 1], NV: [6.85, 1], NH: [0, 0],
    NJ: [6.625, 1], NM: [4.875, 1], NY: [4, 1], NC: [4.75, 1], ND: [5, 1], OH: [5.75, 1], OK: [4.5, 1],
    OR: [0, 0], PA: [6, 1], RI: [7, 0], SC: [6, 1], SD: [4.2, 1], TN: [7, 1], TX: [6.25, 1], UT: [6.1, 1],
    VT: [6, 1], VA: [5.3, 1], WA: [6.5, 1], WV: [6, 1], WI: [5, 1], WY: [4, 1]
  };

  function readStateRates(options) {
    const out = {};
    options.forEach(opt => {
      const code = (opt.value || '').trim().toUpperCase();
      const known = STATE_RATES[code];
      const attr = parseFloat(opt.getAttribute('data-rate'));
      const rate = !isNaN(attr) ? attr : known ? known[0] : NaN;
      if (!code || isNaN(rate)) return;
      const localAttr = opt.getAttribute('data-local');
      out[code] = {
        name: opt.textContent.trim(),
        rate: rate / 100,
        local: localAttr ? (localAttr === 'none' ? 'none' : 'varies') : known && !known[1] ? 'none' : 'varies',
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

  // Which field an error belongs under
  function errorField(message) {
    if (/amount/i.test(message)) return 'amount';
    if (/select a state/i.test(message)) return 'state';
    return 'zip';
  }

  // Scale that fits projected bounds (measured at scale 1) into fw×W by fh×H
  function fitScale(bounds, W, H, fw, fh) {
    const bw = bounds[1][0] - bounds[0][0], bh = bounds[1][1] - bounds[0][1];
    if (!(bw > 0 && bh > 0)) return null;
    return Math.min((W * fw) / bw, (H * fh) / bh);
  }

  // Drag by (dx, dy) pixels at globe scale k → new [lon, lat] view centre (degrees)
  function dragCenter(center, dx, dy, k) {
    const deg = 180 / Math.PI / k;
    let lon = center[0] - dx * deg;
    lon = ((lon + 540) % 360) - 180;
    const lat = Math.max(-89, Math.min(89, center[1] + dy * deg));
    return [lon, lat];
  }

  window.NumeralTaxCalc = { parseAmount, formatAmountInput, formatMoney, formatRate, readStateRates, stateSummary, zipSummary, errorMessage, errorField, fitScale, dragCenter };

  // ---------------------------------------------------------------------------
  // Globe
  // ---------------------------------------------------------------------------
  const STYLE = `
    .taxcalc-globe { position: absolute; inset: 0; overflow: hidden; }
    .taxcalc-globe canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: pan-y; }
    .taxcalc-globe canvas.is-pannable { cursor: grab; }
    .taxcalc-globe canvas.is-over-state { cursor: pointer; }
    .taxcalc-globe canvas.is-dragging { cursor: grabbing; }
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
    [data-taxcalc="root"].is-loading .tax-calculator_results { opacity: 0.6; }
    /* the shared .coverage-map_tooltip carries the Coverage page's status icon; not here */
    .coverage-map_tooltip[data-taxcalc="tooltip"] { background-image: none; padding-left: 12px; }
    /* pinned tooltip and the hover label share one colour (slate 800) */
    .coverage-map_tooltip[data-taxcalc="tooltip"] { background-color: #1e293b; color: #f8fafc; }
    .taxcalc-hover {
      position: absolute; z-index: 5; pointer-events: none; display: none; white-space: nowrap;
      padding: 0.3125rem 0.5rem; border-radius: 0.375rem; background: #1e293b; color: #f8fafc;
      font: 500 0.75rem/1.2 system-ui, sans-serif; box-shadow: 0 2px 8px rgba(15, 23, 42, 0.18);
      transform: translate(-50%, calc(-100% - 12px));
    }
    .taxcalc-hover span { color: #94a3b8; font-weight: 400; margin-left: 0.375rem; }`;

  function createMap(host, { onStateClick, onZipClick, describeState }) {
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = document.createElement('div');
    root.className = 'taxcalc-globe';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Globe showing U.S. states. Pick a state from the list to zoom in.');
    root.appendChild(canvas);
    host.prepend(root);

    const zoomUi = document.createElement('div');
    zoomUi.className = 'ncg-zoom'; // same controls as the Coverage page globe
    zoomUi.innerHTML = '<button type="button" aria-label="Zoom in">+</button><button type="button" aria-label="Zoom out">−</button>';
    host.appendChild(zoomUi);
    const [zoomInBtn, zoomOutBtn] = zoomUi.querySelectorAll('button');

    const tooltip = document.querySelector('[data-taxcalc="tooltip"]');
    if (tooltip) tooltip.style.display = 'none'; // ships visible with placeholder text
    const hoverLabel = document.createElement('div');
    hoverLabel.className = 'taxcalc-hover';
    hoverLabel.setAttribute('aria-hidden', 'true');
    host.appendChild(hoverLabel);

    let d3, topojson, ctx;
    let states = [], byCode = {}, stateMesh = null, lower48 = null;
    let world = { lo: null, hi: null }, counties = null, countiesTopo = null;
    let W = 0, H = 0, dpr = 1;
    // view: centre [lon, lat] and scale (px radius of the globe)
    let center = [-96, 38], k = 1, homeK = 1, minK = 1, maxK = 1;
    let selected = null, hovered = null, tip = null;
    // ZIP layer for the selected state: { code, items: [{ zip, feature, bounds }] }
    let zips = null, selectedZip = null, hoveredZip = null;
    const zipCache = {};
    let anim = 0, moving = false, needsDraw = false, settleTimer = 0;
    const graticule = { type: 'MultiLineString', coordinates: [] };

    function projection(c = center, scale = k) {
      return d3.geoOrthographic()
        .rotate([-c[0], -c[1]])
        .scale(scale)
        .translate([W / 2, H / 2 + offsetY])
        .clipAngle(90)
        .clipExtent([[-4, -4], [W + 4, H + 4]])
        .precision(0.4);
    }

    // Centre + scale that frame a feature at fw×fh of the view
    function frame(feature, fw, fh) {
      const c0 = d3.geoCentroid(feature);
      const p = d3.geoOrthographic().rotate([-c0[0], -c0[1]]).scale(1).translate([0, 0]).clipAngle(90);
      const b = d3.geoPath(p).bounds(feature);
      const s = fitScale(b, W, H, fw, fh) || homeK;
      const mid = p.invert([(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]) || c0;
      return { center: mid, k: Math.min(maxK, Math.max(minK, s)) };
    }

    function layout() {
      const r = host.getBoundingClientRect();
      const w = Math.round(r.width), h = Math.round(r.height);
      if (!w || !h) return false;
      const ratio = homeK && k ? k / homeK : 1;
      W = w; H = h;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      minK = 0.42 * Math.min(W, H);
      maxK = Infinity; // so the home frame below isn't clamped by a stale limit
      if (lower48) {
        const home = frame(lower48, 0.62, 0.96);
        homeK = home.k;
        minK = homeK;   // it's a U.S. map: zooming out stops at the whole country
        maxK = homeK * 400; // close enough to frame a city ZIP
        if (!selected && !anim && !intro) center = home.center;
      }
      if (!isFinite(maxK)) maxK = minK * 200;
      if (!intro) k = Math.min(maxK, Math.max(minK, homeK * ratio)); // the intro drives k itself
      return true;
    }

    // -------------------------------------------------------------------------
    // Drawing (on demand, not every frame)
    // -------------------------------------------------------------------------
    function draw() {
      needsDraw = false;
      if (!ctx || !W) return;
      const proj = projection();
      const path = d3.geoPath(proj, ctx);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // ocean + graticule
      ctx.beginPath(); path({ type: 'Sphere' });
      ctx.fillStyle = COLORS.ocean; ctx.fill();
      ctx.beginPath(); path(graticule);
      ctx.lineWidth = 1; ctx.strokeStyle = COLORS.graticule; ctx.stroke();

      // other countries (coarse while moving: the 50m outlines, mostly Canada's
      // coast, triple the cost of a frame), then the states on top
      const wl = (moving && world.lo) || world.hi || world.lo;
      if (wl) {
        ctx.beginPath(); path(wl.land);
        ctx.fillStyle = COLORS.land; ctx.fill();
      }
      ctx.beginPath(); states.forEach(s => path(s.feature));
      ctx.fillStyle = COLORS.land; ctx.fill();

      if (hovered && hovered !== selected) {
        ctx.beginPath(); path(hovered.feature);
        ctx.fillStyle = COLORS.stateHover; ctx.fill();
      }
      if (selected) {
        const soft = !!selectedZip; // a picked ZIP takes over as the dark shape
        ctx.beginPath(); path(selected.feature);
        ctx.fillStyle = soft ? COLORS.stateSoft : hovered === selected && !hoveredZip ? COLORS.selectedHover : COLORS.selected;
        ctx.fill();
        const zl = zips && zips.code === selected.code ? visibleZips(proj) : null;
        if (hoveredZip && hoveredZip !== selectedZip) {
          ctx.beginPath(); path(hoveredZip.feature);
          ctx.fillStyle = soft ? COLORS.zipHoverSoft : COLORS.zipHover; ctx.fill();
        }
        if (selectedZip) {
          ctx.beginPath(); path(selectedZip.feature);
          ctx.fillStyle = hoveredZip === selectedZip ? COLORS.selectedHover : COLORS.selected; ctx.fill();
        }
        // ZIP outlines once zoomed in past the whole-state view (only those on screen)
        if (zl && k >= zips.showK) {
          ctx.beginPath(); zl.forEach(z => { if (z !== selectedZip) path(z.feature); });
          ctx.lineWidth = 0.5; ctx.strokeStyle = soft ? COLORS.zipLineSoft : COLORS.zipLine; ctx.stroke();
        }
        if (counties && counties.code === selected.code) {
          ctx.beginPath(); path(counties.mesh);
          ctx.lineWidth = 0.6; ctx.strokeStyle = soft ? COLORS.countySoft : COLORS.county; ctx.stroke();
        }
        if (selectedZip) {
          ctx.beginPath(); path(selectedZip.feature);
          ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        }
      }

      // borders: other countries, then every state edge (incl. the U.S. coast) from the finer states file
      ctx.lineWidth = 0.75; ctx.strokeStyle = COLORS.border;
      if (wl) { ctx.beginPath(); path(wl.borders); ctx.stroke(); }
      if (stateMesh) { ctx.beginPath(); path(stateMesh); ctx.stroke(); }

      // a little limb shading and a rim so it reads as a globe once zoomed out
      const cx = W / 2, cy = H / 2 + offsetY;
      if (k < Math.hypot(W, H)) {
        const g = ctx.createRadialGradient(cx, cy, k * 0.55, cx, cy, k);
        g.addColorStop(0, 'rgba(71, 85, 105, 0)');
        g.addColorStop(1, COLORS.shade);
        ctx.beginPath(); path({ type: 'Sphere' });
        ctx.fillStyle = g; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = COLORS.rim; ctx.stroke();
      }
      placeTooltip(proj);
      zoomInBtn.disabled = k >= maxK * 0.999;
      zoomOutBtn.disabled = k <= minK * 1.001;
      canvas.classList.toggle('is-pannable', pannable());
    }
    function requestDraw() {
      if (needsDraw) return;
      needsDraw = true;
      requestAnimationFrame(draw);
    }
    // Coarser country outlines while moving, full detail once things settle.
    // State borders and the selected state's counties are always drawn.
    function markMoving() {
      moving = true;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { moving = false; requestDraw(); }, 160);
    }

    // -------------------------------------------------------------------------
    // Camera moves
    // -------------------------------------------------------------------------
    // Intro: the Coverage globe's spin-in, with the zoom onto the U.S. overlapping its settle.
    // Spin-in copied from coverage/coverage-globe.js with the same numbers: the globe rises from 0.6×
    // the frame height below and scales up from 0.75 (easeOutCubic) while 1.25 extra turns unwind
    // (easeOutQuart), fading in over the first 30%, 2.8s. Its resting pose is the Coverage default:
    // radius 0.62 × 1.3 of the frame height, top 6% from the top edge, tilted 0.4 rad toward the viewer.
    // The turning runs on the same clock as the whole intro (easeOutCubic over ms), and the zoom starts
    // partway through (zoomAt) and blends from wherever the spin-in is to the U.S. view (easeInOutCubic,
    // log-scale zoom). Both keep moving right up to the end and come to rest together.
    const COVERAGE = { radius: 0.62 * 1.3, topMargin: 0.06, pitchDeg: 0.4 * 180 / Math.PI };
    const INTRO = { ms: 3400, spinMs: 2800, zoomAt: 900, turns: 1.25, rise: 0.6, scale: 0.75, fade: 0.3 };
    let intro = null, offsetY = 0;
    // Coverage's resting layout for a globe of radius r: top-anchored while it's taller than the frame
    const coverageOffset = r => Math.max(H / 2, COVERAGE.topMargin * H + r) - H / 2;

    function introStart(home) {
      intro = { home, lon: home.center[0], rest: COVERAGE.radius * H };
      center = [intro.lon + INTRO.turns * 360, COVERAGE.pitchDeg];
      k = INTRO.scale * intro.rest;
      offsetY = coverageOffset(k) + INTRO.rise * H;
      canvas.style.opacity = '0';
      canvas.style.pointerEvents = 'none';
    }
    function endIntro() {
      if (!intro) return;
      intro = null;
      offsetY = 0;
      canvas.style.opacity = '';
      canvas.style.pointerEvents = '';
    }
    // Pose of the Coverage spin-in at time ms
    function spinPose(ms) {
      const { lon, rest } = intro;
      const p = Math.min(1, ms / INTRO.spinMs);
      const q = Math.min(1, ms / INTRO.ms);
      const rise = 1 - Math.pow(1 - p, 3); // easeOutCubic: the rise stays readable
      const turn = 1 - Math.pow(1 - q, 3); // spins fast, and keeps turning until the very end
      const r = rest * (INTRO.scale + (1 - INTRO.scale) * rise);
      return {
        center: [lon + INTRO.turns * 360 * (1 - turn), COVERAGE.pitchDeg],
        k: r,
        offsetY: coverageOffset(r) + INTRO.rise * H * (1 - rise),
        opacity: Math.min(1, p / INTRO.fade),
      };
    }
    function playIntro(home) {
      if (!intro) return;
      const inOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const total = INTRO.ms, zoomMs = INTRO.ms - INTRO.zoomAt;
      const t0 = performance.now();
      const step = now => {
        if (!intro) return;
        const ms = Math.min(total, now - t0);
        const pose = spinPose(ms);
        const e = inOutCubic(Math.max(0, Math.min(1, (ms - INTRO.zoomAt) / zoomMs)));
        center = e ? d3.geoInterpolate(pose.center, home.center)(e) : pose.center;
        k = Math.exp(Math.log(pose.k) + (Math.log(home.k) - Math.log(pose.k)) * e);
        offsetY = pose.offsetY * (1 - e);
        canvas.style.opacity = String(pose.opacity);
        if (ms >= total) {
          anim = 0;
          center = home.center.slice(); k = home.k;
          endIntro();
          moving = false;
          requestDraw();
          return;
        }
        moving = true;
        draw();
        anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    }

    function flyTo(target, ms = 950) {
      cancelAnimationFrame(anim);
      anim = 0;
      endIntro(); // anything else (zoom buttons, picking a state) takes over from the intro
      if (reduceMotion || !W) {
        center = target.center; k = target.k;
        requestDraw();
        return;
      }
      const c0 = center.slice(), k0 = k;
      const interp = d3.geoInterpolate(c0, target.center);
      const dist = d3.geoDistance(c0, target.center); // radians
      // ease out a little first on long hops, like a map "fly to"
      const hop = Math.min(1, dist / 0.6);
      const kMid = Math.min(k0, target.k) * (1 - 0.45 * hop);
      const t0 = performance.now();
      const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const step = now => {
        const t = Math.min(1, (now - t0) / ms), e = ease(t);
        center = interp(e);
        // log-space zoom, bowed through kMid on long hops
        const a = Math.log(k0), b = Math.log(target.k), m = Math.log(Math.max(minK, kMid));
        const lin = a + (b - a) * e;
        const bow = hop ? (m - (a + b) / 2) * 4 * e * (1 - e) : 0;
        k = Math.exp(Math.min(lin, lin + bow));
        markMoving();
        draw();
        if (t < 1) anim = requestAnimationFrame(step);
        else { anim = 0; requestDraw(); }
      };
      anim = requestAnimationFrame(step);
    }
    function zoomBy(f) {
      const nk = Math.min(maxK, Math.max(minK, k * f));
      const target = { center: nk <= minK * 1.001 ? frame(lower48, 0.62, 0.96).center : center, k: nk };
      flyTo(target, 320);
    }
    zoomInBtn.addEventListener('click', () => zoomBy(1.6));
    zoomOutBtn.addEventListener('click', () => zoomBy(1 / 1.6));

    // -------------------------------------------------------------------------
    // Picking
    // -------------------------------------------------------------------------
    const inBounds = ([[x0, y0], [x1, y1]], [lon, lat]) =>
      (x0 <= x1 ? lon >= x0 && lon <= x1 : lon >= x0 || lon <= x1) && lat >= y0 && lat <= y1;

    // ZIPs whose box overlaps the view; all of them when the view's edge isn't on the globe
    function visibleZips(proj) {
      if (!zips) return [];
      const pts = [[0, 0], [W / 2, 0], [W, 0], [W, H / 2], [W, H], [W / 2, H], [0, H], [0, H / 2]].map(p => proj.invert(p));
      if (pts.some(p => !p || !isFinite(p[0]) || d3.geoDistance(p, center) > Math.PI / 2 - 0.01)) return zips.items;
      const lons = pts.map(p => p[0]), lats = pts.map(p => p[1]);
      const x0 = Math.min(...lons), x1 = Math.max(...lons), y0 = Math.min(...lats), y1 = Math.max(...lats);
      return zips.items.filter(z => z.bounds[1][0] >= x0 && z.bounds[0][0] <= x1 && z.bounds[1][1] >= y0 && z.bounds[0][1] <= y1);
    }

    // What's under the pointer: { state, zip } (zip only inside the selected state, once loaded)
    function pick(clientX, clientY) {
      if (!d3 || !W) return null;
      const r = canvas.getBoundingClientRect();
      const ll = projection().invert([clientX - r.left, clientY - r.top]);
      if (!ll || !isFinite(ll[0])) return null;
      // the point must be on the visible hemisphere
      if (d3.geoDistance(ll, center) > Math.PI / 2) return null;
      let state = null;
      if (selected && inBounds(selected.bounds, ll) && d3.geoContains(selected.feature, ll)) state = selected;
      else for (const s of states) {
        if (inBounds(s.bounds, ll) && d3.geoContains(s.feature, ll)) { state = s; break; }
      }
      if (!state) return null;
      let zip = null;
      if (state === selected && zips && zips.code === state.code) {
        zip = zips.items.find(z => inBounds(z.bounds, ll) && d3.geoContains(z.feature, ll)) || null;
      }
      return { state, zip, x: clientX - r.left, y: clientY - r.top };
    }
    // No spinning: the globe stays on the U.S. Once zoomed in, dragging pans around the country.
    const BOUNDS = { lon: [-180, -60], lat: [15, 72] };
    const pannable = () => k > homeK * 1.05;
    function panTo(c) {
      return [Math.max(BOUNDS.lon[0], Math.min(BOUNDS.lon[1], c[0])), Math.max(BOUNDS.lat[0], Math.min(BOUNDS.lat[1], c[1]))];
    }
    function setHover(hit) {
      const s = hit ? hit.state : null, z = hit ? hit.zip : null;
      if (hit) {
        const text = z ? `ZIP ${z.zip}` : describeState ? describeState(s.code) : s.code;
        if (hoverLabel.textContent !== text) {
          const [main, sub] = text.split(' · ');
          hoverLabel.textContent = main;
          if (sub) hoverLabel.append(Object.assign(document.createElement('span'), { textContent: sub }));
        }
        Object.assign(hoverLabel.style, { display: 'block', left: `${hit.x}px`, top: `${hit.y}px` });
      } else hoverLabel.style.display = 'none';
      // nothing to click on the selected state itself until its ZIPs are in
      canvas.classList.toggle('is-over-state', !!s && (s !== selected || !!z));
      if (s === hovered && z === hoveredZip) return;
      hovered = s; hoveredZip = z;
      requestDraw();
    }

    // -------------------------------------------------------------------------
    // Pointer: drag to rotate, hover, click a state; wheel zoom once engaged
    // -------------------------------------------------------------------------
    let dragging = false, moved = 0, lastX = 0, lastY = 0, pendingHover = null, wheelActive = false;
    canvas.addEventListener('pointerdown', e => {
      dragging = true; moved = 0; lastX = e.clientX; lastY = e.clientY; wheelActive = true;
      cancelAnimationFrame(anim); anim = 0;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* capture is a nicety */ }
    });
    canvas.addEventListener('pointermove', e => {
      if (dragging) {
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved > 4 && pannable()) {
          canvas.classList.add('is-dragging');
          center = panTo(dragCenter(center, dx, dy, k));
          setHover(null);
          markMoving();
          requestDraw();
        }
      } else if (e.pointerType === 'mouse') {
        if (!pendingHover) requestAnimationFrame(() => { if (pendingHover) setHover(pick(...pendingHover)); pendingHover = null; });
        pendingHover = [e.clientX, e.clientY];
      }
    });
    const endDrag = e => {
      if (!dragging) return;
      dragging = false;
      canvas.classList.remove('is-dragging');
      if (moved <= 4) {
        const hit = pick(e.clientX, e.clientY);
        if (!hit) return;
        if (hit.state !== selected) onStateClick(hit.state.code);
        else if (hit.zip && onZipClick) onZipClick(hit.state.code, hit.zip.zip);
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', () => { dragging = false; canvas.classList.remove('is-dragging'); });
    canvas.addEventListener('pointerleave', () => { wheelActive = false; pendingHover = null; setHover(null); });
    // Trackpad pinch (ctrl+wheel) always zooms; a plain wheel only once someone has clicked the globe,
    // so people scrolling past are never trapped (same rule as the Coverage globe).
    canvas.addEventListener('wheel', e => {
      if (!e.ctrlKey && !wheelActive) return;
      e.preventDefault();
      cancelAnimationFrame(anim); anim = 0;
      k = Math.min(maxK, Math.max(minK, k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
      if (k <= minK * 1.001) center = frame(lower48, 0.62, 0.96).center; // fully out = back to the U.S. view
      markMoving();
      requestDraw();
    }, { passive: false });

    // -------------------------------------------------------------------------
    // Tooltip (the page's .coverage-map_tooltip), pinned above the selected state
    // -------------------------------------------------------------------------
    function placeTooltip(proj) {
      if (!tooltip || !tip || !tip.feature) return;
      const b = d3.geoPath(proj).bounds(tip.feature);
      const ok = b && isFinite(b[0][0]) && b[1][0] - b[0][0] > 0;
      if (!ok) { tooltip.style.display = 'none'; return; }
      const x = Math.max(8, Math.min(W - 8, (b[0][0] + b[1][0]) / 2));
      const y = Math.max(56, Math.min(H - 8, b[0][1] - 10));
      Object.assign(tooltip.style, { display: 'flex', left: `${x}px`, top: `${y}px`, transform: 'translate(-50%, -100%)' });
    }
    function showTooltip(code, title, text) {
      if (!tooltip) return;
      const t = tooltip.querySelector('[data-taxcalc="tooltip-title"]');
      const s = tooltip.querySelector('[data-taxcalc="tooltip-text"]');
      if (t) t.textContent = title;
      if (s) s.textContent = text;
      const st = byCode[code];
      if (!st) return;
      tip = { feature: selectedZip && selectedZip.code === code ? selectedZip.feature : st.feature };
      if (d3 && W) placeTooltip(projection());
    }
    function hideTooltip() { tip = null; if (tooltip) tooltip.style.display = 'none'; }

    // -------------------------------------------------------------------------
    // Data
    // -------------------------------------------------------------------------
    function worldLayer(topo) {
      const others = { type: 'GeometryCollection', geometries: topo.objects.countries.geometries.filter(g => g.id !== USA_ID) };
      return {
        land: topojson.merge(topo, others.geometries),
        borders: topojson.mesh(topo, topo.objects.countries, (a, b) => a.id !== USA_ID && b.id !== USA_ID),
      };
    }

    async function drawCounties(code) {
      if (!countiesTopo) countiesTopo = await fetch(COUNTIES_URL).then(r => r.json());
      if (!selected || selected.code !== code) return;
      const fips = selected.fips;
      counties = {
        code,
        mesh: topojson.mesh(countiesTopo, countiesTopo.objects.counties,
          (a, b) => a !== b && String(a.id).slice(0, 2) === fips && String(b.id).slice(0, 2) === fips),
      };
      requestDraw();
    }

    // A state's ZIP areas, fetched once and kept
    function loadZips(code) {
      if (!zipCache[code]) {
        zipCache[code] = fetch(`${ZIPS_BASE}${code}.json`)
          .then(r => { if (!r.ok) throw new Error(`zips ${code}: ${r.status}`); return r.json(); })
          .then(topo => {
            const obj = topo.objects[Object.keys(topo.objects)[0]];
            const items = topojson.feature(topo, obj).features.map(f => ({
              zip: String(f.id || (f.properties && f.properties.zip) || ''), code, feature: f, bounds: d3.geoBounds(f),
            })).filter(z => /^\d{5}$/.test(z.zip));
            return { code, items, byZip: Object.fromEntries(items.map(z => [z.zip, z])) };
          })
          .catch(err => { delete zipCache[code]; throw err; });
      }
      return zipCache[code];
    }
    async function useZips(code) {
      const z = await loadZips(code);
      if (!selected || selected.code !== code) return null;
      if (!zips || zips.code !== code) {
        // outlines appear once zoomed in a little past the state's own frame
        const fit = frame(selected.feature, 0.55, 0.62);
        zips = { ...z, showK: fit.k * 1.8 };
        requestDraw();
      }
      return zips;
    }

    async function load() {
      let statesTopo, lo;
      [d3, topojson, statesTopo, lo] = await Promise.all([
        import(D3_GEO_URL),
        import(TOPOJSON_URL),
        fetch(STATES_URL).then(r => r.json()),
        fetch(WORLD_LO_URL).then(r => r.json()),
      ]);
      ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');
      graticule.coordinates = d3.geoGraticule().step([15, 15])().coordinates;
      topojson.feature(statesTopo, statesTopo.objects.states).features.forEach(f => {
        const fips = String(f.id).padStart(2, '0');
        const code = FIPS[fips];
        if (!code) return;
        const s = { code, fips, feature: f, bounds: d3.geoBounds(f) };
        states.push(s);
        byCode[code] = s;
      });
      stateMesh = topojson.mesh(statesTopo, statesTopo.objects.states,
        (a, b) => !!FIPS[String(a.id).padStart(2, '0')] || !!FIPS[String(b.id).padStart(2, '0')]);
      lower48 = topojson.merge(statesTopo, statesTopo.objects.states.geometries
        .filter(g => { const c = FIPS[String(g.id).padStart(2, '0')]; return c && c !== 'AK' && c !== 'HI'; }));
      world.lo = worldLayer(lo);

      layout();
      new ResizeObserver(() => { if (layout()) requestDraw(); }).observe(host);

      // Intro: the whole globe spins in and zooms down onto the U.S. in one motion
      const home = { center: frame(lower48, 0.62, 0.96).center, k: homeK };
      if (!selected && !reduceMotion) {
        introStart(home);
        draw();
        // play it when the map is actually on screen (it loads ~600px early)
        const play = () => { if (!selected) playIntro(home); };
        if (!('IntersectionObserver' in window)) play();
        else {
          const io = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return;
            io.disconnect();
            play();
          }, { threshold: 0.35 });
          io.observe(host);
        }
      } else {
        if (!selected) { center = home.center; k = home.k; }
        draw();
      }

      // full-detail coastlines in the background
      fetch(WORLD_HI_URL).then(r => r.json()).then(hi => { world.hi = worldLayer(hi); requestDraw(); }).catch(() => {});
    }

    return {
      load,
      hasState: code => !!byCode[code],
      selectState(code) {
        const s = byCode[code] || null;
        if (s !== selected) { counties = null; zips = null; }
        selected = s;
        selectedZip = null; hoveredZip = null;
        if (!d3 || !W) return;
        if (!s) { hideTooltip(); flyTo({ center: frame(lower48, 0.62, 0.96).center, k: homeK }); return; }
        // Alaska and Hawaii are far apart from their own islands' extremes; frame them a bit looser
        const fit = s.code === 'AK' ? frame(s.feature, 0.5, 0.7) : frame(s.feature, 0.55, 0.62);
        flyTo(fit);
        if (!counties) drawCounties(code).catch(() => {});
        useZips(code).catch(() => {});
      },
      // Zoom to a ZIP and make it the dark shape. Resolves false when the ZIP has no area on file
      // (PO-box-only and newer ZIPs): the state stays selected and framed instead.
      async selectZip(code, zip) {
        const s = byCode[code];
        if (!s || !d3 || !W) return false;
        if (selected !== s) {
          selected = s; counties = null; zips = null; selectedZip = null;
          drawCounties(code).catch(() => {});
        }
        let z = null;
        try { z = (await useZips(code)) || null; } catch (e) { z = null; }
        if (selected !== s) return false;
        const hit = z && z.byZip[zip];
        if (!hit) {
          selectedZip = null;
          flyTo(code === 'AK' ? frame(s.feature, 0.5, 0.7) : frame(s.feature, 0.55, 0.62));
          return false;
        }
        selectedZip = hit;
        flyTo(frame(hit.feature, 0.32, 0.42));
        return true;
      },
      showTooltip,
      hideTooltip,
    };
  }

  // ---------------------------------------------------------------------------
  // Page controller
  // ---------------------------------------------------------------------------
  function init() {
    const root = document.querySelector('[data-taxcalc="root"]');
    if (!root) return;
    const $ = name => document.querySelector(`[data-taxcalc="${name}"]`);
    const form = $('form'), amountEl = $('amount'), stateEl = $('state'), zipEl = $('zip');
    const out = { rate: $('rate'), price: $('price'), tax: $('tax'), total: $('total') };
    const rateLabel = $('rate-label');
    const arrow = $('submit') || root.querySelector('.arrow-button');
    const mapHost = $('map'), crumb = $('breadcrumb'), hint = $('hint');
    const endpoint = (root.getAttribute('data-endpoint') || '').replace(/\/+$/, '');
    const rates = readStateRates(document.querySelectorAll('[data-taxcalc="state"] option'));
    if (!form || !stateEl || !zipEl) return;

    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    let lastZipResult = null, inflight = null, map = null;

    // ----- Field errors, same markup as the /demo form -----------------------
    const fields = { amount: amountEl, state: stateEl, zip: zipEl };
    const itemOf = el => el.closest('.coverage-form_field, .form-item') || el.parentNode;
    function clearFieldError(el) {
      if (!el) return;
      const item = itemOf(el);
      const slot = item && item.querySelector('.form-field-error');
      if (slot) slot.remove();
      el.removeAttribute('aria-invalid');
      el.classList.remove('has-error');
      if (item) item.classList.remove('has-error');
    }
    function setError(msg, name) {
      Object.values(fields).forEach(clearFieldError);
      if (!msg) return;
      const el = fields[name || errorField(msg)];
      if (!el) return;
      const item = itemOf(el);
      const slot = document.createElement('div');
      slot.className = 'form-field-error';
      slot.setAttribute('role', 'alert');
      slot.textContent = msg;
      item.appendChild(slot);
      el.setAttribute('aria-invalid', 'true');
      el.classList.add('has-error');
      item.classList.add('has-error');
    }
    Object.values(fields).forEach(el => el && ['input', 'change'].forEach(type =>
      el.addEventListener(type, () => { if (el.classList.contains('has-error')) clearFieldError(el); })));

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
      if (map) map.showTooltip(code, info.name, stateSummary(info));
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
      if (amount == null) return setError('Enter an amount, like 100 or 49.99.', 'amount');
      if (!rates[code]) return setError('Select a state.', 'state');
      if (!zip) return showState(code);
      if (!/^\d{5}$/.test(zip)) return setError('Enter a 5-digit ZIP code.', 'zip');
      if (!endpoint) return setError('Live ZIP lookups aren’t connected yet.', 'zip');

      setError('');
      root.classList.add('is-loading');
      const ticket = inflight = {};
      try {
        const res = await fetch(`${endpoint}/tax-rate?state=${code}&zip=${zip}&amount=${amount}`);
        const data = await res.json().catch(() => ({}));
        if (ticket !== inflight) return; // a newer lookup started
        if (!res.ok) return setError(errorMessage(res.status, data.code || data.error, rates[code].name), 'zip');
        lastZipResult = { code, zip, amount };
        showResults(data.amount, data.totalRate, data.taxAmount, 'Total tax rate');
        renderCrumb(code, zip);
        if (hint) hint.textContent = 'Rates shown are for general merchandise';
        const place = data.city ? `${data.city}, ${code} ${zip}` : `${rates[code].name} ${zip}`;
        if (map) {
          map.showTooltip(code, place, zipSummary(data));
          // zoom to the ZIP, then pin the tooltip to it (stays on the state if the ZIP has no area on file)
          map.selectZip(code, zip).then(() => { if (ticket === inflight) map.showTooltip(code, place, zipSummary(data)); });
        }
      } catch (e) {
        if (ticket === inflight) setError(errorMessage(0), 'zip');
      } finally {
        if (ticket === inflight) root.classList.remove('is-loading');
      }
    }

    // Stop Webflow's form-block handler (it listens on document) and run ours instead.
    form.setAttribute('novalidate', '');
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
    // Amount always reads as dollars: "$" in front, thousands commas, two decimals at most;
    // tidied to "$1,234.50" on blur. parseAmount() reads it back.
    if (amountEl) {
      amountEl.setAttribute('inputmode', 'decimal');
      amountEl.addEventListener('input', () => {
        const v = amountEl.value, end = amountEl.selectionEnd == null ? v.length : amountEl.selectionEnd;
        const keep = v.slice(0, end).replace(/[^\d.]/g, '').length; // digits/dot before the caret
        const next = formatAmountInput(v);
        if (next === v) return;
        amountEl.value = next;
        let pos = next.length, n = 0;
        for (let i = 0; i < next.length; i++) { if (n === keep) { pos = i; break; } if (/[\d.]/.test(next[i])) n++; }
        if (keep === 0) pos = next ? 1 : 0;
        try { amountEl.setSelectionRange(pos, pos); } catch (e) { /* type=number etc. */ }
      });
      amountEl.addEventListener('blur', () => {
        const cents = parseAmount(amountEl.value);
        if (amountEl.value.trim() && cents != null) amountEl.value = formatMoney(cents);
      });
    }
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
          // clicking inside the selected state looks up the ZIP under the pointer
          onZipClick: (code, zip) => { stateEl.value = code; zipEl.value = zip; setError(''); lookup(); },
          describeState: code => (rates[code] ? `${rates[code].name} · ${formatRate(rates[code].rate)} state rate` : code),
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
