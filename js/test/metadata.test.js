'use strict';

// Metadata stripping: metadataStripper.js (browser, and copied into
// media-compressor-rn) on real JPEG/PNG/WebP/GIF files, and the Node
// compressors' default of removing metadata. Each stripped image must
// decode to exactly the same pixels as its source. Skipped without ffmpeg.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const MetadataStripper = require('../src/browser/metadataStripper');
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-compressor-metadata-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ffmpeg = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const tmpFile = (name, bytes) => {
  const p = path.join(tmp, name);
  if (bytes) fs.writeFileSync(p, bytes);
  return p;
};
// MD5 of the decoded frames, orientation not applied, so a stripped file
// can be compared pixel-for-pixel with its source.
const pixelsMd5 = (file) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-noautorotate', '-i', file, '-f', 'md5', '-']).toString().trim();
const formatTags = (file) =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file])).format.tags || {};

const GPS_TAG = Buffer.from([0x88, 0x25]); // GPSInfo IFD pointer, big-endian
const has = (bytes, needle) => Buffer.from(bytes).includes(typeof needle === 'string' ? Buffer.from(needle, 'latin1') : needle);

// A big-endian TIFF block: IFD0 with Orientation (optional) and a GPSInfo
// pointer to a GPS IFD holding GPSLatitudeRef = 'N'.
function exifTiff(orientation) {
  const entries = [];
  if (orientation) entries.push([0x0112, 3, 1, orientation << 16]);
  const ifd0Size = 2 + 12 * (entries.length + 1) + 4;
  entries.push([0x8825, 4, 1, 8 + ifd0Size]);
  const b = Buffer.alloc(8 + ifd0Size + 2 + 12 + 4);
  b.write('MM', 0, 'latin1');
  b.writeUInt16BE(42, 2);
  b.writeUInt32BE(8, 4);
  b.writeUInt16BE(entries.length, 8);
  entries.forEach(([tag, type, count, value], k) => {
    const o = 10 + 12 * k;
    b.writeUInt16BE(tag, o);
    b.writeUInt16BE(type, o + 2);
    b.writeUInt32BE(count, o + 4);
    b.writeUInt32BE(value >>> 0, o + 8);
  });
  const gps = 8 + ifd0Size;
  b.writeUInt16BE(1, gps);
  b.writeUInt16BE(0x0001, gps + 2);
  b.writeUInt16BE(2, gps + 4);
  b.writeUInt32BE(2, gps + 6);
  b.write('N\0', gps + 10, 'latin1');
  return b;
}

const jpegSegment = (marker, payload) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};

function pngChunks(bytes) {
  const out = [];
  for (let i = 8; i < bytes.length; ) {
    const len = bytes.readUInt32BE(i);
    out.push({ type: bytes.toString('latin1', i + 4, i + 8), data: bytes.subarray(i + 8, i + 8 + len), crc: bytes.readUInt32BE(i + 8 + len) });
    i += 12 + len;
  }
  return out;
}
const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
};

function riffChunks(bytes) {
  const out = [];
  for (let i = 12; i + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(i + 4);
    out.push({ fourcc: bytes.toString('latin1', i, i + 4), data: bytes.subarray(i + 8, i + 8 + size) });
    i += 8 + size + (size % 2);
  }
  return out;
}
const riffChunk = (fourcc, data) => {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};

test('JPEG: EXIF/GPS, XMP, IPTC, comments and trailing data go; orientation, ICC and pixels stay', { skip }, () => {
  const src = tmpFile('src.jpg');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=64x48', '-frames:v', '1', src]);
  const jpeg = fs.readFileSync(src);
  const tagged = Buffer.concat([
    jpeg.subarray(0, 2),
    jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifTiff(6)])),
    jpegSegment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS 37.77N</x:xmpmeta>', 'latin1')),
    jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01fake-profile', 'latin1')),
    jpegSegment(0xed, Buffer.from('Photoshop 3.0\0IPTC location', 'latin1')),
    jpegSegment(0xfe, Buffer.from('a comment', 'latin1')),
    jpeg.subarray(2),
    Buffer.from('appended gain map with its own EXIF GPS', 'latin1'),
  ]);
  const input = tmpFile('tagged.jpg', tagged);

  const result = MetadataStripper.strip(new Uint8Array(tagged));
  assert.equal(result.format, 'jpeg');
  assert.equal(result.stripped, true);
  assert.equal(result.orientation, 6);
  const out = Buffer.from(result.bytes);
  for (const gone of [GPS_TAG, 'xmpmeta', 'IPTC', 'a comment', 'gain map', 'Lavc']) assert.equal(has(out, gone), false, `still contains ${gone}`);
  assert.equal(has(out, 'ICC_PROFILE'), true);
  assert.equal(MetadataStripper.readTiffOrientation(out.subarray(out.indexOf('Exif\0\0', 0, 'latin1') + 6)), 6);
  assert.deepEqual([...out.subarray(-2)], [0xff, 0xd9]);
  assert.equal(pixelsMd5(tmpFile('stripped.jpg', out)), pixelsMd5(input));
});

test('JPEG without metadata or orientation: nothing to put back', { skip }, () => {
  const src = tmpFile('plain.jpg');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=32x32', '-frames:v', '1', src]);
  const result = MetadataStripper.strip(new Uint8Array(fs.readFileSync(src)));
  assert.equal(result.orientation, null);
  assert.equal(has(result.bytes, 'Exif'), false);
  assert.equal(pixelsMd5(tmpFile('plain-stripped.jpg', result.bytes)), pixelsMd5(src));
});

test('PNG: text, XMP, time and EXIF chunks go; orientation is rewritten before IDAT; CRCs valid', { skip }, () => {
  const src = tmpFile('src.png');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=64x48', '-frames:v', '1', src]);
  const png = fs.readFileSync(src);
  const chunks = pngChunks(png);
  const ihdrEnd = 8 + 12 + chunks[0].data.length;
  const tagged = Buffer.concat([
    png.subarray(0, ihdrEnd),
    pngChunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
    pngChunk('tEXt', Buffer.from('Comment\0taken at 37.77N', 'latin1')),
    pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta/>', 'latin1')),
    pngChunk('eXIf', exifTiff(6)),
    pngChunk('tIME', Buffer.from([0x07, 0xea, 12, 1, 10, 0, 0])),
    png.subarray(ihdrEnd),
  ]);
  const input = tmpFile('tagged.png', tagged);

  const result = MetadataStripper.strip(new Uint8Array(tagged));
  assert.equal(result.stripped, true);
  assert.equal(result.orientation, 6);
  const out = Buffer.from(result.bytes);
  const types = pngChunks(out).map((c) => c.type);
  for (const gone of ['tEXt', 'iTXt', 'tIME']) assert.equal(types.includes(gone), false, `still has ${gone}`);
  assert.ok(types.includes('gAMA'));
  assert.ok(types.indexOf('eXIf') < types.indexOf('IDAT'));
  const exif = pngChunks(out).find((c) => c.type === 'eXIf').data;
  assert.equal(has(exif, GPS_TAG), false);
  assert.equal(MetadataStripper.readTiffOrientation(exif), 6);
  for (const c of pngChunks(out)) assert.equal(c.crc, zlib.crc32(Buffer.concat([Buffer.from(c.type, 'latin1'), c.data])), `${c.type} CRC`);
  assert.equal(pixelsMd5(tmpFile('stripped.png', out)), pixelsMd5(input));
});

test('WebP: EXIF and XMP chunks go, flags and RIFF size are fixed, orientation kept', { skip }, () => {
  // A known-valid 1x1 lossless WebP (this ffmpeg build may lack a WebP encoder).
  const simple = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const vp8l = riffChunks(simple).find((c) => c.fourcc === 'VP8L').data;
  const vp8x = Buffer.from([0x08 | 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // EXIF + XMP flags, 1x1 canvas
  const body = Buffer.concat([
    riffChunk('VP8X', vp8x),
    riffChunk('VP8L', vp8l),
    riffChunk('EXIF', exifTiff(6)),
    riffChunk('XMP ', Buffer.from('<x:xmpmeta>GPS</x:xmpmeta>', 'latin1')),
  ]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  head.write('WEBP', 8, 'latin1');
  const tagged = Buffer.concat([head, body]);
  const input = tmpFile('tagged.webp', tagged);

  const result = MetadataStripper.strip(new Uint8Array(tagged));
  assert.equal(result.stripped, true);
  assert.equal(result.orientation, 6);
  const out = Buffer.from(result.bytes);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  const chunks = riffChunks(out);
  assert.deepEqual(chunks.map((c) => c.fourcc), ['VP8X', 'VP8L', 'EXIF']);
  assert.equal(chunks[0].data[0], 0x08); // EXIF flag only
  assert.equal(has(chunks[2].data, GPS_TAG), false);
  assert.equal(MetadataStripper.readTiffOrientation(chunks[2].data), 6);
  assert.equal(pixelsMd5(tmpFile('stripped.webp', out)), pixelsMd5(input));
});

test('GIF: comments and XMP go, looping and every frame stay', { skip }, () => {
  const src = tmpFile('src.gif');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=32x32:rate=5:duration=0.6', '-loop', '0', src]);
  const gif = fs.readFileSync(src);
  const netscape = gif.indexOf('NETSCAPE2.0', 0, 'latin1');
  assert.ok(netscape > 0, 'ffmpeg wrote a looping GIF');
  const insertAt = netscape - 3; // start of the application extension block
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 9]), Buffer.from('37.77N GP', 'latin1'), Buffer.from([0])]);
  const xmpPayload = Buffer.from('<x:xmpmeta/>', 'latin1');
  const xmp = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('XMP DataXMP', 'latin1'), Buffer.from([xmpPayload.length]), xmpPayload, Buffer.from([0])]);
  const tagged = Buffer.concat([gif.subarray(0, insertAt), comment, xmp, gif.subarray(insertAt)]);
  const input = tmpFile('tagged.gif', tagged);

  const result = MetadataStripper.strip(new Uint8Array(tagged));
  assert.equal(result.stripped, true);
  const out = Buffer.from(result.bytes);
  for (const gone of ['37.77N', 'XMP DataXMP']) assert.equal(has(out, gone), false, `still contains ${gone}`);
  assert.equal(has(out, 'NETSCAPE2.0'), true);
  assert.equal(pixelsMd5(tmpFile('stripped.gif', out)), pixelsMd5(input));
});

test('unsupported formats come back unchanged with stripped: false', () => {
  for (const bytes of [Buffer.from('....ftypheic....', 'latin1'), Buffer.from([1, 2, 3]), Buffer.alloc(0)]) {
    const result = MetadataStripper.strip(new Uint8Array(bytes));
    assert.equal(result.stripped, false);
    assert.equal(Buffer.compare(Buffer.from(result.bytes), bytes), 0);
  }
  // Truncated JPEG: unparseable, so reported rather than half-stripped.
  assert.equal(MetadataStripper.strip(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00, 0x45])).stripped, false);
});

test('Node image compressor: GPS EXIF is removed by default', { skip }, async () => {
  const src = tmpFile('gps-src.jpg');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=640x480', '-frames:v', '1', src]);
  const jpeg = fs.readFileSync(src);
  const input = tmpFile('gps.jpg', Buffer.concat([jpeg.subarray(0, 2), jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifTiff(null)])), jpeg.subarray(2)]));
  const info = await imageCompressor.probe(input);
  const result = await imageCompressor.compress(input, tmpFile('gps-out.webp'), info, { maxDim: 320 });
  assert.equal(result.metadataStripped, true);
  const out = fs.readFileSync(result.outputPath);
  assert.equal(has(out, 'Exif'), false);
  assert.equal(has(out, GPS_TAG), false);
});

test('Node video compressor: location and creation date removed by default, kept with stripMetadata false', { skip }, async () => {
  const input = tmpFile('gps.mp4');
  ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-metadata', 'location=+37.7749-122.4194/', '-metadata', 'creation_time=2026-12-01T10:00:00Z', input,
  ]);
  assert.ok(formatTags(input).location, 'fixture carries a location');
  const info = await videoCompressor.probe(input);

  const stripped = tmpFile('gps-stripped.mp4');
  const result = await videoCompressor.compress(input, stripped, info, { preset: 'ultrafast' });
  assert.equal(result.metadataStripped, true);
  const tags = formatTags(stripped);
  assert.equal(tags.location, undefined);
  assert.equal(tags.creation_time, undefined);

  const kept = tmpFile('gps-kept.mp4');
  const keptResult = await videoCompressor.compress(input, kept, info, { preset: 'ultrafast', stripMetadata: false });
  assert.equal(keptResult.metadataStripped, false);
  assert.equal(formatTags(kept).location, '+37.7749-122.4194/');

  const thumb = tmpFile('gps-thumb.jpg');
  await videoCompressor.extractThumbnail(input, thumb, info.durationSec);
  assert.equal(has(fs.readFileSync(thumb), 'Exif'), false);
});
