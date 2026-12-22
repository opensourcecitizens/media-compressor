// metro.config.js — points `media-compressor-rn` at this repo's own
// rn/src instead of the copy installed from npm, so the example runs the
// code being developed (the npm 0.0.1 release predates the maxWidth/
// maxHeight/maxDurationSec options UploadMedia uses). Same idea as
// js/examples/react/demo's alias to js/src. Remove once the example
// depends on a published release that has those options.

const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const rnSrc = path.resolve(__dirname, '..', 'src');

// Metro only serves files inside watched folders.
config.watchFolders = [...(config.watchFolders || []), rnSrc];

// rn/src's own requires (react-native-compressor, ...) have no
// node_modules beside them; resolve them from this app's.
config.resolver.nodeModulesPaths = [
  ...(config.resolver.nodeModulesPaths || []),
  path.resolve(__dirname, 'node_modules'),
];

const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'media-compressor-rn') {
    return { type: 'sourceFile', filePath: path.join(rnSrc, 'index.js') };
  }
  return (upstreamResolve || context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
