// jsDelivr minifies numeral-attribution.js when the site asks for .min.js.
// This makes a minified copy so the tests can also run against something close to what ships.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { minify } from 'terser';

const src = readFileSync(new URL('../numeral-attribution.js', import.meta.url), 'utf8');
const { code } = await minify(src, { compress: true, mangle: true, format: { comments: /^!/ } });
mkdirSync(new URL('./.min/', import.meta.url), { recursive: true });
writeFileSync(new URL('./.min/numeral-attribution.min.js', import.meta.url), code);
console.log(`minified: ${Buffer.byteLength(code)} bytes`);
