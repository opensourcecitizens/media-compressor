'use strict';

// rn/src/limits.js — size-box and duration rules shared by
// imageCompressor.js and videoCompressor.js. Plain JS with no
// react-native imports, so it runs (and is tested) under plain Node.
//
// Same option names and semantics as js/src: maxWidth/maxHeight are a box
// the output must fit inside (never upscaled, aspect ratio kept), maxDim
// is image shorthand for both sides, and maxDurationSec + onTooLong
// ('reject' | 'trim') limit video length.
//
// react-native-compressor has no box of its own: its image resize forces
// the long side to exactly maxWidth (landscape) or maxHeight (otherwise),
// even upscaling, and its video resize takes a single longest-edge
// maxSize. So the box is turned into one target long edge here, which
// both native resizers apply correctly whichever way round the media is.

const ON_TOO_LONG = ['reject', 'trim'];

function positiveNumberOrNull(value, name) {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive number, got ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * The box from opts. maxWidth/maxHeight set each side; maxDim fills in
 * whichever side isn't given. With none of the three given, both sides
 * are `defaultDim` (null = unbounded). A side left null is unbounded.
 */
function resolveBox(opts, defaultDim) {
  const maxWidth = positiveNumberOrNull(opts.maxWidth, 'maxWidth');
  const maxHeight = positiveNumberOrNull(opts.maxHeight, 'maxHeight');
  let maxDim = positiveNumberOrNull(opts.maxDim, 'maxDim');
  if (maxDim == null && maxWidth == null && maxHeight == null) maxDim = defaultDim != null ? defaultDim : null;
  return {
    maxWidth: maxWidth != null ? maxWidth : maxDim,
    maxHeight: maxHeight != null ? maxHeight : maxDim,
  };
}

function hasDimensions(width, height) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

/**
 * Longest edge, in px, of width x height after fitting it inside `box`
 * (never larger than the source's own longest edge). Returns null when the
 * box is unbounded on both sides.
 */
function fittedLongEdge(width, height, box) {
  if (box.maxWidth == null && box.maxHeight == null) return null;
  const scale = Math.min(
    1,
    box.maxWidth != null ? box.maxWidth / width : 1,
    box.maxHeight != null ? box.maxHeight / height : 1
  );
  return Math.max(1, Math.floor(Math.max(width, height) * scale));
}

function tooLongError(durationSec, maxDurationSec) {
  const error = new Error(`video is ${durationSec.toFixed(1)}s, over the ${maxDurationSec}s limit`);
  error.code = 'VIDEO_TOO_LONG';
  error.durationSec = durationSec;
  error.maxDurationSec = maxDurationSec;
  return error;
}

/** Validates opts.maxDurationSec / opts.onTooLong; returns both. */
function resolveDurationOptions(opts) {
  const maxDurationSec = positiveNumberOrNull(opts.maxDurationSec, 'maxDurationSec');
  const onTooLong = opts.onTooLong || 'reject';
  if (!ON_TOO_LONG.includes(onTooLong)) {
    throw new TypeError(`onTooLong must be one of ${ON_TOO_LONG.join(', ')}, got ${JSON.stringify(onTooLong)}`);
  }
  return { maxDurationSec, onTooLong };
}

/**
 * Seconds to trim to, or null to keep the whole video. Throws
 * VIDEO_TOO_LONG when over the limit and the policy is 'reject'.
 */
function resolveTrim(durationSec, opts) {
  const { maxDurationSec, onTooLong } = resolveDurationOptions(opts);
  if (maxDurationSec == null || !(durationSec > maxDurationSec)) return null;
  if (onTooLong === 'reject') throw tooLongError(durationSec, maxDurationSec);
  return maxDurationSec;
}

module.exports = {
  ON_TOO_LONG,
  positiveNumberOrNull,
  resolveBox,
  hasDimensions,
  fittedLongEdge,
  resolveDurationOptions,
  resolveTrim,
  tooLongError,
};
