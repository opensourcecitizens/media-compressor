# media-compressor-rn

Image and video compression for React Native, matching the interface shape of `../js/src` (`probe`, `compress`, `extractThumbnail`) so callers can treat Node, browser, and RN compressors the same way — with one deliberate difference: there's no destination-path argument. The native library picks its own temp output location and hands back a URI, so `compress()`/`extractThumbnail()` return `{ outputUri, ... }` instead of writing to a path you chose.

## Install

```
npm install react-native-compressor react-native-nitro-modules
```

Both are peer dependencies — `react-native-nitro-modules` is required by `react-native-compressor@2.x`'s native-module architecture (Nitro Modules), not optional.

To trim over-long videos (`onTooLong: 'trim'`), also install the optional peer dependency `react-native-media-toolkit`:

```
npm install react-native-media-toolkit
```

Image compression removes metadata (including GPS) by default, which needs file access: install `expo-file-system` (SDK 54+, an optional peer dependency), or pass your own `fileSystem: { readBytes(uri), writeBytes(uri, bytes) }`. Without either, image `compress()` throws `METADATA_STRIP_UNAVAILABLE` unless you pass `stripMetadata: false`.

## Usage

```js
const { imageCompressor, videoCompressor } = require('media-compressor-rn');

const info = await videoCompressor.probe(fileUri);
const { outputUri } = await videoCompressor.compress(fileUri, info, { maxSize: 1080 });
```

### Size and length limits

Same options as `media-compressor-js`: `maxWidth`/`maxHeight` (fit inside a box, never upscale; images also take `maxDim`), and for video `maxDurationSec` with `onTooLong: 'reject'` (default, throws `VIDEO_TOO_LONG`) or `'trim'` (keeps the first `maxDurationSec` seconds; needs `react-native-media-toolkit`).

```js
const { outputUri, trimmed } = await videoCompressor.compress(fileUri, info, {
  maxWidth: 1920, maxHeight: 1920, maxDurationSec: 30, onTooLong: 'trim',
});
```

### Metadata

Both compressors remove metadata by default: EXIF (including GPS location), XMP and comments from images, and location, creation date and camera tags from video. `react-native-compressor` copies the source's EXIF, GPS included, into every compressed image, so the wrapper removes it from the output afterwards. Orientation and colour profile are kept. Pass `stripMetadata: false` to opt out. Results report `metadataStripped`.

Full details, including how these map onto `react-native-compressor`'s own options, are in [CHANGELOG.md](CHANGELOG.md).

`example/` is an Expo app that compresses a picked photo or video, then saves it on the phone or uploads it to the IPFS proxy, and retrieves uploads by CID. It runs this repo's `src/` (see its `metro.config.js`) and needs a development build (`npx expo run:android`), since `react-native-compressor` is a native module. Its API token, host and proxy URLs are read from `example/.env.local`, which git ignores: copy `example/.env.example` to it and fill it in. Saving to the phone works without it.

## Media compression: algorithms and strategies

Node's `js/src` compresses by shelling out to `ffmpeg`/`ffprobe` — real, open encoders with every parameter exposed. That's not available on-device in React Native (no `child_process`, no bundled ffmpeg binary), so this package wraps [`react-native-compressor`](https://github.com/numandev1/react-native-compressor) instead, a native module backed by each platform's own built-in encoders.

### Why not ffmpeg here too

`react-native-compressor`'s own pitch is the relevant tradeoff: it targets the same output quality as WhatsApp's media compression, at roughly **50KB** added to app size — versus **~9MB** for bundling ffmpeg (e.g. via `ffmpeg-kit-react-native`). The cost of that smaller footprint is control: the exact encoding algorithm isn't published or configurable the way `-crf`/`-preset`/`-c:v` are on the Node side — you tune outcomes (target size, max dimensions, bitrate), not codec internals.

### Images (`src/imageCompressor.js`)

Two compression modes:
- **`auto`** — the library picks quality/dimensions itself, aiming for WhatsApp-equivalent output.
- **`manual`** (what this wrapper uses) — `maxWidth`/`maxHeight` (this wrapper turns its box into the fitted long edge, so images are never upscaled) and `quality` (0–1 native scale, default 0.8; this wrapper accepts 0–100 like the Node path and converts). Output is JPEG or PNG only — no WebP support here, unlike the Node/browser paths.

Probing uses `getImageMetaData`, which reads real EXIF (dimensions, file size, GPS/orientation) rather than just decoding pixel dimensions — richer than what either the Node or browser path's `probe()` exposes for free, though this wrapper still reports `codec`/`isAnimated` as `null`: the library doesn't expose either.

### Video (`src/videoCompressor.js`)

Same `auto`/`manual` split. `auto` (the library's default) picks bitrate heuristically; `manual` exposes `bitrate` directly. Both honour `maxSize` (longest-edge pixels, library default 640 — notably smaller than the Node path's 1080 default), which this wrapper also derives from `maxWidth`/`maxHeight`. Trimming isn't something the library can do; `onTooLong: 'trim'` uses `react-native-media-toolkit` for a passthrough cut first. Two options with no Node-side equivalent: `stripAudio` (drop the audio track entirely) and `preserveMetadata` (the library keeps the source's GPS/creation-date metadata by default; this wrapper passes `preserveMetadata: false` unless `stripMetadata: false` is given, matching the Node path).

Thumbnails use the library's own `createVideoThumbnail` — a native poster-frame extractor, not a seek-and-grab-one-frame ffmpeg call like the Node path. It always picks its own frame; there's no equivalent to the Node version's "~10% into the duration" seek control.

### What's structurally different from `js/src`, and why

- **No ffprobe-derived fields**: `videoCodec`/`hasAudio` (video) and `codec`/`isAnimated` (image) all come from parsing ffprobe's stream metadata on the Node side. There's no ffprobe here, so these are `null` rather than guessed.
- **No chosen output path**: ffmpeg writes to the exact path you give it. The native encoders behind `react-native-compressor` don't take a destination — they write to their own temp location and return that URI, which is why this package's `compress()`/`extractThumbnail()` return `{ outputUri }` instead of writing to a caller-chosen path.
