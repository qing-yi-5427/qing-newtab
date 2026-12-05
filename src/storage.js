/**
 * storage.js
 *
 * Thin async wrapper over `chrome.storage.local` (Manifest V3) with a
 * transparent `localStorage` fallback so the page also works when opened
 * directly as a file. Also owns the one-time migration of legacy
 * `localStorage` shortcut data into the new storage backend.
 *
 * Storage keys are namespaced via `KEYS` so they stay consistent across modules.
 */

import { DEFAULT_SHORTCUTS, DEFAULT_SETTINGS } from './config.js';
import { PINNED_ICON_CACHE, resetPinnedIconIndex } from './pinned-icon-cache.js';
import { mergeCredentialSettings } from './credential-settings.js';

/** Whether the chrome.storage.local backend is available. */
const hasChrome =
  typeof chrome !== 'undefined' && !!(chrome.storage && chrome.storage.local);
let faviconPruneTimer = null;
const FAVICON_CACHE_VERSION = 4;
const SNAPSHOT_LIMIT = 6;
const hasSync = hasChrome && !!chrome.storage.sync;
let syncTimer = null;
let mutationQueue = Promise.resolve();
const SYNC_ERROR = 'nt_browser_sync_error';

function withDataLock(write) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('nt-data-write', write);
  const task = mutationQueue.then(write);
  mutationQueue = task.catch(() => {});
  return task;
}

// ---------------------------------------------------------------------------
// Low-level get/set
// ---------------------------------------------------------------------------

/**
 * @param {string} key
 * @param {*} def
 * @returns {Promise<*>}
 */
async function rawGet(key, def) {
  if (hasChrome) {
    const r = await chrome.storage.local.get(key);
    return key in r ? r[key] : def;
  }
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? def : JSON.parse(raw);
  } catch {
    return def;
  }
}

/**
 * @param {string} key
 * @param {*} val
 * @returns {Promise<void>}
 */
async function rawSet(key, val) {
  if (hasChrome) {
    await chrome.storage.local.set({ [key]: val });
    return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    throw new Error('本地存储不可用或空间不足');
  }
}

async function setMany(values) {
  if (hasChrome) return chrome.storage.local.set(values);
  // The fallback backend lacks bulk writes. Recover the exact prior strings on failure.
  const previous = new Map();
  try {
    for (const [key, value] of Object.entries(values)) {
      const old = localStorage.getItem(key);
      localStorage.setItem(key, JSON.stringify(value));
      previous.set(key, old);
    }
  } catch {
    for (const key of previous.keys()) localStorage.removeItem(key);
    for (const [key, old] of previous) if (old !== null) localStorage.setItem(key, old);
    throw new Error('本地存储不可用或空间不足');
  }
}

/** @returns {Promise<Record<string, *>>} */
async function rawGetAll() {
  if (hasChrome) return chrome.storage.local.get(null);
  const result = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      try {
        result[key] = JSON.parse(localStorage.getItem(key));
      } catch {
        // Ignore values not owned by this extension's JSON storage wrapper.
      }
    }
  } catch {
    // localStorage can be unavailable for direct-file previews.
  }
  return result;
}

/** @param {string[]} keys */
async function rawRemove(keys) {
  if (!keys.length) return;
  if (hasChrome) {
    await chrome.storage.local.remove(keys);
    return;
  }
  try {
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Ignore unavailable fallback storage.
  }
}

/** Keep only the newest cache entries for the supplied key prefix. */
async function pruneCache(prefix, maxEntries) {
  const all = await rawGetAll();
  const entries = Object.entries(all)
    .filter(([key]) => key.startsWith(prefix))
    .sort(([, a], [, b]) => (b?.cachedAt || 0) - (a?.cachedAt || 0));
  await rawRemove(entries.slice(maxEntries).map(([key]) => key));
}

// ---------------------------------------------------------------------------
// Key helpers
// ---------------------------------------------------------------------------

export const KEYS = {
  shortcuts: 'nt_shortcuts',
  settings: 'nt_settings',
  customWallpaper: 'nt_custom_wallpaper',
  selectedBookmarkFolder: 'nt_selected_bookmark_folder',
  schemaVersion: 'nt_schema_version',
  shortcutSnapshots: 'nt_shortcut_snapshots',
  dataUpdatedAt: 'nt_data_updated_at',
  syncError: SYNC_ERROR,
  /** Wallpaper cached by local date string (YYYY-MM-DD). */
  wallpaper: (date) => `nt_wallpaper_${date}`,
  /** Successful favicon source cached by domain. */
  favicon: (domain) => `nt_favicon_${domain}`,
};

// ---------------------------------------------------------------------------
// Shortcuts
// ---------------------------------------------------------------------------

/** @returns {Promise<Array>} */
export async function getShortcuts() {
  const list = await rawGet(KEYS.shortcuts, null);
  if (Array.isArray(list)) return list;
  return DEFAULT_SHORTCUTS.map((s) => ({ ...s, icon: null }));
}

/** Storage backends may reorder object keys; array order remains significant. */
export function sameShortcutTree(left, right) {
  const canonical = value => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).filter(key => key !== 'syncId' && !(key === 'iconRef' && value.icon?.startsWith?.('data:image/'))).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
  };
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

async function snapshotValues(shortcuts, reason = 'change', owner) {
  if (!Array.isArray(shortcuts)) return {};
  const snapshots = await rawGet(KEYS.shortcutSnapshots, []);
  const next = Array.isArray(snapshots) ? snapshots.slice(-(SNAPSHOT_LIMIT - 1)) : [];
  const latest = next.at(-1)?.shortcuts;
  if (latest && sameShortcutTree(latest, shortcuts)) return {};
  next.push({ createdAt: Date.now(), reason, shortcuts, ...(owner ? { owner } : {}) });
  return { [KEYS.shortcutSnapshots]: next };
}

/** @param {Array} list */
export async function saveShortcuts(list, { snapshot = true, reason = 'change', expected, owner } = {}) {
  const write = async () => {
    // Include the visible defaults in both conflict checks and the first undo.
    const current = await getShortcuts();
    if (expected !== undefined && !sameShortcutTree(current, expected)) {
      throw new Error('快捷方式已在其他操作中变更，请关闭编辑器后重新打开再试。');
    }
    const history = snapshot && !sameShortcutTree(current, list) ? await snapshotValues(current, reason, owner) : {};
    await setMany({ ...history, [KEYS.shortcuts]: list, [KEYS.dataUpdatedAt]: Date.now() });
    scheduleSyncWrite();
  };
  await withDataLock(write);
}

/** Restore and consume the newest automatic shortcut snapshot. */
export async function restoreLastShortcutSnapshot({ expected, owner } = {}) {
  const write = async () => {
    const current = await getShortcuts();
    const snapshots = await rawGet(KEYS.shortcutSnapshots, []);
    if (!Array.isArray(snapshots) || !snapshots.length) return null;
    const latest = snapshots.at(-1);
    if ((expected !== undefined && !sameShortcutTree(current, expected))
        || (owner !== undefined && latest.owner !== owner)) {
      throw new Error('快捷方式已被其他操作修改，无法撤销本页的旧操作。');
    }
    await setMany({
      [KEYS.shortcutSnapshots]: snapshots.slice(0, -1),
      [KEYS.shortcuts]: latest.shortcuts,
      [KEYS.dataUpdatedAt]: Date.now(),
    });
    scheduleSyncWrite();
    return latest.shortcuts;
  };
  return withDataLock(write);
}

export async function getShortcutSnapshotCount() {
  const snapshots = await rawGet(KEYS.shortcutSnapshots, []);
  return Array.isArray(snapshots) ? snapshots.length : 0;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** @returns {Promise<object>} merged with defaults */
export async function getSettings() {
  const s = await rawGet(KEYS.settings, {});
  return mergeCredentialSettings({ ...DEFAULT_SETTINGS, ...s }, {});
}

/** Merge only the supplied changed fields into the latest stored settings. */
export async function saveSettings(patch, { customWallpaper, expectedOrigin } = {}) {
  const write = async () => {
    const current = await rawGet(KEYS.settings, {});
    const settings = mergeCredentialSettings({ ...DEFAULT_SETTINGS, ...current }, patch, expectedOrigin);
    const values = { [KEYS.settings]: settings, [KEYS.dataUpdatedAt]: Date.now() };
    if (customWallpaper !== undefined) values[KEYS.customWallpaper] = customWallpaper;
    await setMany(values);
    return settings;
  };
  let saved;
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    // The origin-wide lock protects read/merge/write across new-tab documents.
    // Saving preferences does not depend on a background worker being available.
    saved = await withDataLock(write);
  } else if (hasChrome && chrome.runtime?.sendMessage) {
    let timer;
    try {
      const result = await Promise.race([
        chrome.runtime.sendMessage({ type: 'save-settings', patch, customWallpaper, expectedOrigin }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('保存超时，请重新加载扩展后重试')), 8000); }),
      ]);
      if (!result?.ok) throw new Error(result?.error || '设置保存失败');
      saved = { ...DEFAULT_SETTINGS, ...result.settings };
    } finally { clearTimeout(timer); }
  } else {
    saved = await withDataLock(write);
  }
  scheduleSyncWrite();
  return saved;
}

export async function importConfiguration(settingsPatch, shortcuts, media = {}) {
  const result = await withDataLock(async () => {
    const current = await getSettings();
    const { llmApiKey, llmApiKeyOrigin, syncEnabled, ...portable } = settingsPatch;
    const settings = mergeCredentialSettings(current, portable);
    const previous = await getShortcuts();
    const history = sameShortcutTree(previous, shortcuts) ? {} : await snapshotValues(previous, 'import');
    await setMany({
      ...history, [KEYS.settings]: settings, [KEYS.shortcuts]: shortcuts, [KEYS.dataUpdatedAt]: Date.now(),
      ...(media.customWallpaper !== undefined ? { [KEYS.customWallpaper]: media.customWallpaper } : {}),
    });
    return settings;
  });
  scheduleSyncWrite();
  return result;
}

function scheduleSyncWrite() {
  if (!hasSync) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void syncFromBrowser().catch(() => {});
  }, 500);
  syncTimer.unref?.();
}

export function getSyncError() { return rawGet(SYNC_ERROR, null); }

async function runSync(options) {
  const { reconcile } = await import('./browser-sync.js');
  return withDataLock(async () => {
    try {
      const result = await reconcile({ get: rawGet, setMany, getSettings, getShortcuts, snapshotValues, sameTree: sameShortcutTree, keys: KEYS }, options);
      return result;
    } catch (error) {
      const detail = { message: error?.message || '浏览器同步失败，请重试。', conflict: error?.code === 'SHORTCUT_CONFLICT' };
      const last = await getSyncError();
      if (last?.message !== detail.message || last?.conflict !== detail.conflict) await rawSet(SYNC_ERROR, detail);
      throw error;
    }
  });
}

export async function syncFromBrowser({ knownSettings, resolution } = {}) {
  if (!hasSync) return { available: false, changed: false };
  const settings = knownSettings || await getSettings();
  if (!settings.syncEnabled) return { available: true, changed: false };
  return runSync({ resolution });
}

export async function setSyncEnabled(enabled, { resolution } = {}) {
  if (!hasSync) return { available: false, changed: false };
  if (enabled) return runSync({ enabling: true, resolution });
  clearTimeout(syncTimer);
  syncTimer = null;
  await withDataLock(async () => {
    const settings = { ...await getSettings(), syncEnabled: false };
    await setMany({ [KEYS.settings]: settings, [SYNC_ERROR]: null });
  });
  return { available: true, changed: false };
}

export async function getCustomWallpaper() {
  const value = await rawGet(KEYS.customWallpaper, '');
  return typeof value === 'string' && value.startsWith('data:image/') ? value : '';
}

export async function saveCustomWallpaper(value) {
  const safe = typeof value === 'string' && value.startsWith('data:image/') ? value : '';
  await rawSet(KEYS.customWallpaper, safe);
}

export async function getSelectedBookmarkFolder() {
  const value = await rawGet(KEYS.selectedBookmarkFolder, '');
  return typeof value === 'string' ? value : '';
}

export async function saveSelectedBookmarkFolder(value) {
  await rawSet(KEYS.selectedBookmarkFolder, String(value || ''));
}

// ---------------------------------------------------------------------------
// Wallpaper cache (by date)
// ---------------------------------------------------------------------------

export async function getCachedWallpaper(date) {
  const cached = await rawGet(KEYS.wallpaper(date), null);
  return typeof cached === 'string' ? cached : cached?.url || null;
}

export async function setCachedWallpaper(date, url) {
  await rawSet(KEYS.wallpaper(date), { url, cachedAt: Date.now() });
  await pruneCache('nt_wallpaper_', 7);
}

// ---------------------------------------------------------------------------
// Favicon cache (by domain)
// ---------------------------------------------------------------------------

export async function getCachedFavicon(domain) {
  const cached = await rawGet(KEYS.favicon(domain), null);
  return cached?.version === FAVICON_CACHE_VERSION && typeof cached.url === 'string'
    ? cached.url : null;
}

export async function setCachedFavicon(domain, url) {
  if (!domain || !url) return;
  await rawSet(KEYS.favicon(domain), {
    url,
    version: FAVICON_CACHE_VERSION,
    cachedAt: Date.now(),
  });
  if (!faviconPruneTimer) {
    faviconPruneTimer = setTimeout(() => {
      faviconPruneTimer = null;
      void pruneCache('nt_favicon_', 128).catch(() => {});
    }, 1800);
    faviconPruneTimer.unref?.();
  }
}

/** Read only the requested favicon keys in one storage operation. */
export async function getCachedFavicons(domains) {
  const uniqueDomains = [...new Set((domains || []).filter(Boolean))];
  if (!uniqueDomains.length) return {};
  const keys = uniqueDomains.map(KEYS.favicon);
  let values;
  if (hasChrome) {
    values = await chrome.storage.local.get(keys);
  } else {
    values = Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await rawGet(key, null)])));
  }
  return Object.fromEntries(uniqueDomains.map((domain) => {
    const cached = values[KEYS.favicon(domain)];
    const url = cached?.version === FAVICON_CACHE_VERSION && typeof cached.url === 'string'
      ? cached.url : null;
    return [domain, url];
  }));
}

export async function removeCachedFavicon(domain) {
  if (!domain) return;
  await rawRemove([KEYS.favicon(domain)]);
}

/** Remove wallpaper/favicon caches without touching user settings or shortcuts. */
export async function clearCaches() {
  const all = await rawGetAll();
  const keys = Object.keys(all).filter(
    (key) => key.startsWith('nt_wallpaper_') || key.startsWith('nt_favicon_')
  );
  await rawRemove(keys);
  let iconCount = 0;
  if (hasChrome && globalThis.caches && await caches.has(PINNED_ICON_CACHE)) {
    const cache = await caches.open(PINNED_ICON_CACHE);
    iconCount = (await cache.keys()).length;
    await caches.delete(PINNED_ICON_CACHE);
  }
  resetPinnedIconIndex();
  return keys.length + iconCount;
}

/** Return a portable backup object containing only user-owned configuration. */
export async function createBackup() {
  const settings = await getSettings();
  const {
    llmApiKey: _privateKey,
    llmApiKeyOrigin: _privateOrigin,
    syncEnabled: _syncEnabled,
    ...safeSettings
  } = settings;
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    settings: safeSettings,
    customWallpaper: await getCustomWallpaper(),
    shortcuts: await getShortcuts(),
  };
}

// ---------------------------------------------------------------------------
// One-time migration from legacy localStorage
// ---------------------------------------------------------------------------

/**
 * Imports legacy `newtab_shortcuts` data (old single-file version) into the
 * new backend exactly once, then removes it. The FOUC theme cache
 * (`nt_theme`) is intentionally left untouched.
 * @returns {Promise<void>}
 */
export async function migrateLocalStorage() {
  try {
    const legacy = localStorage.getItem('newtab_shortcuts');
    if (legacy) {
      const list = JSON.parse(legacy);
      if (Array.isArray(list) && list.length) {
        const current = await rawGet(KEYS.shortcuts, null);
        if (!current) {
          await rawSet(KEYS.shortcuts, list);
        }
      }
      localStorage.removeItem('newtab_shortcuts');
    }
  } catch {
    /* nothing to migrate */
  }

  // v2 changes the default icon strategy from letters to site-owned favicons.
  const version = await rawGet(KEYS.schemaVersion, 1);
  if (version < 2) {
    const settings = await rawGet(KEYS.settings, {});
    settings.iconMode = 'favicon';
    await rawSet(KEYS.settings, settings);
    await rawSet(KEYS.schemaVersion, 2);
  }

  // v3 localises default shortcut names without touching custom user labels.
  if (version < 3) {
    const shortcuts = await rawGet(KEYS.shortcuts, null);
    if (Array.isArray(shortcuts)) {
      shortcuts.forEach((shortcut) => {
        if (shortcut.name === 'Zhihu' && hostFromStoredUrl(shortcut.url) === 'zhihu.com') {
          shortcut.name = '知乎';
        }
        if (shortcut.name === 'Bilibili' && hostFromStoredUrl(shortcut.url) === 'bilibili.com') {
          shortcut.name = '哔哩哔哩';
        }
      });
      await rawSet(KEYS.shortcuts, shortcuts);
    }
    await rawSet(KEYS.schemaVersion, 3);
  }

  // v4 returns the dashboard to a uniform compact shortcut grid.
  if (version < 4) {
    const shortcuts = await rawGet(KEYS.shortcuts, null);
    if (Array.isArray(shortcuts)) {
      await rawSet(KEYS.shortcuts, shortcuts.map((shortcut) => ({
        ...shortcut,
        size: '1x1',
      })));
    }
    await rawSet(KEYS.schemaVersion, 4);
  }

  // v5 keeps large custom wallpaper data outside the frequently-read settings object.
  if (version < 5) {
    const settings = await rawGet(KEYS.settings, {});
    if (typeof settings.customWallpaper === 'string' && settings.customWallpaper.startsWith('data:image/')) {
      await rawSet(KEYS.customWallpaper, settings.customWallpaper);
    }
    delete settings.customWallpaper;
    await rawSet(KEYS.settings, settings);
    await rawSet(KEYS.schemaVersion, 5);
  }
}

function hostFromStoredUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
