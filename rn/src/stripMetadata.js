'use strict';

// rn/src/stripMetadata.js — removes metadata (EXIF incl. GPS, XMP,
// comments) from an image file react-native-compressor has written.
//
// Needed because react-native-compressor copies the source's EXIF, GPS
// included, into every compressed image (Android: ImageCompressor.kt's
// copyExifInfo; iOS: ImageCompressor.swift's copyExifInfo), with no option
// to turn that off. metadataStripper.js does the work on the file's bytes,
// without re-encoding; this module reads and writes the file.
//
// React Native has no built-in file access, so it comes from either:
//   - opts.fileSystem: { readBytes(uri) -> Promise<Uint8Array>,
//                        writeBytes(uri, bytes) -> Promise<void> },
//     for apps using react-native-fs, react-native-blob-util, etc.; or
//   - expo-file-system (SDK 54+, its File class), an optional peer
//     dependency, required lazily inside try: Metro treats that as an
//     optional dependency, so apps without it still bundle.
// With neither, compress() throws METADATA_STRIP_UNAVAILABLE before any
// native work, rather than silently returning a file that still has GPS.

const MetadataStripper = require('./metadataStripper');

function unavailableError(cause) {
  const error = new Error(
    'Removing image metadata needs file access: install expo-file-system, pass ' +
      'opts.fileSystem = { readBytes(uri), writeBytes(uri, bytes) }, or pass stripMetadata: false'
  );
  error.code = 'METADATA_STRIP_UNAVAILABLE';
  if (cause) error.cause = cause;
  return error;
}

/** Returns a { readBytes, writeBytes } adapter, or throws METADATA_STRIP_UNAVAILABLE. */
function resolveFileSystem(opts) {
  const custom = opts.fileSystem;
  if (custom != null) {
    if (typeof custom.readBytes !== 'function' || typeof custom.writeBytes !== 'function') {
      throw new TypeError('fileSystem must have readBytes(uri) and writeBytes(uri, bytes) functions');
    }
    return custom;
  }
  let mod;
  try {
    mod = require('expo-file-system');
  } catch (err) {
    throw unavailableError(err);
  }
  const File = mod && mod.File;
  if (typeof File !== 'function' || typeof File.prototype.bytes !== 'function') throw unavailableError();
  return {
    readBytes: (uri) => new File(uri).bytes(),
    writeBytes: (uri, bytes) => new File(uri).write(bytes),
  };
}

/**
 * Strips the file at uri in place. Resolves true if its format is one
 * metadataStripper.js handles (JPEG, PNG, WebP, GIF), false otherwise
 * (the file is then left as it was).
 */
async function stripFile(uri, fileSystem) {
  const raw = await fileSystem.readBytes(uri);
  const result = MetadataStripper.strip(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
  if (!result.stripped) return false;
  await fileSystem.writeBytes(uri, result.bytes);
  return true;
}

module.exports = { resolveFileSystem, stripFile };
