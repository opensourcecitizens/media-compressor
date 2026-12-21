'use strict';

// The RN compressors under plain Node, with react-native-compressor and
// react-native-media-toolkit replaced by recording fakes. No device or
// simulator is involved: these check what the wrapper asks the native
// libraries to do (sizes, trim range, call order), not the libraries'
// own behaviour.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const calls = [];
const fake = {
  imageMeta: { ImageWidth: 4000, ImageHeight: 3000, Orientation: 1, size: 1000 },
  videoMeta: { width: 1920, height: 1080, duration: 12, size: 5000 },
  toolkitInstalled: true,
};

const fakeCompressor = {
  Image: { compress: async (uri, opts) => (calls.push(['Image.compress', uri, opts]), 'file:///out.jpg') },
  Video: { compress: async (uri, opts) => (calls.push(['Video.compress', uri, opts]), 'file:///out.mp4') },
  getImageMetaData: async (uri) => (calls.push(['getImageMetaData', uri]), fake.imageMeta),
  getVideoMetaData: async (uri) => (calls.push(['getVideoMetaData', uri]), fake.videoMeta),
  createVideoThumbnail: async () => ({ path: 'file:///thumb.jpg' }),
};
const fakeToolkit = {
  MediaToolkit: {
    trimVideo: async (uri, opts) => (calls.push(['trimVideo', uri, opts]), { uri: 'file:///trimmed.mp4' }),
  },
};

const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'react-native-compressor') return fakeCompressor;
  if (request === 'react-native-media-toolkit') {
    if (!fake.toolkitInstalled) {
      const err = new Error("Cannot find module 'react-native-media-toolkit'");
      err.code = 'MODULE_NOT_FOUND';
      throw err;
    }
    return fakeToolkit;
  }
  return realLoad.call(this, request, ...rest);
};
test.after(() => { Module._load = realLoad; });

const { imageCompressor, videoCompressor } = require('../src');
const limits = require('../src/limits');

test.beforeEach(() => {
  calls.length = 0;
  fake.imageMeta = { ImageWidth: 4000, ImageHeight: 3000, Orientation: 1, size: 1000 };
  fake.videoMeta = { width: 1920, height: 1080, duration: 12, size: 5000 };
  fake.toolkitInstalled = true;
});

const lastCall = (name) => calls.filter((c) => c[0] === name).pop();

// --- limits.js ---------------------------------------------------------

test('fittedLongEdge fits inside the box and never upscales', () => {
  assert.equal(limits.fittedLongEdge(4000, 3000, { maxWidth: 1920, maxHeight: 1920 }), 1920);
  assert.equal(limits.fittedLongEdge(3000, 4000, { maxWidth: 1920, maxHeight: 1920 }), 1920);
  // 1000 wide x 500 high box: width-limited for 4000x3000 -> 1000x750
  assert.equal(limits.fittedLongEdge(4000, 3000, { maxWidth: 1000, maxHeight: 500 }), 666);
  assert.equal(limits.fittedLongEdge(400, 600, { maxWidth: 1920, maxHeight: 1920 }), 600);
  assert.equal(limits.fittedLongEdge(4000, 3000, { maxWidth: 800, maxHeight: null }), 800);
  assert.equal(limits.fittedLongEdge(4000, 3000, { maxWidth: null, maxHeight: null }), null);
});

test('resolveBox: explicit sides beat maxDim, which fills the rest', () => {
  assert.deepEqual(limits.resolveBox({}, 1920), { maxWidth: 1920, maxHeight: 1920 });
  assert.deepEqual(limits.resolveBox({ maxDim: 1920, maxWidth: 800 }, 1920), { maxWidth: 800, maxHeight: 1920 });
  assert.deepEqual(limits.resolveBox({ maxWidth: 800 }, 1920), { maxWidth: 800, maxHeight: null });
  assert.throws(() => limits.resolveBox({ maxWidth: -1 }, 1920), TypeError);
});

test('resolveTrim: reject throws VIDEO_TOO_LONG, trim returns the limit', () => {
  assert.equal(limits.resolveTrim(12, {}), null);
  assert.equal(limits.resolveTrim(12, { maxDurationSec: 30 }), null);
  assert.equal(limits.resolveTrim(12, { maxDurationSec: 10, onTooLong: 'trim' }), 10);
  assert.throws(() => limits.resolveTrim(12, { maxDurationSec: 10 }), (e) => e.code === 'VIDEO_TOO_LONG' && e.durationSec === 12);
  assert.throws(() => limits.resolveTrim(12, { maxDurationSec: 10, onTooLong: 'cut' }), TypeError);
});

// --- imageCompressor ---------------------------------------------------

test('image: default 1920 box, passed as the fitted long edge on both sides', async () => {
  await imageCompressor.compress('file:///in.jpg', null, {});
  const [, , opts] = lastCall('Image.compress');
  assert.equal(opts.maxWidth, 1920);
  assert.equal(opts.maxHeight, 1920);
});

test('image: small images are not upscaled (the library alone would)', async () => {
  fake.imageMeta = { ImageWidth: 400, ImageHeight: 600, Orientation: 1 };
  await imageCompressor.compress('file:///in.jpg', null, { maxDim: 1920 });
  assert.equal(lastCall('Image.compress')[2].maxWidth, 600);
});

test('image: explicit maxWidth wins over maxDim', async () => {
  await imageCompressor.compress('file:///in.jpg', null, { maxDim: 1920, maxWidth: 800 });
  // 4000x3000 into 800 x 1920 -> 800x600, long edge 800
  assert.equal(lastCall('Image.compress')[2].maxWidth, 800);
});

test('image: box applies to the displayed orientation (EXIF 6 = rotated 90°)', async () => {
  fake.imageMeta = { ImageWidth: 4000, ImageHeight: 3000, Orientation: 6 }; // displays as 3000x4000
  await imageCompressor.compress('file:///in.jpg', null, { maxWidth: 1500, maxHeight: 4000 });
  // displayed 3000x4000 into 1500 x 4000 -> 1500x2000, long edge 2000
  assert.equal(lastCall('Image.compress')[2].maxWidth, 2000);
});

test('image: uses a supplied probeInfo instead of probing again', async () => {
  await imageCompressor.compress('file:///in.jpg', { width: 1000, height: 500, orientation: 1 }, { maxDim: 1920 });
  assert.equal(lastCall('getImageMetaData'), undefined);
  assert.equal(lastCall('Image.compress')[2].maxWidth, 1000);
});

// --- videoCompressor ---------------------------------------------------

test('video: box becomes maxSize; no options keeps the library default', async () => {
  await videoCompressor.compress('file:///in.mp4', null, { maxWidth: 1280, maxHeight: 1280 });
  assert.equal(lastCall('Video.compress')[2].maxSize, 1280);

  calls.length = 0;
  await videoCompressor.compress('file:///in.mp4', null, {});
  assert.equal('maxSize' in lastCall('Video.compress')[2], false);
  assert.equal(lastCall('getVideoMetaData'), undefined, 'no limit, so no probe');
});

test('video: box and maxSize together use the smaller', async () => {
  await videoCompressor.compress('file:///in.mp4', null, { maxWidth: 1920, maxHeight: 1920, maxSize: 1080 });
  assert.equal(lastCall('Video.compress')[2].maxSize, 1080);
});

test('video: reject throws before any native compression', async () => {
  await assert.rejects(videoCompressor.compress('file:///in.mp4', null, { maxDurationSec: 10 }), (e) => e.code === 'VIDEO_TOO_LONG');
  assert.equal(lastCall('Video.compress'), undefined);
  assert.equal(lastCall('trimVideo'), undefined);
});

test('video: trim cuts [0, limit] with the toolkit, then compresses the trimmed file', async () => {
  const result = await videoCompressor.compress('file:///in.mp4', null, { maxDurationSec: 10, onTooLong: 'trim', maxWidth: 1280, maxHeight: 1280 });
  assert.deepEqual(lastCall('trimVideo'), ['trimVideo', 'file:///in.mp4', { startTime: 0, endTime: 10000 }]);
  const [, uri, opts] = lastCall('Video.compress');
  assert.equal(uri, 'file:///trimmed.mp4');
  assert.equal(opts.maxSize, 1280);
  assert.deepEqual(result, { outputUri: 'file:///out.mp4', trimmed: true, durationSec: 10 });
  assert.ok(calls.findIndex((c) => c[0] === 'trimVideo') < calls.findIndex((c) => c[0] === 'Video.compress'));
});

test('video: within the limit, trim policy does nothing', async () => {
  const result = await videoCompressor.compress('file:///in.mp4', null, { maxDurationSec: 30, onTooLong: 'trim' });
  assert.equal(lastCall('trimVideo'), undefined);
  assert.equal(lastCall('Video.compress')[1], 'file:///in.mp4');
  assert.deepEqual(result, { outputUri: 'file:///out.mp4', trimmed: false, durationSec: 12 });
});

test('video: trim without the toolkit installed fails with TRIM_UNAVAILABLE, nothing compressed', async () => {
  fake.toolkitInstalled = false;
  await assert.rejects(
    videoCompressor.compress('file:///in.mp4', null, { maxDurationSec: 10, onTooLong: 'trim' }),
    (e) => e.code === 'TRIM_UNAVAILABLE' && /npm install react-native-media-toolkit/.test(e.message)
  );
  assert.equal(lastCall('Video.compress'), undefined);
});

test('video: invalid options throw TypeError before probing', async () => {
  await assert.rejects(videoCompressor.compress('file:///in.mp4', null, { onTooLong: 'cut' }), TypeError);
  await assert.rejects(videoCompressor.compress('file:///in.mp4', null, { maxWidth: '1280' }), TypeError);
  assert.equal(lastCall('getVideoMetaData'), undefined);
});
