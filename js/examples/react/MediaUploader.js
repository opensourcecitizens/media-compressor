'use strict';

// examples/react/MediaUploader.js — EXAMPLE code, see MediaViewer.js's
// header. Pick an image/video, compress it in the browser, persist it
// through `uploadMedia`, report the CID. React port of
// ../html/uploadipfs_compression.html:
//   1. detect the real type from the file's bytes (MediaDetect)
//   2. videos: probe duration via a native <video>, reject anything over
//      `maxVideoDurationSec` before ffmpeg.wasm is ever loaded
//   3. compress (Canvas for images, ffmpeg.wasm for video)
//   4. upload via `uploadMedia` — see fetchers.js for
//      createWsUploader/createHttpUploader
//
// Same conventions as MediaViewer.js: no JSX, no "use client", no built-in
// knowledge of ws/http/IPFS (upload goes through the `uploadMedia` prop,
// preview through MediaViewer's `fetchMedia` prop), and the compressors
// come from the media-compressor-js package itself.
//
// media-compressor/browser/{imageCompressor,videoCompressor} export
// { BrowserImageCompressor } / { BrowserVideoCompressor } via
// module.exports (and also set the window globals of the same names).
// They're required lazily from event handlers so nothing touches the DOM
// during SSR/import. The window fallback below covers media-compressor-js
// 0.0.1, whose compressors only set the globals. Requiring them is cheap —
// videoCompressor only pulls ffmpeg.wasm (~30MB) from a CDN on the first
// compress().

const React = require('react');
const { useCallback, useEffect, useRef, useState } = React;
const MediaDetect = require('media-compressor/browser/mediaDetect');
const MediaViewer = require('./MediaViewer');

// Matches ../html/uploadipfs_compression.html and node/'s --max-duration default.
const DEFAULT_MAX_VIDEO_DURATION_SEC = 30;

// Defaults for the imageOptions / videoOptions props; whatever a caller
// passes is merged over these (pass `maxDurationSec: null` to drop the
// length limit). Video uses a square box so portrait and landscape clips
// get the same treatment: a 1080p clip fits either way round.
const DEFAULT_IMAGE_OPTIONS = { quality: 0.8, maxDim: 1920 };
const DEFAULT_VIDEO_OPTIONS = {
  crf: 23,
  preset: 'veryfast',
  maxWidth: 1920,
  maxHeight: 1920,
  maxDurationSec: DEFAULT_MAX_VIDEO_DURATION_SEC,
  onTooLong: 'reject', // or 'trim': keep the first maxDurationSec
};

function loadCompressors() {
  const imageModule = require('media-compressor/browser/imageCompressor');
  const videoModule = require('media-compressor/browser/videoCompressor');
  const win = typeof window !== 'undefined' ? window : {};
  const BrowserImageCompressor = imageModule.BrowserImageCompressor || win.BrowserImageCompressor;
  const BrowserVideoCompressor = videoModule.BrowserVideoCompressor || win.BrowserVideoCompressor;
  if (!BrowserImageCompressor || !BrowserVideoCompressor) {
    throw new Error('media-compressor-js browser compressors did not register');
  }
  return { BrowserImageCompressor, BrowserVideoCompressor };
}

function formatStats(sourceBytes, result) {
  // metadataStripped is undefined with media-compressor-js 0.0.1.
  const metadata =
    result.metadataStripped === true ? ', metadata removed' : result.metadataStripped === false ? ', metadata NOT removed' : '';
  const outputBytes = result.blob.size;
  if (result.skipped) return `${sourceBytes}B -> ${outputBytes}B, not re-encoded (${result.reason}${metadata})`;
  const pct = sourceBytes > 0 ? (100 * (1 - outputBytes / sourceBytes)).toFixed(1) : '0.0';
  const dims = result.width && result.height ? `, ${result.width}x${result.height}` : '';
  const trimmed = result.trimmed ? `, trimmed to ${result.durationSec.toFixed(1)}s` : '';
  return `${sourceBytes}B -> ${outputBytes}B (${pct}% smaller${dims}${trimmed}${metadata})`;
}

/**
 * Props:
 *   uploadMedia          (blob, { signal }) => Promise<cid> — required; see
 *                        fetchers.js for createWsUploader/createHttpUploader
 *   fetchMedia           passed to MediaViewer to preview the uploaded CID
 *                        (preview is skipped without it)
 *   onUploaded           optional (cid, { kind, mime, trimmed }) => void
 *   imageOptions         merged over DEFAULT_IMAGE_OPTIONS and passed to
 *                        BrowserImageCompressor.compress: quality, maxWidth,
 *                        maxHeight, maxDim, stripMetadata (default true)
 *   videoOptions         merged over DEFAULT_VIDEO_OPTIONS and passed to
 *                        BrowserVideoCompressor.compress: crf, preset,
 *                        maxWidth, maxHeight, maxDurationSec, onTooLong
 *                        ('reject' | 'trim'), stripMetadata (default true),
 *                        onLog
 *   maxVideoDurationSec  older spelling of videoOptions.maxDurationSec,
 *                        still honored; videoOptions wins if both are set
 *   showPreview          default true
 *   className
 *
 * With media-compressor-js 0.0.1's compressors, maxWidth and trimming are
 * ignored (0.0.1 only knows maxDim/maxHeight); rejecting over-long videos
 * still works, because this component checks the length itself first.
 */
function MediaUploader({
  uploadMedia,
  fetchMedia,
  onUploaded,
  imageOptions,
  videoOptions,
  maxVideoDurationSec,
  showPreview = true,
  className,
}) {
  const imageOpts = { ...DEFAULT_IMAGE_OPTIONS, ...imageOptions };
  const videoOpts = {
    ...DEFAULT_VIDEO_OPTIONS,
    ...(maxVideoDurationSec != null ? { maxDurationSec: maxVideoDurationSec } : null),
    ...videoOptions,
  };
  const { maxDurationSec, onTooLong } = videoOpts;

  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const [staged, setStaged] = useState(null); // { file, kind, mime, probeInfo }
  const [status, setStatus] = useState('');
  const [stats, setStats] = useState('');
  const [log, setLog] = useState('');
  const [cid, setCid] = useState(null);
  const [busy, setBusy] = useState(false);

  // Abort an in-flight upload if the component unmounts.
  useEffect(() => () => abortRef.current && abortRef.current.abort(), []);

  const reset = useCallback(() => {
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = null;
    setStaged(null);
    setStatus('');
    setStats('');
    setLog('');
    setCid(null);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = '';
  }, []);

  const handleFileSelected = useCallback(async (event) => {
    setStaged(null);
    setCid(null);
    setStats('');
    setLog('');
    const file = event.target.files && event.target.files[0];
    if (!file) {
      setStatus('');
      return;
    }

    setBusy(true);
    try {
      setStatus('detecting file type from its bytes…');
      const detected = await MediaDetect.detectFile(file);
      if (!detected.kind) {
        setStatus('Could not recognize this file as an image or video — not uploading.');
        return;
      }

      let probeInfo = null;
      let trimNote = '';
      if (detected.kind === 'video') {
        setStatus('checking video duration…');
        probeInfo = await loadCompressors().BrowserVideoCompressor.probe(file);
        // Checked here, before ffmpeg.wasm is ever loaded, so a rejected
        // video costs nothing; the compressor enforces the same rule.
        if (maxDurationSec != null && probeInfo.durationSec > maxDurationSec) {
          if (onTooLong !== 'trim') {
            setStatus(
              `Rejected: video is ${probeInfo.durationSec.toFixed(1)}s, over the ` +
                `${maxDurationSec}s limit — not compressed, not uploaded.`
            );
            return;
          }
          trimNote = ` Video is ${probeInfo.durationSec.toFixed(1)}s; only the first ${maxDurationSec}s will be kept.`;
        }
      }

      setStaged({ file, kind: detected.kind, mime: detected.mime, probeInfo });
      setStatus(`Detected ${detected.mime} (${detected.kind}), ${file.size}B. Ready to compress + upload.${trimNote}`);
    } catch (error) {
      console.error('MediaUploader:', error);
      setStatus(`Error reading file: ${error.message}`);
    } finally {
      setBusy(false);
    }
  }, [maxDurationSec, onTooLong]);

  const handleUpload = useCallback(async () => {
    if (!staged) return;
    if (!uploadMedia) {
      setStatus('Error: no uploadMedia prop supplied.');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setCid(null);
    setLog('');

    try {
      const { BrowserImageCompressor, BrowserVideoCompressor } = loadCompressors();

      let result;
      if (staged.kind === 'image') {
        setStatus('compressing image…');
        result = await BrowserImageCompressor.compress(staged.file, imageOpts);
      } else {
        setStatus('loading video compressor (first video downloads ffmpeg.wasm, ~30MB)…');
        result = await BrowserVideoCompressor.compress(staged.file, staged.probeInfo, {
          ...videoOpts,
          onLog: (message) => {
            if (videoOpts.onLog) videoOpts.onLog(message);
            if (controller.signal.aborted) return;
            setStatus('compressing video…');
            setLog((prev) => `${prev}${message}\n`);
          },
        });
      }
      if (controller.signal.aborted) return;
      setStats(formatStats(staged.file.size, result));

      setStatus('uploading…');
      const newCid = await uploadMedia(result.blob, { signal: controller.signal });
      if (controller.signal.aborted) return;

      setCid(newCid);
      setStatus('done.');
      if (onUploaded) {
        onUploaded(newCid, { kind: staged.kind, mime: result.mime || staged.mime, trimmed: Boolean(result.trimmed) });
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (error.code === 'VIDEO_TOO_LONG') {
        setStatus(`Rejected: ${error.message} — not uploaded.`);
        return;
      }
      console.error('MediaUploader:', error);
      setStatus(`Error: ${error.message}`);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
    // imageOpts/videoOpts are rebuilt each render; depending on the props
    // they come from keeps this callback as stable as those props are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staged, uploadMedia, onUploaded, imageOptions, videoOptions, maxVideoDurationSec]);

  const h = React.createElement;
  return h(
    'div',
    { className },
    h('label', { htmlFor: 'image-uploader-input' }, 'Upload file'),
    h('input', {
      id: 'image-uploader-input',
      ref: inputRef,
      type: 'file',
      accept: 'image/*,video/*',
      onChange: handleFileSelected,
      disabled: busy,
    }),
    h('button', { type: 'button', onClick: handleUpload, disabled: !staged || busy }, 'Compress & upload'),
    h('button', { type: 'button', onClick: reset }, 'Reset'),
    status ? h('p', { role: 'status' }, status) : null,
    stats ? h('p', null, stats) : null,
    log ? h('pre', { style: { maxHeight: '10rem', overflow: 'auto', fontSize: '0.75rem' } }, log) : null,
    cid ? h('p', null, 'CID: ', h('code', null, cid)) : null,
    cid && showPreview && fetchMedia
      ? h(MediaViewer, { imageCid: cid, fetchMedia, alt: 'Uploaded media' })
      : null
  );
}

module.exports = MediaUploader;
module.exports.default = MediaUploader;
module.exports.DEFAULT_MAX_VIDEO_DURATION_SEC = DEFAULT_MAX_VIDEO_DURATION_SEC;
module.exports.DEFAULT_IMAGE_OPTIONS = DEFAULT_IMAGE_OPTIONS;
module.exports.DEFAULT_VIDEO_OPTIONS = DEFAULT_VIDEO_OPTIONS;
