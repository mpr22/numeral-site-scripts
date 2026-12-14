# numeral-site-scripts

Scripts that run in visitors' browsers on numeral.com, plus the small Cloudflare Worker behind the sales tax calculator. Webflow loads them from jsDelivr, so this repo has to stay public (jsDelivr can only serve public repos).

| Folder | Where it runs | What it does |
|---|---|---|
| [`coverage/`](coverage/) | Coverage page | `coverage-globe.js`: 3D coverage map coloured from the VAT CMS table. `coverage-table.js`: status icons and the All / Live / Coming Soon filter. |
| [`tax-calculator/`](tax-calculator/) | Sales tax calculator page | `tax-calculator.js`: state view, ZIP lookup, results card and US map. `worker/`: Cloudflare Worker that holds the Numeral API key and calls the Tax Engine. |
| [`attribution/`](attribution/) | Every page (Head code) | `numeral-attribution.js`: records how visitors arrive and sends that history with form submissions to Mass. Has its own tests. |

## How Webflow loads them

From jsDelivr, pinned to a release tag:

```
https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@<tag>/<folder>/<file>.min.js
```

- **Coverage:** two script tags in the Coverage page's custom code, before `</body>`, on tag `v1.3.0` (see [`coverage/README.md`](coverage/README.md)).
- **Attribution:** one script tag at the end of Site settings → Custom code → Head code, on its own tags named `attribution-vX.Y.Z` (see [`attribution/README.md`](attribution/README.md)).

jsDelivr minifies a file when you ask for `.min.js`.

## Releasing a change

1. Edit the file on a branch and open a pull request.
2. Merge, then GitHub → Releases → Draft a new release → new tag on `main` → Publish (`attribution-vX.Y.Z` for the attribution script). Never move an existing tag: jsDelivr caches tagged files permanently.
3. In Webflow, change the tag in the affected script URLs, then publish.

## Related repos

- [`numeral-automations`](https://github.com/mpr22/numeral-automations) (private): scheduled automations, such as the Luma → Webflow events sync.
- `numeral-webflow-forms` (private): source for the custom code on the site's forms.
