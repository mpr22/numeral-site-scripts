# numeral-site-scripts

Scripts that run in visitors' browsers on numeral.com. Webflow loads them from jsDelivr, so this repo is the only copy of the code, and it has to stay public (jsDelivr can only serve public repos).

Each folder is one feature on the site, with its own README:

| Folder | Where it runs | What it does |
|---|---|---|
| [`coverage/`](coverage/) | Coverage page | `coverage-globe.js`: 3D coverage map coloured from the VAT CMS table. `coverage-table.js`: status icons and the All / Live / Coming Soon filter. |
| [`get-started/`](get-started/) | Get Started Alt page | `get-started-globe.js`: wireframe globe with pulsing country-to-country arcs and currency pills. |
| [`attribution/`](attribution/) | Every page (site-wide) | `numeral-attribution.js`: records how visitors arrive and sends that history with form submissions to Mass. Has its own tests. |

## How Webflow loads them

Each script is loaded from jsDelivr, pinned to a release tag, with the folder in the path:

```
https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@<tag>/<folder>/<file>.min.js
```

- **Coverage and Get Started Alt:** a script tag in that page's custom code or HTML embed (see each folder's README).
- **Attribution:** a site-wide Webflow script in the head named `NumeralAttribution` (see [`attribution/README.md`](attribution/README.md)).

jsDelivr minifies a file when you ask for `.min.js`, so the repo only holds readable source.

## Releasing a change

1. Edit the file on a branch and open a pull request. Changes to `attribution/` run its tests automatically.
2. Merge, then create a new tag: GitHub → Releases → Draft a new release → new tag on `main` → Publish.
3. In Webflow, change the version in the affected script URLs, then publish.

The live site only changes when a Webflow URL changes. Never move an existing tag: jsDelivr caches tagged files permanently. Old tags keep serving the old file paths, so `v1.1.0` and `v1.2.0` (files at the top level) still work.

## Related repos

- [`numeral-automations`](https://github.com/mpr22/numeral-automations) (private): scheduled automations, such as the Luma → Webflow events sync.
- `numeral-webflow-forms` (private): source for the custom code on the site's forms.
