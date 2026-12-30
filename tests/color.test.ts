import { expect, test } from 'bun:test';
import { crc32, inflateSync } from 'node:zlib';
import { ciede2000, colorScore, colorSwatch, type Lab } from '@/lib/color.js';

// Sharma, Wu, and Dalal (2005), Table 1: CIEDE2000 reference pairs.
const SHARMA_PAIRS: [Lab, Lab, number][] = [
  [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
  [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
  [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
  [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
  [[50, -1.1848, -84.8006], [50, 0, -82.7485], 1.0],
  [[50, -0.9009, -85.5211], [50, 0, -82.7485], 1.0],
  [[50, 0, 0], [50, -1, 2], 2.3669],
  [[50, -1, 2], [50, 0, 0], 2.3669],
  [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
  [[50, 2.49, -0.001], [50, -2.49, 0.001], 7.1792],
  [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
  [[50, 2.49, -0.001], [50, -2.49, 0.0012], 7.2195],
  [[50, -0.001, 2.49], [50, 0.0009, -2.49], 4.8045],
  [[50, -0.001, 2.49], [50, 0.001, -2.49], 4.8045],
  [[50, -0.001, 2.49], [50, 0.0011, -2.49], 4.7461],
  [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
  [[50, 2.5, 0], [73, 25, -18], 27.1492],
  [[50, 2.5, 0], [61, -5, 29], 22.8977],
  [[50, 2.5, 0], [56, -27, -3], 31.903],
  [[50, 2.5, 0], [58, 24, 15], 19.4535],
  [[50, 2.5, 0], [50, 3.1736, 0.5854], 1.0],
  [[50, 2.5, 0], [50, 3.2972, 0], 1.0],
  [[50, 2.5, 0], [50, 1.8634, 0.5757], 1.0],
  [[50, 2.5, 0], [50, 3.2592, 0.335], 1.0],
  [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
  [[61.2901, 3.7196, -5.3901], [61.4292, 2.248, -4.962], 1.8731],
  [[35.0831, -44.1164, 3.7933], [35.0232, -40.0716, 1.5901], 1.8645],
  [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
  [[36.4612, 47.858, 18.3852], [36.2715, 50.5065, 21.2231], 1.4146],
  [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
  [[90.9257, -0.5406, -0.9208], [88.6381, -0.8985, -0.7239], 1.5381],
  [[6.7747, -0.2908, -2.4247], [5.8714, -0.0985, -2.2286], 0.6377],
  [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082]
];

test('CIEDE2000 matches the Sharma reference pairs', () => {
  for (const [lab1, lab2, expected] of SHARMA_PAIRS) {
    expect(ciede2000(lab1, lab2)).toBeCloseTo(expected, 4);
    expect(ciede2000(lab2, lab1)).toBeCloseTo(expected, 4);
  }
});

test('identical colors score 1000', () => {
  for (const rgb of [0x000000, 0x123456, 0xffffff, 0xff0080]) {
    expect(colorScore(rgb, rgb)).toBe(1000);
  }
});

test('scores are bounded, rounded, symmetric, and shrink with distance', () => {
  const samples = [0x000000, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0x808080, 0x123456, 0xfedcba];
  for (const target of samples) {
    for (const guess of samples) {
      const score = colorScore(target, guess);
      expect(Number.isInteger(score)).toBe(true);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1000);
      expect(score).toBe(colorScore(guess, target));
    }
  }
  expect(colorScore(0x000000, 0xffffff)).toBe(0);
  expect(colorScore(0xffffff, 0x000000)).toBe(0);
  expect(colorScore(0x000000, 0x010101)).toBeGreaterThan(colorScore(0x000000, 0x404040));
  expect(colorScore(0x000000, 0x404040)).toBeGreaterThan(0);
});

test('nonidentical colors cap at 999 while rounding to whole points', () => {
  const score = colorScore(0x336699, 0x33669a);
  expect(score).toBeLessThan(1000);
  expect(score).toBeGreaterThan(990);
  expect(colorScore(0xdcd504, 0xdcd505)).toBe(999);
  expect(colorScore(0xdcd505, 0xdcd504)).toBe(999);
  expect(colorScore(0xdcd504, 0xdcd504)).toBe(1000);
});

function parsePng(png: Buffer) {
  expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks: { type: string; data: Buffer; crc: number }[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const crc = png.readUInt32BE(offset + 8 + length);
    const expectedCrc = crc32(png.subarray(offset + 4, offset + 8 + length)) >>> 0;
    expect(crc).toBe(expectedCrc);
    chunks.push({ type, data, crc });
    offset += 12 + length;
  }
  expect(offset).toBe(png.length);
  return chunks;
}

test('colorSwatch builds a valid solid 320x140 PNG', () => {
  for (const [rgb, red, green, blue] of [
    [0x123456, 0x12, 0x34, 0x56],
    [0x000000, 0, 0, 0],
    [0xffffff, 255, 255, 255],
    [0xff00ff, 255, 0, 255]
  ] as const) {
    const png = colorSwatch(rgb);
    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.length).toBeGreaterThan(8);

    const chunks = parsePng(png);
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);

    const header = chunks[0].data;
    expect(header.length).toBe(13);
    expect(header.readUInt32BE(0)).toBe(320);
    expect(header.readUInt32BE(4)).toBe(140);
    expect(header[8]).toBe(8);
    expect(header[9]).toBe(2);
    expect(header[10]).toBe(0);
    expect(header[11]).toBe(0);
    expect(header[12]).toBe(0);
    expect(chunks[2].data.length).toBe(0);

    const raw = inflateSync(chunks[1].data);
    const stride = 1 + 320 * 3;
    expect(raw.length).toBe(stride * 140);
    for (let y = 0; y < 140; y++) {
      expect(raw[y * stride]).toBe(0);
      for (let x = 0; x < 320; x++) {
        const offset = y * stride + 1 + x * 3;
        expect([raw[offset], raw[offset + 1], raw[offset + 2]]).toEqual([red, green, blue]);
      }
    }
  }
});
