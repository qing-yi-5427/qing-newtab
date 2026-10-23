/** Offline outline picker. Artwork is bundled and saved as transparent PNG. */
import { OUTLINE_ICONS } from './outline-icons.js';
const iconsById = new Map(OUTLINE_ICONS.map(icon => [`lucide:${icon.name}`, icon]));
export function libraryIconUrl(id) {
  const icon = iconsById.get(id);
  if (!icon) throw new Error('不支持的图标');
  return `icons/outline/${icon.name}.svg`;
}
export async function searchLibraryIcons(query, _signal, category = '全部') {
  const text = String(query).trim().toLowerCase();
  return OUTLINE_ICONS.filter(icon => (category === '全部' || icon.category === category)
    && (!text || `${icon.name} ${icon.label} ${icon.category}`.toLowerCase().includes(text)))
    .map(icon => `lucide:${icon.name}`);
}
async function iconPng(id) {
  const image = new Image();
  image.src = libraryIconUrl(id);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  // Leave the canvas clear: only the strokes belong to the saved image.
  context.drawImage(image, 8, 8, 112, 112);
  return canvas.toDataURL('image/png');
}
export function initIconLibrary(onSelect) {
  const panel = document.getElementById('shortcut-icon-library');
  if (!panel) return { reset() {} };
  const query = document.getElementById('shortcut-icon-query');
  const results = document.getElementById('shortcut-icon-results');
  const status = document.getElementById('shortcut-icon-status');
  const categories = document.getElementById('shortcut-icon-categories');
  let category = '全部';
  let version = 0;
  async function search() {
    const current = ++version;
    const ids = await searchLibraryIcons(query.value, undefined, category);
    if (current !== version) return;
    results.replaceChildren();
    results.scrollTop = 0;
    status.textContent = ids.length ? '' : '没有匹配图标';
    for (const id of ids) {
      const icon = iconsById.get(id);
      const button = document.createElement('button');
      button.type = 'button'; button.title = `${icon.label} · ${icon.name}`; button.setAttribute('aria-label', icon.label);
      const image = document.createElement('img');
      image.src = libraryIconUrl(id); image.alt = ''; image.loading = 'lazy';
      const label = document.createElement('span'); label.textContent = icon.label;
      button.append(image, label);
      button.addEventListener('click', async () => {
        const choice = ++version;
        status.textContent = '正在应用图标…';
        try {
          const png = await iconPng(id);
          if (choice !== version) return;
          onSelect(png);
          panel.classList.add('hidden');
        } catch {
          if (choice === version) status.textContent = '加载失败，请重试';
        }
      });
      results.appendChild(button);
    }
  }
  for (const name of ['全部', ...new Set(OUTLINE_ICONS.map(icon => icon.category))]) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = name;
    button.setAttribute('aria-pressed', String(name === category));
    button.addEventListener('click', () => {
      category = name;
      for (const child of categories.children) child.setAttribute('aria-pressed', String(child === button));
      void search();
    });
    categories.appendChild(button);
  }
  document.getElementById('shortcut-icon-browse').addEventListener('click', () => {
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) void search();
    else version++;
  });
  document.getElementById('shortcut-icon-search').addEventListener('click', search);
  query.addEventListener('input', search);
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void search(); }
  });
  return { reset() {
    version++; category = '全部';
    for (const button of categories.children) button.setAttribute('aria-pressed', String(button.textContent === category));
    panel.classList.add('hidden'); query.value = ''; results.replaceChildren(); status.textContent = '';
  } };
}
