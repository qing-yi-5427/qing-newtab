import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { readITabGroups, planITabImport, isLocalNetworkUrl } from '../src/itab-import.js';
import { folderLaunchUrls, openFolderUrls } from '../src/folder-launch.js';
import { initHomeCustomization } from '../src/home-customization.js';
import { runITabImport } from '../src/itab-import-ui.js';
import { getShortcuts, saveShortcuts } from '../src/storage.js';

const link = (name, url) => ({ name, url });
const backup = { navConfig: [
  { name: '首页', children: [link('文档', 'https://docs.example'), { component: 'clock' }] },
  { title: '工具', children: [link('NAS', 'http://nas.local'), link('门户', 'https://portal.example')] },
  { name: '工作', children: [
    { name: '项目', children: [link('镜像', 'https://portal.example/'), link('研发', 'https://dev.example')] },
  ] },
] };

test('any number of iTab pages, nested groups, exact URLs and existing customizations survive merge and re-import', () => {
  const groups = readITabGroups(backup);
  assert.deepEqual(groups.map(group => group.name), ['首页', '工具', '工作 / 项目']);
  assert.equal(readITabGroups({ navConfig: [backup.navConfig[0]] }).length, 1);
  assert.equal(readITabGroups({ shortcuts: [] }), null);
  const original = [{ type: 'folder', name: '首页', children: [link('旧名称', 'https://old.example/')] }];
  const selection = new Set([0, 1, 2]);
  const plan = planITabImport(groups, selection, original, true);
  assert.equal(original[0].children.length, 1);
  assert.equal(plan.counts[0].skipped, 1);
  assert.equal(plan.counts[2].duplicates, 1);
  assert.equal(plan.added, 3);
  assert.deepEqual(plan.localBookmarks.map(item => item.url), ['http://nas.local/']);
  const again = planITabImport(groups, selection, plan.shortcuts, true, new Set(['http://nas.local/']));
  assert.equal(again.added, 0);
  assert.deepEqual(again.shortcuts, plan.shortcuts);
  assert.deepEqual(again.localBookmarks, []);
  assert.equal(planITabImport(groups, new Set([1]), [], false).shortcuts[0].children.length, 2);
  assert.equal(isLocalNetworkUrl('http://[fd00::abcd]'), true);
  assert.equal(isLocalNetworkUrl('http://169.254.example.org'), false);
});

test('preview cancel does not write; partial bookmark failures can be resumed without duplicate shortcuts or bookmarks', async t => {
  const html = await readFile(new URL('../newtab.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'https://example.test/' });
  t.after(() => dom.window.close());
  const dialog = dom.window.document.getElementById('itab-preview');
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => { dialog.removeAttribute('open'); dialog.dispatchEvent(new dom.window.Event('close')); };
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  const originalChrome = globalThis.chrome;
  t.after(() => {
    delete globalThis.document; delete globalThis.localStorage;
    if (originalChrome) globalThis.chrome = originalChrome; else delete globalThis.chrome;
  });
  const bar = { id: '1', title: 'Bookmarks bar', folderType: 'bookmarks-bar' };
  const bookmarks = [];
  let folder;
  let fail = true;
  globalThis.chrome = { bookmarks: {
    async getChildren(id) {
      if (id === '0') return [bar];
      if (id === '1') return folder ? [folder] : [];
      return bookmarks;
    },
    async create(data) {
      if (!data.url) { folder = { ...data, id: 'local' }; return folder; }
      if (data.title === '路由器' && fail) { fail = false; throw Error('暂时无法写入'); }
      const item = { ...data, id: String(bookmarks.length + 2) };
      bookmarks.push(item);
      return item;
    },
  } };
  const groups = readITabGroups({ navConfig: [{ name: '工作', children: [
    link('站点', 'https://example.org'), link('NAS', 'http://nas.local'), link('路由器', 'http://192.168.1.1'),
  ] }] });
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const get = id => document.getElementById(id);
  initHomeCustomization();
  const home = get('home-customize');
  home.open = true;
  home.querySelector('summary').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(home.open, false);
  assert.equal(document.activeElement, home.querySelector('summary'));
  const original = [link('保留', 'https://old.example/')];
  await saveShortcuts(original);
  const cancelled = runITabImport(groups);
  await wait();
  get('itab-local').click();
  await wait();
  get('itab-cancel').click();
  assert.equal(await cancelled, null);
  assert.deepEqual(await getShortcuts(), original);
  assert.equal(folder, undefined);

  const completed = runITabImport(groups);
  await wait();
  get('itab-local').click();
  await wait();
  get('itab-confirm').click();
  await wait();
  assert.equal(dialog.open, true);
  assert.match(get('itab-status').textContent, /已写入/);
  assert.equal(bookmarks.length, 1);
  assert.equal((await getShortcuts()).length, 2);
  get('itab-confirm').click();
  const result = await completed;
  assert.match(result.message, /1 个快捷方式、2 个内网书签/);
  assert.equal(bookmarks.length, 2);
  assert.equal((await getShortcuts()).length, 2);
});

test('folder launch deduplicates destinations and continues after an individual tab fails', async t => {
  const urls = folderLaunchUrls([
    link('A', 'a.example'), link('A2', 'https://a.example/'), link('invalid', 'mailto:user@example.org'),
    link('B', 'https://b.example'), link('C', 'https://c.example'),
  ]);
  assert.equal(urls.length, 3);
  const options = [];
  const original = globalThis.chrome;
  t.after(() => { if (original) globalThis.chrome = original; else delete globalThis.chrome; });
  globalThis.chrome = { tabs: { async create(data) {
    options.push(data);
    if (data.url.includes('b.example')) throw Error('blocked');
  } } };
  assert.deepEqual(await openFolderUrls(urls), { opened: 2, failed: 1 });
  assert.deepEqual(options, urls.map(url => ({ url, active: false })));
});
