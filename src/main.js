/** Initialise the new-tab modules from one local settings snapshot. */

import * as storage from './storage.js';
import * as state from './state.js';
import { initClock } from './clock.js';
import { initSearch } from './search.js';
import { initShortcuts } from './shortcuts.js';
import { initBookmarks } from './bookmarks.js';
import { initBookmarkEditor } from './bookmark-editor.js';
import { initWallpaper } from './wallpaper.js';
import { initSettings, applyTheme } from './settings.js';
import { initContextMenu } from './context-menu.js';
import { initAssistant } from './assistant.js';
import { initToast } from './toast.js';
import { initHomeCustomization } from './home-customization.js';
import { initHomeLayout } from './layout.js';

/** Application bootstrap. */
async function main() {
  // One-time legacy data migration, then resolve settings.
  await storage.migrateLocalStorage();
  const settings = await storage.getSettings();

  // Apply theme before first paint of dynamic content.
  applyTheme(settings.theme);

  initClock();
  initToast();
  initBookmarks(settings);
  initHomeLayout(settings);
  initWallpaper(settings);
  initSearch(settings);
  initAssistant(settings);
  initShortcuts(settings);
  initBookmarkEditor();
  initSettings();
  initContextMenu();
  initHomeCustomization();

  // Reflect settings and shortcut changes from other new-tab pages.
  if (typeof chrome !== 'undefined') chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'sync' && Object.keys(changes).some(key => key.startsWith('nt_sync_'))) {
      void storage.syncFromBrowser().catch(() => {});
      return;
    }
    if (area !== 'local') return;
    if (changes[storage.KEYS.settings]) {
      const change = changes[storage.KEYS.settings];
      const next = change.newValue || {};
      const keys = Object.keys({ ...change.oldValue, ...next })
        .filter((key) => change.oldValue?.[key] !== next[key]);
      if (keys.includes('theme')) applyTheme(next.theme);
      state.notifySettingsChanged(keys);
    }
    if (changes[storage.KEYS.shortcuts]) {
      document.dispatchEvent(new Event('shortcut-tree-changed'));
      state.notifySettingsChanged();
    }
  });

  // A slow account sync must not delay opening a local new-tab page.
  if (settings.syncEnabled) void storage.syncFromBrowser({ knownSettings: settings }).catch(() => {});

  // Entrance stagger runs only on first paint (removed shortly after).
  document.body.classList.add('first-load');
  setTimeout(() => document.body.classList.remove('first-load'), 1200);

  // Global: '/', Ctrl/Command+F and Ctrl/Command+K focus unified search.
  const searchInput = document.getElementById('search-input');
  document.addEventListener('keydown', (e) => {
    const target = /** @type {HTMLElement|null} */ (e.target);
    const isEditing = !!target && (
      target.matches('input, textarea, select') || target.isContentEditable
    );
    const modalOpen = document.querySelector('.modal:not(.hidden), dialog[open]');
    const plainSlash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
    const searchShortcut = (e.metaKey || e.ctrlKey)
      && ['f', 'k'].includes(e.key.toLowerCase()) && !e.altKey;
    if (
      (plainSlash || searchShortcut) &&
      !isEditing && !modalOpen &&
      document.activeElement !== searchInput
    ) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      searchInput.dispatchEvent(new Event('input'));
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', main);
} else {
  main();
}
