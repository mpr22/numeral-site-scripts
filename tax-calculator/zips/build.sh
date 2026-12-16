#!/usr/bin/env bash
# Rebuilds tax-calculator/zips/<STATE>.json: one TopoJSON of ZIP areas per state for the map.
#
# Source: U.S. Census Bureau 2010 ZIP Code Tabulation Areas (ZCTAs), as per-state GeoJSON in
#   https://github.com/OpenDataDE/State-zip-code-GeoJSON
# ZCTAs approximate USPS ZIP delivery areas. PO-box-only ZIPs and ZIPs created later have no
# area: the map then keeps the state view and the lookup still works.
#
# Simplified to ~80 m (keeps every ZIP), quantized, ~28 MB for all states (~9 MB gzipped).
# jsDelivr serves a GitHub repo only while the whole repo stays under 50 MB.
#
# Usage: GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/OpenDataDE/State-zip-code-GeoJSON /tmp/zcta
#        bash tax-calculator/zips/build.sh /tmp/zcta
set -euo pipefail
SRC="${1:?path to a State-zip-code-GeoJSON checkout}"
OUT="$(cd "$(dirname "$0")" && pwd)"
for f in "$SRC"/*_zip_codes_geo.min.json; do
  code="$(basename "$f" | cut -d_ -f1 | tr a-z A-Z)"
  npx --yes mapshaper@0.8.23 -i "$f" \
    -filter-fields ZCTA5CE10 -rename-fields zip=ZCTA5CE10 \
    -simplify interval=80 keep-shapes \
    -o "$OUT/$code.json" format=topojson quantization=100000 id-field=zip
done
