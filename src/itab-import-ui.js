import { getShortcuts, saveShortcuts } from './storage.js';
import { notifySettingsChanged } from './state.js';
import { getLocalBookmarkUrls, importLocalBookmarks, isLocalNetworkUrl, planITabImport } from './itab-import.js';

function notifyTree(eventName) {
  document.dispatchEvent(new document.defaultView.Event(eventName));
  notifySettingsChanged();
}

/** The native modal keeps focus above settings. Reading the preview never writes to either store. */
export async function runITabImport(groups) {
  const dialog = document.getElementById('itab-preview');
  let current = await getShortcuts();
  if (dialog.open) throw new Error('请先关闭已打开的导入预览。');
  const fieldset = dialog.querySelector('fieldset');
  const local = dialog.querySelector('#itab-local');
  const cancel = dialog.querySelector('#itab-cancel');
  const confirm = dialog.querySelector('#itab-confirm');
  const summary = dialog.querySelector('#itab-counts');
  const status = dialog.querySelector('#itab-status');
  const selected = new Set();
  const rows = [];
  let localUrls = new Set();
  let busy = false;
  let readingBookmarks = false;
  let readVersion = 0;
  let partialWrite = false;
  let addedShortcuts = 0;
  let addedBookmarks = 0;
  let result = null;

  fieldset.querySelectorAll('label').forEach(label => label.remove());
  fieldset.disabled = false;
  local.checked = false;
  local.disabled = false;
  cancel.disabled = false;
  cancel.textContent = '取消';
  status.textContent = '';
  dialog.querySelector('#itab-local-option').hidden = !globalThis.chrome?.bookmarks
    || !groups.some(group => group.links.some(link => isLocalNetworkUrl(link.url)));

  const controller = new document.defaultView.AbortController();
  const on = { signal: controller.signal };
  function render() {
    const plan = planITabImport(groups, selected, current, local.checked, localUrls);
    let duplicates = 0;
    let skipped = 0;
    plan.counts.forEach((count, index) => {
      const group = groups[index];
      if (selected.has(index)) {
        rows[index].textContent = `新增 ${count.added} · 书签 ${count.bookmarks} · 重复 ${count.duplicates} · 不支持 ${count.skipped}`;
        duplicates += count.duplicates;
        skipped += count.skipped;
      } else {
        rows[index].textContent = `${group.links.length} 个网址 · 不支持 ${group.skipped}`;
      }
    });
    summary.textContent = groups.length
      ? `已选 ${selected.size} 组，新增快捷方式 ${plan.added} 个，内网书签 ${plan.localBookmarks.length} 个，重复 ${duplicates} 个，不支持 ${skipped} 个。`
      : '备份中没有分组。';
    confirm.disabled = busy || readingBookmarks || !selected.size;
    confirm.textContent = partialWrite ? '继续导入' : '合并所选分组';
  }

  groups.forEach((group, index) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.disabled = !group.links.length;
    input.checked = !input.disabled;
    if (input.checked) selected.add(index);
    input.addEventListener('change', () => {
      if (input.checked) selected.add(index);
      else selected.delete(index);
      render();
    }, on);
    const title = document.createElement('span');
    title.textContent = group.name;
    const count = document.createElement('small');
    rows.push(count);
    label.append(input, title, count);
    fieldset.append(label);
  });
  local.addEventListener('change', async () => {
    const version = ++readVersion;
    readingBookmarks = local.checked;
    status.textContent = readingBookmarks ? '正在核对已有书签…' : '';
    render();
    if (!readingBookmarks) return;
    try {
      const urls = await getLocalBookmarkUrls();
      if (readVersion !== version) return;
      localUrls = urls;
      status.textContent = '';
    } catch {
      if (readVersion !== version) return;
      local.checked = false;
      status.textContent = '读取浏览器书签失败。可重新勾选以重试。';
    } finally {
      if (readVersion === version) {
        readingBookmarks = false;
        render();
      }
    }
  }, on);

  async function commit() {
    // Rebuild from the latest snapshot so unrelated edits made during preview survive.
    current = await getShortcuts();
    if (local.checked) localUrls = await getLocalBookmarkUrls();
    const plan = planITabImport(groups, selected, current, local.checked, localUrls);
    if (plan.added) {
      await saveShortcuts(plan.shortcuts, { expected: current, reason: 'itab-import' });
      current = plan.shortcuts;
      addedShortcuts += plan.added;
      partialWrite = true;
      notifyTree('shortcut-tree-changed');
    }
    if (plan.localBookmarks.length) {
      const report = await importLocalBookmarks(plan.localBookmarks);
      addedBookmarks += report.created;
      notifyTree('bookmark-tree-changed');
    }
  }

  confirm.addEventListener('click', async () => {
    if (busy || readingBookmarks || !selected.size) return;
    busy = true;
    cancel.disabled = fieldset.disabled = local.disabled = true;
    status.textContent = '正在合并…';
    render();
    try {
      // Cooperating tabs share this lock when creating the browser's local folder.
      if (globalThis.navigator?.locks && local.checked) {
        await navigator.locks.request('nt-itab-bookmark-import', commit);
      } else await commit();
      result = { message: `导入完成，新增 ${addedShortcuts} 个快捷方式、${addedBookmarks} 个内网书签。` };
      dialog.close();
    } catch (error) {
      if (error.created || error.createdFolder) {
        addedBookmarks += error.created || 0;
        partialWrite = true;
        notifyTree('bookmark-tree-changed');
      }
      if (local.checked && partialWrite) {
        try { localUrls = await getLocalBookmarkUrls(); } catch { /* Retry reads the destination again. */ }
      }
      status.textContent = partialWrite
        ? `已写入的条目已保留，继续导入会跳过重复项。${error.message}`
        : `导入失败，可重试。${error.message}`;
      cancel.textContent = partialWrite ? '关闭' : '取消';
    } finally {
      busy = false;
      cancel.disabled = false;
      fieldset.disabled = local.disabled = partialWrite;
      render();
    }
  }, on);

  cancel.addEventListener('click', () => dialog.close(), on);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); }, on);
  render();
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      readVersion++;
      controller.abort();
      resolve(result);
    }, { once: true });
  });
}
