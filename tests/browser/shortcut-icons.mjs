/** Real Edge regressions; uses an isolated profile and blocks remote requests. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const profile = await mkdtemp(path.join(tmpdir(), 'qing-shortcuts-profile-'));
const artifacts = process.env.BROWSER_ARTIFACTS || await mkdtemp(path.join(tmpdir(), 'qing-shortcuts-results-'));
await mkdir(artifacts, { recursive: true });
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
    headless: true, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  await context.route(/^https?:/, route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('edge://newtab/');
  await page.locator('.shortcut-item').first().waitFor();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect x="20" y="20" width="88" height="88" rx="18" fill="white"/></svg>';
  await context.route('https://preview.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: svg }));
  await page.locator('#tab-shortcuts').click({ button: 'right' });
  await page.locator('#context-add-shortcut').click();
  await page.locator('#shortcut-editor-name').fill('工作');
  await page.locator('#shortcut-editor-url').fill('https://preview.example');
  await page.waitForFunction(() => document.querySelector('#shortcut-editor-icon-preview img.site-icon')?.naturalWidth === 128);
  await page.locator('#shortcut-icon-generate').click();
  assert.equal(await page.locator('#shortcut-editor-icon-preview svg text').textContent(), '工');
  assert.equal(await page.locator('#shortcut-editor-icon-preview svg rect').count(), 0);
  await page.locator('#shortcut-editor-name').fill('学习');
  await page.waitForFunction(() => document.querySelector('#shortcut-editor-icon-preview svg text')?.textContent === '学');
  await page.locator('#shortcut-icon-browse').click();
  assert.equal(await page.locator('#shortcut-icon-results button').count(), 120);
  await page.locator('#shortcut-icon-categories button', { hasText: '影音' }).click();
  assert.equal(await page.locator('#shortcut-icon-results button').count(), 12);
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await page.locator('#shortcut-icon-results img').first().evaluate(el => getComputedStyle(el).filter), 'invert(1)');
  await page.screenshot({ path: path.join(artifacts, 'outline-picker-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await page.locator('#shortcut-icon-results img').first().evaluate(el => getComputedStyle(el).filter), 'none');
  await page.screenshot({ path: path.join(artifacts, 'outline-picker.png') });
  await page.locator('#shortcut-icon-query').fill('音乐');
  await page.locator('#shortcut-icon-query').press('Enter');
  await page.locator('#shortcut-icon-results button').first().waitFor();
  assert.equal(await page.locator('#shortcut-icon-results button').count(), 1);
  assert.equal(await page.locator('#shortcut-icon-results button').first().getAttribute('aria-label'), '音乐');
  await page.setViewportSize({ width: 390, height: 640 });
  await page.screenshot({ path: path.join(artifacts, 'icon-library-narrow.png') });
  await page.locator('#shortcut-icon-results button').first().click();
  await page.waitForFunction(() => document.querySelector('#shortcut-editor-icon-preview img')?.src.startsWith('data:image/png'));
  assert.equal(await page.locator('#shortcut-icon-library').isVisible(), false);
  await page.screenshot({ path: path.join(artifacts, 'chosen-library-icon.png') });
  await page.locator('#shortcut-editor-save').click();
  await page.locator('#shortcut-editor-modal').waitFor({ state: 'hidden' });
  const saved = await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts.at(-1));
  assert.match(saved.icon, /^data:image\/png/);
  assert.equal(saved.iconKind, 'outline');
  const alpha = await page.evaluate(async src => {
    const image = new Image(); image.src = src; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, 128, 128).data;
    const pixels = Array.from({ length: 128 * 128 }, (_, i) => data[i * 4 + 3]);
    return { corner: pixels[0], clear: pixels.filter(x => x === 0).length, painted: pixels.filter(x => x > 0).length };
  }, saved.icon);
  assert.equal(alpha.corner, 0);
  assert.ok(alpha.clear > 128 * 128 * .6);
  assert.ok(alpha.painted > 0);
  await context.route('https://api.iconify.design/**', route => route.abort());
  await page.reload();
  await page.locator('.shortcut-item').last().waitFor();
  await page.waitForFunction(() => document.querySelector('#shortcuts-grid > .shortcut-item:last-child img')?.naturalWidth === 128);
  await page.locator('#shortcuts-grid > .shortcut-item').last().click({ button: 'right' });
  await page.locator('#context-edit-shortcut').click();
  await page.locator('#shortcut-icon-browse').click();
  await page.locator('#shortcut-icon-query').fill('anything');
  await page.locator('#shortcut-icon-search').click();
  await page.waitForFunction(() => document.getElementById('shortcut-icon-status').textContent.includes('没有匹配'));
  await page.locator('#shortcut-icon-generate').click();
  await page.locator('#shortcut-editor-save').click();
  await page.locator('#shortcut-editor-modal').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts.at(-1).iconKind), 'generated');
  assert.deepEqual(errors, []);
  assert.equal(await page.locator('#shortcuts-grid > .shortcut-item:last-child svg rect').count(), 0);
  console.log('PASS: 120 offline outlines, categories/filtering, transparent PNG pixels, transparent generated letters and reload persistence.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
