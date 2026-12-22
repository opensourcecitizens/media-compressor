'use strict';

// lib/browser/imageCompressor.js — client-side image compression via the
// Canvas API. Deliberately not ffmpeg.wasm: unlike video, a browser has a
// real, zero-dependency way to re-encode a still image (draw it to a
// <canvas>, read it back with toBlob) — no ~30MB WASM download needed just
// for images. This mirrors lib/imageCompressor.js's (the Node bulk-import
// path's) goals — downscale-only, WebP preferred with a safe fallback,
// never ship a file bigger than the source — using browser-native APIs
// instead of shelling out to a native ffmpeg binary, which isn't available
// in a browser at all.
//
// What's NOT attempted here, on purpose:
//   - Animated GIF/WebP: Canvas's drawImage only ever grabs a single
//     frame. Re-encoding an animated source through this path would
//     silently flatten it to a still image — the exact failure mode
//     lib/imageCompressor.js's Node-side codec selection (picking `gif` as
//     a fallback specifically because it preserves animation) was built
//     to avoid. So any GIF or WebP input is skipped untouched here rather
//     than risk destroying an animation this code can't detect frame
//     count for cheaply. compress() reports `skipped: true` with a reason
//     so callers can tell "not compressed" apart from "failed".
//
// Metadata (EXIF incl. GPS location, XMP, comments) is stripped by default
// (opts.stripMetadata, default true). A re-encoded image has none: the
// Canvas drawImage/toBlob round-trip drops it by construction. Whenever
// the original file is returned instead (animated or WebP source, decode
// failure, or re-encoding didn't make it smaller), it goes through
// metadataStripper.js first, which removes metadata from JPEG/PNG/WebP/GIF
// bytes without re-encoding. Other formats (e.g. HEIC, which most browsers
// can't decode) come back unchanged, with `metadataStripped: false`.
//
// Plain <script src> global (window.BrowserImageCompressor) — see
// mediaDetect.js's header for why there's no module system in this
// directory — plus module.exports = { BrowserImageCompressor } for bundlers (see
// the bottom of this file). Needs metadataStripper.js: load it with its own
// <script> tag before this one; bundlers pick it up from the require below.

(function (global) {
  let Stripper = global.MetadataStripper;
  if (!Stripper && typeof require === 'function') {
    try {
      Stripper = require('./metadataStripper');
    } catch (err) {
      // reported by compress() if stripping is needed
    }
  }

  const SKIP_MIME_TYPES = { 'image/gif': true, 'image/webp': true };

  const DEFAULT_MAX_DIM = 1920;

  function positiveNumberOrNull(value, name) {
    if (value == null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new TypeError(name + ' must be a positive number, got ' + JSON.stringify(value));
    }
    return value;
  }

  // The box the output must fit inside. maxWidth/maxHeight set each side;
  // maxDim is shorthand for both and fills in whichever side isn't given.
  // With none of the three given, both sides default to 1920.
  function resolveBox(opts) {
    const maxWidth = positiveNumberOrNull(opts.maxWidth, 'maxWidth');
    const maxHeight = positiveNumberOrNull(opts.maxHeight, 'maxHeight');
    let maxDim = positiveNumberOrNull(opts.maxDim, 'maxDim');
    if (maxDim == null && maxWidth == null && maxHeight == null) maxDim = DEFAULT_MAX_DIM;
    return {
      maxWidth: maxWidth != null ? maxWidth : maxDim,
      maxHeight: maxHeight != null ? maxHeight : maxDim,
    };
  }

  // Fit width x height inside the box; never upscales, keeps the aspect ratio.
  function scaleDimensions(width, height, box) {
    const scale = Math.min(
      1,
      box.maxWidth != null ? box.maxWidth / width : 1,
      box.maxHeight != null ? box.maxHeight / height : 1
    );
    if (scale >= 1) return { width, height };
    return {
      width: Math.max(1, Math.floor(width * scale)),
      height: Math.max(1, Math.floor(height * scale)),
    };
  }

  function loadBitmap(file) {
    // createImageBitmap decodes off the main thread and works directly
    // from a Blob in every current browser; fall back to the classic
    // <img> + object URL dance only if it's unavailable.
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file);
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('could not decode image'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(`canvas.toBlob produced no data for ${mime}`))),
        mime,
        quality
      );
    });
  }

  /**
   * Encodes `canvas` preferring WebP, falling back to JPEG if the browser
   * doesn't actually support WebP output. Some browsers accept the mime
   * string without complaint but silently hand back a PNG anyway — that's
   * detected by checking the returned blob's real .type, not just trusting
   * the request. Others reject/produce no blob at all for an unsupported
   * type rather than substituting one — canvasToBlob rejects in that case,
   * so the webp attempt is wrapped rather than left to propagate, or an
   * unsupported browser would throw here instead of falling back to jpeg.
   */
  async function encodeCanvas(canvas, quality) {
    try {
      const webp = await canvasToBlob(canvas, 'image/webp', quality);
      if (webp.type === 'image/webp') return { blob: webp, mime: 'image/webp' };
    } catch (err) {
      // fall through to jpeg below
    }
    const jpeg = await canvasToBlob(canvas, 'image/jpeg', quality);
    return { blob: jpeg, mime: 'image/jpeg' };
  }

  /**
   * Compresses an image File/Blob. Returns:
   *   { blob, mime, width, height, skipped, reason, metadataStripped }
   * `skipped: true` (blob is the original's bytes, mime its detected type)
   * means "not re-encoded" — an animated source, a decode failure, or a
   * case where compression didn't actually save anything — not a thrown
   * error; callers upload `blob` either way. With stripMetadata (the
   * default) those bytes have had their metadata removed; check
   * `metadataStripped` — false for formats metadataStripper.js can't
   * clean (e.g. HEIC), whose metadata, GPS included, is still there.
   *
   * opts: { quality=0.8 (Canvas toBlob's native 0–1 scale, not the Node
   *         lib's 0–100 -q:v scale — deliberately not translated, so this
   *         reads like ordinary Canvas API code),
   *         maxWidth, maxHeight   fit inside this box (either may be omitted)
   *         maxDim                shorthand for both; maxWidth/maxHeight win.
   *                               With none of the three: 1920 x 1920.
   *         stripMetadata=true    remove EXIF (incl. GPS), XMP and
   *                               comments; orientation and colour profile
   *                               are kept. false returns an untouched
   *                               original as-is (a re-encoded image has
   *                               no metadata either way). }
   * Never upscales; keeps the aspect ratio.
   */
  async function compress(file, opts) {
    opts = opts || {};
    const quality = opts.quality != null ? opts.quality : 0.8;
    const box = resolveBox(opts);
    const stripMetadata = opts.stripMetadata !== false;
    if (stripMetadata && !Stripper) {
      const error = new Error('metadataStripper.js is not loaded: add <script src=".../metadataStripper.js"> before imageCompressor.js, or pass stripMetadata: false');
      error.code = 'METADATA_STRIPPER_MISSING';
      throw error;
    }

    const detected = await global.MediaDetect.detectFile(file);
    const mime = detected.mime || file.type || null;

    // The original file, metadata removed unless stripMetadata is false.
    async function original() {
      if (!stripMetadata) return { blob: file, metadataStripped: false };
      const result = Stripper.strip(new Uint8Array(await file.arrayBuffer()));
      if (!result.stripped) return { blob: file, metadataStripped: false };
      return { blob: new Blob([result.bytes], { type: mime || file.type || '' }), metadataStripped: true };
    }

    if (mime && SKIP_MIME_TYPES[mime]) {
      const kept = await original();
      return { blob: kept.blob, mime: mime, width: null, height: null, skipped: true, reason: 'animated-source-not-recompressed', metadataStripped: kept.metadataStripped };
    }

    let bitmap;
    try {
      bitmap = await loadBitmap(file);
    } catch (err) {
      const kept = await original();
      return { blob: kept.blob, mime: mime, width: null, height: null, skipped: true, reason: `decode-failed: ${err.message}`, metadataStripped: kept.metadataStripped };
    }

    // ImageBitmap only ever has .width/.height; the <img> fallback path's
    // HTMLImageElement has both, but .naturalWidth/.naturalHeight is the
    // platform-correct property for its actual decoded size (.width can
    // reflect CSS/layout, not that this element is ever attached to the
    // DOM here, but naturalWidth is unambiguous regardless).
    const sourceWidth = bitmap.naturalWidth != null ? bitmap.naturalWidth : bitmap.width;
    const sourceHeight = bitmap.naturalHeight != null ? bitmap.naturalHeight : bitmap.height;
    const { width, height } = scaleDimensions(sourceWidth, sourceHeight, box);
    const resized = width !== sourceWidth || height !== sourceHeight;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    if (bitmap.close) bitmap.close(); // release ImageBitmap decode memory promptly

    const encoded = await encodeCanvas(canvas, quality);

    // Keeping the original is only an option when it already fits the box;
    // a resized result is returned even if it's bigger, since the original
    // would break the caller's size limit.
    if (!resized && encoded.blob.size >= file.size) {
      const kept = await original();
      if (encoded.blob.size >= kept.blob.size) {
        return { blob: kept.blob, mime: mime, width: sourceWidth, height: sourceHeight, skipped: true, reason: 'compressed-not-smaller', metadataStripped: kept.metadataStripped };
      }
    }

    return { blob: encoded.blob, mime: encoded.mime, width: width, height: height, skipped: false, reason: null, metadataStripped: true };
  }

  const BrowserImageCompressor = { compress: compress };
  global.BrowserImageCompressor = BrowserImageCompressor;

  // Also exported via module.exports, as { BrowserImageCompressor }, for
  // bundler-based code — same reasoning as mediaDetect.js's export. A
  // no-op when loaded as a plain <script src>.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BrowserImageCompressor: BrowserImageCompressor };
  }
})(typeof window !== 'undefined' ? window : this);
