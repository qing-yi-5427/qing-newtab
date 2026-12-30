/** Browser regressions; uses an isolated profile and blocks remote requests. */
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
  await page.goto('chrome://newtab/');
  await page.locator('.shortcut-item').first().waitFor();
  const items = ['A', 'B', 'C'].map(name => ({ name, url: `https://${name.toLowerCase()}.example/` }));
  const folder = (name, children) => ({ type: 'folder', name, children });
  async function seed(list) {
    await page.evaluate(async list => chrome.storage.local.set({ nt_shortcuts: list,
      nt_settings: { iconMode: 'letter', wallpaperSource: 'gradient' } }), list);
    await page.reload(); await page.locator('.shortcut-item').first().waitFor();
    await page.waitForFunction(() => !document.body.classList.contains('first-load'));
  }
  const read = () => page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts);
  async function names(expected) {
    await page.waitForFunction(expected => chrome.storage.local.get('nt_shortcuts').then(x =>
      JSON.stringify(x.nt_shortcuts.map(i => i.name)) === JSON.stringify(expected)), expected);
  }
  await seed(items);
  let tiles = page.locator('#shortcuts-grid > .shortcut-item');
  await tiles.nth(0).dragTo(tiles.nth(2), { targetPosition: { x: 82, y: 70 } });
  await names(['B', 'C', 'A']);
  await tiles.nth(0).dragTo(tiles.nth(1), { targetPosition: { x: 43, y: 25 } });
  await page.waitForFunction(() => chrome.storage.local.get('nt_shortcuts').then(x => x.nt_shortcuts[0].type === 'folder'));
  assert.deepEqual((await read())[0].children.map(x => x.name), ['C', 'B']);
  await page.locator('.shortcut-folder .shortcut-open').click();
  let children = page.locator('.folder-child');
  await children.nth(0).dragTo(children.nth(1), { targetPosition: { x: 82, y: 70 } });
  await page.waitForFunction(() => chrome.storage.local.get('nt_shortcuts').then(x => x.nt_shortcuts[0].children[0].name === 'B'));
  assert.equal(await page.locator('#shortcut-folder-modal').isVisible(), true);
  await children.nth(0).dragTo(page.locator('#shortcut-folder-modal'), { targetPosition: { x: 10, y: 10 } });
  await names(['C', 'A', 'B']);
  await page.locator('#shortcut-folder-modal').waitFor({ state: 'hidden' });
  const other = await context.newPage(); await other.goto('chrome://newtab/');
  await other.locator('.shortcut-item').first().waitFor();
  const f = folder('First', items.slice(0, 2));
  const g = folder('Second', items.slice(1));
  await seed([items[0], f, g]);
  await tiles.nth(1).locator('.shortcut-open').click();
  await other.evaluate(async list => chrome.storage.local.set({ nt_shortcuts: list }), [f, g]);
  await page.waitForFunction(() => document.getElementById('shortcut-folder-modal').dataset.index === '0');
  const snapshots = await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcut_snapshots')).nt_shortcut_snapshots.length);
  const input = page.locator('#shortcut-folder-name');
  await input.fill('Renamed'); await input.press('Enter');
  await names(['Renamed', 'Second']);
  // Enter's change/blur path must produce exactly one local rename snapshot.
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('nt_shortcut_snapshots')).nt_shortcut_snapshots.length), snapshots + 1, JSON.stringify(await page.evaluate(async () => chrome.storage.local.get(['nt_shortcuts', 'nt_shortcut_snapshots']))));
  await other.evaluate(async list => chrome.storage.local.set({ nt_shortcuts: list }), [g]);
  await page.locator('#shortcut-folder-modal').waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), [g]);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.waitForTimeout(200);
  assert.deepEqual(await read(), [g]);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(artifacts, 'folder-sync.png') });
  console.log('PASS: native drag reorder/group, folder reorder/move-out/dissolution, cross-tab folder rebase/rename/removal and guarded undo.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
