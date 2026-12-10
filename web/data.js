import { empty, validState, validateBody } from './model.js';
export const STATE_KEY = 'bun-no-shiori.v1';
export const CACHE = 'shiori-works-v1';
export const workURL = id => new URL('./data/works/' + id + '.gz', location.href);
const catalogURL = new URL('./data/catalog.json', location.href);

export function readState() {
  const stored = localStorage.getItem(STATE_KEY);
  if (!stored) return empty();
  const parsed = JSON.parse(stored);
  if (!validState(parsed)) throw Error('保存データを読み取れませんでした。バックアップから復元できます。');
  return parsed;
}
export function writeState(state) {
  localStorage.setItem(STATE_KEY, JSON.stringify(state));
}
async function fetchJSON(url) {
  const signal = AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
  const response = await fetch(url, { cache: 'no-cache', signal });
  if (!response.ok) throw Error('データを取得できませんでした。接続を確認してください。');
  return response;
}
export async function catalog() {
  const cache = await globalThis.caches?.open('shiori-index-v1').catch(() => null);
  let response;
  try { response = await fetchJSON(catalogURL); }
  catch (error) {
    response = await cache?.match(catalogURL);
    if (!response) throw error;
  }
  await cache?.put(catalogURL,response.clone()).catch(() => {});
  const items = await response.json();
  if (!Array.isArray(items) || !items.length || !items.every(m => /^\d+$/.test(m?.id) && typeof m.title === 'string'
    && typeof m.author === 'string' && Number.isInteger(m.count) && m.count > 0 && Array.isArray(m.people))) {
    throw Error('作品一覧を読み取れませんでした。');
  }
  return items;
}
export async function loadBook(meta, warn) {
  const url = workURL(meta.id);
  const cache = await globalThis.caches?.open(CACHE).catch(() => null);
  let response;
  try {
    response = await fetchJSON(url);
  } catch (error) {
    response = await cache?.match(url);
    if (!response) throw Error('本文を取得できませんでした。未取得の作品はオンラインで開いてください。');
  }
  const decoded = response.clone().body.pipeThrough(new DecompressionStream('gzip'));
  const body = await new Response(decoded).json();
  if (!validateBody(body, meta)) throw Error('本文と作品一覧が一致しません。作品一覧を再取得してください。');
  await cache?.put(url, response).catch(() => warn('本文を端末に保存できませんでした。空き容量を確認してください。'));
  return body;
}
export async function downloaded() {
  const cache = await globalThis.caches?.open(CACHE);
  return (await cache?.keys() || []).map(request => request.url.match(/\/(\d+)\.gz$/)?.[1]).filter(Boolean);
}
export async function removeDownload(id) {
  const cache = await globalThis.caches?.open(CACHE);
  await cache?.delete(workURL(id));
}
