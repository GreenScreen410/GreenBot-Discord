import { crc32, deflateSync } from 'node:zlib';

export type Lab = readonly [number, number, number];

const DEG = Math.PI / 180;
const POW25_7 = 25 ** 7;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SWATCH_WIDTH = 320;
const SWATCH_HEIGHT = 140;

function hueAngle(b: number, a: number): number {
  const hue = Math.atan2(b, a) / DEG;
  return hue < 0 ? hue + 360 : hue;
}

function deltaHue(h1: number, h2: number, c1: number, c2: number): number {
  if (c1 * c2 === 0) return 0;
  const diff = h2 - h1;
  if (Math.abs(diff) <= 180) return diff;
  return diff > 180 ? diff - 360 : diff + 360;
}

function meanHue(h1: number, h2: number, c1: number, c2: number): number {
  if (c1 * c2 === 0) return h1 + h2;
  if (Math.abs(h1 - h2) <= 180) return (h1 + h2) / 2;
  return h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
}

/** CIEDE2000 color difference for CIELAB colors, with unit kL/kC/kH factors. */
export function ciede2000(lab1: Lab, lab2: Lab): number {
  const [l1, a1, b1] = lab1;
  const [l2, a2, b2] = lab2;
  const c1 = Math.hypot(a1, b1);
  const c2 = Math.hypot(a2, b2);
  const cBar = (c1 + c2) / 2;
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + POW25_7)));
  const a1p = (1 + g) * a1;
  const a2p = (1 + g) * a2;
  const c1p = Math.hypot(a1p, b1);
  const c2p = Math.hypot(a2p, b2);
  const h1p = hueAngle(b1, a1p);
  const h2p = hueAngle(b2, a2p);
  const dLp = l2 - l1;
  const dCp = c2p - c1p;
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin((deltaHue(h1p, h2p, c1p, c2p) * DEG) / 2);
  const lBar = (l1 + l2) / 2;
  const cBarP = (c1p + c2p) / 2;
  const hBarP = meanHue(h1p, h2p, c1p, c2p);
  const t =
    1 -
    0.17 * Math.cos((hBarP - 30) * DEG) +
    0.24 * Math.cos(2 * hBarP * DEG) +
    0.32 * Math.cos((3 * hBarP + 6) * DEG) -
    0.2 * Math.cos((4 * hBarP - 63) * DEG);
  const dTheta = 30 * Math.exp(-(((hBarP - 275) / 25) ** 2));
  const rC = 2 * Math.sqrt(cBarP ** 7 / (cBarP ** 7 + POW25_7));
  const sL = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
  const sC = 1 + 0.045 * cBarP;
  const sH = 1 + 0.015 * cBarP * t;
  const rT = -Math.sin(2 * dTheta * DEG) * rC;
  const termL = dLp / sL;
  const termC = dCp / sC;
  const termH = dHp / sH;
  return Math.sqrt(termL ** 2 + termC ** 2 + termH ** 2 + rT * termC * termH);
}

function srgbToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function labF(t: number): number {
  return t > (6 / 29) ** 3 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
}

function rgbToLab(rgb: number): Lab {
  const r = srgbToLinear((rgb >> 16) & 0xff);
  const g = srgbToLinear((rgb >> 8) & 0xff);
  const b = srgbToLinear(rgb & 0xff);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Score a 24-bit RGB guess against a target: 0 to 1000, higher is closer. 1000 is reserved for exact matches. */
export function colorScore(target: number, guess: number): number {
  if (target === guess) return 1000;
  const deltaE = ciede2000(rgbToLab(target), rgbToLab(guess));
  return Math.min(999, Math.round(Math.max(0, 1000 - deltaE * 10)));
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

/** Render a solid 320x140 RGB PNG swatch for a 24-bit RGB color. */
export function colorSwatch(rgb: number): Buffer {
  const red = (rgb >> 16) & 0xff;
  const green = (rgb >> 8) & 0xff;
  const blue = rgb & 0xff;
  const stride = 1 + SWATCH_WIDTH * 3;
  const row = Buffer.alloc(stride);
  for (let x = 0; x < SWATCH_WIDTH; x++) {
    const offset = 1 + x * 3;
    row[offset] = red;
    row[offset + 1] = green;
    row[offset + 2] = blue;
  }
  const raw = Buffer.alloc(stride * SWATCH_HEIGHT);
  for (let y = 0; y < SWATCH_HEIGHT; y++) row.copy(raw, y * stride);

  const header = Buffer.alloc(13);
  header.writeUInt32BE(SWATCH_WIDTH, 0);
  header.writeUInt32BE(SWATCH_HEIGHT, 4);
  header[8] = 8;
  header[9] = 2;

  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
