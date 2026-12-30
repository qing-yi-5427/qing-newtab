/** Built-in browser tools shared by the context menu, search and bookmarks. */
import { showToast } from './toast.js';

export function isEdgeBrowser(agent) {
  const brands = agent?.userAgentData?.brands || [];
  if (brands.some(({ brand }) => brand === 'Microsoft Edge')) return true;
  if (brands.some(({ brand }) => brand === 'Google Chrome')) return false;
  return /\bEdg\//.test(agent?.userAgent || '');
}

const tools = {
  history: { label: '历史记录', edge: 'edge://history/all', chrome: 'chrome://history/' },
  downloads: { label: '下载内容', edge: 'edge://downloads/all', chrome: 'chrome://downloads/' },
  favorites: { label: '书签管理', edge: 'edge://favorites/', chrome: 'chrome://bookmarks/' },
  extensions: { label: '扩展管理', edge: 'edge://extensions/', chrome: 'chrome://extensions/' },
};

const browser = isEdgeBrowser(globalThis.navigator) ? 'edge' : 'chrome';
export const BROWSER_PAGES = Object.fromEntries(
  Object.entries(tools).map(([name, tool]) => [name, { label: tool.label, url: tool[browser] }])
);

// Resolve only known tool addresses at navigation time. Keep the stored bookmark intact.
const destinations = new Map();
for (const tool of Object.values(tools)) {
  destinations.set(tool.edge.replace(/\/$/, ''), tool[browser]);
  destinations.set(tool.chrome.replace(/\/$/, ''), tool[browser]);
}
destinations.set('edge://history', BROWSER_PAGES.history.url);
destinations.set('edge://downloads', BROWSER_PAGES.downloads.url);

export function browserPageUrl(value) {
  if (!/^(edge|chrome):\/\//i.test(value)) return '';
  const base = value.split(/[?#]/, 1)[0];
  const target = destinations.get(base.toLowerCase().replace(/\/$/, ''));
  return target ? target + value.slice(base.length) : '';
}

// Plain links from extension pages cannot navigate to privileged browser pages.
export async function openBrowserPage(nameOrUrl, { newTab = false, active = true } = {}) {
  const url = Object.hasOwn(BROWSER_PAGES, nameOrUrl)
    ? BROWSER_PAGES[nameOrUrl].url : browserPageUrl(nameOrUrl);
  if (!url) return false;
  try {
    if (newTab) await chrome.tabs.create({ url, active });
    else await chrome.tabs.update({ url });
    return true;
  } catch {
    showToast('无法打开浏览器页面。', true);
    return false;
  }
}
