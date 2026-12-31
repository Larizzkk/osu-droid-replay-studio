/**
 * Fetches the o!rdr skin catalog at deploy time and writes it into public/,
 * so the static GitHub Pages build can serve the catalog without the API
 * server (the upstream API sends no CORS headers and cannot be called from
 * the browser). Run before `vite build`: bun scripts/snapshot-ordr-catalog.ts
 * or npm run snapshot:catalog.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeOrdrCatalog, type OrdrCatalogSnapshot } from '../shared/ordrCatalog.ts';

const OUT = process.argv[2] ?? 'public/catalog/ordr-skins.json';
const SOURCE = 'https://apis.issou.best/ordr/skins?pageSize=500&page=1';

const res = await fetch(SOURCE);
if (!res.ok) {
  throw new Error(`o!rdr API HTTP ${res.status}`);
}
const items = normalizeOrdrCatalog(await res.json());
if (items.length === 0) {
  throw new Error('o!rdr catalog came back empty');
}

const snapshot: OrdrCatalogSnapshot = {
  generatedAt: new Date().toISOString(),
  items,
};
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(snapshot), 'utf8');
console.log(`wrote ${items.length} skins to ${OUT}`);
