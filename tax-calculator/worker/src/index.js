/**
 * Numeral sales tax calculator proxy (Cloudflare Worker)
 *
 * The website calls:  GET /tax-rate?state=MI&zip=48226&amount=10000
 *   amount is in cents (10000 = $100.00), optional, defaults to 10000.
 *
 * The Worker adds the Numeral API key (stored as an encrypted Worker secret,
 * never in code), calls POST /tax/calculations, and returns only the fields
 * the page needs.
 */

const NUMERAL_URL = "https://api.numeralhq.com/tax/calculations";
const API_VERSION = "2026-11-01"; // version Jake linked
const PRODUCT_CATEGORY = "GENERAL_MERCHANDISE"; // Jake: fine for everything to start
const DEFAULT_AMOUNT = 10000; // $100.00
const MAX_AMOUNT = 100_000_000_00; // $100M cap, keeps junk input out
const CACHE_SECONDS = 24 * 60 * 60; // quoted rates expire after 24h

const STATES = new Set(
  ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS " +
    "MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY")
    .split(" ")
);

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, cors);

    const url = new URL(request.url);
    if (url.pathname !== "/tax-rate") return json({ error: "not_found" }, 404, cors);

    // Only our own site may call this.
    if (!cors["Access-Control-Allow-Origin"]) return json({ error: "forbidden_origin" }, 403, cors);

    // Rate limit per visitor IP (binding is optional so local tests still run).
    if (env.RATE_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json({ error: "rate_limited" }, 429, cors);
    }

    // ---- validate input ----
    const state = (url.searchParams.get("state") || "").toUpperCase();
    const zip = url.searchParams.get("zip") || "";
    const amountRaw = url.searchParams.get("amount");
    const amount = amountRaw == null || amountRaw === "" ? DEFAULT_AMOUNT : Number(amountRaw);

    if (!STATES.has(state)) return json({ error: "invalid_state" }, 400, cors);
    if (!/^\d{5}$/.test(zip)) return json({ error: "invalid_zip" }, 400, cors);
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT)
      return json({ error: "invalid_amount" }, 400, cors);

    // ---- cache (same state+zip+amount → same answer for 24h) ----
    const cache = globalThis.caches?.default;
    const cacheKey = new Request(
      `https://tax-calc-cache.internal/v1/${state}/${zip}/${amount}/${PRODUCT_CATEGORY}`
    );
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) return withHeaders(hit, { ...cors, "X-Cache": "HIT" });
    }

    // ---- call Numeral ----
    if (!env.NUMERAL_API_KEY) return json({ error: "server_misconfigured" }, 500, cors);

    let upstream;
    try {
      upstream = await fetch(NUMERAL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.NUMERAL_API_KEY}`,
          "Content-Type": "application/json",
          "X-API-Version": API_VERSION,
        },
        body: JSON.stringify(buildCalculationRequest({ state, zip, amount })),
      });
    } catch (err) {
      console.error("Numeral request failed", err);
      return json({ error: "upstream_unreachable" }, 502, cors);
    }

    const requestId = upstream.headers.get("X-Request-Id");
    const data = await upstream.json().catch(() => null);

    if (!upstream.ok || !data) {
      // Log details for us; give the browser only the error code.
      console.error("Numeral error", upstream.status, requestId, JSON.stringify(data));
      return json(
        // 2026-01-01+ errors are { code, type, message }; older ones { error: { error_code } }.
        { error: "calculation_failed", code: data?.type || data?.error?.error_code || null },
        upstream.status >= 500 ? 502 : 422,
        cors
      );
    }

    const result = { state, zip, ...summarize(data) };

    // Cache until the quote expires (max 24h).
    const now = Math.floor(Date.now() / 1000);
    const ttl = data.expires_at
      ? Math.max(0, Math.min(CACHE_SECONDS, data.expires_at - now))
      : CACHE_SECONDS;
    const response = json(result, 200, { ...cors, "Cache-Control": `public, max-age=${ttl}` });
    if (cache && ttl > 0) ctx?.waitUntil?.(cache.put(cacheKey, response.clone()));

    return withHeaders(response, { "X-Cache": "MISS" });
  },
};

/**
 * Request body for POST /tax/calculations (API version 2026-11-01).
 *
 * ZIP-only lookup: the page collects only state + ZIP. The API still wants the
 * address_line_1 and address_city keys present (a missing key is a 400
 * MISSING_FIELD), but they can be empty; Numeral then resolves the rate at ZIP
 * level and reports address_resolution_status "POSTAL_ONLY".
 *
 * origin_address is the same ZIP. The calculator answers "what is the rate in
 * this ZIP", so seller and buyer are treated as being in the same place. That
 * gives the local rate in origin-based states too, and doesn't depend on the
 * test account having a default origin (otherwise MISSING_ORIGIN_ADDRESS).
 */
export function buildCalculationRequest({ state, zip, amount }) {
  const place = {
    address_line_1: "",
    address_city: "",
    address_province: state,
    address_postal_code: zip,
    address_country: "US",
  };
  return {
    customer: {
      address: { ...place, address_type: "shipping" },
    },
    // address_type is only valid on customer.address (UNKNOWN_FIELD otherwise).
    origin_address: { ...place },
    order_details: {
      customer_currency_code: "USD",
      tax_included_in_amount: false,
      automatic_tax: "auto", // required; must be "auto" for US addresses
      line_items: [
        {
          product_category: PRODUCT_CATEGORY,
          amount, // per-unit price in cents since 2026-01-01; quantity 1 = line total
          quantity: 1,
        },
      ],
    },
    metadata: { source: "website-tax-calculator" },
  };
}

/**
 * Turn the Calculation object into what the page shows:
 * total rate, tax amount, total, and a state/local split.
 */
export function summarize(calc) {
  const line = calc.line_items?.[0] || {};
  const amount = calc.total_amount_excluding_tax ?? line.amount_excluding_tax ?? 0;
  const taxAmount = calc.total_tax_amount ?? line.tax_amount ?? 0;
  const total = calc.total_amount_including_tax ?? amount + taxAmount;

  // 2026-11-01 rows: tax_authority_name ("Illinois", "Cook County"),
  // rate_type ("GENERAL STATE SALES TAX"), tax_authority_type often "".
  const rows = line.tax_jurisdictions || [];
  const jurisdictions = rows.map((j) => ({
    name: j.tax_authority_name || j.jurisdiction_name || null,
    level: (j.tax_authority_type || j.rate_type || "").toString().toUpperCase() || null,
    rate: Number(j.tax_rate) || 0,
  }));

  // Rate shown on the page. The effective rate (tax / amount) carries cent
  // rounding: SF on $100 is $8.63 tax, so 8.63% instead of the real 8.625%.
  // Use the sum of the row rates when it explains the tax to within a cent
  // and there are no flat fees; otherwise (Tennessee single-article rules,
  // caps, fees) fall back to the effective rate, as the docs recommend.
  const effective =
    typeof calc.effective_tax_rate === "number"
      ? calc.effective_tax_rate
      : amount > 0
        ? taxAmount / amount
        : 0;
  const rowSum = jurisdictions.reduce((sum, j) => sum + j.rate, 0);
  const hasFees = rows.some((j) => Number(j.fee_amount) > 0);
  const totalRate =
    !hasFees && amount > 0 && Math.abs(rowSum * amount - taxAmount) <= 1 ? rowSum : effective;

  // State share = rows whose type says STATE; everything else is local.
  const stateRate = jurisdictions
    .filter((j) => j.level?.includes("STATE"))
    .reduce((sum, j) => sum + j.rate, 0);
  const localRate = Math.max(0, totalRate - stateRate);

  return {
    amount,
    taxAmount,
    total,
    totalRate: round(totalRate),
    stateRate: round(stateRate),
    localRate: round(localRate),
    jurisdictions,
    // Newer API versions say which address they resolved; the page shows the city when there is one.
    city: calc.address_used?.address_city || null,
    resolution: calc.address_resolution_status || null, // EXACT, POSTAL_FALLBACK_1, POSTAL_ONLY
    expiresAt: calc.expires_at ?? null,
    testmode: calc.testmode ?? null,
  };
}

// ---------- helpers ----------

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const headers = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function withHeaders(response, extra) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  return r;
}

function round(n) {
  return Math.round(n * 1e6) / 1e6;
}
