// One dark tone out of a poster or a cover, worked out here in the browser. The tone is always brought back to the
// same low brightness, so text on it stays readable whatever the picture looks like.
const known = new Map();
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
/** Relative luminance as WCAG 2 defines it; `rgb` holds 0..255. */
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, l > 0.5 ? d / (2 - max - min) : d / (max + min), l];
}
function toRgb([h, s, l]) {
  const f = (n) => { const k = (n + h * 12) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}
/** The average of RGBA `pixels`, in which coloured middle tones count most, at brightness `light`. */
export function toneOf(pixels, light) {
  let r = 0, g = 0, b = 0, sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const p = [pixels[i], pixels[i + 1], pixels[i + 2]], [, s, l] = toHsl(p), w = s * (1 - Math.abs(2 * l - 1)) + 0.01;
    r += p[0] * w; g += p[1] * w; b += p[2] * w; sum += w;
  }
  const [h, s] = toHsl([r / sum, g / sum, b / sum]), sat = Math.min(0.5, s);
  let low = 0, high = 1;
  for (let i = 0; i < 16; i++) { const mid = (low + high) / 2; if (luminance(toRgb([h, sat, mid])) > light) high = mid; else low = mid; }
  return toRgb([h, sat, low]);
}
/** Brightness per place: behind a film page, behind an album, and for small fields such as a genre. */
export const LIGHT = { film: 0.026, album: 0.04, field: 0.085 };

function read(img) {
  const c = document.createElement('canvas'); c.width = c.height = 40;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 40, 40);
  return ctx.getImageData(0, 0, 40, 40).data;   // throws for a picture from another site
}
/** The tone of `url` as a CSS colour, or null. With `img` (that picture, loaded) the answer is there at once. */
export function tintNow(url, light = LIGHT.film, img = null) {
  if (!url) return null;
  const key = `${light} ${url}`;
  if (known.has(key)) return known.get(key);
  if (!img || !img.complete || !img.naturalWidth) return null;
  let out = null;
  try { out = `rgb(${toneOf(read(img), light).join(', ')})`; } catch { /* another site: no tone, the page stays black */ }
  if (known.size > 400) known.delete(known.keys().next().value);
  known.set(key, out);
  return out;
}
export async function tint(url, light = LIGHT.film) {
  if (!url) return null;
  const hit = tintNow(url, light); if (hit) return hit;
  const img = new Image(); img.src = url;
  try { await img.decode(); } catch { return null; }
  return tintNow(url, light, img);
}
