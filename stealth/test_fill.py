"""Offline tests for fill.py.  python -m unittest discover stealth -v"""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fill  # noqa: E402

# Shape of a harvestapi/linkedin-profile-scraper item (synthetic values).
HARVEST = {
    "publicIdentifier": "asha-test",
    "linkedinUrl": "https://www.linkedin.com/in/asha-test",
    "firstName": "Asha", "lastName": "Test",
    "headline": "Building something new | ex-PwC",
    "about": "I build tools for small factories. Before this I led product at PwC India for six years.",
    "connectionsCount": 812, "followerCount": 900,
    "location": {"linkedinText": "Bengaluru, Karnataka, India"},
    "experience": [
        {"companyName": "Stealth Startup", "position": "Co-Founder",
         "startDate": {"month": "Mar", "year": 2026, "text": "Mar 2026"}, "endDate": {"text": "Present"}, "duration": "9 mos"},
        {"companyName": "PwC", "position": "Product Manager",
         "startDate": {"text": "Jan 2020"}, "endDate": {"text": "Feb 2026", "year": 2026}, "duration": "6 yrs 2 mos"},
        {"companyName": "Infosys", "position": "Analyst", "startDate": {"text": "2017"}, "endDate": {"text": "2019"}},
        {"companyName": "Old Co", "position": "Intern"},
    ],
    "education": [{"schoolName": "IIT Bombay", "degree": "B.Tech", "fieldOfStudy": "Mechanical",
                   "endDate": {"year": 2017, "text": "2017"}}],
}

# Shape of an up2data item (different field names), to show the mapper copes.
UP2DATA = {
    "full_name": "Ravi Example", "headline": "Engineer", "connections_count": 30,
    "positions": [{"title": "Software Engineer", "company": "Stealth", "started_at": "2025-06", "ended_at": None}],
    "education": [{"school": "NIT Trichy", "degree": "BE"}],
}


class MapTests(unittest.TestCase):
    def test_harvest_profile(self):
        p = fill.map_profile(HARVEST, "https://www.linkedin.com/in/asha-test")
        self.assertEqual(p["name"], "Asha Test")
        self.assertEqual(p["connections"], 812)
        self.assertEqual(p["location"], "Bengaluru, Karnataka, India")
        self.assertEqual(len(p["experience"]), 3)  # last 3 only
        self.assertEqual(p["experience"][0], "Stealth Startup (Co-Founder, Mar 2026 - Present · 9 mos)")
        self.assertEqual(p["experience"][1], "PwC (Product Manager, Jan 2020 - Feb 2026 · 6 yrs 2 mos)")
        self.assertEqual(p["education"], ["IIT Bombay - B.Tech, Mechanical (2017)"])
        self.assertEqual(p["last_role"], "Co-Founder, Stealth Startup")
        self.assertEqual(p["hints"], [])
        self.assertEqual(p["about_short"], "I build tools for small factories.")

    def test_other_actor_and_hints(self):
        p = fill.map_profile(UP2DATA, "https://www.linkedin.com/in/ravi")
        self.assertEqual(p["name"], "Ravi Example")
        self.assertEqual(p["experience"], ["Stealth (Software Engineer, Jun 2025 - Present)"])
        self.assertEqual(p["education"], ["NIT Trichy - BE"])
        self.assertEqual(p["hints"], ["No previous company", "Under 50 connections", "Non-senior role"])

    def test_urls(self):
        self.assertEqual(fill.linkedin_url("see linkedin.com/in/abc-12/?utm=x and more"), "https://www.linkedin.com/in/abc-12")
        self.assertIsNone(fill.linkedin_url("https://www.linkedin.com/company/foo"))
        self.assertIsNone(fill.linkedin_url(None))
        got = fill.match_items([HARVEST], ["https://www.linkedin.com/in/Asha-Test", "https://www.linkedin.com/in/other"])
        self.assertEqual(list(got), ["https://www.linkedin.com/in/Asha-Test"])

    def test_input_template(self):
        got = fill.build_input(fill.DEFAULT_CONFIG["actor_input"], ["u1"])
        self.assertEqual(got, {"profileScraperMode": "Profile details no email ($4 per 1k)", "queries": ["u1"]})


class RunTests(unittest.TestCase):
    def make_repo(self, tmp: Path):
        (tmp / "sheets" / "s1").mkdir(parents=True)
        (tmp / "config.json").write_text(json.dumps({"per_day": 2, "per_run": 1}))
        (tmp / "sheets" / "index.json").write_text(json.dumps({"sheets": [{"id": "s1", "name": "Test"}]}))
        rows = {"headers": ["Name", "LinkedIn"], "name_col": 0, "linkedin_col": 1, "rows": [
            {"r": 3, "cells": ["No link", ""]},
            {"r": 4, "cells": ["Asha", "https://linkedin.com/in/asha-test"]},
            {"r": 5, "cells": ["Gone", "https://www.linkedin.com/in/gone-person"]},
        ]}
        (tmp / "sheets" / "s1" / "rows.json").write_text(json.dumps(rows))

    def run_main(self, tmp, **patch):
        with mock.patch.object(fill, "run_actor", **patch), \
             mock.patch.dict("os.environ", {"APIFY_TOKEN": "x", "GEMINI_API_KEY": ""}), \
             mock.patch.object(sys, "argv", ["fill.py", "--data", str(tmp), "--no-wait"]):
            fill.main()

    def profiles(self, tmp):
        return json.loads((tmp / "sheets" / "s1" / "profiles.json").read_text(encoding="utf-8"))["profiles"]

    def test_daily_flow(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, return_value=[HARVEST])
            prof = self.profiles(tmp)
            self.assertEqual(prof["4"]["status"], "ok")
            self.assertNotIn("about_raw", prof["4"])
            self.run_main(tmp, return_value=[])  # next row; actor returns nothing
            self.assertEqual(self.profiles(tmp)["5"]["status"], "not_found")
            state = json.loads((tmp / "state.json").read_text())
            self.assertEqual(state["done_today"], 2)
            self.assertEqual(state["queue_left"], 0)
            self.run_main(tmp, side_effect=AssertionError("must not call Apify"))  # cap of 2 reached
            self.assertIn("Daily limit", json.loads((tmp / "state.json").read_text())["runs"][0]["note"])

    def test_temporary_error_is_retried_another_day(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, side_effect=fill.FetchError("busy"))
            prof = self.profiles(tmp)
            self.assertEqual(prof["4"]["status"], "error")
            today = prof["4"]["tried_on"]
            self.assertEqual([r for _, r, _ in fill.queue(tmp, fill.DEFAULT_CONFIG, today)], [5])
            self.assertEqual([r for _, r, _ in fill.queue(tmp, fill.DEFAULT_CONFIG, "2099-01-01")], [4, 5])

    def test_monthly_limit(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            (tmp / "config.json").write_text(json.dumps({"per_day": 5, "per_run": 3, "per_month": 1}))
            self.run_main(tmp, return_value=[HARVEST])
            self.assertEqual(json.loads((tmp / "state.json").read_text())["done_month"], 1)
            self.assertEqual(list(self.profiles(tmp)), ["4"])  # only 1 despite per_run 3
            self.run_main(tmp, side_effect=AssertionError("must not call Apify"))
            self.assertIn("Monthly limit", json.loads((tmp / "state.json").read_text())["runs"][0]["note"])

    def test_fill_filter(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            path = tmp / "sheets" / "s1" / "rows.json"
            rows = json.loads(path.read_text())
            rows["fill_filter"] = {"col": 0, "value": "gone"}
            path.write_text(json.dumps(rows))
            self.assertEqual([r for _, r, _ in fill.queue(tmp, fill.DEFAULT_CONFIG, "2099-01-01")], [5])

    def test_bad_token_leaves_rows_alone(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, side_effect=fill.StopRun("token refused"))
            self.assertFalse((tmp / "sheets" / "s1" / "profiles.json").exists())
            self.assertIn("token", json.loads((tmp / "state.json").read_text())["last_error"]["message"])


if __name__ == "__main__":
    unittest.main()
