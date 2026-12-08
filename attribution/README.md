# Attribution script

The site-wide attribution script for numeral.com. It implements the **Website specs** tab of the Opportunity Attribution artifact:

1. **Records how people arrive.** On the first page of each visit it saves UTMs, campaign and ad IDs, ad click IDs, referrer, landing page and time to one localStorage list, `website_visits`.
2. **Sends that history with every form submission** to Mass, and clears the visits Mass confirms.

**Status:** live on numeral.com. Sending to Mass is **off** (`mass.enabled: false`) until the Mass endpoint exists, so visits just collect in the browser for now.

## When Mass goes live

1. **Endpoint ready:** `POST https://sales.numeralhq.com/api/webhooks/attribution`
   - CORS for `https://numeral.com`, `https://www.numeral.com`, `https://numeralhq.com`, `https://www.numeralhq.com`, including the `OPTIONS` preflight (we send `Content-Type: application/json`)
   - replies `202` once stored
   - ignores a `visit_id` it already has (a visit can be resent if a success reply is lost)
   - never picks our own flow (Chili Piper, sign-in pages) as the last touch
2. **Switch sending on:** set `mass.enabled: true` in `attribution/numeral-attribution.js` and release.
3. **Backfill** people who converted before launch from HubSpot, matching by email.
4. **Optional, later:** the hidden `form_submission_id` field. Set `hiddenSubmissionIdField: 'form_submission_id'` so the ID reaches Salesforce. That also needs a Salesforce field on Lead and Contact plus a Chili Piper mapping on the Book A Demo, International Discovery and Book A Demo Inside Scale Handoff routers. Until then Mass matches submissions to opportunities by email.

## How it works

**Visits** (every page load):
- Recorded when the URL has a `utm_*` parameter, a campaign/ad ID or an ad click ID, or the visitor came from outside the site or from nowhere.
- Not recorded: moving between our own pages, reloads within 30 minutes, or the email CTA's redirect to `/get-started` carrying the same parameters.
- Our own pages are numeral.com, numeralhq.com (with and without www) and `dashboard.numeralhq.com`, where Chili Piper sends people after booking.
- Campaign ID comes from `campaign_id`, then `hsa_cam`, then `utm_id`. Ad ID from `ad_id`, then `hsa_ad`. Values are stored raw, and the full landing URL is kept.
- Keeps the 50 most recent visits.

**Submissions:**
- Any form with a valid email is captured, after the site's own validation has run (rejected emails are never sent).
- Payload: the artifact's fields (`source`, `eventType`, `form_submission_id`, `form_name`, `form_type`, `form_url`, `submitted_at`), then **every form field at the top level** (`email` first), then `visits`. Passwords and captcha tokens are skipped, and a form field can't overwrite an artifact field.
- `form_type` is `lead_form` for an email-only form, otherwise `demo_request`.
- A success reply clears the sent visits; any failure keeps them for the person's next submission.

### Example payload

```json
{
  "source": "numeral-website",
  "eventType": "demo_form_submitted",
  "form_submission_id": "req_ebbc060f5ca94c07a82523db6cfe322e",
  "form_name": "Get Started Form",
  "form_type": "demo_request",
  "form_url": "https://www.numeral.com/get-started?utm_source=google&utm_medium=cpc&hsa_cam=22333451973&hsa_ad=744332933668&gclid=Cj0KCQiA5snYBhDCARIsAAfbTj5D",
  "submitted_at": "2026-12-08T15:22:47.000Z",
  "email": "jordan@examplebrand.com",
  "firstname": "Jordan",
  "lastname": "Lee",
  "website": "examplebrand.com",
  "type_of_business": "Ecommerce",
  "visits": [
    {
      "visit_id": "89537a51-626c-4980-90c5-300d0e262995",
      "utm_source": "google",
      "utm_medium": "cpc",
      "utm_campaign": null,
      "utm_content": null,
      "utm_term": null,
      "campaign_id": "22333451973",
      "ad_id": "744332933668",
      "gclid": "Cj0KCQiA5snYBhDCARIsAAfbTj5D",
      "gbraid": null,
      "wbraid": null,
      "msclkid": null,
      "fbclid": null,
      "li_fat_id": null,
      "twclid": null,
      "ttclid": null,
      "rdt_cid": null,
      "oppref": null,
      "referrer": "https://www.google.com/",
      "landing_page_url": "https://www.numeral.com/get-started?utm_source=google&utm_medium=cpc&hsa_cam=22333451973&hsa_ad=744332933668&gclid=Cj0KCQiA5snYBhDCARIsAAfbTj5D",
      "experiment_id": null,
      "visited_at": "2026-12-08T15:20:03.000Z"
    }
  ]
}
```

## How Webflow loads it

At the end of Site settings → Custom code → **Head code**:

```html
<script async src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@attribution-v1.0.0/attribution/numeral-attribution.min.js"></script>
```

jsDelivr minifies the file when `.min.js` is requested.

## Releasing a change

1. Open a pull request. Tests run automatically (`npm ci && npm test` in this folder locally).
2. Merge, then GitHub → Releases → Draft a new release → new tag on `main` named `attribution-vX.Y.Z` (e.g. `attribution-v1.0.1`) → Publish. The `attribution-` prefix keeps this script's versions separate from the rest of the repo. Never move an existing tag: jsDelivr caches tags permanently.
3. In Webflow's Head code, change the tag in the URL, save, publish the site.

Rolling back = change the URL back to the previous tag and publish.

## Debugging

Add `?numeral_attr_debug=1` to any page to log the script's decisions to the console. Console helpers:

```js
NumeralAttribution.getVisits()   // what's stored
NumeralAttribution.reset()       // clear it
NumeralAttribution.enableMass()  // turn sending on for this page (testing the endpoint)
```

## Webflow Optimize (tabled)

The code is written and commented out in the "Webflow Optimize" section. To turn it on: uncomment that section and the three Optimize lines after `capture()`, check the field names against what `wf.onVariationRecorded` returns, and replace the Head code tag with a snippet that buffers variations before the script loads:

```html
<script>
window.__numeralOptimizeQueue = window.__numeralOptimizeQueue || [];
if (window.wf && typeof wf.ready === 'function') {
  wf.ready(function () { wf.onVariationRecorded(function (r) { window.__numeralOptimizeQueue.push(r); }); });
}
</script>
<script async src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@attribution-vX.Y.Z/attribution/numeral-attribution.min.js"></script>
```

Each visit's `experiment_id` then holds every test seen on that visit, e.g. `exp_123:var_b|exp_456:var_a`.
