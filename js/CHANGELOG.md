# Changelog

All notable changes to `media-compressor-js`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.0.2] - 2026-12-21

First stable release since `0.0.1`. Contains everything in `0.0.2-beta.1` and `0.0.2-beta.0` below; nothing changed after `0.0.2-beta.1`.

## [0.0.2-beta.1] - 2026-12-21 (prerelease, npm tag `beta`)

### Changed

- **Metadata is removed everywhere by default**, including the browser paths that used to return the original file untouched. Opt out with `stripMetadata: false` (all four compressors).
  - Browser image: whenever the original is returned (animated GIF, any WebP, decode failure, or re-encoding didn't make it smaller), its metadata is removed from the bytes first, without re-encoding. Re-encoded images already had none.
  - Browser video: when the original is returned because the encode wasn't smaller, it's re-packaged (`-c copy`, no re-encode) without metadata. Chapters are dropped along with the rest (`-map_chapters -1`).
  - Node video: chapters are dropped too; `extractThumbnail` passes `-map_metadata -1`.
  - The browser image result's `reason` is unchanged, but `blob` is no longer the original `File` object when metadata was removed: it's a new `Blob` with the cleaned bytes.

### Added

- **`src/browser/metadataStripper.js`** (`media-compressor-js/browser/metadataStripper`): removes EXIF (incl. GPS), XMP, IPTC, comments, text chunks and data appended after a JPEG's end marker (phone gain maps and depth images carry their own EXIF) from JPEG, PNG, WebP and GIF bytes, without re-encoding. Kept, because removing them changes how the image displays: orientation (rewritten as a minimal EXIF block), colour profile, JFIF/Adobe headers, GIF looping and APNG/WebP animation. Other formats are returned unchanged with `stripped: false`. Plain HTML pages must load it before `imageCompressor.js`, which throws `METADATA_STRIPPER_MISSING` without it unless `stripMetadata: false`.
- **`metadataStripped`** on every compressor result. In the browser it's `false` for an original in a format the stripper can't clean (e.g. HEIC), whose metadata, GPS included, is still there.
- Tests: `test/metadata.test.js`. Stripped JPEG, PNG, WebP and GIF files must decode to exactly the same pixels as their sources.

### Examples

- `MediaUploader`'s result line says whether metadata was removed, and no longer calls a returned original "unchanged".
- `html/uploadipfs_compression.html` loads `metadataStripper.js`.

## [0.0.2-beta.0] - 2026-12-20 (prerelease, npm tag `beta`)

Changes since the published `0.0.1`.

### Added

- **Size limits as a box** on all four compressors (Node and browser, image and video): `maxWidth` and `maxHeight`. The output fits inside the box; either side may be omitted. Aspect ratio is kept and nothing is upscaled.
  - Video dimensions are rounded down to even numbers (`force_divisible_by=2`), which libx264 with `yuv420p` requires.
  - Video limits apply to the *displayed* orientation (the filter runs after ffmpeg's autorotation), so a phone clip stored as 640×360 with a 90° rotation is measured as 360×640.
  - Images keep `maxDim` as shorthand for both sides; an explicit `maxWidth`/`maxHeight` wins. The browser image compressor still defaults to 1920 × 1920 when none of the three is given.
  - Node `imageCompressor.extractThumbnail()` passes `maxWidth`/`maxHeight` through as well.
- **Video length limit**: `maxDurationSec` with `onTooLong: 'reject' | 'trim'` (default `'reject'`), on both video compressors.
  - `'reject'` throws an `Error` with `code: 'VIDEO_TOO_LONG'`, `durationSec` and `maxDurationSec`, before any encoding. The browser compressor checks this before loading ffmpeg.wasm, so a rejected video costs no download.
  - `'trim'` keeps the first `maxDurationSec` seconds (output-side `-t`, so ffmpeg stops encoding early).
- **Result fields**: the browser video compressor's result gains `trimmed` and `durationSec`. The Node video compressor's `compress()` now resolves `{ trimmed, durationSec }` (it previously resolved `undefined`).
- **Browser `probeInfo` is optional**: `BrowserVideoCompressor.compress(file, null, opts)` probes the file itself when a size or length limit needs it.
- **Option validation**: a non-positive or non-numeric limit, or an unknown `onTooLong`, throws a `TypeError` before encoding.
- **`module.exports` on the browser compressors**: `browser/imageCompressor` exports `{ BrowserImageCompressor }` and `browser/videoCompressor` exports `{ BrowserVideoCompressor }`, matching `browser/mediaDetect`. The `window.*` globals are still set, so `<script src>` pages work unchanged.
- **Tests**: `test/compressors.test.js` (`npm test`) runs the Node compressors against real ffmpeg on generated inputs: box sizing for landscape, portrait and rotated video, never-upscale, trim, reject, option validation, and image `maxWidth`/`maxHeight`/`maxDim`. Skipped when ffmpeg isn't on `PATH`.

### Changed

- **Browser compressors only fall back to the original when it already meets the limits.** Previously, if an encode wasn't smaller than the source, the original was returned. Now a resized (or, for video, trimmed) result is returned even when it's bigger, since the original would break the caller's size or length limit. Files that already fit behave as before.
- **Browser video result reports the output's real `width`/`height`/`durationSec`**, read from the encoded file. Previously `width`/`height` were the source's, even after scaling.
- **Video downscaling uses the fit-inside filter** (`scale='min(iw,W)':'min(ih,H)':force_original_aspect_ratio=decrease:force_divisible_by=2`) in place of `scale=-2:maxHeight`. `maxHeight` alone gives the same result as before. The Node compressor applies the filter whenever a limit is set, rather than comparing against `ffprobe`'s stored (pre-rotation) height.
- **Browser image downscale rounds down** instead of to the nearest pixel, so the output never exceeds the box by one pixel.

### Examples (`examples/`, not published)

- React components renamed: `ImageViewer` → `MediaViewer`, `ImageUploader` → `MediaUploader`.
- `MediaUploader` gains `imageOptions` and `videoOptions` props, merged over `{ quality: 0.8, maxDim: 1920 }` and `{ crf: 23, preset: 'veryfast', maxWidth: 1920, maxHeight: 1920, maxDurationSec: 30, onTooLong: 'reject' }`. With `onTooLong: 'trim'` it tells the user how much will be kept instead of rejecting. `maxVideoDurationSec` still works; `videoOptions.maxDurationSec` wins. `onUploaded` receives `trimmed`.
- `MediaUploader`'s default video limit changed from 1080 px high to a 1920 × 1920 box: landscape 1080p is unchanged, portrait clips are no longer shrunk to 608×1080.
- New Vite browser demo (`npm run react:browser`) with an in-memory upload stub and a settings panel for the size box, length limit and reject/trim. It runs this repo's `src/browser/` modules rather than the npm package.

## [0.0.1]

- First published version.
