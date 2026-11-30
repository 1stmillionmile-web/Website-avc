"""Stealth founders: fill a few LinkedIn profiles a day into the sheets saved in the private data repo.

Runs inside the private data repo's GitHub Actions (see stealth/data-repo/.github/workflows/fill.yml).
No LinkedIn login and no browser: profiles come from an Apify "no cookies" profile actor.

    python fill.py --data <path to data repo checkout> [--count N] [--no-wait]

Data repo layout (written by the website, except profiles.json and state.json):
    config.json                      per_day, per_run, actor, actor_input, max_attempts
    state.json                       today's count, last runs, last error         (this script)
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
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

IST = timezone(timedelta(hours=5, minutes=30))
DEFAULT_CONFIG = {
    "per_day": 7,
    "per_run": 1,
    "per_month": 199,  # Apify free plan: harvestapi allows 200 profiles; stay under it
    "max_attempts": 2,
    "actor": "harvestapi/linkedin-profile-scraper",
    "actor_input": {"profileScraperMode": "Profile details no email ($4 per 1k)", "queries": "{urls}"},
    "max_wait_minutes": 25,
    "max_charge_usd_per_run": 0.05,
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


def experiences(p: dict) -> list[dict]:
    items = _get(p, "experience", "experiences", "positions", "position") or []
    out = []
    for e in items if isinstance(items, list) else []:
        if not isinstance(e, dict):
            continue
        company = _get(e, "companyName", "company.name", "company", "organisation", "organization")
        if isinstance(company, dict):
            company = company.get("name")
        title = _get(e, "position", "title", "jobTitle", "role")
        start = _date_text(_get(e, "startDate", "started_at", "jobStartedOn", "starts_at", "start"))
        end_raw = _get(e, "endDate", "ended_at", "jobEndedOn", "ends_at", "end")
        current = e.get("jobStillWorking") is True or e.get("current") is True or e.get("isCurrent") is True
        end = _date_text(end_raw) or ("Present" if (current or start) else "")
        duration = _get(e, "duration", "currentJobDuration") or ""
        if not company and not title:
            continue
        out.append({"company": str(company or "").strip(), "title": str(title or "").strip(),
                    "start": start, "end": end, "duration": str(duration).strip()})
    return out


def educations(p: dict) -> list[dict]:
    items = _get(p, "education", "educations", "schools") or []
    out = []
    for e in items if isinstance(items, list) else []:
        if not isinstance(e, dict):
            continue
        school = _get(e, "schoolName", "school.name", "school", "title", "institution")
        if isinstance(school, dict):
            school = school.get("name")
        degree = _get(e, "degree", "degreeName", "subtitle")
        field = _get(e, "fieldOfStudy", "field", "field_of_study")
        year = _year(_get(e, "endDate", "ended_at", "ends_at", "end")) or _year(_get(e, "period", "dateRange", "caption"))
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


def map_profile(p: dict, url: str) -> dict:
    exps = experiences(p)
    edus = educations(p)
    name = _get(p, "fullName", "full_name", "name") or " ".join(
        str(x) for x in (_get(p, "firstName", "first_name"), _get(p, "lastName", "last_name")) if x)
    loc = _get(p, "location.linkedinText", "location.default", "location", "addressWithCountry", "geoLocationName")
    if isinstance(loc, dict):
        loc = ", ".join(str(v) for v in (loc.get("city"), loc.get("region") or loc.get("state"), loc.get("country")) if v)
    conns = to_int(_get(p, "connectionsCount", "connections_count", "connections"))
    about = str(_get(p, "about", "summary", "description") or "").strip()
    first = exps[0] if exps else None
    return {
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


def run_actor(cfg: dict, urls: list[str], token: str) -> list[dict]:
    actor = cfg["actor"].replace("/", "~")
    # maxTotalChargeUsd: Apify stops the run before it costs more than this (guards against price rises).
    cap = float(cfg.get("max_charge_usd_per_run", 0.05))
    api = (f"https://api.apify.com/v2/acts/{urllib.parse.quote(actor)}/run-sync-get-dataset-items"
           f"?timeout=240&format=json&maxTotalChargeUsd={cap:.2f}")
    body = json.dumps(build_input(cfg["actor_input"], urls)).encode("utf-8")
    req = urllib.request.Request(api, data=body, method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            items = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        if exc.code in (401, 403):
            raise StopRun(f"Apify refused the token (HTTP {exc.code}). Check the APIFY_TOKEN secret. {detail}") from exc
        if exc.code == 402:
            raise StopRun(f"Apify credit or plan limit used up (HTTP 402). {detail}") from exc
        raise FetchError(f"Apify HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise FetchError(f"Apify did not answer: {exc}") from exc
    return [x for x in items if isinstance(x, dict)] if isinstance(items, list) else []


class StopRun(RuntimeError):
    """Problem that retrying won't fix (bad token, no credit): leave the rows untouched."""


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

def queue(data: Path, cfg: dict, today: str) -> list[tuple[str, int, str]]:
    """(sheet id, row number, url) still to fill, oldest sheet first, top row first."""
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
            if prev and (prev.get("status") != "error" or prev.get("attempts", 0) >= cfg["max_attempts"]
                         or prev.get("tried_on") == today):
                continue
            out.append((sid, row["r"], url))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="checkout of the private data repo")
    ap.add_argument("--count", type=int, default=0, help="manual run: fill this many now, ignoring the daily cap")
    ap.add_argument("--no-wait", action="store_true", help="skip the random start delay")
    args = ap.parse_args()
    data = Path(args.data)
    cfg = {**DEFAULT_CONFIG, **read_json(data / "config.json", {})}
    now = datetime.now(IST)
    today = now.strftime("%Y-%m-%d")
    state = read_json(data / "state.json", {})
    if state.get("today") != today:
        state.update(today=today, done_today=0)
    if state.get("month") != today[:7]:
        state.update(month=today[:7], done_month=0)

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

    manual = args.count > 0
    month_left = int(cfg["per_month"]) - state.get("done_month", 0)
    if month_left <= 0:  # applies to manual runs too: protects the free plan
        return finish(f"Monthly limit reached ({cfg['per_month']}). Lookups resume on the 1st.")
    room = args.count if manual else min(int(cfg["per_run"]), int(cfg["per_day"]) - state.get("done_today", 0))
    room = min(room, month_left)
    if room <= 0:
        return finish(f"Daily limit reached ({cfg['per_day']}).")
    todo = queue(data, cfg, today)[:room]
    if not todo:
        return finish("Nothing waiting: every row with a LinkedIn link is filled.")
    token = os.environ.get("APIFY_TOKEN", "").strip()
    if not token:
        return finish("Not run: add the APIFY_TOKEN secret to the data repo.", errors=["APIFY_TOKEN secret is missing"])

    if not manual and not args.no_wait and cfg.get("max_wait_minutes"):
        wait = random.randint(0, int(cfg["max_wait_minutes"]) * 60)  # a different time each day
        log(f"Waiting {wait // 60} min before starting.")
        time.sleep(wait)

    urls = [u for _, _, u in todo]
    log(f"Looking up {len(urls)} profile(s).")
    errors: list[str] = []
    try:
        found = match_items(run_actor(cfg, urls, token), urls)
    except StopRun as exc:
        return finish("Stopped: " + str(exc)[:200], errors=[str(exc)])
    except FetchError as exc:
        found, errors = None, [str(exc)]
    stamp = datetime.now(IST).isoformat(timespec="seconds")
    results = []
    by_sheet: dict[str, dict] = {}
    for sid, r, url in todo:
        path = data / "sheets" / sid / "profiles.json"
        if not path.parent.exists():  # sheet deleted on the site meanwhile
            continue
        book = by_sheet.setdefault(sid, read_json(path, {"profiles": {}}))
        prev = book["profiles"].get(str(r), {})
        if found is None:
            entry = {"status": "error", "url": url, "message": errors[0][:200]}
        elif url in found and not is_error_item(found[url]):
            entry = map_profile(found[url], url)
            results.append(entry)
        else:
            item = found.get(url) or {}
            msg = str(item.get("error") or item.get("errorMessage") or "Profile not returned (private, removed or wrong link)")
            entry = {"status": "not_found", "url": url, "message": msg[:200]}
        entry.update(filled_at=stamp, tried_on=today, attempts=prev.get("attempts", 0) + 1)
        book["profiles"][str(r)] = entry
    ai_summaries(results)
    for p in results:
        p.pop("about_raw", None)  # keep only the short summary (storage rule: conclusions, not copies)
    for sid, book in by_sheet.items():
        book["updated_at"] = stamp
        write_json(data / "sheets" / sid / "profiles.json", book)
    done = [by_sheet[sid]["profiles"][str(r)] for sid, r, _ in todo if sid in by_sheet]
    looked = sum(1 for e in done if e["status"] != "error")
    state["done_today"] = state.get("done_today", 0) + looked
    state["done_month"] = state.get("done_month", 0) + len(done)  # every attempt may be billed
    state["filled_total"] = state.get("filled_total", 0) + len(results)
    return finish(f"Done: {len(results)} filled, {looked - len(results)} not found, {len(done) - looked} to retry.",
                  filled=len(results), errors=errors)


if __name__ == "__main__":
    sys.exit(main())
