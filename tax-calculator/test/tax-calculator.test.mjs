import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(new URL('../tax-calculator.js', import.meta.url), 'utf8');

// Same shape as the Webflow page (only the parts the script reads).
const HTML = ({ endpoint = '' } = {}) => `
<section data-taxcalc="root" data-endpoint="${endpoint}">
  <div class="w-form"><form data-taxcalc="form">
    <div class="coverage-form_field" id="f-amount"><label>Amount</label><input data-taxcalc="amount" placeholder="$100.00"></div>
    <div class="coverage-form_field" id="f-state"><label>State</label><div class="form-select-wrapper"><select class="w-select" data-taxcalc="state"><option value="">Select a state</option>
      <option value="MI" data-rate="6" data-local="none">Michigan</option>
      <option value="CA" data-rate="7.25" data-local="varies">California</option>
      <option value="OR" data-rate="0" data-local="none">Oregon</option></select></div></div>
    <div class="coverage-form_field" id="f-zip"><label>Zip code</label><div class="tax-calculator_zip-row">
      <input data-taxcalc="zip"><div class="arrow-button is-field" role="button" tabindex="0" data-taxcalc="submit"></div></div></div>
  </form></div>
  <div class="tax-calculator_results">
    <div data-taxcalc="rate-label">Total tax rate</div><div data-taxcalc="rate">–</div>
    <div data-taxcalc="price">–</div><div data-taxcalc="tax">–</div><div data-taxcalc="total">–</div>
  </div>
</section>
<section class="coverage-map"><div class="coverage-map_wrapper">
  <div class="coverage-map_svg-holder" data-taxcalc="map"></div>
  <div class="coverage-map_tooltip" data-taxcalc="tooltip"><div data-taxcalc="tooltip-title"></div><div data-taxcalc="tooltip-text"></div></div>
  <div data-taxcalc="breadcrumb">United States</div><div><div data-taxcalc="hint"></div></div>
</div></section>`;

async function load(opts = {}) {
  let html = HTML(opts);
  // As Webflow publishes it: <option value="MI">Michigan</option>, no custom attributes.
  if (opts.plainOptions) html = html.replace(/ data-(rate|local)="[^"]*"/g, '').replace('<option value="OR">Oregon</option>', '<option value="OR">Oregon</option><option value="MN">Minnesota</option>');
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url: 'https://www.numeral.com/sales-tax-calculator', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.console.warn = () => {};
  w.__calls = [];
  w.__webflowSubmits = 0;
  w.document.addEventListener('submit', () => { w.__webflowSubmits++; }); // stands in for Webflow's form handler
  w.fetch = opts.fetchImpl || ((url) => { if (!String(url).includes('cdn.jsdelivr.net')) w.__calls.push(url); return Promise.resolve({ ok: true, status: 200, json: async () => opts.reply || {} }); });
  w.eval(SRC);
  if (w.document.readyState === 'loading') await new Promise(r => w.document.addEventListener('DOMContentLoaded', r));
  return w;
}
const q = (w, n) => w.document.querySelector(`[data-taxcalc="${n}"]`);
const text = (w, n) => q(w, n).textContent;
const fieldError = (w, field) => { const el = w.document.querySelector(`#f-${field} .form-field-error`); return el ? el.textContent : null; };
const errorCount = (w) => w.document.querySelectorAll('.form-field-error').length;
const tick = () => new Promise(r => setTimeout(r, 20));
const submit = (w) => q(w, 'form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
function pickState(w, code) { q(w, 'state').value = code; q(w, 'state').dispatchEvent(new w.Event('change', { bubbles: true })); }

test('helpers', async () => {
  const { NumeralTaxCalc: h } = await load();
  assert.equal(h.parseAmount(''), 10000);
  assert.equal(h.parseAmount('$1,234.5'), 123450);
  assert.equal(h.parseAmount('49.99'), 4999);
  assert.equal(h.parseAmount('abc'), null);
  assert.equal(h.parseAmount('-5'), null);
  assert.equal(h.parseAmount('1.234'), null);
  assert.equal(h.formatRate(0.06), '6%');
  assert.equal(h.formatRate(0.06875), '6.875%');
  assert.equal(h.formatRate(0.0725), '7.25%');
  assert.equal(h.formatMoney(10600), '$106.00');
  assert.equal(h.stateSummary({ rate: 0.06, local: 'none' }), '6% state rate · No local sales tax');
  assert.equal(h.stateSummary({ rate: 0.0725, local: 'varies' }), '7.25% state rate · Local rates vary');
  assert.equal(h.stateSummary({ rate: 0, local: 'none' }), 'No sales tax');
  assert.equal(h.zipSummary({ totalRate: 0.06, stateRate: 0.06, localRate: 0 }), '6% combined rate · State 6% · Local 0%');
  assert.match(h.errorMessage(422, 'ZIP_STATE_MISMATCH', 'Michigan'), /isn't in Michigan/);
  assert.match(h.errorMessage(429), /Too many/);
  assert.equal(h.fitScale([[0, 0], [2, 1]], 1000, 400, 0.5, 1), 250, 'width-limited');
  assert.equal(h.fitScale([[0, 0], [1, 1]], 1000, 400, 0.5, 0.5), 200, 'height-limited');
  assert.equal(h.fitScale([[0, 0], [0, 0]], 1000, 400, 1, 1), null);
  const c = h.dragCenter([-96, 38], 100, 0, 180 / Math.PI * 10);
  assert.ok(Math.abs(c[0] - -106) < 1e-9 && c[1] === 38, 'dragging right turns the globe west');
  assert.deepEqual(Array.from(h.dragCenter([179, 88], -100, 1000, 180 / Math.PI)), [-81, 89], 'wraps longitude, clamps latitude');
  assert.equal(h.errorField('Enter an amount, like 100 or 49.99.'), 'amount');
  assert.equal(h.errorField('Select a state.'), 'state');
  assert.equal(h.errorField('Enter a 5-digit ZIP code.'), 'zip');
});

test('picking a state shows its base rate from the page table', async () => {
  const w = await load();
  pickState(w, 'MI');
  assert.equal(text(w, 'rate'), '6%');
  assert.equal(text(w, 'price'), '$100.00');
  assert.equal(text(w, 'tax'), '$6.00');
  assert.equal(text(w, 'total'), '$106.00');
  assert.equal(text(w, 'rate-label'), 'Total tax rate');
  assert.match(text(w, 'breadcrumb'), /United States›Michigan/);
  pickState(w, 'CA');
  assert.equal(text(w, 'rate'), '7.25%');
  assert.equal(text(w, 'rate-label'), 'State tax rate', 'CA has local taxes, so the label says state rate');
});

test('amount is used for the state view', async () => {
  const w = await load();
  q(w, 'amount').value = '$250';
  pickState(w, 'MI');
  assert.equal(text(w, 'tax'), '$15.00');
});

test('ZIP lookup calls the Worker and fills the card; Webflow handler never runs', async () => {
  const w = await load({ endpoint: 'https://calc.example/', reply: { amount: 10000, taxAmount: 600, total: 10600, totalRate: 0.06, stateRate: 0.06, localRate: 0, city: 'Detroit' } });
  pickState(w, 'MI');
  q(w, 'zip').value = '48226';
  submit(w);
  await tick();
  assert.deepEqual(Array.from(w.__calls), ['https://calc.example/tax-rate?state=MI&zip=48226&amount=10000']);
  assert.equal(text(w, 'rate'), '6%');
  assert.equal(text(w, 'total'), '$106.00');
  assert.match(text(w, 'breadcrumb'), /48226/);
  assert.equal(w.__webflowSubmits, 0);
});

test('Worker errors become readable messages', async () => {
  const w = await load({ endpoint: 'https://calc.example', fetchImpl: () => Promise.resolve({ ok: false, status: 422, json: async () => ({ error: 'calculation_failed', code: 'ZIP_STATE_MISMATCH' }) }) });
  pickState(w, 'MI');
  q(w, 'zip').value = '90210';
  submit(w);
  await tick();
  assert.equal(fieldError(w, 'zip'), "That ZIP code isn't in Michigan.");
  assert.equal(q(w, 'zip').getAttribute('aria-invalid'), 'true');
});

test('input checks run before any request', async () => {
  const w = await load({ endpoint: 'https://calc.example' });
  q(w, 'zip').value = '48226';
  submit(w); await tick();
  assert.equal(fieldError(w, 'state'), 'Select a state.');
  pickState(w, 'MI');
  q(w, 'zip').value = '482';
  submit(w); await tick();
  assert.equal(fieldError(w, 'zip'), 'Enter a 5-digit ZIP code.');
  assert.equal(fieldError(w, 'state'), null, 'only one error at a time');
  q(w, 'zip').value = '48226';
  q(w, 'amount').value = 'lots';
  submit(w); await tick();
  assert.match(fieldError(w, 'amount'), /Enter an amount/);
  assert.equal(errorCount(w), 1);
  assert.equal(w.__calls.length, 0);
});

test('without an endpoint the page says ZIP lookups are not connected', async () => {
  const w = await load();
  pickState(w, 'MI');
  q(w, 'zip').value = '48226';
  submit(w); await tick();
  assert.match(fieldError(w, 'zip'), /aren’t connected yet/);
});

test('ZIP field keeps digits only', async () => {
  const w = await load();
  q(w, 'zip').value = '48a2-26999';
  q(w, 'zip').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(q(w, 'zip').value, '48226');
});

test('the Arrow Button component submits the lookup', async () => {
  const w = await load({ endpoint: 'https://calc.example', reply: { amount: 10000, taxAmount: 600, totalRate: 0.06, stateRate: 0.06, localRate: 0 } });
  pickState(w, 'MI');
  q(w, 'zip').value = '48226';
  q(w, 'submit').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(w.__calls.length, 1);
  assert.equal(text(w, 'total'), '$106.00');
});

test('the Coverage tooltip starts hidden', async () => {
  const w = await load();
  assert.equal(q(w, 'tooltip').style.display, 'none');
});

test('Enter in the ZIP field and on the arrow runs the lookup', async () => {
  const w = await load({ endpoint: 'https://calc.example', reply: { amount: 10000, taxAmount: 600, totalRate: 0.06, stateRate: 0.06, localRate: 0 } });
  pickState(w, 'MI');
  q(w, 'zip').value = '48226';
  q(w, 'zip').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick();
  q(w, 'submit').dispatchEvent(new w.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  await tick();
  assert.equal(w.__calls.length, 2);
});

test('errors sit under their field, like the /demo form, and clear when that field changes', async () => {
  const w = await load();
  assert.equal(errorCount(w), 0);
  q(w, 'zip').value = '48226';
  submit(w); await tick();
  const slot = w.document.querySelector('#f-state .form-field-error');
  assert.ok(slot, 'error is inside the state field wrapper');
  assert.equal(slot.getAttribute('role'), 'alert');
  assert.ok(w.document.querySelector('#f-state').classList.contains('has-error'));
  pickState(w, 'MI');
  assert.equal(errorCount(w), 0);
  assert.equal(q(w, 'state').hasAttribute('aria-invalid'), false);
  q(w, 'zip').value = '1';
  submit(w); await tick();
  assert.equal(errorCount(w), 1);
  q(w, 'zip').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(errorCount(w), 0, 'typing in the field clears its error');
});

test('works with the dropdown as Webflow publishes it (no data-rate on options)', async () => {
  const w = await load({ plainOptions: true, endpoint: 'https://calc.example', reply: { amount: 10000, totalRate: 0.08625, stateRate: 0.0725, localRate: 0.01375, taxAmount: 863 } });
  assert.equal(w.document.querySelector('[data-taxcalc="state"] option[data-rate]'), null);
  pickState(w, 'MI');
  assert.equal(text(w, 'rate'), '6%');
  assert.equal(text(w, 'rate-label'), 'Total tax rate', 'MI has no local taxes');
  pickState(w, 'MN');
  assert.equal(text(w, 'rate'), '6.875%');
  pickState(w, 'CA');
  assert.equal(text(w, 'rate'), '7.25%');
  assert.equal(text(w, 'rate-label'), 'State tax rate');
  q(w, 'zip').value = '94103';
  submit(w);
  await tick(); await tick();
  assert.equal(errorCount(w), 0);
  assert.equal(w.__calls.length, 1);
  assert.equal(text(w, 'rate'), '8.625%');
});

test('amount field always shows a $ and reads back as cents', async () => {
  const w = await load();
  const f = w.NumeralTaxCalc.formatAmountInput;
  assert.equal(f(''), '');
  assert.equal(f('100'), '$100');
  assert.equal(f('$1234.567'), '$1,234.56');
  assert.equal(f('.5'), '$0.5');
  assert.equal(f('00012'), '$12');
  assert.equal(f('12a3'), '$123');
  const a = q(w, 'amount');
  a.value = '2500'; a.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(a.value, '$2,500');
  a.dispatchEvent(new w.Event('blur'));
  assert.equal(a.value, '$2,500.00');
  assert.equal(w.NumeralTaxCalc.parseAmount(a.value), 250000);
});
