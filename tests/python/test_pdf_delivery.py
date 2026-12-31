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

    def test_zero_page_source_never_mints_an_inverted_range(self):
        empty = self.src.with_name('empty.pdf')
        empty.write_bytes(
            b'%PDF-1.4\n'
            b'1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
            b'2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n'
            b'trailer<</Root 1 0 R>>\n%%EOF\n'
        )
        with fitz.open(empty) as doc:
            self.assertEqual(len(doc), 0)
        result = pdf.cmd_merge_bates(dict(
            self.payload,
            files=[dict(path=str(self.src)), dict(path=str(empty), fileName='empty.pdf')],
        ))
        self.assertFalse(result['ok'])
        self.assertFalse(self.out.exists())

    def redact_lines(self, lines, font=None, **options):
        src = self.src.with_name('numbers.pdf')
        with fitz.open() as doc:
            page = doc.new_page()
            for i, text in enumerate(lines):
                page.insert_text((40, 80 + i * 40), text, fontname='sample' if font else 'helv',
                                 fontfile=font)
            doc.save(src)
        before = src.read_bytes()
        result = pdf.cmd_redact(dict(self.payload, sourcePath=str(src), **options))
        self.assertEqual(src.read_bytes(), before)
        return result

    def test_embedded_arial_number_groups(self):
        font = '/System/Library/Fonts/Supplemental/Arial.ttf'
        if not Path(font).exists():
            self.skipTest('Requires macOS Arial')
        result = self.redact_lines(['Mobile: 138 0000 0000', 'ID: 110101 19900101 123X',
                                    'Card: 6222 0000 0000 0000', 'Mobile: 13900000000',
                                    'Mobile: 137-0000-0000', 'Control: 42'], font)
        self.assertFalse(result['blocked'])
        self.assertEqual(result['redactedCount'], 5)
        with fitz.open(self.out) as doc:
            text = doc[0].get_text()
            self.assertEqual(''.join(c for c in text if c.isdigit()), '42')
            self.assertNotIn('X', text)

    def test_number_separators_preserve_offsets_and_column_barriers(self):
        for sep in '\xa0\u2009\u202f\u2007\u2010\u2011\xad\u200b':
            for groups in [('138', '0000', '0000'), ('110101', '19900101', '123X'),
                           ('6222', '0000', '0000', '0000')]:
                number = sep.join(groups)
                self.assertEqual(pdf._find_sensitive_spans_in_string(
                    '字段：' + number, True, True, True, []), [(3, 3 + len(number))])
        self.assertEqual(pdf._normalize_digits('138\x1f00000000'), '138\x1f00000000')

    def test_overlapping_number_rules_count_each_occurrence_once(self):
        result = self.redact_lines(['ID: 11010119900101123X', 'ID: 110101199001011230'])
        self.assertEqual(result['redactedCount'], 2)
        with fitz.open(self.out) as doc:
            self.assertNotRegex(doc[0].get_text(), r'[\dX]')

    def test_duplicate_custom_and_auto_hits_count_once(self):
        result = self.redact_lines(['Mobile: 13800000000', 'Mobile: 13800000000'],
                                   customTerms=['13800000000'])
        self.assertEqual(result['redactedCount'], 2)

    def test_long_reference_and_two_distinct_phones(self):
        result = self.redact_lines(['Ref: 123456789012345678901234',
                                    'Mobile: 13800000000 13900000000'])
        self.assertEqual(result['redactedCount'], 2)
        with fitz.open(self.out) as doc:
            text = doc[0].get_text()
            self.assertIn('123456789012345678901234', text)
            self.assertNotIn('13800000000', text)
            self.assertNotIn('13900000000', text)

    def test_adjacent_numbers_never_leave_a_card_suffix(self):
        result = self.redact_lines(['Contact: 13800000000 6222 0000 0000 1234',
                                    'Cards: 6222 0000 0000 2345 6222 0000 0000 3456',
                                    'Contact: 6222 0000 0000 4567 13900000000'])
        self.assertEqual(result['redactedCount'], 6)
        self.assertFalse(result['blocked'])
        with fitz.open(self.out) as doc:
            self.assertNotRegex(doc[0].get_text(), r'\d')

    def test_grouped_mobiles_are_not_partial_cards(self):
        for text in ['13800000000 139 0000 0000', '138 0000 0000 139 0000 0000',
                     '138 0000 0000 13900000000', '138-0000-0000\xa013900000000']:
            self.assertEqual(pdf._redact_plain_string(text, False, True, False, []), (text, 0))
            self.assertEqual(pdf._redact_plain_string(text, False, True, True, [])[1], 2)
        result = self.redact_lines(['Mobile: 13800000000 139 0000 0000'], redactPhone=False)
        self.assertEqual(result['redactedCount'], 0)
        with fitz.open(self.out) as doc:
            self.assertIn('13800000000 139 0000 0000', doc[0].get_text())

    def test_unknown_glyph_inside_possible_number_blocks_publication(self):
        extract = pdf._extract_page_char_map
        def missing_glyph(page):
            text, rects, ctx = extract(page)
            return text.replace('?', '\x00'), rects, ctx
        with patch.object(pdf, '_extract_page_char_map', missing_glyph):
            result = self.redact_lines(['Mobile: 138?0000?0000'])
        self.assertTrue(result['blocked'])
        self.assertFalse(self.out.exists())
        self.assertIn('第 1 页', result['warning'])

    def test_body_and_attachment_failures_are_both_reported(self):
        src = self.src.with_name('mixed.pdf')
        with fitz.open(self.src) as doc:
            doc.embfile_add('sample.txt', '138\u202f0000\u202f0000'.encode())
            doc.save(src)
        with patch.object(fitz.Page, 'apply_redactions', return_value=False):
            result = pdf.cmd_redact(dict(self.payload, sourcePath=str(src), customTerms=['模拟蓝枫']))
        self.assertTrue(result['blocked'])
        self.assertIn('第 1 页正文', result['warning'])
        self.assertIn('sample.txt', result['warning'])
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
