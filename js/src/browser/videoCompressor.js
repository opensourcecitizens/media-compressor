'use strict';

// lib/browser/videoCompressor.js — client-side video compression via
// ffmpeg.wasm. Unlike images (see imageCompressor.js), a browser has no
// native way to re-encode video — this is genuinely the same library the
// original (now-replaced) mp4video_ffmpeg_compression.js sketch reached
// for, done with the current API and sane settings this time (that sketch
// used `-crf 0`, which is *larger* than the source and often undecodable
// on iOS/Safari; see examplecompressbulk.js's header for the full
// writeup). ffmpeg itself isn't available as a native binary in a browser
// the way lib/videoCompressor.js (the Node bulk-import path) can shell out
// to it — this is the WASM build of the same encoder, run in a Worker.
//
// Real cost of that: ~30MB of WASM downloaded (once — cached across calls
// in this page's lifetime, not per file) and native-slow, single-threaded
// x264 encoding on the uploader's own device. That's why `probe()` below
// deliberately does NOT use ffmpeg.wasm at all — a native <video> element
// already gives duration/dimensions for free, so the 30s cap
// examplecompressbulk.js/importcompressedbulk.js enforce server-side can
// be checked, and a too-long upload rejected, *before* ever paying to load
// ffmpeg.wasm.
//
// CDN + global names below were confirmed against the live npm registry
// and unpkg's actual file listing while building this, not assumed from
// memory — @ffmpeg/ffmpeg's UMD build assigns `window.FFmpegWASM.FFmpeg`,
// @ffmpeg/util's assigns `window.FFmpegUtil.{fetchFile, toBlobURL}`. If
// you bump these versions, re-check both — UMD global names are not part
// of any semver contract.
//
// Plain <script src> global (window.BrowserVideoCompressor) — see
// mediaDetect.js's header for why there's no module system in this
// directory — plus module.exports = { BrowserVideoCompressor } for bundlers (see
// the bottom of this file).

(function (global) {
  // @ffmpeg/ffmpeg is pinned to 0.12.10 specifically, not just "whatever's
  // current" - this matters here. Its worker chunk (814.ffmpeg.js below)
  // tries `importScripts(coreURL)` first and falls back to a dynamic
  // `import(coreURL)` if that throws, which it always does inside a module
  // worker (spec behavior, confirmed via MDN - not origin-dependent, so
  // self-hosting these files instead of using a CDN would NOT avoid this).
  // In 0.12.11+ (checked up through 0.12.15) and in 0.12.7-0.12.9, that
  // fallback is bundled as webpack's auto-generated stub for an
  // unresolvable dynamic require - a dead function that unconditionally
  // throws `Error("Cannot find module '"+url+"'")` no matter what URL you
  // give it. That's the exact, literal source of a
  // "Cannot find module 'blob:...'" error from inside ffmpeg.load().
  // 0.12.10's build is the one confirmed (by diffing the actual fetched
  // chunk content, not assumed) to still bundle a real, working
  // `await import(r)` in that fallback path instead of the broken stub -
  // matches the @ffmpeg/core version already pinned below. Re-verify this
  // exact regression before bumping either version.
  const FFMPEG_JS_URL = 'https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js';
  const FFMPEG_UTIL_URL = 'https://unpkg.com/@ffmpeg/util@0.12.1/dist/umd/index.js';
  // Must be the `esm` build, not `umd`, despite everything else here being
  // UMD - confirmed by diffing both: dist/umd/ffmpeg-core.js is a plain
  // script (`var createFFmpegCore = ...`), zero `export` statements; only
  // dist/esm/ffmpeg-core.js ends with `export default createFFmpegCore`.
  // The worker's fallback loader (see 814.ffmpeg.js's note above) grabs
  // the core via a real dynamic `import(coreURL)`, which needs an actual
  // ES module - importing the UMD build "succeeds" (it's syntactically
  // valid JS either way) but yields an empty module namespace, so
  // `.default` comes back undefined and it throws
  // "failed to import ffmpeg-core.js". Matches what the worker's own code
  // does by default (it swaps "/umd/" for "/esm/" on its fallback URL
  // when no coreURL is given at all) - passing an explicit coreURL skips
  // that swap, so it has to be pre-pointed at esm here instead.
  const FFMPEG_CORE_BASE = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm';
  // Worker chunk id (814) is webpack's internal numeric chunk id, not part
  // of any semver contract, but has been stable across every 0.12.x build
  // checked while diagnosing this. See getFfmpeg() below for why this
  // needs to be loaded as a blob: URL (classWorkerURL) at all - separate
  // issue (cross-origin Worker construction) from the one above.
  const FFMPEG_WORKER_URL = 'https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js';

  function loadScriptOnce(src, type) {
    return new Promise((resolve, reject) => {
      // NOTE: do not set window.exports (or window.module) here. Both
      // @ffmpeg/ffmpeg's and @ffmpeg/util's UMD builds branch on
      // `typeof exports === "object"` to decide whether they're in a
      // CommonJS environment; in a plain <script src> browser load that's
      // "undefined", so they correctly fall through to assigning the
      // global (window.FFmpegWASM / window.FFmpegUtil). Pre-defining
      // window.exports = {} makes that check true and diverts them into
      // setting window.exports.FFmpegWASM / .FFmpegUtil instead — the
      // exact cause of "Cannot read properties of undefined (reading
      // 'FFmpeg')" a few lines below. Don't reintroduce it.
      //
      // Also don't load either file as `<script type="module">` — both
      // are plain UMD bundles (verified against the actual published
      // files, not ES modules with `export` statements), so a module
      // script tag changes how they're parsed/executed for no benefit.
      const existing = document.querySelector(`script[data-ffmpeg-loader="${src}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error(`failed to load ${src}`)));
        return;
      }
      const el = document.createElement('script');
      el.src = src;
      if(type != null) el.type = type;
      el.setAttribute('data-ffmpeg-loader', src);
      el.onload = () => resolve();
      el.onerror = () => reject(new Error(`failed to load ${src}`));
      document.head.appendChild(el);
    });
  }

  // Loaded (or in-flight) at most once per page load, not once per file -
  // this is the ~30MB-download cost, paid once regardless of how many
  // videos get compressed in this session.
  let ffmpegPromise = null;

  function getFfmpeg() {
    if (!ffmpegPromise) {
      ffmpegPromise = (async () => {
        if (!global.FFmpegWASM) await loadScriptOnce(FFMPEG_JS_URL);
        if (!global.FFmpegUtil) await loadScriptOnce(FFMPEG_UTIL_URL);
        const FFmpeg = global.FFmpegWASM.FFmpeg;
        const toBlobURL = global.FFmpegUtil.toBlobURL;
        const ffmpeg = new FFmpeg();
        await ffmpeg.load({
          coreURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
          wasmURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
          classWorkerURL: await toBlobURL(FFMPEG_WORKER_URL, 'text/javascript'),
        });
        //console.log('getFfmpeg ... loaded ffmpeg',ffmpeg);
        return ffmpeg;
      })().catch((err) => {
        console.error(err);
        ffmpegPromise = null; // let a retry actually retry instead of replaying the same failure forever
        throw err;
      });
    }
    return ffmpegPromise;
  }

  /**
   * Reads duration + dimensions via a native <video> element's metadata -
   * zero ffmpeg cost. Rejects on a corrupt/unsupported file rather than
   * hanging; always revokes its object URL.
   * Resolves { durationSec, width, height }.
   */
  function probe(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const videoEl = document.createElement('video');
      videoEl.preload = 'metadata';
      videoEl.muted = true;

      const cleanup = () => URL.revokeObjectURL(url);

      videoEl.onloadedmetadata = () => {
        const duration = videoEl.duration;
        cleanup();
        if (!Number.isFinite(duration)) {
          reject(new Error('could not determine duration (no metadata reported)'));
        } else {
          resolve({ durationSec: duration, width: videoEl.videoWidth, height: videoEl.videoHeight });
        }
      };
      videoEl.onerror = () => {
        cleanup();
        reject(new Error('could not read video metadata (corrupt or unsupported file)'));
      };
      videoEl.src = url;
    });
  }

  const ON_TOO_LONG = ['reject', 'trim'];

  function positiveNumberOrNull(value, name) {
    if (value == null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new TypeError(name + ' must be a positive number, got ' + JSON.stringify(value));
    }
    return value;
  }

  function tooLongError(durationSec, maxDurationSec) {
    const error = new Error('video is ' + durationSec.toFixed(1) + 's, over the ' + maxDurationSec + 's limit');
    error.code = 'VIDEO_TOO_LONG';
    error.durationSec = durationSec;
    error.maxDurationSec = maxDurationSec;
    return error;
  }

  // Same rules as the Node videoCompressor.js's resolveTrim: returns the
  // seconds to trim to, null to keep everything, or throws VIDEO_TOO_LONG.
  function resolveTrim(probeInfo, opts) {
    const maxDurationSec = positiveNumberOrNull(opts.maxDurationSec, 'maxDurationSec');
    const onTooLong = opts.onTooLong || 'reject';
    if (ON_TOO_LONG.indexOf(onTooLong) === -1) {
      throw new TypeError('onTooLong must be one of ' + ON_TOO_LONG.join(', ') + ', got ' + JSON.stringify(onTooLong));
    }
    if (maxDurationSec == null || !(probeInfo.durationSec > maxDurationSec)) return null;
    if (onTooLong === 'reject') throw tooLongError(probeInfo.durationSec, maxDurationSec);
    return maxDurationSec;
  }

  // Fit-inside-a-box downscale, same filter as the Node videoCompressor.js:
  // never upscales, keeps the aspect ratio, even dimensions for libx264.
  function scaleFilter(maxWidth, maxHeight) {
    if (maxWidth == null && maxHeight == null) return null;
    const w = maxWidth != null ? 'min(iw,' + Math.floor(maxWidth) + ')' : 'iw';
    const h = maxHeight != null ? 'min(ih,' + Math.floor(maxHeight) + ')' : 'ih';
    return "scale='" + w + "':'" + h + "':force_original_aspect_ratio=decrease:force_divisible_by=2";
  }

  function exceedsBox(probeInfo, maxWidth, maxHeight) {
    return (maxWidth != null && probeInfo.width > maxWidth) || (maxHeight != null && probeInfo.height > maxHeight);
  }

  function guessInputExt(file) {
    const m = /\.[a-z0-9]+$/i.exec(file.name || '');
    return m ? m[0] : '.mp4';
  }

  /**
   * Re-encodes `file` to mp4 (libx264/aac, faststart) via ffmpeg.wasm.
   * Mirrors lib/videoCompressor.js's flags (crf/faststart/pix_fmt) with a
   * faster default preset — WASM x264 is far slower than the native
   * binary that library shells out to, and this runs on the uploader's
   * own device/tab rather than a bulk-import server that can afford to
   * wait. `-c:a aac` is always included regardless of whether the source
   * has audio — verified against real ffmpeg (not assumed): encoding a
   * silent input with `-c:a aac` present exits 0 and simply produces no
   * audio stream, it does not error.
   *
   * probeInfo: from probe() above. Optional: probed here if omitted and
   * a size or length limit needs it.
   * opts: { crf=23, preset='veryfast', onLog(message),
   *         maxWidth, maxHeight     fit inside this box (either may be
   *                                 omitted); never upscales
   *         maxDurationSec          length limit in seconds
   *         onTooLong='reject'      'reject': throw an Error with
   *                                 code 'VIDEO_TOO_LONG' — checked before
   *                                 ffmpeg.wasm is loaded; 'trim': keep the
   *                                 first maxDurationSec
   *         stripMetadata=true      drop container metadata (GPS location,
   *                                 creation date, camera, chapters). When
   *                                 the original is returned because the
   *                                 encode wasn't smaller, it's re-packaged
   *                                 (stream copy, no re-encode) without its
   *                                 metadata. false keeps whatever ffmpeg
   *                                 copies by default. }
   * Returns { blob, mime, width, height, skipped, reason, trimmed,
   * durationSec, metadataStripped } — blob through reason match
   * imageCompressor.js's compress(), so callers don't need to branch on
   * media kind to read the result.
   */
  async function compress(file, probeInfo, opts) {
    opts = opts || {};
    const maxWidth = positiveNumberOrNull(opts.maxWidth, 'maxWidth');
    const maxHeight = positiveNumberOrNull(opts.maxHeight, 'maxHeight');
    const needsProbe = opts.maxDurationSec != null || maxWidth != null || maxHeight != null;
    if (!probeInfo && needsProbe) probeInfo = await probe(file);
    // Before getFfmpeg(): a rejected video never pays for the ~30MB download.
    const trimToSec = probeInfo ? resolveTrim(probeInfo, opts) : null;
    const resized = Boolean(probeInfo) && exceedsBox(probeInfo, maxWidth, maxHeight);

    const stripMetadata = opts.stripMetadata !== false;
    const metadataArgs = stripMetadata ? ['-map_metadata', '-1', '-map_chapters', '-1'] : [];

    const ffmpeg = await getFfmpeg();
    const fetchFile = global.FFmpegUtil.fetchFile;
    let removeLogListener = null;
    if (opts.onLog) {
      const handler = ({ message }) => opts.onLog(message);
      ffmpeg.on('log', handler);
      removeLogListener = () => ffmpeg.off('log', handler);
    }

    const inputName = 'input' + guessInputExt(file);
    const outputName = 'output.mp4';
    const remuxName = 'stripped' + guessInputExt(file);

    try {
      await ffmpeg.writeFile(inputName, await fetchFile(file));

      const args = ['-i', inputName].concat(metadataArgs);
      const filter = scaleFilter(maxWidth, maxHeight);
      if (filter) args.push('-vf', filter);
      // Output-side -t: ffmpeg stops encoding at this point.
      if (trimToSec != null) args.push('-t', String(trimToSec));
      args.push(
        '-c:v', 'libx264',
        '-preset', opts.preset || 'veryfast',
        '-crf', String(opts.crf != null ? opts.crf : 23),
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
        outputName
      );

      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) throw new Error(`ffmpeg.wasm exited ${exitCode} — see console for the log if opts.onLog wasn't set`);

      const data = await ffmpeg.readFile(outputName);
      const compressedBlob = new Blob([data.buffer], { type: 'video/mp4' });

      // Never ship a file bigger than the source — same rule
      // imageCompressor.js applies. Only when the source itself is
      // acceptable, though: if it had to be resized or trimmed, returning
      // it would break the caller's limits, so the encode wins even if
      // bigger. Returned in the same shape as imageCompressor.js's
      // compress() ({ blob, mime, width, height, skipped, reason }) rather
      // than a bare Blob, so callers can treat either media kind identically.
      const mustReencode = resized || trimToSec != null;
      if (!mustReencode && compressedBlob.size >= file.size) {
        let blob = file;
        if (stripMetadata) {
          const remuxExit = await ffmpeg.exec(['-i', inputName].concat(metadataArgs, ['-c', 'copy', remuxName]));
          if (remuxExit !== 0) throw new Error(`ffmpeg.wasm exited ${remuxExit} removing metadata from the original`);
          blob = new Blob([(await ffmpeg.readFile(remuxName)).buffer], { type: file.type || 'video/mp4' });
        }
        return {
          blob: blob,
          mime: file.type || null,
          width: probeInfo && probeInfo.width,
          height: probeInfo && probeInfo.height,
          skipped: true,
          reason: 'compressed-not-smaller',
          trimmed: false,
          durationSec: probeInfo ? probeInfo.durationSec : null,
          metadataStripped: stripMetadata,
        };
      }
      // Report the output's real size/length (scaling and trimming change
      // both), read the same cheap way as probe(); fall back to estimates.
      const outInfo = await probe(compressedBlob).catch(() => null);
      return {
        blob: compressedBlob,
        mime: 'video/mp4',
        width: outInfo ? outInfo.width : probeInfo && probeInfo.width,
        height: outInfo ? outInfo.height : probeInfo && probeInfo.height,
        skipped: false,
        reason: null,
        trimmed: trimToSec != null,
        durationSec: outInfo ? outInfo.durationSec : trimToSec != null ? trimToSec : probeInfo ? probeInfo.durationSec : null,
        metadataStripped: stripMetadata,
      };
    } finally {
      if (removeLogListener) removeLogListener();
      // Best-effort cleanup of ffmpeg's virtual FS — a failure to delete
      // (e.g. writeFile itself never succeeded) shouldn't mask the real
      // error from the try block above.
      await ffmpeg.deleteFile(inputName).catch(() => {});
      await ffmpeg.deleteFile(outputName).catch(() => {});
      await ffmpeg.deleteFile(remuxName).catch(() => {});
    }
  }

  const BrowserVideoCompressor = { probe: probe, compress: compress };
  global.BrowserVideoCompressor = BrowserVideoCompressor;

  // Also exported via module.exports, as { BrowserVideoCompressor }, for
  // bundler-based code — same reasoning as mediaDetect.js's export. A
  // no-op when loaded as a plain <script src>.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BrowserVideoCompressor: BrowserVideoCompressor };
  }
})(typeof window !== 'undefined' ? window : this);
