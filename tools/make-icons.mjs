/**
 * Generates the extension icons as PNGs using nothing but Node built-ins.
 *
 * Why not a dependency or an image editor: this keeps the repository dependency
 * free, so nobody has to run `npm install` just to build the icons.
 *
 *   node tools/make-icons.mjs
 *
 * PNG format, from scratch:
 *   signature | IHDR | IDAT (zlib) | IEND
 * Each chunk is [length:u32be][type:ascii][data][crc32(type+data):u32be].
 */

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "..", "src", "assets", "icons");

/* ------------------------------------------------------------------ PNG --- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** @param {Uint8Array} rgba row-major RGBA pixels */
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // One filter byte (0 = None) in front of every scanline.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1
    );
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* -------------------------------------------------------------- drawing --- */

class Canvas {
  constructor(size, ss = 4) {
    this.size = size;
    this.ss = ss; // supersampling factor for anti-aliasing
    this.w = size * ss;
    this.buf = new Uint8Array(this.w * this.w * 4);
  }

  /** Blend one supersampled pixel. */
  _blend(x, y, [r, g, b, a]) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.w) return;
    const i = (y * this.w + x) * 4;
    const dst = this.buf;
    const alpha = a / 255;
    if (alpha >= 1) {
      dst[i] = r;
      dst[i + 1] = g;
      dst[i + 2] = b;
      dst[i + 3] = 255;
      return;
    }
    const inv = 1 - alpha;
    dst[i] = r * alpha + dst[i] * inv;
    dst[i + 1] = g * alpha + dst[i + 1] * inv;
    dst[i + 2] = b * alpha + dst[i + 2] * inv;
    dst[i + 3] = Math.max(dst[i + 3], a);
  }

  roundedRect(x0, y0, w, h, radius, color) {
    const s = this.ss;
    const rx = x0 * s;
    const ry = y0 * s;
    const rw = w * s;
    const rh = h * s;
    const r = Math.min(radius * s, rw / 2, rh / 2);

    for (let y = Math.floor(ry); y < Math.ceil(ry + rh); y++) {
      for (let x = Math.floor(rx); x < Math.ceil(rx + rw); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        if (px < rx || py < ry || px > rx + rw || py > ry + rh) continue;

        // Distance test against the rounded corners.
        let inside = true;
        const cx = px < rx + r ? rx + r : px > rx + rw - r ? rx + rw - r : px;
        const cy = py < ry + r ? ry + r : py > ry + rh - r ? ry + rh - r : py;
        if (cx !== px || cy !== py) {
          const dx = px - cx;
          const dy = py - cy;
          inside = dx * dx + dy * dy <= r * r;
        }
        if (inside) this._blend(x, y, color);
      }
    }
  }

  circle(cx, cy, radius, color) {
    this.roundedRect(cx - radius, cy - radius, radius * 2, radius * 2, radius, color);
  }

  /** Downsample the supersampled buffer to the final size. */
  resolve() {
    const s = this.ss;
    const n = this.size;
    const out = new Uint8Array(n * n * 4);
    const area = s * s;

    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let sy = 0; sy < s; sy++) {
          for (let sx = 0; sx < s; sx++) {
            const i = ((y * s + sy) * this.w + (x * s + sx)) * 4;
            const alpha = this.buf[i + 3] / 255;
            r += this.buf[i] * alpha;
            g += this.buf[i + 1] * alpha;
            b += this.buf[i + 2] * alpha;
            a += this.buf[i + 3];
          }
        }
        const j = (y * n + x) * 4;
        const coverage = a / 255 / area;
        out[j] = coverage > 0 ? r / (a / 255) : 0;
        out[j + 1] = coverage > 0 ? g / (a / 255) : 0;
        out[j + 2] = coverage > 0 ? b / (a / 255) : 0;
        out[j + 3] = coverage * 255;
      }
    }
    return out;
  }
}

/* ----------------------------------------------------------------- art --- */

const BLACK = [10, 10, 10, 255];
const GREEN = [37, 211, 102, 255];
const DEEP_GREEN = [14, 130, 74, 255];
const WHITE = [240, 240, 240, 255];

/**
 * A speech bubble in WhatsApp green on a near-black rounded square: it reads as
 * "this styles WhatsApp" and still survives downscaling to 16px.
 */
function draw(size) {
  const c = new Canvas(size);
  const u = size / 16; // design grid unit

  c.roundedRect(0, 0, 16 * u, 16 * u, 3.6 * u, BLACK);

  // Bubble body.
  c.roundedRect(3 * u, 3.4 * u, 10 * u, 7.4 * u, 2.2 * u, GREEN);
  // Tail.
  c.roundedRect(4.2 * u, 9.4 * u, 3 * u, 2.6 * u, 1.1 * u, GREEN);

  // Three dots, punch-out look via white.
  c.circle(5.9 * u, 7.1 * u, 0.62 * u, DEEP_GREEN);
  c.circle(8 * u, 7.1 * u, 0.62 * u, DEEP_GREEN);
  c.circle(10.1 * u, 7.1 * u, 0.62 * u, DEEP_GREEN);

  if (size >= 48) {
    // Subtle inner highlight, only legible at larger sizes.
    c.roundedRect(4.2 * u, 4.4 * u, 7.6 * u, 1.1 * u, 0.55 * u, WHITE);
  }

  return c.resolve();
}

/* ---------------------------------------------------------------- main --- */

const SIZES = [16, 32, 48, 128];

mkdirSync(OUT_DIR, { recursive: true });

for (const size of SIZES) {
  const rgba = draw(size);
  const png = encodePng(size, size, rgba);
  const file = join(OUT_DIR, `icon-${size}.png`);
  writeFileSync(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}