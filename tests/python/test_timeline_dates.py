import json
from pathlib import Path
import unittest
from scripts.docx_export import _normalize_timeline_events


class TimelineDates(unittest.TestCase):
    def test_rows_checked_by_the_interface_are_not_parsed_again(self):
        # ADR-005: the Word table must show the interface's decision.
        for date in ["二〇二六年二月二十八日", "2026年2月1日、2月28日", "日期待核", "签约次日"]:
            with self.subTest(date=date):
                rows = _normalize_timeline_events([{"date": date, "title": "虚构", "dateChecked": True}], "")
                self.assertEqual((rows[0]["date"], rows[0]["detail"]), (date, ""))

    def test_date_column_in_both_export_paths(self):
        samples = Path(__file__).resolve().parents[1] / "stability" / "calendar.json"
        data = json.loads(samples.read_text(encoding="utf-8"))
        for date in data["valid"] + data["invalid"]:
            expected = date if date in data["valid"] else "日期待核"
            for structured in [True, False]:
                with self.subTest(date=date, structured=structured):
                    events = [{'date': date, 'title': '虚构签收'}] if structured else None
                    rows = _normalize_timeline_events(events, date + ' 虚构签收')
                    self.assertEqual(rows[0]['date'], expected)
                    self.assertEqual(rows[0]['title'], '虚构签收')
                    if date != expected:
                        self.assertIn(date, rows[0]['detail'])

    def test_numeric_titles_do_not_become_days(self):
        for date in ['2026年3月', '2026年3月1日']:
            row = _normalize_timeline_events(None, date + ' — 100元到账')[0]
            self.assertEqual(row["date"], date)
            self.assertEqual(row["title"], "100元到账")

    def test_exported_span_does_not_infer_chronology_from_input_order(self):
        from tempfile import TemporaryDirectory
        from zipfile import ZipFile
        from xml.etree import ElementTree
        from scripts.docx_export import build_timeline_docx

        for dates, expected in [
            (["2026年2月1日", "2028-01-31", "2026年3月3日"], "2026年2月1日 至 2028-01-31"),
            (["2026年10月", "2026年2月"], "2026年2月 至 2026年10月"),
            (["2026年2月1日23:50至00:10", "2028年1月1日至次月29日", "2026年3月"], None),
            (["签约次日", "2027-01-01"], None),
        ]:
            with self.subTest(dates=dates), TemporaryDirectory() as root:
                file = str(Path(root) / "timeline.docx")
                rows = [{"date": date, "title": "虚构节点"} for date in dates]
                build_timeline_docx("示例", "", file, [], rows)
                with ZipFile(file) as doc:
                    body = ElementTree.fromstring(doc.read("word/document.xml"))
                subtitle = "".join(body.findall(".//{*}body/{*}p")[1].itertext())
                if expected:
                    self.assertIn(expected, subtitle)
                else:
                    self.assertNotIn("时间跨度", subtitle)
                order = ["".join(row.findall("{*}tc")[1].itertext()) for row in body.findall(".//{*}tr")[1:]]
                self.assertEqual(order, dates)

    def test_prose_range_does_not_consume_the_number_in_the_title(self):
        for title in ["12.50元到账", "1,000元到账", "3份合同签订", "100 元收款", "30日内付款",
                      "2026年度工作安排", "2人签字", "3.5万元到账", "50%首付款", "9时后付款"]:
            with self.subTest(title=title):
                rows = _normalize_timeline_events(None, "2026年2月1日 — " + title)
                self.assertEqual([(row["date"], row["title"]) for row in rows],
                                 [("2026年2月1日", title)])

    def test_range_with_numeric_endpoint_and_duration(self):
        for date, expected in [("2026年2月1日—28日", "2026年2月1日—28日"),
                               ("2026年2月1日—30日", "日期待核"),
                               ("2026年2月1日—02-28", "2026年2月1日—02-28"),
                               ("2026年2月1日—02-30", "日期待核")]:
            with self.subTest(date=date):
                row = _normalize_timeline_events(None, date + " 虚构签收")[0]
                self.assertEqual((row["date"], row["title"]), (expected, "虚构签收"))
        for label in ["2026年2月1日至30日内", "2026年2月1日至 30 日后"]:
            self.assertEqual(_normalize_timeline_events([{"date": label, "title": "期限"}], "")[0]["date"], label)

    def test_month_hour_and_signed_amount_are_separate_tokens(self):
        for date in ["2026年3月", "2026年3月1日", "2026年3月1日9时", "2026年3月1日9时半"]:
            for text in ["100元到账", "12.50元到账", "-100元退款", "3份合同签订", "1,000元到账"]:
                for sep in [" ", " — "]:
                    with self.subTest(date=date, text=text, separator=sep):
                        rows = _normalize_timeline_events(None, date + sep + text)
                        self.assertEqual([(r["date"], r["title"]) for r in rows], [(date, text)])
