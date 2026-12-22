// examples/react/demo/main.js — browser demo for MediaUploader + MediaViewer.
// `npm run react:browser` from examples/. By default uploads go to an
// in-memory stub (stubs.js); set the VITE_IPFS_* variables (see
// .env.example) to talk to a real IPFS proxy over http instead.

import React, { useCallback, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MediaUploader from '../MediaUploader.js';
import MediaViewer from '../MediaViewer.js';
import fetchers from '../fetchers.js';
import { createStubStore } from './stubs.js';

// fetchers.js is CommonJS; take its module.exports object as the default
// import (named imports of CJS aren't reliably detected by the bundler).
const { createHttpFetcher, createHttpUploader } = fetchers;

const env = import.meta.env;
const useRealBackend = Boolean(env.VITE_IPFS_PERSIST_URL && env.VITE_IPFS_RETRIEVE_URL);

// Built once at module level: fetchMedia is an effect dependency in
// MediaViewer, so it must keep the same identity across renders.
const backend = useRealBackend
  ? {
      label: `IPFS proxy (${env.VITE_IPFS_PERSIST_URL})`,
      uploadMedia: createHttpUploader({
        httpUrl: env.VITE_IPFS_PERSIST_URL,
        jwtToken: env.VITE_IPFS_JWT || '',
        hostname: env.VITE_IPFS_HOSTNAME || '',
      }),
      fetchMedia: createHttpFetcher({
        httpUrl: env.VITE_IPFS_RETRIEVE_URL,
        jwtToken: env.VITE_IPFS_JWT || '',
        hostname: env.VITE_IPFS_HOSTNAME || '',
      }),
    }
  : { label: 'in-memory stub (nothing leaves the browser)', ...createStubStore() };

const h = React.createElement;

// Starting values for the settings panel: MediaUploader's own defaults.
const INITIAL_SETTINGS = {
  imageMaxWidth: 1920,
  imageMaxHeight: 1920,
  videoMaxWidth: 1920,
  videoMaxHeight: 1920,
  maxDurationSec: 30,
  onTooLong: 'reject',
};

// An empty number field means "no limit".
function numberOrNull(value) {
  const n = Number(value);
  return value === '' || !Number.isFinite(n) || n <= 0 ? null : n;
}

function NumberField({ id, label, value, onChange, step }) {
  return h(
    'label',
    { className: 'field', htmlFor: id },
    label,
    h('input', { id, type: 'number', min: 0, step: step || 1, value, placeholder: 'no limit', onChange: (e) => onChange(e.target.value) })
  );
}

function Settings({ settings, onChange }) {
  const set = (key) => (value) => onChange({ ...settings, [key]: value });
  return h(
    'section',
    { className: 'card' },
    h('h2', null, 'Compression settings'),
    h(
      'div',
      { className: 'fields' },
      h(NumberField, { id: 'image-max-width', label: 'Image max width', value: settings.imageMaxWidth, onChange: set('imageMaxWidth') }),
      h(NumberField, { id: 'image-max-height', label: 'Image max height', value: settings.imageMaxHeight, onChange: set('imageMaxHeight') }),
      h(NumberField, { id: 'video-max-width', label: 'Video max width', value: settings.videoMaxWidth, onChange: set('videoMaxWidth') }),
      h(NumberField, { id: 'video-max-height', label: 'Video max height', value: settings.videoMaxHeight, onChange: set('videoMaxHeight') }),
      h(NumberField, { id: 'max-duration', label: 'Video max length (s)', value: settings.maxDurationSec, onChange: set('maxDurationSec'), step: 0.5 }),
      h(
        'label',
        { className: 'field', htmlFor: 'on-too-long' },
        'Too-long video',
        h(
          'select',
          { id: 'on-too-long', value: settings.onTooLong, onChange: (e) => set('onTooLong')(e.target.value) },
          h('option', { value: 'reject' }, 'Reject'),
          h('option', { value: 'trim' }, 'Trim to max length')
        )
      )
    ),
    h('p', { className: 'muted' }, 'Empty fields mean no limit. Sizes are a box: the output fits inside it and is never upscaled.')
  );
}

function App() {
  const [uploads, setUploads] = useState([]); // [{ cid, kind, mime, trimmed }]
  const [settings, setSettings] = useState(INITIAL_SETTINGS);

  // Memoized so MediaUploader's callbacks only change when a setting does.
  const imageOptions = useMemo(
    () => ({ maxWidth: numberOrNull(settings.imageMaxWidth), maxHeight: numberOrNull(settings.imageMaxHeight) }),
    [settings.imageMaxWidth, settings.imageMaxHeight]
  );
  const videoOptions = useMemo(
    () => ({
      maxWidth: numberOrNull(settings.videoMaxWidth),
      maxHeight: numberOrNull(settings.videoMaxHeight),
      maxDurationSec: numberOrNull(settings.maxDurationSec),
      onTooLong: settings.onTooLong,
    }),
    [settings.videoMaxWidth, settings.videoMaxHeight, settings.maxDurationSec, settings.onTooLong]
  );

  const onUploaded = useCallback((cid, info) => {
    setUploads((prev) => (prev.some((u) => u.cid === cid) ? prev : [{ cid, ...info }, ...prev]));
  }, []);

  return h(
    'main',
    null,
    h('h1', null, 'media-compressor React demo'),
    h('p', { className: 'backend' }, 'Backend: ', h('strong', null, backend.label)),
    h(Settings, { settings, onChange: setSettings }),
    h(
      'section',
      { className: 'card' },
      h('h2', null, 'MediaUploader'),
      h(MediaUploader, {
        uploadMedia: backend.uploadMedia,
        fetchMedia: backend.fetchMedia,
        onUploaded,
        imageOptions,
        videoOptions,
      })
    ),
    h(
      'section',
      { className: 'card' },
      h('h2', null, `Uploaded this session (${uploads.length})`),
      uploads.length === 0
        ? h('p', { className: 'muted' }, 'Nothing yet. Each upload is re-fetched by CID through MediaViewer.')
        : h(
            'ul',
            { className: 'gallery' },
            uploads.map((u) =>
              h(
                'li',
                { key: u.cid },
                h(MediaViewer, { imageCid: u.cid, fetchMedia: backend.fetchMedia, alt: u.cid }),
                h('code', null, u.cid),
                h('span', { className: 'muted' }, ` ${u.mime}${u.trimmed ? ' (trimmed)' : ''}`)
              )
            )
          )
    )
  );
}

createRoot(document.getElementById('root')).render(h(App));
