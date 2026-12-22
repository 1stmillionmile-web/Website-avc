"""A bad Gemini answer must never lose funding headlines. Offline: feeds and Gemini are faked."""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai  # noqa: E402
import common as c  # noqa: E402
import run  # noqa: E402

GOOD = {"ids": [0], "startup": "Acmezo", "country": "India", "sector": "Other", "stage": "Seed",
        "amount": "$2 million", "investors": ["Foo"]}
SECOND = {**GOOD, "ids": [1], "startup": "Betaly", "amount": "$5 million"}


def answer(deals):
    return deals if isinstance(deals, str) else json.dumps({"deals": deals})


class LostDeals(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "raw").mkdir()
        self.replies = []  # what Gemini says, in order; the last one repeats
        self.calls = 0

        def post(*_a, **_k):
            text = self.replies[min(self.calls, len(self.replies) - 1)]
            self.calls += 1
            return {"candidates": [{"content": {"parts": [{"text": text}]}}]}

        def collect(sources, settings, now, skip):
            stamp = now.isoformat()
            rows = [("t1", "Acmezo raises $2 million seed round led by Foo"),
                    ("t2", "Betaly secures $5 million seed funding from Foo")]
            return ([{"id": i, "title": t, "url": f"https://example.com/{i}", "source": "Inc42", "publisher": "Inc42",
                      "group": "funding", "region": "india", "published": stamp, "snippet": ""} for i, t in rows],
                    {"Inc42": {"ok": True, "items": 2, "error": "", "at": stamp}})

        for p in (mock.patch.object(c, "DATA", self.dir), mock.patch.object(c, "RAW", self.dir / "raw"),
                  mock.patch.object(run, "collect", collect), mock.patch.object(ai, "_post", post),
                  mock.patch.object(ai, "_list_models", lambda key: []), mock.patch.object(c, "log", lambda m: None),
                  mock.patch.object(ai, "log", lambda m: None), mock.patch.dict(os.environ, {"GEMINI_API_KEY": "x"})):
            p.start()
            self.addCleanup(p.stop)

    def go(self, *replies):
        self.replies, self.calls = [answer(r) for r in replies], 0
        run.main([])
        return sorted(d["startup"] for d in c.load_json(self.dir / "deals.json", {"deals": []})["deals"])

    def state(self):
        return c.load_json(self.dir / "state.json", {})

    def test_normal_answer(self):
        self.assertEqual(self.go([GOOD, SECOND]), ["Acmezo", "Betaly"])
        self.assertEqual((self.calls, self.state()["pending"], self.state()["runs"][0]["errors"]), (1, [], []))

    def test_no_deals_is_a_valid_answer(self):
        self.assertEqual(self.go([]), [])
        self.assertEqual((self.calls, self.state()["pending"]), (1, []))

    def test_garbled_answer_uses_next_model(self):
        self.assertEqual(self.go('{"deals":[{"ids":[0]} , {"x":}', [GOOD, SECOND]), ["Acmezo", "Betaly"])

    def test_all_models_garbled_then_next_run_recovers(self):
        self.assertEqual(self.go('{"deals":[{"ids":[0]} , {"x":}'), [])
        self.assertEqual(len(self.state()["pending"]), 2)
        self.assertEqual(self.go([GOOD, SECOND]), ["Acmezo", "Betaly"])
        self.assertEqual(self.state()["pending"], [])

    def test_unreadable_entry_asked_again_at_once(self):
        for bad in ({**SECOND, "ids": None}, {**SECOND, "ids": []}, {**SECOND, "ids": [99]}, {"startup": "Betaly"}, None, "x"):
            with self.subTest(bad=bad):
                self.setUp()
                self.assertEqual(self.go([GOOD, bad], [GOOD, SECOND]), ["Acmezo", "Betaly"])
                self.assertEqual(self.state()["pending"], [])

    def test_unreadable_entry_recovers_next_run_without_duplicates(self):
        self.assertEqual(self.go([GOOD, {**SECOND, "ids": None}]), ["Acmezo"])
        self.assertEqual(len(self.state()["pending"]), 2)
        self.assertEqual(self.go([GOOD, SECOND]), ["Acmezo", "Betaly"])

    def test_wrong_shape_is_sent_again(self):
        self.assertEqual(self.go('["nothing"]', '{"deals": null}'), [])
        self.assertEqual(self.go([GOOD, SECOND]), ["Acmezo", "Betaly"])

    def test_gives_up_after_three_runs(self):
        for left in (2, 2, 0):
            self.go([GOOD, {**SECOND, "ids": None}])
            self.assertEqual(len(self.state()["pending"]), left)

    def test_crash_anywhere_keeps_the_headlines(self):
        for where in ("sort_items", "save_raw", "extract_deals", "merge_deals", "prune"):
            with self.subTest(where=where):
                self.setUp()
                with mock.patch.object(run, where, side_effect=RuntimeError("crash")), self.assertRaises(RuntimeError):
                    self.go([GOOD, SECOND])
                self.assertEqual(self.go([GOOD, SECOND]), ["Acmezo", "Betaly"])

    def test_headlines_older_than_the_window_leave_the_queue(self):
        old = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        c.save_json(self.dir / "state.json", {"runs": [], "sources": {}, "pending": [
            {"id": "old", "title": "Oldco raises $1 million seed", "url": "https://example.com/old", "source": "Inc42",
             "publisher": "Inc42", "group": "funding", "region": "india", "published": old, "snippet": ""}]})
        self.go('{"deals":[{"x":}')
        self.assertEqual(sorted(p["id"] for p in self.state()["pending"]), ["t1", "t2"])


if __name__ == "__main__":
    unittest.main()
