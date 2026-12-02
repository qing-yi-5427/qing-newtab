/** Exercise the real file chooser, native modal, bookmark API, and folder launch in an isolated Edge profile. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../../', import.meta.url));
const profile = await mkdtemp(path.join(tmpdir(), 'qing-itab-profile-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
    headless: true, viewport: { width: 960, height: 720 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  await context.route(/^https?:/, route => route.abort());
  const page = await context.newPage();
  await page.goto('edge://newtab/');
  const trigger = page.locator('#home-customize summary');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'home-customize-settings');
  await page.keyboard.press('Enter');
  await page.locator('#settings-modal:not(.hidden)').waitFor();
  await page.locator('#settings-cancel').click();
  const file = {
    name: 'itab.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ navConfig: [
      { name: '忽略', children: [{ name: '跳过', url: 'https://unused.example/' }] },
      { name: '工作', children: [
        { name: 'A', url: 'https://a.example/' }, { name: 'B', url: 'https://b.example/' },
        { name: 'NAS', url: 'http://nas.local/' },
      ] },
    ] })),
  };
  async function preview() {
    await trigger.click();
    const pending = page.waitForEvent('filechooser');
    await page.locator('#home-import-itab').click();
    await (await pending).setFiles(file);
    await page.locator('#itab-preview[open]').waitFor();
  }
  const original = await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts);
  await preview();
  await page.keyboard.press('Escape');
  await page.locator('#itab-preview').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts), original);
  await page.locator('#settings-cancel').click();
  await preview();
  await page.locator('#itab-groups label').filter({ hasText: '忽略' }).locator('input').uncheck();
  await page.locator('#itab-local').check();
  await page.locator('#itab-confirm').click();
  await page.locator('#itab-preview').waitFor({ state: 'hidden' });
  const saved = await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts);
  assert.deepEqual(saved.find(item => item.name === '工作')?.children.map(item => item.url), ['https://a.example/', 'https://b.example/']);
  assert.ok(saved.every(item => item.name !== '忽略'));
  assert.equal(await page.evaluate(async () => (await chrome.bookmarks.search({ url: 'http://nas.local/' })).length), 1);
  await page.locator('#settings-cancel').click();
  await preview();
  await page.locator('#itab-groups label').filter({ hasText: '忽略' }).locator('input').uncheck();
  await page.locator('#itab-local').check();
  await page.waitForFunction(() => document.getElementById('itab-counts').textContent.includes('重复 3 个'));
  await page.locator('#itab-confirm').click();
  await page.locator('#itab-preview').waitFor({ state: 'hidden' });
  await page.locator('#settings-cancel').click();
  await page.locator('.shortcut-item').filter({ hasText: '工作' }).locator('button').first().click();
  const launch = page.locator('#shortcut-folder-open-all');
  assert.match(await launch.textContent(), /2/);
  const before = context.pages().length;
  await launch.click();
  await page.waitForFunction(async n => (await chrome.tabs.query({})).length >= n + 2, before);
  assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts), saved);
  console.log('Edge iTab migration, keyboard entry, repeated imports, bookmarks and folder launch passed.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
