# Attribution script (`numeral-attribution.js`)

The Numeral attribution script: a small file on numeral.com that implements the **Website specs** tab of the Opportunity Attribution artifact. It does two jobs:

1. **Remember how people arrive.** On the first page of each visit it records where the visitor came from (UTMs, campaign and ad IDs, ad click IDs, referrer, landing page, time) in the visitor's browser, in one localStorage list called `website_visits`.
2. **Send that history with every form submission.** When someone submits a form, it builds the payload described in the artifact and sends it to Mass. When Mass confirms, it clears the visits it sent.

Mass doesn't exist yet, so sending is switched off (`mass.enabled: false`). Until then visits just collect in the browser. Submissions are still recorded in HubSpot as today.

> **Status (Dec 8, 2026):** live on numeral.com since `v1.2.0`. `v1.3.0` moves it into `attribution/` and renames "beacon" to "attribution script", including the payload field `beacon_version` → `script_version`. Sending to Mass is off until Mass exists.

---

## ⚠️ When Mass goes live: checklist

Do these in order once the Mass backend exists.

1. **Optional: turn the hidden `form_submission_id` field on.** In the config, set `hiddenSubmissionIdField: 'form_submission_id'`. It adds the submission ID to each form so it can reach the Salesforce record, letting Mass match an opportunity to the exact submission instead of matching by email plus timestamp. Only worth it if email matching shows mismatches, and only after step 2.
2. **Optional, with step 1: get the ID from the form into Salesforce** (outside this repo). Chili Piper only passes on form fields a router explicitly maps. As of Dec 7 the Book A Demo router maps `email, firstname, lastname, type_of_business, annual_store_revenue, website, rv, visitor_country`.
   - Salesforce: add a Form Submission ID text field on Lead and Contact, carried over when a Lead converts.
   - Chili Piper: create a data field mapped to those Salesforce fields, with overwrite on.
   - Chili Piper: add the form mapping `form_submission_id` on Book A Demo, International Discovery, and Book A Demo Inside Scale Handoff.
3. **Make sure the Mass endpoint is ready.** `POST https://sales.numeralhq.com/api/webhooks/attribution`:
   - accepts JSON from a browser on another site (CORS) for `https://numeral.com`, `https://www.numeral.com`, `https://numeralhq.com` and `https://www.numeralhq.com`, including the browser's preflight `OPTIONS` request;
   - replies `202` once the submission is stored;
   - ignores a `visit_id` it has already stored, because a visit can arrive twice if a success reply gets lost;
   - ignores referrers that send people back to the site after they've arrived (sign-in, booking and payment pages), so they don't become a false last touch. The attribution script stores raw data and applies no attribution logic, as the artifact requires.
4. **Switch sending on.** Set `mass.enabled: true` (or remove the flag), then release it like any change (see [Releasing a change](#releasing-a-change)).
5. **Backfill people who converted before launch from HubSpot**, matching by email. HubSpot's first page URL per contact already holds the ad parameters (UTMs, `hsa_cam`, `hsa_ad`, gclid), and HubSpot tracks original and latest source. That covers last touch. It won't have the middle visits or a `form_submission_id`.
6. **Optional:** serve the file from Mass instead of jsDelivr (e.g. `sales.numeralhq.com/numeral-attribution.js`) and update the Webflow loader.
7. **HubSpot needs nothing.** HubSpot is being removed, so no HubSpot field is added for the submission ID.

---

## Decisions (Dec 7–8, 2026)

| Topic | Decision | Why |
|---|---|---|
| Storage | **One list** in localStorage (`website_visits`), exactly as the artifact specifies | An earlier version had a second "outbox" list. Dropped as over-engineering. |
| How the data is sent | **As the artifact says:** JSON with `Content-Type: application/json` (Dec 8) | Follows the spec. Mass must answer the browser's preflight `OPTIONS` request. The Get Started form sends before the Chili Piper calendar opens, so navigating away afterwards doesn't cut the send off. |
| Sending to Mass | Keep the `mass.enabled` flag, **off** until Mass exists | Stops the attribution script posting to an address that doesn't exist yet. If something at that address replied "success", the attribution script would wipe visits. |
| Backup copy of submissions | **No PostHog copy** | HubSpot already stores submissions and the ad parameters, so it can be the backfill source. |
| Consent hook | **Removed** | Not needed. |
| Hidden `form_submission_id` field | **Off.** Optional later (checklist above); Mass matches by email plus timestamp meanwhile | Nothing uses it until Chili Piper maps it, and it could make HubSpot reject the Get Started form if that form sends every field to HubSpot. |
| HubSpot | **No changes** | Mass replaces HubSpot. The submission ID isn't needed there. |
| Installing on the site | **A site-wide Webflow script, `NumeralAttribution`, in the head.** It's a one-line loader that adds the attribution script from jsDelivr. | No Mass code goes on the site. Registered through Webflow's API so the existing Head code block isn't rewritten. |
| Hosting the file | **jsDelivr, from this repo, pinned to a release tag** (Dec 8) | Same as the other site scripts: one release process, every version stays available, rollback = point at the previous tag. GitHub Pages was considered and dropped. |
| Change control | Marcello approves every pull request. Nothing goes live until the Webflow loader points at a new tag. | A merge alone changes nothing on the site, so every release is deliberate. |
| Webflow Optimize | **Tabled.** Code stays commented out. When on, store every experiment as a joined value: `experienceId:variationId` pairs joined with `\|` | IDs don't change when tests are renamed, and keeping all pairs lets Mass decide which experiment counts. |
| Campaign and ad IDs | Read from the parameters the ads **already** carry: `campaign_id` → `hsa_cam` → `utm_id`, and `ad_id` → `hsa_ad` | Checked against 100 recent paid contacts in HubSpot: Google and Bing URLs already carry these through HubSpot ad tracking. No ad URL changes needed. |
| Safari's 7-day storage cleanup | **Accepted** | Safari can delete stored visits after 7 days of browsing without visiting the site. Last touch is almost always the visit right before the form, so the main attribution is unaffected. Only earlier touches (the Influence field) can be lost. |
| After Chili Piper | Users are redirected to `dashboard.numeralhq.com` to sign in (Dec 8). The attribution script doesn't run there, so the redirect records nothing. `dashboard.numeralhq.com` is in the internal hosts, so clicks from the dashboard back to numeral.com aren't recorded as new visits. | Those are customers or new sign-ups, not acquisition. Counted as visits, they could become a false last touch. |
| Payload shape | **Every form field at the top level** of the payload, next to the artifact's submission fields (Dec 8) | The artifact says the prospect fields "go alongside" without showing them. Engineering should confirm this matches what Mass expects. |
| Email CTA → `/get-started` flow | Supported | The redirect carries the same URL parameters and is treated as the same visit. The email CTA and Get Started each create a submission, and Mass links them by email. |
| Cost | Effectively zero | GitHub never runs per visitor, and jsDelivr is free. The script runs in each visitor's browser. Mass will only receive form submissions, not page views. |

---


---

## How it works

**Recording a visit** (runs on every page load):
- A visit is recorded when the address has any `utm_` parameter, a campaign/ad ID parameter or an ad click ID, or when the visitor came from outside the site (or from nowhere, i.e. typed the address).
- Not recorded: clicking between your own pages, reloading within 30 minutes, or the CTA redirect that carries the same parameters.
- "Your own pages" means numeral.com and numeralhq.com, with and without www, plus whatever host the page is on (so Webflow staging works). Other subdomains like `try.numeral.com` (PartnerStack) count as referrers.
- Clicks back from `dashboard.numeralhq.com`, where Chili Piper sends users to sign in, are not new visits.
- Keeps the 50 most recent visits. Values are stored exactly as found. The full landing page address is kept too, so no parameter is ever lost.

**Each visit record holds:** `visit_id`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `campaign_id`, `ad_id`, the 10 click IDs (`gclid`, `gbraid`, `wbraid`, `msclkid`, `fbclid`, `li_fat_id`, `twclid`, `ttclid`, `rdt_cid`, `oppref`), `referrer`, `landing_page_url`, `experiment_id`, `visited_at`.

**On a form submit:**
- Any form with a filled email field is captured. Opt a form out with the custom attribute `data-attribution="off"`.
- The attribution script waits until the site's own form code has run and only sends if the form was accepted. The email CTA's business-email check (rejecting gmail.com and similar) is respected.
- It sends the payload as JSON with `Content-Type: application/json`, as the artifact specifies. The artifact's submission fields come first (`source`, `eventType`, `form_submission_id`, `form_name`, `form_type`, `form_url`, `submitted_at`). Then **every form field at the top level**: `email` always comes first under that exact name, followed by the form's other fields under their own names (passwords and captcha tokens are skipped). Then `script_version` and `visits`. A form field can never overwrite one of the artifact's fields: an input named `source`, for example, is skipped. See [Example payload](#example-payload).
- A form with only an email field is a `lead_form`; anything else is a `demo_request`. Override with `data-attribution-form-type` and `data-attribution-form-name`.
- With Mass on: a success reply clears the sent visits, any failure keeps them for the person's next submission. That's the artifact's rule.

### Example payload

Generated by running the attribution script: an organic Google visit on Dec 1, then a Google Ads click to `/get-started` on Dec 8 and a Get Started form submit. Timestamps were fixed for readability; the person is made up.

```json
{
  "source": "numeral-website",
  "eventType": "demo_form_submitted",
  "form_submission_id": "req_ebbc060f5ca94c07a82523db6cfe322e",
  "form_name": "Get Started Form",
  "form_type": "demo_request",
  "form_url": "https://www.numeral.com/get-started?utm_source=google&utm_medium=cpc&utm_campaign=NB_Search_Functional-ST_Exact&utm_term=sales%20tax%20software&utm_id=22333451973&hsa_cam=22333451973&hsa_grp=176291987253&hsa_ad=744332933668&hsa_net=adwords&gclid=Cj0KCQiA5snYBhDCARIsAAfbTj5D",
  "submitted_at": "2026-12-08T15:22:47.000Z",
  "email": "jordan@examplebrand.com",
  "firstname": "Jordan",
  "lastname": "Lee",
  "website": "examplebrand.com",
  "annual_store_revenue": "$1M-$10M",
  "type_of_business": "Ecommerce",
  "rv": "",
  "visitor_country": "US",
  "script_version": "1.3.0",
  "visits": [
    {
      "visit_id": "585c4256-f5ec-4cb9-bedf-435208eb86a9",
      "utm_source": null,
      "utm_medium": null,
      "utm_campaign": null,
      "utm_content": null,
      "utm_term": null,
      "campaign_id": null,
      "ad_id": null,
      "gclid": null,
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
      "landing_page_url": "https://www.numeral.com/blog/economic-nexus-by-state",
      "experiment_id": null,
      "visited_at": "2026-12-01T15:04:12.000Z"
    },
    {
      "visit_id": "89537a51-626c-4980-90c5-300d0e262995",
      "utm_source": "google",
      "utm_medium": "cpc",
      "utm_campaign": "NB_Search_Functional-ST_Exact",
      "utm_content": null,
      "utm_term": "sales tax software",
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
      "landing_page_url": "https://www.numeral.com/get-started?utm_source=google&utm_medium=cpc&utm_campaign=NB_Search_Functional-ST_Exact&utm_term=sales%20tax%20software&utm_id=22333451973&hsa_cam=22333451973&hsa_grp=176291987253&hsa_ad=744332933668&hsa_net=adwords&gclid=Cj0KCQiA5snYBhDCARIsAAfbTj5D",
      "experiment_id": null,
      "visited_at": "2026-12-08T15:20:03.000Z"
    }
  ]
}
```

Notes:
- `campaign_id` and `ad_id` in the second visit come from `hsa_cam` and `hsa_ad`. Everything else in the address is still in `landing_page_url`.
- `rv` is the partner referral field from the form. It's empty because this person didn't come from a partner page.
- The Turnstile captcha token on the form was skipped.

**Ad ID coverage, from recent HubSpot contacts:**

| Source | Campaign ID | Ad ID |
|---|---|---|
| Google | `hsa_cam`, `utm_id` | `hsa_ad` |
| Bing | `hsa_cam` | not present |
| LinkedIn, HubSpot-tracked | `hsa_cam` | `hsa_ad` |
| LinkedIn Message ads | not present | creative ID is in `utm_content` (captured as-is) |
| X | not present | not present |

---

## How Webflow loads it

Unlike the globe scripts, the attribution script runs on **every page**, so it isn't in any page's custom code. It's a site-wide script registered through Webflow's API, named `NumeralAttribution`, placed in the head. It's a one-line loader:

```js
(function(){var s=document.createElement('script');s.async=true;s.src='https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@v1.3.0/attribution/numeral-attribution.min.js';(document.head||document.documentElement).appendChild(s);})();
```

It doesn't appear in Site settings → Custom code → Head. Claude can update it through the Webflow API. If you'd rather manage it by hand, delete the registered script and paste this into the Head code box instead:

```html
<script async src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@v1.3.0/attribution/numeral-attribution.min.js"></script>
```

## Releasing a change

1. Edit `attribution/numeral-attribution.js`, and set `VERSION` near the top to the tag you're about to create. It's sent with every submission as `script_version`.
2. In `attribution/`, run `npm ci` once, then `npm test` and `npm run test:min`. The pull request runs the same tests automatically.
3. Merge, then create the tag: on GitHub, Releases → Draft a new release → new tag (e.g. `v1.2.2`) on `main` → Publish. Or from a terminal: `git tag v1.2.2 && git push origin --tags`. Never move an existing tag: jsDelivr caches tagged files permanently.
4. Point the `NumeralAttribution` loader at the new tag (registered script version + URL), then publish the site.

Rolling back = point the loader at the previous tag and publish.

## Tests

`attribution/test/numeral-attribution.test.mjs` holds 30 tests that act out each rule in a simulated browser. `npm run test:min` runs them again against a minified copy, because jsDelivr serves the file minified. `.github/workflows/numeral-attribution.yml` runs both on pull requests and pushes that touch it. The other scripts aren't affected.

## Turning on Webflow Optimize

Tabled for now. When Optimize tests go live:

1. In `attribution/numeral-attribution.js`, uncomment the `addExperiment` function (in the "Webflow Optimize" section) and the three Optimize lines right after `capture()` in startup. That code has been checked to work when switched on.
2. Check that the field names it reads (`experienceId`, `variationId`) match what `wf.onVariationRecorded` actually returns on your site. Log one result in the browser console to confirm.
3. Replace the `NumeralAttribution` loader's code in Webflow with this version (it must stay under Webflow's 2,000-character limit for these scripts). Its first part catches variations right away and holds them until the attribution script arrives, because Optimize doesn't replay variations recorded before a listener exists:
   ```js
   window.__numeralOptimizeQueue = window.__numeralOptimizeQueue || [];
   if (window.wf && typeof wf.ready === 'function') {
     wf.ready(function () {
       wf.onVariationRecorded(function (result) { window.__numeralOptimizeQueue.push(result); });
     });
   }
   (function(){var s=document.createElement('script');s.async=true;s.src='https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@vX.Y.Z/attribution/numeral-attribution.min.js';(document.head||document.documentElement).appendChild(s);})();
   ```
   Confirm that `wf` exists at that point in the head on the live site. If it doesn't, the listener never registers.
4. Release as usual.

Each visit's `experiment_id` then holds every experiment the visitor saw on that visit, for example `exp_123:var_b|exp_456:var_a`.

---

## Debugging on the live site

Add `?numeral_attr_debug=1` to any page address to see the attribution script's decisions in the browser console. In the console:

```js
NumeralAttribution.getVisits()   // what's stored
NumeralAttribution.reset()       // clear it
NumeralAttribution.enableMass()  // turn sending on for this page (testing the Mass endpoint)
```
