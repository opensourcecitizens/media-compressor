'use strict';

// transport.js — ws/http fetch AND upload, for RN. createWsFetcher/
// createHttpFetcher are ported byte-for-byte from js/examples/react/
// fetchers.js: fetch/WebSocket/AbortController are the same Living
// Standard APIs in RN as in a browser (RN's WebSocket supports the same
// `protocols` subprotocol argument and `binaryType = 'arraybuffer'`), so
// zero platform-specific changes were needed for the fetch half. The
// upload half is new — mirrors js/examples/lib/connectors'
// IpfsConnector.upload() (ws: send raw bytes, single text reply; http:
// POST octet-stream, text reply). Either reply is `{"cid":...}` JSON or,
// from older proxies, the bare CID; parseCidReply handles both.
//
// Same gap as the web fetchers: no per-call cancellation on IpfsConnector
// itself is why this exists as a standalone function set rather than a
// thin wrapper around that class.

export function createWsFetcher({ wsUrl, jwtToken, hostname }) {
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

export function createHttpFetcher({ httpUrl, jwtToken, hostname }) {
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

/**
 * The persist endpoint replies with JSON, `{"cid":"Qm..."}`; older proxies
 * replied with the bare CID as text. Accepts either and returns the CID
 * alone, so it can be passed straight to a fetcher.
 */
export function parseCidReply(text) {
  const reply = String(text).trim();
  if (!reply.startsWith('{')) return reply;
  let cid;
  try {
    cid = JSON.parse(reply).cid;
  } catch {
    throw new Error(`persist reply is not valid JSON: ${reply.slice(0, 100)}`);
  }
  if (typeof cid !== 'string' || !cid) throw new Error(`persist reply has no cid: ${reply.slice(0, 100)}`);
  return cid;
}

// A Uint8Array can be a view onto part of a larger buffer; send only its bytes.
function exactBuffer(bytes) {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** Builds an `upload(bytes) => Promise<cid>` function over the IPFS proxy's websocket. */
export function createWsUploader({ wsUrl, jwtToken, hostname }) {
  return function upload(bytes) {
    return new Promise((resolve, reject) => {
      const url = hostname ? `${wsUrl}?append_header_host=${encodeURIComponent(hostname)}` : wsUrl;
      const socket = new WebSocket(url, ['Bearer', jwtToken]);
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => socket.send(exactBuffer(bytes));
      socket.onmessage = (event) => {
        resolve(parseCidReply(typeof event.data === 'string' ? event.data : String(event.data)));
        socket.close();
      };
      socket.onerror = reject;
    });
  };
}

/** Builds an `upload(bytes) => Promise<cid>` function over a plain authed POST. */
export function createHttpUploader({ httpUrl, jwtToken, hostname }) {
  return async function upload(bytes) {
    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwtToken}`,
        'X-Forwarded-Host': hostname,
        'Content-Type': 'application/octet-stream',
      },
      body: exactBuffer(bytes),
    });
    if (response.status === 413) {
      throw new Error(`persist failed: HTTP 413, ${bytes.byteLength} bytes is over the server's upload size limit (nginx's default client_max_body_size is 1 MB)`);
    }
    if (!response.ok) throw new Error(`persist failed: HTTP ${response.status}`);
    return parseCidReply(await response.text());
  };
}
