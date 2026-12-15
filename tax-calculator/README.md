# Sales tax calculator

The calculator on numeral.com/sales-tax-calculator. Two parts:

| Part | Runs on | What it does |
|---|---|---|
| `tax-calculator.js` | Visitors' browsers, loaded from jsDelivr | Wires up the Webflow markup: state view, ZIP lookup, results card, field errors, U.S. globe |
| `worker/` | Cloudflare Workers | Holds the Numeral API key and calls the Tax Engine for ZIP lookups |

```
Browser  →  GET <worker>/tax-rate?state=MI&zip=48226&amount=10000  →  Worker  →  POST api.numeralhq.com/tax/calculations
```

The API key never reaches the browser. It lives only in the Worker's encrypted secrets.

## Page script

One script tag in the page's custom code, before `</body>`, pinned to a release tag:

```html
<script src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@<tag>/tax-calculator/tax-calculator.min.js" defer></script>
```

**Markup it reads.** Everything is built in Webflow from existing site sections, so copy and styles stay editable there:

| Section | Built from | Hooks |
|---|---|---|
| Hero | Solutions template hero | none |
| Calculator | New section; fields use the Coverage form classes (`coverage-form_field is-flush`, `coverage-form_label`, `coverage-form_input`, `coverage-form_select`), the CTA uses `button`, and the ZIP submit is the **Arrow Button** component | `[data-taxcalc="root"]` (set `data-endpoint` to the Worker URL), `form`, `amount`, `state`, `zip`, `rate-label`, `rate`, `price`, `tax`, `total`, `.arrow-button` |
| Map | Coverage page map (`coverage-map`, `coverage-map_wrapper`, `coverage-map_svg-holder is-us` (same `aspect-ratio: 2 / 1.175` as the Coverage map), `coverage-map_tooltip`, `coverage-map-legend is-breadcrumb` / `is-hint`) | `map`, `tooltip`, `tooltip-title`, `tooltip-text`, `breadcrumb`, `hint` |
| What determines rates | Homepage human-layer cards (`human-layer-short`) | none |
| FAQ | Existing FAQ, centered variant (`faq-header is-centered`, `faq-items is-centered`) + **FAQ Code Embed** | none |

**State rates live on the state dropdown's options** in Webflow: each `<option>` has `data-rate` (percent, e.g. `6.875`) and `data-local` (`none` or `varies`). Rates are from the Tax Foundation's July 1, 2026 table (state rates include California's, Utah's and Virginia's mandatory statewide local add-ons).

**Behaviour:**
- Picking a state (dropdown or map) shows its base rate from the table. The label reads "Total tax rate" when the state has no local taxes, otherwise "State tax rate".
- Submitting a ZIP asks the Worker. Changing the amount afterwards re-quotes, because tax isn't always linear in the amount.
- The map is a globe in the Coverage globe's colours (orthographic, drawn on a canvas with `d3-geo`), zoomed in on the U.S. When it scrolls into view it plays the Coverage globe's spin-in (same timing and easing, at the Coverage default size and tilt), while it keeps turning until the very end, and the zoom onto the U.S. starts early, so both come to rest together (3.4s; skipped for reduced motion). After that it doesn't spin, and it can't zoom out past the whole country. +/− or pinch to zoom; once zoomed in, drag to pan. Hover and click states. Picking a state flies to it and draws its county lines.
- It loads `d3-geo`, `topojson-client`, `us-atlas` (`states-10m`, 115 KB) and `world-atlas` (`countries-110m`, then `countries-50m` in the background) from jsDelivr once it's within 600px of the viewport. Counties (`counties-10m`, 840 KB) load on the first state selection.
- Errors appear under the field they belong to, like the /demo form: a `.form-field-error` slot (styled in the site-wide head code) is added to the field's `.coverage-form_field` wrapper, and the input gets `aria-invalid` and `has-error`. Typing in that field clears it.
- The state dropdown's chevron comes from the site-wide footer script (it adds one to every `form .w-select`), so the select needs no extra class.
- Zoom with the +/− buttons (same `ncg-zoom` controls as the Coverage globe). Clicking "United States" in the breadcrumb resets.
- Respects `prefers-reduced-motion`.

**Not yet:** zooming to a ZIP code's boundary. us-atlas has no ZIP shapes; that needs ZCTA data per state.

## Worker

`worker/src/index.js`. Validates input, allows only our origins, rate-limits 20 lookups/minute per IP, caches each state + ZIP + amount answer until the quote expires (max 24h), and returns only what the page needs. Sends `GENERAL_MERCHANDISE` and `X-API-Version: 2026-11-01`.

**First deploy (by hand):**
1. `cd tax-calculator/worker && npm i -D wrangler && npx wrangler login`
2. `npx wrangler secret put NUMERAL_API_KEY`, then paste the test-account key when asked. It never goes in a file.
3. `npx wrangler deploy`, then put the Worker URL in the page's `data-endpoint`.

**After that:** `.github/workflows/tax-calculator.yml` runs the tests on every PR and deploys the Worker when `tax-calculator/worker/**` changes on `main`. Repo secrets it needs: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `NUMERAL_API_KEY`.

**Check before launch:**
- The page sends state + ZIP only. The newer API docs only require those for US addresses; confirm on the first real request (a `missing_field` error means street and city are needed too).
- `summarize()` treats jurisdiction rows marked `STATE` as state tax. Check against a real 2026-11-01 response.

## Tests

```
cd tax-calculator && npm install && npm test
```

Runs the page script in jsdom (with the Worker mocked) and the Worker against a mocked Numeral API.
