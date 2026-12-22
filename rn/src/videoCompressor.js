'use strict';

// rn/src/videoCompressor.js — React Native video compression via
// react-native-compressor's `Video` module, mirroring
// js/src/videoCompressor.js's shape (probe / compress / extractThumbnail).
//
// Verified against react-native-compressor@2.0.6's actual source
// (node_modules/react-native-compressor/src/{Video,utils}/index.tsx) —
// see rn/example, a scaffolded Expo app with the package installed for
// exactly this. getVideoMetaData and createVideoThumbnail are TOP-LEVEL
// exports of the package, not methods on Video — an earlier draft of this
// file called Video.getVideoMetaData(), which doesn't exist and would
// have thrown at runtime. Run on an Android 16 emulator (see
// CHANGELOG.md for what was checked); not yet run on iOS.
//
// v2.x rewrote this package on react-native-nitro-modules (a peer dep —
// see package.json) — don't loosen that peer range without re-checking
// this file against whatever API an older/newer version actually has.
//
// Interface deviation from js/src/videoCompressor.js: ffmpeg writes to an
// exact path you give it; Video.compress()/createVideoThumbnail() pick
// their own temp output location and hand back that URI instead, so
// compress()/extractThumbnail() here return { outputUri, ... } rather
// than writing to a caller-chosen path.

const { Video, getVideoMetaData, createVideoThumbnail } = require('react-native-compressor');
const {
  positiveNumberOrNull,
  resolveBox,
  hasDimensions,
  fittedLongEdge,
  resolveDurationOptions,
  resolveTrim,
} = require('./limits');

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.3gp', '.wmv', '.mpg', '.mpeg',
]);

/**
 * Probes a video via react-native-compressor's getVideoMetaData.
 * Returns { durationSec, width, height, videoCodec: null, hasAudio: null,
 * formatBytes }. videoCodec/hasAudio aren't available without ffmpeg
 * itself (which is the whole reason this backend exists instead) and are
 * left null rather than guessed.
 */
async function probe(uri) {
  const meta = await getVideoMetaData(uri);
  return {
    durationSec: meta.duration,
    width: meta.width,
    height: meta.height,
    videoCodec: null,
    hasAudio: null,
    formatBytes: meta.size != null ? meta.size : null,
  };
}

function trimUnavailableError(cause) {
  const error = new Error(
    "onTooLong: 'trim' needs react-native-media-toolkit (react-native-compressor can't trim): " +
      'npm install react-native-media-toolkit'
  );
  error.code = 'TRIM_UNAVAILABLE';
  if (cause) error.cause = cause;
  return error;
}

// react-native-media-toolkit is an optional peer dependency, only needed
// to trim. Required lazily, inside try, so apps that never trim don't
// need it installed: Metro treats a require inside a try block as an
// optional dependency (transformer.allowOptionalDependencies, on by
// default) rather than failing the bundle.
function loadMediaToolkit() {
  let mod;
  try {
    mod = require('react-native-media-toolkit');
  } catch (err) {
    throw trimUnavailableError(err);
  }
  const toolkit = (mod && (mod.MediaToolkit || mod.default)) || mod;
  if (!toolkit || typeof toolkit.trimVideo !== 'function') throw trimUnavailableError();
  return toolkit;
}

/**
 * Compresses inputUri via react-native-compressor.
 * opts: { maxWidth, maxHeight     fit inside this box (either may be
 *                                 omitted); never upscales
 *         maxSize                 longest-edge px, the library's own
 *                                 option; when combined with a box, the
 *                                 smaller result wins. With neither, the
 *                                 library default (640) applies.
 *         maxDurationSec          length limit in seconds
 *         onTooLong='reject'      'reject': throw an Error with
 *                                 code 'VIDEO_TOO_LONG' before any work;
 *                                 'trim': keep the first maxDurationSec
 *                                 (needs react-native-media-toolkit,
 *                                 else throws code 'TRIM_UNAVAILABLE')
 *         stripMetadata=true      drop the source's metadata (GPS
 *                                 location, creation date, camera) —
 *                                 react-native-compressor's
 *                                 preserveMetadata: false. The trim step
 *                                 drops it too.
 *         preserveMetadata        the library's own flag; if given, it
 *                                 overrides stripMetadata
 *         bitrate (bps), manual (bool), stripAudio (bool), onProgress (fn) }
 * probeInfo (from probe()) supplies duration and size; it's probed here
 * if omitted and a limit needs it.
 *
 * The box is applied to the size getVideoMetaData reports, which is the
 * stored size, before any rotation a phone records. A square box (the
 * usual case) is unaffected; a non-square box is measured against the
 * stored orientation.
 *
 * Trimming is a separate, passthrough (no re-encode) step before
 * compression: react-native-media-toolkit's trimVideo cuts [0,
 * maxDurationSec], then react-native-compressor encodes the result. The
 * trimmed intermediate file is left in the toolkit's temp location.
 *
 * Returns { outputUri, trimmed, durationSec, metadataStripped } —
 * durationSec is the trim point when trimmed, otherwise the source's (null
 * if never probed).
 */
async function compress(inputUri, probeInfo, opts = {}) {
  const box = resolveBox(opts, null);
  const maxSize = positiveNumberOrNull(opts.maxSize, 'maxSize');
  const { maxDurationSec } = resolveDurationOptions(opts);

  let info = probeInfo;
  const needsProbe = maxDurationSec != null || box.maxWidth != null || box.maxHeight != null;
  if (!info && needsProbe) info = await probe(inputUri);

  // Before any native work: a rejected video costs nothing.
  const trimToSec = info ? resolveTrim(info.durationSec, opts) : null;

  let sourceUri = inputUri;
  if (trimToSec != null) {
    const trimmed = await loadMediaToolkit().trimVideo(inputUri, {
      startTime: 0,
      endTime: Math.round(trimToSec * 1000),
    });
    sourceUri = trimmed.uri;
  }

  const nativeOpts = {
    compressionMethod: opts.manual ? 'manual' : 'auto',
  };
  const boxEdge = info && hasDimensions(info.width, info.height) ? fittedLongEdge(info.width, info.height, box) : null;
  const edges = [boxEdge, maxSize].filter((n) => n != null);
  if (edges.length) nativeOpts.maxSize = Math.min(...edges);
  if (opts.bitrate != null) nativeOpts.bitrate = opts.bitrate;
  if (opts.stripAudio != null) nativeOpts.stripAudio = opts.stripAudio;
  // The library keeps the source's metadata (GPS included) unless told not to.
  nativeOpts.preserveMetadata = opts.preserveMetadata != null ? Boolean(opts.preserveMetadata) : opts.stripMetadata === false;

  const outputUri = await Video.compress(sourceUri, nativeOpts, opts.onProgress);
  return {
    outputUri,
    trimmed: trimToSec != null,
    durationSec: trimToSec != null ? trimToSec : info ? info.durationSec : null,
    metadataStripped: !nativeOpts.preserveMetadata,
  };
}

/**
 * Poster-frame extraction via react-native-compressor's own
 * createVideoThumbnail — no separate thumbnail library needed (an earlier
 * draft of this file assumed one would be, and threw instead of guessing
 * a nonexistent API; createVideoThumbnail turned out to already exist).
 * durationSec/opts is accepted for interface parity with
 * js/src/videoCompressor.js's extractThumbnail(inputPath, thumbPath,
 * durationSec, opts) but there's no seek-position control here —
 * createVideoThumbnail always grabs its own frame, not one at a caller-
 * chosen offset.
 * Returns { outputUri, size, mime, width, height } — size/mime/width/
 * height come straight from createVideoThumbnail's result, which is more
 * than js/src's Node version returns (it returns nothing; the caller
 * already knows the path they requested).
 */
async function extractThumbnail(inputUri, durationSec, opts = {}) {
  const result = await createVideoThumbnail(inputUri, { quality: opts.quality });
  return {
    outputUri: result.path,
    size: result.size,
    mime: result.mime,
    width: result.width,
    height: result.height,
  };
}

module.exports = {
  VIDEO_EXTENSIONS,
  probe,
  compress,
  extractThumbnail,
};
