'use strict';

// config.js — API settings for this example, read from .env.local
// (git-ignored; template in .env.example) so the token, host and proxy
// URLs aren't committed. Expo loads .env.local at `npx expo start` and
// inlines each EXPO_PUBLIC_* value into the bundle, which means:
//   - each must be read as a literal `process.env.EXPO_PUBLIC_NAME`
//     (no destructuring or computed keys), or it won't be inlined;
//   - the values are readable by anyone with the app. Out of git is not
//     secret: use dev tokens only.
//
// Nothing here throws when a value is missing, so saving to the phone
// works without any of it; uploads and retrieval report what's missing
// via missingConfig().

export const JWT_ACCESS_TOKEN = process.env.EXPO_PUBLIC_IPFS_JWT;
export const HOST = process.env.EXPO_PUBLIC_IPFS_HOST;

export const HTTP_PERSIST_URL = process.env.EXPO_PUBLIC_IPFS_HTTP_PERSIST_URL;
export const HTTP_RETRIEVE_URL = process.env.EXPO_PUBLIC_IPFS_HTTP_RETRIEVE_URL;
export const WS_PERSIST_URL = process.env.EXPO_PUBLIC_IPFS_WS_PERSIST_URL;
export const WS_RETRIEVE_URL = process.env.EXPO_PUBLIC_IPFS_WS_RETRIEVE_URL;

export const MAX_UPLOAD_VIDEO_DURATION_SEC = 30; // same hard rule as the Node/web examples' --max-duration default

const SETTINGS = {
  EXPO_PUBLIC_IPFS_JWT: JWT_ACCESS_TOKEN,
  EXPO_PUBLIC_IPFS_HOST: HOST,
  EXPO_PUBLIC_IPFS_HTTP_PERSIST_URL: HTTP_PERSIST_URL,
  EXPO_PUBLIC_IPFS_HTTP_RETRIEVE_URL: HTTP_RETRIEVE_URL,
  EXPO_PUBLIC_IPFS_WS_PERSIST_URL: WS_PERSIST_URL,
  EXPO_PUBLIC_IPFS_WS_RETRIEVE_URL: WS_RETRIEVE_URL,
};

const URL_SETTING = {
  persist: { http: 'EXPO_PUBLIC_IPFS_HTTP_PERSIST_URL', ws: 'EXPO_PUBLIC_IPFS_WS_PERSIST_URL' },
  retrieve: { http: 'EXPO_PUBLIC_IPFS_HTTP_RETRIEVE_URL', ws: 'EXPO_PUBLIC_IPFS_WS_RETRIEVE_URL' },
};

/**
 * Returns null when everything `action` ('persist' | 'retrieve') over
 * `transport` ('http' | 'ws') needs is set, otherwise a message naming
 * the missing .env.local entries.
 */
export function missingConfig(action, transport) {
  const missing = ['EXPO_PUBLIC_IPFS_JWT', 'EXPO_PUBLIC_IPFS_HOST', URL_SETTING[action][transport]].filter(
    (name) => !SETTINGS[name]
  );
  if (!missing.length) return null;
  return `Not configured: set ${missing.join(', ')} in .env.local (see .env.example), then restart Expo.`;
}
