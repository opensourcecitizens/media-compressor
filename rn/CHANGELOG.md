# Changelog

All notable changes to `media-compressor-rn`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

These changes are checked against `react-native-compressor@2.0.6`'s and `react-native-media-toolkit@2.4.4`'s source, covered by tests that replace both native modules with fakes (`npm test`), and were run on an Android 16 emulator (arm64), with the outputs measured by ffprobe. They have not been run on iOS.

## [0.0.2] - 2026-12-21

First stable release since `0.0.1`. Contains everything in `0.0.2-beta.1` and `0.0.2-beta.0` below; nothing changed after `0.0.2-beta.1`.

## [0.0.2-beta.1] - 2026-12-21 (prerelease, npm tag `beta`)

### Changed

- **Metadata is removed by default** (`stripMetadata`, default `true`). Previously both images and video kept the source's GPS location.
  - Images: `react-native-compressor` copies the source's EXIF, GPS included, into every output, with no option to stop it. The wrapper now removes it from the output file afterwards, without re-encoding, using the same `metadataStripper.js` as `media-compressor-js`. Orientation and colour profile are kept.
  - Video: `preserveMetadata: false` is passed to the library unless `stripMetadata: false` is given. An explicit `preserveMetadata` still wins.
  - **Image compression now needs file access** to do this: `expo-file-system` (SDK 54+, new optional peer dependency, detected automatically) or `opts.fileSystem = { readBytes(uri), writeBytes(uri, bytes) }`. Without either, image `compress()` throws `METADATA_STRIP_UNAVAILABLE` before compressing, rather than returning a file that still has GPS. `stripMetadata: false` needs neither.

### Added

- **`metadataStripped`** on image and video results.
- `src/metadataStripper.js` (identical to `media-compressor-js`'s; a test checks) and `src/stripMetadata.js`.
- Tests for both, using an in-memory file system.
- Checked on the Android emulator: a GPS-tagged photo comes out without EXIF (with `stripMetadata: false`, GPS is kept); a rotated photo still displays upright; videos lose their location in default, trimmed and `preserveMetadata: false` runs; video thumbnails have no EXIF.

### Example app (`example/`)

- The status line says whether metadata was removed. It has `expo-file-system`, so no setup is needed.

## [0.0.2-beta.0] - 2026-12-20 (prerelease, npm tag `beta`)

Changes since the published `0.0.1`. Option names and meanings now match `media-compressor-js` (see the `media-compressor-js` changelog).

### Added

- **Video size box**: `videoCompressor.compress()` accepts `maxWidth` and `maxHeight`. The output fits inside the box and is never upscaled. The box is converted into the library's single longest-edge `maxSize`; if `maxSize` is also given, the smaller result wins. With none of them, the library's own default (640) still applies.
  - The box is measured against the size `getVideoMetaData` reports, which is the *stored* size, before rotation; the library doesn't report rotation. A square box (the usual case, e.g. 1920 × 1920) is unaffected. A non-square box applies to the stored orientation: on Android, a portrait phone video (stored 1920×1080, rotated 90°) in a 360×640 box comes out upright at 202×360, inside the box but smaller than the 360×640 it could be.
- **Video length limit**: `maxDurationSec` with `onTooLong: 'reject' | 'trim'` (default `'reject'`).
  - `'reject'` throws an `Error` with `code: 'VIDEO_TOO_LONG'`, `durationSec` and `maxDurationSec`, before any native work.
  - `'trim'` keeps the first `maxDurationSec` seconds. `react-native-compressor` can't trim, so this uses `react-native-media-toolkit`'s `trimVideo`, a passthrough cut (no re-encode: `AVAssetExportPresetPassthrough` on iOS, Media3 clipping on Android), and then compresses the trimmed file as usual. The trimmed intermediate file is left in the toolkit's temp location.
  - `react-native-media-toolkit` is an **optional** peer dependency (`peerDependenciesMeta`), loaded only when a trim is needed. Without it, a trim throws `code: 'TRIM_UNAVAILABLE'` with an install hint rather than uploading the full-length video.
- **Video result**: `compress()` resolves `{ outputUri, trimmed, durationSec }` (previously `{ outputUri }`).
- **`probeInfo` is optional** for both compressors: it's read from the file when a limit needs it.
- **Option validation**: a non-positive or non-numeric limit, or an unknown `onTooLong`, throws a `TypeError` before any native call.
- **`src/limits.js`**: the box and duration rules, shared by both compressors and runnable under plain Node.
- **Tests**: `test/compressors.test.js` (`npm test`).

### Changed

- **Images are no longer upscaled.** `react-native-compressor`'s manual mode sets the long side to exactly `maxWidth` (landscape) or `maxHeight` (portrait/square), even when the image is smaller, so the default 1920 used to enlarge a 400×600 photo to 1280×1920. The wrapper now works out the fitted size from `probe()` and passes that long edge as both `maxWidth` and `maxHeight`, which the library applies correctly either way round.
- **Image `maxWidth`/`maxHeight` now form a real box.** Previously only one side was honoured (width for landscape, height otherwise).
- **Explicit image `maxWidth`/`maxHeight` win over `maxDim`**, which fills in only the side not given. Previously `maxDim` overrode both.
- **Image box applies to the displayed orientation**: EXIF orientations 5–8 (quarter turns) swap width and height before fitting.
- If an image's size can't be read (no EXIF dimensions), the box's smaller side is passed to the library as before, so that case can still upscale.

### Example app (`example/`)

- **Save to phone**: the upload screen has a third destination, `phone`, which moves the compressed file into the app's documents folder (`<documents>/media/`) and lists what's saved there, with a button to delete it all. Uploads delete the compressed file from the cache once sent.
- **Fixed: uploads could never work.** The screen read the compressed file with `readAsStringAsync` from `expo-file-system`, which on this Expo SDK (58) always throws; it now uses the `File` API. `QueryMedia` had the same problem writing a downloaded video to a temp file, so videos couldn't play; fixed the same way.
- **Fixed: the upload ID was the whole server reply.** The persist endpoint replies `{"cid":"..."}`, which `transport.js` used as the ID, so retrieving it failed (HTTP 502). `parseCidReply` now accepts the JSON reply or a bare ID. An HTTP 413 (the server's upload size limit; nginx's default is 1 MB) now says so.
- **API settings moved out of git**: the JWT, host and proxy URLs are no longer hardcoded in `config.js`. They're read from `.env.local` (git-ignored) as `EXPO_PUBLIC_IPFS_*` variables, with `.env.example` as the committed template. Missing settings are reported by name when uploading or retrieving; saving to the phone needs none. Expo builds these values into the app's JavaScript, so they're out of git but not secret from anyone with the app.
- **Uses this repo's `rn/src`**, through `metro.config.js`, instead of the npm 0.0.1 release, so it can use the new options: images fit 1920×1920, video 1080×1080, and video over `MAX_UPLOAD_VIDEO_DURATION_SEC` (30 s) is rejected by `maxDurationSec`. Remove the alias once a release with these options is published.

## [0.0.1]

- First published version.
