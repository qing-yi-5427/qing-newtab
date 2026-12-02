/** Wallpaper source selection and visual treatments. */

import * as storage from './storage.js';
import * as state from './state.js';

const BING_API =
  'https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN';

let wallpaperEl = null;
let overlayEl = null;
let refreshVersion = 0;

function todayKey() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function validImageUrl(value) {
  const url = String(value || '');
  return url.startsWith('data:image/') || url.startsWith('blob:') || /^https?:\/\//i.test(url);
}

function applyEffects(settings) {
  const blur = Math.max(0, Math.min(20, Number(settings.wallpaperBlur) || 0));
  const dim = Math.max(0, Math.min(75, Number(settings.wallpaperDim) || 0));
  const panelStrength = Math.max(0, Math.min(30, Number(settings.glassBlur) || 0));
  wallpaperEl.style.filter = blur > 0 ? `blur(${blur}px)` : 'none';
  wallpaperEl.style.transform = blur > 0 ? `scale(${1 + blur / 300})` : 'none';
  // CSS chooses a dark or light overlay from the active theme. Keeping only
  // the opacity here avoids darkening a light theme underneath dark text.
  document.documentElement.style.setProperty('--wallpaper-dim', String(dim / 100));
  document.documentElement.style.setProperty('--panel-strength', String(panelStrength / 100));
}

function setWallpaper(url, fade = false) {
  wallpaperEl.style.backgroundImage = validImageUrl(url)
    ? `url("${String(url).replace(/["\\]/g, '\\$&')}")`
    : '';
  wallpaperEl.classList.toggle('loaded', fade);
}

async function fetchBing() {
  try {
    const response = await fetch(BING_API);
    if (!response.ok) return null;
    const data = await response.json();
    const path = data.images?.[0]?.url;
    return path ? new URL(path, 'https://www.bing.com').href : null;
  } catch {
    return null;
  }
}

async function refresh(initialSettings) {
  if (!wallpaperEl || !overlayEl) return;
  const version = ++refreshVersion;
  const settings = initialSettings || await state.getDisplaySettings();
  applyEffects(settings);

  const source = settings.wallpaperSource || (settings.wallpaperEnabled ? 'bing' : 'gradient');
  if (source === 'gradient') {
    setWallpaper('');
    return;
  }
  if (source === 'custom') {
    const wallpaper = await storage.getCustomWallpaper();
    if (version === refreshVersion) setWallpaper(wallpaper);
    return;
  }

  const key = todayKey();
  const cached = await storage.getCachedWallpaper(key);
  if (version !== refreshVersion) return;
  if (cached) {
    setWallpaper(cached);
    return;
  }

  const fresh = await fetchBing();
  if (!fresh || version !== refreshVersion) return;
  setWallpaper(fresh, !cached);
  await storage.setCachedWallpaper(key, fresh);
}

export function initWallpaper(initialSettings) {
  wallpaperEl = document.getElementById('wallpaper');
  overlayEl = document.getElementById('overlay');
  refresh(initialSettings);
  state.subscribe((changedKeys) => {
    const wallpaperKeys = ['wallpaperSource', 'wallpaperBlur', 'wallpaperDim', 'glassBlur', 'customWallpaper'];
    if (!changedKeys || changedKeys.some((key) => ['wallpaperSource', 'customWallpaper'].includes(key))) {
      refresh();
    } else if (changedKeys.some((key) => wallpaperKeys.includes(key))) {
      // Effect sliders do not need to fetch or decode the wallpaper again.
      void state.getDisplaySettings().then(applyEffects);
    }
  });
}
