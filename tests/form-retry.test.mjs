import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

test('bookmark validation recovers and a quick chat pending storage cannot be double-submitted', async () => {
  const dom = new JSDOM(await readFile(new URL('../newtab.html', import.meta.url), 'utf8'), { url: 'https://example.test/' });
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  const updates = [], opens = [];
  let releaseRead;
  const pending = new Promise(resolve => { releaseRead = resolve; });
  globalThis.chrome = {
    bookmarks: { async update(id, changes) { updates.push({ id, ...changes }); } },
    storage: { local: { async get() { await pending; return { nt_settings: { llmProvider: 'deepseek' } }; } } },
    runtime: { async sendMessage(message) { opens.push(message); return { ok: true }; } },
  };
  const { initBookmarkEditor, openBookmarkEditor } = await import('../src/bookmark-editor.js');
  const { initAssistant } = await import('../src/assistant.js');
  const el = id => document.getElementById(id);
  const edit = (id, value) => { el(id).value = value; el(id).dispatchEvent(new window.Event('input', { bubbles: true })); };
  try {
    initBookmarkEditor();
    openBookmarkEditor({ type: 'bookmark', id: 'example', title: 'Example', url: 'https://example.test/' });
    edit('bookmark-editor-url', 'bad format'); el('bookmark-editor-save').click();
    assert.equal(updates.length, 0);
    edit('bookmark-editor-url', 'https://example.test/fixed'); el('bookmark-editor-save').click();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(updates.length, 1);
    openBookmarkEditor({ type: 'folder', id: 'folder', title: 'Old' });
    edit('bookmark-editor-name', '   '); el('bookmark-editor-save').click(); el('bookmark-editor-cancel').click();
    openBookmarkEditor({ type: 'folder', id: 'other', title: 'Other' });
    el('bookmark-editor-save').click(); assert.equal(updates[1].id, 'other');

    initAssistant({ llmProvider: 'deepseek' });
    el('assistant-input').value = 'sample';
    for (let i = 0; i < 2; i++) el('assistant-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    releaseRead();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(opens.length, 1);
    assert.equal(el('assistant-send').disabled, false);
  } finally {
    dom.window.close();
    delete globalThis.chrome; delete globalThis.window; delete globalThis.document;
  }
});
