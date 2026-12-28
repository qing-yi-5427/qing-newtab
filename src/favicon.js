/**
 * favicon.js
 *
 * Generates zero-network "letter avatars" (inline SVG) for shortcuts and
 * bookmarks, and resolves real icons through a high-resolution icon service
 * with site-owned endpoints as fallbacks.
 *
 * Letter avatars: first character uppercased, white text, background colour
 * deterministically hashed from the label (stable across renders). The SVG is
 * returned as a string for direct `innerHTML` injection (no network, no data
 * URL overhead).
 */

import { loadPinnedIcon } from './pinned-icon-cache.js';
import { LETTER_PALETTE } from './config.js';
import * as storage from './storage.js';

// Some sites publish only a 16 px favicon even though an official high-
// resolution application icon exists. Keep these narrow overrides explicit;
// the generic fallback chain remains responsible for every other site.
const HIGH_RES_ICON_OVERRIDES = new Map([
  ['miyoushe.com', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/a7/e3/e9/a7e3e9df-0f89-5369-ab35-0017a9025bd9/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/256x256bb.jpg'],
  ['bbs.mihoyo.com', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/a7/e3/e9/a7e3e9df-0f89-5369-ab35-0017a9025bd9/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/256x256bb.jpg'],
  ['jd.com', 'https://files.codelife.cc/icons/jd.svg'],
  ['email.163.com', 'https://files.codelife.cc/icons/eb58486c2f648735.png'],
  ['mail.163.com', 'https://files.codelife.cc/icons/eb58486c2f648735.png'],
  ['pan.baidu.com', 'https://files.codelife.cc/icons/pan-baidu.svg'],
  ['twitter.com', 'https://files.codelife.cc/icons/x.com.svg'],
  ['x.com', 'https://files.codelife.cc/icons/x.com.svg'],
  ['2dfan.com', 'https://files.codelife.cc/icons/5a3cc7bb7abcde1715cb29bf.png'],
  ['bbs.mikocon.com', 'https://files.codelife.cc/website/user_e36N5keRReUD-q1AQiWcT.png'],
]);

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** Stable 32-bit-ish string hash. @returns {number} non-negative int */
function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

/** Map a label to a stable palette colour. */
export function colorFor(str) {
  return LETTER_PALETTE[hashString(str || 'x') % LETTER_PALETTE.length];
}

/** Extract a clean host (no leading www.) from a URL, or '' on failure. */
export function hostFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isIpAddress(hostname) {
  return hostname.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

/** Do not disclose private/intranet hostnames to public icon services. */
export function isPrivateIconHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return !host.includes('.')
    || isIpAddress(host)
    || ['.local', '.lan', '.internal', '.home', '.home.arpa', '.localhost'].some((suffix) => host.endsWith(suffix));
}

function usesServiceIcons(url) {
  return Boolean(url.port) || isPrivateIconHost(url.hostname);
}

// A NAS may host several apps on one port as well as on several ports.
// Only site-owned fallback URLs are saved for such pages, so routing queries,
// fragments and credentials need not be copied to the cache.
export function faviconCacheKey(url) {
  try {
    const page = new URL(url);
    if (!['https:', 'http:'].includes(page.protocol)) return '';
    return usesServiceIcons(page) ? page.origin + page.pathname : page.origin;
  } catch {
    return '';
  }
}

function browserFaviconUrl(pageUrl) {
  try {
    if (!globalThis.chrome?.runtime?.getURL) return '';
    const iconUrl = new URL(chrome.runtime.getURL('/_favicon/'));
    iconUrl.searchParams.set('pageUrl', pageUrl);
    iconUrl.searchParams.set('size', '128');
    iconUrl.searchParams.set('fallbackToHost', '0');
    return iconUrl.href;
  } catch {
    return '';
  }
}

function siteIconCandidates(base) {
  return [
    `${base}/favicon.svg`,
    `${base}/favicon-192x192.png`,
    `${base}/apple-touch-icon.png`,
    `${base}/favicon-96x96.png`,
    `${base}/favicon.png`,
    `${base}/favicon.ico`,
  ];
}

function publicParentHost(hostname) {
  const labels = hostname.replace(/^www\./, '').split('.');
  return labels.length > 2 ? labels.slice(1).join('.') : '';
}

/**
 * Build an inline SVG letter avatar string.
 * @param {string} name label used for the letter + colour
 * @param {number} [size=40] rendered pixel size (viewBox is fixed at 40)
 * @returns {string} SVG markup
 */
export function letterAvatarSVG(name, size = 40, { transparent = false } = {}) {
  const ch = (name || '?').trim().charAt(0).toUpperCase() || '?';
  const color = colorFor(name || 'x');
  // Font units belong to the fixed 40x40 viewBox, not the rendered pixel size.
  // Deriving this value from `size` made 18 px bookmark avatars use a tiny
  // 9-unit glyph (about 4 px after viewBox scaling), while large shortcut
  // avatars could overflow. A fixed viewBox-relative size keeps every avatar
  // readable and proportional at all configured UI scales.
  const fontSize = 22;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 40 40" role="img" aria-hidden="true">` +
    (transparent ? '' : `<rect width="40" height="40" rx="8" fill="${color}"/>`) +
    `<text x="20" y="21" font-family="-apple-system,Segoe UI,Roboto,Arial,sans-serif" ` +
    `font-size="${fontSize}" font-weight="700" fill="#ffffff" text-anchor="middle" ` +
    `dominant-baseline="central">${escapeHtml(ch)}</text></svg>`
  );
}

/**
 * Return site-owned icon candidates from highest to lowest expected quality.
 * Loading them as <img> resources does not require broad host permissions.
 * @param {string} url
 * @returns {string[]}
 */
export function faviconCandidates(url, { preferPageIcon = false } = {}) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const candidates = [];
    const service = usesServiceIcons(parsed);
    if (service || preferPageIcon) {
      parsed.username = '';
      parsed.password = '';
      const browserIcon = browserFaviconUrl(parsed.href);
      if (browserIcon) candidates.push(browserIcon);
    }
    if (service) {
      // For reverse-proxied apps, an icon at the server root can belong to
      // a different service. Look alongside the bookmarked app instead.
      const directory = parsed.pathname.replace(/\/[^/]+\.[^/]+$/, '/').replace(/\/$/, '');
      return [...candidates, ...siteIconCandidates(parsed.origin + directory)];
    }

    const highResolutionOverride = HIGH_RES_ICON_OVERRIDES.get(host);
    if (highResolutionOverride) candidates.push(highResolutionOverride);

    // Ask for the largest available official asset first. Pinned shortcuts also retain the successful image locally.
    candidates.push(
      `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(parsed.origin)}&sz=256`,
      `https://favicon.im/${encodeURIComponent(host)}?larger=true&throw-error-on-404=true`,
      ...siteIconCandidates(parsed.origin),
    );

    const parentHost = publicParentHost(host);
    if (parentHost && !isPrivateIconHost(parentHost)) {
      const parentOrigin = `${parsed.protocol}//${parentHost}`;
      candidates.push(
        `https://favicon.im/${encodeURIComponent(parentHost)}?larger=true&throw-error-on-404=true`,
        ...siteIconCandidates(parentOrigin),
      );
    }
    // Edge's public-site favicon endpoint may report a 128 px canvas while
    // merely enlarging a 16 px icon. Do not accept that pseudo-HD fallback;
    // a crisp letter is preferable when no real high-resolution source exists.
    return [...new Set(candidates)];
  } catch {
    return [];
  }
}

// Edge returns a decoded stock image for an unknown page. Compare against
// the current browser's own missing-icon image, preserving genuine small icons.
let missingBrowserIcon;
let missingIconTheme;
function iconPixels(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  return new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
}

async function isMissingBrowserIcon(image) {
  try {
    const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches;
    if (!missingBrowserIcon || missingIconTheme !== dark) {
      missingIconTheme = dark;
      const sample = new Image();
      sample.src = browserFaviconUrl('https://missing-favicon.invalid/');
      missingBrowserIcon = sample.decode().then(() => ({
        width: sample.naturalWidth, height: sample.naturalHeight, pixels: iconPixels(sample),
      }));
    }
    const sample = await missingBrowserIcon;
    return image.naturalWidth === sample.width && image.naturalHeight === sample.height
      && iconPixels(image).every((pixel, index) => pixel === sample.pixels[index]);
  } catch {
    return true;
  }
}

/** Load a website icon, preferring the source that succeeded on a previous tab. */
export function renderWebsiteIcon(container, {
  url,
  label,
  iconMode = 'favicon',
  cachedUrl = null,
  size = 40,
  minimumSourceSize = 64,
  loading = 'eager',
  pinned = false,
  preferPageIcon = false,
} = {}) {
  const host = hostFromUrl(url);
  const renderToken = {};
  container.iconRenderToken = renderToken;

  const showLetter = () => {
    if (container.iconRenderToken !== renderToken) return;
    container.innerHTML = letterAvatarSVG(label || host || '?', size);
  };
  if (iconMode !== 'favicon' || !host) {
    showLetter();
    return;
  }

  const cacheKey = faviconCacheKey(url);
  const candidates = faviconCandidates(url, { preferPageIcon });
  const browserSource = candidates[0]?.startsWith('chrome-extension://') ? candidates[0] : null;
  const sitePrefix = preferPageIcon ? new URL(url).origin + '/' : null;
  // Try the exact browser page first: a visit may have discovered a better
  // icon since the fallback was saved. Ignore hints from another service.
  const savedIndex = candidates.indexOf(cachedUrl);
  if (savedIndex >= 0 && cachedUrl !== browserSource) {
    candidates.splice(savedIndex, 1);
    candidates.splice(browserSource ? 1 : 0, 0, cachedUrl);
  }
  let candidateIndex = -1;
  const loadSource = (source, fromCache = false) => {
    // A site's actual 16px favicon fits a bookmark, including when Edge has
    // it locally. Keep the quality threshold for third-party search results.
    const requiredSize = preferPageIcon && (source === browserSource || source.startsWith(sitePrefix))
      ? Math.min(minimumSourceSize, 16) : minimumSourceSize;
    const nextImage = document.createElement('img');
    nextImage.className = 'site-icon';
    nextImage.alt = label || '网站图标';
    nextImage.referrerPolicy = 'no-referrer';
    nextImage.loading = loading;
    nextImage.decoding = fromCache ? 'sync' : 'async';
    nextImage.onerror = () => {
      if (container.iconRenderToken !== renderToken) return;
      if (fromCache) {
        void storage.removeCachedFavicon(cacheKey).catch(() => {});
        showLetter();
      }
      tryNext();
    };
    nextImage.onload = async () => {
      if (container.iconRenderToken !== renderToken) return;
      const rejected = nextImage.naturalWidth < requiredSize || nextImage.naturalHeight < requiredSize
        || (source === browserSource && await isMissingBrowserIcon(nextImage));
      if (container.iconRenderToken !== renderToken) return;
      if (rejected) {
        if (fromCache) {
          void storage.removeCachedFavicon(cacheKey).catch(() => {});
          showLetter();
        }
        tryNext();
        return;
      }
      nextImage.style.cssText = '';
      container.replaceChildren(nextImage);
      if (!fromCache && source !== browserSource) {
        void storage.setCachedFavicon(cacheKey, source).catch(() => {});
      }
    };
    if (fromCache) {
      container.replaceChildren(nextImage);
    } else if (loading === 'lazy') {
      // Chromium only schedules a lazy image after it is attached. Keep the
      // letter visible while the attached image is loading or trying fallbacks.
      container.querySelector('img.site-icon')?.remove();
      container.style.position = 'relative';
      nextImage.style.cssText = 'position:absolute;inset:0;margin:auto;opacity:0;pointer-events:none';
      container.appendChild(nextImage);
    }
    if (pinned) loadPinnedIcon(nextImage, source, requiredSize);
    else nextImage.src = source;
  };

  const tryNext = () => {
    if (container.iconRenderToken !== renderToken) return;
    candidateIndex += 1;
    if (candidateIndex >= candidates.length) {
      showLetter();
      return;
    }
    const source = candidates[candidateIndex];
    loadSource(source, source === cachedUrl);
  };

  showLetter();
  tryNext();
}

/** Batch-load cached sources for a set of page URLs. */
export async function cachedFaviconSources(urls) {
  return storage.getCachedFavicons((urls || []).map(faviconCacheKey));
}

/** Backward-compatible helper returning the preferred high-resolution icon. */
export async function fetchFaviconDataUrl(url) {
  return faviconCandidates(url)[0] || null;
}
