"""S06 · verify rendered output and the decision to publish, using only synthetic files."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import fitz
from scripts import pdf_toolkit as pdf


class PdfDelivery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name) / 'sample.pdf'
        self.out = self.src.with_name('copy.pdf')
        with fitz.open() as doc:
            for angle, lines in [(0, ['虚构受托人模拟蓝', '枫应予核对，保留这段说明。']),
                                 (90, ['Reference B only', 'Shared control']),
                                 (180, ['Reference C only', 'Shared control'])]:
                page = doc.new_page()
                for i, text in enumerate(lines):
                    page.insert_text((45, 120 + 18 * i), text, fontsize=12,
                                     fontname='helv' if text.isascii() else 'china-s')
                page.set_rotation(angle)
            doc.save(self.src)
        self.original = self.src.read_bytes()
        self.payload = dict(sourcePath=str(self.src), outputPath=str(self.out))
        self.area = dict(page=1, kind='area', note='框选',
                         rects=[dict(x=6, y=10, w=20, h=6)])

    def tearDown(self):
        self.assertEqual(self.src.read_bytes(), self.original)

    def merge(self, **options):
        return pdf.cmd_merge_bates(dict(self.payload, files=[dict(path=str(self.src))], **options))

    def test_numbered_continuation_has_physical_count(self):
        result = self.merge(startNumber=11, prefix='甲')
        self.assertEqual(result['totalPages'], 3)
        self.assertEqual(result['pageRanges'][0]['endPage'], 13)
        with fitz.open(self.out) as doc:
            for n, page in enumerate(doc, 11):
                self.assertIn(f'甲-{n:03d}', page.get_text())
                self.assertIn(f'第 {n} 页 / 本册共 3 页', page.get_text())

    def test_font_fallback_preserves_label_and_count(self):
        with patch.object(pdf, 'pick_cjk_font', return_value=None):
            self.assertTrue(self.merge(startNumber=11, prefix='证据')['ok'])
        with fitz.open(self.out) as doc:
            self.assertIn('证据-011', doc[0].get_text())
            self.assertIn('本册共 3 页', doc[0].get_text())

    def test_unstamped_ranges_still_start_at_requested_page(self):
        self.assertEqual(self.merge(startNumber=11, stampEnabled=False)['pageRanges'][0]['startPage'], 11)
        with fitz.open(self.out) as doc, fitz.open(self.src) as original:
            self.assertEqual([p.get_pixmap().digest for p in doc], [p.get_pixmap().digest for p in original])

    def test_page_range_cannot_overflow_desktop_counter(self):
        self.assertFalse(self.merge(startNumber=4294967295, stampEnabled=False)['ok'])
        self.assertFalse(self.out.exists())

    def test_custom_redaction_covers_wrapped_text(self):
        result = pdf.cmd_redact(dict(self.payload, customTerms=['模拟蓝枫']))
        self.assertFalse(result['blocked'])
        self.assertEqual(result['affectedPages'], [1])
        with fitz.open(self.out) as doc:
            text = doc[0].get_text()
            self.assertNotIn('模拟蓝', text)
            self.assertNotIn('枫', text)
            self.assertIn('虚构受托人', text)
            self.assertIn('应予核对', text)

    def test_custom_redaction_cannot_cross_table_rule(self):
        with fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((40, 100), 'Table row ABC')
            page.draw_line((25, 105), (180, 105))
            page.insert_text((40, 118), 'DEF separate row')
            src = self.src.with_name('rows.pdf')
            doc.save(src)
        result = pdf.cmd_redact(dict(self.payload, sourcePath=str(src), customTerms=['ABCDEF']))
        self.assertEqual(result['redactedCount'], 0)
        with fitz.open(self.out) as doc:
            self.assertIn('ABC', doc[0].get_text())
            self.assertIn('DEF', doc[0].get_text())

    def test_wrapped_residual_blocks_publication_if_removal_did_nothing(self):
        with patch.object(fitz.Page, 'apply_redactions', return_value=False):
            result = pdf.cmd_redact(dict(self.payload, customTerms=['模拟蓝枫']))
        self.assertTrue(result['blocked'])
        self.assertIn('第 1 页正文', result['residualLocations'])
        self.assertFalse(self.out.exists())

    def test_pending_redaction_must_not_apply_unrequested_changes(self):
        src = self.src.with_name('pending.pdf')
        with fitz.open(self.src) as doc:
            page = doc[1]
            page.add_redact_annot(page.search_for('Shared control')[0])
            doc.save(src)
        original = src.read_bytes()
        result = pdf.cmd_redact(dict(self.payload, sourcePath=str(src), customTerms=['Reference B']))
        self.assertFalse(result['ok'])
        self.assertIn('第 2 页', result['error'])
        self.assertFalse(self.out.exists())
        self.assertEqual(src.read_bytes(), original)

    def test_no_selected_redactions_cannot_publish_a_clean_copy(self):
        result = pdf.cmd_redact(dict(self.payload, redactPhone=False, redactBankCard=False,
                                     redactIdCard=False, customTerms=['  ']))
        self.assertFalse(result['ok'])
        self.assertFalse(self.out.exists())

    def test_missing_custom_term_warns_even_when_another_term_matches(self):
        result = pdf.cmd_redact(dict(self.payload, customTerms=['Reference B', 'NotPresent']))
        self.assertEqual(result['affectedPages'], [2])
        self.assertIn('未在正文', result['warning'])
        self.assertNotIn('NotPresent', result['warning'])

    def annotate(self, *items):
        return pdf.cmd_export_annotated(dict(self.payload, annotations=list(items)))

    def test_mirror_quote_recovered_only_on_its_own_page(self):
        result = self.annotate(self.area, dict(paraIndex=0, quote='Reference C', note='第三页批注'))
        self.assertEqual(result['writtenCount'], 2)
        with fitz.open(self.out) as doc:
            self.assertEqual([len(list(p.annots())) for p in doc], [1, 0, 1])
            page = doc[2]
            annot = next(page.annots())
            self.assertEqual(annot.info['content'], '第三页批注')
            self.assertTrue(annot.rect.intersects(page.search_for('Reference C')[0]))

    def test_ambiguous_quote_blocks_partial_annotation_export(self):
        result = self.annotate(self.area, dict(quote='Shared control', note='待定位'))
        self.assertFalse(result['ok'])
        self.assertFalse(self.out.exists())

    def test_known_page_disambiguates_repeated_text(self):
        result = self.annotate(dict(page=2, quote='Shared control', note='只批第二页'))
        self.assertEqual(result['writtenCount'], 1)
        with fitz.open(self.out) as doc:
            self.assertEqual([len(list(p.annots())) for p in doc], [0, 1, 0])

    def test_missing_quote_does_not_publish_unchanged_pdf(self):
        result = self.annotate(dict(quote='Excerpt no longer present', note='不存在'))
        self.assertFalse(result['ok'])
        self.assertFalse(self.out.exists())

    def test_invalid_page_blocks_partial_annotation_export(self):
        for page in (0, 4, -1, 1.5, None):
            with self.subTest(page=page):
                result = self.annotate(self.area, dict(self.area, page=page))
                self.assertFalse(result['ok'])
                self.assertFalse(self.out.exists())

    def test_invalid_box_is_not_moved_or_expanded(self):
        for change in [dict(w=0), dict(h=-2), dict(x=-10), dict(x=95), dict(y=105)]:
            with self.subTest(change=change):
                rect = dict(self.area['rects'][0], **change)
                result = self.annotate(dict(self.area, rects=[rect]))
                self.assertFalse(result['ok'])
                self.assertFalse(self.out.exists())

    def test_explicit_page_and_valid_boxes_still_export(self):
        result = self.annotate(self.area, dict(page=2, kind='text', note='详细说明',
                                              rects=[dict(x=12, y=10, w=12, h=2)]))
        self.assertEqual(result['writtenCount'], 2)
        with fitz.open(self.out) as doc:
            self.assertEqual([len(list(p.annots())) for p in doc], [1, 1, 0])
