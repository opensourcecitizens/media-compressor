// examples/react/demo/stubs.js — in-memory stand-ins for an IPFS proxy, so
// the browser demo runs with no server. Same contracts as fetchers.js:
//   uploadMedia(blob, { signal }) => Promise<cid>
//   fetchMedia(id, { onBytes, onError }) => cancelFn
// Bytes live in a Map for the page's lifetime; a reload forgets them.

const LATENCY_MS = 400; // enough to see the "uploading…" / "Retrieving media…" states

function abortError() {
  const error = new Error('upload aborted');
  error.name = 'AbortError';
  return error;
}

// A CID-looking id derived from the content, so re-uploading the same
// compressed bytes gives the same id, as real IPFS would.
async function fakeCid(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `stub-${hex}`;
}

export function createStubStore() {
  const store = new Map();

  function uploadMedia(blob, { signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(abortError());
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError());
      };
      const timer = setTimeout(async () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        try {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const cid = await fakeCid(bytes);
          store.set(cid, bytes);
          resolve(cid);
        } catch (error) {
          reject(error);
        }
      }, LATENCY_MS);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function fetchMedia(id, { onBytes, onError }) {
    const timer = setTimeout(() => {
      const bytes = store.get(id);
      if (bytes) onBytes(bytes);
      else onError(new Error(`stub store has no entry for ${id}`));
    }, LATENCY_MS);
    return () => clearTimeout(timer);
  }

  return { uploadMedia, fetchMedia, store };
}
