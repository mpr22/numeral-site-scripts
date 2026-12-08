# numeral-site-scripts

Scripts that run in visitors' browsers on numeral.com. Webflow loads them from jsDelivr, so this repo is the only copy of the code, and it has to stay public (jsDelivr can only serve public repos).

Each folder is one feature on the site, with its own README:

| Folder | Where it runs | What it does |
|---|---|---|
| [`coverage/`](coverage/) | Coverage page | `coverage-globe.js`: 3D coverage map coloured from the VAT CMS table. `coverage-table.js`: status icons and the All / Live / Coming Soon filter. |
| [`attribution/`](attribution/) | Every page (site-wide) | `numeral-attribution.js`: records how visitors arrive and sends that history with form submissions to Mass. Has its own tests. |

## How Webflow loads them

Each script is loaded from jsDelivr, pinned to a release tag, with the folder in the path:

```
https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@<tag>/<folder>/<file>.min.js
```

- **Coverage:** two script tags in the Coverage page's custom code, before `</body>` (see [`coverage/README.md`](coverage/README.md)).
- **Attribution:** one script tag at the end of Site settings → Custom code → Head code (see [`attribution/README.md`](attribution/README.md)).

jsDelivr minifies a file when you ask for `.min.js`, so the repo only holds readable source.

## Releasing a change

1. Edit the file on a branch and open a pull request. Changes to `attribution/` run its tests automatically.
2. Merge, then create a new tag: GitHub → Releases → Draft a new release → new tag on `main` → Publish.
3. In Webflow, change the version in the affected script URLs, then publish.

The live site only changes when a Webflow URL changes. Never move an existing tag: jsDelivr caches tagged files permanently. Old tags keep serving the old file paths, so `v1.1.0` and `v1.2.0` (files at the top level) still work.

`get-started-globe.js` (the Get Started Alt globe) was removed on Dec 8, 2026: the page it was built for no longer exists and no page on the site loaded it. It's still in the history and in tags up to `v1.3.0` (`get-started/get-started-globe.js`) if it's ever needed again.

## Related repos

- [`numeral-automations`](https://github.com/mpr22/numeral-automations) (private): scheduled automations, such as the Luma → Webflow events sync.
- `numeral-webflow-forms` (private): source for the custom code on the site's forms.
