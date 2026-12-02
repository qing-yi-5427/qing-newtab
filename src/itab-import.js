/** Helpers for importing an iTab backup without carrying over iTab widgets. */

function webUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168);
}

/** Return true for destinations intended for the user's private network. */
export function isLocalNetworkUrl(value) {
  const url = webUrl(value);
  if (!url) return false;
  const hostname = new URL(url).hostname.toLowerCase();
  if (hostname.startsWith('[')) {
    return hostname === '[::1]' || /^\[(?:f[cd]|fe[89ab])/i.test(hostname);
  }
  return !hostname.includes('.') || /\.(?:local|lan|internal|home|localhost|home\.arpa)$/.test(hostname)
    || isPrivateIpv4(hostname);
}

function linkFromItem(item) {
  const url = webUrl(item?.url);
  if (!url) return null;
  let name = String(item?.name || item?.title || '').trim();
  if (!name) name = new URL(url).hostname;
  let icon = null;
  try {
    const parsedIcon = new URL(String(item?.src || '').trim());
    if (parsedIcon.protocol === 'https:') icon = parsedIcon.href;
  } catch {
    // iTab widgets and invalid icon values are intentionally ignored.
  }
  return { name, url, icon };
}

/** Convert iTab's first two pages into this extension's data model. */
export function parseITabBackup(value) {
  if (!value || !Array.isArray(value.navConfig)) return null;
  const firstPage = value.navConfig[0]?.children;
  const secondPage = value.navConfig[1]?.children;
  if (!Array.isArray(firstPage) || !Array.isArray(secondPage)) return null;

  const shortcuts = firstPage
    .map(linkFromItem)
    .filter(Boolean)
    .map((item) => ({ ...item, size: '1x1' }));
  const localBookmarks = secondPage
    .map(linkFromItem)
    .filter((item) => item && isLocalNetworkUrl(item.url))
    .map(({ name, url }) => ({ name, url }));

  return { shortcuts, localBookmarks };
}

/** Represent nested iTab folders as selectable breadcrumb-named, single-level folders. */
export function readITabGroups(backup) {
  if (!Array.isArray(backup?.navConfig)) return null;
  const groups = [];
  const pending = backup.navConfig.map((page, index) => ({
    node: page, name: String(page?.name || page?.title || `分组 ${index + 1}`),
  })).reverse();
  while (pending.length) {
    const { node, name } = pending.pop();
    const group = { name, links: [], skipped: 0 };
    const folders = [];
    if (!Array.isArray(node?.children)) group.skipped++;
    for (const child of Array.isArray(node?.children) ? node.children : []) {
      if (Array.isArray(child?.children) && child.children.length) {
        const title = child.name || child.title || `文件夹 ${folders.length + 1}`;
        folders.push({ node: child, name: `${name} / ${title}` });
      } else {
        const link = linkFromItem(child);
        if (link) group.links.push(link);
        else group.skipped++;
      }
    }
    if (group.links.length || group.skipped || !folders.length) groups.push(group);
    for (let i = folders.length - 1; i >= 0; i--) pending.push(folders[i]);
  }
  return groups;
}

/** Merge into existing folders and keep the original shortcut tree immutable. */
export function planITabImport(groups, selected, current, routeLocal = false, existingLocal = []) {
  const shortcuts = [...current];
  const folders = new Map();
  const knownUrls = new Set();
  for (const [index, item] of current.entries()) {
    if (item?.type === 'folder' && Array.isArray(item.children)) {
      if (!folders.has(item.name)) folders.set(item.name, index);
      for (const link of item.children) knownUrls.add(webUrl(link?.url));
    } else knownUrls.add(webUrl(item?.url));
  }
  const localUrls = new Set(existingLocal);
  const localBookmarks = [];
  const copiedFolders = new Set();
  let added = 0;
  const counts = groups.map((group, index) => {
    const count = { added: 0, bookmarks: 0, duplicates: 0, skipped: group.skipped };
    if (!selected.has(index)) return count;
    for (const link of group.links) {
      const local = routeLocal && isLocalNetworkUrl(link.url);
      const seen = local ? localUrls : knownUrls;
      if (seen.has(link.url)) { count.duplicates++; continue; }
      seen.add(link.url);
      if (local) {
        count.bookmarks++;
        localBookmarks.push(link);
        continue;
      }
      let folderIndex = folders.get(group.name);
      if (folderIndex === undefined) {
        folderIndex = shortcuts.length;
        folders.set(group.name, folderIndex);
        shortcuts.push({ name: group.name, type: 'folder', preserveGroup: true, children: [] });
        copiedFolders.add(folderIndex);
      } else if (!copiedFolders.has(folderIndex)) {
        const folder = shortcuts[folderIndex];
        shortcuts[folderIndex] = { ...folder, preserveGroup: true, children: [...folder.children] };
        copiedFolders.add(folderIndex);
      }
      shortcuts[folderIndex].children.push({ ...link, size: '1x1' });
      count.added++;
      added++;
    }
    return count;
  });
  return { shortcuts, counts, added, localBookmarks };
}

async function localBookmarkDestination(api) {
  const roots = await api.getChildren('0');
  let bar = roots.find((node) => node.folderType === 'bookmarks-bar') || roots.find(node => !node.url);
  if (!bar) {
    const [root] = await api.getTree();
    bar = root?.children?.find(node => !node.url) || root;
  }
  if (!bar?.id) throw new Error('找不到收藏夹栏');
  const children = bar.children || await api.getChildren(bar.id);
  const folder = children.find((node) => !node.url && String(node.title || '').toLowerCase() === 'local');
  const links = folder ? await api.getChildren(folder.id) : [];
  return { bar, folder, urls: new Set(links.filter(node => node.url).map(node => webUrl(node.url))) };
}

export async function getLocalBookmarkUrls(api = globalThis.chrome?.bookmarks) {
  if (!api) throw new Error('浏览器书签不可用');
  return (await localBookmarkDestination(api)).urls;
}

/** Create or reuse 收藏夹栏/local and add missing iTab intranet links. */
export async function importLocalBookmarks(items, bookmarksApi = globalThis.chrome?.bookmarks) {
  if (!Array.isArray(items) || !items.length) {
    return { created: 0, skipped: 0, total: 0 };
  }

  if (!bookmarksApi) throw new Error('浏览器书签不可用');
  const destination = await localBookmarkDestination(bookmarksApi);
  const folder = destination.folder || await bookmarksApi.create({ parentId: destination.bar.id, title: 'local' });
  let created = 0;
  let skipped = 0;
  try {
    const existingUrls = destination.folder ? destination.urls
      : new Set((await bookmarksApi.getChildren(folder.id)).filter(node => node.url).map(node => webUrl(node.url)));
    for (const item of items) {
      const url = webUrl(item.url);
      if (existingUrls.has(url)) {
        skipped += 1;
        continue;
      }
      await bookmarksApi.create({ parentId: folder.id, title: item.name, url: item.url });
      existingUrls.add(url);
      created += 1;
    }
  } catch (cause) {
    const error = new Error(cause?.message || '写入浏览器书签失败');
    error.created = created;
    error.createdFolder = !destination.folder;
    throw error;
  }
  return { created, skipped, total: items.length };
}
