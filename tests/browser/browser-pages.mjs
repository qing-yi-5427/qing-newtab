/** Exercise the installed new-tab override and actual browser-internal destinations. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const context = await chromium.launchPersistentContext('', {
  ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
  headless: true,
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
});
try {
  context.setDefaultTimeout(10000);
  await context.route(/^https?:/, route => route.abort());
  const page = await context.newPage();
  async function home() {
    await page.goto('chrome://newtab/');
    await page.locator('.shortcut-item').first().waitFor();
  }
  await home();
  const edge = await page.evaluate(() => navigator.userAgent.includes('Edg/'));
  const tools = [
    ['history', '历史记录', 'edge://history/all', 'chrome://history/'],
    ['downloads', '下载内容', 'edge://downloads/all', 'chrome://downloads/'],
    ['favorites', '书签管理', 'edge://favorites/', 'chrome://bookmarks/'],
    ['extensions', '扩展管理', 'edge://extensions/', 'chrome://extensions/'],
  ];
  const input = page.locator('#search-input');
  for (const [action, label, edgeUrl, chromeUrl] of tools) {
    const expected = edge ? edgeUrl : chromeUrl;
    await page.mouse.click(8, 8, { button: 'right' });
    await page.locator('#context-' + action).click();
    await page.waitForURL(expected);
    await home();
    await input.fill(label);
    await page.locator('.local-result').filter({ hasText: '浏览器工具' }).click();
    await page.waitForURL(expected);
    await home();
  }

  const source = edge ? 'chrome://bookmarks/' : 'edge://favorites/';
  const target = edge ? 'edge://favorites/' : 'chrome://bookmarks/';
  await input.fill(source);
  await input.press('Enter');
  await page.waitForURL(target);
  await home();
  const saved = await page.evaluate(url => chrome.bookmarks.create({ title: '迁移的书签', url }), source);
  const bookmark = page.locator('.bm-link').filter({ hasText: '迁移的书签' });
  await bookmark.click({ button: 'right' });
  const opened = context.waitForEvent('page');
  await page.locator('#context-open-bookmark').click();
  const other = await opened;
  await other.waitForURL(target);
  await other.close();
  await bookmark.click();
  await page.waitForURL(target);
  await home();
  const [stored] = await page.evaluate(id => chrome.bookmarks.get(id), saved.id);
  assert.equal(stored.url, saved.url);
  console.log('PASS', edge ? 'Edge' : 'Chrome', 'menu, search, internal URLs and bookmark navigation');
} finally {
  await context.close();
}
