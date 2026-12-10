"""Read official Aozora texts without crawling the whole production website."""
import http.client
import io
import os
import tempfile
import re
import subprocess
import time
import zipfile
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

OFFICIAL = 'https://github.com/aozorabunko/aozorabunko.git'
SNAPSHOT = 'https://github.com/aozorahack/aozorabunko_text.git'
HOSTS = {'www.aozora.gr.jp', 'aozora.gr.jp'}
XHTML = re.compile(r'/cards/[0-9]{6}/files/[0-9]+(?:_[0-9]+)?\.html?')
TEXT = re.compile(r'/cards/[0-9]{6}/files/[0-9]+_(?:ruby|txt)(?:_[0-9]+)?\.zip', re.I)

def pathname(url, pattern):
    parsed = urlsplit(url)
    return parsed.path if parsed.hostname in HOSTS and pattern.fullmatch(parsed.path) else ''

def clone(url, target):
    subprocess.run(['git', 'clone', '--depth=1', '--single-branch', url, str(target)], check=True)

def mirror(cache):
    stable = cache / 'text'
    if not stable.exists():
        staging = cache / 'text.incoming'
        if staging.exists():
            raise RuntimeError(f'Remove interrupted clone at {staging} and retry')
        clone(SNAPSHOT, staging)
        staging.rename(stable)
    return stable

class DownloadError(Exception):
    """An official file could not be retrieved."""


class Downloader:
    def __init__(self, request_limit):
        self.remaining = request_limit
        self.next_request = 0

    def read(self, url, limit, *, catalogue=False):
        request = Request(url, headers={
            'User-Agent': 'aozoraSNS catalogue builder (GitHub: M-takagi335/aozoraSNS)',
        })
        for attempt in range(4):
            delay = self.next_request - time.monotonic()
            if delay > 60:
                raise DownloadError('公式サイトの Retry-After により取得を見合わせています')
            if not catalogue:
                if self.remaining <= 0:
                    raise DownloadError('公式サイトへの追加取得上限に達しました')
                self.remaining -= 1
            if delay > 0:
                time.sleep(delay)
            delay_after = .75
            try:
                with urlopen(request, timeout=60) as response:
                    if urlsplit(response.geturl()).hostname not in HOSTS:
                        raise DownloadError('公式サイト以外にリダイレクトされました')
                    payload = response.read(limit + 1)
                    if len(payload) > limit:
                        raise DownloadError('ファイルサイズの上限を超過しました')
                    return payload
            except HTTPError as error:
                with error:
                    if error.code not in {408, 429, 500, 502, 503, 504}:
                        raise DownloadError(f'公式サイトの取得に失敗しました (HTTP {error.code})') from error
                    delay_after = max(2 ** attempt, retry_delay(error.headers.get('Retry-After') if error.headers else None))
                    if attempt == 3:
                        raise DownloadError(f'公式サイトの取得に失敗しました (HTTP {error.code})') from error
            except (URLError, TimeoutError, ConnectionError, http.client.IncompleteRead) as error:
                delay_after = 2 ** attempt
                if attempt == 3:
                    raise DownloadError('公式サイトの取得に失敗しました') from error
            finally:
                self.next_request = time.monotonic() + delay_after


def retry_delay(value):
    if not value:
        return 0
    try:
        if value.isascii() and value.isdecimal():
            return int(value)
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return max(0, (date - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return 0


def write_cache(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        tmp = Path(temporary.name)
        try:
            temporary.write(payload)
            temporary.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


class Source:
    def __init__(self, xhtml, texts, cache, request_limit):
        self.xhtml = xhtml
        self.texts = texts
        self.cache = cache
        self.downloader = Downloader(request_limit)

    def read(self, row):
        html = pathname(row.get('XHTML/HTMLファイルURL', ''), XHTML)
        txt = pathname(row.get('テキストファイルURL', ''), TEXT)
        official_url = 'https://www.aozora.gr.jp' + (html or txt)
        if html and self.xhtml:
            file = self.xhtml / html[1:]
            if file.is_file():
                return 'html', file.read_bytes(), official_url
        if txt and self.texts:
            stem = Path(txt).stem
            file = self.texts / Path(txt[1:]).parent / stem / (stem + '.txt')
            if file.is_file():
                return 'text', file.read_bytes(), official_url
        if not html and not txt:
            raise FileNotFoundError('配信可能な青空文庫の本文URLがありません')
        # Corrections sometimes preserve the URL; cache keys include the CSV revision.
        revision = re.sub(r'[^0-9-]', '', row.get('XHTML/HTMLファイル最終更新日' if html else 'テキストファイル最終更新日', ''))
        cache_file = self.cache / f'{Path(html or txt).name}.{revision}'
        cached = cache_file.is_file()
        payload = (cache_file.read_bytes() if cached else
                   self.downloader.read(official_url, 32_000_000))
        if html:
            result = 'html', payload, official_url
        else:
            with zipfile.ZipFile(io.BytesIO(payload)) as archive:
                files = [file for file in archive.infolist() if file.filename.lower().endswith('.txt')]
                if len(files) != 1 or files[0].file_size > 32_000_000:
                    raise ValueError('公式テキストZIPの構造を確認できません')
                result = 'text', archive.read(files[0]), official_url
        if not cached:
            write_cache(cache_file, payload)
        return result

MARKUP = re.compile(r'※［＃[^］]*］(?:《[^》\n]+》)?|［＃[^］]*］|｜[^《\n]+《[^》\n]+》|[一-龯々〆ヵヶ]+《[^》\n]+》')
DIVIDER = re.compile(r'(?m)^-{15,}\s*$')

def gaiji_character(note):
    code = re.search(r'(?<!\d)([12])-(\d{1,2})-(\d{1,2})(?!\d)', note)
    if code:
        plane, row, cell = map(int, code.groups())
        if 1 <= row <= 94 and 1 <= cell <= 94:
            raw = bytes(([0x8f] if plane == 2 else []) + [row+0xa0, cell+0xa0])
            try:
                return raw.decode('euc_jis_2004')
            except UnicodeDecodeError:
                pass
    return None


def text_parts(text):
    lines = text.replace('\r\n', '\n').replace('\r', '\n')
    footer = re.search(r'(?m)^底本[：:]', lines)
    metadata = lines[footer.start():].strip() if footer else ''
    content = lines[:footer.start()] if footer else lines
    dividers = list(DIVIDER.finditer(content))
    if len(dividers) >= 2 and 'テキスト中に現れる記号について' in content[dividers[0].end():dividers[1].start()]:
        content = content[dividers[1].end():].lstrip('\n')
    else:
        # The first block contains the title / byline already present in the catalogue.
        header, separator, rest = content.partition('\n\n')
        if separator and len(header.splitlines()) <= 5:
            content = rest
    tokens, notes = inline_parts(content)
    if not any(token['text'].strip() for token in tokens) and '［＃この作品は表題と副題のみで、本文はありません。］' in content:
        header = [line for line in lines.splitlines()[:3] if line.strip()]
        if len(header) >= 2:
            tokens = [{'text':'\n'.join(header[:2])}]
    return tokens, metadata, notes

def inline_parts(content):
    tokens, notes = [], []
    offset = 0
    for match in MARKUP.finditer(content):
        tokens.append({'text': content[offset:match.start()]})
        token = match.group()
        if token.startswith('※'):
            notation, _, reading = token.partition('］')
            note = notation[3:]
            value = gaiji_character(note)
            if not value:
                notes.append({'description': note})
            rendered = {'text': value or '〔' + note + '〕'}
            if reading:
                rendered['ruby'] = reading[1:-1]
            tokens.append(rendered)
        elif token.startswith('［＃'):
            note = token[2:-1]
            if '改ページ' in note or '改丁' in note:
                tokens.append({'text':'\n\n'})
            elif '字下げ' in note and '終わり' not in note and 'まで' not in note:
                number = re.search(r'[0-9０-９]+',note)
                if number:
                    tokens.append({'text':'\u3000' * min(20, int(number.group()))})
            elif '傍点' in note:
                target = re.match(r'「(.+?)」に',note)
                if target:
                    value = target.group(1)
                    for previous in reversed(tokens):
                        if not previous['text']:
                            continue
                        if previous['text'].endswith(value) and 'ruby' not in previous:
                            previous['text'] = previous['text'][:-len(value)]
                            tokens.append({'text':value, 'emphasis':True})
                        break
        else:
            text, ruby = token.lstrip('｜')[:-1].split('《',1)
            tokens.append({'text':text,'ruby':ruby})
        offset = match.end()
    tokens.append({'text':content[offset:]})
    return tokens, notes
