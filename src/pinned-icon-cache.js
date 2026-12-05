/** Only pinned shortcuts retain network images. Uploads and generated icons are already local. */
export const PINNED_ICON_CACHE = 'qing-pinned-icons-v1';
export const PINNED_ICON_PATH = '/cached-shortcut-icon';

let cachedKeys;

export function resetPinnedIconIndex() {
  cachedKeys = undefined;
}

function getPinnedIconKeys() {
  // A single metadata read per tab avoids missing-image requests during discovery.
  cachedKeys ??= caches.open(PINNED_ICON_CACHE)
    .then(cache => cache.keys())
    .then(keys => new Set(keys.map(request => request.url)))
    .catch(() => new Set());
  return cachedKeys;
}

export function remoteIconUrl(source) {
  if (typeof source !== 'string' || !/^https?:\/\//i.test(source)) return null;
  try {
    const url = new URL(source);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

/** Read the saved image first. A missing or unreadable copy falls back to the original image loader. */
export function loadPinnedIcon(image, source, minimumSize = 1) {
  const url = remoteIconUrl(source);
  if (!url || !globalThis.chrome?.runtime?.id) {
    image.src = source;
    return;
  }
  const fragment = url.hash;
  url.hash = '';
  const key = url.href;
  const originalError = image.onerror;
  const loadOriginal = (keys) => {
    image.onerror = originalError;
    image.addEventListener('load', () => {
      if (image.naturalWidth >= minimumSize && image.naturalHeight >= minimumSize) {
        void chrome.runtime.sendMessage({ type: 'remember-shortcut-icon', source: key })
          .then(saved => { if (saved) keys?.add(key); }).catch(() => {});
      }
    }, { once: true });
    image.src = source;
  };
  if (!navigator.serviceWorker?.controller || !globalThis.caches) {
    loadOriginal();
    return;
  }
  void getPinnedIconKeys().then(keys => {
    if (!keys.has(key)) {
      loadOriginal(keys);
      return;
    }
    image.onerror = () => {
      keys.delete(key);
      loadOriginal(keys);
    };
    const local = new URL(chrome.runtime.getURL(PINNED_ICON_PATH));
    local.searchParams.set('source', key);
    local.hash = fragment;
    image.src = local.href;
  });
}
