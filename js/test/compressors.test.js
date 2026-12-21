'use strict';

// Size-box and duration options of the Node compressors, run against real
// ffmpeg/ffprobe on small inputs generated here (lavfi test sources), so
// nothing depends on sample files. Skipped when ffmpeg isn't installed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { imageCompressor, videoCompressor } = require('../src');

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

const skip = hasFfmpeg() ? false : 'ffmpeg/ffprobe not on PATH';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-compressor-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}

function makeVideo(name, width, height, seconds) {
  const out = path.join(tmp, name);
  ffmpeg([
    '-f', 'lavfi', '-i', `testsrc=size=${width}x${height}:rate=15:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out,
  ]);
  return out;
}

function makeImage(name, width, height) {
  const out = path.join(tmp, name);
  ffmpeg(['-f', 'lavfi', '-i', `testsrc=size=${width}x${height}`, '-frames:v', '1', out]);
  return out;
}

// Encode settings that keep each test to a fraction of a second.
const FAST = { preset: 'ultrafast', crf: 30 };

async function encodeVideo(input, opts) {
  const info = await videoCompressor.probe(input);
  const output = path.join(tmp, `out-${path.basename(input, '.mp4')}-${Math.random().toString(36).slice(2)}.mp4`);
  const result = await videoCompressor.compress(input, output, info, { ...FAST, ...opts });
  return { result, output, outInfo: await videoCompressor.probe(output) };
}

async function encodeImage(input, opts) {
  const info = await imageCompressor.probe(input);
  const requested = path.join(tmp, `out-${path.basename(input, '.png')}-${Math.random().toString(36).slice(2)}.webp`);
  const { outputPath } = await imageCompressor.compress(input, requested, info, opts);
  return imageCompressor.probe(outputPath);
}

test('video: maxWidth/maxHeight fit landscape and portrait inside the same box', { skip }, async () => {
  const landscape = makeVideo('landscape.mp4', 640, 360, 1);
  const portrait = makeVideo('portrait.mp4', 360, 640, 1);
  const box = { maxWidth: 320, maxHeight: 320 };

  const l = await encodeVideo(landscape, box);
  assert.deepEqual([l.outInfo.width, l.outInfo.height], [320, 180]);
  const p = await encodeVideo(portrait, box);
  assert.deepEqual([p.outInfo.width, p.outInfo.height], [180, 320]);
});

test('video: maxHeight alone behaves as before (height-limited, even width)', { skip }, async () => {
  const input = makeVideo('wide.mp4', 640, 360, 1);
  const { outInfo } = await encodeVideo(input, { maxHeight: 101 });
  assert.equal(outInfo.height % 2, 0);
  assert.ok(outInfo.height <= 101);
  assert.equal(outInfo.width % 2, 0);
});

test('video: never upscales', { skip }, async () => {
  const input = makeVideo('small.mp4', 320, 180, 1);
  const { outInfo } = await encodeVideo(input, { maxWidth: 1920, maxHeight: 1920 });
  assert.deepEqual([outInfo.width, outInfo.height], [320, 180]);
});

test('video: box limits apply to the displayed (rotated) orientation', { skip }, async () => {
  // Stored 640x360 with a 90° display rotation: plays back as 360x640.
  const stored = makeVideo('rotate-src.mp4', 640, 360, 1);
  const rotated = path.join(tmp, 'rotated.mp4');
  ffmpeg(['-display_rotation', '90', '-i', stored, '-c', 'copy', rotated]);
  const { outInfo } = await encodeVideo(rotated, { maxWidth: 320, maxHeight: 320 });
  assert.deepEqual([outInfo.width, outInfo.height], [180, 320]);
});

test('video: onTooLong "trim" keeps the first maxDurationSec', { skip }, async () => {
  const input = makeVideo('long-trim.mp4', 320, 180, 3);
  const { result, outInfo } = await encodeVideo(input, { maxDurationSec: 1, onTooLong: 'trim' });
  assert.equal(result.trimmed, true);
  assert.equal(result.durationSec, 1);
  assert.ok(Math.abs(outInfo.durationSec - 1) < 0.15, `output is ${outInfo.durationSec}s`);
});

test('video: onTooLong "reject" (the default) throws VIDEO_TOO_LONG and writes nothing', { skip }, async () => {
  const input = makeVideo('long-reject.mp4', 320, 180, 3);
  const info = await videoCompressor.probe(input);
  for (const opts of [{ maxDurationSec: 1 }, { maxDurationSec: 1, onTooLong: 'reject' }]) {
    const output = path.join(tmp, `rejected-${Math.random().toString(36).slice(2)}.mp4`);
    await assert.rejects(videoCompressor.compress(input, output, info, { ...FAST, ...opts }), (err) => {
      assert.equal(err.code, 'VIDEO_TOO_LONG');
      assert.equal(err.maxDurationSec, 1);
      assert.ok(err.durationSec > 2.9);
      return true;
    });
    assert.equal(fs.existsSync(output), false);
  }
});

test('video: within the limit is encoded in full, not trimmed', { skip }, async () => {
  const input = makeVideo('short.mp4', 320, 180, 1);
  const { result } = await encodeVideo(input, { maxDurationSec: 5, onTooLong: 'trim' });
  assert.equal(result.trimmed, false);
  assert.ok(Math.abs(result.durationSec - 1) < 0.15);
});

test('video: invalid options are rejected before encoding', { skip }, async () => {
  const input = makeVideo('invalid.mp4', 320, 180, 1);
  const info = await videoCompressor.probe(input);
  const out = path.join(tmp, 'invalid-out.mp4');
  await assert.rejects(videoCompressor.compress(input, out, info, { maxDurationSec: 1, onTooLong: 'cut' }), TypeError);
  await assert.rejects(videoCompressor.compress(input, out, info, { maxDurationSec: -1 }), TypeError);
  await assert.rejects(videoCompressor.compress(input, out, info, { maxWidth: '320' }), TypeError);
});

test('image: maxWidth, maxHeight and maxDim fit inside the box', { skip }, async () => {
  const input = makeImage('wide.png', 800, 400);
  const dims = (info) => [info.width, info.height];

  assert.deepEqual(dims(await encodeImage(input, { maxWidth: 200 })), [200, 100]);
  assert.deepEqual(dims(await encodeImage(input, { maxHeight: 100 })), [200, 100]);
  assert.deepEqual(dims(await encodeImage(input, { maxWidth: 300, maxHeight: 100 })), [200, 100]);
  assert.deepEqual(dims(await encodeImage(input, { maxDim: 100 })), [100, 50]);
  // maxDim fills in the side that isn't given; the explicit side wins.
  assert.deepEqual(dims(await encodeImage(input, { maxDim: 400, maxWidth: 100 })), [100, 50]);
  assert.deepEqual(dims(await encodeImage(input, { maxWidth: 4000 })), [800, 400]);
});
