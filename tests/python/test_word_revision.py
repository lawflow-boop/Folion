"""S06: read both views of a synthetic Word revision without using the writer."""
import fcntl
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from scripts import docx_redline as red


class WordRevision(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.doc = Path(tmp.name) / "工作稿.docx"
        self.create('<w:r><w:t>原文</w:t></w:r>')

    def create(self, body, settings='<w:trackRevisions w:val="false"/>'):
        with ZipFile(self.doc, 'w') as z:
            z.writestr('word/document.xml',
                       f'<w:document xmlns:w="{red.W_NS}"><w:body><w:p>{body}</w:p>'
                       '<w:p><w:r><w:t>控制段</w:t></w:r></w:p></w:body></w:document>')
            z.writestr('word/settings.xml', f'<w:settings xmlns:w="{red.W_NS}">{settings}</w:settings>')
            z.writestr('word/other.xml', '<untouched/>')

    def apply(self, text):
        result = red.apply_docx_redlines(str(self.doc), [dict(index=0, newText=text)])
        self.assertEqual(result['status'], 'ok', result)
        self.assertEqual(result['changedCount'], 1)
        with ZipFile(result['savedPath']) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(z.read('word/other.xml'), b'<untouched/>')
            return ET.fromstring(z.read('word/document.xml')).find('.//{*}p')

    def view(self, p, accept):
        def walk(node):
            tag = node.tag.split('}')[-1]
            if tag == ('del' if accept else 'ins'):
                return ''
            if tag in ('t', 'delText'):
                return node.text or ''
            if tag in ('tab', 'br', 'cr'):
                return '\t' if tag == 'tab' else '\n'
            return ''.join(walk(child) for child in node)
        return walk(p)

    def reject_batch(self, edits):
        before = self.doc.read_bytes()
        result = red.apply_docx_redlines(str(self.doc), edits)
        self.assertEqual(result['status'], 'error', result)
        self.assertEqual(self.doc.read_bytes(), before)

    def test_missing_paragraph_cannot_publish_partial_batch(self):
        self.reject_batch([dict(index=1, newText='改'), dict(index=2, newText='越界')])

    def test_duplicate_index_cannot_discard_an_edit(self):
        self.reject_batch([dict(index=0, newText='甲'), dict(index=0, newText='乙')])

    def test_malformed_edits_cannot_change_intended_paragraph(self):
        for idx, text in [(0.5, '甲'), (True, '乙'), ('0', '甲'), (0, None)]:
            with self.subTest(index=idx, text=text):
                self.create('<w:r><w:t>原文</w:t></w:r>')
                self.reject_batch([dict(index=idx, newText=text)])

    def test_existing_controls_are_visible_inside_insertions_and_links(self):
        self.create('<w:ins w:id="5"><w:r><w:t>甲</w:t><w:tab/></w:r></w:ins>'
                    '<w:hyperlink><w:r><w:t>乙</w:t><w:br/><w:t>丙</w:t></w:r></w:hyperlink>')
        self.assertEqual(red.read_docx_paragraphs(str(self.doc))['paragraphs'][0]['text'], '甲\t乙\n丙')

    def test_visible_nested_runs_keep_their_position(self):
        self.create('<w:hyperlink><w:ins w:id="5"><w:r><w:t>甲</w:t></w:r></w:ins></w:hyperlink>'
                    '<w:sdt><w:sdtContent><w:r><w:t>乙</w:t></w:r></w:sdtContent></w:sdt>'
                    '<w:del w:id="7"><w:r><w:delText>删</w:delText></w:r></w:del>'
                    '<w:r><w:t>丙</w:t></w:r>')
        self.assertEqual(red.read_docx_paragraphs(str(self.doc))['paragraphs'][0]['text'], '甲乙丙')
        p = self.apply('甲乙丁')
        self.assertEqual(len(list(p.iter(red.W+'hyperlink'))), 1)
        self.assertEqual(self.view(p, True), '甲乙丁')

    def test_new_tabs_and_breaks_are_word_elements(self):
        p = self.apply('原文\t附件\r\n说明')
        self.assertEqual(len(list(p.iter(red.W+'tab'))), 1)
        self.assertEqual(len(list(p.iter(red.W+'br'))), 1)
        self.assertEqual(self.view(p, False), '原文')
        self.assertEqual(self.view(p, True), '原文\t附件\n说明')
        self.assertEqual(red.read_docx_paragraphs(str(self.doc))['paragraphs'][0]['text'], '原文\t附件\n说明')

    def test_edit_next_to_tab_preserves_run_style_and_both_views(self):
        self.create('<w:r><w:rPr><w:b/></w:rPr><w:t>甲</w:t><w:tab/><w:t>乙</w:t></w:r>')
        p = self.apply('甲\t丙')
        self.assertEqual(self.view(p, False), '甲\t乙')
        self.assertEqual(self.view(p, True), '甲\t丙')
        self.assertIsNotNone(p.find('.//{*}ins/{*}r/{*}rPr/{*}b'))

    def test_explicitly_disabled_tracking_is_enabled(self):
        self.apply('新文')
        with ZipFile(self.doc) as z:
            controls = ET.fromstring(z.read('word/settings.xml')).findall(red.W+'trackRevisions')
            self.assertEqual(len(controls), 1)
            self.assertIn(controls[0].get(red.W+'val', '1'), ('1', 'true', 'on'))

    def test_long_repetitive_text_only_marks_changed_digit(self):
        left, right = '合同约定' * 51, '合同约定' * 60
        self.create(f'<w:r><w:t>{left}1{right}</w:t></w:r>')
        p = self.apply(left + '2' + right)
        self.assertEqual(''.join(n.text for n in p.iter(red.W+'delText')), '1')
        self.assertEqual(''.join(n.text for n in p.findall('.//{*}ins//{*}t')), '2')

    def test_change_during_rewrite_preserves_external_version(self):
        original = red._serialize_part
        external = []
        def update(root, raw):
            if not external:
                self.create('<w:r><w:t>另一个窗口刚保存</w:t></w:r>')
                external.append(self.doc.read_bytes())
            return original(root, raw)
        with patch.object(red, '_serialize_part', side_effect=update):
            result = red.apply_docx_redlines(str(self.doc), [dict(index=0, newText='旧编辑')])
        self.assertEqual(result['status'], 'error')
        self.assertEqual(self.doc.read_bytes(), external[0])

    def test_same_paragraph_different_file_version_is_rejected(self):
        version = red.read_docx_paragraphs(str(self.doc))['paragraphs'][0]['sourceVersion']
        self.create('<w:r><w:rPr><w:i/></w:rPr><w:t>原文</w:t></w:r>')
        before = self.doc.read_bytes()
        result = red.apply_docx_redlines(str(self.doc), [dict(index=0, newText='过期编辑')],
                                         expected_version=version)
        self.assertEqual(result['status'], 'error')
        self.assertEqual(self.doc.read_bytes(), before)

    def test_busy_document_is_not_replaced(self):
        with self.doc.open('rb') as other_writer:
            fcntl.flock(other_writer, fcntl.LOCK_EX)
            self.reject_batch([dict(index=0, newText='未取得写锁')])

    def test_unchanged_input_keeps_original_package(self):
        before = self.doc.read_bytes()
        result = red.apply_docx_redlines(str(self.doc), [dict(index=0, newText='原文')])
        self.assertEqual(result['changedCount'], 0)
        self.assertEqual(self.doc.read_bytes(), before)

    def test_protected_existing_revision_cannot_be_replaced(self):
        self.create('<w:ins w:id="23"><w:r><w:t>历史意见</w:t></w:r></w:ins>')
        self.reject_batch([dict(index=0, newText='改写')])

    def test_plain_styled_edit(self):
        self.create('<w:r><w:rPr><w:i/></w:rPr><w:t>甲乙丙</w:t></w:r>')
        p = self.apply('甲戊丙')
        self.assertEqual(self.view(p, False), '甲乙丙')
        self.assertEqual(self.view(p, True), '甲戊丙')
        self.assertIsNotNone(p.find('.//{*}ins/{*}r/{*}rPr/{*}i'))
