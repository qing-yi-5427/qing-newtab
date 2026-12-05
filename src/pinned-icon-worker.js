import { PINNED_ICON_CACHE, PINNED_ICON_PATH, remoteIconUrl } from './pinned-icon-cache.js';

const MAX_ICONS = 128;
const pending = new Map();

// Keep cache fills independent of settings writes and finish them even if the tab closes.
export function rememberPinnedIcon(source) {
  const key = remoteIconUrl(source)?.href;
  if (!key) return Promise.resolve(false);
  if (pending.has(key)) return pending.get(key);
  const saving = saveCopy(key).finally(() => pending.delete(key));
  pending.set(key, saving);
  return saving;
}

async function saveCopy(key) {
  const cache = await caches.open(PINNED_ICON_CACHE);
  // Reuse the browser's HTTP cache for the first copy when the server permits.
  // Opaque responses stay opaque and are served exclusively to <img> requests.
  const response = await fetch(key, {
    mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'force-cache',
  });
  if (response.type !== 'opaque' && !response.ok) return false;
  await cache.put(key, response);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ICONS)).map(old => cache.delete(old)));
  return true;
}

globalThis.addEventListener?.('activate', event => event.waitUntil(clients.claim()));
globalThis.addEventListener?.('fetch', event => {
  const { request } = event;
  if (request.destination !== 'image' || request.mode !== 'no-cors' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== PINNED_ICON_PATH) return;
  const key = remoteIconUrl(url.searchParams.get('source'))?.href;
  if (!key) return;
  event.respondWith(caches.match(key, { cacheName: PINNED_ICON_CACHE })
    .then(response => response || Response.error()));
});
