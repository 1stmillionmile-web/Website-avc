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
        self.assertEqual(len(p["experience"]), 3)  # last 3 on the card
        self.assertEqual(p["experience_more"], ["Old Co (Intern)"])  # the rest behind "Show more"
        self.assertEqual(p["experience"][0], "Stealth Startup (Co-Founder, Mar 2026 - Present · 9 mos)")
        self.assertEqual(p["experience"][1], "PwC (Product Manager, Jan 2020 - Feb 2026 · 6 yrs 2 mos)")
        self.assertEqual(p["education"], ["IIT Bombay - B.Tech, Mechanical (2017)"])
        self.assertEqual(p["last_role"], "Co-Founder, Stealth Startup")
        self.assertEqual(p["hints"], [])
        self.assertEqual(p["about_short"], "I build tools for small factories.")
        self.assertFalse(p["student"])
        self.assertGreater(p["years_exp"], 8)  # first real job 2017 (the 2016-less intern row is ignored)

    def test_years_skip_internships_and_spot_students(self):
        exps = [{"company": "X", "title": "Software Intern", "start": "Jun 2010", "end": "", "duration": ""},
                {"company": "Y", "title": "Engineer", "start": "Jan 2022", "end": "Present", "duration": ""}]
        years, student = fill.work_years(exps, [{"school": "IIT", "degree": "", "field": "", "year": "2099"}])
        self.assertTrue(student)
        self.assertLess(years, 6)  # counted from 2022, not the 2010 internship
        self.assertEqual(fill.work_years([], []), (None, False))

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


CYCLE = {"start": "2026-12-03", "end": "2027-01-03", "used_usd": 0.0, "limit_usd": 5.0}


def items_for(urls):
    """Fake actor: returns HARVEST for asha-test, nothing for anyone else."""
    return [dict(HARVEST)] if any("asha-test" in u for u in urls) else []


class RunTests(unittest.TestCase):
    def make_repo(self, tmp: Path, cfg=None):
        (tmp / "sheets" / "s1").mkdir(parents=True)
        (tmp / "config.json").write_text(json.dumps(cfg or {"per_month": 199, "batch_size": 25}))
        (tmp / "sheets" / "index.json").write_text(json.dumps({"sheets": [{"id": "s1", "name": "Test"}]}))
        rows = {"headers": ["Name", "LinkedIn"], "name_col": 0, "linkedin_col": 1, "rows": [
            {"r": 3, "cells": ["No link", ""]},
            {"r": 4, "cells": ["Asha", "https://linkedin.com/in/asha-test"]},
            {"r": 5, "cells": ["Gone", "https://www.linkedin.com/in/gone-person"]},
            {"r": 6, "cells": ["Third", "https://www.linkedin.com/in/third-person"]},
        ]}
        (tmp / "sheets" / "s1" / "rows.json").write_text(json.dumps(rows))

    def run_main(self, tmp, actor=None, cycle=CYCLE, count=0):
        actor = actor or (lambda cfg, urls, token: (items_for(urls), True))
        argv = ["fill.py", "--data", str(tmp)] + (["--count", str(count)] if count else [])
        with mock.patch.object(fill, "run_actor", side_effect=actor),              mock.patch.object(fill, "apify_cycle", return_value=cycle),              mock.patch.dict("os.environ", {"APIFY_TOKEN": "x", "GEMINI_API_KEY": ""}),              mock.patch.object(sys, "argv", argv):
            fill.main()

    def profiles(self, tmp):
        return json.loads((tmp / "sheets" / "s1" / "profiles.json").read_text(encoding="utf-8"))["profiles"]

    def state(self, tmp):
        return json.loads((tmp / "state.json").read_text(encoding="utf-8"))

    def test_monthly_batch_from_the_top(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp, {"per_month": 2, "batch_size": 1})
            calls = []
            self.run_main(tmp, actor=lambda cfg, urls, token: (calls.append(urls) or (items_for(urls), True)))
            self.assertEqual(len(calls), 2)  # batch_size 1 -> two Apify runs
            prof = self.profiles(tmp)
            self.assertEqual(sorted(prof), ["4", "5"])  # top 2 rows with links; row 6 waits
            self.assertEqual(prof["4"]["status"], "ok")
            self.assertEqual(prof["5"]["status"], "not_found")
            self.assertEqual(prof["4"]["batch"], "2026-12-03")
            self.assertNotIn("about_raw", prof["4"])
            st = self.state(tmp)
            self.assertEqual((st["month"], st["done_month"], st["queue_left"]), ("2026-12-03", 2, 1))
            self.run_main(tmp, actor=lambda *a: self.fail("must not call Apify this cycle"))
            self.assertIn("batch is done", self.state(tmp)["runs"][0]["note"])
            self.assertIn("2027-01-03", self.state(tmp)["runs"][0]["note"])
            renewed = dict(CYCLE, start="2027-01-03", end="2027-02-03")
            self.run_main(tmp, cycle=renewed)  # Apify renewed: next batch starts at once
            self.assertEqual(self.profiles(tmp)["6"]["batch"], "2027-01-03")
            self.assertEqual(self.state(tmp)["done_month"], 1)

    def test_credit_left_limits_the_batch(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, cycle=dict(CYCLE, used_usd=4.974))  # $0.006 left after margin -> 1 profile
            self.assertEqual(list(self.profiles(tmp)), ["4"])

    def test_manual_count(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, count=1)
            self.assertEqual(list(self.profiles(tmp)), ["4"])

    def run_fc(self, tmp, answers, credits=900, apify=None):
        """Firecrawl first, Apify second. answers: url-slug -> raw Firecrawl response (or an exception)."""
        cfg = json.loads((tmp / "config.json").read_text())
        cfg["providers"] = ["firecrawl", "apify"]
        cfg.setdefault("firecrawl", {"per_day": 2})
        (tmp / "config.json").write_text(json.dumps(cfg))
        def fake(url, key, body=None, timeout=120):
            if body is None:
                return {"data": {"remainingCredits": credits}}
            a = answers(body["alexandria"]["options"]["person_linkedin_url"])
            if isinstance(a, Exception):
                raise a
            return a
        apify = apify or (lambda *a: self.fail("Apify must not be used"))
        with mock.patch.object(fill, "fc_request", side_effect=fake), \
             mock.patch.object(fill, "run_actor", side_effect=apify), \
             mock.patch.object(fill, "apify_cycle", return_value=CYCLE), \
             mock.patch.dict("os.environ", {"APIFY_TOKEN": "x", "FIRECRAWL_KEY": "fc-x", "GEMINI_API_KEY": ""}), \
             mock.patch.object(fill.time, "sleep", side_effect=self.slept.append),              mock.patch.object(sys, "argv", ["fill.py", "--data", str(tmp)]):
            fill.main()

    slept = []

    FC_PERSON = {"success": True, "data": {"alexandria": [{"provider": "blitzapi", "data": {"found": True, "person": {
        "full_name": "Asha Test", "headline": "Founder", "connections_count": 700, "about_me": "Building tools. More.",
        "location": {"city": "Pune", "state_code": None, "country_code": "IN"},
        "experiences": [{"company_name": "Stealth", "job_title": "Founder", "job_start_date": "2026-03-01", "job_end_date": None,
                         "job_is_current": True, "job_duration_months": 9},
                        {"company_name": "PwC", "job_title": "Manager", "job_start_date": "2018-01-01",
                         "job_end_date": "2026-02-01", "job_is_current": False, "job_duration_months": 98}],
        "education": [{"school_name": "IIT Bombay", "degree": "B.Tech", "start_date": "2013-07-01", "end_date": "2017-05-01"}]}}}]}}
    FC_MISS = {"success": True, "data": {"alexandria": [{"provider": "blitzapi", "data": {"found": False}}]}}

    def test_firecrawl_fills_with_daily_limit(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_fc(tmp, lambda u: self.FC_PERSON if "asha-test" in u else self.FC_MISS)
            prof = self.profiles(tmp)
            self.assertEqual(sorted(prof), ["4", "5"])  # per_day 2: row 6 waits for tomorrow
            p = prof["4"]
            self.assertEqual((p["status"], p["source"], p["name"], p["connections"]), ("ok", "firecrawl", "Asha Test", 700))
            self.assertEqual(p["experience"][0], "Stealth (Founder, Mar 2026 - Present · 9 mos)")
            self.assertEqual(p["experience"][1], "PwC (Manager, Jan 2018 - Feb 2026 · 8 yrs 2 mos)")
            self.assertEqual((p["location"], p["about_short"]), ("Pune, IN", "Building tools."))
            self.assertGreater(p["years_exp"], 8)
            self.assertEqual(p["education"], ["IIT Bombay - B.Tech (2017)"])
            self.assertEqual(prof["5"]["status"], "not_found")
            self.run_fc(tmp, lambda u: self.fail("daily limit reached"))
            self.assertIn("firecrawl: Daily limit", self.state(tmp)["runs"][0]["note"])

    def test_firecrawl_out_of_credits_falls_back_to_apify(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_fc(tmp, lambda u: self.fail("no credits: must not call"), credits=0,
                        apify=lambda cfg, urls, token: (items_for(urls), True))
            prof = self.profiles(tmp)
            self.assertEqual(prof["4"]["source"], "apify")
            self.assertIn("no Firecrawl credits left", self.state(tmp)["runs"][0]["note"])

    def test_firecrawl_402_changes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            def refuse(u):
                return fill.StopRun('Firecrawl credits used up (HTTP 402). {"code":"insufficient_credits"}')
            self.run_fc(tmp, refuse, apify=lambda cfg, urls, token: ([], True))  # apify also empty -> refusal
            self.no_rows_changed(tmp)
            self.assertNotIn("blocked", self.state(tmp)["firecrawl"])  # no month-long pause: next run checks credits again
            calls = []
            self.run_fc(tmp, lambda u: calls.append(u) or self.FC_MISS, apify=lambda cfg, urls, token: ([], True))
            self.assertTrue(calls)  # tried again straight away

    def test_rate_limit_is_waited_out(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            (tmp / "config.json").write_text(json.dumps({"per_month": 199, "firecrawl": {"per_day": 0}}))
            hits = {"n": 0}
            def answer(u):
                hits["n"] += 1
                if hits["n"] == 2:  # the 2nd request is over the per-minute limit
                    return fill.RateLimited(58, "Rate limit exceeded. retry after 56s")
                return self.FC_PERSON if "asha-test" in u else self.FC_MISS
            self.slept.clear()
            self.run_fc(tmp, answer)
            prof = self.profiles(tmp)
            self.assertEqual(sorted(prof), ["4", "5", "6"])  # all done, none skipped
            self.assertIn(58, self.slept)  # waited as Firecrawl asked
            self.assertNotIn("blocked", self.state(tmp)["firecrawl"])

    def test_same_person_never_looked_up_twice(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            (tmp / "config.json").write_text(json.dumps({"per_month": 199, "firecrawl": {"per_day": 0}}))
            path = tmp / "sheets" / "s1" / "rows.json"
            rows = json.loads(path.read_text())
            rows["rows"].append({"r": 7, "cells": ["Asha again", "linkedin.com/in/asha-test/?utm=x"]})  # duplicate
            path.write_text(json.dumps(rows))
            calls = []
            self.run_fc(tmp, lambda u: calls.append(u) or (self.FC_PERSON if "asha-test" in u else self.FC_MISS))
            self.assertEqual(sum("asha-test" in u for u in calls), 1)  # looked up once
            prof = self.profiles(tmp)
            self.assertEqual((prof["7"]["status"], prof["7"]["source"], prof["7"]["name"]), ("ok", "saved", "Asha Test"))
            # Delete the sheet and upload it again: everyone comes from the saved results, nothing is looked up.
            import shutil
            shutil.rmtree(tmp / "sheets" / "s1")
            (tmp / "sheets" / "s2").mkdir()
            (tmp / "sheets" / "s2" / "rows.json").write_text(json.dumps(rows))
            (tmp / "sheets" / "index.json").write_text(json.dumps({"sheets": [{"id": "s2", "name": "Again"}]}))
            apify_asked = []
            self.run_fc(tmp, lambda u: self.fail(f"looked up again: {u}"),
                        apify=lambda cfg, urls, token: (apify_asked.extend(urls) or [], True))
            self.assertEqual(sorted(u.split("/in/")[1] for u in apify_asked), ["gone-person", "third-person"])  # 2nd opinion only
            again = json.loads((tmp / "sheets" / "s2" / "profiles.json").read_text())["profiles"]
            self.assertEqual({k: v["status"] for k, v in again.items()}, {"4": "ok", "5": "not_found", "6": "not_found", "7": "ok"})
            self.assertIn("filled from saved results", self.state(tmp)["runs"][0]["note"])

    def test_firecrawl_misses_get_one_apify_second_try(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            (tmp / "config.json").write_text(json.dumps({"per_month": 199, "batch_size": 10, "firecrawl": {"per_day": 0}}))
            # Firecrawl finds nobody but asha-test; Apify is "paused" (not called) this run.
            self.run_fc(tmp, lambda u: self.FC_PERSON if "asha-test" in u else self.FC_MISS,
                        apify=lambda cfg, urls, token: self.fail("Firecrawl had work: Apify must wait"))
            prof = self.profiles(tmp)
            self.assertEqual((prof["5"]["status"], prof["5"]["tried_by"]), ("not_found", ["firecrawl"]))
            # Next run: Firecrawl has nothing new, Apify gets the two misses (and only them).
            asked = []
            def apify(cfg, urls, token):
                asked.extend(urls)
                return ([dict(HARVEST, publicIdentifier="gone-person", linkedinUrl="https://www.linkedin.com/in/gone-person")], True)
            self.run_fc(tmp, lambda u: self.fail("Firecrawl must not retry its own misses"), apify=apify)
            self.assertEqual(sorted(slug.split("/in/")[1] for slug in asked), ["gone-person", "third-person"])
            prof = self.profiles(tmp)
            self.assertEqual((prof["5"]["status"], prof["5"]["source"]), ("ok", "apify"))  # found on the 2nd try
            self.assertEqual((prof["6"]["status"], prof["6"]["tried_by"]), ("not_found", ["apify", "firecrawl"]))
            self.assertEqual(prof["4"]["source"], "firecrawl")  # untouched
            # Third run: nobody left to try; neither source is called.
            self.run_fc(tmp, lambda u: self.fail("no lookups left"), apify=lambda *a: self.fail("no lookups left"))
            self.assertIn("Nothing waiting", self.state(tmp)["runs"][0]["note"])

    def test_progress_is_pushed_every_10(self):
        import shutil, subprocess
        if not shutil.which("git"):
            self.skipTest("git not installed")
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            remote, tmp = root / "remote.git", root / "work"
            git = lambda *a, cwd=root: subprocess.run(["git", *a], cwd=cwd, capture_output=True, text=True, check=True)
            git("init", "-q", "--bare", "-b", "main", str(remote))
            git("clone", "-q", str(remote), str(tmp))
            for k, v in (("user.name", "t"), ("user.email", "t@t")):
                git("config", k, v, cwd=tmp)
            git("checkout", "-q", "-b", "main", cwd=tmp)  # like the GitHub job: work on main
            self.make_repo(tmp)
            rows = json.loads((tmp / "sheets" / "s1" / "rows.json").read_text())
            rows["rows"] = [{"r": 10 + i, "cells": [f"P{i}", f"https://www.linkedin.com/in/person-{i}"]} for i in range(23)]
            (tmp / "sheets" / "s1" / "rows.json").write_text(json.dumps(rows))
            (tmp / "config.json").write_text(json.dumps({"per_month": 199, "firecrawl": {"per_day": 0}}))
            git("add", "-A", cwd=tmp); git("commit", "-qm", "start", cwd=tmp); git("push", "-q", "origin", "HEAD:main", cwd=tmp)
            git("branch", "--set-upstream-to=origin/main", cwd=tmp)
            with mock.patch.dict("os.environ", {"FILL_PUSH": "1"}):
                self.run_fc(tmp, lambda u: self.FC_MISS)
            log = subprocess.run(["git", "--git-dir", str(remote), "log", "--format=%s", "main"], capture_output=True, text=True).stdout
            progress = [l for l in log.splitlines() if l.startswith("fill: progress")]
            self.assertEqual(len(progress), 3, log)  # after 10, 20 and 23 lookups
            self.assertIn("Firecrawl 10 of 23", log)

    def no_rows_changed(self, tmp):
        self.assertFalse((tmp / "sheets" / "s1" / "profiles.json").exists())
        self.assertEqual([r for _, r, _ in fill.queue(tmp, fill.DEFAULT_CONFIG, "2099-01-01")], [4, 5, 6])
        self.assertEqual(self.state(tmp)["done_month"], 0)

    def test_apify_down_leaves_rows_and_retries_tomorrow(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            def busy(cfg, urls, token):
                raise fill.FetchError("Apify run ended FAILED with no results")
            self.run_main(tmp, actor=busy)
            self.no_rows_changed(tmp)
            self.run_main(tmp, actor=lambda *a: self.fail("paused for today"))
            self.assertIn("Paused until tomorrow", self.state(tmp)["runs"][0]["note"])
            st = self.state(tmp)
            st["blocked"]["until"] = "2000-01-01"  # it is now "tomorrow"
            (tmp / "state.json").write_text(json.dumps(st))
            self.run_main(tmp)
            self.assertEqual(self.profiles(tmp)["4"]["status"], "ok")
            self.assertNotIn("blocked", self.state(tmp))

    def test_free_limit_refusal_changes_nothing_and_pauses_for_the_cycle(self):
        # What harvestapi may do after its 200 free profiles: error items instead of profiles.
        msg = "Free plan users are limited to 200 profiles in total. Please upgrade to a paid plan."
        for items in ([{"error": msg}], [{"error": msg, "query": u} for u in ["a", "b", "c"]], [{"message": msg}]):
            with tempfile.TemporaryDirectory() as d:
                tmp = Path(d)
                self.make_repo(tmp)
                self.run_main(tmp, actor=lambda cfg, urls, token, it=items: (it, True))
                self.no_rows_changed(tmp)
                st = self.state(tmp)
                self.assertIn("refused", st["last_error"]["message"])
                self.assertEqual(st["blocked"]["until"], CYCLE["start"])
                self.run_main(tmp, actor=lambda *a: self.fail("must not call the refusing actor again"))
                self.assertIn("Paused until the next Apify cycle", self.state(tmp)["runs"][0]["note"])
                self.assertIn("No rows were changed", self.state(tmp)["runs"][0]["note"])
                self.run_main(tmp, cycle=dict(CYCLE, start="2027-01-03"))  # credit renewed: tries again
                self.assertEqual(self.profiles(tmp)["4"]["status"], "ok")

    def test_empty_answer_for_many_links_is_a_refusal(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, actor=lambda cfg, urls, token: ([], True))  # 3 links, nothing back
            self.no_rows_changed(tmp)
            self.assertIn("no usable profile", self.state(tmp)["last_error"]["message"])

    def test_switching_actor_lifts_the_pause(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, actor=lambda cfg, urls, token: ([], True))
            (tmp / "config.json").write_text(json.dumps({"per_month": 199, "actor": "up2data/linkedin-profile-scraper"}))
            self.run_main(tmp)
            self.assertEqual(self.profiles(tmp)["4"]["status"], "ok")

    def test_real_not_found_still_recorded(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp)  # asha-test comes back; the other two genuinely don't
            prof = self.profiles(tmp)
            self.assertEqual((prof["4"]["status"], prof["5"]["status"], prof["6"]["status"]), ("ok", "not_found", "not_found"))
            self.assertNotIn("blocked", self.state(tmp))
        with tempfile.TemporaryDirectory() as d:  # a single private profile is "not found", not a refusal
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, count=1, actor=lambda cfg, urls, token: ([{"error": "Profile is private"}], True))
            self.assertEqual(self.profiles(tmp)["4"]["status"], "not_found")

    def test_run_cut_short_retries_missing(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_repo(tmp)
            self.run_main(tmp, actor=lambda cfg, urls, token: (items_for(urls), False))
            prof = self.profiles(tmp)
            self.assertEqual(prof["4"]["status"], "ok")
            self.assertEqual(prof["5"]["status"], "error")  # not "not found": the run didn't finish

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
            def refused(cfg, urls, token):
                raise fill.StopRun("token refused")
            self.run_main(tmp, actor=refused)
            self.assertFalse((tmp / "sheets" / "s1" / "profiles.json").exists())
            self.assertIn("token", self.state(tmp)["last_error"]["message"])


if __name__ == "__main__":
    unittest.main()
