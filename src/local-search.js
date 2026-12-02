/** Unified in-page search for shortcuts, bookmarks, history and browser tools. */

import * as storage from './storage.js';
import { BROWSER_PAGES } from './browser-pages.js';

let indexPromise = null;
let pinyinPromise = null;

function clean(value) {
  return String(value || '').trim().toLocaleLowerCase('zh-CN');
}

function shortcutItems(items, folder = '') {
  const result = [];
  for (const item of items || []) {
    if (item?.type === 'folder' && Array.isArray(item.children)) {
      result.push(...shortcutItems(item.children, item.name || folder));
      continue;
    }
    if (!item?.url) continue;
    result.push({
      type: 'shortcut',
      label: item.name || item.url,
      detail: folder || '快捷方式',
      url: item.url,
    });
  }
  return result;
}

function bookmarkItems(nodes, path = []) {
  const result = [];
  for (const node of nodes || []) {
    if (node.url) {
      result.push({
        type: 'bookmark',
        label: node.title || node.url,
        detail: path.at(-1) || '书签',
        url: node.url,
      });
      continue;
    }
    const title = String(node.title || '').trim();
    result.push(...bookmarkItems(node.children, title ? [...path, title] : path));
  }
  return result;
}

function historyDetail(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || '历史记录';
  } catch {
    return '历史记录';
  }
}

export function historyItems(items) {
  return (items || []).filter((item) => item?.url).map((item) => ({
    type: 'history',
    label: item.title || item.url,
    detail: historyDetail(item.url),
    url: item.url,
    lastVisitTime: item.lastVisitTime,
  }));
}

function indexItem(item) {
  return { item, label: clean(item.label), detail: clean(item.detail), url: clean(item.url) };
}

function pronunciationMatch(row, needle, pinyinKeys) {
  if (!pinyinKeys || !['shortcut', 'bookmark'].includes(row.item.type)) return -1;
  if (!row.pronunciation) {
    row.pronunciation = [pinyinKeys(row.label), pinyinKeys(row.detail)];
  }
  const [name, folder] = row.pronunciation;
  if (name && (name.full.startsWith(needle) || name.initials.startsWith(needle))) return 3;
  if (name && (name.full.includes(needle) || name.initials.includes(needle))) return 4;
  if (folder && (folder.full.includes(needle) || folder.initials.includes(needle))) return 5;
  return -1;
}

function rankRows(groups, query, limit, pinyinKeys) {
  const needle = clean(query);
  if (!needle || limit <= 0) return [];
  const roman = needle.replace(/[\s'’-]/g, '').replaceAll('ü', 'v');
  const usePinyin = pinyinKeys && /^[a-z0-9]+$/.test(roman);
  // Keep at most the first limit distinct destinations in each score tier.
  // Even if every better result overlaps this tier, its first limit keys suffice.
  const tiers = Array.from({ length: 7 }, () => new Map());
  for (const rows of groups) {
    for (const row of rows) {
      let tier;
      if (row.label === needle) tier = 0;
      else if (row.label.startsWith(needle)) tier = 1;
      else if (row.label.includes(needle)) tier = 2;
      else {
        tier = usePinyin ? pronunciationMatch(row, roman, pinyinKeys) : -1;
        if (tier < 0 && row.detail.includes(needle)) tier = 5;
        if (tier < 0 && row.url.includes(needle)) tier = 6;
      }
      if (tier < 0) continue;
      const bucket = tiers[tier];
      const key = row.item.url || row.item;
      if (bucket.size < limit && !bucket.has(key)) bucket.set(key, row.item);
    }
  }
  const result = new Map();
  for (const bucket of tiers) {
    for (const [key, item] of bucket) {
      if (!result.has(key)) result.set(key, item);
      if (result.size >= limit) return [...result.values()];
    }
  }
  return [...result.values()];
}

export function rankLocalItems(items, query, limit = 8) {
  return rankRows([(items || []).map(indexItem)], query, limit);
}

async function buildIndex() {
  const shortcuts = shortcutItems(await storage.getShortcuts());
  let bookmarks = [];
  if (typeof chrome !== 'undefined' && chrome.bookmarks?.getTree) {
    try {
      bookmarks = bookmarkItems(await chrome.bookmarks.getTree());
    } catch {
      bookmarks = [];
    }
  }
  const browserPages = Object.entries(BROWSER_PAGES).map(([action, item]) => ({
    type: 'browser',
    action,
    label: item.label,
    detail: '浏览器工具',
    url: item.url,
  }));
  return [...shortcuts, ...bookmarks, ...browserPages].map(indexItem);
}

async function searchHistory(query) {
  if (typeof chrome === 'undefined' || !chrome.history?.search) return [];
  try {
    const items = await chrome.history.search({
      text: String(query || '').trim(),
      startTime: 0,
      maxResults: 100,
    });
    return historyItems(items);
  } catch {
    return [];
  }
}

export function invalidateLocalSearch() {
  indexPromise = null;
}

export async function searchLocalItems(query, limit = 8) {
  if (!clean(query) || limit <= 0) return [];
  if (!indexPromise) indexPromise = buildIndex().catch(error => {
    indexPromise = null;
    throw error;
  });
  const roman = /^[a-zü][a-zü0-9\s'’-]*$/i.test(query.trim());
  if (roman && !pinyinPromise) {
    pinyinPromise = import('./search-pinyin.js').then(module => module.pinyinKeys).catch(() => {
      pinyinPromise = null;
      return null;
    });
  }
  const [localRows, visitedItems, pinyinKeys] = await Promise.all([
    indexPromise, searchHistory(query), roman ? pinyinPromise : null,
  ]);
  return rankRows([localRows, visitedItems.map(indexItem)], query, limit, pinyinKeys);
}

export function initLocalSearchInvalidation() {
  document.addEventListener('shortcut-tree-changed', invalidateLocalSearch);
  document.addEventListener('bookmark-tree-changed', invalidateLocalSearch);
  if (typeof chrome === 'undefined' || !chrome.bookmarks) return;
  [
    chrome.bookmarks.onCreated,
    chrome.bookmarks.onRemoved,
    chrome.bookmarks.onChanged,
    chrome.bookmarks.onMoved,
    chrome.bookmarks.onChildrenReordered,
    chrome.bookmarks.onImportEnded,
  ].forEach((event) => event?.addListener?.(invalidateLocalSearch));
}
