import {defaults, empty, normalize, percent, locate, validState, dateKey} from './model.js';
import {readState, writeState, catalog, loadBook, downloaded, removeDownload} from './data.js';
import {installReader} from './reader.js';

const $ = id => document.getElementById(id);
const main = $('main');
const dialog = $('dialog');
const H = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (label, action, cls) => {
  const node = H('button',label,cls);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
};
const link = (text, url) => {
  const a = H('a',text);
  a.href = url;
  return a;
};
const select = (label, options, value, change) => {
  const input = H('select');
  input.setAttribute('aria-label',label);
  for (const [key,text] of options) {
    const option = H('option',text);
    option.value = key;
    input.append(option);
  }
  input.value = value;
  input.addEventListener('change',() => change(input.value));
  return input;
};
let state = empty();
let catalogItems = [];
let byId = new Map();
let searchIndex = [];
let featured = [];
let current;
let menu = false;
let timer;
let scrollSave;
let requestId = 0;
let lastActivity = 0;
let lastTick = Date.now();
let bootError = '';
let recovered = false;
let storageWarning = false;
const query = { term:'', filter:'all', sort:'kana', limit:24 };
const shelfLabels = [['reading','読書中'],['favorite','お気に入り作品'],['finished','読了作品']];
let shelfTab = 'reading';
let quoteSort = 'date';

function notice(text) {
  $('notice').textContent = text;
  clearTimeout(timer);
  timer = setTimeout(() => { $('notice').textContent = ''; }, 6000);
}
function save() {
  try {
    writeState(state);
    storageWarning = false;
  } catch {
    if (!storageWarning) notice('保存できませんでした。設定からバックアップを出力できます。');
    storageWarning = true;
  }
}
function cover(meta) {
  const node = H('span',undefined,'cover');
  const colors = ['#244d3f','#4b3949','#43536a','#704b35','#3a5d57','#515a3e'];
  node.style.setProperty('--cover',colors[Number(meta.id)%colors.length]);
  node.append(H('span',meta.title),H('small',meta.author));
  return node;
}
function card(meta, fromShelf = false) {
  const item = button('',() => details(meta,fromShelf),'card');
  item.append(cover(meta));
  if (meta.subtitle) item.append(H('span',meta.subtitle,'muted'));
  item.append(H('span',[meta.orthography,'約' + meta.minutes + '分'].filter(Boolean).join(' · '),'muted'));
  if (state.books[meta.id]) {
    const value = percent(state.books[meta.id]);
    const progress = H('progress');
    progress.max = 100;
    progress.value = value;
    progress.setAttribute('aria-label',meta.title + 'の進捗');
    item.append(progress,H('span',value + '%','muted'));
  }
  return item;
}
function grid(items) {
  const node = H('div',undefined,'grid');
  node.append(...items.map(meta => card(meta)));
  return node;
}
function clear(title) {
  main.replaceChildren(H('h1',title));
}
function navigate(route) {
  if (location.hash === '#' + route) render();
  else location.hash = route;
}
function field(label, node) {
  const container = H('label',undefined,'field');
  container.append(H('span',label),node);
  return container;
}
function showDialog(title, content) {
  const heading = H('h2',title);
  heading.id = 'dialog-title';
  dialog.setAttribute('aria-labelledby',heading.id);
  dialog.replaceChildren(heading,content,button('閉じる',() => dialog.close()));
  if (!dialog.open) dialog.showModal();
}
function safeSource(value) {
  try {
    const url = new URL(value);
    if (['http:','https:'].includes(url.protocol) && url.hostname === 'www.aozora.gr.jp') {
      url.protocol = 'https:';
      return url.href;
    }
  } catch {}
  return null;
}
function removeFromShelf(meta, status) {
  if (!confirm(`「${meta.title}」を本棚から削除しますか？
読書記録と感想は残ります。作品を読み直すと本棚に戻ります。`)) return;
  const updated = {...state, removedFromShelf:[...(state.removedFromShelf ?? []),meta.id],
    last:state.last === meta.id ? null : state.last};
  try {
    writeState(updated);
  } catch {
    status.textContent = '本棚から削除できませんでした。端末の空き容量を確認してください。';
    return;
  }
  state = updated;
  dialog.close();
  shelf();
  main.querySelector('[aria-pressed="true"]')?.focus();
  notice('本棚から削除しました。');
}
function details(meta, fromShelf = false) {
  const panel = H('div');
  const controls = H('p',undefined,'actions');
  const saved = state.books[meta.id];
  controls.append(button(saved ? '続きから読む' : '読み始める',() => openWork(meta), 'primary'));
  if (saved) controls.append(button('最初から読む',() => openWork(meta,{restart:true})));
  const favorite = button('',() => {
    state.favorites = state.favorites.includes(meta.id) ? state.favorites.filter(id => id !== meta.id) : [...state.favorites,meta.id];
    if (state.favorites.includes(meta.id) && state.removedFromShelf?.includes(meta.id)) {
      state.removedFromShelf = state.removedFromShelf.filter(id => id !== meta.id);
    }
    save();
    refreshFavorite();
  });
  function refreshFavorite() {
    const active = state.favorites.includes(meta.id);
    favorite.textContent = active ? 'お気に入りを解除' : '作品をお気に入りに登録';
    favorite.setAttribute('aria-pressed', String(active));
  }
  refreshFavorite();
  controls.append(favorite);
  const bibli = H('dl');
  function row(label, value) {
    if (value) bibli.append(H('dt',label),H('dd',value));
  }
  row('副題',meta.subtitle);
  row('著者',meta.author);
  row('文字遣い',meta.orthography);
  row('関係者',meta.people.filter(p => p.role !== '著者').map(p => p.name + '（' + p.role + '）').join('、'));
  row('作品情報',`約${meta.minutes}分 · ${meta.chars.toLocaleString()}文字 · ${meta.count.toLocaleString()}文 · 進捗${percent(saved)}%`);
  row('公開日',meta.published);
  row('更新日',meta.updated);
  row('分類番号',meta.classification);
  row('出典','青空文庫');
  const url = safeSource(meta.url);
  panel.append(cover(meta),controls,bibli);
  if (fromShelf) {
    const status = H('div');
    status.setAttribute('role','alert');
    panel.append(button('本棚から削除',() => removeFromShelf(meta,status)),status);
  }
  if (url) panel.append(link('青空文庫の原文を開く',url));
  const cardURL = safeSource(meta.card);
  if (cardURL) panel.append(' · ',link('図書カード',cardURL));
  const message = H('p','底本情報を読み込み中…','muted');
  panel.append(message);
  const enrich = async () => {
    message.replaceChildren('底本情報を読み込み中…');
    try {
      const body = current?.meta.id === meta.id ? current.body : await loadBook(meta,notice);
      message.remove();
      row('底本',body.base);
      row('入力',body.input);
      row('校正',body.proof);
      row('青空文庫の書誌情報',body.bibliography);
    } catch {
      message.replaceChildren('底本情報を取得できませんでした。 ',button('再試行',enrich));
    }
  };
  showDialog(meta.title,panel);
  enrich();
}

function cut(meta, filter) {
  if (filter === 'all') return true;
  if (filter === 'unread') return !state.books[meta.id];
  if (filter === 'short') return meta.chars < 20000;
  if (filter === 'long') return meta.chars >= 20000;
  if (filter.startsWith('time')) return meta.minutes <= Number(filter.slice(4));
  if (filter === 'other') return Boolean(meta.classification) && !/91[34]|909/.test(meta.classification);
  return new RegExp(filter).test(meta.classification || '');
}
function discovery() {
  clear('作品を探す');
  const hero = H('div',undefined,'hero');
  hero.append(H('p','青空文庫の文学を、一文ずつ。'));
  const tools = H('div',undefined,'searchbar');
  const input = H('input');
  input.type = 'search';
  input.placeholder = '作品名・著者名で検索';
  input.setAttribute('aria-label','作品名・著者名で検索');
  input.value = query.term;
  const filter = select('絞り込み', [['all','すべて'],['short','短編'],['long','長編'],['913','小説（NDC 913）'],['909','童話・児童文学（NDC 909）'],['914','随筆（NDC 914）'],['other','その他の分類'],['unread','未読'],['time5','5分以内'],['time15','15分以内'],['time30','30分以内']],query.filter,value => { query.filter=value; query.limit=24; results(); });
  const sort = select('並び替え',[['kana','五十音順'],['new','新着順'],['short','文字数が少ない順'],['long','文字数が多い順']],query.sort,value => { query.sort=value; query.limit=24; results(); });
  tools.append(input,filter,sort);
  hero.append(tools);
  main.append(hero);
  const picks = H('section');
  if (featured.length) picks.append(H('h2','おすすめ'),grid(featured));
  const output = H('section');
  main.append(picks,output);
  function results() {
    const term = normalize(query.term);
    picks.hidden = Boolean(term) || query.filter !== 'all';
    const matches = searchIndex.filter(({meta,key}) => key.includes(term) && cut(meta,query.filter)).map(entry => entry.meta);
    const compare = {
      kana:(a,b) => (a.reading || a.title).localeCompare(b.reading || b.title,'ja'),
      new:(a,b) => b.published.localeCompare(a.published),
      short:(a,b) => a.chars - b.chars,
      long:(a,b) => b.chars - a.chars
    }[query.sort];
    matches.sort(compare);
    output.replaceChildren(H('h2','作品一覧'));
    if (!matches.length) output.append(H('p','該当する作品はありません。','muted'));
    else output.append(H('p',matches.length.toLocaleString() + '件','muted'),grid(matches.slice(0,query.limit)));
    if (matches.length > query.limit) output.append(button('さらに表示',() => { query.limit+=24; results(); }));
  }
  input.addEventListener('input',() => { query.term=input.value; query.limit=24; results(); });
  results();
}
function editImpression(meta, trigger) {
  const form = H('form',undefined,'impression-form');
  const input = H('textarea');
  input.id = 'impression';
  input.rows = 6;
  input.autofocus = true;
  input.value = state.impressions?.[meta.id] ?? '';
  const label = H('label','感想');
  label.htmlFor = input.id;
  const submit = H('button','感想を保存','primary');
  submit.type = 'submit';
  const error = H('p');
  error.setAttribute('role','alert');
  form.append(label,input,submit,error);
  form.addEventListener('submit',event => {
    event.preventDefault();
    const impressions = {...state.impressions};
    const value = input.value.trim();
    if (value) impressions[meta.id] = value;
    else delete impressions[meta.id];
    const updated = {...state,impressions};
    try {
      writeState(updated);
    } catch {
      error.textContent = '感想を保存できませんでした。端末の空き容量を確認してください。';
      return;
    }
    state = updated;
    const action = value ? '感想を見る・編集' : '感想を書く';
    trigger.textContent = action;
    trigger.setAttribute('aria-label',meta.title + 'の' + action);
    dialog.close();
    notice(value ? '感想を保存しました。' : '感想を消去しました。');
  });
  showDialog(meta.title,form);
}
function shelfCard(meta) {
  const item = H('div',undefined,'shelf-card');
  const action = state.impressions?.[meta.id] ? '感想を見る・編集' : '感想を書く';
  const impression = button(action,() => editImpression(meta,impression));
  impression.setAttribute('aria-label',meta.title + 'の' + action);
  item.append(card(meta,true),impression);
  return item;
}
function shelf() {
  clear('本棚');
  const tabs = H('div',undefined,'actions');
  for (const [key,label] of shelfLabels) {
    const tab = button(label,() => { shelfTab=key; shelf(); },shelfTab===key?'primary':undefined);
    tab.setAttribute('aria-pressed',String(shelfTab===key));
    tabs.append(tab);
  }
  const ids = shelfTab === 'favorite' ? [...state.favorites].reverse()
    : Object.entries(state.books).filter(([,item]) => item.finished === (shelfTab === 'finished'))
      .sort((a,b) => b[1].updated-a[1].updated).map(([id]) => id);
  const removed = new Set(state.removedFromShelf);
  const items = ids.filter(id => !removed.has(id)).map(id => byId.get(id)).filter(Boolean);
  main.append(tabs,H('h2',shelfLabels.find(([key])=>key===shelfTab)[1]));
  if (!items.length) {
    main.append(H('p','まだ作品がありません。','muted'));
    return;
  }
  const works = H('div',undefined,'grid');
  works.append(...items.map(shelfCard));
  main.append(works);
}
function quotes() {
  clear('名文集');
  const options = select('並び替え',[['date','保存日時順'],['work','作品別']],quoteSort,value=>{quoteSort=value; quotes();});
  const list = H('ul',undefined,'rows');
  const entries = Object.entries(state.quotes);
  entries.sort(([,a],[,b]) => (quoteSort==='work' ? a.title.localeCompare(b.title,'ja') : 0) || b.saved-a.saved);
  for (const [key,quote] of entries) {
    const row = H('li');
    const actions = H('div',undefined,'actions');
    const meta = byId.get(quote.work);
    actions.append(button(meta?'この文から読む':'公開対象外',() => openWork(meta,{anchor:quote})),
      button('保存を解除',() => { delete state.quotes[key]; save(); quotes(); }));
    if (!meta) actions.firstChild.disabled = true;
    row.append(H('blockquote',quote.text),H('p',quote.title+' · '+quote.author,'muted'),actions);
    list.append(row);
  }
  main.append(entries.length ? options : H('p','保存した文章はここに表示されます。','muted'),list);
}
const duration = seconds => `${Math.floor(seconds/60)}分${seconds%60}秒`;
function stats() {
  clear('読書記録');
  const books = Object.entries(state.books);
  const total = key => books.reduce((sum,[,book]) => sum+book[key],0);
  const unique = books.reduce((sum,[,book]) => sum+book.seen.length,0);
  const last = Math.max(0,...books.map(([,book])=>book.updated));
  const lines = [['累計読書時間',duration(total('seconds'))],['本日の読書時間',duration(state.days[dateKey()]||0)],
    ['読了作品',books.filter(([,b])=>b.finished).length+'冊'],['閲覧した文章',unique+'文（延べ '+total('views')+'文）'],
    ['保存した文章',Object.keys(state.quotes).length+'文'],['最終読書日時',last ? new Date(last).toLocaleString('ja-JP') : '記録なし']];
  const dl = H('dl');
  for (const [label,value] of lines) dl.append(H('dt',label),H('dd',value));
  main.append(dl,H('h2','作品ごとの記録'));
  const list = H('ul',undefined,'rows');
  for (const [id,book] of books.sort((a,b)=>b[1].updated-a[1].updated)) {
    const title = byId.get(id)?.title || '公開対象外の作品';
    list.append(H('li',title+' · '+duration(book.seconds)+' · '+percent(book)+'%'));
  }
  main.append(list);
}

function preferences(container) {
  const group = H('fieldset');
  const set = (key,value) => {
    const previous = state.settings.vertical;
    state.settings[key]=value;
    save();
    applyPreferences();
    if (current && previous !== state.settings.vertical) {
      io.scroll(0);
      rememberScroll(0);
    }
  };
  for (const [key,label,options] of [
    ['vertical','表示方向',[['true','縦書き'],['false','横書き']]],
    ['serif','書体',[['true','明朝体'],['false','ゴシック体']]],
    ['theme','背景',[['white','ホワイト'],['sepia','セピア'],['dark','ダーク']]],
    ['ruby','ルビ',[['true','表示'],['false','非表示']]],
    ['progress','進捗',[['true','表示'],['false','非表示']]]
  ]) {
    group.append(field(label,select(label,options,String(state.settings[key]),value=>set(key,key==='theme'?value:value==='true'))));
  }
  for (const [key,label,min,max,step] of [['size','文字サイズ（px）',16,36,1],['line','行間',1.2,3,.1],['spacing','文字間隔（em）',0,.3,.02]]) {
    const input = H('input');
    Object.assign(input,{type:'number',min,max,step,value:state.settings[key]});
    input.addEventListener('input',() => { if(input.validity.valid && input.value) set(key,input.valueAsNumber); });
    group.append(field(label,input));
  }
  group.append(button('初期設定に戻す',() => {
    const previous = state.settings.vertical;
    state.settings={...defaults};
    save(); applyPreferences();
    if (current && previous !== state.settings.vertical) { io.scroll(0); rememberScroll(0); }
    group.remove(); preferences(container);
  }));
  container.append(group);
}
function downloadBackup() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(state)],{type:'application/json'}));
  const anchor = link('',url);
  anchor.download = 'shiori-' + dateKey() + '.json';
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function settings() {
  clear('設定');
  const section = H('section');
  preferences(section);
  main.append(section,H('h2','データ管理'));
  const upload = H('input');
  upload.type='file';
  upload.accept='.json,application/json';
  upload.hidden=true;
  upload.addEventListener('change',async () => {
    const file = upload.files[0];
    if (!file) return;
    try {
      if (file.size > 20_000_000) throw Error();
      const parsed = JSON.parse(await file.text());
      if (!validState(parsed)) throw Error();
      if (confirm('現在の読書データをバックアップの内容で上書きしますか？')) {
        writeState(parsed);
        state=parsed;
        applyPreferences();
        settings();
        notice('バックアップを復元しました。');
      }
    } catch { notice('バックアップを読み込めませんでした。形式と空き容量を確認してください。'); }
    upload.value='';
  });
  main.append(H('p','ブラウザの保存領域が削除される場合があります。読書データをバックアップできます。','muted'),
    button('バックアップを出力',downloadBackup),button('バックアップを読み込む',()=>upload.click()),upload,
    button('端末の読書データを消去',async()=>{
      if (!confirm('読書記録、感想、設定、お気に入りと取得済み本文を消去しますか？')) return;
      try {
        for (const id of await downloaded()) await removeDownload(id);
        writeState(empty());
        state=empty(); applyPreferences(); settings(); notice('端末の読書データを消去しました。');
      } catch { notice('端末のデータを消去できませんでした。'); }
    }),H('h2','取得済みの作品'));
  const list=H('ul',undefined,'rows');
  main.append(list);
  showDownloads(list);
}
async function showDownloads(list) {
  list.replaceChildren(H('li','確認中…'));
  try {
    const ids=await downloaded();
    list.replaceChildren();
    if (!ids.length) list.append(H('li','取得済みの作品はありません。'));
    for (const id of ids) {
      const row=H('li',byId.get(id)?.title || '作品 '+id);
      row.append(' ',button('本文を削除',async()=>{
        try { await removeDownload(id); await showDownloads(list); }
        catch { notice('本文を削除できませんでした。'); }
      }));
      list.append(row);
    }
  } catch { list.replaceChildren(H('li','端末の保存状況を確認できませんでした。')); }
}
function about() {
  clear('文の栞について');
  main.append(H('p','青空文庫に収録された作品を一文ずつ読む非公式アプリです。会員登録は不要です。'),
    H('h2','出典と利用規準'),link('青空文庫収録ファイルの取り扱い規準','https://www.aozora.gr.jp/guide/kijyunn.html'),
    H('p','作品ごとの出典、底本、入力者、校正者は作品情報に掲載します。'),
    H('h2','プライバシーポリシー'),
    H('p','読書位置、閲覧履歴、感想、お気に入り、設定、本文キャッシュは使用中のブラウザに保存されます。アプリから読書データを運営者へ送信する機能やアクセス解析はありません。配信サーバーには作品一覧や本文などの取得リクエストが届きます。外部リンクを開くと移動先のポリシーが適用されます。'),
    H('h2','ホーム画面に追加'),H('p','iOS は Safari の共有メニューから「ホーム画面に追加」、Android はブラウザのメニューからインストールできます。開いた本文は端末の保存領域が利用できる間、オフラインで読めます。'));
}
function render() {
  const route=location.hash.slice(1);
  for (const a of document.querySelectorAll('nav a')) {
    if (a.hash===location.hash || (!route && a.hash==='#discover')) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  if (route==='settings') settings();
  else if (route==='about') about();
  else if (route==='shelf') shelf();
  else if (route==='quotes') quotes();
  else if (route==='stats') stats();
  else if (route==='complete' && current) completed();
  else if (!catalogItems.length) {
    clear('作品を探す');
    main.append(H('p',bootError || '作品一覧を読み込んでいます…'));
    if (bootError) main.append(button('再試行',()=>boot(false)));
  } else discovery();
}

const reader=$('reader');
const active=()=>Boolean(current && !reader.hidden);
function applyPreferences() {
  const s=state.settings;
  const [paper,ink]={sepia:['#f2e8d5','#292821'],white:['#fcfbf7','#202222'],dark:['#181c19','#f0ede3']}[s.theme];
  reader.classList.toggle('vertical',s.vertical);
  reader.classList.toggle('no-ruby',!s.ruby);
  for (const [key,value] of Object.entries({paper,ink,font:s.serif?'var(--serif)':'system-ui, sans-serif',size:s.size+'px',line:s.line,spacing:s.spacing+'em'})) {
    reader.style.setProperty('--read-'+key,value);
  }
  $('position').hidden=!s.progress;
}
const io=installReader({surface:$('surface'),active,vertical:()=>state.settings.vertical,
  turn,toggle:()=>showMenu(!menu),menuOpen:()=>menu,update:rememberScroll,blocked:()=>dialog.open});
function touchActivity() {
  lastActivity=Date.now();
}
function rememberScroll(offset) {
  if (!active()) return;
  state.books[current.meta.id].scroll=offset;
  touchActivity();
  clearTimeout(scrollSave);
  scrollSave=setTimeout(save,180);
}
function showMenu(show) {
  menu=show;
  $('controls').hidden=!show;
}
function hideReader() {
  reader.hidden=true;
  document.documentElement.classList.remove('reading');
  $('library').hidden=false;
  showMenu(false);
}
function showReader() {
  $('library').hidden=true;
  document.documentElement.classList.add('reading');
  reader.hidden=false;
  $('surface').focus({preventScroll:true});
}
async function openWork(meta,options={}) {
  const token=++requestId;
  const message=H('p','本文を読み込んでいます…');
  showDialog(meta.title,message);
  try {
    const body=current?.meta.id===meta.id ? current.body : await loadBook(meta,notice);
    if (token!==requestId || !dialog.open || !message.isConnected) return;
    const previous=state.books[meta.id];
    let position=options.restart?0:locate(body.pages,options.anchor || previous);
    if (position<0 && options.anchor) throw Error('作品の更新後、この文章の位置を特定できませんでした。');
    if (position<0) {
      notice('作品の更新後、前回の位置を確認できなかったため先頭を開きました。');
      position=0;
    }
    const saved=options.restart||options.anchor||!previous||locate(body.pages,previous)<0?0:previous.scroll;
    if (state.removedFromShelf?.includes(meta.id)) {
      state.removedFromShelf = state.removedFromShelf.filter(id => id !== meta.id);
    }
    current={meta,body,position};
    dialog.close();
    history.replaceState(null,'',location.pathname+location.search);
    applyPreferences();
    showMenu(false);
    showReader();
    const finished=!options.restart && !options.anchor && previous?.finished && locate(body.pages,previous)===body.pages.length-1;
    draw(position,saved,!finished);
    if (finished) finish();
  } catch (error) {
    if (token!==requestId || !dialog.open || !message.isConnected) return;
    message.replaceChildren(error.message || '本文を読み込めませんでした。',' ',button('再試行',()=>openWork(meta,options)));
  }
}
function quoteKey() { return current.meta.id+':'+current.body.pages[current.position].id; }
function heart() {
  const activeQuote=Boolean(state.quotes[quoteKey()]);
  $('heart').textContent=activeQuote?'♥':'♡';
  $('heart').setAttribute('aria-pressed',String(activeQuote));
  $('heart').setAttribute('aria-label',activeQuote?'保存を解除':'文章を保存');
}
function draw(position, scroll=0, count=true) {
  current.position=position;
  const {meta,body}=current;
  const page=body.pages[position];
  const previous=state.books[meta.id];
  const seen=new Set(previous?.seen || []);
  if(count) seen.add(page.id);
  state.books[meta.id]={id:page.id,offset:page.offset,text:page.text,position,total:body.pages.length,
    scroll:0,finished:false,seen:[...seen],views:(previous?.views||0)+Number(count),
    seconds:previous?.seconds||0,updated:count?Date.now():previous?.updated||Date.now()};
  state.last=meta.id;
  const content=$('sentence');
  const fragment=document.createDocumentFragment();
  for (const part of page.parts) {
    if (part.ruby) {
      const ruby=H('ruby',part.text);
      ruby.append(H('rt',part.ruby));
      fragment.append(ruby);
    } else fragment.append(part.emphasis?H('em',part.text):document.createTextNode(part.text));
  }
  content.replaceChildren(fragment);
  io.scroll(scroll===Infinity?io.end():scroll);
  state.books[meta.id].scroll=Math.round(io.offset());
  $('work-title').textContent=meta.title;
  $('jump').max=String(body.pages.length-1);
  $('jump').value=String(position);
  $('position-label').textContent=`${percent(state.books[meta.id])}% · ${position+1} / ${body.pages.length}`;
  $('previous').disabled=position===0;
  heart();
  touchActivity();
  save();
}
function turn(direction) {
  const target=current.position+direction;
  if (target<0) return;
  if (target===current.body.pages.length) finish();
  else draw(target,direction<0?Infinity:0);
}
function finish() {
  state.books[current.meta.id].finished=true;
  save();
  hideReader();
  navigate('complete');
}
function completed() {
  const {meta}=current;
  const book=state.books[meta.id];
  clear('読了しました');
  main.append(H('h2',meta.title),H('p',meta.author),
    H('p',duration(book.seconds)+' · 閲覧 '+book.seen.length+'文 · 保存 '+Object.values(state.quotes).filter(q=>q.work===meta.id).length+'文'),
    button('本棚に戻る',()=>navigate('shelf')),button('もう一度読む',()=>openWork(meta,{restart:true})));
  const score=other=>Number(other.author===meta.author)*1000+Number(Boolean(meta.classification)&&other.classification===meta.classification)*100
    +Number(!state.books[other.id])*25-Math.min(24,Math.abs(meta.minutes-other.minutes));
  const recommendations=catalogItems.filter(other=>other.id!==meta.id&&!state.books[other.id]?.finished).sort((a,b)=>score(b)-score(a)).slice(0,3);
  if(recommendations.length) main.append(H('h2','次におすすめの作品'),grid(recommendations));
}
$('leave').onclick=()=>{save();hideReader();navigate('shelf');};
$('work-title').onclick=()=>details(current.meta);
$('reading-settings').onclick=()=>{const content=H('div');preferences(content);showDialog('読書設定',content);};
$('previous').onclick=()=>io.advance(-1);
$('next').onclick=()=>io.advance(1);
$('jump').onchange=event=>draw(Number(event.target.value));
$('heart').onclick=()=>{
  const key=quoteKey();
  if(state.quotes[key]) delete state.quotes[key];
  else {
    const {meta,body,position}=current;
    const {id,offset,text}=body.pages[position];
    state.quotes[key]={id,offset,text,position,work:meta.id,title:meta.title,author:meta.author,saved:Date.now()};
  }
  heart(); save(); touchActivity();
};
for(const event of ['pointerdown','keydown','wheel']) reader.addEventListener(event,touchActivity,{passive:true});
window.addEventListener('hashchange',()=>{
  if(active()) hideReader();
  render();
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) save();
  lastTick=Date.now();
});
window.addEventListener('pagehide',()=>{ if (!recovered || Object.keys(state.books).length) save(); });
setInterval(()=>{
  const now=Date.now();
  if(active()&&!document.hidden&&!dialog.open&&now-lastActivity<120000&&now-lastTick<10000){
    const elapsed=Math.floor((now-lastTick)/1000);
    const day=dateKey();
    state.books[current.meta.id].seconds+=elapsed;
    state.days[day]=(state.days[day]||0)+elapsed;
    save();
  }
  lastTick=now;
},5000);

async function boot(restore) {
  bootError='';
  render();
  try {
    catalogItems=await catalog();
    byId=new Map(catalogItems.map(meta=>[meta.id,meta]));
    searchIndex=catalogItems.map(meta=>({meta,key:[meta.title,meta.reading,meta.subtitle,meta.subtitleReading,...meta.people.flatMap(p=>[p.name,p.reading])].filter(Boolean).map(normalize).join('\n')}));
    const unread=catalogItems.filter(meta=>!state.books[meta.id]);
    const pool=[...(unread.length>=3?unread:catalogItems)];
    for(let i=0;i<Math.min(3,pool.length);i++){
      const j=i+Math.floor(Math.random()*(pool.length-i));
      [pool[i],pool[j]]=[pool[j],pool[i]];
    }
    featured=pool.slice(0,3);
    render();
    if(recovered) notice('保存データを読み取れませんでした。設定からバックアップを復元できます。');
    if(restore && (!location.hash || location.hash==='#complete') && state.last){
      const meta=byId.get(state.last);
      if(meta) await openWork(meta);
      else { state.last=null;save();notice('前回の作品は公開対象外です。作品を選び直してください。'); }
    }
  } catch(error) {
    bootError=error.message || '作品一覧を取得できませんでした。';
    render();
  }
}
try { state=readState(); }
catch { recovered=true; }
applyPreferences();
if('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>notice('オフライン用の準備ができませんでした。'));
boot(true);
