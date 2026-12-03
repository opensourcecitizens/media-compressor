// examples/react/demo/main.js — browser demo for MediaUploader + MediaViewer.
// `npm run react:browser` from examples/. By default uploads go to an
// in-memory stub (stubs.js); set the VITE_IPFS_* variables (see
// .env.example) to talk to a real IPFS proxy over http instead.

import React, { useCallback, useState } from 'react';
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

function App() {
  const [uploads, setUploads] = useState([]); // [{ cid, kind, mime }]

  const onUploaded = useCallback((cid, info) => {
    setUploads((prev) => (prev.some((u) => u.cid === cid) ? prev : [{ cid, ...info }, ...prev]));
  }, []);

  return h(
    'main',
    null,
    h('h1', null, 'media-compressor React demo'),
    h('p', { className: 'backend' }, 'Backend: ', h('strong', null, backend.label)),
    h(
      'section',
      { className: 'card' },
      h('h2', null, 'MediaUploader'),
      h(MediaUploader, {
        uploadMedia: backend.uploadMedia,
        fetchMedia: backend.fetchMedia,
        onUploaded,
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
                h('span', { className: 'muted' }, ` ${u.mime}`)
              )
            )
          )
    )
  );
}

createRoot(document.getElementById('root')).render(h(App));
