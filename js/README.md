# media-compressor-js

Image and video compression for Node and the browser. Two separate runtimes behind one interface:

- **`src/`** — Node. Compresses by spawning the real `ffmpeg`/`ffprobe` binaries as child processes. Used by the bulk-import CLI scripts in `examples/`.
- **`src/browser/`** — Browser. Compresses using Web APIs only (Canvas for images, ffmpeg.wasm for video) — no server round-trip. Used by the HTML demos in `examples/`.

Both expose the same shape: `probe(input, opts)`, `compress(input, output, probeInfo, opts)`, `extractThumbnail(input, output, ..., opts)`.

## Install

```
npm install
```

## Usage

```js
const { imageCompressor, videoCompressor } = require('media-compressor-js');

const info = await videoCompressor.probe('input.mp4');
await videoCompressor.compress('input.mp4', 'output.mp4', info, { crf: 22, preset: 'slow' });
```

### Size and length limits

All four compressors accept `maxWidth`/`maxHeight` (fit inside a box, never upscale; images also take `maxDim` for both sides). The video compressors also accept `maxDurationSec` with `onTooLong: 'reject'` (default, throws `VIDEO_TOO_LONG`) or `'trim'` (keeps the first `maxDurationSec` seconds).

```js
await videoCompressor.compress('input.mp4', 'output.mp4', info, {
  maxWidth: 1920, maxHeight: 1920, maxDurationSec: 30, onTooLong: 'trim',
});
```

### Metadata

All four compressors remove metadata by default: EXIF (including GPS location), XMP, IPTC, comments, video creation dates and chapters. Orientation and colour profile are kept, so images still display correctly. Pass `stripMetadata: false` to opt out. Every result reports `metadataStripped`; in the browser it is `false` when the original file had to be returned in a format that can't be cleaned (e.g. HEIC, which most browsers can't decode), so its metadata is still there.

In a plain HTML page, load `src/browser/metadataStripper.js` with its own `<script>` tag before `imageCompressor.js`; bundlers include it automatically.

Full details and behaviour changes are in [CHANGELOG.md](CHANGELOG.md).

Browser entry points are separate subpaths (`media-compressor-js/browser/imageCompressor`, etc.) since they depend on `window`/`Canvas`/ffmpeg.wasm and can't run in Node.

See `examples/` for runnable scripts and HTML demos of both.

## Media compression: algorithms and strategies

### Images — Node (`src/imageCompressor.js`)

Compresses via `ffmpeg`, choosing the output codec at runtime rather than hardcoding one, because `libwebp` is an optional ffmpeg build flag, not a given:

- **libwebp available** → WebP for everything (best compression, supports alpha and animation).
- **not available, no alpha channel** → MJPEG (`-q:v` mapped from a 0–100 quality to ffmpeg's 2–31 qscale, where 2 is best).
- **not available, source may have alpha** (`.png`/`.webp`) → PNG (lossless, keeps transparency rather than silently flattening it).
- **not available, animated** → GIF (ffmpeg's built-in encoder, preserves animation instead of collapsing to one frame).

ffmpeg capability is probed once per binary and cached, not re-probed per file. Downscaling to `maxWidth`/`maxHeight`/`maxDim` is aspect-ratio-preserving and **never upscales** (`scale='min(iw,maxWidth)':'min(ih,maxHeight)':force_original_aspect_ratio=decrease`). EXIF (including GPS) is stripped by default via `-map_metadata -1` before any upload — a privacy default, not just a size one. Thumbnails reuse the same encode path with a smaller `maxDim`/`quality`, not a separate code path.

### Video — Node (`src/videoCompressor.js`)

`libx264` at a configurable CRF (default 22 — lower is better quality/bigger file) and preset (default `slow`), profile `high`, level `4.0`, `yuv420p` pixel format for broad compatibility. Audio is re-encoded to AAC 128kbps/48kHz when present, dropped entirely otherwise. Downscaling fits the video inside `maxWidth` × `maxHeight` and never upscales; see [Size and length limits](#size-and-length-limits).

Two strategies worth calling out specifically:
- **Deterministic re-encoding** (`opts.deterministic`): forces `-threads 1` plus `-fflags +bitexact -flags:v +bitexact`, so re-encoding an unchanged source produces the same bytes on every run — the same content-addressed CID on IPFS, avoiding duplicate pins of identical content. Costs encode speed (single-threaded) for that guarantee.
- **Progressive-start output**: `-movflags +faststart` moves the `moov` atom to the front of the file, so playback from an IPFS gateway can begin before the whole object has downloaded.

Thumbnails are a single JPEG frame grabbed at ~10% into the video's duration (`-ss` seek + `-frames:v 1`), not the first frame (often a black/blank frame).

### Images — Browser (`src/browser/imageCompressor.js`)

Canvas API only (`drawImage` → `toBlob`) — deliberately not ffmpeg.wasm, since a browser already has a native, zero-dependency way to re-encode a still image, unlike video. WebP is attempted first; if the browser's `toBlob` silently substitutes a different format (checked via the *returned* blob's real `.type`, not just trusting the request), it falls back to JPEG. Downscaling is aspect-ratio-preserving and never upscales. Animated GIF/WebP sources are **not re-encoded** — Canvas's `drawImage` only ever grabs a single frame, and silently flattening an animation to a still image is treated as a worse outcome than not compressing at all. A re-encoded image has no metadata (the Canvas round-trip drops it). If the compressed result isn't actually smaller than the source, the original is kept, as long as it already fits the size limits. Whenever the original is returned (animated or WebP source, decode failure, not smaller), `metadataStripper.js` first removes its metadata from the bytes, without re-encoding (JPEG, PNG, WebP, GIF).

### Video — Browser (`src/browser/videoCompressor.js`)

ffmpeg.wasm (the same encoder as the Node path, compiled to WebAssembly, run in a Worker) — there's no native browser API for video re-encoding the way Canvas covers images. Real cost: ~30MB of WASM downloaded once per page session, and single-threaded, native-slow x264 encoding on the uploader's own device. To avoid paying that cost needlessly, `probe()` deliberately does **not** use ffmpeg.wasm at all — a native `<video>` element already gives duration/dimensions for free, so an over-long upload can be rejected before the WASM is ever loaded. As with images, a bigger encode is replaced by the original only when the original already meets the limits.

### Supporting strategy: content-based type detection (`src/browser/mediaDetect.js`)

Not a compression algorithm itself, but the strategy both image and video paths lean on: mime type is detected from the file's actual byte signature (magic numbers — PNG/GIF/JPEG headers, the RIFF/WEBP form type, the MP4 `ftyp` box), never from file extension or the browser-reported `.type`, both of which a renamed or mislabeled file would fool.
