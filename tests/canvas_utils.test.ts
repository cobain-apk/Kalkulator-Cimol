import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  applyLinearContrastBrightness,
  clampNormalizedCrop,
  computeAdaptiveToneParams,
  computeLuminanceStats,
  computeRotatedDimensions,
  estimateBase64DataUrlBytes,
  estimateLaplacianSharpness,
  fitWithinBox,
  isValidCanvasSize,
  normalizeRotationDeg,
  normalizedToPixelCrop,
} from '../src/utils/Canvas';

test('Canvas/canvasGeometry: validasi ukuran, rotasi 90°, fit box tanpa upscale, & clamp crop aman', () => {
  assert.equal(isValidCanvasSize(1200, 1600), true);
  assert.equal(isValidCanvasSize(0, 100), false);
  assert.equal(isValidCanvasSize(5000, 5000, 4096, 16_000_000), false);
  assert.equal(isValidCanvasSize(4000, 4000, 4096, 12_000_000), false);

  assert.equal(normalizeRotationDeg(90), 90);
  assert.equal(normalizeRotationDeg(-90), 270);
  assert.equal(normalizeRotationDeg(450), 90);
  assert.equal(normalizeRotationDeg(NaN), 0);

  assert.deepEqual(computeRotatedDimensions(1000, 2000, 90), {width: 2000, height: 1000});
  assert.deepEqual(computeRotatedDimensions(1000, 2000, 180), {width: 1000, height: 2000});

  // Tidak memperbesar jika default allowUpscale = false
  assert.deepEqual(fitWithinBox(800, 600, 1440, 1440), {width: 800, height: 600});
  // Memperkecil sesuai sisi terpanjang & batas piksel
  assert.deepEqual(fitWithinBox(3000, 1500, 1500, 1500), {width: 1500, height: 750});
  const capped = fitWithinBox(2000, 2000, 2000, 2000, {maxPixels: 1_000_000});
  assert.ok(capped.width * capped.height <= 1_000_000);

  const clamped = clampNormalizedCrop({x: -0.2, y: 0.99, width: 1.5, height: 0.5});
  assert.equal(clamped.x, 0);
  assert.ok(clamped.y <= 0.98 && clamped.width <= 1 && clamped.height >= 0.02);

  const px = normalizedToPixelCrop({x: 0.1, y: 0.2, width: 0.5, height: 0.4}, 1000, 500);
  assert.deepEqual(px, {x: 100, y: 100, width: 500, height: 200});
});

test('Canvas/canvasEnhancement: statistik luminansi, deteksi tajam vs blur, tone adaptif, & LUT kontras', () => {
  const w = 32;
  const h = 32;

  // Gambar pudar datar (kontras rendah)
  const flat = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < flat.length; i += 4) {
    flat[i] = 170;
    flat[i + 1] = 170;
    flat[i + 2] = 170;
    flat[i + 3] = 255;
  }
  const flatStats = computeLuminanceStats(flat, w, h);
  assert.equal(flatStats.isLowContrast, true);
  assert.equal(computeAdaptiveToneParams(flatStats).shouldApply, true);
  assert.equal(estimateLaplacianSharpness(flat, w, h, 1), 0);

  // Pola papan catur tajam (kontras tinggi)
  const sharp = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (x + y) % 2 === 0 ? 20 : 240;
      const i = (y * w + x) * 4;
      sharp[i] = v;
      sharp[i + 1] = v;
      sharp[i + 2] = v;
      sharp[i + 3] = 255;
    }
  }
  const sharpStats = computeLuminanceStats(sharp, w, h);
  assert.equal(sharpStats.isLowContrast, false);
  assert.equal(computeAdaptiveToneParams(sharpStats).shouldApply, false);
  assert.ok(estimateLaplacianSharpness(sharp, w, h, 1) > 1000);

  // Uji LUT kontras/kecerahan in-place
  const sample = new Uint8ClampedArray([100, 128, 200, 255]);
  applyLinearContrastBrightness(sample, 1.5, 1.0);
  assert.equal(sample[0], 86); // (100-128)*1.5 + 128 = 86
  assert.equal(sample[1], 128);
  assert.equal(sample[2], 236); // (200-128)*1.5 + 128 = 236
  assert.equal(sample[3], 255); // alpha tetap utuh
});

test('Canvas/canvasEncoding: estimasi ukuran byte base64 data URL akurat', () => {
  assert.equal(estimateBase64DataUrlBytes(''), 0);
  assert.equal(estimateBase64DataUrlBytes('data:image/jpeg;base64,AAAA'), 3);
  assert.equal(estimateBase64DataUrlBytes('data:image/jpeg;base64,AA=='), 1);
  assert.equal(estimateBase64DataUrlBytes('data:image/jpeg;base64,AAA='), 2);
});

test('Canvas/*: seluruh modul kanvas 100% offline tanpa fetch, CDN, socket, atau API online', () => {
  const canvasDir = path.resolve(process.cwd(), 'src/utils/Canvas');
  const tsFiles = fs.readdirSync(canvasDir).filter((n) => n.endsWith('.ts'));
  assert.ok(tsFiles.length >= 5);
  for (const file of tsFiles) {
    const src = fs.readFileSync(path.join(canvasDir, file), 'utf8');
    assert.doesNotMatch(
      src,
      /\bfetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|sendBeacon|EventSource|onlineAiOcr|apiConfig|apiKeys|@google\/genai/,
      `${file} wajib 100% offline`,
    );
  }
});
