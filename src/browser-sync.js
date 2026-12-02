/** Browser account synchronization, loaded only for opted-in profiles. */
import { DEFAULT_SETTINGS } from './config.js';
import { mergeCredentialSettings } from './credential-settings.js';

import { same, identify, mergeShortcutTrees, conflict } from './shortcut-sync.js';

const META = 'nt_sync_v2_meta';
const LEGACY_META = 'nt_sync_meta';
const CHUNK = 'nt_sync_tree_';
const FIELD = 'nt_sync_field_';
const LEGACY_CHUNK = 'nt_sync_shortcuts_';
const LEGACY_SETTINGS = 'nt_sync_settings';
const BASE = 'nt_browser_sync_base';
export const SYNC_ERROR = 'nt_browser_sync_error';
const encoder = new TextEncoder();
const byteLength = (value) => encoder.encode(value).byteLength;
const fields = Object.keys(DEFAULT_SETTINGS).filter(key => !['llmApiKey', 'syncEnabled'].includes(key));

function cloudSettings(settings) {
  return Object.fromEntries(fields.map(key => [key, settings[key]]));
}

// Local images have a portable identity. A second device can reorder or rename a shortcut
// without either transmitting the original image or erasing it on the source device.
async function portableTree(items, images) {
  return Promise.all(items.map(async item => {
    if (item.type === 'folder' && Array.isArray(item.children)) {
      return { ...item, children: await portableTree(item.children, images) };
    }
    if (typeof item.icon === 'string' && item.icon.startsWith('data:image/')) {
      let iconRef = item.iconRef;
      if (!/^[a-f0-9]{64}$/.test(iconRef || '')) {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(item.icon)));
        iconRef = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      }
      images.set(iconRef, item.icon);
      images.set(item.syncId, item.icon);
      return { ...item, icon: null, iconRef };
    }
    if (item.icon && item.iconRef) {
      const { iconRef, ...updated } = item;
      return updated;
    }
    return { ...item };
  }));
}

function restoreImages(items, images, legacyIcons) {
  return items.map(item => {
    if (item.type === 'folder' && Array.isArray(item.children)) {
      return { ...item, children: restoreImages(item.children, images, legacyIcons) };
    }
    const image = item.iconRef ? (images.get(item.syncId) || images.get(item.iconRef)) : legacyIcons?.get(item.url);
    return !item.icon && image ? { ...item, icon: image } : item;
  });
}

function legacyImages(items, map = new Map()) {
  for (const item of items) {
    if (Array.isArray(item.children)) legacyImages(item.children, map);
    else if (typeof item.icon === 'string' && item.icon.startsWith('data:image/')) map.set(item.url, item.icon);
  }
  return map;
}

function decode(all) {
  const meta = all[META] || all[LEGACY_META];
  if (!meta) return null;
  const invalid = () => { throw new Error('云端数据尚未完整到达，请稍后重试。'); };
  if (!Number.isInteger(meta.chunkCount) || meta.chunkCount < 1 || meta.chunkCount > 512) invalid();
  const chunks = Array.from({ length: meta.chunkCount }, (_, i) => all[(meta.version === 2 ? CHUNK : LEGACY_CHUNK) + i]);
  if (meta.version === 2) {
    if (!meta.revision || chunks.some(c => c?.revision !== meta.revision || typeof c.text !== 'string')) invalid();
    let tree;
    try { tree = JSON.parse(chunks.map(c => c.text).join('')); } catch { invalid(); }
    if (!Array.isArray(tree)) invalid();
    const settings = Object.fromEntries(fields.map(key => [key, all[FIELD + key] ?? DEFAULT_SETTINGS[key]]));
    return { settings, tree, meta };
  }
  if (meta.version !== 1 || chunks.some(c => !Array.isArray(c))) invalid();
  return { settings: cloudSettings({ ...DEFAULT_SETTINGS, ...all[LEGACY_SETTINGS] }), tree: chunks.flat(), meta };
}

function encodeTree(tree, previous, values, quota) {
  const revision = crypto.randomUUID();
  const previousRevisions = [previous?.revision, ...(previous?.ancestors || [])].filter(Boolean).slice(0, 20);
  const serialized = JSON.stringify(tree);
  let start = 0;
  let count = 0;
  while (start < serialized.length) {
    const key = CHUNK + count++;
    let end = Math.min(start + quota, serialized.length);
    let part = { revision, text: serialized.slice(start, end) };
    while (byteLength(key + JSON.stringify(part)) > quota) {
      end = start + Math.floor((end - start) * 0.8);
      if (end === start) throw new Error('快捷方式超过同步空间限制。');
      part = { revision, text: serialized.slice(start, end) };
    }
    values[key] = part;
    start = end;
  }
  values[META] = { version: 2, revision, ancestors: previousRevisions, updatedAt: Date.now(), chunkCount: count };
}

function checkQuota(all, writes, api) {
  const total = Object.entries({ ...all, ...writes });
  const perItem = api.QUOTA_BYTES_PER_ITEM || 8192;
  const bytes = total.reduce((sum, [key, value]) => {
    const len = byteLength(key + JSON.stringify(value));
    if (len > perItem && Object.hasOwn(writes, key)) throw new Error('单项设置超过浏览器同步容量。');
    return sum + len;
  }, 0);
  if (bytes > (api.QUOTA_BYTES || 102400)) throw new Error('配置超过浏览器同步总容量，请减少快捷方式或缩短网址后重试。');
}

/** Call under the same local mutation lock as settings, imports and shortcuts. */
export async function reconcile(io, { enabling = false, resolution } = {}) {
  const settings = await io.getSettings();
  if (!enabling && !settings.syncEnabled) return { available: true, changed: false };
  const api = chrome.storage.sync;
  const [all, base, local, updatedAt] = await Promise.all([
    api.get(null), io.get(BASE, null), io.getShortcuts(), io.get(io.keys.dataUpdatedAt, 0),
  ]);
  const remote = decode(all);
  const obsolete = remote?.meta.version === 1;
  const localSettings = cloudSettings(settings);
  const images = new Map();
  if (obsolete) remote.tree = identify(remote.tree);
  const localTree = await portableTree(identify(local, base?.tree || remote?.tree), images);
  const values = {};
  const fresh = !base;
  const preferLocalOnFirst = !remote || (obsolete && updatedAt > remote.meta.updatedAt);
  const merged = {};
  for (const key of fields) {
    const localChanged = fresh ? preferLocalOnFirst : !same(localSettings[key], base.settings[key]);
    merged[key] = localChanged || !remote ? localSettings[key] : remote.settings[key];
    if (!remote || obsolete || !same(merged[key], remote.settings[key])) values[FIELD + key] = merged[key];
  }

  const remoteTree = remote?.tree;
  const localChanged = fresh ? preferLocalOnFirst : !same(base.tree, localTree);
  const remoteChanged = remote && base && !same(base.tree, remoteTree);
  // An offline device can publish a sibling revision before seeing our last write.
  // Keep both sides available for an explicit choice, even after the local upload completed.
  const branched = base?.localRevision && remote?.meta.revision && remote.meta.revision !== base.localRevision
    && !(remote.meta.ancestors || []).includes(base.localRevision);
  const chooseLocal = !remote || resolution === 'local' || (resolution !== 'remote' && localChanged);
  let tree = chooseLocal ? localTree : remoteTree;
  if (!resolution && remoteChanged && (localChanged || branched) && !same(localTree, remoteTree)) {
    const common = branched ? base.fork?.tree : base.tree;
    if (!common || (branched && !remote.meta.ancestors?.includes(base.fork.revision))) throw conflict();
    tree = mergeShortcutTrees(common, localTree, remoteTree);
  }
  if (!remote || obsolete || !same(tree, remoteTree)) {
    encodeTree(tree, remote?.meta, values, api.QUOTA_BYTES_PER_ITEM || 8192);
  }
  const meta = values[META] || remote.meta;
  if (Object.keys(values).length) {
    checkQuota(all, values, api);
    await api.set(values);
    // Recheck the generation before pruning tails left by a larger prior tree.
    if (values[META]) {
      const leftovers = Object.keys(all).filter(key => key.startsWith(CHUNK) && Number(key.slice(CHUNK.length)) >= meta.chunkCount);
      if (leftovers.length && (await api.get(META))[META]?.revision === meta.revision) await api.remove(leftovers);
    }
  }
  const nextSettings = mergeCredentialSettings(settings, { ...merged, syncEnabled: true });
  const nextTree = restoreImages(tree, images, obsolete || fresh ? legacyImages(local) : null);
  const changedTree = !same(local, nextTree);
  const changedSettings = !same(settings, nextSettings);
  const localValues = {};
  if (resolution === 'local' && remoteTree && !same(tree, remoteTree)) {
    const alternative = restoreImages(remoteTree, images);
    Object.assign(localValues, await io.snapshotValues(alternative, 'sync-conflict-remote'));
  }
  if (changedTree) {
    if (resolution !== 'local' && !io.sameTree(local, nextTree)) Object.assign(localValues, await io.snapshotValues(local, 'sync'));
    localValues[io.keys.shortcuts] = nextTree;
  }
  if (changedSettings) localValues[io.keys.settings] = nextSettings;
  if (changedTree || changedSettings) localValues[io.keys.dataUpdatedAt] = Date.now();
  const localRevision = values[META]?.revision || (base?.localRevision === meta.revision ? base.localRevision : null);
  const fork = values[META] && remote?.meta.revision ? { revision: remote.meta.revision, tree: remoteTree }
    : (localRevision && base?.fork) || null;
  const newBase = { settings: merged, tree, localRevision, fork };
  if (!same(base, newBase)) localValues[BASE] = newBase;
  if (await io.get(SYNC_ERROR, null)) localValues[SYNC_ERROR] = null;
  if (Object.keys(localValues).length) await io.setMany(localValues);
  return { available: true, changed: changedTree || changedSettings, source: chooseLocal ? 'local' : 'remote' };
}
