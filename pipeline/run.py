#!/usr/bin/env python3
"""Startup Radar: daily run.

  1. Reads every feed and Google News search in config/sources.json
  2. Keeps only new items (not seen in the last few days) and saves them, untouched,
     to data/raw/<date>.json  (the "original raw" file; only added to, never edited)
  3. Tags each item with Asha's sectors (code, no AI) and routes it:
       funding headlines  -> Gemini extracts the round -> data/deals.json
       sector articles    -> data/news.json      (titles + links only)
       incubator / grant / accelerator / launches -> data/signals.json
       deeptech headlines -> one Gemini pick a day -> data/spotlight.json
  4. Logs the run and each source's health in data/state.json

Free Gemini only, about 2-4 calls a day. Funding items that could not be sent to Gemini
(no key, limit reached) wait in state.json and are sent on the next run.

Usage (from the ashawebsite folder):
  python pipeline/run.py               normal run
  python pipeline/run.py --no-ai       collect and sort only, no Gemini
  python pipeline/run.py --spotlight   write today's spotlight again
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import time
from datetime import date as Date
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ai  # noqa: E402
import amounts  # noqa: E402
import common as c  # noqa: E402

STAGES = ["Pre-seed", "Seed", "Pre-Series A", "Series A", "Series B", "Series C", "Series D+",
          "Bridge", "Debt", "Grant", "Undisclosed"]
SIGNAL_GROUPS = {"incubator", "grant", "accelerator"}
SPOTLIGHT_GROUPS = {"deeptech", "incubator", "grant"}

FUNDING = re.compile(
    r"\b(raises?|raised|raising|bags|nabs|snags|secures?|garners|mops up|funding|fundraise|fund-raise|"
    r"series [a-f]|seed round|seed funding|pre-seed|pre-series|angel round|bridge round|led by|backed by)\b",
    re.I,
)
NOT_A_ROUND = re.compile(
    r"\b(ipo|drhp|listing|lists on|share price|stocks? to buy|q[1-4] results|quarterly results|mutual funds?|"
    r"nfo|sip|bonds?|bond sale|debt sale|ncds?|rights issue|qip|budget allocation|crude|brent)\b",
    re.I,
)
# General news feeds (group "sector") only send a headline to Gemini when it looks like a startup round.
# Sector News: market and consumer-gadget chatter is dropped, whatever sector words it contains.
MARKET_NOISE = re.compile(
    r"\b(stocks?|shares?|sensex|nifty|share price|target price|brokerage|buy rating|sell rating|multibagger|"
    r"smartphones?|iphone|galaxy|vs\.?|fiscal deficit|gdp|bond yields?|rupee|crude|brent|gold price|silver price|"
    r"ipo|q[1-4] results|quarterly results|dividend|earnings|market forecast|forecast 20\d\d|top \d+)\b",
    re.I,
)
# General feeds must show a real sector development to reach Sector News.
SECTOR_DEVELOPMENT = re.compile(
    r"\b(msmes?|scheme|policy|regulat\w*|rbi|sebi|irdai|ministry|government|launch(es|ed)?|pilot|"
    r"sector|industry|market size|report|survey|farmers?|patients?|students?|plant|factory|recycling|waste)\b",
    re.I,
)
# Incubator / grant items that name the institute but are not startup signals.
SIGNAL_NOISE = re.compile(
    r"\b(honorary|doctorate|convocation|alumni meet|placements?|lpa|job offer|loses job|admissions?|ranking|nirf|"
    r"cutoff|cat exam|campus in|quote of the day)\b",
    re.I,
)
STARTUP_WORDS = re.compile(
    r"\b(startups?|seed|pre-seed|series [a-f]|angel|venture|vc|led by|co-led|backed|founders?)\b", re.I)
NOISE = re.compile(
    r"horoscope|recipe|cricket|bollywood|box office|web series|ott release|live updates?:?\s*$|stocks to buy|"
    r"top gainers|top losers|share price today|gold rate today|silver rate today|petrol price|weather|lottery|"
    r"webinar|sponsored|partner content|brand ?connect|register (now|today)|deal of the day",
    re.I,
)
NOT_A_STARTUP = re.compile(r"\b(bank|government of|ministry)\b", re.I)

DEAL_PROMPT = """You extract startup funding rounds from news headlines and snippets for a venture capital firm.
Return only JSON:
{{"deals": [{{"ids": [0], "startup": "", "country": "", "website": "", "sector": "", "industry": "", "stage": "",
  "amount": "", "investors": [], "lead_investor": "", "founders": "", "valuation": ""}}]}}

Rules:
- One entry per funding round in which a private startup raised money. If several items describe the
  same round, return it once with all their ids.
- Skip: listed companies, IPOs, bond or debt issues by large lenders, mutual funds, acquisitions,
  stake sales, government budget news, and new funds raised BY venture capital firms.
- Roundup stories: extract each startup they name only when its own amount or investors are clearly stated.
  Never pair an investor with a startup unless the text says that investor backed that startup.
- "startup": the company's usual name.
- ONLY Indian startups (headquartered or mainly operating in India, including Indian founders' startups
  registered abroad but selling in India). Skip every startup from other countries.
- "country": "India" for the startups you return.
- "website": only if written in the text, else "".
- "sector": exactly one of: {sectors}.
- "industry": what the startup does, 2-6 specific words (e.g. "Rural e-pharmacy", "MSME invoice financing").
- "stage": exactly one of: {stages}. Use "Undisclosed" when not stated.
- "amount": as written, with currency (e.g. "₹100 Cr", "$15M"). "" if not stated.
- "investors": investor names as written (firms and named angel investors). [] if none are named.
- "lead_investor": the investor said to lead the round, else "".
- "founders": founder names if written, comma separated, else "".
- "valuation": only if stated, else "".
- Use only facts in the text. Never guess or add outside knowledge. If there are no rounds, return {{"deals": []}}."""

SPOTLIGHT_PROMPT = """You screen Indian deeptech startups for Asha Ventures, an Indian venture capital firm.

Asha's preferences:
- Thesis: technology businesses that serve India's emerging middle class and underserved people.
- Sectors: Healthcare (low-cost care, diagnostics, medical devices), Financial Services (inclusion, MSME credit),
  Sustainability (waste, recycling, circular economy, clean energy, batteries), Manufacturing (productivity,
  quality, supply chains, industrial automation, semiconductors), Consumer (affordable products), MSME Technology,
  Agriculture (farmer income, agri inputs, dairy), Education.
- Stage: young companies, pre-seed to Series A; cheques up to about ₹10 Cr. Companies that already raised
  ₹20-30 Cr or more are less relevant. Prefer IIT/IISc/IIM or other incubator spin-offs, grant winners
  (BIRAC, RDI Fund, DST NIDHI, MeitY SAMRIDH) and first rounds.
- Never: quantum computing, defence or weapons, companies building general-purpose agentic AI models,
  large established companies, apps that only use AI as a feature.

Deeptech means products built on hard science or engineering (devices, materials, chips, biotech,
robotics, energy storage, advanced manufacturing, applied AI hardware).

Pick 0 to 3 startups that are genuinely worth a closer look for Asha. Quality over quantity: return fewer,
or none, if the headlines do not contain good fits. Each pick must be a different startup.

Return only JSON:
{{"picks": [{{"name": "", "field": "", "origin": "", "what": "", "whyAsha": "", "stage": "", "founders": "", "headline": 0}}]}}

- "field": one or two words, e.g. "Medtech", "Agritech", "Battery tech".
- "origin": incubator, institute or lab behind it, e.g. "Incubated at IIT Madras". "" if not stated.
- "what": 2 plain sentences: what it builds and what is new.
- "whyAsha": 1 sentence on how it fits Asha's sectors and stage.
- "stage": funding or maturity if stated, e.g. "Seed, ₹12 Cr". "" if not stated.
- "founders": names if stated, else "".
- "headline": the number of the headline you used.
- Use only facts in the headlines. Never invent. Do not pick any of these, already featured: {featured}."""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def item_id(url: str) -> str:
    return hashlib.sha1(c.canonical_url(url).encode("utf-8")).hexdigest()[:12]


def ist_date(iso: str | None, fallback: str) -> str:
    if not iso:
        return fallback
    try:
        return datetime.fromisoformat(iso).astimezone(c.IST).date().isoformat()
    except ValueError:
        return fallback


def sector_matchers(cfg: dict) -> list[tuple[str, re.Pattern]]:
    out = []
    for s in cfg["sectors"]:
        words = sorted((re.escape(k) for k in s["keywords"]), key=len, reverse=True)
        out.append((s["name"], re.compile(r"(?<![a-z0-9])(" + "|".join(words) + r")(?![a-z0-9])", re.I)))
    return out


def tag_sectors(text: str, matchers) -> list[str]:
    return [name for name, rx in matchers if rx.search(text)]


def is_funding(text: str) -> bool:
    return bool(FUNDING.search(text)) and not NOT_A_ROUND.search(text)


def _s(v, limit: int = 200) -> str:
    return re.sub(r"\s+", " ", v).strip()[:limit] if isinstance(v, str) else ""


# ---------------------------------------------------------------------------
# 1. Collect
# ---------------------------------------------------------------------------


def collect(sources: dict, settings: dict, now: datetime, skip: set[str]) -> tuple[list[dict], dict]:
    """Reads every active source not in `skip` (sources already done today)."""
    items: list[dict] = []
    health: dict = {}
    stamp = now.isoformat(timespec="seconds")
    feed_cutoff = now - timedelta(hours=settings["feed_lookback_hours"])

    def add(entry: dict, src: dict, kind: str, cutoff: datetime) -> bool:
        title = c.clean_text(entry["title"])
        url = (entry.get("link") or "").strip()
        if not title or not url.startswith("http"):
            return False
        publisher = ""
        if kind == "search":
            title, publisher = c.split_publisher(title)
        published = c.parse_date(entry.get("date"))
        if published and (published < cutoff or published > now + timedelta(hours=3)):
            return False
        snippet = c.clean_text(entry.get("description"), limit=320)
        if kind == "search" or snippet.startswith(title[:40]):
            snippet = ""  # Google News snippets just repeat the title
        if src.get("funding_only") and not is_funding(f"{title} {snippet}"):
            return False
        items.append({
            "id": item_id(url), "title": title, "url": url, "source": src["name"],
            "publisher": publisher or src["name"], "group": src["group"],
            "region": src.get("region", "india"),
            "published": published.isoformat(timespec="seconds") if published else None,
            "snippet": snippet,
        })
        return True

    for src in sources["feeds"]:
        if src.get("active") is False or src["name"] in skip:
            continue
        try:
            entries = c.parse_feed(c.fetch(src["url"]))
        except Exception as exc:  # noqa: BLE001 - one bad source must not stop the run
            health[src["name"]] = {"kind": "feed", "ok": False, "items": 0, "error": str(exc)[:160], "at": stamp}
            c.log(f"  ! {src['name']}: {exc}")
            continue
        kept = sum(add(e, src, "feed", feed_cutoff) for e in entries)
        health[src["name"]] = {"kind": "feed", "ok": True, "items": kept, "error": "", "at": stamp}
        c.log(f"  ✓ {src['name']}: {kept} recent of {len(entries)}")

    pause = settings["google_news_pause_seconds"]
    for src in sources["searches"]:
        if src.get("active") is False or src["name"] in skip:
            continue
        time.sleep(pause)
        url = c.google_news_url(src["q"], src.get("days", 2))
        cutoff = now - timedelta(days=src.get("days", 2) + 1)
        try:
            try:
                data = c.fetch(url)
            except c.FetchError as exc:
                if exc.code != 429:
                    raise
                c.log(f"  … Google News busy, waiting {settings['google_news_retry_wait_seconds']}s")
                time.sleep(settings["google_news_retry_wait_seconds"])
                data = c.fetch(url)
            entries = c.parse_feed(data)
        except Exception as exc:  # noqa: BLE001
            health[src["name"]] = {"kind": "search", "ok": False, "items": 0, "error": str(exc)[:160], "at": stamp}
            c.log(f"  ! {src['name']}: {exc}")
            continue
        kept = sum(add(e, src, "search", cutoff) for e in entries[:40])
        health[src["name"]] = {"kind": "search", "ok": True, "items": kept, "error": "", "at": stamp}
        c.log(f"  ✓ {src['name']}: {kept}")
    return items, health


def seen_ids(today: str, days: int) -> set[str]:
    seen: set[str] = set()
    cutoff = (Date.fromisoformat(today) - timedelta(days=days)).isoformat()
    for path in c.RAW.glob("*.json"):
        if path.stem >= cutoff:
            for it in c.load_json(path, {}).get("items", []):
                seen.add(it["id"])
    return seen


def save_raw(today: str, new: list[dict]) -> None:
    """Append today's new items to data/raw/<today>.json. Existing items are never changed."""
    path = c.RAW / f"{today}.json"
    raw = c.load_json(path, {"date": today, "items": []})
    have = {i["id"] for i in raw["items"]}
    raw["items"].extend(i for i in new if i["id"] not in have)
    c.save_json(path, raw)


# ---------------------------------------------------------------------------
# 2. Deals (Gemini)
# ---------------------------------------------------------------------------


def group_same_story(items: list[dict]) -> list[dict]:
    """One representative per event; the others are kept under 'also' (more sources)."""
    out: list[dict] = []
    for it in items:
        for kept in out:
            if c.same_story(kept["title"], it["title"]):
                kept.setdefault("also", []).append(it)
                break
        else:
            out.append(dict(it))
    return out


def extract_deals(cands: list[dict], settings: dict, sector_names: list[str], today: str,
                  run: dict) -> tuple[list[dict], set[str]]:
    """Returns (deals, ids of items that were sent successfully)."""
    deals: list[dict] = []
    done: set[str] = set()
    system = DEAL_PROMPT.format(sectors=", ".join(sector_names), stages=", ".join(STAGES))
    size = settings["ai_batch_size"]
    for start in range(0, len(cands), size):
        batch = cands[start:start + size]
        lines = [f"{n} | {it['publisher']} | {it['region']} | {it['title']} | {it['snippet'][:260]}"
                 for n, it in enumerate(batch)]
        user = f"Today's date (India): {today}\n\nItems (id | source | region | headline | snippet):\n" + "\n".join(lines)
        try:
            result, model = ai.ask_json(system, user, settings["gemini_models"])
        except ai.AIError as exc:
            run["errors"].append(f"Deal extraction stopped: {exc}")
            c.log(f"  ! {exc}")
            break
        run["ai_calls"] += 1
        run["model"] = model
        for it in batch:
            done.add(it["id"])
            done.update(a["id"] for a in it.get("also", []))
        for d in result.get("deals", []) if isinstance(result, dict) else []:
            deal = clean_deal(d, batch, settings, sector_names, today)
            if deal:
                deals.append(deal)
    return deals, done


def clean_deal(d: dict, batch: list[dict], settings: dict, sector_names: list[str], today: str) -> dict | None:
    if not isinstance(d, dict):
        return None
    startup = _s(d.get("startup"), 120)
    if not startup or NOT_A_STARTUP.search(startup):
        return None
    ids = [i for i in d.get("ids", []) if isinstance(i, int) and 0 <= i < len(batch)]
    if not ids:
        return None
    items = []
    for i in ids:
        items.append(batch[i])
        items.extend(batch[i].get("also", []))
    first = batch[ids[0]]
    text = " ".join(f"{it['title']} {it['snippet']}" for it in items)
    amount = _s(d.get("amount"), 60)
    investors: list[str] = []
    for name in d.get("investors") if isinstance(d.get("investors"), list) else []:
        name = _s(name, 100)
        if name and c.norm(name) not in {c.norm(x) for x in investors}:
            investors.append(name)
    stage = _s(d.get("stage"), 30)
    if stage not in STAGES:
        stage = "Undisclosed"
    sector = _s(d.get("sector"), 40)
    if sector not in sector_names:
        sector = "Other"
    country = _s(d.get("country"), 40)
    if country.lower() != "india":
        return None  # India-focused: non-Indian startups are dropped
    region = "india"
    sources = []
    for it in items:
        if it["url"] not in {s["url"] for s in sources}:
            sources.append({"name": it["publisher"], "url": it["url"]})
    return {
        "id": f"{c.norm(startup).replace(' ', '-')}-{ist_date(first.get('published'), today)}",
        "date": ist_date(first.get("published"), today),
        "startup": startup,
        "website": _s(d.get("website"), 120),
        "sector": sector,
        "industry": _s(d.get("industry"), 80),
        "stage": stage,
        "amount": amount,
        "amount_inr_cr": amounts.to_inr_crore(amount, settings["usd_to_inr"], settings["eur_to_inr"]),
        "investors": investors,
        "lead_investor": _s(d.get("lead_investor"), 100),
        "founders": _s(d.get("founders"), 200),
        "valuation": _s(d.get("valuation"), 60),
        "country": country,
        "region": region,
        "source": first["publisher"],
        "source_url": first["url"],
        "sources": sources[:5],
        "check": bool(amount) and not amounts.amount_in_text(amount, text),
        "added": today,
    }


def merge_deals(existing: list[dict], new: list[dict], merge_days: int) -> int:
    """Same startup within merge_days = the same round: fill blanks, add investors and sources."""
    added = 0
    for nd in new:
        key = c.norm(nd["startup"])
        match = None
        for od in existing:
            gap = abs((Date.fromisoformat(nd["date"]) - Date.fromisoformat(od["date"])).days)
            if c.norm(od["startup"]) == key and gap <= merge_days:
                match = od
                break
        if match is None:
            existing.append(nd)
            added += 1
            continue
        known = {c.norm(i) for i in match["investors"]}
        match["investors"] += [i for i in nd["investors"] if c.norm(i) not in known]
        for f in ("website", "industry", "amount", "lead_investor", "founders", "valuation"):
            if not match.get(f) and nd.get(f):
                match[f] = nd[f]
        if match.get("stage") == "Undisclosed" and nd["stage"] != "Undisclosed":
            match["stage"] = nd["stage"]
        if match.get("amount_inr_cr") is None:
            match["amount_inr_cr"] = nd["amount_inr_cr"]
            match["check"] = nd["check"]
        urls = {s["url"] for s in match.get("sources", [])}
        match.setdefault("sources", []).extend(s for s in nd["sources"] if s["url"] not in urls)
        match["sources"] = match["sources"][:8]
    existing.sort(key=lambda d: (d["date"], d.get("added", "")), reverse=True)
    return added


# ---------------------------------------------------------------------------
# 3. Spotlight (Gemini, once a day)
# ---------------------------------------------------------------------------


def spotlight(today: str, settings: dict, run: dict, force: bool) -> None:
    path = c.DATA / "spotlight.json"
    data = c.load_json(path, {"spotlights": []})
    if not force and (today in data.get("checked", []) or any(s["date"] == today for s in data["spotlights"])):
        c.log("  spotlight already written today")
        return
    cutoff = (Date.fromisoformat(today) - timedelta(days=4)).isoformat()
    # Early-stage rounds found in the last 7 days are strong candidates too (pre-seed to Series A, or ≤ ₹30 Cr).
    deal_cut = (Date.fromisoformat(today) - timedelta(days=7)).isoformat()
    early_urls = {
        s["url"] for d in c.load_json(c.DATA / "deals.json", {"deals": []})["deals"]
        if d["date"] >= deal_cut and (d.get("stage") in ("Pre-seed", "Seed", "Pre-Series A", "Series A")
                                      or (d.get("amount_inr_cr") or 999) <= 30)
        for s in d.get("sources", [])
    }
    rounds: list[dict] = []
    heads: list[dict] = []
    for p in sorted(c.RAW.glob("*.json"), reverse=True):
        if p.stem < deal_cut:
            break
        for i in c.load_json(p, {}).get("items", []):
            if i["url"] in early_urls:
                rounds.append(i)
            elif p.stem >= cutoff and i["group"] in SPOTLIGHT_GROUPS:
                heads.append(i)
    heads = rounds + heads  # funding rounds first
    picked: list[dict] = []
    for h in heads:
        if not any(c.same_story(h["title"], k["title"]) for k in picked):
            picked.append(h)
    picked = picked[:45]
    if not picked:
        c.log("  no deeptech headlines for a spotlight")
        return
    repeat_cut = (Date.fromisoformat(today) - timedelta(days=settings["spotlight_repeat_days"])).isoformat()
    featured = [s["name"] for s in data["spotlights"] if s["date"] >= repeat_cut and s["date"] != today]
    system = SPOTLIGHT_PROMPT.format(featured=", ".join(featured) or "none")
    user = "Headlines (number | source | headline | snippet):\n" + "\n".join(
        f"{n} | {h['publisher']} | {h['title']} | {h['snippet'][:200]}" for n, h in enumerate(picked))
    try:
        result, model = ai.ask_json(system, user, settings["gemini_models"])
    except ai.AIError as exc:
        run["errors"].append(f"Spotlight skipped: {exc}")
        c.log(f"  ! spotlight: {exc}")
        return
    run["ai_calls"] += 1
    run["model"] = model
    entries, names = [], set()
    for p in (result.get("picks") or [])[:3] if isinstance(result, dict) else []:
        if not isinstance(p, dict):
            continue
        name = _s(p.get("name"), 100)
        idx = p.get("headline")
        if not name or c.norm(name) in names or not isinstance(idx, int) or not 0 <= idx < len(picked):
            continue
        names.add(c.norm(name))
        src = picked[idx]
        entries.append({
            "date": today, "name": name, "field": _s(p.get("field"), 40), "origin": _s(p.get("origin"), 120),
            "what": _s(p.get("what"), 600), "whyAsha": _s(p.get("whyAsha"), 400),
            "stage": _s(p.get("stage"), 120), "founders": _s(p.get("founders"), 200),
            "source": src["publisher"], "source_url": src["url"], "headline": src["title"],
        })
    # Remember the day was checked even with 0 picks, so later runs today do not ask Gemini again.
    data["checked"] = sorted(set(data.get("checked", [])) | {today})[-60:]
    data["spotlights"] = [s for s in data["spotlights"] if s["date"] != today] + entries
    data["spotlights"].sort(key=lambda s: s["date"], reverse=True)
    c.save_json(path, data)
    c.log(f"  spotlight: {', '.join(e['name'] for e in entries) or 'no startup worth a look today'}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def sort_items(items: list[dict], sources: dict, matchers, today: str) -> tuple[list, list, list]:
    """Code rules only (no AI). Returns (sector news, signals, funding headlines for Gemini)."""
    # A signal must name the incubator / grant / accelerator searched for (any quoted phrase of the search,
    # or the search's optional "must" text). Stops loose Google News matches.
    names = {s["name"]: ([s["must"]] if s.get("must") else re.findall(r'"([^"]+)"', s["q"]))
             for s in sources.get("searches", [])}
    feed_names = {f["name"] for f in sources.get("feeds", [])}
    news, signals, funding_items = [], [], []
    for it in items:
        text = f"{it['title']} {it['snippet']}"
        if NOISE.search(it["title"]):
            continue
        tags = tag_sectors(text, matchers)
        base = {"id": it["id"], "date": ist_date(it["published"], today), "published": it["published"],
                "title": it["title"], "url": it["url"], "source": it["source"], "publisher": it["publisher"],
                "region": it["region"], "sectors": tags}
        funding = is_funding(text) and it["group"] != "launches"
        if funding and it["group"] in ("sector", "deeptech") and not STARTUP_WORDS.search(text):
            funding = False
        if funding:
            funding_items.append(it)
        if it["group"] in SIGNAL_GROUPS:
            phrases = names.get(it["source"]) or []
            named = not phrases or any(
                re.search(rf"(?<![a-z0-9]){re.escape(p.lower())}(?![a-z0-9])", it["title"].lower()) for p in phrases)
            if named and not SIGNAL_NOISE.search(it["title"]):
                signals.append({**base, "kind": it["group"]})
        elif it["group"] == "launches" and tags and re.search(r"\bindia(n)?\b", text, re.I):
            signals.append({**base, "kind": "launch"})
        elif not funding and tags and is_sector_news(it, text, feed_names):
            news.append(base)
    return news, signals, funding_items


def is_sector_news(it: dict, text: str, feed_names: set[str]) -> bool:
    """Sector News keeps industry developments, not market chatter.
    - Asha sector searches (Google News): already on topic, only market noise is removed.
    - General feeds (ET/Mint economy, markets, industry, tech): must be about startups or a real sector development."""
    if MARKET_NOISE.search(it["title"]):
        return False
    if it["group"] == "sector" and it["source"] not in feed_names:
        return True
    if it["group"] in ("sector", "funding"):
        return bool(STARTUP_WORDS.search(text) or SECTOR_DEVELOPMENT.search(text))
    return False


def upsert_list(path: Path, new: list[dict], keep_days: int, today: str) -> int:
    """Add new items to a working file (news.json / signals.json), skip repeats, drop old ones."""
    data = c.load_json(path, {"items": []})
    cutoff = (Date.fromisoformat(today) - timedelta(days=keep_days)).isoformat()
    items = [i for i in data["items"] if i["date"] >= cutoff]
    have = {i["id"] for i in items}
    recent = [i for i in items if i["date"] >= (Date.fromisoformat(today) - timedelta(days=3)).isoformat()]
    added = 0
    for n in new:
        if n["id"] in have or any(c.same_story(n["title"], r["title"]) for r in recent):
            continue
        items.append(n)
        recent.append(n)
        have.add(n["id"])
        added += 1
    items.sort(key=lambda i: (i["date"], i.get("published") or ""), reverse=True)
    c.save_json(path, {"items": items})
    return added


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-ai", action="store_true", help="collect and sort only, no Gemini calls")
    ap.add_argument("--spotlight", action="store_true", help="write today's spotlight again")
    ap.add_argument("--rebuild-deals", action="store_true",
                    help="with --rebuild: also re-extract every deal from data/raw (a few Gemini calls)")
    ap.add_argument("--force", action="store_true", help="read every source again, even those already done today")
    ap.add_argument("--rebuild", action="store_true",
                    help="after changing sorting rules: rebuild news, signals and the Gemini queue from data/raw")
    args = ap.parse_args(argv)

    c.load_env(c.ROOT / ".env")
    settings = c.load_json(c.CONFIG / "settings.json", {})
    sources = c.load_json(c.CONFIG / "sources.json", {})
    sector_cfg = c.load_json(c.CONFIG / "sectors.json", {"sectors": []})
    matchers = sector_matchers(sector_cfg)
    sector_names = [s["name"] for s in sector_cfg["sectors"]] + ["Deeptech", "Other"]

    now = datetime.now(timezone.utc)
    today = now.astimezone(c.IST).date().isoformat()
    use_ai = not args.no_ai and ai.has_key()
    run = {"started": now.astimezone(c.IST).isoformat(timespec="seconds"), "date": today, "ai": use_ai,
           "items_seen": 0, "items_new": 0, "deals_added": 0, "news_added": 0, "signals_added": 0,
           "ai_calls": 0, "model": "", "pending_left": 0, "errors": []}
    if not args.no_ai and not use_ai:
        run["errors"].append("No GEMINI_API_KEY in .env, so deals and spotlight were skipped (items wait for the next run).")

    state = c.load_json(c.DATA / "state.json", {"runs": [], "sources": {}, "pending": []})
    if args.rebuild:
        items, health = [], {}  # offline: only re-sort what is already in data/raw
    else:
        # Run as often as you like: a source that worked today is skipped, a failed one is tried again.
        done = set() if args.force else {
            name for name, h in state.get("sources", {}).items()
            if h.get("ok") and ist_date(h.get("at"), "") == today}
        active = [s["name"] for s in sources["feeds"] + sources["searches"] if s.get("active") is not False]
        due = [n for n in active if n not in done]
        spot = c.load_json(c.DATA / "spotlight.json", {"spotlights": []})
        spot_done = today in spot.get("checked", []) or any(s["date"] == today for s in spot["spotlights"])
        if not due and not state.get("pending") and (spot_done or not use_ai) and not args.spotlight:
            c.log("All done for today: every source read, no headlines waiting for Gemini, spotlight written.")
            return 0
        c.log(f"1/4 Collecting {len(due)} sources ({len(done)} already done today) …")
        items, health = collect(sources, settings, now, done)
    run["items_seen"] = len(items)

    seen = seen_ids(today, settings["seen_days"])
    new, ids = [], set()
    for it in items:
        if it["id"] in seen or it["id"] in ids:
            continue
        ids.add(it["id"])
        new.append(it)
    run["items_new"] = len(new)
    save_raw(today, new)
    if not args.rebuild:
        c.log(f"  {len(new)} new of {len(items)} collected")

    c.log("2/4 Sorting (code rules) …")
    pending = list(state.get("pending", []))
    to_sort = new
    if args.rebuild:
        # Rules changed: rebuild the working files from the raw originals. Deals are kept.
        c.log("  rebuilding news, signals and the Gemini queue from data/raw …")
        to_sort = [i for p in sorted(c.RAW.glob("*.json")) for i in c.load_json(p, {}).get("items", [])]
        if args.rebuild_deals:
            # Deals are a working file too: start it again from the raw originals (a few Gemini calls).
            c.save_json(c.DATA / "deals.json", {"schema": 1, "deals": []})
        dealt = {s["url"] for d in c.load_json(c.DATA / "deals.json", {"deals": []})["deals"] for s in d.get("sources", [])}
        if args.rebuild_deals:
            pending = []  # the whole Gemini queue is rebuilt from raw
        for name in ("news.json", "signals.json"):
            c.save_json(c.DATA / name, {"items": []})
    news, signals, funding_items = sort_items(to_sort, sources, matchers, today)
    if args.rebuild:
        # A plain rebuild keeps the existing Gemini queue: headlines Gemini already read are not sent again.
        funding_items = [f for f in funding_items if f["url"] not in dealt] if args.rebuild_deals else []
    pending += funding_items
    run["news_added"] = upsert_list(c.DATA / "news.json", news, settings["news_keep_days"], today)
    run["signals_added"] = upsert_list(c.DATA / "signals.json", signals, settings["signals_keep_days"], today)

    c.log("3/4 Funding rounds …")
    uniq, pids = [], set()
    for it in pending:
        if it["id"] not in pids:
            pids.add(it["id"])
            uniq.append(it)
    pending = uniq
    if use_ai and pending:
        cands = group_same_story(pending)[: settings["max_funding_items_per_run"]]
        deals, done = extract_deals(cands, settings, sector_names, today, run)
        store = c.load_json(c.DATA / "deals.json", {"schema": 1, "deals": []})
        run["deals_added"] = merge_deals(store["deals"], deals, settings["deal_merge_days"])
        c.save_json(c.DATA / "deals.json", store)
        pending = [p for p in pending if p["id"] not in done]
        c.log(f"  {run['deals_added']} new deals ({len(deals)} rounds read)")
    run["pending_left"] = len(pending)

    c.log("4/4 Deeptech spotlight …")
    if use_ai:
        spotlight(today, settings, run, args.spotlight)

    run["finished"] = datetime.now(timezone.utc).astimezone(c.IST).isoformat(timespec="seconds")
    state["runs"] = ([run] + state.get("runs", []))[:30]
    state["sources"] = {**state.get("sources", {}), **health}
    state["pending"] = pending[-300:]
    c.save_json(c.DATA / "state.json", state)
    c.log(f"Done: {run['items_new']} new items, {run['deals_added']} deals, {run['news_added']} news, "
          f"{run['signals_added']} signals, {run['ai_calls']} Gemini calls.")
    for e in run["errors"]:
        c.log(f"  note: {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
