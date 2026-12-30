/** Homepage bookmark list grouped by browser folder. */

import * as storage from './storage.js';
import * as state from './state.js';
import { browserPageUrl, openBrowserPage } from './browser-pages.js';
import {
  cachedFaviconSources,
  faviconCacheKey,
  hostFromUrl,
  renderWebsiteIcon,
} from './favicon.js';

let treeEl = null;
let countEl = null;
let loaded = false;
let visible = true;
let loadVersion = 0;
let batchObserver = null;
const BOOKMARK_BATCH_SIZE = 48;
let renderedIconMode = null;
let reloadTimer = null;
let selectedFolderKey = null;
let pointerDrag = null;
let suppressBookmarkClickUntil = 0;

function formatUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function renderIcon(container, url, name, iconMode, cachedSources) {
  const label = name || hostFromUrl(url) || '?';
  renderWebsiteIcon(container, {
    url,
    label,
    iconMode,
    cachedUrl: cachedSources[faviconCacheKey(url)],
    size: 18,
    minimumSourceSize: 32,
    preferPageIcon: true,
    loading: 'lazy',
  });
}

export function collectGroups(nodes, path = [], groups = []) {
  for (const node of nodes || []) {
    if (node.url) continue;
    const title = String(node.title || '').trim();
    const nextPath = title ? [...path, title] : path;
    const children = node.children || [];
    const links = children.filter((child) => child.url);
    if (links.length) {
      groups.push({
        id: node.id,
        parentId: node.parentId,
        index: Number.isInteger(node.index) ? node.index : groups.length,
        key: nextPath.join('/') || '书签',
        title: title || nextPath.at(-1) || '书签',
        links,
      });
    }
    collectGroups(children.filter((child) => child.children), nextPath, groups);
  }
  return groups;
}

/** Chromium takes an insertion boundary in the original child list, before removal. */
export function bookmarkMoveDestination(_sourceIndex, targetIndex, placement = 'before') {
  return Math.max(0, Math.round(Number(targetIndex) || 0)) + (placement === 'after' ? 1 : 0);
}

function clearBookmarkDropState() {
  treeEl?.querySelectorAll('.bm-link, .bm-folder-tab').forEach((element) => {
    element.classList.remove('dragging', 'drop-before', 'drop-after');
  });
}

function clearBookmarkDropTargets() {
  treeEl?.querySelectorAll('.drop-before, .drop-after').forEach((element) => {
    element.classList.remove('drop-before', 'drop-after');
  });
}

function bookmarkDropPlacement(event, element) {
  const rect = element.getBoundingClientRect();
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
}

function dropTargetAt(event, source) {
  const hit = document.elementFromPoint?.(event.clientX, event.clientY);
  const target = hit?.closest?.('.bookmark-draggable');
  if (!target || target === source.element) return null;
  if (target.dataset.bookmarkDragType !== source.type
      || target.dataset.bookmarkParentId !== source.parentId) return null;
  return target;
}

function moveElementBeside(source, target, placement) {
  if (!source?.parentElement || source.parentElement !== target?.parentElement) return;
  source.parentElement.insertBefore(source, placement === 'before' ? target : target.nextSibling);
}

export async function moveBookmarkNode(id, parentId, index) {
  if (!id || !parentId || typeof chrome === 'undefined' || !chrome.bookmarks?.move) return false;
  await chrome.bookmarks.move(String(id), {
    parentId: String(parentId),
    index: Math.max(0, Math.round(Number(index) || 0)),
  });
  notifyBookmarkChange();
  return true;
}

function enableBookmarkDragging(element, item) {
  // Native HTML drag is inconsistent on links in Chromium new-tab pages. Pointer capture
  // keeps mouse and pen dragging reliable without adding a drag library.
  element.draggable = false;
  element.classList.add('bookmark-draggable');
  element.dataset.bookmarkDragType = item.type;
  element.dataset.bookmarkDragId = item.id;
  element.dataset.bookmarkParentId = item.parentId || '';
  element.dataset.bookmarkIndex = String(item.index);

  element.addEventListener('dragstart', (event) => event.preventDefault());
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    pointerDrag = {
      type: item.type,
      id: item.id,
      parentId: item.parentId || '',
      index: item.index,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      element,
      active: false,
      target: null,
      placement: 'before',
    };
    element.setPointerCapture?.(event.pointerId);
  });

  element.addEventListener('pointermove', (event) => {
    const drag = pointerDrag;
    if (!drag || drag.element !== element || drag.pointerId !== event.pointerId) return;
    if (!drag.active) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < 7) return;
      drag.active = true;
      element.classList.add('dragging');
    }
    event.preventDefault();
    const target = dropTargetAt(event, drag);
    clearBookmarkDropTargets();
    drag.target = target;
    if (!target) return;
    drag.placement = bookmarkDropPlacement(event, target);
    target.classList.add(`drop-${drag.placement}`);
  });

  element.addEventListener('pointerup', async (event) => {
    const drag = pointerDrag;
    if (!drag || drag.element !== element || drag.pointerId !== event.pointerId) return;
    pointerDrag = null;
    if (!drag.active) return;
    event.preventDefault();
    suppressBookmarkClickUntil = Date.now() + 400;
    const target = drag.target;
    const placement = drag.placement;
    clearBookmarkDropState();
    if (!target) return;
    const targetIndex = Number(target.dataset.bookmarkIndex);
    const destination = bookmarkMoveDestination(drag.index, targetIndex, placement);
    if (destination === drag.index || destination === drag.index + 1) return;
    moveElementBeside(drag.element, target, placement);
    try {
      await moveBookmarkNode(drag.id, drag.parentId, destination);
    } catch {
      scheduleReload();
    }
  });

  element.addEventListener('pointercancel', (event) => {
    if (!pointerDrag || pointerDrag.element !== element
        || pointerDrag.pointerId !== event.pointerId) return;
    pointerDrag = null;
    clearBookmarkDropState();
  });
}

function renderBookmark(node, iconMode, parentId, index, cachedSources) {
  const link = document.createElement('a');
  link.className = 'bm-link';
  link.href = node.url;
  link.dataset.bookmarkId = node.id;
  link.dataset.bookmarkTitle = node.title || '';
  link.title = node.title || node.url;
  link.setAttribute('role', 'listitem');
  const toolUrl = browserPageUrl(node.url);
  function activate(event) {
    if (Date.now() < suppressBookmarkClickUntil) {
      event.preventDefault();
      return;
    }
    if (!toolUrl || event.button > 1) return;
    event.preventDefault();
    const background = event.button === 1 || event.ctrlKey || event.metaKey;
    void openBrowserPage(toolUrl, { newTab: background || event.shiftKey, active: !background || event.shiftKey });
  }
  link.addEventListener('click', activate);
  if (toolUrl) link.addEventListener('auxclick', activate);
  enableBookmarkDragging(link, {
    type: 'bookmark',
    id: node.id,
    parentId,
    index: Number.isInteger(node.index) ? node.index : index,
  });

  const icon = document.createElement('span');
  icon.className = 'bm-link-icon';
  link.appendChild(icon);
  renderIcon(icon, node.url, node.title, iconMode, cachedSources);

  const text = document.createElement('span');
  text.className = 'bm-link-text';
  const title = document.createElement('span');
  title.className = 'bm-link-title';
  title.textContent = node.title || formatUrl(node.url);
  const domain = document.createElement('span');
  domain.className = 'bm-link-url';
  domain.textContent = formatUrl(node.url);
  text.append(title, domain);
  link.appendChild(text);
  return link;
}

function renderFolderView(groups, version) {
  let groupVersion = 0;
  const tabs = document.createElement('div');
  tabs.className = 'bm-folder-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '书签文件夹');

  const panel = document.createElement('div');
  panel.className = 'bm-folder-panel';
  panel.setAttribute('role', 'tabpanel');

  const buttons = groups.map((group, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bm-folder-tab';
    button.dataset.bookmarkFolderId = group.id;
    button.dataset.bookmarkFolderTitle = group.title;
    button.setAttribute('role', 'tab');
    button.textContent = group.title;
    const count = document.createElement('span');
    count.textContent = String(group.links.length);
    button.appendChild(count);
    button.addEventListener('click', (event) => {
      if (Date.now() < suppressBookmarkClickUntil) {
        event.preventDefault();
        return;
      }
      showGroup(index);
    });
    enableBookmarkDragging(button, {
      type: 'folder',
      id: group.id,
      parentId: group.parentId,
      index: group.index,
    });
    tabs.appendChild(button);
    return button;
  });

  async function showGroup(index, saveSelection = true) {
    const group = groups[index] || groups[0];
    if (!group) return;
    const selection = ++groupVersion;
    batchObserver?.disconnect();
    if (saveSelection && selectedFolderKey !== group.key) void storage.saveSelectedBookmarkFolder(group.key);
    selectedFolderKey = group.key;
    buttons.forEach((button, buttonIndex) => {
      const active = buttonIndex === index;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
    panel.innerHTML = '';
    const list = document.createElement('div');
    list.className = 'bm-items';
    list.setAttribute('role', 'list');
    panel.appendChild(list);
    panel.scrollTop = 0;
    const more = document.createElement('button');
    more.type = 'button';
    more.textContent = '加载更多书签';
    let next = 0;
    let pending = false;
    async function appendBatch() {
      if (pending || next >= group.links.length || selection !== groupVersion || version !== loadVersion) return;
      pending = true;
      const batch = group.links.slice(next, next + BOOKMARK_BATCH_SIZE);
      try {
        const sources = renderedIconMode === 'favicon'
          ? await cachedFaviconSources(batch.map(link => link.url)).catch(() => ({})) : {};
        if (!visible || selection !== groupVersion || version !== loadVersion) return;
        const fragment = document.createDocumentFragment();
        batch.forEach((node, offset) => {
          fragment.appendChild(renderBookmark(node, renderedIconMode, group.id, next + offset, sources));
        });
        list.appendChild(fragment);
        next += batch.length;
        if (next === group.links.length) {
          more.remove();
          batchObserver?.disconnect();
        }
      } finally { pending = false; }
    }
    await appendBatch();
    if (next < group.links.length && visible && version === loadVersion && selection === groupVersion) {
      panel.appendChild(more);
      more.addEventListener('click', appendBatch);
      if (typeof IntersectionObserver === 'function') {
        batchObserver = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) void appendBatch();
        }, { root: panel, rootMargin: '80px 0px' });
        batchObserver.observe(more);
      }
    }
  }

  tabs.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement);
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const next = (Math.max(0, current) + direction + buttons.length) % buttons.length;
    showGroup(next);
    buttons[next].focus();
  });

  treeEl.append(tabs, panel);
  const initial = Math.max(0, groups.findIndex((group) => group.key === selectedFolderKey));
  return showGroup(initial, false);
}

function notifyBookmarkChange() {
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new document.defaultView.Event('bookmark-tree-changed'));
  }
  if (treeEl) scheduleReload();
}

export function normalizeEditableBookmarkUrl(value) {
  const input = String(value || '').trim();
  if (!input) return '';
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(input) ? input : `https://${input}`;
  try {
    const parsed = new URL(candidate);
    return ['http:', 'https:', 'file:', 'ftp:', 'edge:', 'chrome:'].includes(parsed.protocol)
      ? parsed.href : '';
  } catch {
    return '';
  }
}

export async function updateBookmarkNode(id, changes) {
  if (!id || typeof chrome === 'undefined' || !chrome.bookmarks?.update) return false;
  await chrome.bookmarks.update(String(id), changes);
  notifyBookmarkChange();
  return true;
}

export async function removeBookmarkNode(id) {
  if (!id || typeof chrome === 'undefined' || !chrome.bookmarks?.remove) return false;
  await chrome.bookmarks.remove(String(id));
  notifyBookmarkChange();
  return true;
}

function showMessage(message) {
  treeEl.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'bm-empty';
  empty.textContent = message;
  treeEl.appendChild(empty);
  countEl.textContent = '';
}

function invalidateView() {
  loaded = false;
  loadVersion += 1;
  clearTimeout(reloadTimer);
  batchObserver?.disconnect();
  batchObserver = null;
}

function scheduleReload() {
  invalidateView();
  if (visible) reloadTimer = setTimeout(loadBookmarks, 80);
}

export function setBookmarksVisible(show, initialSettings) {
  visible = show;
  if (show) return loadBookmarks(initialSettings);
  invalidateView();
  treeEl?.replaceChildren();
}

export function initBookmarks() {
  treeEl = document.getElementById('bookmarks-tree');
  countEl = document.getElementById('bookmarks-count');

  state.subscribe(async (changedKeys) => {
    if (changedKeys && !changedKeys.includes('iconMode')) return;
    const settings = await storage.getSettings();
    if (loaded && settings.iconMode !== renderedIconMode) scheduleReload();
  });

  if (typeof chrome !== 'undefined' && chrome.bookmarks) {
    const events = [
      chrome.bookmarks.onCreated,
      chrome.bookmarks.onRemoved,
      chrome.bookmarks.onChanged,
      chrome.bookmarks.onMoved,
      chrome.bookmarks.onChildrenReordered,
      chrome.bookmarks.onImportEnded,
    ];
    events.forEach((event) => event?.addListener?.(scheduleReload));
  }
}

export async function loadBookmarks(initialSettings) {
  if (!treeEl || !visible || loaded) return;
  const version = ++loadVersion;
  loaded = true;
  treeEl.innerHTML = '';
  const [settings, savedFolderKey] = await Promise.all([
    initialSettings || storage.getSettings(),
    storage.getSelectedBookmarkFolder(),
  ]);
  if (version !== loadVersion) return;
  renderedIconMode = settings.iconMode;
  if (!selectedFolderKey) selectedFolderKey = savedFolderKey;

  if (typeof chrome === 'undefined' || !chrome.bookmarks) {
    showMessage('当前环境无法读取书签。');
    return;
  }
  try {
    const tree = await chrome.bookmarks.getTree();
    if (version !== loadVersion) return;
    const groups = collectGroups(tree?.[0]?.children || []);
    const total = groups.reduce((sum, group) => sum + group.links.length, 0);
    if (!total) {
      showMessage('还没有书签。');
      return;
    }
    countEl.textContent = `${total} 个 · ${groups.length} 个文件夹`;
    await renderFolderView(groups, version);
  } catch {
    if (version === loadVersion) showMessage('书签加载失败。');
  }
}
