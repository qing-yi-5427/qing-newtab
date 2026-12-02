export function normalizeShortcutUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const withScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function folderLaunchUrls(children) {
  return [...new Set(children.map(item => normalizeShortcutUrl(item?.url)).filter(Boolean))];
}

/** Open in stored order. A failure for one URL should not hide or skip the rest. */
export async function openFolderUrls(urls) {
  let opened = 0;
  for (const url of urls) {
    try {
      if (globalThis.chrome?.tabs?.create) {
        await chrome.tabs.create({ url, active: false });
      } else {
        const tab = window.open('about:blank', '_blank');
        if (!tab) continue;
        tab.opener = null;
        tab.location.replace(url);
      }
      opened++;
    } catch {
      // The browser may reject individual tabs or restrict popups in preview.
    }
  }
  return { opened, failed: urls.length - opened };
}
