"""Money in headlines: convert to ₹ crore in code (never trust the AI's arithmetic)."""

from __future__ import annotations

import re

_NUM = r"(\d[\d,]*(?:\.\d+)?)"
# Ranges like "12-15 Mn" use the lower number; "110-Cr" style hyphens before the unit are allowed.
_RANGE = r"(?:\s*(?:-|–|to)\s*\$?\d[\d,]*(?:\.\d+)?)?\s*-?\s*"

_INR = re.compile(
    rf"(?:₹|rs\.?|inr)\s*{_NUM}{_RANGE}(crore|crores|cr|lakh|lakhs|lac|mn|million|bn|billion|k)?\b"
    rf"|{_NUM}{_RANGE}(crore|crores|cr|lakh|lakhs)\b",
    re.I,
)
_USD = re.compile(rf"(?:us\$|\$|usd)\s*{_NUM}{_RANGE}(mn|million|m|bn|billion|b|k|thousand)?\b", re.I)
_EUR = re.compile(rf"(?:€|eur)\s*{_NUM}{_RANGE}(mn|million|m|bn|billion|b|k)?\b", re.I)
_GBP = re.compile(rf"(?:£|gbp)\s*{_NUM}{_RANGE}(mn|million|m|bn|billion|b|k)?\b", re.I)


def _f(s: str) -> float:
    return float(s.replace(",", ""))


def _inr_cr(value: float, unit: str | None) -> float:
    u = (unit or "").lower()
    if u in ("crore", "crores", "cr"):
        return value
    if u in ("lakh", "lakhs", "lac"):
        return value / 100
    if u in ("mn", "million"):
        return value / 10            # ₹1 million = ₹0.1 crore
    if u in ("bn", "billion"):
        return value * 100
    if u == "k":
        return value / 10_000
    return value / 1e7               # plain rupees


def _foreign_cr(value: float, unit: str | None, rate: float) -> float:
    u = (unit or "").lower()
    mult = {"mn": 1e6, "million": 1e6, "m": 1e6, "bn": 1e9, "billion": 1e9, "b": 1e9,
            "k": 1e3, "thousand": 1e3}.get(u, 1.0)
    return value * mult * rate / 1e7


def to_inr_crore(amount: str, usd_to_inr: float, eur_to_inr: float, gbp_to_inr: float = 112.0) -> float | None:
    """'₹100 Cr' -> 100.0, '$15M' -> 132.0 (at 88), 'Rs 50 lakh' -> 0.5. None if no amount."""
    if not amount:
        return None
    text = amount.strip()
    for rx, rate in ((_USD, usd_to_inr), (_EUR, eur_to_inr), (_GBP, gbp_to_inr)):
        m = rx.search(text)
        if m:
            return round(_foreign_cr(_f(m.group(1)), m.group(2), rate), 2)
    m = _INR.search(text)
    if m:
        if m.group(1):
            return round(_inr_cr(_f(m.group(1)), m.group(2)), 2)
        return round(_inr_cr(_f(m.group(3)), m.group(4)), 2)
    return None


def amount_in_text(amount: str, text: str) -> bool:
    """Does the main number of the AI's amount appear in the article text? Guards against made-up figures."""
    nums = re.findall(r"\d[\d,]*(?:\.\d+)?", amount or "")
    if not nums:
        return True  # nothing to check
    main = nums[0].replace(",", "")
    hay = (text or "").replace(",", "")
    variants = {main}
    if main.endswith(".0"):
        variants.add(main[:-2])
    if "." not in main:
        variants.add(main + ".0")
    return any(re.search(rf"(?<![\d.]){re.escape(v)}(?![\d])", hay) for v in variants)


_HAS_MONEY = re.compile(
    r"(₹|rs\.?|inr|\$|usd|€)\s?[\d,.]+\s?(cr|crore|lakh|mn|million|m|bn|billion|b|k)?\b|\d+\s?(crore|cr)\b", re.I
)


def has_money(text: str) -> bool:
    return bool(_HAS_MONEY.search(text or ""))
