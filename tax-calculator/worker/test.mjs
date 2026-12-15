// Offline tests: mocks the Numeral API, no key or network needed.
// Run with: node test.mjs
import assert from "node:assert/strict";
import worker from "./src/index.js";

const ORIGIN = "https://www.numeral.com";
const env = { NUMERAL_API_KEY: "sk_test_fake", ALLOWED_ORIGINS: ORIGIN };

let lastUpstream;
globalThis.fetch = async (url, init) => {
  lastUpstream = { url, init, body: JSON.parse(init.body) };
  // Shaped like a 2026-11-01 response (field names from the docs example).
  return new Response(
    JSON.stringify({
      id: "calc_123",
      object: "tax.calculation",
      customer_currency_code: "USD",
      total_tax_amount: 600,
      total_amount_excluding_tax: 10000,
      total_amount_including_tax: 10600,
      expires_at: Math.floor(Date.now() / 1000) + 86400,
      testmode: true,
      effective_tax_rate: 0.06,
      address_resolution_status: "POSTAL_ONLY",
      address_used: { address_city: "Detroit", address_province: "MI", address_postal_code: "48226", address_country: "US" },
      line_items: [
        {
          tax_amount: 600,
          amount_excluding_tax: 10000,
          tax_jurisdictions: [
            {
              tax_rate: 0.06,
              rate_type: "GENERAL STATE SALES TAX",
              tax_authority_name: "Michigan",
              tax_authority_type: "",
              tax_type: "SALES",
            },
          ],
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json", "X-Request-Id": "req_1" } }
  );
};

const get = (qs, origin = ORIGIN) =>
  worker.fetch(new Request(`https://calc.example/tax-rate?${qs}`, { headers: { Origin: origin } }), env);

// 1. Happy path: Detroit 48226, $100
let res = await get("state=mi&zip=48226&amount=10000");
assert.equal(res.status, 200);
let body = await res.json();
assert.deepEqual(
  { total: body.total, tax: body.taxAmount, rate: body.totalRate, state: body.stateRate, local: body.localRate },
  { total: 10600, tax: 600, rate: 0.06, state: 0.06, local: 0 }
);
assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
assert.equal(body.jurisdictions[0].name, "Michigan");
assert.equal(body.city, "Detroit");
assert.equal(body.resolution, "POSTAL_ONLY");

// 2. Request sent to Numeral has the right shape
assert.equal(lastUpstream.url, "https://api.numeralhq.com/tax/calculations");
assert.equal(lastUpstream.init.headers.Authorization, "Bearer sk_test_fake");
assert.equal(lastUpstream.init.headers["X-API-Version"], "2026-11-01");
const li = lastUpstream.body.order_details.line_items[0];
assert.equal(li.product_category, "GENERAL_MERCHANDISE");
assert.equal(li.amount, 10000);
assert.equal(lastUpstream.body.order_details.automatic_tax, "auto");
assert.equal(lastUpstream.body.customer.address.address_province, "MI");
assert.equal(lastUpstream.body.customer.address.address_postal_code, "48226");
// ZIP-only: street and city keys present but empty (a missing key is MISSING_FIELD).
assert.equal(lastUpstream.body.customer.address.address_line_1, "");
assert.equal(lastUpstream.body.customer.address.address_city, "");
assert.equal(lastUpstream.body.customer.address.address_type, "shipping");
// Origin = same ZIP, without address_type (UNKNOWN_FIELD on origin_address).
assert.deepEqual(lastUpstream.body.origin_address, {
  address_line_1: "",
  address_city: "",
  address_province: "MI",
  address_postal_code: "48226",
  address_country: "US",
});

// 3. Key never leaks into the response
assert.ok(!JSON.stringify(body).includes("sk_test_fake"));

// 4. Bad input is rejected before calling Numeral
for (const [qs, err] of [
  ["state=ZZ&zip=48226", "invalid_state"],
  ["state=MI&zip=482", "invalid_zip"],
  ["state=MI&zip=48226&amount=-5", "invalid_amount"],
  ["state=MI&zip=48226&amount=12.5", "invalid_amount"],
]) {
  lastUpstream = null;
  res = await get(qs);
  assert.equal(res.status, 400, qs);
  assert.equal((await res.json()).error, err);
  assert.equal(lastUpstream, null, "should not call Numeral for " + qs);
}

// 5. Other websites are refused
res = await get("state=MI&zip=48226", "https://evil.example");
assert.equal(res.status, 403);

// 6. Default amount is $100
await get("state=MI&zip=48226");
assert.equal(lastUpstream.body.order_details.line_items[0].amount, 10000);

// 7. Numeral errors become a clean 422 with only the error code
globalThis.fetch = async () =>
  new Response(JSON.stringify({ error: { error_code: "missing_field", error_message: "address_city is required" } }), {
    status: 400,
  });
const origErr = console.error;
console.error = () => {};
res = await get("state=MI&zip=48226");
console.error = origErr;
assert.equal(res.status, 422);
assert.deepEqual(await res.json(), { error: "calculation_failed", code: "missing_field" });

console.log("All tests passed");

// 9. Displayed rate: row sum when it explains the tax (SF $100: $8.63 tax, 8.625%),
//    effective rate when it doesn't (Tennessee single-article style cap).
import { summarize } from "./src/index.js";
const sf = summarize({
  total_amount_excluding_tax: 10000, total_tax_amount: 863, effective_tax_rate: 0.0863,
  line_items: [{ tax_jurisdictions: [
    { tax_rate: 0.0725, rate_type: "GENERAL STATE SALES TAX", tax_authority_name: "California", fee_amount: 0 },
    { tax_rate: 0.01375, rate_type: "GENERAL COUNTY LOCAL SALES TAX", tax_authority_name: "San Francisco", fee_amount: 0 },
  ] }],
});
assert.deepEqual([sf.totalRate, sf.stateRate, sf.localRate], [0.08625, 0.0725, 0.01375]);
const tn = summarize({
  total_amount_excluding_tax: 1000000, total_tax_amount: 78800, effective_tax_rate: 0.0788,
  line_items: [{ tax_jurisdictions: [
    { tax_rate: 0.07, rate_type: "GENERAL STATE SALES TAX", fee_amount: 0 },
    { tax_rate: 0.0225, rate_type: "GENERAL COUNTY LOCAL SALES TAX", fee_amount: 0 },
    { tax_rate: 0.0275, rate_type: "SINGLE ARTICLE STATE", fee_amount: 0 },
    { tax_rate: 0.0025, rate_type: "OTHER", fee_amount: 0 },
  ] }],
});
assert.equal(tn.totalRate, 0.0788);

// 8. The 2026-11-01 error format ({ code, type, message }) reaches the page as a code
globalThis.fetch = async () =>
  new Response(
    JSON.stringify({ code: 400, type: "ZIP_STATE_MISMATCH", message: "Postal code doesn't match address_province" }),
    { status: 400 }
  );
console.error = () => {};
res = await get("state=CA&zip=10001");
console.error = origErr;
assert.equal(res.status, 422);
assert.deepEqual(await res.json(), { error: "calculation_failed", code: "ZIP_STATE_MISMATCH" });

console.log("worker tests passed");
