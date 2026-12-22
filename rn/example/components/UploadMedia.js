'use strict';

// components/UploadMedia.js — RN counterpart to
// js/examples/html/uploadipfs_compression.html. Same pipeline: pick a
// file, compress it (rejecting video over MAX_UPLOAD_VIDEO_DURATION_SEC
// before any work), then either keep the result on the phone or upload it
// and show the resulting CID.
//
// Differs from the web version in the places RN forces a difference:
//   - File selection is expo-image-picker (there's no <input type=file>).
//   - media-compressor-rn's compress() doesn't write to a path you
//     choose — it returns { outputUri } in the app's cache folder (see
//     rn/src/imageCompressor.js's header for why). "phone" moves that file
//     into the app's documents folder, which the OS doesn't clear;
//     "http"/"ws" read its bytes, upload them, then delete it.
//
// media-compressor-rn here is this repo's rn/src, not the npm release:
// see metro.config.js.

import { useState, useCallback, useEffect } from 'react';
import { View, Button, Text, StyleSheet } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File, Directory, Paths } from 'expo-file-system';
import { imageCompressor, videoCompressor } from 'media-compressor-rn';
import { createHttpUploader, createWsUploader } from '../transport';
import { HTTP_PERSIST_URL, WS_PERSIST_URL, JWT_ACCESS_TOKEN, HOST, MAX_UPLOAD_VIDEO_DURATION_SEC, missingConfig } from '../config';

const httpUpload = createHttpUploader({ httpUrl: HTTP_PERSIST_URL, jwtToken: JWT_ACCESS_TOKEN, hostname: HOST });
const wsUpload = createWsUploader({ wsUrl: WS_PERSIST_URL, jwtToken: JWT_ACCESS_TOKEN, hostname: HOST });

const IMAGE_OPTIONS = { quality: 80, maxWidth: 1920, maxHeight: 1920 };
const VIDEO_OPTIONS = { maxWidth: 1080, maxHeight: 1080, maxDurationSec: MAX_UPLOAD_VIDEO_DURATION_SEC, onTooLong: 'reject' };

// Where "phone" keeps compressed files: <app documents>/media/.
const savedDir = new Directory(Paths.document, 'media');

const DESTINATIONS = ['phone', 'http', 'ws'];

function formatBytes(n) {
  if (n == null) return '?';
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function extensionOf(uri) {
  const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(uri);
  return match ? match[1].toLowerCase() : 'bin';
}

function listSaved() {
  if (!savedDir.exists) return [];
  return savedDir
    .list()
    .filter((entry) => entry instanceof File)
    .map((file) => ({ name: file.name, uri: file.uri, size: file.size }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Moves a compressed output out of the cache into savedDir; returns the new File. */
async function saveToPhone(outputUri, kind) {
  savedDir.create({ intermediates: true, idempotent: true });
  const file = new File(outputUri);
  await file.move(new File(savedDir, `${kind}-${Date.now()}.${extensionOf(outputUri)}`));
  return file; // move() updates file.uri to the new location
}

export default function UploadMedia() {
  const [status, setStatus] = useState('');
  const [cid, setCid] = useState(null);
  const [savedFile, setSavedFile] = useState(null);
  const [destination, setDestination] = useState('phone');
  const [saved, setSaved] = useState([]);

  const refreshSaved = useCallback(() => setSaved(listSaved()), []);
  useEffect(refreshSaved, [refreshSaved]);

  const clearSaved = useCallback(() => {
    if (savedDir.exists) savedDir.delete();
    setSavedFile(null);
    refreshSaved();
  }, [refreshSaved]);

  const pickAndProcess = useCallback(async () => {
    setCid(null);
    setSavedFile(null);
    setStatus('');

    const notConfigured = destination === 'phone' ? null : missingConfig('persist', destination);
    if (notConfigured) {
      setStatus(notConfigured);
      return;
    }

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setStatus('Media library permission denied.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images', 'videos'],
      quality: 1,
    });
    if (result.canceled || !result.assets?.[0]) return;

    const asset = result.assets[0];
    const kind = asset.type === 'video' ? 'video' : 'image';

    try {
      setStatus(`compressing ${kind}…`);
      const { outputUri, metadataStripped } =
        kind === 'video'
          ? await videoCompressor.compress(asset.uri, null, VIDEO_OPTIONS)
          : await imageCompressor.compress(asset.uri, null, IMAGE_OPTIONS);
      const sourceBytes = asset.fileSize ?? null;
      const metadataNote = metadataStripped ? 'metadata removed' : 'metadata NOT removed';

      if (destination === 'phone') {
        const file = await saveToPhone(outputUri, kind);
        setSavedFile({ uri: file.uri, size: file.size });
        setStatus(`saved: ${formatBytes(sourceBytes)} → ${formatBytes(file.size)}, ${metadataNote}`);
        refreshSaved();
        return;
      }

      const output = new File(outputUri);
      const bytes = await output.bytes();
      setStatus(`uploading ${formatBytes(bytes.length)} over ${destination}…`);
      const upload = destination === 'ws' ? wsUpload : httpUpload;
      const resultCid = await upload(bytes);
      output.delete();

      setCid(resultCid);
      setStatus(`uploaded: ${formatBytes(sourceBytes)} → ${formatBytes(bytes.length)}, ${metadataNote}`);
    } catch (err) {
      if (err.code === 'VIDEO_TOO_LONG') {
        setStatus(`Rejected: ${err.message} — not compressed, not ${destination === 'phone' ? 'saved' : 'uploaded'}.`);
      } else {
        setStatus(`Error: ${err.message}`);
      }
    }
  }, [destination, refreshSaved]);

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Compress, then save or upload</Text>
      <View style={styles.row}>
        {DESTINATIONS.map((d) => (
          <Button key={d} title={d} onPress={() => setDestination(d)} color={destination === d ? undefined : '#888'} />
        ))}
      </View>
      <Button title={destination === 'phone' ? 'Pick & Save to phone' : 'Pick & Upload'} onPress={pickAndProcess} />
      {!!status && <Text>{status}</Text>}
      {cid && <Text selectable>CID: {cid}</Text>}
      {savedFile && <Text selectable style={styles.path}>{savedFile.uri}</Text>}

      <Text style={styles.subheading}>Saved on this phone ({saved.length})</Text>
      {saved.map((f) => (
        <Text key={f.uri} style={styles.path}>
          {f.name} · {formatBytes(f.size)}
        </Text>
      ))}
      {saved.length > 0 && <Button title="Delete saved files" onPress={clearSaved} color="#a33" />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 8 },
  heading: { fontSize: 16, fontWeight: 'bold' },
  subheading: { fontWeight: 'bold', marginTop: 8 },
  row: { flexDirection: 'row', gap: 8 },
  path: { fontSize: 12, color: '#555' },
});
