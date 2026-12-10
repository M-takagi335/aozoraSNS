"""Build static assets from the official UTF-8 CSV and GitHub XHTML mirror."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import tempfile
import zipfile
from collections import defaultdict
from html.parser import HTMLParser
from pathlib import Path
from sources import DownloadError, Source, gaiji_character, inline_parts, mirror, text_parts

ROOT = Path(__file__).resolve().parent.parent
CSV = 'https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip'
CLOSERS = '」』）】〉》〕］｝〗〙〛”’»)]}'
TOKEN = re.compile(r'。[' + re.escape(CLOSERS) + r']*')
ROLES = {'著者', '翻訳者', '編者', '校訂者', '編集者', '訳者', 'その他'}

class BookParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.region = None
        self.depth = 0
        self.tokens = []
        self.notes = []
        self.metadata = []
        self.ruby = []
        self.reading = False
        self.in_ruby = False
        self.suppressed = []
        self.emphasis = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get('class', '').split()
        if tag == 'div' and not self.region:
            if 'main_text' in classes:
                self.region = 'text'
            elif 'bibliographical_information' in classes:
                self.region = 'metadata'
            if self.region:
                self.depth = 1
            return
        if not self.region:
            return
        if tag == 'div':
            self.depth += 1
        if self.region == 'metadata':
            if tag == 'br':
                self.metadata.append('\n')
            return
        if tag == 'img':
            alt = attrs.get('alt', '').strip()
            value = gaiji_character(alt) if 'gaiji' in classes or alt.startswith('※') else None
            if not value:
                self.notes.append({'image': attrs.get('src', ''), 'description': alt})
            value = value or '〔' + (alt or '原文の図版') + '〕'
            if self.in_ruby:
                self.ruby[int(self.reading)] += value
            elif not self.suppressed:
                self.tokens.append({'text': value})
        if tag in {'rp', 'script', 'style'} or 'notes' in classes:
            self.suppressed.append(tag)
        if tag == 'ruby':
            self.in_ruby = True
            self.ruby = ['', '']
        if tag == 'rt':
            self.reading = True
        if tag == 'em':
            self.emphasis += 1
        if tag == 'br':
            self.tokens.append({'text': '\n'})
        if any(c.startswith(('jisage', 'chitsuki', 'kaipage')) for c in classes) or tag in {'h2', 'h3', 'h4'}:
            self.tokens.append({'text': '\u3000' if any(c.startswith('jisage') for c in classes) else '\n'})

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if not self.region:
            return
        if tag == 'div':
            self.depth -= 1
            if not self.depth:
                self.region = None
        if tag == 'ruby' and self.in_ruby:
            text, reading = self.ruby
            if text:
                self.tokens.append({'text': text, **({'ruby': reading} if reading else {})})
            self.in_ruby = False
            self.reading = False
        if tag == 'rt':
            self.reading = False
        if tag == 'em':
            self.emphasis = max(0, self.emphasis - 1)
        if tag in {'h2', 'h3', 'h4'}:
            self.tokens.append({'text': '\n'})
        if self.suppressed and self.suppressed[-1] == tag:
            self.suppressed.pop()

    def handle_data(self, data):
        if not self.region or self.suppressed:
            return
        if self.region == 'metadata':
            self.metadata.append(data)
            return
        data = data.replace('\r', '').replace('\n', '')
        if not data:
            return
        if self.in_ruby:
            self.ruby[int(self.reading)] += data
        else:
            self.tokens.append({'text': data, **({'emphasis': True} if self.emphasis else {})})

def legacy_html_parts(html):
    """Early official HTML has a byline followed by body text and a plain-text colophon."""
    body = re.search(r'<body\b[^>]*>(.*?)</body\s*>', html, re.I | re.S)
    if not body:
        return [], '', []
    content, headings = re.subn(r'\A\s*(?:<h[12]\b[^>]*>.*?</h[12]>\s*){2}', '', body[1], count=1, flags=re.I | re.S)
    if not headings:
        return [], '', []
    content = re.sub(r'</p\s*>', '<br><br>', content, flags=re.I)
    content = re.sub(r'<a\s+name=["\']?ANK1\b[^>]*>', '<br>［＃書誌注記開始］', content, count=1, flags=re.I)
    parser = BookParser()
    parser.feed('<div class="main_text">' + content + '</div>')
    plain = ''.join(token['text'] for token in parser.tokens)
    footer = re.search(r'(?m)^[ \u3000]*(?:底本[：:]|［＃書誌注記開始］)', plain)
    if not footer:
        return [], '', []
    text = plain[:footer.start()]
    metadata = plain[footer.start():].replace('［＃書誌注記開始］', '').strip()
    tokens, notes = inline_parts(text)
    if '本文中の※' in metadata:
        notes.append({'description':'原文に外字表があります。本文の※と出典を参照してください。'})
    return tokens, metadata, notes + parser.notes


def decode(raw):
    encodings = ('utf-8-sig', 'cp932', 'shift_jisx0213', 'euc_jp')
    if re.search(br'(?:shift[-_]jis|windows-31j)', raw[:2048], re.I):
        encodings = ('cp932', 'shift_jisx0213', 'utf-8-sig', 'euc_jp')
    for encoding in encodings:
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            pass
    raise ValueError('unsupported encoding')

def sentences(tokens):
    text = ''.join(token['text'] for token in tokens)
    boundaries = [m.end() for m in TOKEN.finditer(text)]
    if not boundaries:
        boundaries = [m.end() for m in re.finditer(r'\n[ \t\u3000]*\n+', text)]
    boundaries.append(len(text))
    spans = []
    offset = 0
    for token in tokens:
        end = offset + len(token['text'])
        if end > offset:
            spans.append((offset, end, token))
        offset = end
    pages, start, idx = [], 0, 0
    seen = defaultdict(int)
    for boundary in boundaries:
        if boundary <= start:
            continue
        parts = []
        while idx < len(spans) and spans[idx][0] < boundary:
            left, right, token = spans[idx]
            if token.get('ruby') and left < boundary < right:
                boundary = right
                while boundary < len(text) and text[boundary] in CLOSERS:
                    boundary += 1
            if right > start:
                parts.append({**token, 'text': token['text'][max(0, start-left):boundary-left]})
            if right > boundary:
                break
            idx += 1
        plain = text[start:boundary]
        if plain.strip():
            digest = hashlib.sha256(plain.encode()).hexdigest()[:24]
            seen[digest] += 1
            pages.append({'id': f'{digest}-{seen[digest]}', 'offset': start, 'text': plain, 'parts': parts})
        start = boundary
    return pages

def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')

def catalogue(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        names = [name for name in archive.namelist() if name.lower().endswith('.csv')]
        if len(names) != 1:
            raise ValueError('unexpected CSV zip layout')
        reader = csv.DictReader(io.StringIO(archive.read(names[0]).decode('utf-8-sig'), newline=''))
        required = {'作品ID', '作品名', '作品名読み', '作品著作権フラグ', 'XHTML/HTMLファイルURL',
                    '人物ID', '姓', '名', '姓読み', '名読み', '役割フラグ'}
        if not required <= set(reader.fieldnames or []):
            raise ValueError(f'unexpected CSV columns: {reader.fieldnames}')
        grouped = defaultdict(list)
        for row in reader:
            grouped[row['作品ID']].append(row)
        return grouped

def rights(rows):
    flags = {row['作品著作権フラグ'].strip() for row in rows}
    if 'あり' in flags:
        return '作品著作権あり'
    if flags != {'なし'}:
        return '作品著作権不明'
    if any(row.get('人物著作権フラグ', '').strip() == 'あり' for row in rows):
        return '関係者の著作権要確認'
    if any(not row['人物ID'].isdigit() or row['役割フラグ'].strip() not in ROLES for row in rows):
        return '関係者情報要確認'
    if not any(row['役割フラグ'].strip() == '著者' for row in rows):
        return '著者情報要確認'
    return None

def book(rows, source):
    row = rows[0]
    get = lambda name: (row.get(name) or '').strip()
    kind, raw, url = source.read(row)
    if kind == 'html':
        html = decode(raw)
        parser = BookParser()
        parser.feed(html)
        tokens, bibliography, notes = parser.tokens, ''.join(parser.metadata).strip(), parser.notes
        if not tokens:
            tokens, bibliography, notes = legacy_html_parts(html)
    else:
        tokens, bibliography, notes = text_parts(decode(raw))
    pages = sentences(tokens)
    if not pages:
        raise ValueError('本文を抽出できません')
    people = [{'id': person['人物ID'], 'name': ' '.join(filter(None, (person['姓'], person['名']))),
               'reading': ''.join((person['姓読み'], person['名読み'])), 'role': person['役割フラグ']}
              for person in rows]
    authors = [person for person in people if person['role'].strip() == '著者']
    chars = sum(len(re.sub(r'\s', '', page['text'])) for page in pages)
    meta = {'id': get('作品ID'), 'title': get('作品名'), 'reading': get('作品名読み'),
            'author': '、'.join(person['name'] for person in authors), 'people': people,
            'subtitle': get('副題'), 'subtitleReading': get('副題読み'), 'orthography': get('文字遣い種別'),
            'chars': chars, 'count': len(pages), 'minutes': max(1, (chars+399)//400),
            'classification': get('分類番号'), 'published': get('公開日'),
            'updated': get('最終更新日'), 'card': get('図書カードURL'),
            'url': url}
    body = {'id': meta['id'], 'pages': pages, 'notes': notes,
            'bibliography': bibliography, 'base': '\n'.join(filter(None, (get('底本名1'), get('底本名2')))),
            'input': get('入力者'), 'proof': get('校正者')}
    return meta, body

def previous_work(work_id, meta, previous, snapshot, snapshot_index, destination):
    name = f'works/{work_id}.gz'
    file = previous.parent / name if previous else None
    try:
        if file and file.is_file():
            packed = file.read_bytes()
        elif snapshot and snapshot_index.get(work_id) == meta:
            packed = snapshot.read(name)
        else:
            raise FileNotFoundError(name)
        body = json.loads(gzip.decompress(packed))
        if body['id'] != work_id or len(body['pages']) != meta['count'] or not body['pages']:
            raise ValueError('前回の本文が作品一覧と一致しません')
    except (OSError, EOFError, ValueError, KeyError, zipfile.BadZipFile) as error:
        raise RuntimeError(f'公開済み作品 {work_id} の前回本文を再利用できません') from error
    destination.write_bytes(packed)
    return body


def save_snapshot(data, path):
    # Publish the catalogue and its matching bodies together for the next build.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        tmp = Path(temporary.name)
        temporary.close()
        try:
            with zipfile.ZipFile(tmp, 'w') as archive:
                archive.write(data / 'catalog.json', 'catalog.json')
                for file in sorted((data / 'works').glob('*.gz')):
                    archive.write(file, f'works/{file.name}')
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def build(source, csv_raw, out, previous=None, minimum=10000, snapshot=None):
    rows = catalogue(csv_raw)
    snapshot_index = ({entry['id']: entry for entry in json.loads(snapshot.read('catalog.json'))}
                      if snapshot else {})
    previous_index = dict(snapshot_index)
    if previous and previous.exists():
        previous_index.update({entry['id']: entry for entry in json.loads(previous.read_bytes())})
    missing = previous_index.keys() - rows.keys()
    if missing:
        raise RuntimeError(f'公式一覧に公開済み作品がありません ({len(missing)} works): '
                           + ', '.join(sorted(missing)[:10]))
    staging = out.with_name(out.name + '.staging')
    if staging.exists():
        shutil.rmtree(staging)
    shutil.copytree(ROOT / 'web', staging)
    shell = hashlib.sha256()
    for asset in sorted((ROOT / 'web').glob('*')):
        if asset.is_file():
            shell.update(asset.name.encode())
            shell.update(asset.read_bytes())
    worker = staging / 'sw.js'
    worker.write_text(worker.read_text(encoding='utf-8').replace('shiori-shell-v1', 'shiori-shell-' + shell.hexdigest()[:16]),encoding='utf-8')
    (staging / 'data' / 'works').mkdir(parents=True)
    index, exclusions = [], []
    for work_id, group in sorted(rows.items()):
        reason = rights(group)
        if reason:
            exclusions.append({'id': work_id, 'reason': reason})
            continue
        if not work_id.isascii() or not work_id.isdigit():
            exclusions.append({'id': work_id, 'reason': 'invalid work ID'})
            continue
        destination = staging / 'data' / 'works' / f'{work_id}.gz'
        try:
            meta, body = book(group, source)
        except (DownloadError, ValueError, FileNotFoundError, zipfile.BadZipFile) as error:
            meta = previous_index.get(work_id)
            if meta is None:
                exclusions.append({'id': work_id, 'reason': str(error)})
                continue
            body = previous_work(work_id, meta, previous, snapshot, snapshot_index, destination)
            exclusions.append({'id': work_id, 'reason': str(error), 'reused': True})
        else:
            packed = json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode()
            destination.write_bytes(gzip.compress(packed, compresslevel=4, mtime=0))
        if body['notes']:
            exclusions.append({'id': work_id, 'substitutions': body['notes']})
        index.append(meta)
    if len(index) < minimum:
        raise RuntimeError(f'Only {len(index)} works converted, minimum {minimum}')
    write_json(staging / 'data' / 'catalog.json', index)
    report = out.parent / 'catalog-report.json'
    write_json(report, {'count': len(index), 'entries': exclusions})
    if out.exists():
        shutil.rmtree(out)
    staging.rename(out)
    print(f'{len(index)} works; report: {report}')

def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('--source', type=Path, help='local official XHTML archive')
    cli.add_argument('--texts', type=Path, help='local aozorabunko_text snapshot')
    cli.add_argument('--csv', type=Path)
    cli.add_argument('--cache', type=Path, default=ROOT / ('node_modules/.cache/aozora' if os.getenv('VERCEL') else '.aozora-cache'))
    cli.add_argument('--max-online', type=int, default=1600)
    cli.add_argument('--mirror-only', action='store_true')
    cli.add_argument('--out', type=Path, default=ROOT / 'dist')
    cli.add_argument('--previous', type=Path)
    args = cli.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    texts = args.texts if args.source else args.texts or mirror(args.cache)
    source = Source(args.source, texts, args.cache / 'raw', 0 if args.mirror_only else args.max_online)
    raw = (args.csv.read_bytes() if args.csv else
           source.downloader.read(CSV, 20_000_000, catalogue=True))
    data = args.out / 'data'
    snapshot_path = args.cache / 'previous-data.zip'
    legacy_previous = args.cache / 'previous.json'
    previous = args.previous or (data / 'catalog.json')
    if not previous.exists() and legacy_previous.exists():
        previous = legacy_previous
    if snapshot_path.is_file():
        with zipfile.ZipFile(snapshot_path) as snapshot:
            build(source, raw, args.out, previous, snapshot=snapshot)
    else:
        build(source, raw, args.out, previous)
    save_snapshot(data, snapshot_path)
    if os.getenv('VERCEL'):
        shutil.copyfile(data / 'catalog.json', legacy_previous)

if __name__ == '__main__':
    main()
