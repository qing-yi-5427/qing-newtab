/** Prove that pinned icons survive an Edge restart without HTTP cache or network. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const profile = await mkdtemp(path.join(os.tmpdir(), 'qing-pinned-icons-'));
const png = await readFile(path.join(root, 'icons/icon128-small.png'));
const auto = 'https://pin.example.org/';
const custom = 'https://assets.example.org/first.png';
const changed = 'https://assets.example.org/second.svg';
const google = 'https://www.google.com/s2/favicons?domain_url=https%3A%2F%2Fpin.example.org&sz=256';
let context;
let online = true;
const requests = [];
async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
    headless: true, args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  for (const page of context.pages()) await page.goto('about:blank');
  await context.route(/^https?:/, route => {
    const url = route.request().url();
    if (![google, custom, changed].includes(url)) return route.abort();
    requests.push(url);
    if (!online) return route.abort('internetdisconnected');
    if (url === changed) return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" fill="green"/></svg>',
    });
    return route.fulfill({ contentType: 'image/png', headers: { 'Cache-Control': 'no-store' }, body: png });
  });
  return context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
}
async function openHome() {
  const page = await context.newPage();
  await page.goto('edge://newtab/');
  return page;
}
async function seeIcons(page, customWidth = 128) {
  await page.waitForFunction(width =>
    document.querySelector('[data-path="0"] img.site-icon')?.naturalWidth === 128 &&
    document.querySelector('[data-path="1"] img.custom-icon')?.naturalWidth === width, customWidth);
}
try {
  const worker = await launch();
  const shortcuts = [{ name: 'Automatic', url: auto }, { name: 'Imported', url: auto, icon: custom }];
  await worker.evaluate(nt_shortcuts => chrome.storage.local.set({
    nt_schema_version: 5, nt_shortcuts,
    nt_settings: { showBookmarks: false, wallpaperSource: 'gradient', iconMode: 'favicon' },
  }), shortcuts);
  const first = await openHome();
  await seeIcons(first);
  await first.waitForFunction(async sources => {
    const cache = await caches.open('qing-pinned-icons-v1');
    return (await Promise.all(sources.map(source => cache.match(source)))).every(Boolean);
  }, [google, custom]);
  requests.length = 0;
  const warm = await openHome();
  await seeIcons(warm);
  assert.deepEqual(requests, [], 'warm shortcuts also skip the network while online');
  const cdp = await context.newCDPSession(first);
  await cdp.send('Network.clearBrowserCache');
  await context.close();
  online = false;
  const nextWorker = await launch();
  requests.length = 0;
  await context.setOffline(true);
  const offline = await openHome();
  await seeIcons(offline);
  assert.deepEqual(requests, [], 'warm shortcuts make zero icon network requests');
  online = true;
  await context.setOffline(false);
  const edited = [shortcuts[0], { ...shortcuts[1], icon: changed }];
  await nextWorker.evaluate(nt_shortcuts => chrome.storage.local.set({ nt_shortcuts }), edited);
  const refreshed = await openHome();
  await seeIcons(refreshed, 144);
  assert.ok(requests.includes(changed), 'replacing an icon uses the new source while the old copy still exists');
  await refreshed.waitForFunction(async source => !!(await caches.match(source, { cacheName: 'qing-pinned-icons-v1' })), changed);
  await offline.locator('#tab-shortcuts').click({ button: 'right' });
  await offline.locator('#context-settings').click();
  await offline.locator('#settings-tab-data').click();
  await offline.locator('#settings-clear-cache').click();
  await offline.waitForFunction(() => document.querySelector('#data-status')?.textContent.includes('已清理'));
  assert.equal(await offline.evaluate(() => caches.has('qing-pinned-icons-v1')), false);
  assert.deepEqual(await nextWorker.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts), edited);
  console.log('Passed Edge: automatic and imported icons survive restart and HTTP cache clearing, zero offline requests, settings cleanup and replacement.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
