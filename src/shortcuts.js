/**
 * Shortcut desktop: rendering, edit mode, drag sorting/folders and icon upload.
 * Folders are intentionally one level deep so the interaction stays predictable.
 */

import * as storage from './storage.js';
import * as state from './state.js';
import { loadPinnedIcon } from './pinned-icon-cache.js';
import { SIZE_LIMITS } from './config.js';
import {
  cachedFaviconSources,
  faviconCacheKey,
  letterAvatarSVG,
  hostFromUrl,
  renderWebsiteIcon,
} from './favicon.js';
import { folderLaunchUrls, openFolderUrls, normalizeShortcutUrl } from './folder-launch.js';
export { normalizeShortcutUrl };
import { showToast } from './toast.js';

const FOLDER_TYPE = 'folder';
const DEFAULT_FOLDER_NAME = '新文件夹';

let gridEl = null;
let editorModal = null;
let editorForm = null;
let editorTitle = null;
let editorName = null;
let editorUrl = null;
let editorDelete = null;
let editorIconPreview = null;
let editorIconReset = null;
let iconPreviewModal = null;
let iconPreviewImg = null;
let folderModal = null;
let folderGrid = null;
let folderName = null;
let folderOpenAll = null;
let displayedFolderUrls = [];
let launchingFolder = false;

let dragSrcEl = null;
let dragPath = '';
let editorPath = '';
let editorParentIndex = -1;
let editorDraft = null;
let editorBaseline = null;
let iconLibrary = null;
let iconLibraryPromise = null;
let editorPreviewTimer = null;
let openedFolderIndex = -1;
let wheelDelta = 0;
let wheelTimer = null;
let layoutRows = 2;
let layoutColumns = 12;
let layoutFrame = 0;
let pageStride = 1;
let pageCapacity = 1;
const pendingGridIcons = new WeakMap();
let canUndoShortcutChange = false;
let sessionUndoCount = 0;
let managedPath = '';
const elementTrees = new WeakMap();
let dragBaseline = null;
let folderTree = null;
let folderSnapshot = null;
let localWrites = 0;
let pendingShortcutRefresh = false;
let renderVersion = 0;
let folderRenderVersion = 0;
let undoBaseline = null;
let undoOwner = '';

function sameTree(a, b) { return storage.sameShortcutTree(a, b); }

async function reportAction(action) {
  try { await action(); } catch (error) { showToast(error.message, true); }
}


function deepCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

async function saveShortcutList(list, reason, expected, folderAfter = null) {
  if (expected && sameTree(list, expected)) return;
  localWrites += 1;
  renderVersion += 1;
  folderRenderVersion += 1;
  try {
    await storage.saveShortcuts(list, { reason, expected, owner: undoOwner });
    if (folderAfter && list.includes(folderAfter) && isShortcutFolder(folderAfter)) {
      openedFolderIndex = list.indexOf(folderAfter);
      folderSnapshot = deepCopy(folderAfter);
    }
    undoBaseline = deepCopy(list);
    sessionUndoCount += 1;
    canUndoShortcutChange = true;
    document.dispatchEvent(new document.defaultView.Event('shortcut-tree-changed'));
  } finally {
    localWrites -= 1;
    if (!localWrites && pendingShortcutRefresh) {
      pendingShortcutRefresh = false;
      state.notifySettingsChanged();
    }
  }
}

function integerInRange(value, min, max, fallback) {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

export function isShortcutFolder(item) {
  return item?.type === FOLDER_TYPE && Array.isArray(item.children);
}

function parsePath(path) {
  const value = String(path ?? '');
  if (!/^\d+(?:\/\d+)?$/.test(value)) return [];
  return value.split('/').map(Number);
}

function itemAtPath(list, path) {
  const [topIndex, childIndex] = parsePath(path);
  if (!Number.isInteger(topIndex)) return null;
  if (!Number.isInteger(childIndex)) return list[topIndex] || null;
  const folder = list[topIndex];
  return isShortcutFolder(folder) ? folder.children[childIndex] || null : null;
}

function removeAtPath(list, path) {
  const [topIndex, childIndex] = parsePath(path);
  if (!Number.isInteger(topIndex)) return null;
  if (!Number.isInteger(childIndex)) return list.splice(topIndex, 1)[0] || null;
  const folder = list[topIndex];
  if (!isShortcutFolder(folder)) return null;
  return folder.children.splice(childIndex, 1)[0] || null;
}

function dissolveSmallFolders(list) {
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const folder = list[index];
    if (!isShortcutFolder(folder)) continue;
    folder.children = folder.children.filter((child) => child && !isShortcutFolder(child));
    if (folder.children.length === 1 && folder.preserveGroup !== true) list.splice(index, 1, folder.children[0]);
    if (folder.children.length === 0) list.splice(index, 1);
  }
  return list;
}

function uniqueFolderName(list) {
  const names = new Set(list.filter(isShortcutFolder).map((folder) => folder.name));
  if (!names.has(DEFAULT_FOLDER_NAME)) return DEFAULT_FOLDER_NAME;
  let number = 2;
  while (names.has(`${DEFAULT_FOLDER_NAME} ${number}`)) number += 1;
  return `${DEFAULT_FOLDER_NAME} ${number}`;
}

/** Return a changed copy after a drag action: before, after, or group. */
export function rearrangeShortcutList(input, sourcePath, targetPath, mode = 'after') {
  const list = deepCopy(Array.isArray(input) ? input : []);
  const source = itemAtPath(list, sourcePath);
  const target = itemAtPath(list, targetPath);
  if (!source || !target || source === target) return list;

  const sourceParts = parsePath(sourcePath);
  const targetParts = parsePath(targetPath);
  const targetTopItem = list[targetParts[0]];
  const targetFolder = targetParts.length > 1 ? targetTopItem : (isShortcutFolder(target) ? target : null);
  const canGroup = mode === 'group' && !isShortcutFolder(source)
    && (targetParts.length === 1 || isShortcutFolder(targetTopItem));

  if (canGroup) {
    removeAtPath(list, sourcePath);
    if (targetFolder) {
      targetFolder.children.push(source);
    } else {
      const currentTargetIndex = list.indexOf(target);
      if (currentTargetIndex >= 0) {
        list.splice(currentTargetIndex, 1, {
          type: FOLDER_TYPE,
          name: uniqueFolderName(list),
          children: [target, source],
        });
      }
    }
    return dissolveSmallFolders(list);
  }

  if (sourceParts.length > 1 && targetParts.length > 1
      && sourceParts[0] === targetParts[0]) {
    const folder = list[sourceParts[0]];
    removeAtPath(list, sourcePath);
    const currentTargetIndex = folder.children.indexOf(target);
    const insertAt = mode === 'before' ? currentTargetIndex : currentTargetIndex + 1;
    folder.children.splice(Math.max(0, insertAt), 0, source);
    return list;
  }

  if (targetParts.length === 1) {
    removeAtPath(list, sourcePath);
    const currentTargetIndex = list.indexOf(target);
    const insertAt = mode === 'before' ? currentTargetIndex : currentTargetIndex + 1;
    list.splice(Math.max(0, insertAt), 0, source);
    return dissolveSmallFolders(list);
  }

  return list;
}

/** Clean a backup shortcut tree and keep only one folder level. */
export function normalizeShortcutTree(items) {
  const syncId = item => typeof item?.syncId === 'string'
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.syncId)
    ? { syncId: item.syncId } : {};
  const cleanIcon = (value) => {
    const icon = typeof value === 'string' ? value.trim() : '';
    if (icon.startsWith('data:image/')) return icon;
    try {
      const parsed = new URL(icon);
      return parsed.protocol === 'https:' ? parsed.href : null;
    } catch {
      return null;
    }
  };
  const cleanShortcut = (item) => {
    const name = String(item?.name || '').trim().slice(0, 64);
    const url = normalizeShortcutUrl(item?.url);
    if (!name || !url) return null;
    return {
      name,
      url,
      size: '1x1',
      icon: cleanIcon(item?.icon),
      ...syncId(item),
      ...(typeof item?.iconRef === 'string' && /^[a-f0-9]{64}$/.test(item.iconRef) ? { iconRef: item.iconRef } : {}),
      ...(['generated', 'outline'].includes(item?.iconKind) ? { iconKind: item.iconKind } : {}),
    };
  };
  const result = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (isShortcutFolder(item)) {
      const children = item.children.map(cleanShortcut).filter(Boolean);
      const preserveGroup = item.preserveGroup === true;
      if (children.length > 1 || (preserveGroup && children.length === 1)) {
        const name = String(item.name || '').trim() || DEFAULT_FOLDER_NAME;
        result.push({
          type: FOLDER_TYPE,
          name: preserveGroup ? name : name.slice(0, 32),
          ...(preserveGroup ? { preserveGroup: true } : {}),
          ...syncId(item),
          children,
        });
      } else if (children.length === 1) {
        result.push(children[0]);
      }
      continue;
    }
    const shortcut = cleanShortcut(item);
    if (shortcut) result.push(shortcut);
  }
  return result;
}

/** Row-major pages, fixed spacing, and a centered incomplete final row. */
export function shortcutGridLayout(count, columns, rows, cell, gap, availableWidth) {
  const fitting = Math.max(1, Math.floor((availableWidth + gap) / (cell + gap)));
  const visibleColumns = Math.max(1, Math.min(columns, fitting, count || 1));
  const capacity = visibleColumns * rows;
  const pages = Math.max(1, Math.ceil(count / capacity));
  const width = visibleColumns * cell + (visibleColumns - 1) * gap;
  const positions = Array.from({ length: count }, (_, index) => {
    const page = Math.floor(index / capacity);
    const withinPage = index % capacity;
    const row = Math.floor(withinPage / visibleColumns);
    const inRow = Math.min(visibleColumns, count - page * capacity - row * visibleColumns);
    return {
      column: page * visibleColumns + withinPage % visibleColumns + 1,
      row: row + 1,
      offset: (visibleColumns - inRow) * (cell + gap) / 2,
    };
  });
  return { visibleColumns, pages, width, positions };
}

function syncShortcutOverflow() {
  if (!gridEl) return;
  const panel = gridEl.parentElement;
  const cell = Number.parseFloat(document.documentElement.style.getPropertyValue('--cell')) || 86;
  const gap = Number.parseFloat(gridEl.style.getPropertyValue('--shortcut-spacing')) || 0;
  const desiredWidth = layoutColumns * cell + (layoutColumns - 1) * gap;
  const currentPage = Math.round(panel.scrollLeft / pageStride);
  // Measure the available width afresh, then fit the viewport to whole columns.
  panel.style.width = '100%';
  panel.style.maxWidth = `${desiredWidth + 4}px`;
  const availableWidth = panel.clientWidth ? Math.max(cell, panel.clientWidth - 4) : desiredWidth;
  const layout = shortcutGridLayout(gridEl.childElementCount, layoutColumns, layoutRows, cell, gap, availableWidth);
  pageStride = layout.width + gap;
  pageCapacity = layout.visibleColumns * layoutRows;
  panel.style.width = `${layout.width + 4}px`;
  gridEl.style.setProperty('--shortcut-cols', String(layout.visibleColumns));
  gridEl.style.gridTemplateColumns = `repeat(${layout.visibleColumns * layout.pages}, ${cell}px)`;
  gridEl.style.width = `${layout.pages * layout.width + (layout.pages - 1) * gap}px`;
  gridEl.style.minWidth = '0';
  Array.from(gridEl.children).forEach((element, index) => {
    const position = layout.positions[index];
    element.style.gridColumn = String(position.column);
    element.style.gridRow = String(position.row);
    element.style.translate = `${position.offset}px 0`;
    element.classList.toggle('page-start', index % (layout.visibleColumns * layoutRows) === 0);
    // A centered partial row still snaps to the unshifted page boundary.
    element.style.scrollMarginLeft = `${position.offset}px`;
  });
  const overflowing = layout.pages > 1 || layout.width > availableWidth;
  const startedOverflowing = overflowing && !panel.classList.contains('has-overflow');
  panel.classList.toggle('has-overflow', overflowing);
  panel.scrollLeft = startedOverflowing ? 0 : Math.min(currentPage, layout.pages - 1) * pageStride;
  panel.title = overflowing
    ? `每行 ${layout.visibleColumns} 个、每屏 ${layoutRows} 行，横向滚动查看更多快捷方式`
    : '右键空白处添加快捷方式';
  void loadShortcutPageIcons();
}

function scheduleShortcutOverflow() {
  if (typeof requestAnimationFrame !== 'function') {
    clearTimeout(layoutFrame);
    layoutFrame = setTimeout(syncShortcutOverflow, 0);
    return;
  }
  if (layoutFrame) cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    syncShortcutOverflow();
  });
}

function applyShortcutLayout(settings, resetScroll = false) {
  if (!gridEl) return;
  layoutRows = integerInRange(settings.shortcutRows, 1, 4, 2);
  layoutColumns = integerInRange(settings.shortcutColumns, 1, 16, 12);
  const iconSize = integerInRange(
    settings.shortcutIconSize,
    SIZE_LIMITS.shortcutIconSize.min,
    SIZE_LIMITS.shortcutIconSize.max,
    48
  );
  const compact = settings.contentDensity === 'compact';
  const rowGap = integerInRange(settings.shortcutGap, 0, 80, 16);
  gridEl.style.setProperty('--shortcut-spacing', `${rowGap}px`);
  const rowHeight = Math.max(compact ? 72 : 82, iconSize + (compact ? 28 : 34));
  const root = document.documentElement;
  root.style.setProperty('--shortcut-top', `${integerInRange(settings.shortcutTop, 0, 400, 23)}px`);
  root.style.setProperty('--cell', `${Math.max(compact ? 76 : 86, iconSize + 20)}px`);
  root.style.setProperty('--shortcut-icon-size', `${iconSize}px`);
  root.style.setProperty('--shortcut-folder-cell-size', `${Math.max(13, Math.round((iconSize - 14) / 2))}px`);
  gridEl.style.setProperty('--shortcut-rows', String(layoutRows));
  gridEl.style.setProperty('--shortcut-row-height', `${rowHeight}px`);
  gridEl.style.setProperty('--shortcut-grid-height', `${layoutRows * rowHeight + Math.max(0, layoutRows - 1) * rowGap}px`);
  gridEl.style.setProperty('--shortcut-cols', String(Math.max(1, Math.min(layoutColumns, gridEl.childElementCount))));
  if (resetScroll) gridEl.parentElement.scrollLeft = 0;
  scheduleShortcutOverflow();
}

async function renderIcon(container, shortcut, iconMode = null, cachedSources = null, pinned = true) {
  container.innerHTML = '';
  container.classList.toggle('transparent-icon', ['generated', 'outline'].includes(shortcut.iconKind));
  const token = {};
  container.iconRenderToken = token;
  if (shortcut.iconKind === 'generated') {
    container.innerHTML = letterAvatarSVG(shortcut.name || hostFromUrl(shortcut.url), 40, { transparent: true });
    return;
  }
  const renderAutomaticIcon = async () => {
    const mode = iconMode || (await state.getDisplaySettings()).iconMode;
    const cacheKey = faviconCacheKey(shortcut.url);
    const cachedUrl = cachedSources
      ? cachedSources[cacheKey]
      : await storage.getCachedFavicon(cacheKey);
    if (container.iconRenderToken !== token) return;
    renderWebsiteIcon(container, {
      url: shortcut.url,
      label: shortcut.name,
      iconMode: mode,
      cachedUrl,
      size: 40,
      minimumSourceSize: 96,
      pinned,
      loading: 'eager',
    });
  };
  if (shortcut.icon) {
    const image = document.createElement('img');
    image.className = 'custom-icon';
    image.alt = shortcut.name || '自定义图标';
    image.referrerPolicy = 'no-referrer';
    image.loading = 'eager';
    image.onerror = () => {
      if (container.iconRenderToken !== token) return;
      container.innerHTML = '';
      void renderAutomaticIcon();
    };
    if (pinned) loadPinnedIcon(image, shortcut.icon);
    else image.src = shortcut.icon;
    container.appendChild(image);
    return;
  }
  await renderAutomaticIcon();
}

function createRemoveButton(path, label, tree) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'shortcut-remove';
  button.textContent = '−';
  button.draggable = false;
  button.setAttribute('aria-label', `删除${label}`);
  button.addEventListener('pointerdown', (event) => event.stopPropagation());
  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    await reportAction(() => deleteShortcutAtPath(path, tree));
  });
  return button;
}

async function loadShortcutPageIcons() {
  const first = Math.floor(gridEl.parentElement.scrollLeft / pageStride) * pageCapacity;
  const end = Math.min(gridEl.childElementCount, first + 2 * pageCapacity);
  const jobs = [];
  for (let index = Math.max(0, first); index < end; index += 1) {
    const tile = gridEl.children[index];
    const icons = pendingGridIcons.get(tile);
    if (icons) {
      jobs.push(...icons);
      pendingGridIcons.delete(tile);
    }
  }
  if (!jobs.length) return;
  const urls = jobs.filter(job => job.mode === 'favicon').map(job => job.item.url);
  const sources = urls.length ? await cachedFaviconSources(urls).catch(() => ({})) : {};
  for (const { container, item, mode } of jobs) {
    if (container.isConnected) void renderIcon(container, item, mode, sources);
  }
}

function createFolderIcon(folder, paint) {
  const icon = document.createElement('div');
  icon.className = 'shortcut-icon folder-icon';
  folder.children.slice(0, 4).forEach((child) => {
    const preview = document.createElement('span');
    preview.className = 'folder-icon-item';
    icon.appendChild(preview);
    paint(preview, child);
  });
  return icon;
}

function createShortcutElement(item, path, iconMode, cachedSources, insideFolder = false, tree) {
  const wrapper = document.createElement('div');
  wrapper.className = `shortcut-item${isShortcutFolder(item) ? ' shortcut-folder' : ''}`;
  if (insideFolder) wrapper.classList.add('folder-child');
  wrapper.draggable = true;
  wrapper.dataset.path = path;
  elementTrees.set(wrapper, tree);
  wrapper.dataset.kind = isShortcutFolder(item) ? 'folder' : 'shortcut';
  wrapper.tabIndex = -1;

  const jobs = [];
  const paint = (container, item) => {
    if (insideFolder) void renderIcon(container, item, iconMode, cachedSources);
    else jobs.push({ container, item, mode: iconMode });
  };
  let opener;
  if (isShortcutFolder(item)) {
    opener = document.createElement('button');
    opener.type = 'button';
    opener.addEventListener('click', () => {
      if (wrapper.classList.contains('management-target')) return;
      if (isShortcutManagementActive()) exitShortcutManagement();
      openShortcutFolder(Number(parsePath(path)[0]), false, tree);
    });
    opener.appendChild(createFolderIcon(item, paint));
  } else {
    opener = document.createElement('a');
    opener.href = normalizeShortcutUrl(item.url);
    opener.addEventListener('click', (event) => {
      if (wrapper.classList.contains('management-target')) {
        event.preventDefault();
      } else if (isShortcutManagementActive()) {
        exitShortcutManagement();
      }
    });
    const icon = document.createElement('div');
    icon.className = 'shortcut-icon';
    opener.appendChild(icon);
    paint(icon, item);
  }
  opener.className = 'shortcut-open';
  opener.title = isShortcutFolder(item) ? `打开${item.name}` : item.name;
  opener.setAttribute('aria-label', isShortcutFolder(item) ? `打开文件夹${item.name}` : item.name);

  const name = document.createElement('span');
  name.className = 'shortcut-name';
  name.textContent = item.name;
  opener.appendChild(name);
  wrapper.append(opener, createRemoveButton(path, item.name, tree));

  wrapper.addEventListener('dragstart', onDragStart);
  wrapper.addEventListener('dragend', onDragEnd);
  wrapper.addEventListener('dragover', onDragOver);
  wrapper.addEventListener('dragenter', onDragEnter);
  wrapper.addEventListener('dragleave', onDragLeave);
  wrapper.addEventListener('drop', onDrop);
  wrapper.addEventListener('keydown', async (event) => {
    if (!isShortcutManagementActive() || !['Backspace', 'Delete'].includes(event.key)) return;
    event.preventDefault();
    await reportAction(() => deleteShortcutAtPath(path, tree));
  });
  if (jobs.length) pendingGridIcons.set(wrapper, jobs);
  return wrapper;
}

export async function renderShortcuts(initialSettings) {
  if (!gridEl) return;
  const version = ++renderVersion;
  const [shortcuts, settings] = await Promise.all([storage.getShortcuts(), initialSettings || state.getDisplaySettings()]);
  if (version !== renderVersion) return;
  gridEl.innerHTML = '';
  shortcuts.forEach((item, index) => {
    if (isShortcutFolder(item) ? !item.children.length : !normalizeShortcutUrl(item.url)) return;
    const element = createShortcutElement(item, String(index), settings.iconMode, null, false, shortcuts);
    gridEl.appendChild(element);
  });
  gridEl.classList.toggle('empty', gridEl.childElementCount === 0);
  applyShortcutLayout(settings);
  syncManagementDom();
}

function dropModeForEvent(event, target) {
  const sourceParts = parsePath(dragPath);
  const targetParts = parsePath(target.dataset.path);
  const targetIcon = target.querySelector('.shortcut-icon');
  const rect = targetIcon?.getBoundingClientRect?.();
  const overIcon = rect && event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  const sourceIsFolder = dragSrcEl?.dataset.kind === 'folder';
  if (overIcon && !sourceIsFolder && (targetParts.length === 1 || sourceParts[0] !== targetParts[0])) {
    return 'group';
  }
  const targetRect = target.getBoundingClientRect();
  return event.clientX < targetRect.left + targetRect.width / 2 ? 'before' : 'after';
}

function clearDragClasses() {
  document.querySelectorAll('.shortcut-item').forEach((element) => {
    element.classList.remove('drag-over', 'folder-target', 'drop-before', 'drop-after');
  });
}

function onDragStart(event) {
  dragSrcEl = this;
  dragPath = this.dataset.path;
  dragBaseline = elementTrees.get(this);
  this.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragPath);
}

function onDragEnd() {
  this.classList.remove('dragging');
  dragSrcEl = null;
  dragPath = '';
  dragBaseline = null;
  clearDragClasses();
}

function onDragOver(event) {
  if (!dragSrcEl || this === dragSrcEl) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = 'move';
  const mode = dropModeForEvent(event, this);
  clearDragClasses();
  this.classList.add('drag-over');
  this.classList.add(mode === 'group' ? 'folder-target' : `drop-${mode}`);
}

function onDragEnter(event) {
  if (this !== dragSrcEl) event.preventDefault();
}

function onDragLeave(event) {
  if (this.contains(event.relatedTarget)) return;
  this.classList.remove('drag-over', 'folder-target', 'drop-before', 'drop-after');
}

async function onDrop(event) {
  event.preventDefault();
  event.stopPropagation();
  if (!dragSrcEl || this === dragSrcEl) return;
  const sourcePath = dragPath;
  const targetPath = this.dataset.path;
  const mode = dropModeForEvent(event, this);
  const baseline = dragBaseline;
  if (!baseline || !sameTree(baseline, elementTrees.get(this))) {
    showToast('快捷方式已变更，请重新拖拽。', true);
    return;
  }
  await reportAction(async () => {
    const targetWasFolder = isShortcutFolder(itemAtPath(baseline, targetPath));
    const next = rearrangeShortcutList(baseline, sourcePath, targetPath, mode);
    const sameFolder = parsePath(sourcePath).length === 2 && parsePath(targetPath).length === 2
      && parsePath(sourcePath)[0] === parsePath(targetPath)[0];
    await saveShortcutList(next, mode === 'group' ? 'folder' : 'move', baseline,
      sameFolder ? next[openedFolderIndex] : null);
    if (mode === 'group') showToast(targetWasFolder ? '已加入文件夹。' : '已创建文件夹。');
    await renderShortcuts();
    if (!folderModal.classList.contains('hidden')) await renderOpenFolder();
  });
}

async function moveNestedShortcutToDesktop(path) {
  const baseline = dragBaseline;
  if (!baseline) return;
  const list = deepCopy(baseline);
  const item = removeAtPath(list, path);
  if (!item) return;
  list.push(item);
  dissolveSmallFolders(list);
  await saveShortcutList(list, 'move', baseline);
  closeShortcutFolder();
  await renderShortcuts();
  showToast('已移回首页。');
}

export function enterShortcutManagement(path = '') {
  managedPath = path;
  document.body.classList.add('shortcut-managing');
  syncManagementDom();
  if (path) document.querySelector(`.shortcut-item[data-path="${path}"]`)?.focus();
}

export function exitShortcutManagement() {
  managedPath = '';
  document.body.classList.remove('shortcut-managing');
  syncManagementDom();
}

export function isShortcutManagementActive() {
  return document.body.classList.contains('shortcut-managing');
}

function syncManagementDom() {
  document.querySelectorAll('.shortcut-item').forEach((item) => {
    const isTarget = !!managedPath && item.dataset.path === managedPath;
    item.classList.toggle('management-target', isTarget);
    item.tabIndex = isTarget ? 0 : -1;
  });
}

export async function deleteShortcutAtPath(path, expected) {
  const list = expected ?? await storage.getShortcuts();
  const item = itemAtPath(list, path);
  if (!item) return;
  const next = deepCopy(list);
  const folderAfter = next[openedFolderIndex];
  removeAtPath(next, path);
  dissolveSmallFolders(next);
  await saveShortcutList(next, 'delete', list, folderAfter);
  exitShortcutManagement();
  const deletedPath = parsePath(path);
  if (!folderModal.classList.contains('hidden')
      && (deletedPath.length === 1 || !isShortcutFolder(next[openedFolderIndex]))) {
    closeShortcutFolder();
  }
  await renderShortcuts();
  if (!folderModal.classList.contains('hidden')) await renderOpenFolder();
  showToast(`已删除“${item.name}”，按 Command/Ctrl+Z 可撤销。`);
}

export async function undoLastShortcutChange() {
  if (!canUndoShortcutChange || sessionUndoCount < 1) {
    showToast('本次打开后没有可撤销的快捷方式变更。');
    return false;
  }
  let previous;
  try {
    previous = await storage.restoreLastShortcutSnapshot({ expected: undoBaseline, owner: undoOwner });
  } catch (error) {
    showToast(error.message, true);
    return false;
  }
  if (!previous) {
    canUndoShortcutChange = false;
    sessionUndoCount = 0;
    showToast('没有可撤销的快捷方式变更。');
    return false;
  }
  undoBaseline = deepCopy(previous);
  document.dispatchEvent(new document.defaultView.Event('shortcut-tree-changed'));
  await renderShortcuts();
  if (!folderModal.classList.contains('hidden')) await renderOpenFolder();
  sessionUndoCount = Math.max(0, sessionUndoCount - 1);
  canUndoShortcutChange = sessionUndoCount > 0;
  showToast('已撤销上一次快捷方式变更。');
  return true;
}

export function shortcutTreeForElement(element) {
  return element ? elementTrees.get(element) : folderTree;
}

export async function openShortcutEditor(path, parentIndex = -1, expected) {
  const baseline = expected ?? ((parentIndex >= 0 || String(path).includes('/')) ? folderTree : null);
  const list = baseline ? deepCopy(baseline) : await storage.getShortcuts();
  const normalizedPath = Number.isInteger(path) ? String(path) : String(path ?? '');
  const existing = normalizedPath && normalizedPath !== '-1' ? itemAtPath(list, normalizedPath) : null;
  if (isShortcutFolder(existing)) {
    await openShortcutFolder(parsePath(normalizedPath)[0], true, list);
    return;
  }
  await loadIconLibrary();
  iconLibrary?.reset();
  clearTimeout(editorPreviewTimer);
  editorBaseline = deepCopy(list);
  editorPath = existing ? normalizedPath : '';
  editorParentIndex = Number.isInteger(parentIndex) ? parentIndex : -1;
  editorDraft = existing ? { ...existing, size: '1x1' } : { name: '', url: '', size: '1x1', icon: null };
  editorTitle.textContent = existing ? '编辑快捷方式' : (editorParentIndex >= 0 ? '添加到文件夹' : '添加快捷方式');
  editorName.value = editorDraft.name || '';
  editorUrl.value = editorDraft.url || '';
  editorUrl.setCustomValidity('');
  editorDelete.classList.toggle('hidden', !existing);
  await syncEditorIcon();
  editorModal.classList.remove('hidden');
  editorName.focus();
}

function closeShortcutEditor() {
  clearTimeout(editorPreviewTimer);
  iconLibrary?.reset();
  editorIconPreview.iconRenderToken = {};
  editorModal.classList.add('hidden');
  iconPreviewModal.classList.add('hidden');
  editorPath = '';
  editorParentIndex = -1;
  editorDraft = null;
  editorBaseline = null;
}

async function syncEditorIcon() {
  if (!editorDraft) return;
  editorIconReset.classList.toggle('hidden', !editorDraft.icon && !editorDraft.iconRef && editorDraft.iconKind !== 'generated');
  await renderIcon(editorIconPreview, { ...editorDraft, name: editorName.value.trim(),
    url: normalizeShortcutUrl(editorUrl.value) }, 'favicon', null, false);
}

async function saveEditor() {
  if (!editorDraft) return;
  const name = editorName.value.trim();
  const url = normalizeShortcutUrl(editorUrl.value);
  if (!url) {
    editorUrl.setCustomValidity('请输入有效的 http:// 或 https:// 地址。');
    editorUrl.reportValidity();
    return;
  }
  editorUrl.setCustomValidity('');
  const nextItem = { ...editorDraft, name, url, size: '1x1' };
  const list = deepCopy(editorBaseline);
  if (editorPath && itemAtPath(list, editorPath)) {
    const [topIndex, childIndex] = parsePath(editorPath);
    if (Number.isInteger(childIndex)) list[topIndex].children[childIndex] = nextItem;
    else list[topIndex] = nextItem;
  } else if (editorParentIndex >= 0 && isShortcutFolder(list[editorParentIndex])) {
    list[editorParentIndex].children.push(nextItem);
  } else {
    list.push(nextItem);
  }
  try {
    await saveShortcutList(list, editorPath ? 'edit' : 'add', editorBaseline,
      list[openedFolderIndex]);
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  closeShortcutEditor();
  await renderShortcuts();
  if (!folderModal.classList.contains('hidden')) await renderOpenFolder();
}

async function deleteEditorShortcut() {
  if (!editorPath) return;
  const path = editorPath;
  try {
    await deleteShortcutAtPath(path, editorBaseline);
    closeShortcutEditor();
  } catch (error) {
    showToast(error.message, true);
  }
}

function loadIconLibrary() {
  if (!iconLibraryPromise) {
    iconLibraryPromise = import('./icon-library.js').then(({ initIconLibrary }) => {
      iconLibrary = initIconLibrary(png => {
        if (!editorDraft) return;
        editorDraft.icon = png;
        delete editorDraft.iconRef;
        editorDraft.iconKind = 'outline';
        void syncEditorIcon();
      });
    }).catch(() => { iconLibraryPromise = null; });
  }
  return iconLibraryPromise;
}

function initEditor() {
  const updatePreview = () => {
    editorUrl.setCustomValidity('');
    clearTimeout(editorPreviewTimer);
    editorPreviewTimer = setTimeout(() => { void syncEditorIcon(); }, 250);
  };
  editorUrl.addEventListener('input', updatePreview);
  editorName.addEventListener('input', updatePreview);
  document.getElementById('shortcut-icon-generate')?.addEventListener('click', () => {
    if (!editorDraft) return;
    iconLibrary?.reset();
    editorDraft.icon = null;
    delete editorDraft.iconRef;
    editorDraft.iconKind = 'generated';
    void syncEditorIcon();
  });
  editorForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (editorForm.reportValidity()) saveEditor();
  });
  document.getElementById('shortcut-editor-close').addEventListener('click', closeShortcutEditor);
  document.getElementById('shortcut-editor-cancel').addEventListener('click', closeShortcutEditor);
  editorDelete.addEventListener('click', deleteEditorShortcut);
  editorIconReset.addEventListener('click', async () => {
    if (!editorDraft) return;
    iconLibrary?.reset();
    editorDraft.icon = null;
    delete editorDraft.iconRef;
    delete editorDraft.iconKind;
    await syncEditorIcon();
  });
  document.getElementById('shortcut-editor-icon').addEventListener('click', triggerIconUpload);
  editorModal.addEventListener('click', (event) => {
    if (event.target === editorModal) closeShortcutEditor();
  });
}

function triggerIconUpload() {
  if (!editorDraft) return;
  const draft = editorDraft;
  iconLibrary?.reset();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (loadEvent) => {
      const dataUrl = await downsampleToSquare(loadEvent.target.result, 128);
      if (!dataUrl || editorDraft !== draft) return;
      iconPreviewImg.src = dataUrl;
      iconPreviewModal.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  });
  input.click();
}

function downsampleToSquare(dataUrl, size = 128) {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const side = Math.min(image.width, image.height);
      const sx = (image.width - side) / 2;
      const sy = (image.height - side) / 2;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      try {
        context.drawImage(image, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(dataUrl);
      }
    };
    image.onerror = () => resolve(dataUrl);
    image.src = dataUrl;
  });
}

function initIconPreview() {
  document.getElementById('icon-preview-cancel').addEventListener('click', () => iconPreviewModal.classList.add('hidden'));
  document.getElementById('icon-preview-save').addEventListener('click', async () => {
    if (!editorDraft) return;
    editorDraft.icon = iconPreviewImg.src;
    delete editorDraft.iconRef;
    delete editorDraft.iconKind;
    iconPreviewModal.classList.add('hidden');
    await syncEditorIcon();
  });
  iconPreviewModal.addEventListener('click', (event) => {
    if (event.target === iconPreviewModal) iconPreviewModal.classList.add('hidden');
  });
}

async function saveFolderName() {
  if (!folderTree || !folderSnapshot) return;
  const baseline = folderTree;
  const list = deepCopy(baseline);
  const folder = list[openedFolderIndex];
  if (!isShortcutFolder(folder)) return;
  folder.name = folderName.value.trim().slice(0, 32) || DEFAULT_FOLDER_NAME;
  await reportAction(async () => {
    await saveShortcutList(list, 'rename-folder', baseline, folder);
    await renderShortcuts();
    await renderOpenFolder();
  });
}

async function renderOpenFolder() {
  const version = ++folderRenderVersion;
  const snapshot = folderSnapshot;
  if (!snapshot) return;
  const [list, settings] = await Promise.all([storage.getShortcuts(), state.getDisplaySettings()]);
  // Rebase an unchanged folder after a move; never silently switch to its neighbour.
  const matches = list.flatMap((item, index) => sameTree(item, snapshot) ? [index] : []);
  if (version !== folderRenderVersion) return;
  if (matches.length !== 1) {
    closeShortcutFolder();
    return;
  }
  const index = matches[0];
  const folder = list[index];
  const cachedSources = settings.iconMode === 'favicon'
    ? await cachedFaviconSources(folder.children.map((child) => child.url)) : {};
  if (version !== folderRenderVersion) return;
  openedFolderIndex = index;
  folderTree = list;
  folderModal.dataset.index = String(index);
  if (document.activeElement !== folderName) folderName.value = folder.name;
  displayedFolderUrls = folderLaunchUrls(folder.children);
  if (folderOpenAll) {
    folderOpenAll.hidden = !displayedFolderUrls.length;
    folderOpenAll.disabled = launchingFolder || !displayedFolderUrls.length;
    folderOpenAll.textContent = `打开全部 ${displayedFolderUrls.length} 个网站`;
  }
  folderGrid.innerHTML = '';
  folder.children.forEach((child, childIndex) => {
    folderGrid.appendChild(createShortcutElement(
      child, `${index}/${childIndex}`, settings.iconMode, cachedSources, true, list
    ));
  });
  syncManagementDom();
}

export async function openShortcutFolder(index, focusName = false, expected) {
  const list = expected ?? await storage.getShortcuts();
  if (!isShortcutFolder(list[index])) return;
  openedFolderIndex = index;
  folderSnapshot = deepCopy(list[index]);
  folderTree = list;
  folderName.value = list[index].name;
  displayedFolderUrls = [];
  if (folderOpenAll) folderOpenAll.hidden = true;
  folderModal.classList.remove('hidden');
  await renderOpenFolder();
  if (focusName) {
    folderName.focus();
    folderName.select();
  } else {
    folderGrid.querySelector('.shortcut-open')?.focus();
  }
}

function closeShortcutFolder() {
  folderModal?.classList.add('hidden');
  if (folderModal) folderModal.dataset.index = '';
  openedFolderIndex = -1;
  folderSnapshot = null;
  displayedFolderUrls = [];
  folderTree = null;
  folderRenderVersion += 1;
  exitShortcutManagement();
}

function initFolder() {
  folderOpenAll = document.getElementById('shortcut-folder-open-all');
  folderOpenAll?.addEventListener('click', async () => {
    if (launchingFolder || !displayedFolderUrls.length) return;
    launchingFolder = true;
    folderOpenAll.disabled = true;
    try {
      const { opened, failed } = await openFolderUrls(displayedFolderUrls);
      if (failed) showToast(`已打开 ${opened} 个网站，${failed} 个未能打开`, true);
    } catch (error) {
      showToast(error.message, true);
    } finally {
      launchingFolder = false;
      folderOpenAll.disabled = !displayedFolderUrls.length;
    }
  });
  document.getElementById('shortcut-folder-close').addEventListener('click', closeShortcutFolder);
  document.getElementById('shortcut-folder-add').addEventListener('click', () => openShortcutEditor(-1, openedFolderIndex));
  folderName.addEventListener('change', saveFolderName);
  folderName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      folderName.blur();
    }
  });
  folderModal.addEventListener('click', (event) => {
    if (event.target === folderModal) closeShortcutFolder();
  });
  folderModal.addEventListener('dragover', (event) => {
    if (event.target !== folderModal || parsePath(dragPath).length < 2) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    folderModal.classList.add('move-out-target');
  });
  folderModal.addEventListener('dragleave', (event) => {
    if (event.target === folderModal) folderModal.classList.remove('move-out-target');
  });
  folderModal.addEventListener('drop', async (event) => {
    folderModal.classList.remove('move-out-target');
    if (event.target !== folderModal || parsePath(dragPath).length < 2) return;
    event.preventDefault();
    await reportAction(() => moveNestedShortcutToDesktop(dragPath));
  });
}

export function activeShortcutFolderIndex() {
  return openedFolderIndex;
}

export function initShortcuts(initialSettings) {
  gridEl = document.getElementById('shortcuts-grid');
  iconLibrary = null;
  iconLibraryPromise = null;
  sessionUndoCount = 0;
  undoOwner = `${Date.now()}-${Math.random()}`;
  undoBaseline = null;
  canUndoShortcutChange = false;
  editorModal = document.getElementById('shortcut-editor-modal');
  editorForm = document.getElementById('shortcut-editor-form');
  editorTitle = document.getElementById('shortcut-editor-title');
  editorName = document.getElementById('shortcut-editor-name');
  editorUrl = document.getElementById('shortcut-editor-url');
  editorDelete = document.getElementById('shortcut-editor-delete');
  editorIconPreview = document.getElementById('shortcut-editor-icon-preview');
  editorIconReset = document.getElementById('shortcut-editor-icon-reset');
  iconPreviewModal = document.getElementById('icon-preview-modal');
  iconPreviewImg = document.getElementById('icon-preview-img');
  folderModal = document.getElementById('shortcut-folder-modal');
  folderGrid = document.getElementById('shortcut-folder-grid');
  folderName = document.getElementById('shortcut-folder-name');

  initEditor();
  initIconPreview();
  initFolder();
  gridEl.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const openers = Array.from(gridEl.querySelectorAll('.shortcut-open'));
    const current = openers.indexOf(event.target.closest('.shortcut-open'));
    if (current < 0 || !openers.length) return;
    const columns = Number(gridEl.style.getPropertyValue('--shortcut-cols')) || layoutColumns;
    const row = Math.floor(current / columns);
    const column = current % columns;
    const lastRow = Math.floor((openers.length - 1) / columns);
    let next = current;
    if (event.key === 'ArrowLeft' && column > 0) next = current - 1;
    if (event.key === 'ArrowRight' && column < columns - 1 && current + 1 < openers.length) {
      next = current + 1;
    }
    if (event.key === 'ArrowUp' && row > 0) next = current - columns;
    if (event.key === 'ArrowDown' && row < lastRow) {
      next = Math.min(openers.length - 1, current + columns);
    }
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = openers.length - 1;
    next = Math.max(0, Math.min(openers.length - 1, next));
    if (next === current) return;
    event.preventDefault();
    openers[next].focus();
  });
  gridEl.parentElement.addEventListener('wheel', (event) => {
    const panel = gridEl.parentElement;
    if (panel.scrollWidth <= panel.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    wheelDelta += event.deltaY;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      const nextPage = Math.round(panel.scrollLeft / pageStride) + Math.sign(wheelDelta);
      panel.scrollTo({ left: Math.max(0, nextPage) * pageStride, behavior: 'smooth' });
      wheelDelta = 0;
    }, 60);
  }, { passive: false });
  gridEl.parentElement.addEventListener('scroll', loadShortcutPageIcons, { passive: true });
  window.addEventListener('resize', scheduleShortcutOverflow, { passive: true });
  document.addEventListener('click', (event) => {
    if (!isShortcutManagementActive()) return;
    if (event.target.closest('#shortcuts-section, #shortcut-folder-modal, #context-menu')) return;
    exitShortcutManagement();
  });
  document.addEventListener('keydown', (event) => {
    const input = event.target?.matches?.('input, textarea, [contenteditable="true"]');
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !input && canUndoShortcutChange) {
      event.preventDefault();
      undoLastShortcutChange();
      return;
    }
    if (event.key !== 'Escape') return;
    if (!iconPreviewModal.classList.contains('hidden')) iconPreviewModal.classList.add('hidden');
    else if (!editorModal.classList.contains('hidden')) closeShortcutEditor();
    else if (!folderModal.classList.contains('hidden')) closeShortcutFolder();
    else exitShortcutManagement();
  });
  renderShortcuts(initialSettings);

  state.subscribe(async (changedKeys) => {
    if (localWrites && !changedKeys) {
      pendingShortcutRefresh = true;
      return;
    }
    if (!iconPreviewModal.classList.contains('hidden')) return;
    if (!changedKeys || changedKeys.includes('iconMode')) {
      await renderShortcuts();
      if (!folderModal.classList.contains('hidden')) await renderOpenFolder();
      return;
    }
    if (changedKeys.some((key) => [
      'shortcutRows', 'shortcutColumns', 'shortcutGap', 'shortcutTop', 'shortcutIconSize', 'contentDensity',
    ].includes(key))) {
      applyShortcutLayout(await state.getDisplaySettings(), true);
    }
  });
}

export function hasUndoableShortcutChange() {
  return canUndoShortcutChange && sessionUndoCount > 0;
}
