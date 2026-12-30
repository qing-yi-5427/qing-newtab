/** Isolated browser regression for paged icons, native bookmark moves and search. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const profile = await mkdtemp(path.join(os.tmpdir(), 'qing-search-icons-'));
const image = await readFile(path.join(root, 'icons/icon128-small.png'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
    headless: true, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  context.setDefaultTimeout(10000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  for (const page of context.pages()) await page.goto('about:blank');
  const icons = new Set();
  await context.route(/^https?:/, async route => {
    const request = new URL(route.request().url());
    if (request.pathname === '/s2/favicons') {
      icons.add(new URL(request.searchParams.get('domain_url')).hostname);
      return route.fulfill({ contentType: 'image/png', body: image });
    }
    if (request.hostname === 'www.bing.com' && request.pathname === '/search') {
      return route.fulfill({ contentType: 'text/plain', body: 'offline search target' });
    }
    return route.abort();
  });
  const folder = await worker.evaluate(async () => {
    await chrome.storage.local.set({
      nt_schema_version: 5, nt_settings: { wallpaperSource: 'gradient', iconMode: 'favicon' },
      nt_shortcuts: Array.from({ length: 120 }, (_, i) => ({ name: `Tile ${i}`, url: `https://tile-${i}.example.org/` })),
    });
    const tree = await chrome.bookmarks.getTree();
    const folder = await chrome.bookmarks.create({ parentId: tree[0].children[0].id, title: '审查' });
    for (let i = 0; i < 130; i++) {
      await chrome.bookmarks.create({ parentId: folder.id, title: `项目文档 ${i}`, url: `https://bookmarks.example.org/${i}` });
    }
    return folder.id;
  });
  const page = await context.newPage();
  await page.goto('chrome://newtab/');
  await page.waitForFunction(() => document.querySelector('.bm-link img.site-icon')?.naturalWidth === 128);
  const grid = page.locator('#shortcuts-grid');
  await page.waitForFunction(() => document.querySelectorAll('#shortcuts-grid img.site-icon').length === 48);
  assert.equal([...icons].filter(host => host.startsWith('tile-')).length, 48);
  assert.ok(icons.has('bookmarks.example.org'));
  assert.equal(await page.locator('.bm-link').count(), 48);

  await grid.evaluate(el => { el.parentElement.scrollLeft = el.parentElement.scrollWidth; });
  await page.waitForFunction(() => document.querySelector('[data-path="119"] img.site-icon')?.naturalWidth === 128);
  const links = page.locator('.bm-link');
  const dragged = await links.nth(0).elementHandle();
  const source = await dragged.boundingBox();
  const target = await links.nth(2).boundingBox();
  await page.mouse.move(source.x + 12, source.y + 10);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width - 10, target.y + 10, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(async id => {
    const children = await chrome.bookmarks.getChildren(id);
    return children[2]?.title === '项目文档 0';
  }, folder);
  await page.waitForFunction(element => !element.isConnected, dragged);
  await page.waitForFunction(() => document.querySelectorAll('.bm-link')[2]?.title === '项目文档 0');
  const more = page.getByRole('button', { name: '加载更多书签' });
  await more.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelectorAll('.bm-link').length > 48);

  await page.evaluate(async () => {
    const { nt_settings } = await chrome.storage.local.get('nt_settings');
    await chrome.storage.local.set({ nt_settings: { ...nt_settings, showBookmarks: false } });
  });
  await page.waitForFunction(() => !document.querySelector('.bm-link'));
  await worker.evaluate(id => chrome.bookmarks.create({ parentId: id, title: '新增网站', url: 'https://new.example.org/' }), folder);
  await page.waitForTimeout(160); // Twice the native bookmark-event debounce.
  assert.equal(await links.count(), 0);

  const input = page.locator('#search-input');
  for (const query of ['xmwd', 'xiangmuwendang']) {
    await input.fill(query);
    await page.locator('.local-result').first().waitFor();
    assert.match(await page.locator('.local-result strong').first().textContent(), /^项目文档/);
  }
  await input.press('ArrowDown');
  await page.evaluate(() => {
    const input = document.querySelector('#search-input');
    input.value = 'fresh query';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('search-form').requestSubmit();
  });
  await page.waitForURL('https://www.bing.com/search?q=fresh%20query');
  console.log('Passed browser regressions for cold and paged icons, bookmark paging, forward drag, hidden updates and local pinyin/Enter.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
