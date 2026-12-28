/** Real Edge bookmarks on loopback servers, including an icon learned by Edge itself. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const profile = await mkdtemp(path.join(tmpdir(), 'qing-bookmark-icons-'));
const png = await readFile(path.join(root, 'icons/icon128-small.png'));
const host = '127.0.0.1';
const servers = [];
let context;

async function serve(icons) {
  const server = createServer((request, response) => {
    const size = icons[request.url];
    if (size) {
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="8" cy="8" r="8"/></svg>`);
    } else if (request.url === '/apps/native/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<title>Native</title><link rel="icon" sizes="128x128" href="/brand.png">');
    } else if (request.url === '/brand.png') {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end(png);
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, host, resolve));
  servers.push(server);
  return 'http://' + host + ':' + server.address().port;
}

try {
  const nas = await serve({ '/favicon.svg': 48, '/apps/docker/favicon.svg': 23, '/apps/movies/favicon.svg': 36 });
  const torrent = await serve({ '/favicon.svg': 16 });
  const visited = nas + '/apps/native/';
  const sites = [
    { title: 'NAS', url: nas + '/', icon: nas + '/favicon.svg', size: 48 },
    { title: 'Torrent', url: torrent + '/', icon: torrent + '/favicon.svg', size: 16 },
    { title: 'Docker', url: nas + '/apps/docker/', icon: nas + '/apps/docker/favicon.svg', size: 23 },
    { title: 'Movies', url: nas + '/apps/movies/index.html', icon: nas + '/apps/movies/favicon.svg', size: 36 },
    { title: 'Absent', url: nas + '/apps/absent/', icon: null },
    { title: 'Native', url: visited, native: true },
  ];
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: 'msedge' }),
    headless: true, args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  context.setDefaultTimeout(10000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  for (const page of context.pages()) await page.goto('about:blank');
  const external = new Set();
  await context.route(/^https?:/, route => {
    const url = new URL(route.request().url());
    if (url.origin === nas || url.origin === torrent) return route.continue();
    external.add(url.href);
    return route.abort();
  });
  const visit = await context.newPage();
  await visit.goto(visited);
  await worker.evaluate(async ({ sites, host }) => {
    const root = (await chrome.bookmarks.getTree())[0].children[0];
    const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'local' });
    for (const { url, title } of sites) await chrome.bookmarks.create({ parentId: folder.id, url, title });
    await chrome.storage.local.set({
      nt_schema_version: 5, nt_shortcuts: [], nt_settings: { iconMode: 'favicon', wallpaperSource: 'gradient' },
      ['nt_favicon_' + host]: { version: 4, url: sites[0].icon, cachedAt: Date.now() },
      // Even a current-format hint must not override the current service's candidates.
      ['nt_favicon_' + sites[1].url]: { version: 5, url: sites[0].icon, cachedAt: Date.now() },
    });
  }, { sites, host });
  const page = await context.newPage();
  await page.goto('edge://newtab/');
  for (let load = 0; load < 2; load++) {
    if (load) await page.reload();
    await page.waitForFunction(sites => sites.every(site => {
      const row = [...document.querySelectorAll('.bm-link')].find(a => a.href === site.url);
      const image = row?.querySelector('img');
      if (site.native) {
        return image?.currentSrc && image.naturalWidth && !image.style.opacity
          && new URL(image.currentSrc).searchParams.get('pageUrl') === site.url;
      }
      if (site.icon) return image?.currentSrc === site.icon && image.naturalWidth === site.size;
      return row?.querySelector('.bm-link-icon svg text')?.textContent === 'A' && !image;
    }), sites, { timeout: 10000 });
    await page.waitForFunction(async sites => {
      const saved = await chrome.storage.local.get(sites.map(site => 'nt_favicon_' + site.url));
      return sites.every(site => saved['nt_favicon_' + site.url]?.url === site.icon);
    }, sites.filter(site => site.icon));
  }
  assert.deepEqual([...external].filter(u => decodeURIComponent(u).includes(host) || u.includes('favicon.im')), []);
  console.log('PASS: old and invalid hints, distinct ports and app paths, 16px image, exact native icon, missing icon and warm reload.');
} finally {
  await context?.close();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await rm(profile, { recursive: true, force: true });
}
