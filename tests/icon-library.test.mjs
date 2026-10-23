import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { libraryIconUrl, searchLibraryIcons } from '../src/icon-library.js';
import { letterAvatarSVG, renderWebsiteIcon } from '../src/favicon.js';
import { normalizeShortcutTree } from '../src/shortcuts.js';

test('120 bundled outlines support offline categories and Chinese/English filtering', async () => {
  const all = await searchLibraryIcons('');
  assert.equal(all.length, 120);
  assert.equal(new Set(all).size, 120);
  assert.deepEqual(await searchLibraryIcons('音乐'), ['lucide:music']);
  assert.deepEqual(await searchLibraryIcons('code'), ['lucide:code']);
  assert.equal((await searchLibraryIcons('', undefined, '影音')).length, 12);
  assert.deepEqual(await searchLibraryIcons('no-such-icon'), []);
  assert.throws(() => libraryIconUrl('simple-icons:github'));
  assert.throws(() => libraryIconUrl('lucide:../bad'));
  const { readFile } = await import('node:fs/promises');
  for (const id of all) {
    const url = libraryIconUrl(id);
    assert.match(url, /^icons\/outline\/[a-z0-9-]+\.svg$/);
    const svg = await readFile(new URL('../' + url, import.meta.url), 'utf8');
    assert.match(svg, /stroke=/);
    assert.doesNotMatch(svg, /<script|href=|<image/);
  }
});

test('generated letters have no background while automatic fallback avatars retain their existing style', () => {
  const transparent = letterAvatarSVG('学习', 40, { transparent: true });
  assert.doesNotMatch(transparent, /<rect/);
  assert.match(transparent, />学<\/text>/);
  assert.match(letterAvatarSVG('学习'), /<rect/);
});

test('late website-icon errors cannot replace a newer generated or selected icon', () => {
  const dom = new JSDOM('<div id="icon"></div>');
  const old = globalThis.document; globalThis.document = dom.window.document;
  try {
    const create = document.createElement.bind(document);
    const images = [];
    document.createElement = (...args) => { const el = create(...args); if (args[0] === 'img') images.push(el); return el; };
    const container = document.getElementById('icon');
    renderWebsiteIcon(container, { url: 'https://example.com', label: 'Old', cachedUrl: 'https://example.com/old.png' });
    renderWebsiteIcon(container, { label: 'New', iconMode: 'letter' });
    const expected = container.innerHTML;
    images[0].onerror();
    assert.equal(container.innerHTML, expected);
  } finally { globalThis.document = old; dom.window.close(); }
});

test('generated icon choice survives backup normalization', () => {
  const list = normalizeShortcutTree([{ name: '工作', url: 'https://example.com', iconKind: 'generated' }]);
  assert.equal(list[0].iconKind, 'generated');
  assert.equal(normalizeShortcutTree([{ name: 'Music', url: 'https://example.com', iconKind: 'outline', icon: 'data:image/png;base64,AA==' }])[0].iconKind, 'outline');
});
