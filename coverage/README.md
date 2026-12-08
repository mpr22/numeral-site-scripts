# Coverage page scripts

Two scripts for the Coverage page (numeral.com/coverage). Both go in the page's custom code, before `</body>`, pinned to a release tag:

```html
<script src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@v1.3.0/coverage/coverage-table.min.js" defer></script>
<script src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@v1.3.0/coverage/coverage-globe.min.js" defer></script>
```

The globe loads Three.js and the world-atlas map from jsDelivr on its own. Nothing else needs to be on the page.

## coverage-globe.js

Mounts into `[data-coverage-globe]`. If the page has none, it mounts into `.coverage-map_svg-holder`. It fills the nearest positioned ancestor.

**Data:** reads `.coverage-table_row[data-status]` and `.coverage-table_row-country-name`. The statuses are `Live`, `Coming soon` and `Waiting`. If a CMS name doesn't match the world-atlas name, add it to `ALIASES`.

**Behaviour:**
- It loads nothing until the map is within about 600px of the viewport.
- It plays a rise-and-spin intro the first time it's on screen.
- It spins slowly. Dragging rotates it to either pole.
- Zoom with the +/− buttons, top left (mirroring the legend), or a trackpad pinch. The mouse wheel zooms only after someone clicks the globe, until the cursor leaves it.
- Hovering a country lightens it. Clicking one fills the page's `.coverage-map_tooltip`. Clicking the label, or anywhere off the globe, closes it.
- Faint dust drifts behind the globe.

**Optional data attributes:**

| Attribute | Default | Meaning |
|---|---|---|
| `data-start-longitude` | `-60.4` | Longitude facing the viewer at load |
| `data-view-pitch` | `0.4` | Tilt toward the viewer, radians |
| `data-zoom` | `1.3` | Initial zoom |
| `data-min-zoom` / `data-max-zoom` | `0.62` / `2.2` | Zoom limits (`0.62` shows the whole globe) |
| `data-globe-radius` | `0.62` | Globe radius at zoom 1, as a fraction of container height |
| `data-globe-x` | `0.5` | Horizontal centre, as a fraction of width |
| `data-spin-speed` | `0.035` | Idle spin, radians per second |
| `data-tilt` | `0` | Spin-axis tilt, degrees |

Colours, dust and intro timing are in `DEFAULTS` at the top of the file.

## coverage-table.js

Does three things:
- swaps in the status icons
- runs the filter dropdown
- closes the dropdown when someone clicks outside it
