# MediaViewer — a React component example

Example code showing one way to build a React component on top of `media-compressor`'s browser module — **not** something the package ships or exports. It's a direct port of a Next.js app's `web/components/ImageViewer.js`, generalized so it has no dependency on that app's config or module layout.

For verified, runnable proof this actually works, see **`usage.js`** — run it with:

```
npm run react:demo
```

(from `js/examples/`). Every example below is exercised there with `react-test-renderer`; nothing here is an untested snippet.

### In a browser (`MediaUploader` + `MediaViewer`)

`usage.js` runs in Node and only covers `MediaViewer`. `MediaUploader` needs a real browser (file picker, `<video>` duration probe, Canvas, ffmpeg.wasm), so there is also a Vite app in **`demo/`**:

```
npm run react:browser        # dev server on http://localhost:5173
npm run react:browser:build  # production build into react/demo/dist/
```

A settings panel at the top sets the image and video size box, the video length limit, and whether a too-long video is rejected or trimmed.

By default it uploads to an **in-memory stub** (`demo/stubs.js`): nothing leaves the browser and no server is needed. Each upload gets a content-derived `stub-…` id and is re-fetched by that id through `MediaViewer`. Reloading the page clears it.

To use a real IPFS proxy instead, copy `demo/.env.example` to `demo/.env.local` and set `VITE_IPFS_PERSIST_URL` and `VITE_IPFS_RETRIEVE_URL` (plus `VITE_IPFS_JWT` and `VITE_IPFS_HOSTNAME`). The demo then uses `createHttpUploader`/`createHttpFetcher`. The proxy must allow CORS from the dev server's origin.

Notes:
- Video compression downloads ffmpeg.wasm (~30MB) from unpkg on the first video, so that path needs internet access.
- The components here are CommonJS so `usage.js` can run under plain `node`. The demo uses `vite-plugin-commonjs` in dev for that.
- The demo's Vite config points `media-compressor/browser/*` at this repo's `js/src/browser/`, not the npm-installed package, so it always runs your local browser modules. The rest of `examples/` (including `npm run react:demo`) still uses the npm package.

## Files

- **`MediaViewer.js`** — the component. Resolves either a directly-supplied `url`, or an `imageCid` via a `fetchMedia` function, sniffs the result's magic bytes (via `media-compressor`'s `browser/mediaDetect`) to tell image from video, and renders it as a Blob object URL.
- **`MediaUploader.js`** — picks an image/video, detects its type, rejects (or, with `onTooLong: 'trim'`, trims) videos over `videoOptions.maxDurationSec` (default 30), compresses with `media-compressor/browser/{imageCompressor,videoCompressor}`, uploads via an `uploadMedia(blob, { signal }) => Promise<cid>` prop, and previews the result with `MediaViewer` when `fetchMedia` is also given.
- **`fetchers.js`** — `createWsFetcher`/`createHttpFetcher`, the two built-in `fetchMedia` implementations (mirroring `../lib/connectors`'s `IpfsConnector` ws/http protocols), plus `createWsUploader`/`createHttpUploader` for `MediaUploader`'s `uploadMedia`.
- **`index.js`** — re-exports all of the above.
- **`usage.js`** — the runnable Node demo (`npm run react:demo`).
- **`demo/`** — the browser demo (`npm run react:browser`), see above.

## Why `fetchMedia` instead of a `transport` prop

`MediaViewer` has no built-in knowledge of ws, http, or IPFS. It only knows this contract:

```js
fetchMedia(id, { onBytes, onError }) => cancelFn
```

`onBytes(Uint8Array)` is called once the bytes arrive; `onError(err)` on failure; the returned `cancelFn` is called on unmount or when `id`/`fetchMedia` changes. `createWsFetcher`/`createHttpFetcher` build one of these from `{ wsUrl | httpUrl, jwtToken, hostname }`, but any function with that shape works — a REST API, a different protocol, a test mock, or a small adapter around an existing `IpfsConnector` instance (see `../lib/connectors`; not used directly here since its `query()` has no per-call cancellation that `MediaViewer`'s cleanup needs).

**Important:** pass a stable `fetchMedia` reference (hold the factory's result in a `useMemo`, or module-level if its config never changes) — it's an effect dependency, so a new function identity every render re-fetches every render.

## Usage

```js
const React = require('react');
const { MediaViewer, createHttpFetcher } = require('./index'); // this is example code, not an installable package — copy the files you need

// Build once, outside render.
const fetchMedia = createHttpFetcher({
  httpUrl: 'http://localhost:9090/fs/retrieve',
  jwtToken: process.env.JWT_ACCESS_TOKEN,
  hostname: 'api.dev.microfrmr.com',
});

function Gallery({ cid }) {
  return React.createElement(MediaViewer, { imageCid: cid, fetchMedia, alt: 'media' });
}
```

Or skip fetching entirely when you already have a URL:

```js
React.createElement(MediaViewer, { url: uploadResult.url, alt: 'media' });
```

### Props

| Prop | Type | Notes |
|---|---|---|
| `imageCid` | `string` | Ignored if `url` is set. |
| `url` | `string` | Renders immediately, no fetch. |
| `fetchMedia` | `(id, { onBytes, onError }) => cancelFn` | Required whenever `imageCid` is used without `url`. |
| `className` | `string` | Applied to the rendered `img`/`video`/placeholder `div`. |
| `alt` | `string` | Passed through to `img`. |

### `MediaUploader` props

| Prop | Type | Notes |
|---|---|---|
| `uploadMedia` | `(blob, { signal }) => Promise<cid>` | Required. See `createWsUploader`/`createHttpUploader`. |
| `fetchMedia` | as above | Optional; enables the preview of the uploaded CID. |
| `onUploaded` | `(cid, { kind, mime, trimmed }) => void` | Optional. |
| `imageOptions` | `object` | Merged over `{ quality: 0.8, maxDim: 1920 }`. Accepts `quality`, `maxWidth`, `maxHeight`, `maxDim`. |
| `videoOptions` | `object` | Merged over `{ crf: 23, preset: 'veryfast', maxWidth: 1920, maxHeight: 1920, maxDurationSec: 30, onTooLong: 'reject' }`. Accepts those plus `onLog`. `maxDurationSec: null` removes the length limit. |
| `maxVideoDurationSec` | `number` | Older spelling of `videoOptions.maxDurationSec`; still honored, `videoOptions` wins. |
| `showPreview` | `boolean` | Default `true`. |
| `className` | `string` | |

```js
React.createElement(MediaUploader, {
  uploadMedia,
  fetchMedia,
  imageOptions: { maxWidth: 1280, maxHeight: 1280 },
  videoOptions: { maxHeight: 720, maxDurationSec: 15, onTooLong: 'trim' },
});
```

Pass stable objects (module-level or `useMemo`) so the component's callbacks aren't rebuilt every render. Size limits and trimming need the compressors from this repo's `js/src` (the browser demo uses them); `media-compressor-js@0.0.1` only knows `maxDim`/`maxHeight`, though rejecting over-long videos works with it because the component checks length itself.

### No JSX

Everything here is plain `React.createElement` calls, not JSX — matching the rest of this package (no build step anywhere). A consumer's own bundler is free to write the equivalent as JSX; this just doesn't require one to run `node --check`/`node usage.js` directly.
