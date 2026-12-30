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
  const shortcuts = count => Array.from({ length: count }, (_, i) => ({ name: `Icon ${i + 1}`, url: `https://example.com/${i}` }));
  const read = () => page.evaluate(async () => (await chrome.storage.local.get('nt_shortcuts')).nt_shortcuts);
  async function seed(count, gap = 16) {
    await page.evaluate(async ({ items, gap }) => chrome.storage.local.set({
      nt_settings: { iconMode: 'letter', wallpaperSource: 'gradient', shortcutColumns: 4, shortcutRows: 2, shortcutGap: gap },
      nt_shortcuts: items,
    }), { items: shortcuts(count), gap });
    await page.reload();
    await page.locator('.shortcut-item').first().waitFor();
    await page.waitForFunction(() => !document.body.classList.contains('first-load'));
  }
  const measure = () => page.locator('#tab-shortcuts').evaluate(panel => {
    const grid = panel.firstElementChild;
    const box = panel.getBoundingClientRect();
    const columns = Number(grid.style.getPropertyValue('--shortcut-cols'));
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const cell = grid.firstElementChild.getBoundingClientRect().width;
    return {
      left: panel.scrollLeft, width: panel.clientWidth, columns,
      stride: columns * (cell + gap),
      items: [...grid.children].map((el, index) => {
        const rect = el.getBoundingClientRect();
        return { index, left: rect.left - box.left, right: rect.right - box.left, top: getComputedStyle(el).gridRowStart };
      }),
    };
  });
  async function checkPage(index, count) {
    await page.waitForFunction(({ index }) => {
      const panel = document.getElementById('tab-shortcuts');
      const grid = panel.firstElementChild;
      const stride = Number(grid.style.getPropertyValue('--shortcut-cols')) *
        (grid.firstElementChild.getBoundingClientRect().width + parseFloat(getComputedStyle(grid).columnGap));
      return [...grid.children].every(el => el.style.gridRow !== '')
        && Math.abs(panel.scrollLeft - index * stride) < 1;
    }, { index });
    const m = await measure();
    const visible = m.items.filter(item => item.right > 2.5 && item.left < m.width - 2.5);
    const start = index * m.columns * 2;
    const expected = Array.from({ length: Math.min(m.columns * 2, count - start) }, (_, i) => start + i);
    assert.deepEqual(visible.map(item => item.index), expected, JSON.stringify(m));
    for (const item of visible) {
      assert.ok(item.left >= 1.5 && item.right <= m.width - 1.5, `cropped icon: ${JSON.stringify(m)}`);
    }
    for (const top of new Set(visible.map(item => item.top))) {
      const row = visible.filter(item => item.top === top);
      assert.ok(Math.abs((row[0].left + row.at(-1).right) / 2 - m.width / 2) < 1, `row is not centered: ${JSON.stringify(m)}`);
    }
  }
  async function wheel(x, y) {
    await page.locator('#tab-shortcuts').hover();
    await page.mouse.wheel(x, y);
    // Let the debounced wheel action and native smooth/snap scrolling settle.
    await page.waitForTimeout(600);
  }
  for (const count of [9, 11, 16, 19]) {
    console.log('Pagination count', count);
    await seed(count);
    const pages = Math.ceil(count / 8);
    await checkPage(0, count);
    for (let i = 1; i < pages; i++) { await wheel(0, 100); await checkPage(i, count); }
    await page.screenshot({ path: path.join(artifacts, `last-page-${count}.png`) });
    await wheel(0, 100); await checkPage(pages - 1, count);
    for (let i = pages - 2; i >= 0; i--) { await wheel(0, -100); await checkPage(i, count); }
    await wheel(0, -100); await checkPage(0, count);
    await wheel(350, 0); await checkPage(1, count);
    await page.locator('.shortcut-open').first().focus();
    await page.keyboard.press('End'); await checkPage(pages - 1, count);
    await page.keyboard.press('Home'); await checkPage(0, count);
  }
  for (const gap of [0, 80]) {
    console.log('Responsive gap', gap);
    await seed(19, gap);
    await wheel(0, 100); await checkPage(1, 19);
    await page.setViewportSize({ width: 390, height: 844 });
    await checkPage(1, 19);
    let pages = Math.ceil(19 / ((await measure()).columns * 2));
    for (let i = 2; i < pages; i++) { await wheel(0, 100); await checkPage(i, 19); }
    await page.screenshot({ path: path.join(artifacts, `narrow-gap-${gap}.png`) });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await checkPage(2, 19); // Clamp the page when the wider layout has fewer pages.
  }
  // Shrinking from multiple pages to one must remove the stale scroll offset.
  await page.evaluate(async () => {
    const { nt_shortcuts: items } = await chrome.storage.local.get('nt_shortcuts');
    await chrome.storage.local.set({ nt_shortcuts: items.slice(0, 3) });
  });
  await page.waitForFunction(() => document.querySelectorAll('#shortcuts-grid > .shortcut-item').length === 3);
  await checkPage(0, 3);

  // Native form validation must permit correcting an invalid URL.
  async function edit(index) {
    await page.locator('#shortcuts-grid > .shortcut-item').nth(index).click({ button: 'right' });
    await page.locator('#context-edit-shortcut').click();
    await page.locator('#shortcut-editor-modal').waitFor({ state: 'visible' });
  }
  await edit(0);
  await page.locator('#shortcut-editor-url').fill('javascript:alert(1)');
  await page.locator('#shortcut-editor-save').click();
  assert.equal(await page.locator('#shortcut-editor-url').evaluate(el => el.validity.customError), true);
  await page.locator('#shortcut-editor-url').fill('https://valid.example/');
  await page.locator('#shortcut-editor-save').click();
  await page.locator('#shortcut-editor-modal').waitFor({ state: 'hidden' });
  assert.equal((await read())[0].url, 'https://valid.example/');

  // A second tab shifts the array while an editor remains open.
  const other = await context.newPage();
  await other.goto('chrome://newtab/');
  await other.locator('.shortcut-item').first().waitFor();
  for (const action of ['save', 'delete']) {
    await seed(3);
    await edit(1);
    await page.locator('#shortcut-editor-name').fill('Edited second icon');
    await other.evaluate(async () => {
      const { nt_shortcuts: items } = await chrome.storage.local.get('nt_shortcuts');
      await chrome.storage.local.set({ nt_shortcuts: items.slice(1) });
    });
    await page.locator(`#shortcut-editor-${action}`).click();
    await page.waitForTimeout(150);
    assert.deepEqual(await read(), shortcuts(3).slice(1));
    assert.equal(await page.locator('#shortcut-editor-modal').isVisible(), true);
    assert.equal(await page.locator('#shortcut-editor-name').inputValue(), 'Edited second icon');
    await page.locator('#shortcut-editor-cancel').click();
  }
  // A genuinely fresh install has visible defaults but no stored shortcut array.
  await page.evaluate(async () => chrome.storage.local.remove(['nt_shortcuts', 'nt_shortcut_snapshots']));
  await page.reload(); await page.locator('.shortcut-item').first().waitFor();
  const original = await page.locator('.shortcut-name').allTextContents();
  await edit(0);
  await page.locator('#shortcut-editor-name').fill('First edit');
  await page.locator('#shortcut-editor-save').click();
  await page.locator('#shortcut-editor-modal').waitFor({ state: 'hidden' });
  await page.locator('#search-input').blur();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.waitForFunction(name => document.querySelector('.shortcut-name').textContent === name, original[0]);
  assert.deepEqual(await page.locator('.shortcut-name').allTextContents(), original);
  assert.deepEqual(errors, []);
  console.log(`Shortcut browser regressions passed. Screenshots: ${artifacts}`);
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
