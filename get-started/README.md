# Get Started globe

One script for the Get Started Alt page. The page has an HTML embed in the right-hand panel. It holds the mount `<div data-gs-alt="globe-mount" …>`, with the framing attributes, followed by the script tag:

```html
<script src="https://cdn.jsdelivr.net/gh/mpr22/numeral-site-scripts@v1.3.0/get-started/get-started-globe.min.js" defer></script>
```

The globe loads Three.js and the world-atlas map from jsDelivr on its own.

## get-started-globe.js

Mounts into `[data-numeral-globe]` or `[data-gs-alt="globe-mount"]`, and fills the nearest positioned ancestor.

**Optional data attributes:**
- `data-labels="usa,uk,jpn"`, or `"none"`
- `data-globe-x`, `data-globe-y`, `data-globe-radius`
- `data-ocean-opacity`, `data-rim-color`
- `data-pill-size` (px)
- `data-arc-width`, `data-arc-pulse-width` (px)
- `data-spin-speed`, `data-start-longitude`, `data-view-pitch`
- `data-mouse`: how strongly the globe follows the mouse; `0` turns it off
- `data-background="depth"`: a particle field behind the globe
