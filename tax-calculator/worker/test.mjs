// Offline tests: mocks the Numeral API, no key or network needed.
// Run with: node test.mjs
import assert from "node:assert/strict";
import worker from "./src/index.js";

const ORIGIN = "https://www.numeral.com";
const env = { NUMERAL_API_KEY: "sk_test_fake", ALLOWED_ORIGINS: ORIGIN };

let lastUpstream;
globalThis.fetch = async (url, init) => {
  lastUpstream = { url, init, body: JSON.parse(init.body) };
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
      line_items: [
        {
          tax_amount: 600,
          amount_excluding_tax: 10000,
          tax_jurisdictions: [
            { jurisdiction_name: "Michigan", tax_authority_type: "STATE", tax_rate: 0.06 },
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
