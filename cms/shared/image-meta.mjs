/* File type and dimensions from the bytes themselves.

   Uploads are identified by their content, never by the file name or the
   Content-Type the browser claims. Only these formats are accepted:
   JPEG, PNG, WebP, AVIF (images) and MP4 (video). Anything else — SVG
   (can carry script), HTML, GIF, HEIC, executables — is rejected. */

const u32be = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const u16be = (b, o) => (b[o] << 8) + b[o + 1];
const u24le = (b, o) => b[o] + (b[o + 1] << 8) + (b[o + 2] << 16);
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

export function sniff(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
  if (u32be(b, 0) === 0x89504e47 && u32be(b, 4) === 0x0d0a1a0a) return png(b);
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return webp(b);
  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    if (brand === 'avif' || brand === 'avis') return avif(b);
    const brands = [brand];
    const size = u32be(b, 0);
    for (let o = 16; o + 4 <= Math.min(size, b.length); o += 4) brands.push(ascii(b, o, 4));
    if (brands.some(x => ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash'].includes(x))) return {type: 'video/mp4', ext: 'mp4', kind: 'video'};
  }
  return null;
}

function jpeg(b) {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) { o++; continue; }
    const marker = b[o + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
    const len = u16be(b, o + 2);
    // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {type: 'image/jpeg', ext: 'jpg', kind: 'image', height: u16be(b, o + 5), width: u16be(b, o + 7)};
    }
    o += 2 + len;
  }
  return {type: 'image/jpeg', ext: 'jpg', kind: 'image'};
}

function png(b) {
  if (ascii(b, 12, 4) !== 'IHDR') return null;
  return {type: 'image/png', ext: 'png', kind: 'image', width: u32be(b, 16), height: u32be(b, 20)};
}

function webp(b) {
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8X') return {type: 'image/webp', ext: 'webp', kind: 'image', width: u24le(b, 24) + 1, height: u24le(b, 27) + 1};
  if (chunk === 'VP8 ') return {type: 'image/webp', ext: 'webp', kind: 'image', width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff};
  if (chunk === 'VP8L') {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return {type: 'image/webp', ext: 'webp', kind: 'image', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1};
  }
  return null;
}

function avif(b) {
  // Look for the 'ispe' box (image spatial extents) in the first 4 KB.
  const lim = Math.min(b.length - 12, 4096);
  for (let o = 0; o < lim; o++) {
    if (b[o] === 0x69 && ascii(b, o, 4) === 'ispe') return {type: 'image/avif', ext: 'avif', kind: 'image', width: u32be(b, o + 8), height: u32be(b, o + 12)};
  }
  return {type: 'image/avif', ext: 'avif', kind: 'image'};
}
