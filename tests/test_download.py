import csv
import gzip
import io
import json
import sys
import tempfile
import unittest
import zipfile
from email.message import Message
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from build import build, save_snapshot
from sources import DownloadError, Downloader, Source

URL = 'https://www.aozora.gr.jp/cards/000001/files/1_1.html'
HTML = '<div class="main_text">本文。</div>'.encode()


def response():
    result = io.BytesIO(HTML)
    result.geturl = lambda: URL
    return result


def catalogue(*works):
    rows = [{
        '作品ID': work_id, '作品名': '作品', '作品名読み': '', '作品著作権フラグ': flag,
        'XHTML/HTMLファイルURL': URL, '人物ID': '1', '姓': '著者', '名': '',
        '姓読み': '', '名読み': '', '役割フラグ': '著者',
    } for work_id, flag in works]
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=rows[0])
    writer.writeheader()
    writer.writerows(rows)
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, 'w') as archive:
        archive.writestr('catalog.csv', stream.getvalue())
    return raw.getvalue()


class DownloadTests(unittest.TestCase):
    def test_read_timeout_retries_three_times_then_reuses_raw_cache(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = Path(folder)
            source = Source(None, None, cache, 4)
            failed = response()
            with patch.object(failed, 'read', side_effect=TimeoutError), \
                    patch('sources.urlopen', side_effect=[failed, TimeoutError, TimeoutError, response()]) as fetch, \
                    patch('sources.time.monotonic', return_value=0), patch('sources.time.sleep') as sleep:
                row = {'XHTML/HTMLファイルURL': URL}
                self.assertEqual(('html', HTML, URL), source.read(row))
                self.assertEqual(('html', HTML, URL), Source(None, None, cache, 0).read(row))
            self.assertEqual([60] * 4, [call.kwargs['timeout'] for call in fetch.call_args_list])
            self.assertEqual([1, 2, 4], [call.args[0] for call in sleep.call_args_list])

    def test_retry_after_and_request_budget(self):
        headers = Message()
        headers['Retry-After'] = '10'
        errors = [HTTPError(URL, 429, 'rate limited', headers, None) for _ in range(2)]
        with patch('sources.urlopen', side_effect=errors) as fetch, \
                patch('sources.time.monotonic', return_value=0), patch('sources.time.sleep') as sleep:
            downloader = Downloader(2)
            with self.assertRaisesRegex(DownloadError, '追加取得上限'):
                downloader.read(URL, 1000)
            self.assertEqual(2, fetch.call_count)
            sleep.assert_called_once_with(10)

    def test_http_404_does_not_retry(self):
        error = HTTPError(URL, 404, 'missing', None, None)
        with patch('sources.urlopen', side_effect=error) as fetch:
            with self.assertRaisesRegex(DownloadError, '404'):
                Downloader(4).read(URL, 1000)
            fetch.assert_called_once()

    def test_reuses_published_body_after_download_failure_and_rechecks_rights(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = Source(None, None, root / 'raw', 0)
            old, new = root / 'old', root / 'new'
            snapshot_path = root / 'previous-data.zip'
            with patch.object(source, 'read', return_value=('html', HTML, URL)):
                build(source, catalogue(('1', 'なし'), ('2', 'なし')), old, minimum=2)
            save_snapshot(old / 'data', snapshot_path)
            with zipfile.ZipFile(snapshot_path) as snapshot:
                build(source, catalogue(('1', 'なし'), ('2', 'あり'), ('3', 'なし')),
                      new, minimum=1, snapshot=snapshot)
            catalog = new / 'data' / 'catalog.json'
            self.assertEqual(['1'], [entry['id'] for entry in json.loads(catalog.read_bytes())])
            packed = (new / 'data' / 'works' / '1.gz').read_bytes()
            self.assertEqual('本文。', json.loads(gzip.decompress(packed))['pages'][0]['text'])
            self.assertFalse((new / 'data' / 'works' / '2.gz').exists())
            with self.assertRaisesRegex(RuntimeError, 'minimum 10000'):
                build(source, catalogue(('1', 'なし')), new, previous=catalog)
            self.assertTrue(catalog.is_file())

    def test_missing_published_body_blocks_output_replacement(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = Source(None, None, root / 'raw', 0)
            out = root / 'dist'
            with patch.object(source, 'read', return_value=('html', HTML, URL)):
                build(source, catalogue(('1', 'なし')), out, minimum=1)
            previous = root / 'previous.json'
            previous.write_bytes((out / 'data' / 'catalog.json').read_bytes())
            with self.assertRaisesRegex(RuntimeError, '前回本文を再利用できません'):
                build(source, catalogue(('1', 'なし')), out, previous=previous, minimum=1)
            self.assertTrue((out / 'data' / 'works' / '1.gz').is_file())
