"""Stealth founders: fill LinkedIn profiles into the sheets saved in the private data repo.

Sources are listed in config.json "providers". Now only Firecrawl (people/enrich, 1 credit per found profile,
1,000 free credits a month). The Apify code below is kept but not used unless "apify" is added back there.
The rest of this note describes the older Apify-only setup.

Runs inside the private data repo's GitHub Actions (see stealth/data-repo/.github/workflows/fill.yml):
twice a day and right after an upload. Each month it looks up to `per_month` rows (top of the oldest
sheet first). The month follows Apify's own usage cycle, so a new batch starts as soon as the free
credit renews. No LinkedIn login and no browser: profiles come from an Apify "no cookies" actor.

    python fill.py --data <path to data repo checkout> [--count N]

Data repo layout (written by the website, except profiles.json and state.json):
    config.json                      per_month, batch_size, actor, actor_input, prices, max_attempts
    state.json                       this cycle's count, last runs, last error    (this script)
    sheets/index.json                the uploaded sheets, oldest first            (website)
    sheets/<id>/rows.json            the uploaded rows, as they were              (website)
    sheets/<id>/profiles.json        LinkedIn results per row number              (this script)
    sheets/<id>/decisions.json       Yes/No per row number                        (website)
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

IST = timezone(timedelta(hours=5, minutes=30))
DEFAULT_CONFIG = {
    "per_month": 199,  # Apify free plan: harvestapi allows 200 profiles; stay under it
    "batch_size": 25,  # profiles per Apify run (results are saved after each run)
    "max_attempts": 2,
    "actor": "harvestapi/linkedin-profile-scraper",
    "actor_input": {"profileScraperMode": "Profile details no email ($4 per 1k)", "queries": "{urls}"},
    "price_usd_per_profile": 0.004,  # used to check the Apify credit left this cycle
    "max_charge_usd_per_profile": 0.006,  # hard cap Apify enforces on each run (guards against price rises)
    "run_wait_minutes": 12,
}
SLUG = re.compile(r"linkedin\.com/in/([^/?#\s,;|\"']+)", re.I)
STEALTHY = re.compile(r"stealth|confidential|self[- ]?employed|freelanc|undisclosed|not disclosed", re.I)
SENIOR = re.compile(r"founder|\bceo\b|\bcto\b|\bcoo\b|\bcfo\b|\bcpo\b|\bcmo\b|chief|director|\bhead\b|\bvp\b|"
                    r"vice president|president|partner|owner|principal|managing|general manager|\bgm\b|board", re.I)
JUNIOR = re.compile(r"intern|trainee|associate|analyst|executive|specialist|engineer|developer|manager|"
                    r"coordinator|assistant|consultant|designer|recruiter|representative|officer|student|lead\b", re.I)
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def log(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------- files

def read_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


# ---------------------------------------------------------------- LinkedIn URLs

def linkedin_url(cell) -> str | None:
    """First linkedin.com/in/<slug> in a cell, as a clean https URL. None if there isn't one."""
    m = SLUG.search(str(cell or ""))
    if not m:
        return None
    slug = m.group(1).strip().rstrip(".")
    return f"https://www.linkedin.com/in/{slug}" if slug else None


def slug_of(url: str) -> str:
    m = SLUG.search(url or "")
    return urllib.parse.unquote(m.group(1)).lower().rstrip("/") if m else ""


# ---------------------------------------------------------------- mapping an actor's answer

def _get(d, *keys):
    """First non-empty value among keys; a key may be dotted (location.linkedinText)."""
    for k in keys:
        v = d
        for part in k.split("."):
            v = v.get(part) if isinstance(v, dict) else None
        if v not in (None, "", [], {}):
            return v
    return None


def _date_text(v) -> str:
    if v in (None, ""):
        return ""
    if isinstance(v, dict):
        if v.get("text"):
            return str(v["text"])
        y, m = v.get("year"), v.get("month")
        if y and isinstance(m, int) and 1 <= m <= 12:
            return f"{MONTHS[m - 1]} {y}"
        if y and m:
            return f"{str(m)[:3]} {y}"
        return str(y or "")
    s = str(v)
    m = re.match(r"^(\d{4})-(\d{2})", s)
    if m and 1 <= int(m.group(2)) <= 12:
        return f"{MONTHS[int(m.group(2)) - 1]} {m.group(1)}"
    return s


def _year(v) -> str:
    if isinstance(v, dict):
        if v.get("year"):
            return str(v["year"])
        v = v.get("text")
    years = re.findall(r"(?:19|20)\d{2}", str(v or ""))
    return years[-1] if years else ""


def months_text(m) -> str:
    """12 -> "1 yr", 19 -> "1 yr 7 mos" (LinkedIn style)."""
    if not isinstance(m, (int, float)) or m <= 0:
        return ""
    y, mo = divmod(int(m), 12)
    parts = ([f"{y} yr" + ("s" if y > 1 else "")] if y else []) + ([f"{mo} mo" + ("s" if mo > 1 else "")] if mo else [])
    return " ".join(parts)


def experiences(p: dict) -> list[dict]:
    items = _get(p, "experience", "experiences", "positions", "position", "work_experience", "jobs") or []
    out = []
    for e in items if isinstance(items, list) else []:
        if not isinstance(e, dict):
            continue
        company = _get(e, "companyName", "company_name", "company.name", "company", "organisation", "organization", "employer")
        if isinstance(company, dict):
            company = company.get("name")
        title = _get(e, "position", "title", "jobTitle", "job_title", "role")
        start = _date_text(_get(e, "startDate", "start_date", "job_start_date", "started_at", "jobStartedOn", "starts_at", "start", "date_from"))
        end_raw = _get(e, "endDate", "end_date", "job_end_date", "ended_at", "jobEndedOn", "ends_at", "end", "date_to")
        current = any(e.get(k) is True for k in ("jobStillWorking", "current", "isCurrent", "is_current", "job_is_current"))
        end = _date_text(end_raw) or ("Present" if (current or start) else "")
        duration = _get(e, "duration", "currentJobDuration") or months_text(_get(e, "job_duration_months", "duration_months"))
        if not company and not title:
            continue
        out.append({"company": str(company or "").strip(), "title": str(title or "").strip(),
                    "start": start, "end": end, "duration": str(duration).strip()})
    return out


def educations(p: dict) -> list[dict]:
    items = _get(p, "education", "educations", "schools", "education_history") or []
    out = []
    for e in items if isinstance(items, list) else []:
        if not isinstance(e, dict):
            continue
        school = _get(e, "schoolName", "school_name", "school.name", "school", "title", "institution", "institute")
        if isinstance(school, dict):
            school = school.get("name")
        degree = _get(e, "degree", "degreeName", "degree_name", "subtitle")
        field = _get(e, "fieldOfStudy", "field", "field_of_study")
        year = _year(_get(e, "endDate", "end_date", "ended_at", "ends_at", "end", "date_to", "graduation_year", "end_year")) or _year(_get(e, "period", "dateRange", "caption"))
        if not school:
            continue
        out.append({"school": str(school).strip(), "degree": str(degree or "").strip(),
                    "field": str(field or "").strip(), "year": year})
    return out


def exp_line(e: dict) -> str:
    when = " - ".join(x for x in (e["start"], e["end"]) if x)
    if e["duration"]:
        when = f"{when} · {e['duration']}" if when else e["duration"]
    inside = ", ".join(x for x in (e["title"], when) if x)
    name = e["company"] or "Company not named"
    return f"{name} ({inside})" if inside else name


def edu_line(e: dict) -> str:
    course = ", ".join(x for x in (e["degree"], e["field"]) if x)
    s = e["school"] + (f" - {course}" if course else "")
    return s + (f" ({e['year']})" if e["year"] else "")


def to_int(v):
    if isinstance(v, (int, float)):
        return int(v)
    m = re.search(r"\d[\d,]*", str(v or ""))
    return int(m.group(0).replace(",", "")) if m else None


def hints(exps: list[dict], connections) -> list[str]:
    """Signals from Asha's screening rule (shown on the card; the person decides Yes/No)."""
    out = []
    if not any(e["company"] and not STEALTHY.search(e["company"]) for e in exps):
        out.append("No previous company")
    if connections is not None and connections < 50:
        out.append("Under 50 connections")
    if exps and exps[0]["title"] and JUNIOR.search(exps[0]["title"]) and not SENIOR.search(exps[0]["title"]):
        out.append("Non-senior role")
    return out


def short_about(about: str) -> str:
    """Fallback when Gemini isn't available: first sentence, at most ~160 characters."""
    t = re.sub(r"\s+", " ", about or "").strip()
    if not t:
        return ""
    first = re.split(r"(?<=[.!?])\s", t, maxsplit=1)[0]
    return first if len(first) <= 160 else first[:157].rsplit(" ", 1)[0] + "..."


INTERN = re.compile(r"intern|trainee|student|campus ambassador|volunteer|teaching assistant|research assistant", re.I)


def work_years(exps: list[dict], edus: list[dict]) -> tuple[float | None, bool]:
    """(years since the first real job, still studying?). Internships and student roles don't count."""
    now = datetime.now(IST)
    starts = []
    for e in exps:
        if INTERN.search(e["title"]):
            continue
        m = re.search(r"(?:([A-Za-z]{3})\w*\s+)?((?:19|20)\d{2})", e["start"] or "")
        if m:
            month = MONTHS.index(m.group(1).title()) + 1 if m.group(1) and m.group(1).title() in MONTHS else 1
            starts.append(int(m.group(2)) + (month - 1) / 12)
    years = round(max(0.0, now.year + (now.month - 1) / 12 - min(starts)), 1) if starts else None
    student = any(e["year"] and int(e["year"]) > now.year for e in edus)
    return years, student


def map_profile(p: dict, url: str) -> dict:
    exps = experiences(p)
    edus = educations(p)
    name = _get(p, "fullName", "full_name", "name") or " ".join(
        str(x) for x in (_get(p, "firstName", "first_name"), _get(p, "lastName", "last_name")) if x)
    loc = _get(p, "location.linkedinText", "location.default", "location", "addressWithCountry", "geoLocationName")
    if isinstance(loc, dict):
        loc = ", ".join(str(v) for v in (loc.get("city"), loc.get("region") or loc.get("state") or loc.get("state_code"),
                                          loc.get("country") or loc.get("country_code")) if v)
    conns = to_int(_get(p, "connectionsCount", "connections_count", "connections", "connection_count"))
    about = str(_get(p, "about", "about_me", "summary", "description") or "").strip()
    first = exps[0] if exps else None
    years, student = work_years(exps, edus)
    return {
        "years_exp": years,
        "student": student,
        "status": "ok",
        "url": url,
        "name": str(name or "").strip(),
        "headline": str(_get(p, "headline", "occupation", "title") or "").strip(),
        "location": str(loc or "").strip(),
        "connections": conns,
        "followers": to_int(_get(p, "followerCount", "followers_count", "followers")),
        "about_raw": about,
        "about_short": short_about(about),
        "experience": [exp_line(e) for e in exps[:3]],
        "experience_more": [exp_line(e) for e in exps[3:30]],  # older roles, for the card's "Show more"
        "experience_count": len(exps),
        "education": [edu_line(e) for e in edus[:3]],
        "last_role": ", ".join(x for x in (first["title"], first["company"]) if x) if first else "",
        "hints": hints(exps, conns),
    }


# ---------------------------------------------------------------- Apify

class FetchError(RuntimeError):
    """Temporary problem (network, Apify busy): try this row again another day."""


def build_input(template, urls: list[str]):
    if template == "{urls}":
        return urls
    if isinstance(template, dict):
        return {k: build_input(v, urls) for k, v in template.items()}
    if isinstance(template, list):
        return [build_input(v, urls) for v in template]
    return template


class StopRun(RuntimeError):
    """Problem that retrying won't fix (bad token, no credit): leave the rows untouched."""


def apify(method: str, path: str, token: str, body=None, timeout: int = 120):
    req = urllib.request.Request(
        f"https://api.apify.com/v2/{path}", method=method,
        data=json.dumps(body).encode("utf-8") if body is not None else None,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        if exc.code in (401, 403):
            raise StopRun(f"Apify refused the token (HTTP {exc.code}). Check the APIFY_TOKEN secret. {detail}") from exc
        if exc.code == 402:
            raise StopRun(f"Apify credit or plan limit used up (HTTP 402). {detail}") from exc
        raise FetchError(f"Apify HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise FetchError(f"Apify did not answer: {exc}") from exc


def apify_cycle(token: str) -> dict | None:
    """Apify's monthly usage cycle and credit: {start, end, used_usd, limit_usd}. None if unknown."""
    try:
        d = (apify("GET", "users/me/limits", token, timeout=60) or {}).get("data") or {}
    except FetchError as exc:
        log(f"  could not read Apify usage: {exc}")
        return None
    cycle = d.get("monthlyUsageCycle") or {}
    start = str(cycle.get("startAt") or "")[:10]
    if not start:
        return None
    return {"start": start, "end": str(cycle.get("endAt") or "")[:10],
            "used_usd": (d.get("current") or {}).get("monthlyUsageUsd"),
            "limit_usd": (d.get("limits") or {}).get("maxMonthlyUsageUsd")}


def run_actor(cfg: dict, urls: list[str], token: str) -> tuple[list[dict], bool]:
    """Start one Apify run for these URLs, wait for it, return (items, finished_normally)."""
    actor = urllib.parse.quote(cfg["actor"].replace("/", "~"))
    wait = int(cfg["run_wait_minutes"])
    # maxTotalChargeUsd: Apify stops the run before it costs more than this (guards against price rises).
    cap = max(0.05, len(urls) * float(cfg["max_charge_usd_per_profile"]) + 0.01)  # Apify rejects tiny caps
    run = apify("POST", f"actors/{actor}/runs?maxTotalChargeUsd={cap:.3f}&timeout={wait * 60}", token,
                build_input(cfg["actor_input"], urls))["data"]
    status, deadline = run.get("status"), time.monotonic() + wait * 60 + 90
    while status in ("READY", "RUNNING") and time.monotonic() < deadline:
        status = apify("GET", f"actor-runs/{run['id']}?waitForFinish=60", token)["data"].get("status")
    items = apify("GET", f"datasets/{run['defaultDatasetId']}/items?format=json&clean=true", token)
    items = [x for x in items if isinstance(x, dict)] if isinstance(items, list) else []
    log(f"  Apify run {status}: {len(items)} item(s)")
    if status != "SUCCEEDED" and not items:
        raise FetchError(f"Apify run ended {status} with no results")
    return items, status == "SUCCEEDED"


def match_items(items: list[dict], urls: list[str]) -> dict[str, dict]:
    """url -> actor item, matched on the public identifier; a lone item goes to a lone URL."""
    out = {}
    for it in items:
        keys = [_get(it, "publicIdentifier", "public_identifier", "publicId"),
                _get(it, "linkedinUrl", "url", "profileUrl", "originalQuery", "query", "input")]
        found = {slug_of(str(k)) if "linkedin.com" in str(k) else str(k or "").lower() for k in keys} - {""}
        for u in urls:
            if slug_of(u) in found:
                out[u] = it
    if len(urls) == 1 and not out and len(items) == 1:
        out[urls[0]] = items[0]
    return out


def is_error_item(it: dict) -> bool:
    return bool(it.get("error") or it.get("errorMessage")) and not _get(it, "headline", "experience", "positions")


# Words an actor uses when it refuses because of its free-tier cap, credit or plan.
REFUSAL = re.compile(r"free[- ]?(tier|plan|user|account)|limit|upgrade|quota|paid plan|insufficient|credit|exceed|subscri", re.I)


def refusal(items: list[dict], urls: list[str], found: dict, empty_means_refusal: bool = True) -> str | None:
    """Why this whole run should be treated as the actor refusing (not as 'profiles not found'), else None.

    A refusal must never mark rows: otherwise a blocked actor (e.g. harvestapi after its 200 free
    profiles) would stamp every founder in the batch as "Profile not available".
    empty_means_refusal=False for a batch of second tries (people another source already couldn't
    find): there, nothing coming back is normal.
    """
    if any(u in found and not is_error_item(found[u]) for u in urls):
        return None  # at least one real profile came back: the actor works
    for it in items:
        msg = str(it.get("error") or it.get("errorMessage") or it.get("message") or "")
        if REFUSAL.search(msg):
            return f"Apify actor refused: {msg[:200]}"
    if empty_means_refusal and len(urls) >= 3:
        return f"Apify returned no usable profile for any of {len(urls)} links (actor blocked or broken?)"
    return None


# ---------------------------------------------------------------- Gemini summary of About

def ai_summaries(profiles: list[dict]) -> None:
    """One very short line per About. Leaves the fallback in place if Gemini is unavailable."""
    todo = [p for p in profiles if p.get("about_raw")]
    if not todo or not os.environ.get("GEMINI_API_KEY", "").strip():
        return
    here = Path(__file__).resolve().parent
    sys.path.insert(0, str(here.parent / "pipeline"))
    try:
        import ai  # the site's existing free-Gemini helper
        # Summaries are nice to have: don't let a busy Gemini hold up the lookups (the news pipeline keeps
        # its own longer waits; this only applies inside this job). On timeout the first sentence is kept.
        ai.AI_TIME_BUDGET = 75
        ai.WAITS = (5, 10)
        settings = read_json(here.parent / "pipeline" / "config" / "settings.json", {})
        system = ("You summarise the 'About' text of public LinkedIn profiles for a venture-capital screener. "
                  "For each item return at most 18 words: what the person does or builds, and any standout fact. "
                  "No hype, no first person. Reply as JSON: {\"items\": [{\"i\": number, \"summary\": string}]}")
        user = json.dumps([{"i": i, "about": p["about_raw"][:1500]} for i, p in enumerate(todo)], ensure_ascii=False)
        answer, model = ai.ask_json(system, user, settings.get("gemini_models", []))
        for x in answer.get("items", []):
            i, s = x.get("i"), str(x.get("summary") or "").strip()
            if isinstance(i, int) and 0 <= i < len(todo) and s:
                todo[i]["about_short"] = s[:220]
                todo[i]["about_by"] = model
    except Exception as exc:  # noqa: BLE001 - a summary is optional
        log(f"  Gemini summary skipped: {exc}")


# ---------------------------------------------------------------- choosing rows

def tried_by(entry: dict) -> set:
    """Sources that already looked this row up (old entries without a source were Apify)."""
    if not entry:
        return set()
    return set(entry.get("tried_by") or [entry.get("looked_up_by") or entry.get("source") or "apify"])


def queue(data: Path, cfg: dict, today: str, second_try_for: str = "") -> list[tuple[str, int, str]]:
    """(sheet id, row number, url) still to fill, oldest sheet first, top row first.

    second_try_for="apify": also rows another source marked "not found" that Apify hasn't tried yet
    (a second opinion). Firecrawl never gets second tries, so nobody is looked up twice by one source.
    """
    out = []
    for sheet in read_json(data / "sheets" / "index.json", {"sheets": []}).get("sheets", []):
        sid = sheet.get("id")
        folder = data / "sheets" / str(sid)
        rows = read_json(folder / "rows.json", None)
        if not sid or not rows:
            continue
        done = read_json(folder / "profiles.json", {"profiles": {}}).get("profiles", {})
        col = rows.get("linkedin_col")
        only = rows.get("fill_filter") or {}  # optional: only rows where column `col` equals `value`
        for row in rows.get("rows", []):
            cells = row.get("cells", [])
            url = linkedin_url(cells[col]) if isinstance(col, int) and col < len(cells) else None
            if not url:
                continue
            if isinstance(only.get("col"), int):
                cell = cells[only["col"]] if only["col"] < len(cells) else ""
                if str(cell or "").strip().lower() != str(only.get("value", "")).strip().lower():
                    continue
            prev = done.get(str(row["r"]))
            if (second_try_for and prev and prev.get("status") == "not_found"
                    and second_try_for not in tried_by(prev)):
                out.append((sid, row["r"], url))
                continue
            if prev and (prev.get("status") != "error" or prev.get("attempts", 0) >= cfg["max_attempts"]
                         or prev.get("tried_on") == today):
                continue
            out.append((sid, row["r"], url))
    return out


def process(data: Path, todo: list, found: dict | None, finished: bool, error: str, today: str, batch: str, source: str = "apify") -> list[dict]:
    """Write one Apify run's results into profiles.json; returns the entries written."""
    stamp = datetime.now(IST).isoformat(timespec="seconds")
    results, written = [], []
    by_sheet: dict[str, dict] = {}
    for sid, r, url in todo:
        path = data / "sheets" / sid / "profiles.json"
        if not path.parent.exists():  # sheet deleted on the site meanwhile
            continue
        book = by_sheet.setdefault(sid, read_json(path, {"profiles": {}}))
        prev = book["profiles"].get(str(r), {})
        if found is None:
            entry = {"status": "error", "url": url, "message": error[:200]}
        elif url in found and not is_error_item(found[url]):
            entry = map_profile(found[url], url)
            results.append(entry)
        elif not finished and url not in found:
            entry = {"status": "error", "url": url, "message": "Apify run stopped before this profile"}
        else:
            item = found.get(url) or {}
            msg = str(item.get("error") or item.get("errorMessage") or "Profile not returned (private, removed or wrong link)")
            entry = {"status": "not_found", "url": url, "message": msg[:200]}
        entry.update(filled_at=stamp, tried_on=today, attempts=prev.get("attempts", 0) + 1)
        if entry["status"] != "error":
            entry["batch"] = batch
            entry["source"] = source
        if prev.get("status") == "not_found" and entry["status"] != "ok":
            # a second try that found nothing either: keep the first answer, just note it was tried
            entry = {**prev, "tried_on": today}
        entry["tried_by"] = sorted(tried_by(prev) | {source})
        book["profiles"][str(r)] = entry
        written.append(entry)
    ai_summaries(results)
    for p in results:
        p.pop("about_raw", None)  # keep only the short summary (storage rule: conclusions, not copies)
    for sid, book in by_sheet.items():
        book["updated_at"] = stamp
        write_json(data / "sheets" / sid / "profiles.json", book)
    return written


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="checkout of the private data repo")
    ap.add_argument("--count", type=int, default=0, help="manual run: look up at most this many now")
    ap.add_argument("--no-wait", action="store_true", help="kept for old workflow files; does nothing")
    ap.add_argument("--probe", default="", help="test one Firecrawl lookup for this LinkedIn URL; prints only the answer's shape")
    args = ap.parse_args()
    data = Path(args.data)
    cfg = {**DEFAULT_CONFIG, **read_json(data / "config.json", {})}
    today = datetime.now(IST).strftime("%Y-%m-%d")
    state = read_json(data / "state.json", {})
    if state.get("today") != today:
        state.update(today=today, done_today=0)

    def finish(note: str, filled: int = 0, errors: list[str] | None = None) -> int:
        run = {"at": datetime.now(IST).isoformat(timespec="seconds"), "filled": filled, "note": note}
        if errors:
            run["errors"] = errors[:5]
            state["last_error"] = {"at": run["at"], "message": errors[0]}
        state["runs"] = ([run] + state.get("runs", []))[:30]
        state["queue_left"] = len(queue(data, cfg, today))
        write_json(data / "state.json", state)
        log(note)
        return 0

    if args.probe:
        return probe_firecrawl(cfg, args.probe)
    # Anyone already looked up (in any sheet, even a deleted one) is filled from the saved result: no cost.
    reused = reuse_saved(data, cfg, today)
    if reused:
        checkpoint(data, f"{reused} from saved results")
    saved_note = f"{reused} filled from saved results (no lookup). " if reused else ""
    second_tries = "apify" in (cfg.get("providers") or ["apify"]) and queue(data, cfg, today, second_try_for="apify")
    if not queue(data, cfg, today) and not second_tries:
        return finish(saved_note + "Nothing waiting: every row with a LinkedIn link is looked up.", filled=reused)

    # Sources in order (config "providers"). A source that is missing, paused or out of credit is
    # skipped and the next one is tried; a source that worked (or reached its daily limit) ends the run.
    notes, all_errors, filled_all = [], [], 0
    for source in cfg.get("providers") or ["apify"]:
        if source == "firecrawl":
            outcome, note, errors, filled = firecrawl_source(data, cfg, state, today, args.count)
        elif source == "apify":
            outcome, note, errors, filled = apify_source(data, cfg, state, today, args.count)
        else:
            outcome, note, errors, filled = "unavailable", f"Unknown source {source!r} in config.json.", [], 0
        notes.append(f"{source}: {note}")
        all_errors += errors
        filled_all += filled
        if outcome == "done":
            break
    after = reuse_saved(data, cfg, today)  # the same person listed twice: second copy from the first lookup
    if reused + after:
        notes.insert(0, f"{reused + after} filled from saved results (no lookup)")
    state["filled_total"] = state.get("filled_total", 0) + filled_all
    return finish(" | ".join(notes), filled=filled_all + reused + after, errors=all_errors)


def apify_source(data: Path, cfg: dict, state: dict, today: str, count: int):
    """Look up rows with Apify. Returns (outcome "done" | "unavailable", note, errors, filled)."""
    token = os.environ.get("APIFY_TOKEN", "").strip()
    if not token:
        return "unavailable", "Not run: add the APIFY_TOKEN secret to the data repo.", ["APIFY_TOKEN secret is missing"], 0

    # The "month" is Apify's usage cycle, so a new batch starts the day the free credit renews.
    try:
        cycle = apify_cycle(token)
    except StopRun as exc:
        return "unavailable", "Stopped: " + str(exc)[:200], [str(exc)], 0
    key = cycle["start"] if cycle else today[:7]
    if state.get("month") != key:
        state.update(month=key, done_month=0)
    state["cycle"] = cycle
    month_left = int(cfg["per_month"]) - state.get("done_month", 0)
    if cycle and isinstance(cycle.get("limit_usd"), (int, float)) and isinstance(cycle.get("used_usd"), (int, float)):
        credit = cycle["limit_usd"] - cycle["used_usd"] - 0.02  # small margin for run start fees
        month_left = min(month_left, int(credit / float(cfg["price_usd_per_profile"])))
    if month_left <= 0:  # applies to manual runs too: protects the free plan
        when = f" on {cycle['end']}" if cycle and cycle.get("end") else " next month"
        return "unavailable", f"This month's batch is done ({state.get('done_month', 0)}). Next batch starts when Apify renews{when}.", [], 0
    # Paused after a refusal: don't call the same actor again until the next Apify cycle (or until
    # tomorrow after a temporary failure). Changing "actor" in config.json lifts the pause at once.
    blocked = state.get("blocked") or {}
    if blocked.get("actor") == cfg["actor"] and blocked.get("until") in (key, today):
        when = "the next Apify cycle" if blocked.get("until") == key else "tomorrow"
        return "unavailable", f"Paused until {when}: {blocked.get('message', '')[:200]} No rows were changed.", [], 0
    state.pop("blocked", None)

    room = min(count, month_left) if count > 0 else month_left
    # Rows nobody has looked up first, then second tries for people another source couldn't find.
    fresh = unique_rows(queue(data, cfg, today))
    seen = {slug_of(u) for _, _, u in fresh}
    seconds = [t for t in unique_rows(queue(data, cfg, today, second_try_for="apify")) if slug_of(t[2]) not in seen]
    second_keys = {(s, r) for s, r, _ in seconds}
    todo = (fresh + seconds)[:room]

    batch = key
    size = max(1, int(cfg["batch_size"]))
    filled = looked_total = 0
    errors: list[str] = []
    log(f"Looking up {len(todo)} profile(s) in runs of {size}.")
    for i in range(0, len(todo), size):
        part = todo[i:i + size]
        urls = [u for _, _, u in part]
        try:
            items, finished = run_actor(cfg, urls, token)
            found = match_items(items, urls)
        except StopRun as exc:
            errors.append(str(exc))
            break
        except FetchError as exc:  # Apify down or run failed: leave the rows alone, try again tomorrow
            errors.append(str(exc))
            state["blocked"] = {"actor": cfg["actor"], "until": today, "message": str(exc)[:300]}
            break
        why = refusal(items, urls, found, empty_means_refusal=any((s, r) not in second_keys for s, r, _ in part))
        if why:  # actor refused (free limit, plan, broken): leave the rows alone until the next cycle
            errors.append(why)
            state["blocked"] = {"actor": cfg["actor"], "until": key, "message": why}
            break
        written = process(data, part, found, finished, "", today, batch, "apify")
        looked = sum(1 for e in written if e["status"] != "error")  # only returned profiles are billed
        filled += sum(1 for e in written if e["status"] == "ok")
        looked_total += looked
        state["done_today"] = state.get("done_today", 0) + looked
        state["done_month"] = state.get("done_month", 0) + looked
        write_json(data / "state.json", state)  # progress survives a timeout
        checkpoint(data, f"Apify {looked_total} looked up")
    if errors and not looked_total:
        return "unavailable", "Stopped: " + errors[0][:200], errors, 0
    return "done", f"Done: {filled} filled, {looked_total - filled} not found, {len(todo) - looked_total} left for retry.", errors, filled


# ---------------------------------------------------------------- Firecrawl (people lookup via a data provider)

FC_DEFAULT = {
    "endpoint": "https://api.firecrawl.dev/v2/scrape",
    "credits_endpoint": "https://api.firecrawl.dev/v2/team/credit-usage",
    "provider": "blitzapi", "capability": "people/enrich", "option": "person_linkedin_url",
    "per_day": 0,  # 0 = no daily cap: use whatever credits there are
    "credits_per_profile": 1,  # what one lookup costs this account (a miss costs nothing)
    "keep_credits": 5,  # never spend the last few credits
    "gap_seconds": 6.5,  # free plan allows ~10 requests a minute: stay just under it
    "max_waits": 6,  # times to wait out a rate limit for one lookup before stopping for this run
}


class RateLimited(RuntimeError):
    def __init__(self, wait: float, message: str):
        super().__init__(message)
        self.wait = wait


def fc_keys() -> list[tuple[str, str]]:
    """[(name, key)] from FIRECRAWL_KEY, FIRECRAWL_KEY2, ... — newest (highest number) first."""
    found = [(k, v.strip()) for k, v in os.environ.items() if re.fullmatch(r"FIRECRAWL_KEY\d*", k) and v.strip()]
    return sorted(found, key=lambda kv: -int(kv[0][13:] or 1))


def fc_cfg(cfg: dict) -> dict:
    return {**FC_DEFAULT, **(cfg.get("firecrawl") or {})}


def _retry_after(detail: str, headers) -> float:
    try:
        v = float((headers or {}).get("Retry-After") or 0)
    except (TypeError, ValueError):
        v = 0
    m = re.search(r"retry after (\d+)\s*s", detail or "", re.I)
    return max(v, float(m.group(1)) if m else 0, 5.0) + 2


NO_CREDITS = re.compile(r"insufficient[_ ]credits|credits? (?:are |is )?(?:used up|exhausted)|not enough credits|payment required", re.I)


def fc_request(url: str, key: str, body=None, timeout: int = 120):
    req = urllib.request.Request(url, method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode("utf-8") if body is not None else None,
                                 headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        if exc.code == 429:  # too many requests a minute: wait, not "out of credits"
            raise RateLimited(_retry_after(detail, exc.headers), f"Firecrawl rate limit (HTTP 429). {detail}") from exc
        if exc.code in (401, 403):
            raise StopRun(f"Firecrawl refused the key (HTTP {exc.code}). Check the FIRECRAWL_KEY secret. {detail}") from exc
        if exc.code == 402 or NO_CREDITS.search(detail):
            raise StopRun(f"Firecrawl credits used up (HTTP {exc.code}). {detail}") from exc
        raise FetchError(f"Firecrawl HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise FetchError(f"Firecrawl did not answer: {exc}") from exc


def fc_patient(call, fc: dict):
    """Run a Firecrawl call, waiting out rate limits (up to max_waits times)."""
    for attempt in range(int(fc["max_waits"]) + 1):
        try:
            return call()
        except RateLimited as exc:
            if attempt >= int(fc["max_waits"]):
                raise FetchError(f"Firecrawl kept rate-limiting: {exc}") from exc
            log(f"  rate limit: waiting {exc.wait:.0f}s")
            time.sleep(exc.wait)


def fc_credits(fc: dict, key: str):
    """Credits left on the Firecrawl account, or None if Firecrawl doesn't say."""
    try:
        d = (fc_patient(lambda: fc_request(fc["credits_endpoint"], key, timeout=60), fc) or {}).get("data") or {}
    except FetchError as exc:
        log(f"  could not read Firecrawl credits: {exc}")
        return None
    v = d.get("remainingCredits", d.get("remaining_credits"))
    return v if isinstance(v, (int, float)) else None


def fc_result(resp) -> dict:
    """The provider's answer inside a Firecrawl response."""
    d = (resp or {}).get("data") if isinstance(resp, dict) else None
    alex = (d or {}).get("alexandria") if isinstance(d, dict) else None
    first = alex[0] if isinstance(alex, list) and alex else (alex if isinstance(alex, dict) else (d or {}))
    return first if isinstance(first, dict) else {}


def fc_lookup(fc: dict, url: str, key: str) -> dict:
    """One profile. Returns a person dict (with "url"), or {"error":..., "url":...} for a miss."""
    body = {"alexandria": {"provider": fc["provider"], "capability": fc["capability"], "options": {fc["option"]: url}}}
    return fc_parse(fc_patient(lambda: fc_request(fc["endpoint"], key, body), fc), url)


def fc_parse(raw, url: str) -> dict:
    r = fc_result(raw)
    err = r.get("error")
    if err:
        msg = err.get("message") if isinstance(err, dict) else str(err)
        code = err.get("code", "") if isinstance(err, dict) else ""
        if NO_CREDITS.search(f"{code} {msg}"):
            raise StopRun(f"Firecrawl credits used up: {msg}")
        if re.search(r"rate[_ ]?limit", f"{code} {msg}", re.I):
            raise FetchError(f"Firecrawl rate limit: {msg}")
        return {"error": str(msg or "Not found")[:200], "url": url, "found": False}
    d = r.get("data") if isinstance(r.get("data"), dict) else r
    if d.get("found") is False:
        return {"error": "Profile not found", "url": url, "found": False}
    person = d.get("person") if isinstance(d.get("person"), dict) else d
    return {**person, "url": url, "linkedinUrl": url}


def firecrawl_source(data: Path, cfg: dict, state: dict, today: str, count: int):
    """Look up as many rows as the Firecrawl credits allow (optionally capped per day).

    Out of credits is not a long pause: every run checks the credits again, so lookups carry on the
    day the account renews. Returns (outcome, note, errors, filled).
    """
    fc = fc_cfg(cfg)
    keys = fc_keys()
    if not keys:
        return "unavailable", "Not run: add the FIRECRAWL_KEY secret to the data repo.", [], 0
    fs = state.setdefault("firecrawl", {})
    if fs.get("today") != today:
        fs.update(today=today, done_today=0)
    blocked = fs.get("blocked") or {}
    if blocked.get("until") == today and blocked.get("keys") == len(keys):  # only same-day pauses (Firecrawl down)
        return "unavailable", f"Paused until tomorrow: {blocked.get('message', '')[:200]}", [], 0
    fs.pop("blocked", None)
    # Several Firecrawl accounts can be used (FIRECRAWL_KEY, FIRECRAWL_KEY2, ...): keep those with credits left.
    usable, credits_by_key, bad = [], {}, []
    for name, key in keys:
        try:
            credits = fc_credits(fc, key)
        except StopRun as exc:
            bad.append(f"{name}: {str(exc)[:150]}")
            continue
        credits_by_key[name] = credits
        if credits is None or credits > fc["keep_credits"]:
            usable.append([name, key, credits])
        time.sleep(1)
    fs["credits_left"] = credits_by_key
    if not usable:
        msg = "; ".join(bad) or f"no Firecrawl credits left ({credits_by_key}); carries on when they renew"
        return "unavailable", f"Firecrawl not usable now: {msg[:200]}", bad, 0
    per_day = int(fc["per_day"] or 0)
    room = per_day - fs.get("done_today", 0) if per_day > 0 else 10 ** 6
    if all(c is not None for _, _, c in usable):
        room = min(room, sum(int((c - fc["keep_credits"]) // max(1, fc["credits_per_profile"])) for _, _, c in usable))
    if room <= 0:
        return "done", f"Daily limit reached ({per_day}).", [], 0
    if count > 0:
        room = min(room, count)
    todo = unique_rows(queue(data, cfg, today))[:room]
    if not todo:  # only second tries left: those are for the next source
        return "unavailable", "Nothing new for Firecrawl.", [], 0
    log(f"Firecrawl: looking up {len(todo)} profile(s), about {len(todo) * fc['gap_seconds'] / 60:.0f} min.")
    filled = looked_total = 0
    errors: list[str] = []
    batch = today[:7]
    for i in range(0, len(todo), 10):  # save after every 10
        part = todo[i:i + 10]
        items, stop = [], None
        for _, _, url in part:
            try:
                while True:
                    try:
                        items.append(fc_lookup(fc, url, usable[0][1]))
                        break
                    except StopRun as exc:  # this account is out of credit (or its key is bad): next account
                        log(f"  {usable[0][0]} stopped: {str(exc)[:120]}")
                        usable.pop(0)
                        if not usable:
                            raise
            except StopRun as exc:
                stop = str(exc)
                break
            except FetchError as exc:
                errors.append(str(exc))
                fs["blocked"] = {"until": today, "message": str(exc)[:300], "keys": len(keys)}
                stop = ""
                break
            time.sleep(float(fc["gap_seconds"]))
        done_part = part[:len(items)]
        if done_part:
            urls = [u for _, _, u in done_part]
            written = process(data, done_part, match_items(items, urls), True, "", today, batch, "firecrawl")
            looked = sum(1 for e in written if e["status"] != "error")
            filled += sum(1 for e in written if e["status"] == "ok")
            looked_total += looked
            fs["done_today"] = fs.get("done_today", 0) + looked
            state["done_today"] = state.get("done_today", 0) + looked
            write_json(data / "state.json", state)
            checkpoint(data, f"Firecrawl {looked_total} of {len(todo)}")  # every 10: cards show up while it runs
        if stop is not None:
            if stop:
                errors.append(stop)
            break
    if errors and not looked_total:
        return "unavailable", "Stopped: " + errors[0][:200], errors, 0
    return "done", f"Done: {filled} filled, {looked_total - filled} not found.", errors, filled


# ---------------------------------------------------------------- never look the same person up twice

def checkpoint(data: Path, note: str) -> None:
    """Save progress to the data repo now (commit + push), so the website shows new cards while the job
    is still running. Only in the GitHub job (FILL_PUSH=1); a failure here is harmless: the job's last
    step saves everything at the end anyway."""
    if os.environ.get("FILL_PUSH") != "1":
        return
    def git(*args):
        return subprocess.run(["git", "-C", str(data), *args], capture_output=True, text=True, timeout=120)
    paths = ["state.json", "sheets"] + (["cache.json"] if (data / "cache.json").exists() else [])
    git("add", *paths)
    if git("diff", "--cached", "--quiet").returncode == 0:
        return  # nothing new
    git("commit", "-q", "-m", f"fill: progress ({note})")
    for _ in range(3):
        if git("pull", "-q", "--rebase", "--autostash").returncode == 0 and git("push", "-q").returncode == 0:
            log(f"  saved progress ({note})")
            return
        git("rebase", "--abort")
        time.sleep(3)
    log("  could not save progress now; it will be saved at the end")


def unique_rows(todo: list) -> list:
    """One entry per LinkedIn profile: a person listed twice is looked up once (the other copy is
    filled from the saved result by reuse_saved)."""
    seen, out = set(), []
    for sid, r, url in todo:
        s = slug_of(url)
        if s not in seen:
            seen.add(s)
            out.append((sid, r, url))
    return out


def saved_results(data: Path) -> dict:
    """slug -> final result (found or not found) from cache.json plus every sheet's profiles."""
    cache = read_json(data / "cache.json", {}).get("profiles", {})
    for sheet in read_json(data / "sheets" / "index.json", {"sheets": []}).get("sheets", []):
        for e in read_json(data / "sheets" / str(sheet.get("id")) / "profiles.json", {"profiles": {}}).get("profiles", {}).values():
            s = slug_of(e.get("url", ""))
            if s and e.get("status") in ("ok", "not_found") and e.get("source") != "saved":
                if s not in cache or e.get("filled_at", "") > cache[s].get("filled_at", ""):
                    cache[s] = e
    return cache


def reuse_saved(data: Path, cfg: dict, today: str) -> int:
    """Fill waiting rows whose LinkedIn profile was already looked up (any sheet, or a deleted one),
    without spending anything. Also keeps cache.json (the memory that survives sheet deletes) current."""
    cache = saved_results(data)
    if cache:
        write_json(data / "cache.json", {"profiles": cache, "updated_at": datetime.now(IST).isoformat(timespec="seconds")})
    by_sheet: dict[str, dict] = {}
    n = 0
    for sid, r, url in queue(data, cfg, "0000-00-00"):  # every waiting row, retries included
        hit = cache.get(slug_of(url))
        if not hit:
            continue
        book = by_sheet.setdefault(sid, read_json(data / "sheets" / sid / "profiles.json", {"profiles": {}}))
        book["profiles"][str(r)] = {**hit, "url": url, "source": "saved", "looked_up_by": hit.get("source", ""),
                                    "reused_on": today}
        n += 1
    for sid, book in by_sheet.items():
        book["updated_at"] = datetime.now(IST).isoformat(timespec="seconds")
        write_json(data / "sheets" / sid / "profiles.json", book)
    return n


def probe_firecrawl(cfg: dict, url: str) -> int:
    """Test one lookup and print the SHAPE of the answer (keys and types, no values) and credits."""
    fc = fc_cfg(cfg)
    keys = fc_keys()
    if not keys:
        log("FIRECRAWL_KEY is not set.")
        return 1
    for name, k in keys:
        log(f"{name}: credits {fc_credits(fc, k)}")
    name, key = keys[0]
    log(f"testing with {name}")

    def shape(v, depth=0):
        if depth > 4:
            return "…"
        if isinstance(v, dict):
            return {k: shape(x, depth + 1) for k, x in list(v.items())[:40]}
        if isinstance(v, list):
            return [shape(v[0], depth + 1), f"({len(v)} items)"] if v else []
        return type(v).__name__
    log(f"credits before: {fc_credits(fc, key)}")
    body = {"alexandria": {"provider": fc["provider"], "capability": fc["capability"], "options": {fc["option"]: url}}}
    raw = fc_request(fc["endpoint"], key, body)
    log("response shape: " + json.dumps(shape(raw), indent=1)[:3000])
    person = (fc_result(raw).get("data") or {}).get("person")
    if isinstance(person, dict):
        log("person shape: " + json.dumps(shape(person), indent=1)[:8000])
    log(f"credits after: {fc_credits(fc, key)}")
    try:
        person = fc_parse(raw, url)
        if person.get("error"):
            log(f"lookup answer: {person['error']}")
        else:
            p = map_profile(person, url)
            log("mapped (counts / present): " + json.dumps({k: (len(v) if isinstance(v, list) else bool(v)) for k, v in p.items()}))
            first = p.get("about_short", "")
            ai_summaries([p])
            log(f"About summary: Gemini {'OK' if p.get('about_by') else 'NOT used'} "
                f"({p.get('about_by', 'no key or no About')}) | before: {len(first)} chars, after: {len(p.get('about_short', ''))} chars")
    except Exception as exc:  # noqa: BLE001
        log(f"mapping failed: {exc}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
