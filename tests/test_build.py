import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from build import BookParser, decode, legacy_html_parts, rights, sentences
from sources import text_parts


class BuildTests(unittest.TestCase):
    def test_closing_marks_and_unterminated_tail(self):
        source = '「『本文。』」\n次、次……！？。\n末尾'
        pages = sentences([{'text': source}])
        self.assertEqual(['「『本文。』」', '\n次、次……！？。', '\n末尾'], [p['text'] for p in pages])
        self.assertEqual(source, ''.join(p['text'] for p in pages))

    def test_verse_keeps_stanza(self):
        self.assertEqual(2, len(sentences([{'text':'一行\n二行\n\n三行'}])))

    def test_xhtml_ruby_metadata_and_untrusted_tags(self):
        parser = BookParser()
        parser.feed('<div class="main_text"><h3>序</h3><ruby><rb>舊字</rb><rp>（</rp><rt>きゅうじ</rt><rp>）</rp></ruby>。<script>bad()</script><img src="gaiji.png" alt="外字" /><br /><em>傍点</em></div><div class="bibliographical_information">入力：甲</div>')
        pages = sentences(parser.tokens)
        self.assertIn({'text':'舊字','ruby':'きゅうじ'},pages[0]['parts'])
        self.assertNotIn('bad()', ''.join(p['text'] for p in pages))
        self.assertIn('〔外字〕',pages[1]['text'])
        self.assertEqual('入力：甲', ''.join(parser.metadata))

    def test_text_readings_and_gaiji(self):
        tokens, metadata, notes = text_parts('題名\n著者\n\n｜初春《はつはる》。※［＃未解決の外字］\n\n底本：原本')
        self.assertIn({'text':'初春','ruby':'はつはる'},tokens)
        self.assertEqual('底本：原本',metadata)
        self.assertEqual('未解決の外字',notes[0]['description'])
        self.assertEqual('舊字',decode('舊字'.encode('cp932')))

    def test_resolved_gaiji_keeps_its_ruby(self):
        tokens, _, notes = text_parts('題\n著\n\n※［＃「目＋匡」、第3水準1-88-81］《まぶた》。')
        self.assertIn({'text':'眶','ruby':'まぶた'},tokens)
        self.assertEqual([],notes)
        parser = BookParser()
        parser.feed('<div class="main_text"><ruby><rb><img alt="※(「目＋匡」、第3水準1-88-81)" class="gaiji" /></rb><rt>まぶた</rt></ruby>。</div>')
        self.assertIn({'text':'眶','ruby':'まぶた'},parser.tokens)

    def test_legacy_html_keeps_chapter_and_separates_colophon(self):
        html = '<BODY><H2>著者</H2><H1>作品</H1><H3>序</H3><P>旧字《きゅうじ》。<BR>二行目。<BR>底本：原本</P></BODY>'
        tokens, metadata, _ = legacy_html_parts(html)
        self.assertIn({'text':'旧字','ruby':'きゅうじ'},tokens)
        self.assertIn('序',''.join(token['text'] for token in tokens))
        self.assertNotIn('底本',''.join(token['text'] for token in tokens))
        self.assertTrue(metadata.startswith('底本：原本'))

    def test_title_only_work_uses_its_actual_text(self):
        tokens, _, _ = text_parts('表題\n――副題――\n著者\n\n［＃この作品は表題と副題のみで、本文はありません。］\n\n底本：原本')
        self.assertEqual([{'text':'表題\n――副題――'}],tokens)

    def test_copyright_roles(self):
        author = {'作品著作権フラグ':'なし','人物著作権フラグ':'なし','人物ID':'1','役割フラグ':'著者'}
        translator = {**author,'人物ID':'2','役割フラグ':'翻訳者'}
        self.assertIsNone(rights([author,translator]))
        self.assertIsNotNone(rights([author,{**translator,'人物著作権フラグ':'あり'}]))
        self.assertIsNotNone(rights([author,{**translator,'作品著作権フラグ':'あり'}]))
        self.assertIsNotNone(rights([{**author,'作品著作権フラグ':''}]))
        self.assertIsNotNone(rights([translator]))
