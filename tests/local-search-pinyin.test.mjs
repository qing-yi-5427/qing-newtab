import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinyinKeys } from '../src/search-pinyin.js';
import { rankLocalItems, searchLocalItems, invalidateLocalSearch } from '../src/local-search.js';

test('full and initial pinyin retain mixed Latin titles and common polyphonic words', () => {
  assert.deepEqual(pinyinKeys('重庆银行'), { full: 'chongqingyinhang', initials: 'cqyh' });
  assert.deepEqual(pinyinKeys('QQ音乐'), { full: 'qqyinyue', initials: 'qqyy' });
  assert.equal(pinyinKeys('English'), null);
});

test('the bounded ranking retains exact matches from the end and eight distinct destinations', () => {
  const same = { label: '文档 abc', url: 'https://example.com/ONE' };
  const other = Array.from({ length: 10 }, (_, index) => ({ label: '文档 ' + index, url: 'https://example.com/' + index }));
  const exact = { label: '文档', url: same.url };
  const result = rankLocalItems([same, ...other, ...Array(20).fill(same), exact], '文档');
  assert.deepEqual(result, [exact, ...other.slice(0, 7)]);
});

test('pinyin searches shortcut and bookmark names/folders offline and keeps history queries scoped', async () => {
  const before = globalThis.chrome;
  const calls = [];
  globalThis.chrome = {
    bookmarks: { async getTree() { return [{ children: [{ title: '阅读', children: [
      { title: '项目文档', url: 'https://first.test/' },
      { title: 'xmwd', url: 'https://literal.test/' },
    ] }] }]; } },
    history: { async search(query) { calls.push(query.text); return []; } },
  };
  invalidateLocalSearch();
  try {
    const matches = await searchLocalItems('xmwd');
    assert.equal(matches[0].label, 'xmwd');
    assert.equal(matches[1].label, '项目文档');
    assert.equal((await searchLocalItems('xiangmuwendang'))[0].label, '项目文档');
    assert.ok((await searchLocalItems('yd')).some(row => row.label === '项目文档'));
    assert.equal((await searchLocalItems('blbl'))[0].label, '哔哩哔哩');
    assert.deepEqual(calls, ['xmwd', 'xiangmuwendang', 'yd', 'blbl']);
  } finally {
    invalidateLocalSearch();
    if (before) globalThis.chrome = before;
    else delete globalThis.chrome;
  }
});
