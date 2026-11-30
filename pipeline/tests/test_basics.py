"""Offline tests (no internet, no AI). Run from the ashawebsite folder:
    python -m unittest discover pipeline/tests -v
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import amounts  # noqa: E402
import common as c  # noqa: E402
import run  # noqa: E402


class Amounts(unittest.TestCase):
    def test_inr(self):
        self.assertEqual(amounts.to_inr_crore("₹100 Cr", 88, 102), 100.0)
        self.assertEqual(amounts.to_inr_crore("Rs 50 lakh", 88, 102), 0.5)
        self.assertEqual(amounts.to_inr_crore("INR 25 crore", 88, 102), 25.0)
        self.assertEqual(amounts.to_inr_crore("12 crore", 88, 102), 12.0)

    def test_foreign(self):
        self.assertEqual(amounts.to_inr_crore("$15M", 88, 102), 132.0)
        self.assertEqual(amounts.to_inr_crore("$1.2 billion", 88, 102), 10560.0)
        self.assertEqual(amounts.to_inr_crore("$500K", 88, 102), 4.4)
        self.assertEqual(amounts.to_inr_crore("€5M", 88, 102), 51.0)

    def test_ranges_and_gbp(self):
        self.assertEqual(amounts.to_inr_crore("$12-15 Mn", 88, 102), 105.6)
        self.assertEqual(amounts.to_inr_crore("Rs.110-Cr", 88, 102), 110.0)
        self.assertEqual(amounts.to_inr_crore("£500k", 88, 102, 112), 5.6)

    def test_empty(self):
        self.assertIsNone(amounts.to_inr_crore("", 88, 102))
        self.assertIsNone(amounts.to_inr_crore("Undisclosed", 88, 102))

    def test_amount_in_text(self):
        self.assertTrue(amounts.amount_in_text("₹100 Cr", "XYZ raises Rs 100 crore"))
        self.assertTrue(amounts.amount_in_text("$1.5M", "raises $1.5 Mn in seed"))
        self.assertFalse(amounts.amount_in_text("$15M", "raises $12 million"))


class Names(unittest.TestCase):
    def test_norm(self):
        self.assertEqual(c.norm("XEBO.ai"), c.norm("Xebo Technologies Pvt Ltd"))

    def test_same_story(self):
        self.assertTrue(c.same_story("Xebo raises ₹20 Cr in seed round led by Accel",
                                     "Xebo bags Rs 20 crore seed funding led by Accel"))
        self.assertFalse(c.same_story("Xebo raises ₹20 Cr seed", "Zepto raises $200M"))

    def test_publisher(self):
        self.assertEqual(c.split_publisher("Startup X raises $2M - Inc42"), ("Startup X raises $2M", "Inc42"))


class Sorting(unittest.TestCase):
    def setUp(self):
        cfg = c.load_json(c.CONFIG / "sectors.json", {})
        self.m = run.sector_matchers(cfg)

    def test_sectors(self):
        self.assertIn("Agriculture", run.tag_sectors("Agritech startup helps dairy farmers", self.m))
        self.assertIn("Financial Services", run.tag_sectors("MSME lending platform raises", self.m))
        self.assertEqual(run.tag_sectors("Cricket score today", self.m), [])

    def test_funding(self):
        self.assertTrue(run.is_funding("Healthtech startup raises ₹15 Cr in Series A"))
        self.assertFalse(run.is_funding("Company files DRHP for IPO, raises anchor money"))

    def test_merge(self):
        deals = [{"startup": "Xebo", "date": "2026-11-01", "investors": ["Accel"], "stage": "Seed",
                  "amount_inr_cr": 20.0, "sources": [{"name": "a", "url": "u1"}]}]
        new = [{"startup": "XEBO.ai", "date": "2026-11-05", "investors": ["Accel", "Blume"], "stage": "Seed",
                "amount_inr_cr": 20.0, "check": False, "sources": [{"name": "b", "url": "u2"}], "added": "x"}]
        self.assertEqual(run.merge_deals(deals, new, 30), 0)
        self.assertEqual(deals[0]["investors"], ["Accel", "Blume"])
        self.assertEqual(len(deals[0]["sources"]), 2)


if __name__ == "__main__":
    unittest.main()


class Window(unittest.TestCase):
    """14-day first-in-first-out window, tested in a temporary folder (real data untouched)."""

    def test_prune_keeps_14_days(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            data, raw = Path(tmp), Path(tmp) / "raw"
            raw.mkdir()
            old_data, old_raw = run.c.DATA, run.c.RAW
            run.c.DATA, run.c.RAW = data, raw
            try:
                for day in ("2026-11-16", "2026-11-17", "2026-11-30"):
                    c.save_json(raw / f"{day}.json", {"items": []})
                c.save_json(data / "deals.json", {"schema": 1, "deals": [
                    {"startup": "Old", "date": "2026-11-16"},
                    {"startup": "Edge", "date": "2026-11-17"},
                    {"startup": "New", "date": "2026-11-30"}]})
                c.save_json(data / "spotlight.json", {"spotlights": []})
                gone = run.prune("2026-11-30", 14)  # keeps 17 Nov to 30 Nov = 14 days
                self.assertEqual(gone, {"deals": 1, "raw_files": 1})
                left = [d["startup"] for d in c.load_json(data / "deals.json", {})["deals"]]
                self.assertEqual(left, ["Edge", "New"])
                self.assertEqual(sorted(p.stem for p in raw.glob("*.json")), ["2026-11-17", "2026-11-30"])
                self.assertFalse((data / "spotlight.json").exists())
            finally:
                run.c.DATA, run.c.RAW = old_data, old_raw

    def test_upsert_drops_old_items(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "news.json"
            c.save_json(path, {"items": [{"id": "a", "date": "2026-11-16", "title": "old story"},
                                         {"id": "b", "date": "2026-11-17", "title": "edge story"}]})
            run.upsert_list(path, [], 14, "2026-11-30")
            self.assertEqual([i["id"] for i in c.load_json(path, {})["items"]], ["b"])
