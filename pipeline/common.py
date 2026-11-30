"""Shared helpers: paths, JSON files, fetching and parsing feeds, duplicate detection.

Standard library only (nothing to pip install). Feed parsing and duplicate rules are
ported from yogesh-research/scripts/news/build_brief.py.
"""

from __future__ import annotations

import gzip
import html
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from pathlib import Path

PIPELINE = Path(__file__).resolve().parent
ROOT = PIPELINE.parent  # ashawebsite/
CONFIG = PIPELINE / "config"
DATA = ROOT / "data"
RAW = DATA / "raw"

IST = timezone(timedelta(hours=5, minutes=30))
USER_AGENT = "Mozilla/5.0 (compatible; StartupRadar/1.0; startup news reader)"


def log(msg: str) -> None:
    print(msg, flush=True)


def now_ist() -> datetime:
    return datetime.now(timezone.utc).astimezone(IST)


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{path} is not valid JSON ({exc}). Fix or delete it.") from exc


def save_json(path: Path, data) -> None:
    """Write via a temp file and swap it in, so a crash never leaves half a file.
    The temp file is removed by the swap: no extra copies are kept."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def load_env(path: Path) -> None:
    """Read KEY=value lines from .env into the environment (without overriding real env vars)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


# ---------------------------------------------------------------------------
# Fetching
# ---------------------------------------------------------------------------


class FetchError(RuntimeError):
    def __init__(self, msg: str, code: int | None = None):
        super().__init__(msg)
        self.code = code


def fetch(url: str, timeout: int = 25, retries: int = 1) -> bytes:
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
                if resp.headers.get("Content-Encoding", "").lower() == "gzip" or data[:2] == b"\x1f\x8b":
                    data = gzip.decompress(data)
                return data
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                raise FetchError("HTTP 429 (too many requests)", 429) from exc
            last = exc
        except Exception as exc:  # noqa: BLE001 - any network problem: retry, then give up
            last = exc
        if attempt < retries:
            time.sleep(2 * (attempt + 1))
    raise FetchError(f"fetch failed: {last}")


def google_news_url(query: str, days: int) -> str:
    q = f"{query} when:{max(1, int(days))}d"
    return "https://news.google.com/rss/search?" + urllib.parse.urlencode(
        {"q": q, "hl": "en-IN", "gl": "IN", "ceid": "IN:en"}
    )


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


def clean_text(raw: str | None, limit: int | None = None) -> str:
    if not raw:
        return ""
    text = re.sub(r"<!\[CDATA\[|\]\]>", "", raw)
    text = re.sub(r"<(script|style)\b.*?</\1>", " ", text, flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(html.unescape(text))
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"The post .{0,200}? appeared first on .{0,80}?\.?$", "", text).strip()
    if limit and len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0] + "…"
    return text


def parse_date(raw: str | None) -> datetime | None:
    if not raw:
        return None
    raw = raw.strip()
    try:
        dt = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        dt = None
    if dt is None:
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _child_text(el: ET.Element, *names: str) -> str | None:
    for child in el:
        if _local(child.tag) in names:
            text = "".join(child.itertext()).strip()
            if text:
                return text
    return None


def _atom_link(el: ET.Element) -> str | None:
    fallback = None
    for child in el:
        if _local(child.tag) == "link":
            href = child.get("href")
            if href and child.get("rel", "alternate") == "alternate":
                return href
            if href and not fallback:
                fallback = href
            if not href and (child.text or "").strip():
                return child.text.strip()
    return fallback


def parse_feed(data: bytes) -> list[dict]:
    """RSS 2.0 / RSS 1.0 / Atom. Falls back to regex for broken XML."""
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return _parse_feed_regex(data.decode("utf-8", errors="replace"))
    out = []
    for el in (e for e in root.iter() if _local(e.tag) in ("item", "entry")):
        title = _child_text(el, "title")
        link = _atom_link(el) if _local(el.tag) == "entry" else (_child_text(el, "link") or _atom_link(el))
        if not link:
            guid = _child_text(el, "guid")
            if guid and guid.startswith("http"):
                link = guid
        desc = _child_text(el, "description", "summary", "encoded", "content")
        date = _child_text(el, "pubdate", "published", "updated", "date")
        if title and link:
            out.append({"title": title, "link": link.strip(), "description": desc, "date": date})
    return out


def _parse_feed_regex(text: str) -> list[dict]:
    def grab(block: str, tag: str) -> str | None:
        m = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", block, flags=re.S | re.I)
        return m.group(1).strip() if m else None

    out = []
    for block in re.findall(r"<(?:item|entry)\b[^>]*>(.*?)</(?:item|entry)>", text, flags=re.S | re.I):
        title = grab(block, "title")
        link = grab(block, "link")
        if not link:
            m = re.search(r"<link\b[^>]*href=[\"']([^\"']+)[\"']", block, flags=re.I)
            link = m.group(1) if m else None
        desc = grab(block, "description") or grab(block, "summary") or grab(block, "content:encoded")
        date = grab(block, "pubDate") or grab(block, "published") or grab(block, "updated") or grab(block, "dc:date")
        if title and link:
            out.append({"title": clean_text(title), "link": clean_text(link), "description": desc,
                        "date": clean_text(date) if date else None})
    return out


def split_publisher(title: str) -> tuple[str, str]:
    """Google News titles end with ' - Publisher'. Returns (title, publisher)."""
    m = re.match(r"^(.*\S)\s+[-–—]\s+([^-–—]{2,60})$", title)
    if m:
        return m.group(1), m.group(2).strip()
    return title, ""


# ---------------------------------------------------------------------------
# Duplicates
# ---------------------------------------------------------------------------


def canonical_url(url: str) -> str:
    p = urllib.parse.urlsplit(url)
    query = "&".join(
        q for q in p.query.split("&") if q and not q.lower().startswith(("utm_", "ref=", "from=", "fbclid", "oc="))
    )
    return urllib.parse.urlunsplit((p.scheme, p.netloc.lower(), p.path.rstrip("/"), query, ""))


def norm(name: str) -> str:
    """Name used to compare startups: lower case, no punctuation, no .ai/.in/technologies suffixes."""
    s = name.lower().strip()
    s = re.sub(r"\.(ai|in|io|com|co|app|tech)\b", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    s = re.sub(r"\b(pvt|private|ltd|limited|technologies|technology|tech|labs|inc|india)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


_STOP = set("a an the of to in on for and or with by at from as is are was be its it this that after over into new says said will".split())
_UNITS = {"crore": "cr", "crores": "cr", "million": "mn", "m": "mn", "billion": "bn", "b": "bn",
          "rs": "", "inr": "", "usd": "", "₹": "", "$": ""}
_GENERIC = set(
    "raises raised raise bags secures funding fund funds round series seed pre led by investors investment invest "
    "startup startups fintech edtech healthtech saas ai d2c ev quick commerce platform company firm firms india indian "
    "cr mn bn lakh crore million billion new launches launch shuts down closes ipo acquires acquisition stake shares "
    "revenue profit loss fy26 fy27 rbi sebi rate rates market markets report says plans set amid".split()
)


def _ordered_tokens(s: str) -> list[str]:
    s = s.lower().replace("₹", " ₹ ").replace("$", " $ ")
    s = re.sub(r"(\d)(cr|mn|m|bn|b|k)\b", r"\1 \2", s)
    out: list[str] = []
    for w in re.findall(r"[a-z0-9₹$]+", s):
        w = _UNITS.get(w, w)
        if w and w not in _STOP and (len(w) > 1 or w.isdigit()) and w not in out:
            out.append(w)
    return out


def _subject(tokens: list[str]) -> str | None:
    for w in tokens:
        if w.isalpha() and w not in _GENERIC:
            return w
    return None


def same_story(a: str, b: str) -> bool:
    """True when two headlines describe the same event (ported rule)."""
    la, lb = _ordered_tokens(a), _ordered_tokens(b)
    if not la or not lb:
        return False
    sa, sb = _subject(la), _subject(lb)
    if sa and sb and sa != sb and sa not in lb and sb not in la:
        return False
    ta, tb = set(la), set(lb)
    if len(ta & tb) / len(ta | tb) >= 0.55:
        return True
    da, db = ta - _GENERIC, tb - _GENERIC
    overlap = len(ta & tb) / min(len(ta), len(tb))
    if da and db and overlap >= 0.6 and len(da & db) / len(da | db) >= 0.5:
        return True
    return SequenceMatcher(None, a.lower(), b.lower()).ratio() >= 0.82
