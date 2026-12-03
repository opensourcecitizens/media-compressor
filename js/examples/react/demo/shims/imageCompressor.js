// The package's browser compressors are plain-script IIFEs that register
// window.BrowserImageCompressor / window.BrowserVideoCompressor and export
// nothing, which Vite's dependency pre-bundling can't import a value from.
// vite.config.js aliases `media-compressor/browser/imageCompressor` here:
// run the script for its side effect, then hand back the global it set.
import '../../../node_modules/media-compressor/src/browser/imageCompressor.js';

export default { BrowserImageCompressor: window.BrowserImageCompressor };
