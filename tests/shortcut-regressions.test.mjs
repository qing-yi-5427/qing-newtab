import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import * as storage from '../src/storage.js';
import * as state from '../src/state.js';
import { initShortcuts, openShortcutEditor, renderShortcuts, openShortcutFolder, undoLastShortcutChange } from '../src/shortcuts.js';

const html = await readFile(new URL('../newtab.html', import.meta.url), 'utf8');
const turn = () => new Promise(resolve => setTimeout(resolve, 10));
const items = ['A', 'B', 'C'].map(name => ({ name, url: `https://${name.toLowerCase()}.example/` }));
async function withPage(run) {
  const dom = new JSDOM(html, { url: 'https://extension.test/' });
  const names = ['window', 'document', 'localStorage'];
  const previous = names.map(name => globalThis[name]);
  names.forEach(name => { globalThis[name] = dom.window[name]; });
  try {
    await storage.saveSettings({ iconMode: 'letter' });
    initShortcuts();
    await turn();
    await run(dom.window);
    await turn();
  } finally {
    dom.window.close();
    names.forEach((name, i) => {
      if (previous[i] === undefined) delete globalThis[name];
      else globalThis[name] = previous[i];
    });
  }
}

test('first edit and first deletion can restore the visible default shortcuts', async () => {
  await withPage(async () => {
    const defaults = await storage.getShortcuts();
    for (const next of [[{ ...defaults[0], name: 'Edited' }, ...defaults.slice(1)], defaults.slice(1)]) {
      localStorage.removeItem(storage.KEYS.shortcuts);
      localStorage.removeItem(storage.KEYS.shortcutSnapshots);
      await storage.saveShortcuts(next);
      assert.deepEqual(await storage.restoreLastShortcutSnapshot(), defaults);
      assert.deepEqual(await storage.getShortcuts(), defaults);
    }
  });
});

test('correcting an invalid shortcut URL clears validation and permits submission', async () => {
  await withPage(async window => {
    await storage.saveShortcuts(items);
    await openShortcutEditor('1');
    const url = document.getElementById('shortcut-editor-url');
    const form = document.getElementById('shortcut-editor-form');
    url.value = 'javascript:alert(1)';
    form.requestSubmit();
    await turn();
    assert.equal(url.validity.customError, true);
    url.value = 'https://correct.example/';
    url.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(url.checkValidity(), true);
    form.requestSubmit();
    await turn();
    assert.equal((await storage.getShortcuts())[1].url, 'https://correct.example/');
    assert.equal(document.getElementById('shortcut-editor-modal').classList.contains('hidden'), true);
  });
});

test('stale editor save and delete preserve other-tab changes and keep the draft open', async () => {
  await withPage(async () => {
    for (const action of ['save', 'delete']) {
      await storage.saveShortcuts(items);
      await openShortcutEditor('1');
      document.getElementById('shortcut-editor-name').value = 'B edited';
      await storage.saveShortcuts(items.slice(1));
      const snapshots = await storage.getShortcutSnapshotCount();
      if (action === 'save') document.getElementById('shortcut-editor-form').requestSubmit();
      else document.getElementById('shortcut-editor-delete').click();
      await turn();
      assert.deepEqual(await storage.getShortcuts(), items.slice(1));
      assert.equal(await storage.getShortcutSnapshotCount(), snapshots);
      assert.equal(document.getElementById('shortcut-editor-modal').classList.contains('hidden'), false);
      assert.equal(document.getElementById('shortcut-editor-name').value, 'B edited');
      document.getElementById('shortcut-editor-cancel').click();
    }
    await openShortcutEditor('0');
    document.getElementById('shortcut-editor-name').value = 'B reopened';
    document.getElementById('shortcut-editor-form').requestSubmit();
    await turn();
    assert.equal((await storage.getShortcuts())[0].name, 'B reopened');
    assert.deepEqual((await storage.getShortcuts())[1], items[2]);
  });
});

test('a stale folder-child editor cannot overwrite a shifted folder child', async () => {
  await withPage(async () => {
    const original = [{ type: 'folder', name: 'Folder', children: items }];
    await storage.saveShortcuts(original);
    await openShortcutEditor('0/1');
    const changed = [{ ...original[0], children: items.slice(1) }];
    await storage.saveShortcuts(changed);
    document.getElementById('shortcut-editor-form').requestSubmit();
    await turn();
    assert.deepEqual(await storage.getShortcuts(), changed);
  });
});

function dragEvent(window, element, type, x = 185) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20 });
  Object.defineProperty(event, 'dataTransfer', { value: { setData() {} } });
  element.dispatchEvent(event);
}
function geometry(element) {
  element.getBoundingClientRect = () => ({ left: 100, right: 186, width: 86 });
  element.querySelector('.shortcut-icon').getBoundingClientRect = () => ({ left: 120, right: 168, top: 0, bottom: 48 });
}

test('drag sorting and grouping preserve all shortcuts; unchanged drops do not create undo entries', async () => {
  await withPage(async window => {
    await storage.saveShortcuts(items);
    await renderShortcuts();
    let nodes = document.querySelectorAll('#shortcuts-grid > .shortcut-item');
    geometry(nodes[2]);
    dragEvent(window, nodes[0], 'dragstart');
    dragEvent(window, nodes[2], 'drop');
    await turn();
    assert.deepEqual((await storage.getShortcuts()).map(x => x.name), ['B', 'C', 'A']);
    nodes = document.querySelectorAll('#shortcuts-grid > .shortcut-item');
    geometry(nodes[1]);
    const before = await storage.getShortcutSnapshotCount();
    dragEvent(window, nodes[0], 'dragstart');
    dragEvent(window, nodes[1], 'drop', 101); // Already before this neighbour.
    await turn();
    assert.equal(await storage.getShortcutSnapshotCount(), before);
    nodes = document.querySelectorAll('#shortcuts-grid > .shortcut-item');
    geometry(nodes[1]);
    dragEvent(window, nodes[0], 'dragstart');
    dragEvent(window, nodes[1], 'drop', 140);
    await turn();
    const list = await storage.getShortcuts();
    assert.deepEqual(list[0].children.map(x => x.name), ['C', 'B']);
    assert.equal(list[1].name, 'A');
  });
});

test('a drag started before a remote deletion cannot move the new occupant of its index', async () => {
  await withPage(async window => {
    await storage.saveShortcuts(items);
    await renderShortcuts();
    const nodes = document.querySelectorAll('#shortcuts-grid > .shortcut-item');
    geometry(nodes[2]);
    dragEvent(window, nodes[1], 'dragstart');
    await storage.saveShortcuts(items.slice(1));
    dragEvent(window, nodes[2], 'drop', 140);
    await turn();
    assert.deepEqual(await storage.getShortcuts(), items.slice(1));
  });
});

test('folder children reorder in place and moving a child out dissolves a two-child folder', async () => {
  await withPage(async window => {
    await storage.saveShortcuts([{ type: 'folder', name: 'F', children: items.slice(0, 2) }, items[2]]);
    await renderShortcuts();
    await openShortcutFolder(0);
    let children = document.querySelectorAll('.folder-child');
    geometry(children[1]);
    dragEvent(window, children[0], 'dragstart');
    dragEvent(window, children[1], 'drop');
    await turn();
    assert.deepEqual((await storage.getShortcuts())[0].children.map(x => x.name), ['B', 'A']);
    assert.equal(document.getElementById('shortcut-folder-modal').classList.contains('hidden'), false);
    children = document.querySelectorAll('.folder-child');
    dragEvent(window, children[0], 'dragstart');
    dragEvent(window, document.getElementById('shortcut-folder-modal'), 'drop');
    await turn();
    assert.deepEqual((await storage.getShortcuts()).map(x => x.name), ['A', 'C', 'B']);
    assert.equal(document.getElementById('shortcut-folder-modal').classList.contains('hidden'), true);
  });
});

test('an open folder follows an unchanged folder after remote reordering and closes when replaced', async () => {
  await withPage(async window => {
    const first = { type: 'folder', name: 'First', children: items.slice(0, 2) };
    const second = { type: 'folder', name: 'Second', children: items.slice(1) };
    await storage.saveShortcuts([items[0], first, second]);
    await renderShortcuts();
    await openShortcutFolder(1);
    await storage.saveShortcuts([first, second]);
    state.notifySettingsChanged();
    await turn(); await turn();
    assert.equal(document.getElementById('shortcut-folder-modal').dataset.index, '0');
    const name = document.getElementById('shortcut-folder-name');
    name.value = 'Renamed';
    name.dispatchEvent(new window.Event('change'));
    await turn();
    assert.deepEqual((await storage.getShortcuts()).map(x => x.name), ['Renamed', 'Second']);
    await storage.saveShortcuts([second]);
    state.notifySettingsChanged();
    await turn(); await turn();
    assert.equal(document.getElementById('shortcut-folder-modal').classList.contains('hidden'), true);
  });
});

test('undo refuses another tab’s snapshot without consuming it or overwriting its data', async () => {
  await withPage(async () => {
    await storage.saveShortcuts(items);
    await openShortcutEditor('0');
    document.getElementById('shortcut-editor-name').value = 'Local edit';
    document.getElementById('shortcut-editor-form').requestSubmit();
    await turn();
    const remote = [...await storage.getShortcuts(), { name: 'Remote', url: 'https://remote.example/' }];
    await storage.saveShortcuts(remote, { owner: 'another-tab' });
    const snapshots = await storage.getShortcutSnapshotCount();
    assert.equal(await undoLastShortcutChange(), false);
    assert.deepEqual(await storage.getShortcuts(), remote);
    assert.equal(await storage.getShortcutSnapshotCount(), snapshots);
  });
});


test('a context-menu snapshot cannot retarget an editor after another tab shifts the list', async () => {
  await withPage(async () => {
    await storage.saveShortcuts(items.slice(1));
    await openShortcutEditor('1', -1, items);
    assert.equal(document.getElementById('shortcut-editor-name').value, 'B');
    document.getElementById('shortcut-editor-form').requestSubmit();
    await turn();
    assert.deepEqual(await storage.getShortcuts(), items.slice(1));
  });
});


test('conflict checks ignore storage object-key order but still detect item reordering', async () => {
  await withPage(async () => {
    const old = [{ name: 'Old', url: 'https://old.example/' }];
    const next = [{ name: 'New', url: 'https://new.example/', icon: null, size: '1x1' }];
    await storage.saveShortcuts(old);
    await storage.saveShortcuts(next, { expected: [{ url: old[0].url, name: old[0].name }], owner: 'tab' });
    const reorderedKeys = [{ icon: null, name: 'New', size: '1x1', url: 'https://new.example/' }];
    assert.deepEqual(await storage.restoreLastShortcutSnapshot({ expected: reorderedKeys, owner: 'tab' }), old);
    assert.equal(storage.sameShortcutTree(items, [...items].reverse()), false);
  });
});

test('backup round-trip preserves imported singleton folders and portable icon identities', async () => {
  const { normalizeShortcutTree, rearrangeShortcutList } = await import('../src/shortcuts.js');
  const syncId = 'cab0f602-daaa-4a84-9dfe-099e19be2222';
  const iconRef = 'b'.repeat(64);
  const folder = { type: 'folder', name: '阅读', preserveGroup: true, syncId, children: [
    { name: '阅读站点', url: 'https://read.test/', syncId, iconRef },
  ] };
  const items = normalizeShortcutTree([folder, { name: 'A', url: 'https://a.test/' }, { name: 'B', url: 'https://b.test/' }]);
  const restored = rearrangeShortcutList(items, '1', '2', 'after')[0];
  assert.equal(restored.name, folder.name);
  assert.equal(restored.preserveGroup, true);
  assert.equal(restored.syncId, syncId);
  assert.equal(restored.children[0].iconRef, iconRef);
  assert.equal(restored.children[0].syncId, syncId);
});
