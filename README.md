# numeral-site-scripts

Scripts that run in visitors' browsers on numeral.com. Webflow loads them from jsDelivr, so this repo has to stay public (jsDelivr can only serve public repos).

| Folder | Where it runs | What it does |
|---|---|---|
| [`coverage/`](coverage/) | Coverage page | `coverage-globe.js`: 3D coverage map coloured from the VAT CMS table. `coverage-table.js`: status icons and the All / Live / Coming Soon filter. |

## How Webflow loads them

From jsDelivr, pinned to a release tag:

```
https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@<tag>/<folder>/<file>.min.js
```

The Coverage page has two script tags in its custom code, before `</body>` (see [`coverage/README.md`](coverage/README.md)). jsDelivr minifies a file when you ask for `.min.js`.

## Releasing a change

1. Edit the file on a branch and open a pull request.
2. Merge, then GitHub → Releases → Draft a new release → new tag on `main` → Publish. Never move an existing tag: jsDelivr caches tagged files permanently.
3. In Webflow, change the tag in the affected script URLs, then publish.

## Related repos

- [`numeral-attribution`](https://github.com/mpr22/numeral-attribution) (public): the site-wide attribution script that sends visit history to Mass. It lived in `attribution/` here until Dec 8, 2026.
- [`numeral-automations`](https://github.com/mpr22/numeral-automations) (private): scheduled automations, such as the Luma → Webflow events sync.
- `numeral-webflow-forms` (private): source for the custom code on the site's forms.
