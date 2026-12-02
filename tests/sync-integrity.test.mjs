import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mergeCredentialSettings } from '../src/credential-settings.js';

const context = new AsyncLocalStorage();
Object.defineProperty(globalThis, 'chrome', { configurable: true, get: () => context.getStore() });
function area(data = {}) {
  return {
    data,
    async get(keys) {
      if (keys == null) return structuredClone(data);
      return structuredClone(Object.fromEntries([keys].flat().filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
  };
}
let number = 0;
async function device(sync, seed = {}) {
  const local = area(seed);
  const api = { storage: { local, sync } };
  const run = fn => context.run(api, fn);
  const mod = await run(() => import('../src/storage.js?isolated=' + (++number)));
  return {
    local, mod, settings: () => run(() => mod.getSettings()), tree: () => run(() => mod.getShortcuts()),
    enable: () => run(() => mod.setSyncEnabled(true)), disable: () => run(() => mod.setSyncEnabled(false)),
    reconcile: resolution => run(() => mod.syncFromBrowser({ resolution })),
    set: fields => run(() => mod.saveSettings(fields)), save: tree => run(() => mod.saveShortcuts(tree)),
    error: () => run(() => mod.getSyncError()), run,
  };
}
const link = (name, icon = null) => ({ name, url: 'https://example.test/' + encodeURIComponent(name), icon });

test('a theme edit on a stale device preserves new shortcuts and device-local images', async () => {
  const sourceImage = 'data:image/png;base64,example';
  const first = link('one', sourceImage);
  const cloud = area();
  const a = await device(cloud, { nt_shortcuts: [first] });
  const b = await device(cloud);
  await a.enable(); await b.enable();
  assert.equal((await b.tree())[0].icon, null);
  await a.save([first, link('two')]); await a.reconcile();
  const generation = cloud.data.nt_sync_v2_meta.revision;
  await b.set({ theme: 'dark' }); await b.reconcile(); await a.reconcile();
  assert.equal(cloud.data.nt_sync_v2_meta.revision, generation);
  assert.deepEqual((await a.tree()).map(item => item.name), ['one', 'two']);
  assert.equal((await a.settings()).theme, 'dark');
  const copy = await b.tree(); copy[0].name = 'renamed'; copy.reverse();
  await b.save(copy); await b.reconcile(); await a.reconcile();
  assert.equal((await a.tree())[1].icon, sourceImage);
  assert.ok(!JSON.stringify(cloud.data).includes(sourceImage));
  await a.disable(); await b.disable();
});

test('conflicting edits remain recoverable, including offline sibling uploads', async () => {
  const cloud = area(), a = await device(cloud, { nt_shortcuts: [link('initial')] });
  await a.enable();
  const offlineCloud = area(structuredClone(cloud.data));
  const b = await device(offlineCloud);
  await b.enable();
  await a.save([{ ...(await a.tree())[0], name: 'A' }]); await a.reconcile();
  await b.save([{ ...(await b.tree())[0], name: 'B' }]); await b.reconcile();
  Object.assign(cloud.data, structuredClone(offlineCloud.data));
  await assert.rejects(a.reconcile(), /两台设备/);
  assert.equal((await a.error()).conflict, true);
  assert.equal((await a.tree())[0].name, 'A');
  await a.reconcile('remote');
  assert.equal((await a.tree())[0].name, 'B');
  assert.equal(await a.error(), null);
  const restored = await a.run(() => a.mod.restoreLastShortcutSnapshot());
  assert.equal(restored[0].name, 'A');
  await a.disable(); await b.disable();
});

test('large folders and multibyte strings fit per-item quota and partial generations never apply', async () => {
  const cloud = area();
  const a = await device(cloud, { nt_shortcuts: [{ type: 'folder', name: '中文', children: Array.from({ length: 85 }, (_, i) => link('中文项目文档资料' + i)) }] });
  await a.enable();
  assert.ok(cloud.data.nt_sync_v2_meta.chunkCount > 1);
  for (const [key, value] of Object.entries(cloud.data)) assert.ok(Buffer.byteLength(key + JSON.stringify(value)) <= 8192);
  const b = await device(cloud);
  await b.enable();
  assert.deepEqual(await a.tree(), await b.tree());
  delete cloud.data.nt_sync_tree_1;
  await assert.rejects(b.reconcile(), /完整/);
  assert.equal((await b.tree())[0].children.length, 85);
  await a.disable(); await b.disable();
});

test('failed initial upload leaves sync off, with a retryable status', async () => {
  const cloud = area(), originalSet = cloud.set;
  cloud.set = async () => { throw new Error('quota exceeded'); };
  const a = await device(cloud, { nt_shortcuts: [link('a')] });
  await assert.rejects(a.enable(), /quota/);
  assert.equal((await a.settings()).syncEnabled, false);
  assert.match((await a.error()).message, /quota/);
  cloud.set = originalSet; await a.enable();
  assert.equal((await a.settings()).syncEnabled, true); assert.equal(await a.error(), null);
  await a.disable();
});

test('native import fails atomically and never rebinds credentials on import or sync', async () => {
  const cloud = area(), a = await device(cloud, { nt_settings: { theme: 'light', llmBaseUrl: 'https://original.example/api', llmApiKey: 'local-demo' }, nt_shortcuts: [link('old')] });
  const rawBefore = structuredClone(a.local.data), set = a.local.set.bind(a.local);
  a.local.set = async values => { if (Object.hasOwn(values, 'nt_shortcuts')) throw new Error('quota'); await set(values); };
  const newSettings = { theme: 'dark', llmBaseUrl: 'https://next.example/api', llmApiKey: 'never-import' };
  const restore = () => a.run(() => a.mod.importConfiguration(newSettings, [link('new')], { customWallpaper: '' }));
  await assert.rejects(restore(), /quota/);
  assert.deepEqual(a.local.data, rawBefore);
  a.local.set = set;
  await restore(); assert.equal((await a.settings()).llmApiKey, '');
  const b = await device(cloud, { nt_settings: { llmBaseUrl: 'https://original.example/api', llmApiKey: 'another-demo' } });
  await a.enable(); await b.enable();
  assert.equal((await b.settings()).llmApiKey, ''); assert.equal((await b.settings()).llmBaseUrl, newSettings.llmBaseUrl);
  await a.disable(); await b.disable();
  const local = { llmBaseUrl: 'https://original.example/api', llmApiKey: 'demo' };
  assert.equal(mergeCredentialSettings(local, { llmBaseUrl: 'https://original.example/v2' }).llmApiKey, 'demo');
  assert.equal(mergeCredentialSettings(local, { llmBaseUrl: 'https://elsewhere.example/v1' }).llmApiKey, '');
  assert.throws(() => mergeCredentialSettings(local, { llmApiKey: 'new' }, 'https://elsewhere.example'), /地址已变更/);
});

test('a version-one cloud is upgraded safely and missing legacy chunks cannot clear the device', async () => {
  const cloud = area({ nt_sync_meta: { version: 1, updatedAt: Date.now(), chunkCount: 2 }, nt_sync_settings: { theme: 'dark' }, nt_sync_shortcuts_0: [link('one')] });
  const a = await device(cloud);
  await assert.rejects(a.enable(), /完整/);
  cloud.data.nt_sync_shortcuts_1 = [link('two')];
  await a.enable();
  assert.equal((await a.settings()).theme, 'dark'); assert.equal((await a.tree()).length, 2);
  assert.equal(cloud.data.nt_sync_v2_meta.version, 2);
  assert.equal(cloud.data.nt_sync_meta.version, 1);
  assert.deepEqual(cloud.data.nt_sync_shortcuts_0, [link('one')]);
  await a.disable();
});

test('offline devices merge independent edits and insertions by stable item ID', async () => {
  const cloud = area(), a = await device(cloud, { nt_shortcuts: [link('left'), link('right')] });
  await a.enable();
  const branch = area(structuredClone(cloud.data)), b = await device(branch);
  await b.enable();
  const local = await a.tree(), remote = await b.tree();
  local[0].url = 'https://new.example/'; local.push(link('added A'));
  remote[1].name = 'renamed'; remote.splice(1, 0, link('added B'));
  await a.save(local); await a.reconcile(); await b.save(remote); await b.reconcile();
  Object.assign(cloud.data, structuredClone(branch.data)); await a.reconcile();
  const merged = await a.tree();
  assert.deepEqual(merged.map(item => item.name), ['left', 'added B', 'renamed', 'added A']);
  assert.equal(merged[0].url, 'https://new.example/');
  assert.equal(new Set(merged.map(item => item.syncId)).size, 4);
  await a.disable(); await b.disable();
});
