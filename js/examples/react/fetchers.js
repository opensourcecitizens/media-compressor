'use strict';

// examples/react/fetchers.js — EXAMPLE code, see MediaViewer.js's header.
// The two built-in `fetchMedia` implementations MediaViewer.js's
// `fetchMedia` prop expects: a function shaped (id, { onBytes, onError })
// => cancelFn. Factored out of MediaViewer.js so the component itself
// stays transport-agnostic — it calls whatever `fetchMedia` it's given,
// nothing in it knows ws/http/IPFS exist at all.
//
// These mirror ../lib/connectors' IpfsConnector exactly (JWT as a WS
// subprotocol since the browser WS handshake can't carry an Authorization
// header; a real "Authorization: Bearer" header over http) rather than
// reimplementing a third variant of the same two strategies. They're not
// literally built on IpfsConnector itself, because its query() has no
// per-call cancellation — MediaViewer's cleanup-on-unmount needs one. A
// consumer who already has a connected IpfsConnector instance can still
// use it instead of these, by writing a `fetchMedia`-shaped adapter
// around connector.query() — these two factories are a convenient
// default, not the only option.

/**
 * Builds a `fetchMedia` function that retrieves `id` over the IPFS proxy's
 * websocket endpoint. opts: { wsUrl, jwtToken, hostname }.
 */
function createWsFetcher({ wsUrl, jwtToken, hostname }) {
  return function fetchMedia(id, { onBytes, onError }) {
    let cancelled = false;

    const url = hostname ? `${wsUrl}?append_header_host=${encodeURIComponent(hostname)}` : wsUrl;
    const socket = new WebSocket(url, ['Bearer', jwtToken]);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => socket.send(id);

    socket.onmessage = async (event) => {
      if (cancelled) return;
      const buffer = event.data instanceof ArrayBuffer ? event.data : await event.data.arrayBuffer();
      onBytes(new Uint8Array(buffer));
      socket.close();
    };

    socket.onerror = (error) => {
      if (!cancelled) onError(error);
    };

    return () => {
      cancelled = true;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
    };
  };
}

/**
 * Builds a `fetchMedia` function that retrieves `id` over a plain authed
 * GET, same contract as IpfsConnector.query() over http. opts: { httpUrl,
 * jwtToken, hostname }.
 */
function createHttpFetcher({ httpUrl, jwtToken, hostname }) {
  return function fetchMedia(id, { onBytes, onError }) {
    const controller = new AbortController();

    fetch(`${httpUrl}/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${jwtToken}`,
        'X-Forwarded-Host': hostname,
      },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`retrieve failed: HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        onBytes(new Uint8Array(buffer));
      })
      .catch((error) => {
        if (error.name === 'AbortError') return;
        onError(error);
      });

    return () => controller.abort();
  };
}

// --- uploaders -----------------------------------------------------------
// The persist-side counterpart, for MediaUploader.js's `uploadMedia` prop:
// a function shaped (blob, { signal }) => Promise<cid>. Same two protocols
// as IpfsConnector.upload() (ws: send the bytes, the reply message is the
// CID; http: POST the bytes, the response body is the CID), plus the
// per-call cancellation IpfsConnector lacks.

// The proxy replies with either a bare CID or a JSON body like
// {"cid": "..."} — accept both so callers always get a plain string.
function parseCid(text) {
  const trimmed = String(text).trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed.cid === 'string') return parsed.cid;
    } catch (_) {
      // not JSON after all — fall through to the raw text
    }
  }
  return trimmed;
}

function abortError() {
  const error = new Error('upload aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Builds an `uploadMedia` function that persists a Blob over the IPFS
 * proxy's websocket persist endpoint. opts: { wsUrl, jwtToken, hostname }.
 */
function createWsUploader({ wsUrl, jwtToken, hostname }) {
  return function uploadMedia(blob, { signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(abortError());
        return;
      }

      const url = hostname ? `${wsUrl}?append_header_host=${encodeURIComponent(hostname)}` : wsUrl;
      const socket = new WebSocket(url, ['Bearer', jwtToken]);
      socket.binaryType = 'arraybuffer';
      let settled = false;

      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
        fn(value);
      };
      const onAbort = () => finish(reject, abortError());
      if (signal) signal.addEventListener('abort', onAbort);

      socket.onopen = async () => {
        try {
          socket.send(await blob.arrayBuffer());
        } catch (error) {
          finish(reject, error);
        }
      };
      socket.onmessage = async (event) => {
        const text = typeof event.data === 'string' ? event.data : await new Blob([event.data]).text();
        finish(resolve, parseCid(text));
      };
      socket.onerror = () => finish(reject, new Error('persist failed: websocket error'));
      socket.onclose = () => finish(reject, new Error('persist failed: socket closed before a CID was returned'));
    });
  };
}

/**
 * Builds an `uploadMedia` function that persists a Blob with a plain authed
 * POST, same contract as IpfsConnector.upload() over http. opts: { httpUrl,
 * jwtToken, hostname } — httpUrl is the full persist route.
 */
function createHttpUploader({ httpUrl, jwtToken, hostname }) {
  return async function uploadMedia(blob, { signal } = {}) {
    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwtToken}`,
        'X-Forwarded-Host': hostname,
        'Content-Type': 'application/octet-stream',
      },
      body: blob,
      signal,
    });
    if (!response.ok) throw new Error(`persist failed: HTTP ${response.status}`);
    return parseCid(await response.text());
  };
}

module.exports = {
  createWsFetcher,
  createHttpFetcher,
  createWsUploader,
  createHttpUploader,
};
