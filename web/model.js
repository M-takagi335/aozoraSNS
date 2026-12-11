export const defaults = Object.freeze({ vertical: true, serif: true, size: 24, theme: 'sepia', line: 1.8, spacing: 0, ruby: true, progress: true });
export const empty = () => ({ version: 1, last: null, books: {}, removedFromShelf: [], impressions: {}, readingNotes: {}, quotes: {}, favorites: [], days: {}, settings: { ...defaults } });
export const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, '');
export const percent = book => book?.finished ? 100 : book ? Math.min(99, Math.floor((book.position + 1) / book.total * 100)) : 0;
export const canTurn = (offset, end, direction) => direction > 0 ? end - offset <= .5 : offset <= .5;
export function locate(pages, saved) {
  if (!saved) return 0;
  if (pages[saved.position]?.id === saved.id && pages[saved.position]?.text === saved.text && pages[saved.position]?.offset === saved.offset) return saved.position;
  const matches = pages.flatMap((page, index) => page.text === saved.text ? [index] : []);
  return matches.length === 1 ? matches[0] : -1;
}
export function validState(s) {
  const map = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const int = value => Number.isSafeInteger(value) && value >= 0;
  const text = value => typeof value === 'string';
  const id = value => text(value) && /^\d+$/.test(value);
  const pageId = value => text(value) && /^[a-f\d]{24}-[1-9]\d*$/.test(value);
  const stamp = value => int(value) && value <= 8.64e15;
  const anchor = value => map(value) && pageId(value.id) && int(value.position) && int(value.offset) && text(value.text);
  const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  if (!map(s) || s.version !== 1 || !(s.last === null || id(s.last)) || ![s.books,s.quotes,s.days,s.settings].every(map)
      || !Array.isArray(s.favorites) || !s.favorites.every(id)) return false;
  for (const notes of [s.impressions,s.readingNotes]) {
    if (notes !== undefined && (!map(notes)
        || !Object.entries(notes).every(([key, value]) => id(key) && text(value)))) return false;
  }
  if (s.removedFromShelf !== undefined && (!Array.isArray(s.removedFromShelf)
      || !s.removedFromShelf.every(id))) return false;
  const settings = s.settings;
  return ['vertical','serif','ruby','progress'].every(k => typeof settings[k] === 'boolean')
    && ['white','sepia','dark'].includes(settings.theme) && number(settings.size,16,36) && number(settings.line,1.2,3) && number(settings.spacing,0,.3)
    && Object.entries(s.books).every(([k,b]) => id(k) && anchor(b) && int(b.total) && b.total > b.position
      && typeof b.finished === 'boolean' && int(b.scroll) && stamp(b.updated) && int(b.seconds)
      && int(b.views) && Array.isArray(b.seen) && b.seen.every(pageId))
    && Object.entries(s.quotes).every(([k,q]) => anchor(q) && id(q.work) && k === q.work + ':' + q.id
      && text(q.title) && text(q.author) && stamp(q.saved))
    && Object.entries(s.days).every(([k,v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && int(v));
}
export function validateBody(body, meta) {
  return body?.id === meta.id && Array.isArray(body.pages) && body.pages.length === meta.count
    && body.pages.length > 0 && body.pages.every(p => typeof p?.id === 'string' && Number.isSafeInteger(p.offset)
      && typeof p.text === 'string' && Array.isArray(p.parts) && p.parts.every(t => typeof t?.text === 'string'
      && (t.ruby === undefined || typeof t.ruby === 'string')) && p.parts.map(t => t.text).join('') === p.text);
}
export function dateKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth()+1, date.getDate()].map(n => String(n).padStart(2,'0')).join('-');
}
