'use strict';

// rn/src/imageCompressor.js — React Native image compression via
// react-native-compressor's `Image.compress`, mirroring
// js/src/imageCompressor.js's shape (probe / compress / extractThumbnail)
// so callers can treat the Node, browser, and RN compressors the same way.
//
// Verified against react-native-compressor@2.0.6's actual source
// (node_modules/react-native-compressor/src/{Image,utils}/index.tsx) —
// see rn/example, an Expo app with the package installed. Run on an
// Android 16 emulator (see CHANGELOG.md for what was checked); not yet
// run on iOS.
//
// v2.x rewrote this package on react-native-nitro-modules (a peer dep —
// see package.json) — older 1.x releases used a different native-module
// architecture entirely. Don't loosen the peer dependency range without
// re-checking this file against whatever API that version actually has.
//
// Interface deviation from js/src/imageCompressor.js: ffmpeg writes to an
// exact path you give it; react-native-compressor's Image.compress picks
// its own temp location and hands back that URI instead. So compress()/
// extractThumbnail() here return { outputUri } rather than writing to a
// caller-chosen path — move/copy the result yourself (e.g. via
// react-native-fs or expo-file-system) if you need it at a specific
// location.

const { Image, getImageMetaData } = require('react-native-compressor');
const { resolveBox, hasDimensions, fittedLongEdge } = require('./limits');
const { resolveFileSystem, stripFile } = require('./stripMetadata');

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff']);

/**
 * Probes an image via react-native-compressor's getImageMetaData, which
 * reads real EXIF — unlike React Native core's Image.getSize (dimensions
 * only), this also gives file size and raw EXIF, so formatBytes doesn't
 * have to be left null the way js/browser's RN gap analysis first assumed.
 * codec/isAnimated still aren't available without decoding the file, and
 * are left null rather than guessed.
 */
async function probe(uri) {
  const meta = await getImageMetaData(uri);
  return {
    width: meta.ImageWidth,
    height: meta.ImageHeight,
    codec: null,
    isAnimated: null,
    formatBytes: meta.size != null ? meta.size : null,
    orientation: meta.Orientation,
  };
}

const DEFAULT_MAX_DIM = 1920;

// EXIF orientations 5-8 are quarter turns: the image is displayed with
// width and height swapped relative to how its pixels are stored.
function isQuarterTurn(orientation) {
  const n = parseInt(orientation, 10);
  return n >= 5 && n <= 8;
}

/**
 * Compresses inputUri via react-native-compressor's manual mode.
 * opts: { quality (0-100, like the Node path — converted to this
 *         library's native 0-1 scale below),
 *         output ('jpg'|'png' — no 'webp' support here, unlike ffmpeg),
 *         maxWidth, maxHeight   fit inside this box (either may be
 *                               omitted), as displayed (EXIF orientation
 *                               applied); never upscales
 *         maxDim                shorthand for both; maxWidth/maxHeight win.
 *                               With none of the three: 1920 x 1920.
 *         stripMetadata=true    remove EXIF (incl. GPS), XMP and comments
 *                               from the output; orientation and colour
 *                               profile are kept. Needs file access: see
 *                               stripMetadata.js. false leaves the EXIF
 *                               react-native-compressor copies from the
 *                               source, GPS included.
 *         fileSystem            { readBytes(uri), writeBytes(uri, bytes) },
 *                               used instead of expo-file-system }
 * probeInfo (from probe()) supplies the source size; it's probed here if
 * omitted. Without a readable size (no EXIF dimensions), the box's
 * smaller side is passed to the library as before, which can upscale.
 * Returns { outputUri, metadataStripped }.
 */
async function compress(inputUri, probeInfo, opts = {}) {
  const box = resolveBox(opts, DEFAULT_MAX_DIM);
  const stripMetadata = opts.stripMetadata !== false;
  // Before any native work: no file access means no compression, rather
  // than an output that still carries the source's GPS.
  const fileSystem = stripMetadata ? resolveFileSystem(opts) : null;

  let info = probeInfo;
  if (!info || !hasDimensions(info.width, info.height)) {
    info = await probe(inputUri).catch(() => null);
  }

  let longEdge;
  if (info && hasDimensions(info.width, info.height)) {
    const turned = isQuarterTurn(info.orientation);
    longEdge = fittedLongEdge(turned ? info.height : info.width, turned ? info.width : info.height, box);
  } else {
    longEdge = Math.min(...[box.maxWidth, box.maxHeight].filter((n) => n != null));
  }

  // The library sets the long side to exactly maxWidth (landscape) or
  // maxHeight (portrait/square), so passing the fitted long edge as both
  // gives the right size either way round, and no upscale.
  const outputUri = await Image.compress(inputUri, {
    compressionMethod: 'manual',
    maxWidth: longEdge,
    maxHeight: longEdge,
    quality: (opts.quality != null ? opts.quality : 80) / 100,
    output: opts.output || 'jpg',
  });
  const metadataStripped = stripMetadata ? await stripFile(outputUri, fileSystem) : false;
  return { outputUri, metadataStripped };
}

/**
 * Same encode path as compress(), defaulting to a thumbnail-sized max
 * dimension and lower quality — a feed-thumbnail-sized variant rather
 * than a distinct code path, matching js/src/imageCompressor.js.
 */
async function extractThumbnail(inputUri, probeInfo, opts = {}) {
  return compress(inputUri, probeInfo, {
    maxDim: opts.maxDim || 320,
    maxWidth: opts.maxWidth,
    maxHeight: opts.maxHeight,
    quality: opts.quality != null ? opts.quality : 60,
    output: opts.output,
    stripMetadata: opts.stripMetadata,
    fileSystem: opts.fileSystem,
  });
}

module.exports = {
  IMAGE_EXTENSIONS,
  probe,
  compress,
  extractThumbnail,
};
